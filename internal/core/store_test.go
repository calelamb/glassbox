package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sample(id, run string, at time.Time) Event {
	return Event{Version: 1, ID: id, RunID: run, SandboxID: "demo", TS: at,
		Actor: Actor{ID: "worker-1", Name: "worker", Kind: "worker"}, Kind: "network",
		Phase: "start", Operation: "request", Source: "application", CorrelationID: "test",
		Target:   &Target{Kind: "endpoint", Name: "http://user:secret@localhost:9090/path?token=secret", Host: "localhost", Port: 9090},
		Evidence: map[string]string{"token": "fixture-secret", "method": "GET", "status": "200"}}
}

func TestPrivacyAndResume(t *testing.T) {
	path := filepath.Join(t.TempDir(), "journal")
	store, err := Open(path, 3, 8, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	events := []Event{sample("one", "run", now), sample("two", "run", now.Add(-time.Second)), sample("one", "run", now)}
	if accepted, err := store.Add(events, false); err != nil || accepted != 2 {
		t.Fatalf("accepted=%d err=%v", accepted, err)
	}
	page := store.Events("run", 0, 10)
	if len(page.Events) != 2 || page.Next != 2 || !page.Events[1].TS.Before(page.Events[0].TS) {
		t.Fatalf("%+v", page)
	}
	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "secret") || !strings.Contains(string(raw), "localhost:9090/path") {
		t.Fatalf("privacy or evidence mismatch: %s", raw)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	recording, err := os.ReadFile(path)
	if err != nil || strings.Contains(string(recording), "secret") || !strings.Contains(string(recording), "localhost:9090/path") {
		t.Fatalf("journal redaction mismatch: %s (%v)", recording, err)
	}
	store, err = Open(path, 3, 8, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	page = store.Events("run", 1, 10)
	if len(page.Events) != 1 || page.Events[0].ID != "two" {
		t.Fatalf("%+v", page)
	}
	if accepted, err := store.Add([]Event{sample("one", "run", now)}, false); err != nil || accepted != 0 {
		t.Fatalf("reconnect duplicate: %d %v", accepted, err)
	}
}

func TestEvictionAndIndependentScopes(t *testing.T) {
	store, err := Open("", 2, 8, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	now := time.Now()
	_, err = store.Add([]Event{sample("a", "one", now), sample("b", "one", now), sample("c", "one", now), sample("a", "two", now)}, false)
	if err != nil {
		t.Fatal(err)
	}
	page := store.Events("one", 0, 1)
	if page.Oldest != 2 || page.Dropped != 1 || page.Next != 2 || page.Events[0].ID != "b" {
		t.Fatalf("%+v", page)
	}
	page = store.Events("two", 0, 10)
	if page.Dropped != 0 || page.Next != 1 {
		t.Fatalf("%+v", page)
	}
}

func TestEvidenceRequiresPolicySource(t *testing.T) {
	event := sample("one", "run", time.Now())
	event.Outcome = "denied"
	event.Evidence["bytesSent"] = "0"
	if err := event.Sanitize(false); err != nil {
		t.Fatal(err)
	}
	if event.Outcome != "unknown" || event.Evidence["bytesSent"] != "" {
		t.Fatalf("%+v", event)
	}
	event.Kind, event.Source, event.Outcome = "policy", "test-policy", "denied"
	event.Evidence = map[string]string{"decision": "deny", "bytesSent": "0"}
	if err := event.Sanitize(false); err != nil {
		t.Fatal(err)
	}
	if event.Outcome != "denied" || event.Evidence["bytesSent"] != "0" {
		t.Fatalf("%+v", event)
	}
}

func TestSensitiveFreeFormFields(t *testing.T) {
	event := sample("safe", "run", time.Now())
	event.Evidence["detail"] = "password=fixture-detail"
	event.Evidence["reason"] = "Bearer fixture-bearer"
	event.Target.Name = "https://example.test/fixture?api_key=fixture-query"
	event.Target.Path = "/work/password=fixture-path"
	event.Actor.Name = "ghp_12345678901234567890"
	if err := event.Sanitize(false); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(event)
	if strings.Contains(string(raw), "fixture-") || strings.Contains(string(raw), "ghp_") {
		t.Fatalf("%s", raw)
	}
}

func TestRotatedJournalStartsAtNonOne(t *testing.T) {
	store, err := Open("", 3, 8, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	now := time.Now()
	for i, id := range []string{"a", "b", "c", "d", "e"} {
		e := sample(id, "rotated", now)
		e.Seq = uint64(i + 5)
		store.insert(e, true)
	}
	page := store.Events("rotated", 0, 10)
	if len(page.Events) != 3 || page.Events[0].ID != "c" || page.Events[1].ID != "d" || page.Events[2].ID != "e" {
		t.Fatalf("%+v", page)
	}
}

func TestReplayPreservesExpiredPrefixAndImportIsIdempotent(t *testing.T) {
	store, err := Open("", 2, 8, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	now := time.Now()
	archive := []Event{sample("a", "archived", now), sample("b", "archived", now), sample("c", "archived", now)}
	for i := range archive {
		archive[i].Seq = uint64(51 + i)
	}
	if count, err := store.Add(archive, true); count != 3 || err != nil {
		t.Fatalf("%d %v", count, err)
	}
	if count, err := store.Add(archive, true); count != 0 || err != nil {
		t.Fatalf("%d %v", count, err)
	}
	if page := store.Events("archived", 0, 10); page.Oldest != 52 || page.Dropped != 51 || page.Next != 53 {
		t.Fatalf("%+v", page)
	}
	if _, err := store.Add([]Event{sample("unexpected", "archived", now)}, false); err == nil {
		t.Fatal("live event accepted into replay run")
	}
}

func TestURLsAreScrubbedAcrossFreeformMetadata(t *testing.T) {
	event := sample("safe", "run", time.Now())
	event.Target.Path = "https://user:fixture-path@localhost/task?unknown=fixture-param"
	event.Evidence["detail"] = "Request to https://user:fixture-detail@localhost/connect?notation=fixture-evidence"
	event.Operation = "opened https://user:fixture-operation@localhost/docs#fixture-fragment"
	if err := event.Sanitize(false); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(event)
	if strings.Contains(string(raw), "fixture-") || !strings.Contains(string(raw), "https://localhost/task") {
		t.Fatalf("%s", raw)
	}
}

func TestCursorGenerationAfterEviction(t *testing.T) {
	store, err := Open("", 2, 1, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	now := time.Now()
	_, _ = store.Add([]Event{sample("first", "active", now)}, false)
	expected := store.Events("active", 0, 5).Generation
	_, _ = store.Add([]Event{sample("other", "other", now)}, false)
	_, _ = store.Add([]Event{sample("second", "active", now), sample("third", "active", now)}, false)
	page := store.Resume("active", 1, 5, expected)
	if !page.Reset || page.Generation == expected || len(page.Events) != 2 || page.Events[0].ID != "second" {
		t.Fatalf("%+v", page)
	}
}

func TestPinnedRunSurvivesEviction(t *testing.T) {
	store, err := Open("", 2, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if !store.Pin("active") {
		t.Fatal("could not reserve run")
	}
	defer store.Unpin("active")
	now := time.Now()
	for _, run := range []string{"active", "other", "newer"} {
		if _, err := store.Add([]Event{sample("begin", run, now)}, false); err != nil {
			t.Fatal(err)
		}
	}
	if _, present := store.Event("active", "begin"); !present {
		t.Fatal("active recorder was evicted")
	}
}
