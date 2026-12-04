package runtime

import (
	"strings"
	"testing"

	"glassbox/internal/core"
)

func TestDockerExecPairUsesEngineIdentityAndOmitsCommand(t *testing.T) {
	start := dockerMessage{Action: "exec_start: sh -c pass=fixture-secret", Attributes: map[string]string{"execID": "123abc"}, UnixNano: 123456789}
	end := start
	end.Action, end.UnixNano = "exec_die", 123456799
	end.Attributes = map[string]string{"execID": "123abc", "exitCode": "7"}
	emit := emitter{run: "test", sandbox: "docker:abc", source: "docker.events", actor: core.Actor{ID: "abc", Kind: "container", Name: "demo"}}
	first, _ := dockerEvent(emit, start)
	last, _ := dockerEvent(emit, end)
	if first.Actor.ID != last.Actor.ID || first.CorrelationID != last.CorrelationID || first.Phase != "start" || last.Phase != "finish" || last.Outcome != "error" || strings.Contains(first.Operation, "secret") {
		t.Fatalf("%+v %+v", first, last)
	}
}

func TestTopPIDReuseAndParent(t *testing.T) {
	one := parseDockerTop("PID PPID COMMAND STARTED\n101 1 init Fri Dec 4 12:00:01 2026\n202 101 child Fri Dec 4 12:00:02 2026", "initial")
	two := parseDockerTop("PID PPID COMMAND STARTED\n202 1 child Fri Dec 4 12:00:03 2026", "initial")
	if one[202].ParentID != one[101].ID || one[202].ID == two[202].ID || len(two) != 1 {
		t.Fatalf("%+v %+v", one, two)
	}
}
