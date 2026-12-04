package runtime

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"

	"glassbox/internal/core"
)

type Container struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Image  string `json:"image"`
	Status string `json:"status"`
}

type DockerOptions struct {
	Container       string `json:"container"`
	Context         string `json:"context"`
	Run             string `json:"run"`
	ProcessInterval string `json:"processInterval"`
	MetricsInterval string `json:"metricsInterval"`
}

type dockerMount struct {
	Type, Source, Destination string
	RW                        bool
}

type dockerInspect struct {
	ID, Name, Image string
	Mounts          []dockerMount
	State           struct {
		StartedAt time.Time
		Status    string
	}
}

func docker(ctx context.Context, name string, args ...string) *exec.Cmd {
	if name != "" {
		args = append([]string{"--context", name}, args...)
	}
	return exec.CommandContext(ctx, "docker", args...)
}

func shortCommand(parent context.Context, timeout time.Duration, cmd func(context.Context) *exec.Cmd) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	return cmd(ctx).Output()
}

func ListDocker(ctx context.Context, name string, all bool) ([]Container, error) {
	args := []string{"ps", "--no-trunc", "--format", "{{json .}}"}
	if all {
		args = append(args, "--all")
	}
	raw, err := shortCommand(ctx, 10*time.Second, func(ctx context.Context) *exec.Cmd { return docker(ctx, name, args...) })
	if err != nil {
		return nil, fmt.Errorf("docker ps: %w", err)
	}
	list := []Container{}
	scanner := bufio.NewScanner(strings.NewReader(string(raw)))
	for scanner.Scan() {
		var entry struct{ ID, Names, Image, Status string }
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, err
		}
		list = append(list, Container{ID: entry.ID, Name: entry.Names, Image: entry.Image, Status: entry.Status})
	}
	return list, scanner.Err()
}

func attachInterval(value string, fallback time.Duration) (time.Duration, error) {
	if value == "" {
		return fallback, nil
	}
	result, err := time.ParseDuration(value)
	if err != nil || (result != 0 && result < time.Second) {
		return 0, errors.New("sample interval must be 0 or at least 1s")
	}
	return result, nil
}

func (m *Manager) AttachDocker(ctx context.Context, opts DockerOptions) (string, error) {
	if !core.ValidID(opts.Container) || (opts.Context != "" && !core.ValidID(opts.Context)) {
		return "", errors.New("provide a valid Docker container name/ID and context")
	}
	run, err := runID(opts.Run, "docker-")
	if err != nil {
		return "", err
	}
	interval, err := attachInterval(opts.ProcessInterval, 3*time.Second)
	if err != nil {
		return "", err
	}
	metrics, err := attachInterval(opts.MetricsInterval, 0)
	if err != nil {
		return "", err
	}
	const format = `{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Config.Image}},"mounts":{{json .Mounts}},"state":{"startedAt":{{json .State.StartedAt}},"status":{{json .State.Status}}}}`
	raw, err := shortCommand(ctx, 8*time.Second, func(ctx context.Context) *exec.Cmd {
		return docker(ctx, opts.Context, "inspect", "--type", "container", "--format", format, opts.Container)
	})
	if err != nil {
		return "", fmt.Errorf("docker inspect failed for %s: %w", opts.Container, err)
	}
	var description dockerInspect
	if err := json.Unmarshal(raw, &description); err != nil {
		return "", fmt.Errorf("decode Docker identity: %w", err)
	}
	name := strings.TrimPrefix(description.Name, "/")
	sandbox := "docker:" + description.ID
	emit := emitter{store: m.store, run: run, sandbox: sandbox, source: "docker.events",
		actor: core.Actor{ID: "runtime-" + core.StableID(sandbox), Name: name, Kind: "container"}}
	now := time.Now()
	initial := emit.event("lifecycle", "attached", now)
	initial.Target = &core.Target{Kind: "container", Name: name}
	initial.Evidence = map[string]string{"containerId": description.ID, "containerName": name, "image": description.Image, "status": description.State.Status, "sampling": "event stream", "sourceStatus": "connecting"}
	events := []core.Event{initial}
	for _, mount := range description.Mounts {
		event := emit.event("mount", "mount", now)
		event.Target = &core.Target{Kind: "mount", Name: mount.Destination, Path: mount.Destination}
		event.Evidence = map[string]string{"hostPath": mount.Source, "readOnly": strconv.FormatBool(!mount.RW), "detail": mount.Type}
		events = append(events, event)
	}
	err = m.start(run, "docker", events, func(ctx context.Context) {
		samplesCtx, cancel := context.WithCancel(ctx)
		processesDone, metricsDone := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(processesDone)
			if interval > 0 {
				watchDockerTop(samplesCtx, emit.withSource("docker.top"), opts.Context, description, interval)
			}
		}()
		go func() {
			defer close(metricsDone)
			if metrics > 0 {
				watchDockerStats(samplesCtx, emit.withSource("docker.stats"), opts.Context, description.ID, metrics)
			}
		}()
		watchDocker(ctx, emit, opts.Context, description.ID, now)
		cancel()
		<-processesDone
		<-metricsDone
	})
	return run, err
}

func (e emitter) withSource(source string) emitter {
	e.source = source
	return e
}

type dockerMessage struct {
	Action     string
	Attributes map[string]string
	UnixNano   int64
}

func dockerEvent(emit emitter, message dockerMessage) (core.Event, bool) {
	op, _, _ := strings.Cut(message.Action, ":")
	op = strings.TrimSpace(op)
	kind := "lifecycle"
	switch op {
	case "exec_create", "exec_start", "exec_die":
		kind = "process"
	case "start", "die", "stop", "restart", "pause", "unpause", "destroy", "oom", "kill", "health_status", "rename":
	default:
		return core.Event{}, false
	}
	event := emit.event(kind, op, time.Unix(0, message.UnixNano))
	event.ID = "docker-" + core.StableID(emit.sandbox, op, strconv.FormatInt(message.UnixNano, 10), message.Attributes["execID"])
	event.Target = &core.Target{Kind: "container", Name: emit.actor.Name}
	event.Evidence = make(map[string]string)
	if code := message.Attributes["exitCode"]; code != "" {
		if _, err := strconv.Atoi(code); err == nil {
			event.Evidence["exitCode"] = code
			event.Outcome = "error"
			if code == "0" {
				event.Outcome = "ok"
			}
		}
	}
	if kind == "process" {
		if id := message.Attributes["execID"]; id != "" {
			event.Actor = core.Actor{ID: "exec-" + core.StableID(emit.sandbox, id), Name: "Docker exec", Kind: "process", ParentID: emit.actor.ID}
			event.CorrelationID = event.Actor.ID
		} else {
			event.Actor = core.Actor{ID: "exec-" + core.StableID(emit.sandbox, event.ID), Name: "Docker exec", Kind: "process", ParentID: emit.actor.ID}
		}
		event.Target = &core.Target{Kind: "process", Name: "Docker exec"}
		switch op {
		case "exec_start":
			event.Phase = "start"
		case "exec_die":
			event.Phase = "finish"
		}
	}
	return event, true
}

func watchDocker(ctx context.Context, emit emitter, name, id string, since time.Time) {
	sampling := "event stream"
	for ctx.Err() == nil {
		cmd := docker(ctx, name, "events", "--filter", "type=container", "--filter", "container="+id,
			"--since", since.UTC().Format(time.RFC3339Nano), "--format", "{{json .}}")
		pipe, err := cmd.StdoutPipe()
		destroyed := false
		if err == nil && cmd.Start() == nil {
			emit.coverage("stream opened", "observed", "", sampling)
			scanner := bufio.NewScanner(pipe)
			scanner.Buffer(make([]byte, 8192), 256<<10)
			for scanner.Scan() {
				var entry struct {
					Action string
					Actor  struct{ Attributes map[string]string }
					Nanos  int64 `json:"timeNano"`
				}
				if json.Unmarshal(scanner.Bytes(), &entry) != nil || entry.Nanos <= 0 {
					continue
				}
				event, ok := dockerEvent(emit, dockerMessage{entry.Action, entry.Actor.Attributes, entry.Nanos})
				if ok {
					emit.emit(event)
				}
				if at := time.Unix(0, entry.Nanos); at.After(since) {
					since = at
				}
				if entry.Action == "destroy" {
					destroyed = true
					_ = cmd.Process.Kill()
					break
				}
			}
			if scanner.Err() != nil {
				_ = cmd.Process.Kill()
			}
			_ = cmd.Wait()
		}
		if destroyed || ctx.Err() != nil {
			break
		}
		emit.coverage("stream interrupted", "gap", "Docker event history is bounded. Some events may be missing.", sampling)
		if !wait(ctx, time.Second) {
			break
		}
	}
	emit.coverage("stream closed", "stopped", "", sampling)
}

func parseDockerTop(raw, generation string) map[int]core.Actor {
	actors := make(map[int]core.Actor)
	parents := make(map[int]int)
	for _, line := range strings.Split(raw, "\n") {
		cols := strings.Fields(line)
		if len(cols) < 8 {
			continue
		}
		pid, pidErr := strconv.Atoi(cols[0])
		ppid, parentErr := strconv.Atoi(cols[1])
		if pid < 1 || pidErr != nil || parentErr != nil {
			continue
		}
		start := strings.Join(cols[len(cols)-5:], " ")
		name := strings.TrimSpace(strings.Join(cols[2:len(cols)-5], " "))
		actors[pid] = core.Actor{ID: "process-" + core.StableID(generation, cols[0], start), Name: name, Kind: "process", PID: pid}
		parents[pid] = ppid
	}
	for pid, actor := range actors {
		actor.ParentID = actors[parents[pid]].ID
		actors[pid] = actor
	}
	return actors
}

func watchDockerTop(ctx context.Context, emit emitter, name string, description dockerInspect, interval time.Duration) {
	sampling := "snapshot every " + interval.String()
	emit.coverage("process snapshots started", "observed", "Short-lived processes can occur between snapshots.", sampling)
	defer emit.coverage("process snapshots stopped", "stopped", "", sampling)
	prev := make(map[int]core.Actor)
	generation := description.ID
	reported := false
	for ctx.Err() == nil {
		raw, err := shortCommand(ctx, 4*time.Second, func(ctx context.Context) *exec.Cmd {
			return docker(ctx, name, "top", description.ID, "-eo", "pid,ppid,comm,lstart")
		})
		if err != nil && !reported && ctx.Err() == nil {
			emit.coverage("process snapshot unavailable", "gap", "The Docker engine could not return process metadata.", sampling)
			reported = true
			generation = description.ID + core.NewID("-")
		}
		if err == nil {
			if reported {
				emit.coverage("process snapshots resumed", "observed", "", sampling)
				reported = false
			}
			actors := parseDockerTop(string(raw), generation)
			now := time.Now()
			pids := make([]int, 0, len(actors)+len(prev))
			for pid := range prev {
				pids = append(pids, pid)
			}
			for pid := range actors {
				if _, seen := prev[pid]; !seen {
					pids = append(pids, pid)
				}
			}
			sort.Ints(pids)
			var batch []core.Event
			for _, pid := range pids {
				before, after := prev[pid], actors[pid]
				if before.ID == after.ID {
					continue
				}
				if before.ID != "" {
					ev := emit.event("process", "no longer listed", now)
					ev.Phase, ev.Actor, ev.CorrelationID = "finish", before, before.ID
					batch = append(batch, ev)
				}
				if after.ID != "" {
					ev := emit.event("process", "observed running", now)
					ev.Phase, ev.Actor, ev.CorrelationID = "start", after, after.ID
					batch = append(batch, ev)
				}
			}
			for len(batch) > 0 {
				take := min(len(batch), 256)
				_, _ = emit.store.Add(batch[:take], false)
				batch = batch[take:]
			}
			prev = actors
		}
		if !wait(ctx, interval) {
			break
		}
	}
}

func watchDockerStats(ctx context.Context, emit emitter, name, id string, interval time.Duration) {
	sampling := "sample every " + interval.String()
	emit.coverage("metrics started", "observed", "", sampling)
	defer emit.coverage("metrics stopped", "stopped", "", sampling)
	failed := false
	for ctx.Err() == nil {
		raw, err := shortCommand(ctx, 7*time.Second, func(ctx context.Context) *exec.Cmd {
			return docker(ctx, name, "stats", "--no-stream", "--format", "{{json .}}", id)
		})
		var result struct{ CPUPerc, MemUsage, PIDs string }
		if err == nil {
			err = json.Unmarshal(raw, &result)
		}
		if err == nil {
			failed = false
			ev := emit.event("metric", "container usage", time.Now())
			usage, limit, _ := strings.Cut(result.MemUsage, " / ")
			ev.Evidence = map[string]string{"cpuPercent": result.CPUPerc, "memoryBytes": usage, "memoryLimit": limit, "processCount": result.PIDs, "sourceStatus": "observed"}
			emit.emit(ev)
		} else if !failed && ctx.Err() == nil {
			failed = true
			emit.coverage("metrics unavailable", "gap", "Docker metrics request failed.", sampling)
		}
		if !wait(ctx, interval) {
			break
		}
	}
}

func wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}
