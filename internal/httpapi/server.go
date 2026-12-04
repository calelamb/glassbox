// Package httpapi exposes Glassbox on the local machine.
package httpapi

import (
	"bufio"
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"

	"glassbox/internal/client"
	"glassbox/internal/core"
	"glassbox/internal/runtime"
)

type server struct {
	store    *core.Store
	manager  *runtime.Manager
	viewer   http.Handler
	inflight chan struct{}
}

func New(store *core.Store, manager *runtime.Manager, viewer http.Handler, controlToken string) http.Handler {
	s := &server{store, manager, viewer, make(chan struct{}, 8)}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		jsonValue(w, map[string]any{"version": core.Version, "journalStatus": store.JournalStatus()})
	})
	mux.HandleFunc("GET /api/runs", func(w http.ResponseWriter, _ *http.Request) { jsonValue(w, store.Runs()) })
	mux.HandleFunc("GET /api/events", s.events)
	mux.HandleFunc("GET /api/event", s.event)
	mux.HandleFunc("GET /api/record", s.record)
	mux.HandleFunc("POST /api/events", s.ingest(false))
	mux.HandleFunc("POST /api/replay", s.ingest(true))
	mux.HandleFunc("POST /api/attach", s.attachDocker)
	mux.HandleFunc("POST /api/k8s/attach", s.attachKube)
	mux.HandleFunc("POST /api/deep", s.deep)
	mux.HandleFunc("POST /api/detach", s.detach)
	mux.HandleFunc("GET /", s.serveViewer)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost(r.Host) || !loopbackHost(r.RemoteAddr) {
			fail(w, http.StatusForbidden, "Glassbox accepts localhost connections only")
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
				fail(w, http.StatusForbidden, "collector operations require a local client")
				return
			}
			if client.NeedsControl(r.URL.Path) && (controlToken == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+controlToken)) != 1) {
				fail(w, http.StatusUnauthorized, "recorder control credential required")
				return
			}
			if !strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]), "application/json") {
				fail(w, http.StatusUnsupportedMediaType, "content type must be application/json")
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func loopbackHost(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		host = address
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return strings.EqualFold(host, "localhost") || ip != nil && ip.IsLoopback()
}

func (s *server) serveViewer(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		fail(w, http.StatusNotFound, "unknown API route")
		return
	}
	// Desktop VS Code uses a vscode-webview origin. Some compatible shells
	// host the same extension webview on the VS Code CDN origin.
	w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self' vscode-webview: vscode-file://vscode-app https://*.vscode-cdn.net")
	if s.viewer == nil {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = fmt.Fprintln(w, "Build the graphical companion with make build.")
		return
	}
	s.viewer.ServeHTTP(w, r)
}

func jsonValue(w http.ResponseWriter, result any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}

func fail(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
}

func (s *server) events(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	run := q.Get("run")
	if !core.ValidID(run) {
		fail(w, http.StatusBadRequest, "provide a valid run")
		return
	}
	after, limit := uint64(0), 1000
	var err error
	if raw := q.Get("after"); raw != "" {
		after, err = strconv.ParseUint(raw, 10, 64)
	}
	if err == nil && q.Get("limit") != "" {
		limit, err = strconv.Atoi(q.Get("limit"))
	}
	if err != nil || limit < 1 {
		fail(w, http.StatusBadRequest, "invalid after or limit")
		return
	}
	jsonValue(w, s.store.Resume(run, after, min(limit, 2048), q.Get("generation")))
}

func (s *server) event(w http.ResponseWriter, r *http.Request) {
	event, ok := s.store.Event(r.URL.Query().Get("run"), r.URL.Query().Get("id"))
	if !ok {
		fail(w, http.StatusNotFound, "event has expired or does not exist")
		return
	}
	jsonValue(w, event)
}

func (s *server) record(w http.ResponseWriter, r *http.Request) {
	run := r.URL.Query().Get("run")
	page := s.store.Events(run, 0, 250000)
	if len(page.Events) == 0 {
		fail(w, http.StatusNotFound, "run has expired or does not exist")
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-Glassbox-First-Sequence", strconv.FormatUint(page.Oldest, 10))
	w.Header().Set("X-Glassbox-Retention-Loss", strconv.FormatUint(page.Dropped, 10))
	writer := bufio.NewWriter(w)
	encoder := json.NewEncoder(writer)
	for _, event := range page.Events {
		if err := encoder.Encode(event); err != nil {
			return
		}
	}
	_ = writer.Flush()
}

func (s *server) ingest(replay bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case s.inflight <- struct{}{}:
			defer func() { <-s.inflight }()
		default:
			fail(w, http.StatusServiceUnavailable, "ingest queue busy")
			return
		}
		reader := http.MaxBytesReader(w, r.Body, 12<<20)
		raw, err := io.ReadAll(reader)
		if err != nil {
			fail(w, http.StatusRequestEntityTooLarge, "body exceeds 12 MiB")
			return
		}
		raw = bytes.TrimSpace(raw)
		var events []core.Event
		if len(raw) > 0 && raw[0] == '[' {
			err = json.Unmarshal(raw, &events)
		} else {
			events = make([]core.Event, 1)
			err = json.Unmarshal(raw, &events[0])
		}
		if err != nil || len(events) == 0 {
			fail(w, http.StatusBadRequest, "expected one event or a nonempty array of events")
			return
		}
		accepted, err := s.store.Add(events, replay)
		if err != nil {
			status := http.StatusBadRequest
			if errors.Is(err, core.ErrRunCapacity) {
				status = http.StatusServiceUnavailable
			}
			fail(w, status, err.Error())
			return
		}
		jsonValue(w, struct {
			Accepted int `json:"accepted"`
		}{accepted})
	}
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(dst)
	if err == nil {
		var excess any
		err = decoder.Decode(&excess)
		if errors.Is(err, io.EOF) {
			return true
		}
	}
	fail(w, http.StatusBadRequest, "invalid request body")
	return false
}

func (s *server) attachDocker(w http.ResponseWriter, r *http.Request) {
	var opts runtime.DockerOptions
	if !decode(w, r, &opts) {
		return
	}
	run, err := s.manager.AttachDocker(r.Context(), opts)
	if err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	jsonValue(w, map[string]string{"run": run})
}

func (s *server) attachKube(w http.ResponseWriter, r *http.Request) {
	var opts runtime.KubeOptions
	if !decode(w, r, &opts) {
		return
	}
	run, err := s.manager.AttachKube(r.Context(), opts)
	if err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	jsonValue(w, map[string]string{"run": run})
}

func (s *server) deep(w http.ResponseWriter, r *http.Request) {
	var opts runtime.DeepOptions
	if !decode(w, r, &opts) {
		return
	}
	if err := s.manager.Deep(opts); err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	jsonValue(w, map[string]string{"run": opts.Run, "status": "requested"})
}

func (s *server) detach(w http.ResponseWriter, r *http.Request) {
	var opts struct{ Run string }
	if !decode(w, r, &opts) {
		return
	}
	if !core.ValidID(opts.Run) {
		fail(w, http.StatusBadRequest, "provide a valid run ID")
		return
	}
	jsonValue(w, map[string]int{"stopped": s.manager.Detach(opts.Run)})
}
