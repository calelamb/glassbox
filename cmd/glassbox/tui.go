package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/gdamore/tcell/v2"
	"glassbox/internal/client"
	"glassbox/internal/core"
)

type terminalUpdate struct {
	page core.Page
	err  error
}

type terminalState struct {
	run, selected, search, mode string
	at                          time.Time
	events, filtered            []core.Event
	searching, details          bool
	seededID                    string
	message                     string
	dropped                     uint64
	detailScroll                int
	replayAt                    time.Time
}

const terminalLimit = 24000

func terminal(ctx context.Context, c *client.Client, args []string) error {
	run, selected := "", ""
	if len(args) == 0 {
		runs, err := c.Runs(ctx)
		if err != nil {
			return err
		}
		if len(runs) == 0 {
			return errors.New("no retained runs; attach to a container first")
		}
		run = runs[0].ID
	} else {
		run = args[0]
	}
	state := terminalState{run: run, mode: "LIVE"}
	if len(args) == 2 {
		event, err := c.Event(ctx, run, args[1])
		if err != nil {
			return err
		}
		selected = event.ID
		state.selected, state.mode, state.details, state.at = selected, "PINNED", true, event.TS
		state.events = append(state.events, event)
		state.filtered = state.events
		state.seededID = selected
	}
	screen, err := tcell.NewScreen()
	if err != nil {
		return err
	}
	if err := screen.Init(); err != nil {
		return err
	}
	defer screen.Fini()
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	keys := make(chan tcell.Event, 16)
	updates := make(chan terminalUpdate, 4)
	go screen.ChannelEvents(keys, ctx.Done())
	go pollTerminal(ctx, c, run, updates)
	ticker := time.NewTicker(35 * time.Millisecond)
	defer ticker.Stop()
	state.draw(screen)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case update := <-updates:
			state.receive(update)
			state.draw(screen)
		case <-ticker.C:
			if state.mode == "REPLAY" && !time.Now().Before(state.replayAt) {
				state.advance()
				state.draw(screen)
			}
		case input, open := <-keys:
			if !open {
				return nil
			}
			switch event := input.(type) {
			case *tcell.EventResize:
				screen.Sync()
			case *tcell.EventKey:
				if state.key(event) {
					return nil
				}
			}
			state.draw(screen)
		}
	}
}

func pollTerminal(ctx context.Context, c *client.Client, run string, out chan<- terminalUpdate) {
	var after uint64
	var generation string
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		page, err := c.Events(ctx, run, after, generation)
		if err != nil || page.Reset || len(page.Events) > 0 {
			select {
			case out <- terminalUpdate{page, err}:
			case <-ctx.Done():
				return
			}
		}
		if err == nil {
			after, generation = page.Next, page.Generation
		}
		delay := 160 * time.Millisecond
		if len(page.Events) >= 2048 {
			delay = 0
		}
		timer.Reset(delay)
	}
}

func (s *terminalState) receive(update terminalUpdate) {
	if update.err != nil {
		s.message = update.err.Error()
		return
	}
	s.message = ""
	s.dropped = update.page.Dropped
	if update.page.Reset {
		var pinned []core.Event
		if s.mode == "PINNED" {
			for _, event := range s.events {
				if event.ID == s.selected {
					pinned = append(pinned, event)
					s.seededID = event.ID
					break
				}
			}
		}
		s.events = pinned
	}
	for _, incoming := range update.page.Events {
		if s.seededID == incoming.ID {
			s.events = slices.DeleteFunc(s.events, func(event core.Event) bool { return event.ID == incoming.ID })
			s.seededID = ""
		}
		s.events = append(s.events, incoming)
	}
	if len(s.events) > terminalLimit {
		start := len(s.events) - terminalLimit
		// Keep one explicitly inspected event reachable as the live tail grows.
		if s.mode == "PINNED" {
			for _, event := range s.events[:start] {
				if event.ID == s.selected {
					s.events[start-1] = event
					start--
					break
				}
			}
		}
		s.events = append([]core.Event{}, s.events[start:]...)
	}
	slices.SortStableFunc(s.events, func(a, b core.Event) int {
		if cmp := a.TS.Compare(b.TS); cmp != 0 {
			return cmp
		}
		if a.ID < b.ID {
			return -1
		}
		if a.ID > b.ID {
			return 1
		}
		return 0
	})
	s.filter()
}

func (s *terminalState) filter() {
	if s.search == "" {
		s.filtered = s.events
	} else {
		s.filtered = make([]core.Event, 0, len(s.events))
		for _, event := range s.events {
			target := ""
			if event.Target != nil {
				target = event.Target.Name + " " + event.Target.Path + " " + event.Target.Host
			}
			fields := strings.ToLower(strings.Join([]string{event.ID, event.Kind, event.Operation, event.Actor.Name, event.Source, event.Outcome, target}, " "))
			if strings.Contains(fields, strings.ToLower(s.search)) {
				s.filtered = append(s.filtered, event)
			}
		}
	}
	if s.mode == "LIVE" && len(s.filtered) > 0 {
		s.selectIndex(len(s.filtered) - 1)
	}
}

func (s *terminalState) index() int {
	for i, e := range s.filtered {
		if e.ID == s.selected {
			return i
		}
	}
	return -1
}

func (s *terminalState) selectIndex(i int) {
	if len(s.filtered) > 0 {
		e := s.filtered[max(0, min(i, len(s.filtered)-1))]
		if s.selected != e.ID {
			s.detailScroll = 0
		}
		s.selected, s.at = e.ID, e.TS
	}
}

func (s *terminalState) advance() {
	i := s.index()
	if i < 0 {
		s.selectIndex(0)
	} else if i+1 >= len(s.filtered) {
		s.mode = "PAUSED"
		return
	} else {
		s.selectIndex(i + 1)
	}
	i = s.index()
	delay := 160 * time.Millisecond
	if i >= 0 && i+1 < len(s.filtered) {
		delay = max(35*time.Millisecond, min(2*time.Second, s.filtered[i+1].TS.Sub(s.filtered[i].TS)))
	}
	s.replayAt = time.Now().Add(delay)
}

func (s *terminalState) key(event *tcell.EventKey) bool {
	if event.Key() == tcell.KeyCtrlC {
		return true
	}
	if s.searching {
		switch event.Key() {
		case tcell.KeyEsc, tcell.KeyEnter:
			s.searching = false
		case tcell.KeyBackspace, tcell.KeyBackspace2:
			runes := []rune(s.search)
			s.search = string(runes[:max(len(runes)-1, 0)])
		case tcell.KeyRune:
			if len(s.search) < 128 {
				s.search += string(event.Rune())
			}
		}
		s.filter()
		return false
	}
	i := s.index()
	switch event.Key() {
	case tcell.KeyUp, tcell.KeyLeft:
		s.mode = "PINNED"
		s.selectIndex(i - 1)
	case tcell.KeyDown, tcell.KeyRight:
		s.mode = "PINNED"
		s.selectIndex(i + 1)
	case tcell.KeyPgUp:
		if s.details {
			s.detailScroll = max(0, s.detailScroll-12)
		} else {
			s.mode = "PINNED"
			s.selectIndex(i - 20)
		}
	case tcell.KeyPgDn:
		if s.details {
			s.detailScroll += 12
		} else {
			s.mode = "PINNED"
			s.selectIndex(i + 20)
		}
	case tcell.KeyHome:
		s.mode = "PINNED"
		s.selectIndex(0)
	case tcell.KeyEnd:
		s.mode = "PINNED"
		s.selectIndex(len(s.filtered) - 1)
	case tcell.KeyEnter, tcell.KeyTab:
		s.mode = "PINNED"
		s.details = !s.details
	case tcell.KeyEsc:
		s.details = false
	case tcell.KeyRune:
		switch event.Rune() {
		case 'q':
			return true
		case '/':
			s.search, s.searching = "", true
			s.filter()
		case 'l':
			s.mode = "LIVE"
			s.selectIndex(len(s.filtered) - 1)
		case ' ':
			if s.mode == "LIVE" || s.mode == "REPLAY" {
				s.mode = "PAUSED"
			} else {
				s.mode = "LIVE"
				s.selectIndex(len(s.filtered) - 1)
			}
		case 'r':
			s.mode, s.replayAt = "REPLAY", time.Now()
			s.selectIndex(0)
		}
	}
	return false
}

func (s *terminalState) draw(screen tcell.Screen) {
	cols, rows := screen.Size()
	if cols < 1 || rows < 1 {
		return
	}
	screen.Clear()
	plain := tcell.StyleDefault.Foreground(tcell.ColorWhite)
	subtle := plain.Foreground(tcell.ColorSilver)
	accent := plain.Foreground(tcell.ColorTeal).Bold(true)
	row := func(y int, line string, style tcell.Style) {
		if y < 0 || y >= rows {
			return
		}
		for x, r := range []rune(line) {
			if x >= cols {
				break
			}
			if unicode.IsPrint(r) {
				screen.SetContent(x, y, r, nil, style)
			}
		}
	}
	row(0, " GLASSBOX   "+s.run+"   "+s.mode, accent)
	status := fmt.Sprintf(" %d events · %d expired", len(s.filtered), s.dropped)
	if !s.at.IsZero() {
		status += "   " + s.at.Local().Format("15:04:05.000")
	}
	if s.searching || s.search != "" {
		status += "   /" + s.search
	}
	if s.message != "" {
		status = " Reconnecting · " + s.message
	}
	row(1, status, subtle)
	i := s.index()
	if s.details && i >= 0 {
		metadata, _ := json.MarshalIndent(s.filtered[i], " ", "  ")
		lines := []string{}
		for _, line := range strings.Split(string(metadata), "\n") {
			runes := []rune(line)
			for len(runes) > cols {
				lines = append(lines, string(runes[:cols]))
				runes = runes[cols:]
			}
			lines = append(lines, string(runes))
		}
		height := max(rows-4, 0)
		s.detailScroll = min(s.detailScroll, max(len(lines)-height, 0))
		for i, line := range lines[s.detailScroll:min(len(lines), s.detailScroll+height)] {
			row(i+3, line, plain)
		}
	} else {
		height := max(rows-4, 1)
		start := max(0, min(i-height/2, len(s.filtered)-height))
		for y, event := range s.filtered[start:min(len(s.filtered), start+height)] {
			target := ""
			if event.Target != nil {
				target = " → " + event.Target.Name
			}
			style, indicator := plain, " "
			if event.ID == s.selected {
				style, indicator = accent.Reverse(true), ">"
			}
			line := fmt.Sprintf("%s %s  %-9s  %-12s  %s%s", indicator, event.TS.Local().Format("15:04:05.000"), event.Kind, event.Actor.Name, event.Operation, target)
			row(y+3, line, style)
		}
	}
	footer := " ↑↓ step  PgUp/PgDn scrub  Enter evidence  / filter  Space pause  R replay  L live  Q quit"
	if s.details {
		footer = " ↑↓ step  PgUp/PgDn scroll  Enter history  Space pause  R replay  L live  Q quit"
	}
	row(rows-1, footer, subtle)
	screen.Show()
}
