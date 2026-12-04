// Package runtime implements collectors for external sources. Only the daemon
// starts collectors. Viewer lifetime is independent of collector lifetime.
package runtime

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"glassbox/internal/core"
)

type Manager struct {
	ctx    context.Context
	cancel context.CancelFunc
	store  *core.Store
	mu     sync.Mutex
	tasks  map[string]*task
	wg     sync.WaitGroup
	closed bool
}

type task struct {
	cancel context.CancelFunc
}

func NewManager(ctx context.Context, store *core.Store) *Manager {
	ctx, cancel := context.WithCancel(ctx)
	return &Manager{ctx: ctx, cancel: cancel, store: store, tasks: make(map[string]*task)}
}

func (m *Manager) start(run, source string, initial []core.Event, collect func(context.Context)) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := run + "|" + source
	if m.closed {
		return errors.New("collector is shutting down")
	}
	if len(m.tasks) >= 32 {
		return errors.New("active collector limit reached")
	}
	if m.tasks[key] != nil {
		return errors.New("collector already attached")
	}
	if !m.store.Pin(run) {
		return errors.New("retained run limit is occupied by active collectors")
	}
	if _, err := m.store.Add(initial, false); err != nil {
		m.store.Unpin(run)
		return err
	}
	ctx, cancel := context.WithCancel(m.ctx)
	entry := &task{cancel: cancel}
	m.tasks[key] = entry
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer cancel()
		defer m.store.Unpin(run)
		collect(ctx)
		m.mu.Lock()
		delete(m.tasks, key)
		m.mu.Unlock()
	}()
	return nil
}

func (m *Manager) Detach(run string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	stopped := 0
	for key, task := range m.tasks {
		if len(key) > len(run) && key[:len(run)+1] == run+"|" {
			task.cancel()
			stopped++
		}
	}
	return stopped
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	m.mu.Unlock()
	m.wg.Wait()
}

type emitter struct {
	store   *core.Store
	run     string
	sandbox string
	source  string
	actor   core.Actor
}

func (e emitter) event(kind, operation string, now time.Time) core.Event {
	return core.Event{
		Version: 1, ID: core.NewID("e-"), RunID: e.run, SandboxID: e.sandbox, TS: now,
		Actor: e.actor, Kind: kind, Operation: operation, Phase: "instant", Source: e.source,
	}
}

func (e emitter) emit(event core.Event) {
	_, _ = e.store.Add([]core.Event{event}, false)
}

func (e emitter) coverage(operation, status, detail, sampling string) {
	event := e.event("capture", operation, time.Now())
	event.Evidence = map[string]string{"sourceStatus": status, "detail": detail, "sampling": sampling}
	e.emit(event)
}

func runID(value, prefix string) (string, error) {
	if value == "" {
		return core.NewID(prefix), nil
	}
	if !core.ValidID(value) {
		return "", fmt.Errorf("invalid run ID")
	}
	return value, nil
}
