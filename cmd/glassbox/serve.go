package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"glassbox/internal/client"
	"glassbox/internal/core"
	"glassbox/internal/httpapi"
	"glassbox/internal/runtime"
	"glassbox/web"
)

func serve(ctx context.Context, args []string) error {
	f := command("serve")
	listen := f.String("listen", "127.0.0.1:7337", "loopback address")
	state := f.String("state", defaultState(), "state directory, or :memory:")
	eventCap := f.Int("events", 24000, "maximum retained events per run")
	runCap := f.Int("runs", 8, "maximum retained runs")
	mib := f.Int64("journal-mib", 64, "maximum approximate rotating journal size")
	assets := f.String("assets", "", "filesystem path to built viewer (development only)")
	if _, err := parseFlags(f, args, 0, 0); err != nil {
		return err
	}
	host, _, err := net.SplitHostPort(*listen)
	ip := net.ParseIP(host)
	if err != nil || (host != "localhost" && (ip == nil || !ip.IsLoopback())) {
		return errors.New("listen address must be localhost or a loopback IP")
	}
	if *eventCap < 1 || *eventCap > 250000 || *runCap < 1 || *runCap > 64 || int64(*eventCap)*int64(*runCap) > 2_000_000 || *mib < 1 || *mib > 4096 {
		return errors.New("state limits exceed supported bounds")
	}
	journal := ""
	if *state != ":memory:" {
		if err := os.MkdirAll(*state, 0o700); err != nil {
			return err
		}
		unlock, err := stateLock(*state)
		if err != nil {
			return err
		}
		defer unlock()
		journal = filepath.Join(*state, "events.jsonl")
	}
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	defer listener.Close()
	controlToken, revoke, err := client.IssueControl(listener.Addr().String())
	if err != nil {
		return fmt.Errorf("issue private control credential: %w", err)
	}
	defer revoke()
	store, err := core.Open(journal, *eventCap, *runCap, *mib<<20)
	if err != nil {
		return err
	}
	defer func() {
		if err := store.Close(); err != nil {
			log.Printf("journal: %v", err)
		}
	}()
	manager := runtime.NewManager(ctx, store)
	defer manager.Close()
	server := &http.Server{
		Handler: httpapi.New(store, manager, web.Handler(*assets), controlToken), ReadHeaderTimeout: 2 * time.Second,
		ReadTimeout: 12 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 45 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}
	ended := make(chan error, 1)
	go func() { ended <- server.Serve(listener) }()
	fmt.Fprintf(os.Stderr, "Glassbox recorder listening on http://%s\n", listener.Addr())
	select {
	case <-ctx.Done():
		deadline, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := server.Shutdown(deadline); err != nil {
			_ = server.Close()
		}
		return nil
	case err := <-ended:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func defaultState() string {
	if state := os.Getenv("XDG_STATE_HOME"); state != "" {
		return filepath.Join(state, "glassbox")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ".glassbox-state"
	}
	return filepath.Join(home, ".local", "state", "glassbox")
}

func stateLock(state string) (func(), error) {
	lock, err := os.OpenFile(filepath.Join(state, "daemon.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = lock.Close()
		return nil, fmt.Errorf("cannot take recorder state lock (choose another --state): %w", err)
	}
	return func() { _ = lock.Close() }, nil
}
