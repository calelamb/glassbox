package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"time"

	"glassbox/internal/core"
)

type KubeOptions struct {
	Namespace string `json:"namespace"`
	Context   string `json:"context"`
	Pod       string `json:"pod"`
	Container string `json:"container"`
	Run       string `json:"run"`
}

type kubeStatus struct {
	Name, ContainerID, Image string
	RestartCount             int
	State                    struct {
		Running, Waiting *struct{ Reason string }
		Terminated       *struct {
			Reason   string
			ExitCode int
		}
	}
}

type kubePod struct {
	Metadata struct {
		UID, Name, Namespace string
	}
	Spec struct {
		Containers []struct{ Name, Image string }
	}
	Status struct {
		ContainerStatuses []kubeStatus
	}
}

type kubeContainer struct {
	Name, ID, Image, PIDMarker string
	RestartCount               int
	Exit                       *int
}

type PodContainer struct {
	Namespace string `json:"namespace"`
	Pod       string `json:"pod"`
	Container string `json:"container"`
	ID        string `json:"id"`
	State     string `json:"state"`
}

func (p kubePod) container(name string) (kubeContainer, bool) {
	for _, spec := range p.Spec.Containers {
		if spec.Name != name {
			continue
		}
		item := kubeContainer{Name: name, Image: spec.Image, PIDMarker: "pending"}
		for _, status := range p.Status.ContainerStatuses {
			if status.Name == name {
				item.ID, item.RestartCount = status.ContainerID, status.RestartCount
				switch {
				case status.State.Running != nil:
					item.PIDMarker = "running"
				case status.State.Waiting != nil:
					item.PIDMarker = "waiting"
				case status.State.Terminated != nil:
					item.PIDMarker, item.Exit = "terminated", &status.State.Terminated.ExitCode
				}
				break
			}
		}
		return item, true
	}
	return kubeContainer{}, false
}

func kubeCommand(ctx context.Context, contextName, namespace, name string) ([]byte, error) {
	if namespace != "" && !core.ValidID(namespace) || contextName != "" && !core.ValidID(contextName) || name != "" && !core.ValidID(name) {
		return nil, errors.New("invalid Kubernetes namespace, context or pod name")
	}
	args := []string{"--request-timeout=5s"}
	if contextName != "" {
		args = append(args, "--context", contextName)
	}
	if namespace != "" {
		args = append(args, "--namespace", namespace)
	}
	args = append(args, "get", "pods", "-o", "json")
	if name != "" {
		args = append(args, "--ignore-not-found", "--", name)
	}
	return shortCommand(ctx, 7*time.Second, func(ctx context.Context) *exec.Cmd {
		return exec.CommandContext(ctx, "kubectl", args...)
	})
}

func ListKube(ctx context.Context, contextName, namespace string) ([]PodContainer, error) {
	raw, err := kubeCommand(ctx, contextName, namespace, "")
	if err != nil {
		return nil, fmt.Errorf("kubectl get pods: %w", err)
	}
	var result struct{ Items []kubePod }
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, err
	}
	items := []PodContainer{}
	for _, pod := range result.Items {
		for _, container := range pod.Spec.Containers {
			entry, _ := pod.container(container.Name)
			items = append(items, PodContainer{pod.Metadata.Namespace, pod.Metadata.Name, entry.Name, entry.ID, entry.PIDMarker})
		}
	}
	return items, nil
}

func getPod(ctx context.Context, options KubeOptions) (kubePod, error) {
	raw, err := kubeCommand(ctx, options.Context, options.Namespace, options.Pod)
	var pod kubePod
	if err == nil && len(raw) > 0 {
		err = json.Unmarshal(raw, &pod)
	}
	return pod, err
}

func kubeLifecycle(emit emitter, namespace, pod string, item kubeContainer, now time.Time) core.Event {
	event := emit.event("lifecycle", item.PIDMarker, now)
	event.Actor = core.Actor{ID: "k8s-" + core.StableID(emit.sandbox, item.ID, strconv.Itoa(item.RestartCount)), Name: item.Name, Kind: "container"}
	event.Target = &core.Target{Kind: "container", Name: item.Name}
	event.Evidence = map[string]string{"namespace": namespace, "pod": pod, "containerName": pod + "/" + item.Name,
		"containerId": item.ID, "restartCount": strconv.Itoa(item.RestartCount), "image": item.Image, "status": item.PIDMarker,
		"sampling": "snapshot every 2s", "sourceStatus": "observed"}
	if item.Exit != nil {
		event.Evidence["exitCode"] = strconv.Itoa(*item.Exit)
		event.Outcome = "ok"
		if *item.Exit != 0 {
			event.Outcome = "error"
		}
	}
	return event
}

func (m *Manager) AttachKube(ctx context.Context, options KubeOptions) (string, error) {
	if !core.ValidID(options.Pod) {
		return "", errors.New("provide a Kubernetes pod name")
	}
	run, err := runID(options.Run, "k8s-")
	if err != nil {
		return "", err
	}
	pod, err := getPod(ctx, options)
	if err != nil {
		return "", fmt.Errorf("kubectl get pod: %w", err)
	}
	if pod.Metadata.UID == "" {
		return "", errors.New("pod does not exist in the selected namespace")
	}
	if options.Container == "" && len(pod.Spec.Containers) == 1 {
		options.Container = pod.Spec.Containers[0].Name
	}
	initial, ok := pod.container(options.Container)
	if !ok {
		return "", errors.New("select a container by name")
	}
	namespace, name := pod.Metadata.Namespace, pod.Metadata.Name
	emit := emitter{store: m.store, run: run, sandbox: "k8s:" + pod.Metadata.UID + ":" + initial.Name, source: "kubernetes.pods",
		actor: core.Actor{ID: "k8s-runtime-" + core.StableID(pod.Metadata.UID), Name: name, Kind: "container"}}
	event := kubeLifecycle(emit, namespace, name, initial, time.Now())
	return run, m.start(run, "k8s", []core.Event{event}, func(ctx context.Context) {
		const sampling = "snapshot every 2s"
		defer emit.coverage("pod snapshots stopped", "stopped", "", sampling)
		previous := initial
		gap := false
		for wait(ctx, 2*time.Second) {
			current, err := getPod(ctx, options)
			if err != nil {
				if !gap && ctx.Err() == nil {
					emit.coverage("pod snapshot unavailable", "gap", "Kubernetes status request failed.", sampling)
				}
				gap = true
				continue
			}
			if current.Metadata.UID != pod.Metadata.UID {
				emit.coverage("selected pod removed", "stopped", "The selected pod UID is no longer present.", sampling)
				return
			}
			if gap {
				emit.coverage("pod snapshots resumed", "observed", "", sampling)
				gap = false
			}
			if item, exists := current.container(initial.Name); exists {
				if item.ID != previous.ID || item.PIDMarker != previous.PIDMarker || item.RestartCount != previous.RestartCount {
					emit.emit(kubeLifecycle(emit, namespace, name, item, time.Now()))
				}
				previous = item
			}
		}
	})
}
