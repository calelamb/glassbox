package httpapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"glassbox/internal/core"
	"glassbox/internal/runtime"
)

func TestAPILoopbackAndCursor(t *testing.T) {
	store, err := core.Open("", 10, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	manager := runtime.NewManager(context.Background(), store)
	defer manager.Close()
	h := New(store, manager, nil, "test-token")
	body := `{"version":1,"id":"one","runId":"run","sandboxId":"local","ts":"2026-01-01T00:00:00Z","actor":{"id":"worker","name":"worker","kind":"worker"},"kind":"file","operation":"read","phase":"instant","source":"application","evidence":{"authorization":"do-not-export"}}`
	send := func(url, payload, origin string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1"+url, nil)
		req.RemoteAddr = "127.0.0.1:12345"
		if payload != "" {
			req.Method = http.MethodPost
			req.Header.Set("Content-Type", "application/json")
			req.Body = io.NopCloser(strings.NewReader(payload))
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		out := httptest.NewRecorder()
		h.ServeHTTP(out, req)
		return out
	}
	if out := send("/api/events", body, "https://example.test"); out.Code != 403 {
		t.Fatalf("%d %s", out.Code, out.Body)
	}
	if out := send("/api/events", body, ""); out.Code != 200 || !strings.Contains(out.Body.String(), `"accepted":1`) {
		t.Fatalf("%d %s", out.Code, out.Body)
	}
	if out := send("/api/events?run=run&after=0", "", ""); out.Code != 200 || !strings.Contains(out.Body.String(), `"next":1`) {
		t.Fatalf("%d %s", out.Code, out.Body)
	}
	if out := send("/api/record?run=run", "", ""); out.Code != 200 || strings.Contains(out.Body.String(), "do-not-export") {
		t.Fatalf("%d %s", out.Code, out.Body)
	}
}

func TestPrivilegedControlRequiresLocalCredential(t *testing.T) {
	store, err := core.Open("", 10, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	manager := runtime.NewManager(context.Background(), store)
	defer manager.Close()
	handler := New(store, manager, nil, "test-control-token")
	for _, tc := range []struct {
		token  string
		status int
	}{{"", 401}, {"wrong", 401}, {"test-control-token", 200}} {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/detach", strings.NewReader(`{"run":"any"}`))
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("Content-Type", "application/json")
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if out.Code != tc.status {
			t.Fatalf("token %q: %d %s", tc.token, out.Code, out.Body)
		}
	}
}
