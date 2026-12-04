package runtime

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"glassbox/internal/core"
)

type DeepOptions struct {
	Run     string `json:"run"`
	PID     int    `json:"pid"`
	Seconds int    `json:"seconds"`
}

const tracedSyscalls = "open,openat,newfstatat,statx,unlink,unlinkat,rename,renameat,renameat2,connect,clone,clone3,execve,exit_group"
const traceSampling = "selected metadata syscalls during the requested window"

func procActor(pid int) (core.Actor, error) {
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return core.Actor{}, err
	}
	line := string(raw)
	start, end := strings.IndexByte(line, '('), strings.LastIndexByte(line, ')')
	if start < 0 || end <= start {
		return core.Actor{}, errors.New("unrecognized process identity")
	}
	fields := strings.Fields(line[end+1:])
	if len(fields) < 20 {
		return core.Actor{}, errors.New("truncated process identity")
	}
	boot, _ := os.ReadFile("/proc/sys/kernel/random/boot_id")
	id := "process-" + core.StableID(string(boot), strconv.Itoa(pid), fields[19])
	return core.Actor{ID: id, Name: line[start+1 : end], Kind: "process", PID: pid}, nil
}

func (m *Manager) Deep(options DeepOptions) error {
	if runtime.GOOS != "linux" {
		return errors.New("deep capture requires Linux")
	}
	if options.Seconds < 1 || options.Seconds > 120 || options.PID < 2 || !core.ValidID(options.Run) {
		return errors.New("provide an existing run, host PID greater than 1, and 1–120 seconds")
	}
	sandbox := ""
	for _, run := range m.store.Runs() {
		if run.ID == options.Run && run.Mode == "live" {
			sandbox = run.SandboxID
			break
		}
	}
	if sandbox == "" {
		return errors.New("run does not exist or is a recording")
	}
	actor, err := procActor(options.PID)
	if err != nil {
		return fmt.Errorf("resolve host process identity: %w", err)
	}
	emit := emitter{store: m.store, run: options.Run, sandbox: sandbox, source: "linux.strace", actor: actor}
	return m.start(options.Run, "deep", nil, func(parent context.Context) {
		traceProcess(parent, emit, time.Duration(options.Seconds)*time.Second)
	})
}

func traceProcess(parent context.Context, emit emitter, duration time.Duration) {
	pid := emit.actor.PID
	actor, err := procActor(pid)
	if err != nil || actor.ID != emit.actor.ID {
		emit.coverage("deep capture unavailable", "gap", "The selected host process identity changed.", traceSampling)
		return
	}
	// Use raw mode for execve so argv and environment are never decoded.
	args := []string{"-ttt", "-s", "256", "-e", "trace=" + tracedSyscalls, "-e", "raw=execve", "-p", strconv.Itoa(pid)}
	ctx, cancel := context.WithTimeout(parent, duration)
	defer cancel()
	cmd := exec.CommandContext(ctx, "strace", args...)
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = time.Second
	pipe, err := cmd.StderrPipe()
	if err != nil || cmd.Start() != nil {
		emit.coverage("deep capture unavailable", "gap", "Install strace and run with permission to trace the selected process.", traceSampling)
		return
	}
	scanner := bufio.NewScanner(pipe)
	scanner.Buffer(make([]byte, 4096), 65536)
	started := false
	for scanner.Scan() {
		line := scanner.Text()
		event, observed := traceEvent(emit, line)
		if !started && (observed || strings.HasPrefix(line, "strace: Process "+strconv.Itoa(pid)+" attached")) {
			started = true
			emit.coverage("deep capture began", "observed", "The tracer reported its attachment.", traceSampling)
		}
		if observed {
			emit.emit(event)
		}
	}
	if scanner.Err() != nil {
		cancel()
	}
	err = cmd.Wait()
	if !started {
		emit.coverage("deep capture unavailable", "gap", "The kernel did not confirm attachment. Check ptrace permissions and process lifetime.", traceSampling)
		return
	}
	if err != nil && ctx.Err() == nil {
		emit.coverage("deep capture interrupted", "gap", "The tracer exited before the requested window ended.", traceSampling)
	}
	emit.coverage("deep capture ended", "stopped", "", traceSampling)
}

var (
	traceLine  = regexp.MustCompile(`^(\d+)\.(\d+) ([a-zA-Z0-9_]+)\((.*)\)\s+=\s+(.*)$`)
	quoted     = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)
	socketAddr = regexp.MustCompile(`(?:inet_addr\(|inet_pton\(AF_INET6, )"([^"]+)"`)
	socketPort = regexp.MustCompile(`htons\((\d+)\)`)
)

func traceEvent(emit emitter, line string) (core.Event, bool) {
	parts := traceLine.FindStringSubmatch(line)
	if parts == nil {
		return core.Event{}, false
	}
	seconds, _ := strconv.ParseInt(parts[1], 10, 64)
	fraction := (parts[2] + "000000000")[:9]
	nanos, _ := strconv.ParseInt(fraction, 10, 64)
	when := time.Unix(seconds, nanos)
	op, args, result := parts[3], parts[4], parts[5]
	kind := "file"
	var target *core.Target
	switch op {
	case "connect":
		kind = "network"
		target = &core.Target{Kind: "socket", Name: "socket peer"}
		if address := socketAddr.FindStringSubmatch(args); address != nil {
			target.Host = address[1]
			if port := socketPort.FindStringSubmatch(args); port != nil {
				target.Port, _ = strconv.Atoi(port[1])
			}
			target.Name = net.JoinHostPort(target.Host, strconv.Itoa(target.Port))
		} else if path := quoted.FindString(args); strings.Contains(args, "AF_UNIX") && path != "" {
			target.Name, _ = strconv.Unquote(path)
		}
	case "clone", "clone3", "execve", "exit_group":
		kind = "process"
	default:
		value := quoted.FindString(args)
		if path, err := strconv.Unquote(value); err == nil {
			target = &core.Target{Kind: "file", Name: path, Path: path}
		}
	}
	event := emit.event(kind, op, when)
	event.Target = target
	event.Outcome = "ok"
	values := strings.Fields(result)
	if len(values) > 1 && values[0] == "-1" {
		event.Outcome = "error"
		if values[1] == "EINPROGRESS" {
			event.Outcome = "unknown"
		}
		event.Evidence = map[string]string{"errno": values[1]}
	} else if len(values) == 0 || values[0] == "?" {
		event.Outcome = "unknown"
	}
	return event, true
}
