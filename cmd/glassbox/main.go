package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"glassbox/internal/client"
	"glassbox/internal/core"
	"glassbox/internal/runtime"
)

var version = "0.1.0"

const help = `Glassbox · real-time sandbox inspector

Usage: glassbox <command> [options]

  serve [--listen 127.0.0.1:7337] [--state DIR]      Start the local recorder and companion
  containers [--all] [--context NAME] [--json]      Discover Docker containers
  attach CONTAINER [--run ID] [--context NAME]      Start daemon-owned Docker capture
       [--process-interval 3s] [--metrics-interval 0]
  kube containers [-n NAMESPACE] [--context NAME]   Discover pods and containers
  kube attach POD [-n NAMESPACE] [-c CONTAINER]      Attach to Kubernetes pod status
  runs [--json]                                    Show retained runs and coverage
  follow RUN [--after SEQ] [--json]                   Follow capture or retained events
  event RUN EVENT [--json]                          Inspect captured evidence
  record RUN PATH                                  Export retained evidence as JSONL (PATH "-" = stdout)
  replay PATH                                      Load a recording and print its replay run ID
  tui [RUN [EVENT]]                                Inspect a run in a native terminal
  open [RUN [EVENT]] [--print] [--zoom LEVEL]         Open or print the companion link
  deep --run ID --pid HOST_PID --seconds SECONDS    Request time-limited Linux tracing
  detach RUN                                       Stop collectors for a run
  version                                          Print the installed version

Run the recorder first. GLASSBOX_URL overrides the local client address.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := dispatch(ctx, os.Args[1:]); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, "glassbox:", err)
		os.Exit(1)
	}
}

func command(name string) *flag.FlagSet {
	f := flag.NewFlagSet(name, flag.ContinueOnError)
	f.SetOutput(os.Stderr)
	return f
}

// parseFlags allows options on either side of the positional operands.
func parseFlags(f *flag.FlagSet, args []string, minArgs, maxArgs int) ([]string, error) {
	var options, positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if len(arg) < 2 || arg[0] != '-' {
			positional = append(positional, arg)
			continue
		}
		options = append(options, arg)
		name, _, inline := strings.Cut(strings.TrimLeft(arg, "-"), "=")
		spec := f.Lookup(name)
		if spec == nil || inline {
			continue
		}
		if boolean, ok := spec.Value.(interface{ IsBoolFlag() bool }); ok && boolean.IsBoolFlag() {
			continue
		}
		if i+1 < len(args) {
			i++
			options = append(options, args[i])
		}
	}
	if err := f.Parse(options); err != nil {
		return nil, err
	}
	if len(positional) < minArgs || len(positional) > maxArgs {
		return nil, fmt.Errorf("invalid arguments for %s (see glassbox help)", f.Name())
	}
	return positional, nil
}

func dispatch(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(help)
		return nil
	}
	name, args := args[0], args[1:]
	if name == "version" || name == "--version" {
		fmt.Println("glassbox", version)
		return nil
	}
	if name == "serve" {
		return serve(ctx, args)
	}
	if name == "containers" || name == "ps" {
		f := command(name)
		contextName := f.String("context", "", "Docker context")
		all := f.Bool("all", false, "include stopped containers")
		machine := f.Bool("json", false, "machine-readable output")
		if _, err := parseFlags(f, args, 0, 0); err != nil {
			return err
		}
		containers, err := runtime.ListDocker(ctx, *contextName, *all)
		if err != nil {
			return err
		}
		if *machine {
			return outputJSON(containers)
		}
		fmt.Println("CONTAINER     NAME                      STATUS")
		for _, item := range containers {
			fmt.Printf("%-13s %-25s %s\n", item.ID[:min(len(item.ID), 12)], item.Name, item.Status)
		}
		return nil
	}
	c, err := client.New(os.Getenv("GLASSBOX_URL"))
	if err != nil {
		return err
	}
	switch name {
	case "attach":
		f := command(name)
		run := f.String("run", "", "choose run ID")
		contextName := f.String("context", "", "Docker context")
		process := f.String("process-interval", "3s", "Docker process snapshot interval (0 disables)")
		metrics := f.String("metrics-interval", "0", "Docker metrics interval (0 disables)")
		pos, err := parseFlags(f, args, 1, 1)
		if err != nil {
			return err
		}
		opts := runtime.DockerOptions{Container: pos[0], Run: *run, Context: *contextName, ProcessInterval: *process, MetricsInterval: *metrics}
		return printRun(ctx, c, "/api/attach", opts)
	case "kube":
		return kube(ctx, c, args)
	case "runs":
		f := command(name)
		machine := f.Bool("json", false, "machine-readable output")
		if _, err := parseFlags(f, args, 0, 0); err != nil {
			return err
		}
		runs, err := c.Runs(ctx)
		if err != nil {
			return err
		}
		if *machine {
			return outputJSON(runs)
		}
		for _, item := range runs {
			fmt.Printf("%s  %s  %s  %d events, %d expired\n", item.ID, item.Name, item.Mode, item.Retained, item.Dropped)
			for _, source := range item.Sources {
				fmt.Printf("  %s  %s  %s  %s  %d journal drops\n", source.Name, source.Status, source.Sampling, strings.Join(source.Classes, ","), source.Dropped)
			}
		}
		return nil
	case "follow":
		f := command(name)
		machine := f.Bool("json", false, "newline-delimited JSON")
		cursor := f.Uint64("after", 0, "resume after sequence")
		pos, err := parseFlags(f, args, 1, 1)
		if err != nil {
			return err
		}
		return follow(ctx, c, pos[0], *cursor, *machine)
	case "event":
		f := command(name)
		_ = f.Bool("json", false, "machine-readable output (default)")
		pos, err := parseFlags(f, args, 2, 2)
		if err != nil {
			return err
		}
		event, err := c.Event(ctx, pos[0], pos[1])
		if err != nil {
			return err
		}
		return outputJSON(event)
	case "open":
		f := command(name)
		printOnly := f.Bool("print", false, "print the URL")
		zoom := f.Int("zoom", 0, "inspection level 1–4")
		pos, err := parseFlags(f, args, 0, 2)
		if err != nil {
			return err
		}
		return openCompanion(ctx, c, pos, *zoom, *printOnly)
	case "tui":
		pos, err := parseFlags(command(name), args, 0, 2)
		if err != nil {
			return err
		}
		return terminal(ctx, c, pos)
	case "record":
		pos, err := parseFlags(command(name), args, 2, 2)
		if err != nil {
			return err
		}
		return record(ctx, c, pos[0], pos[1])
	case "replay":
		pos, err := parseFlags(command(name), args, 1, 1)
		if err != nil {
			return err
		}
		return replay(ctx, c, pos[0])
	case "deep":
		f := command(name)
		run := f.String("run", "", "existing run ID")
		pid := f.Int("pid", 0, "host process ID")
		seconds := f.Int("seconds", 15, "window (1–120 seconds)")
		if _, err := parseFlags(f, args, 0, 0); err != nil {
			return err
		}
		result := map[string]string{}
		err := c.JSON(ctx, "/api/deep", nil, runtime.DeepOptions{Run: *run, PID: *pid, Seconds: *seconds}, &result)
		if err != nil {
			return err
		}
		return outputJSON(result)
	case "detach":
		pos, err := parseFlags(command(name), args, 1, 1)
		if err != nil {
			return err
		}
		result := map[string]int{}
		err = c.JSON(ctx, "/api/detach", nil, map[string]string{"run": pos[0]}, &result)
		if err != nil {
			return err
		}
		return outputJSON(result)
	default:
		return fmt.Errorf("unknown command %q (see glassbox help)", name)
	}
}

func kube(ctx context.Context, c *client.Client, args []string) error {
	if len(args) == 0 {
		return errors.New("use kube containers or kube attach")
	}
	f := command("kube " + args[0])
	contextName := f.String("context", "", "Kubernetes context")
	namespace := f.String("n", "", "namespace")
	f.StringVar(namespace, "namespace", "", "namespace")
	if args[0] == "containers" {
		machine := f.Bool("json", false, "machine-readable output")
		if _, err := parseFlags(f, args[1:], 0, 0); err != nil {
			return err
		}
		items, err := runtime.ListKube(ctx, *contextName, *namespace)
		if err != nil {
			return err
		}
		if *machine {
			return outputJSON(items)
		}
		for _, item := range items {
			fmt.Printf("%s/%s  %s  %s  %s\n", item.Namespace, item.Pod, item.Container, item.State, item.ID)
		}
		return nil
	}
	if args[0] != "attach" {
		return errors.New("use kube containers or kube attach")
	}
	container := f.String("c", "", "container name")
	f.StringVar(container, "container", "", "container name")
	run := f.String("run", "", "choose run ID")
	pos, err := parseFlags(f, args[1:], 1, 1)
	if err != nil {
		return err
	}
	return printRun(ctx, c, "/api/k8s/attach", runtime.KubeOptions{Namespace: *namespace, Context: *contextName, Pod: pos[0], Container: *container, Run: *run})
}

func outputJSON(value any) error {
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(value)
}

func printRun(ctx context.Context, c *client.Client, path string, opts any) error {
	var result struct{ Run string }
	if err := c.JSON(ctx, path, nil, opts, &result); err != nil {
		return err
	}
	fmt.Println(result.Run)
	return nil
}

func follow(ctx context.Context, c *client.Client, run string, cursor uint64, machine bool) error {
	if !core.ValidID(run) {
		return errors.New("invalid run ID")
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	out := json.NewEncoder(os.Stdout)
	failed := 0
	generation := ""
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
		page, err := c.Events(ctx, run, cursor, generation)
		if err != nil {
			if failed == 0 {
				log.Printf("capture disconnected: %v", err)
			}
			failed++
			timer.Reset(time.Second)
			continue
		}
		failed = 0
		if page.Reset {
			log.Print("capture cursor reset; replaying retained events")
			cursor = 0
		}
		generation = page.Generation
		if len(page.Events) > 0 && page.Oldest > cursor+1 {
			log.Printf("retention gap: first available sequence %d", page.Oldest)
		}
		for _, event := range page.Events {
			if machine {
				if err := out.Encode(event); err != nil {
					return err
				}
			} else {
				target := ""
				if event.Target != nil {
					target = event.Target.Name
				}
				fmt.Printf("%s  %-11s %-18s %-20s %s %s\n", event.TS.Local().Format("15:04:05.000"), event.Kind, event.Actor.Name, event.Operation, target, event.ID)
			}
		}
		cursor = page.Next
		wait := 150 * time.Millisecond
		if len(page.Events) >= 2048 {
			wait = 0
		}
		timer.Reset(wait)
	}
}

func number(value int) string { return strconv.Itoa(value) }
