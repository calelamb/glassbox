package core

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

const segments = 4

var ErrRunCapacity = errors.New("retained run limit is occupied by active or incoming runs")

type Source struct {
	Name      string    `json:"name"`
	Classes   []string  `json:"classes"`
	Sampling  string    `json:"sampling"`
	StartedAt time.Time `json:"startedAt"`
	Dropped   uint64    `json:"dropped"`
	Status    string    `json:"status"`
	Gaps      uint64    `json:"gaps"`
}

type Run struct {
	ID            string    `json:"id"`
	SandboxID     string    `json:"sandboxId"`
	Name          string    `json:"name"`
	Mode          string    `json:"mode"`
	StartedAt     time.Time `json:"startedAt"`
	Sources       []Source  `json:"sources"`
	Dropped       uint64    `json:"dropped"`
	Retained      int       `json:"retained"`
	JournalStatus string    `json:"journalStatus"`
}

type Page struct {
	Generation string  `json:"generation"`
	Reset      bool    `json:"reset,omitempty"`
	Events     []Event `json:"events"`
	Next       uint64  `json:"next"`
	Oldest     uint64  `json:"oldest"`
	Dropped    uint64  `json:"dropped"`
}

type runState struct {
	info       Run
	generation string
	touch      uint64
	next       uint64
	items      []Event
	offset     int
	seen       map[string]uint64
}

type Store struct {
	mu            sync.RWMutex
	runs          map[string]*runState
	pins          map[string]int
	capacity      int
	maxRuns       int
	clock         uint64
	journal       chan []Event
	closed        chan struct{}
	closeOnce     sync.Once
	diskError     error
	journalFailed atomic.Bool
	stopping      bool
	file          *os.File
	path          string
	size          int64
	maxBytes      int64
}

func StableID(parts ...string) string {
	hash := sha256.New()
	for _, part := range parts {
		_, _ = io.WriteString(hash, part)
		_, _ = hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil)[:16])
}

func Open(path string, capacity, maxRuns int, maxBytes int64) (*Store, error) {
	s := &Store{runs: make(map[string]*runState), pins: make(map[string]int), capacity: max(1, capacity), maxRuns: max(1, maxRuns), path: path, maxBytes: maxBytes / segments}
	if path == "" {
		return s, nil
	}
	if s.maxBytes < 32768 {
		return nil, errors.New("journal requires at least 128 KiB")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	for i := segments - 1; i >= 0; i-- {
		if err := s.load(segmentName(path, i)); err != nil {
			return nil, err
		}
	}
	if err := s.openFile(); err != nil {
		return nil, err
	}
	s.journal = make(chan []Event, 128)
	s.closed = make(chan struct{})
	go s.writeLoop()
	return s, nil
}

func segmentName(path string, i int) string {
	if i == 0 {
		return path
	}
	return fmt.Sprintf("%s.%d", path, i)
}

func (s *Store) openFile() error {
	file, err := os.OpenFile(s.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return err
	}
	s.file, s.size = file, info.Size()
	return nil
}

func (s *Store) load(name string) error {
	file, err := os.Open(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 4096), 128<<10)
	for scanner.Scan() {
		var e Event
		if json.Unmarshal(scanner.Bytes(), &e) == nil && e.Seq > 0 && e.Sanitize(e.Mode != "live") == nil {
			s.insert(e, true)
		}
	}
	return scanner.Err()
}

func (s *Store) rotate() error {
	if err := s.file.Close(); err != nil {
		return err
	}
	for i := segments - 1; i > 0; i-- {
		err := os.Rename(segmentName(s.path, i-1), segmentName(s.path, i))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return s.openFile()
}

func (s *Store) writeLoop() {
	defer close(s.closed)
	defer s.fileClose()
	writer := bufio.NewWriterSize(s.file, 64<<10)
	for batch := range s.journal {
		if s.diskError != nil {
			s.noteJournalDrop(batch)
			continue
		}
		for i, e := range batch {
			line, err := json.Marshal(e)
			if err == nil && s.size+int64(len(line)+1) > s.maxBytes {
				err = writer.Flush()
				if err == nil {
					err = s.rotate()
					if err == nil {
						writer.Reset(s.file)
					}
				}
			}
			if err == nil {
				var n int
				n, err = writer.Write(append(line, '\n'))
				s.size += int64(n)
			}
			if err != nil {
				s.diskError = err
				s.journalFailed.Store(true)
				s.noteJournalDrop(batch[i:])
				log.Printf("journal stopped: %v", err)
				break
			}
		}
		if s.diskError == nil {
			s.diskError = writer.Flush()
			if s.diskError != nil {
				s.journalFailed.Store(true)
				s.noteJournalDrop(batch)
				log.Printf("journal stopped: %v", s.diskError)
			}
		}
	}
}

func (s *Store) noteJournalDrop(batch []Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.noteJournalDropLocked(batch)
}

func (s *Store) noteJournalDropLocked(batch []Event) {
	for _, e := range batch {
		if run := s.runs[e.RunID]; run != nil {
			for i := range run.info.Sources {
				if run.info.Sources[i].Name == e.Source {
					run.info.Sources[i].Dropped++
				}
			}
		}
	}
}

func (s *Store) JournalStatus() string {
	if s.journalFailed.Load() {
		return "failed"
	}
	if s.journal != nil {
		return "recording"
	}
	return "memory"
}

func (s *Store) fileClose() {
	if s.diskError == nil {
		s.diskError = s.file.Sync()
	}
	if err := s.file.Close(); s.diskError == nil {
		s.diskError = err
	}
}

// Close is called after all event producers and HTTP requests have returned.
func (s *Store) Close() error {
	if s.journal != nil {
		s.closeOnce.Do(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.stopping = true
			close(s.journal)
		})
		<-s.closed
	}
	return s.diskError
}

// Add accepts a bounded batch and assigns monotonic arrival cursors per run.
// Arrival order is independent of the original observation timestamp.
func (s *Store) Add(events []Event, replay bool) (int, error) {
	if len(events) > 4096 {
		return 0, errors.New("at most 4096 events per batch")
	}
	now := time.Now().UTC()
	for i := range events {
		if err := events[i].Sanitize(replay); err != nil {
			return 0, fmt.Errorf("event %d: %w", i+1, err)
		}
		if !replay || events[i].ReceivedAt.IsZero() {
			events[i].ReceivedAt = now
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping {
		return 0, errors.New("recorder is shutting down")
	}
	type identity struct{ sandbox, mode string }
	batchRuns := make(map[string]identity)
	for _, e := range events {
		incoming := identity{e.SandboxID, e.Mode}
		existing, exists := batchRuns[e.RunID]
		if !exists {
			if run := s.runs[e.RunID]; run != nil {
				existing, exists = identity{run.info.SandboxID, run.info.Mode}, true
			}
		}
		if exists && existing != incoming {
			return 0, fmt.Errorf("run %s already belongs to a different sandbox or capture mode", e.RunID)
		}
		batchRuns[e.RunID] = incoming
	}
	required := len(s.pins)
	for runID := range batchRuns {
		if s.pins[runID] == 0 {
			required++
		}
	}
	if required > s.maxRuns {
		return 0, ErrRunCapacity
	}
	for id := range batchRuns {
		if current := s.runs[id]; current != nil {
			s.clock++
			current.touch = s.clock
		}
	}
	accepted := make([]Event, 0, len(events))
	for _, e := range events {
		if event, ok := s.insert(e, replay && e.Seq > 0); ok {
			accepted = append(accepted, event)
		}
	}
	if s.journal != nil && len(accepted) > 0 {
		select {
		case s.journal <- accepted:
		default:
			s.noteJournalDropLocked(accepted)
		}
	}
	return len(accepted), nil
}

func (s *Store) insert(e Event, restore bool) (Event, bool) {
	run := s.runs[e.RunID]
	if run == nil {
		if len(s.runs) >= s.maxRuns {
			var oldest string
			for id, candidate := range s.runs {
				if s.pins[id] == 0 && (oldest == "" || candidate.touch < s.runs[oldest].touch) {
					oldest = id
				}
			}
			if oldest == "" {
				return Event{}, false
			}
			delete(s.runs, oldest)
		}
		run = &runState{generation: NewID("g-"), info: Run{ID: e.RunID, SandboxID: e.SandboxID, Name: e.RunID, Mode: e.Mode, StartedAt: e.ReceivedAt, Sources: []Source{}}, items: make([]Event, 0, min(256, s.capacity)), seen: make(map[string]uint64)}
		s.runs[e.RunID] = run
	}
	if _, duplicate := run.seen[e.ID]; duplicate || (restore && e.Seq <= run.next) {
		return Event{}, false
	}
	if !restore {
		e.Seq = run.next + 1
	}
	if e.Seq != run.next+1 && len(run.items) > 0 {
		for _, item := range run.items {
			delete(run.seen, item.ID)
		}
		run.items = run.items[:0]
		run.offset = 0
	}
	run.next = e.Seq
	s.clock++
	run.touch = s.clock
	if len(run.items) < s.capacity {
		run.items = append(run.items, e)
	} else {
		delete(run.seen, run.items[run.offset].ID)
		run.items[run.offset] = e
		run.offset = (run.offset + 1) % s.capacity
	}
	run.seen[e.ID] = e.Seq
	run.info.Retained = len(run.items)
	run.info.Dropped = run.next - uint64(len(run.items))
	if name := e.Evidence["containerName"]; name != "" {
		run.info.Name = name
	}
	updateSource(&run.info, e)
	return e, true
}

func updateSource(run *Run, e Event) {
	i := 0
	for i < len(run.Sources) && run.Sources[i].Name != e.Source {
		i++
	}
	if i == len(run.Sources) {
		if i >= 64 {
			return
		}
		run.Sources = append(run.Sources, Source{Name: e.Source, Sampling: "source-reported", StartedAt: e.ReceivedAt, Status: "observed"})
	}
	source := &run.Sources[i]
	found := false
	for _, class := range source.Classes {
		found = found || class == e.Kind
	}
	if !found {
		source.Classes = append(source.Classes, e.Kind)
	}
	if value := e.Evidence["sampling"]; value != "" {
		source.Sampling = value
	}
	if value := e.Evidence["sourceStatus"]; value != "" {
		source.Status = value
		if value == "gap" {
			source.Gaps++
		}
	}
}

// Pin reserves a retained run for a daemon-owned runtime collector.
func (s *Store) Pin(run string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pins[run] == 0 && len(s.pins) >= s.maxRuns {
		return false
	}
	s.pins[run]++
	return true
}

func (s *Store) Unpin(run string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pins[run] <= 1 {
		delete(s.pins, run)
	} else {
		s.pins[run]--
	}
}

func (s *Store) Runs() []Run {
	s.mu.RLock()
	defer s.mu.RUnlock()
	runs := make([]Run, 0, len(s.runs))
	for _, run := range s.runs {
		info := run.info
		info.JournalStatus = s.JournalStatus()
		info.Sources = append([]Source{}, info.Sources...)
		for i := range info.Sources {
			info.Sources[i].Classes = append([]string{}, info.Sources[i].Classes...)
		}
		runs = append(runs, info)
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].StartedAt.After(runs[j].StartedAt) })
	return runs
}

func (s *Store) Events(runID string, after uint64, limit int) Page {
	return s.Resume(runID, after, limit, "")
}

func (s *Store) Resume(runID string, after uint64, limit int, generation string) Page {
	s.mu.RLock()
	defer s.mu.RUnlock()
	page := Page{Events: []Event{}, Next: after}
	run := s.runs[runID]
	if run == nil || len(run.items) == 0 {
		if generation != "" {
			page.Reset, page.Next = true, 0
		}
		return page
	}
	page.Generation = run.generation
	if generation != "" && generation != run.generation {
		page.Reset, page.Next = true, 0
		after = 0
	}
	page.Oldest, page.Dropped = run.next-uint64(len(run.items))+1, run.info.Dropped
	if after > run.next {
		page.Reset, page.Next = true, 0
		after = 0
	}
	start := max(after+1, page.Oldest)
	count := 0
	if start <= run.next {
		count = min(max(1, limit), int(run.next-start+1))
	}
	page.Events = make([]Event, 0, count)
	for i := 0; i < count; i++ {
		seq := start + uint64(i)
		index := (int(seq-page.Oldest) + run.offset) % len(run.items)
		page.Events = append(page.Events, run.items[index])
		page.Next = seq
	}
	return page
}

func (s *Store) Event(runID, eventID string) (Event, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	run := s.runs[runID]
	if run == nil {
		return Event{}, false
	}
	seq, ok := run.seen[eventID]
	if !ok {
		return Event{}, false
	}
	oldest := run.next - uint64(len(run.items)) + 1
	index := (int(seq-oldest) + run.offset) % len(run.items)
	return run.items[index], true
}
