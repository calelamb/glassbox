package client

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"

	"glassbox/internal/core"
)

func controlPath(port string) (string, error) {
	dir := os.Getenv("XDG_RUNTIME_DIR")
	if dir == "" {
		var err error
		dir, err = os.UserCacheDir()
		if err != nil {
			return "", err
		}
	}
	return filepath.Join(dir, "glassbox", "control", port), nil
}

// IssueControl creates the local control credential after the recorder has bound
// its loopback socket. It stays separate from recordings and companion URLs.
func IssueControl(address string) (string, func(), error) {
	_, port, err := net.SplitHostPort(address)
	if err != nil {
		return "", nil, err
	}
	path, err := controlPath(port)
	if err != nil {
		return "", nil, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", nil, err
	}
	token := core.NewID("control-")
	file, err := os.CreateTemp(dir, ".control-")
	if err != nil {
		return "", nil, err
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(token + "\n")
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", nil, err
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return "", nil, err
	}
	return token, func() {
		if current, err := os.ReadFile(path); err == nil && strings.TrimSpace(string(current)) == token {
			_ = os.Remove(path)
		}
	}, nil
}

func (c *Client) controlToken() (string, error) {
	if token := os.Getenv("GLASSBOX_CONTROL_TOKEN"); token != "" {
		return token, nil
	}
	port := c.Base.Port()
	if port == "" {
		port = "80"
	}
	path, err := controlPath(port)
	if err != nil {
		return "", err
	}
	token, err := os.ReadFile(path)
	if err != nil {
		return "", errors.New("recorder control credential unavailable; run this command as the recorder user")
	}
	return strings.TrimSpace(string(token)), nil
}

func NeedsControl(path string) bool {
	switch path {
	case "/api/attach", "/api/k8s/attach", "/api/deep", "/api/detach", "/api/replay":
		return true
	}
	return false
}
