// Package client defines the CLI and terminal client's daemon transport.
package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"glassbox/internal/core"
)

const DefaultURL = "http://127.0.0.1:7337"

type Client struct {
	Base *url.URL
	HTTP *http.Client
}

func New(address string) (*Client, error) {
	if address == "" {
		address = DefaultURL
	}
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "http" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("GLASSBOX_URL must be an http:// localhost address")
	}
	ip := net.ParseIP(u.Hostname())
	if u.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return nil, errors.New("GLASSBOX_URL must be on loopback")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &Client{Base: u, HTTP: &http.Client{Transport: transport, Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (c *Client) URL(path string, query url.Values) string {
	u := *c.Base
	u.Path, u.RawQuery = path, query.Encode()
	return u.String()
}

func (c *Client) Request(ctx context.Context, path string, query url.Values, body any) (*http.Response, error) {
	method := http.MethodGet
	var source io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		method, source = http.MethodPost, bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.URL(path, query), source)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
		if NeedsControl(path) {
			token, err := c.controlToken()
			if err != nil {
				return nil, err
			}
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}
	result, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("connect to Glassbox at %s (start glassbox serve): %w", c.Base, err)
	}
	if result.StatusCode != http.StatusOK {
		defer result.Body.Close()
		var response struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(result.Body, 16<<10)).Decode(&response)
		return nil, fmt.Errorf("Glassbox HTTP %d: %s", result.StatusCode, strings.TrimSpace(response.Error))
	}
	return result, nil
}

func (c *Client) JSON(ctx context.Context, path string, query url.Values, body, dst any) error {
	resp, err := c.Request(ctx, path, query, body)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return json.NewDecoder(resp.Body).Decode(dst)
}

func (c *Client) Runs(ctx context.Context) ([]core.Run, error) {
	var runs []core.Run
	err := c.JSON(ctx, "/api/runs", nil, nil, &runs)
	return runs, err
}

func (c *Client) Events(ctx context.Context, run string, after uint64, generation string) (core.Page, error) {
	var page core.Page
	err := c.JSON(ctx, "/api/events", url.Values{"run": {run}, "after": {fmt.Sprint(after)}, "limit": {"2048"}, "generation": {generation}}, nil, &page)
	return page, err
}

func (c *Client) Event(ctx context.Context, run, id string) (core.Event, error) {
	var event core.Event
	err := c.JSON(ctx, "/api/event", url.Values{"run": {run}, "id": {id}}, nil, &event)
	return event, err
}
