// Ingestion microbenchmark, deliberately independent of the collector.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"log"
	"os"
)

type identity struct {
	ID   string
	Name string
	Kind string
	PID  int
}

type target struct {
	Kind string
	Name string
	Path string
	Line int
	Host string
	Port int
}

type event struct {
	Version       int
	ID            string
	RunID         string
	SandboxID     string
	TS            string
	Actor         identity
	Kind          string
	Operation     string
	Phase         string
	Target        target
	Outcome       string
	Source        string
	CorrelationID string
	Evidence      map[string]string
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var count, checksum int
	for scanner.Scan() {
		var record event
		if err := json.Unmarshal(scanner.Bytes(), &record); err != nil {
			log.Fatal(err)
		}
		if record.Version != 1 || record.ID == "" || record.Actor.ID == "" {
			log.Fatal("invalid event")
		}
		count++
		checksum += len(record.ID) + len(record.RunID) + len(record.SandboxID) + len(record.TS) +
			len(record.Actor.ID) + len(record.Actor.Name) + len(record.Actor.Kind) + record.Actor.PID +
			len(record.Kind) + len(record.Operation) + len(record.Phase) + len(record.Target.Kind) +
			len(record.Target.Name) + len(record.Target.Path) + record.Target.Line + len(record.Target.Host) +
			record.Target.Port + len(record.Outcome) + len(record.Source) + len(record.CorrelationID)
		for key, value := range record.Evidence {
			checksum += len(key) + len(value)
		}
	}
	if err := scanner.Err(); err != nil {
		log.Fatal(err)
	}
	fmt.Println(count, checksum)
}
