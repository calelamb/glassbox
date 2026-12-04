package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"glassbox/internal/client"
	"glassbox/internal/core"
)

func openCompanion(ctx context.Context, c *client.Client, args []string, zoom int, printOnly bool) error {
	query := url.Values{}
	if len(args) > 0 {
		if !core.ValidID(args[0]) {
			return errors.New("invalid run ID")
		}
		query.Set("run", args[0])
	}
	if len(args) == 2 {
		if !core.ValidID(args[1]) {
			return errors.New("invalid event ID")
		}
		query.Set("event", args[1])
		if event, err := c.Event(ctx, args[0], args[1]); err == nil {
			query.Set("at", event.TS.Format(time.RFC3339Nano))
		}
		if zoom == 0 {
			zoom = 4
		}
	}
	if zoom != 0 {
		if zoom < 1 || zoom > 4 {
			return errors.New("zoom level must be 1–4")
		}
		query.Set("zoom", number(zoom))
	}
	link := c.URL("/", query)
	if printOnly {
		fmt.Println(link)
		return nil
	}
	binary := "xdg-open"
	if runtime.GOOS == "darwin" {
		binary = "open"
	}
	if err := exec.Command(binary, link).Start(); err != nil {
		return fmt.Errorf("open companion: %w (URL %s)", err, link)
	}
	return nil
}

func record(ctx context.Context, c *client.Client, run, path string) error {
	resp, err := c.Request(ctx, "/api/record", url.Values{"run": {run}}, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if path == "-" {
		_, err := io.Copy(os.Stdout, resp.Body)
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".glassbox-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, resp.Body)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Link(tmp.Name(), path); err != nil {
		return fmt.Errorf("create output without overwriting: %w", err)
	}
	fmt.Printf("Recorded %s (first sequence %s, retention gaps %s)\n", path, resp.Header.Get("X-Glassbox-First-Sequence"), resp.Header.Get("X-Glassbox-Retention-Loss"))
	return nil
}

func replay(ctx context.Context, c *client.Client, path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 512<<20 {
		return errors.New("replay expects a regular recording up to 512 MiB")
	}
	hash := sha256.New()
	original := ""
	if err := scanArchive(io.TeeReader(file, hash), func(e core.Event) error {
		if original == "" {
			original = e.RunID
		}
		if e.RunID != original {
			return errors.New("a recording must contain one run")
		}
		return e.Sanitize(true)
	}); err != nil {
		return err
	}
	if original == "" {
		return errors.New("recording is empty")
	}
	copyID := original[:min(len(original), 160)] + "~replay-" + hex.EncodeToString(hash.Sum(nil)[:6])
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	batch := make([]core.Event, 0, 256)
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		var result map[string]int
		err := c.JSON(ctx, "/api/replay", nil, batch, &result)
		batch = batch[:0]
		return err
	}
	err = scanArchive(file, func(e core.Event) error {
		e.RunID = copyID
		batch = append(batch, e)
		if len(batch) >= cap(batch) {
			return flush()
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err := flush(); err != nil {
		return err
	}
	fmt.Println(copyID)
	return nil
}

func scanArchive(input io.Reader, handle func(core.Event) error) error {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 4096), 128<<10)
	line := 0
	for scanner.Scan() {
		line++
		var event core.Event
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return fmt.Errorf("recording line %d has invalid JSON", line)
		}
		if err := handle(event); err != nil {
			return fmt.Errorf("recording line %d: %w", line, err)
		}
	}
	return scanner.Err()
}
