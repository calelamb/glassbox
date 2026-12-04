// Package core defines the versioned recording format and bounded event store.
package core

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const Version = 1

type Actor struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	PID      int    `json:"pid,omitempty"`
	ParentID string `json:"parentId,omitempty"`
}

type Target struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	Path string `json:"path,omitempty"`
	Line int    `json:"line,omitempty"`
	Host string `json:"host,omitempty"`
	Port int    `json:"port,omitempty"`
}

type Event struct {
	Version       int               `json:"version"`
	ID            string            `json:"id"`
	Seq           uint64            `json:"seq"`
	RunID         string            `json:"runId"`
	SandboxID     string            `json:"sandboxId"`
	TS            time.Time         `json:"ts"`
	ReceivedAt    time.Time         `json:"receivedAt"`
	Actor         Actor             `json:"actor"`
	Kind          string            `json:"kind"`
	Operation     string            `json:"operation"`
	Phase         string            `json:"phase"`
	Target        *Target           `json:"target,omitempty"`
	Outcome       string            `json:"outcome,omitempty"`
	Source        string            `json:"source"`
	CorrelationID string            `json:"correlationId,omitempty"`
	ParentID      string            `json:"parentId,omitempty"`
	Evidence      map[string]string `json:"evidence,omitempty"`
	Inferred      bool              `json:"inferred,omitempty"`
	Mode          string            `json:"mode,omitempty"`
}

var (
	identifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_./:@~+-]{0,191}$`)
	textURL    = regexp.MustCompile(`(?i)[a-z][a-z0-9+.-]{1,31}://[^[:space:]<>"']+`)
	credential = regexp.MustCompile(`(?i)(bearer[[:space:]]+[^[:space:]]+|(?:password|passwd|secret|token|api[-_]?key|authorization|credential|signature)=[^/[:space:]&]+|(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|control-)[[:alnum:]_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)`)
)

func ValidID(s string) bool { return identifier.MatchString(s) }

func NewID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

func clean(value string) string {
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, value)
	value = credential.ReplaceAllString(value, "[redacted]")
	if len(value) > 512 {
		runes := []rune(value)
		value = string(runes[:min(512, len(runes))])
	}
	return value
}

func scrubText(value string) string {
	if strings.Contains(value, "://") {
		value = textURL.ReplaceAllStringFunc(value, safeURL)
	}
	return clean(value)
}

func safeURL(value string) string {
	if !strings.Contains(value, "://") {
		return clean(value)
	}
	address, err := url.Parse(value)
	if err != nil || (address.Host == "" && address.Scheme != "file") {
		return "[redacted endpoint]"
	}
	address.User, address.Fragment, address.RawQuery, address.ForceQuery = nil, "", "", false
	address.Path = clean(address.Path)
	address.Host = clean(address.Host)
	address.RawPath = ""
	return address.String()
}

var evidenceKeys = map[string]bool{
	"status": true, "exitCode": true, "errno": true, "method": true, "protocol": true,
	"bytesSent": true, "bytesReceived": true, "durationMs": true, "decision": true,
	"reason": true, "rule": true, "component": true, "result": true, "detail": true,
	"sampling": true, "containerId": true, "containerName": true, "image": true,
	"pod": true, "namespace": true, "restartCount": true, "hostPath": true,
	"readOnly": true, "cpuPercent": true, "memoryBytes": true, "memoryLimit": true,
	"processCount": true, "sourceStatus": true, "coverage": true, "signal": true,
}

func (e *Event) Sanitize(replay bool) error {
	if e.Version != Version {
		return errors.New("unsupported event version")
	}
	if !ValidID(e.ID) || !ValidID(e.RunID) || !ValidID(e.SandboxID) || !ValidID(e.Actor.ID) ||
		(e.ParentID != "" && !ValidID(e.ParentID)) || (e.Actor.ParentID != "" && !ValidID(e.Actor.ParentID)) ||
		(e.CorrelationID != "" && !ValidID(e.CorrelationID)) {
		return errors.New("event, run, sandbox, actor and correlation identifiers must be safe metadata IDs")
	}
	if e.TS.IsZero() || e.Operation == "" || !ValidID(e.Source) {
		return errors.New("timestamp, operation and source are required")
	}
	switch e.Kind {
	case "lifecycle", "process", "file", "network", "tool", "policy", "mount", "metric", "capture":
	default:
		return errors.New("unknown event kind")
	}
	if e.Phase != "start" && e.Phase != "finish" && e.Phase != "instant" {
		return errors.New("phase must be start, finish or instant")
	}
	if e.Outcome != "" && e.Outcome != "ok" && e.Outcome != "error" && e.Outcome != "denied" && e.Outcome != "unknown" {
		return errors.New("unknown outcome")
	}
	if e.Outcome == "denied" && (e.Kind != "policy" || e.Inferred || e.Evidence["decision"] != "deny") {
		e.Outcome = "unknown"
	}
	e.ID, e.RunID, e.SandboxID, e.Actor.ID = redactID(e.ID), redactID(e.RunID), redactID(e.SandboxID), redactID(e.Actor.ID)
	e.CorrelationID, e.ParentID, e.Actor.ParentID = redactID(e.CorrelationID), redactID(e.ParentID), redactID(e.Actor.ParentID)
	e.Operation, e.Source = scrubText(e.Operation), redactID(e.Source)
	e.Actor.Name, e.Actor.Kind = scrubText(e.Actor.Name), scrubText(e.Actor.Kind)
	if e.Target != nil {
		t := *e.Target
		t.Kind, t.Name, t.Path, t.Host = scrubText(t.Kind), scrubText(t.Name), scrubText(t.Path), scrubText(t.Host)
		if t.Kind == "endpoint" || t.Kind == "url" || t.Kind == "http" {
			t.Name = stripSuffix(t.Name)
			t.Path = stripSuffix(t.Path)
		}
		e.Target = &t
	}
	data := make(map[string]string)
	for key, value := range e.Evidence {
		if !evidenceKeys[key] {
			continue
		}
		switch key {
		case "bytesSent", "bytesReceived":
			n, err := strconv.ParseUint(value, 10, 64)
			if err != nil || e.Inferred || (n == 0 && e.Kind != "policy" && key == "bytesSent") {
				continue
			}
		}
		data[key] = scrubText(value)
	}
	e.Evidence = data
	if replay {
		if e.Mode != "fixture" {
			e.Mode = "replay"
		}
	} else {
		e.Mode = "live"
	}
	e.TS = e.TS.UTC()
	return nil
}

func stripSuffix(s string) string {
	if i := strings.IndexAny(s, "?#"); i >= 0 {
		return s[:i]
	}
	return s
}

func redactID(s string) string {
	if !credential.MatchString(s) {
		return s
	}
	// Keep referential integrity without retaining the sensitive input.
	return "redacted-" + StableID(s)
}
