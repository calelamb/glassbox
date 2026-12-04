package runtime

import (
	"testing"

	"glassbox/internal/core"
)

func TestDeepCaptureReportsMetadata(t *testing.T) {
	emit := emitter{source: "linux.strace", run: "test", sandbox: "test", actor: core.Actor{ID: "process", Kind: "process", PID: 23}}
	file, ok := traceEvent(emit, `1764875108.112233 openat(AT_FDCWD, "/work/task.txt", O_RDONLY|O_CLOEXEC) = 3`)
	if !ok || file.Kind != "file" || file.Target.Path != "/work/task.txt" || file.Outcome != "ok" {
		t.Fatalf("%+v", file)
	}
	network, ok := traceEvent(emit, `1764875108.112234 connect(3, {sa_family=AF_INET, sin_port=htons(80), sin_addr=inet_addr("127.0.0.1")}, 16) = -1 EINPROGRESS (Operation now in progress)`)
	if !ok || network.Target.Host != "127.0.0.1" || network.Target.Port != 80 || network.Outcome != "unknown" || network.Evidence["bytesSent"] != "" {
		t.Fatalf("%+v", network)
	}
}
