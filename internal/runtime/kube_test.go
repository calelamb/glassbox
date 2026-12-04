package runtime

import (
	"testing"
	"time"
)

func TestKubernetesContainerRestartsKeepRunAndChangeIdentity(t *testing.T) {
	emit := emitter{run: "run", sandbox: "k8s:poduid:web", source: "kubernetes.pods"}
	before := kubeContainer{Name: "web", ID: "containerd://old", RestartCount: 2}
	before.PIDMarker = "running"
	after := before
	after.ID, after.RestartCount = "containerd://new", 3
	a := kubeLifecycle(emit, "prod", "app", before, time.Now())
	b := kubeLifecycle(emit, "prod", "app", after, time.Now())
	if a.SandboxID != b.SandboxID || a.Actor.ID == b.Actor.ID || a.Actor.Kind != "container" || b.Evidence["restartCount"] != "3" || a.RunID != b.RunID {
		t.Fatalf("%+v %+v", a, b)
	}
	if err := b.Sanitize(false); err != nil {
		t.Fatal(err)
	}
}
