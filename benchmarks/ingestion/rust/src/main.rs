use serde::Deserialize;
use std::collections::HashMap;
use std::io::{self, BufRead};

#[derive(Deserialize)]
struct Identity {
    id: String,
    name: String,
    kind: String,
    pid: usize,
}

#[derive(Deserialize)]
struct Target {
    kind: String,
    name: String,
    path: String,
    line: usize,
    host: String,
    port: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    version: usize,
    id: String,
    run_id: String,
    sandbox_id: String,
    ts: String,
    actor: Identity,
    kind: String,
    operation: String,
    phase: String,
    target: Target,
    outcome: String,
    source: String,
    correlation_id: String,
    evidence: HashMap<String, String>,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = io::stdin().lock();
    let mut line = String::new();
    let mut count = 0;
    let mut checksum = 0;
    while input.read_line(&mut line)? > 0 {
        let record: Event = serde_json::from_str(&line)?;
        if record.version != 1 || record.id.is_empty() || record.actor.id.is_empty() {
            return Err("invalid event".into());
        }
        count += 1;
        checksum += record.id.len()
            + record.run_id.len()
            + record.sandbox_id.len()
            + record.ts.len()
            + record.actor.id.len()
            + record.actor.name.len()
            + record.actor.kind.len()
            + record.actor.pid
            + record.kind.len()
            + record.operation.len()
            + record.phase.len()
            + record.target.kind.len()
            + record.target.name.len()
            + record.target.path.len()
            + record.target.line
            + record.target.host.len()
            + record.target.port
            + record.outcome.len()
            + record.source.len()
            + record.correlation_id.len();
        for (key, value) in record.evidence {
            checksum += key.len() + value.len();
        }
        line.clear();
    }
    println!("{count} {checksum}");
    Ok(())
}
