"""Convert supported agent hooks to Glassbox metadata and send it locally."""

import datetime
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import urllib.parse
import uuid

TOOL_EVENTS = {
    "PreToolUse": ("start", None),
    "PostToolUse": ("finish", None),
    "PostToolUseFailure": ("finish", "error"),
    "PermissionDenied": ("finish", "denied"),
}
LIFECYCLE_EVENTS = {
    "SessionStart": ("session", "start"),
    "SessionEnd": ("session", "finish"),
    "SubagentStart": ("subagent", "start"),
    "SubagentStop": ("subagent", "finish"),
}
LABELS = {"codex": "Codex", "claude": "Claude Code", "antigravity": "Antigravity"}
ANTIGRAVITY_EVENTS = {"SessionStart", "PreToolUse", "PostToolUse"}
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:@~+-]{0,191}")
MAX_HOOK_BYTES = 4 * 1024 * 1024
REQUEST_TIMEOUT = 0.2


def identifier(value):
    return value if isinstance(value, str) and IDENTIFIER.fullmatch(value) else None


def stable_id(*parts):
    return hashlib.sha256("\x00".join(parts).encode("utf-8")).hexdigest()[:32]


def normalize(host, payload, antigravity_hook=None):
    if not isinstance(payload, dict):
        return None
    if host == "antigravity":
        if payload.get("hookEventName") != antigravity_hook:
            return None
        tool_call = payload.get("toolCall")
        if not isinstance(tool_call, dict):
            tool_call = {}
        payload = {
            "hook_event_name": antigravity_hook,
            "session_id": payload.get("conversationId"),
            "tool_name": tool_call.get("name"),
            "tool_use_id": tool_call.get("id"),
            "failed": bool(payload.get("error")),
        }
    hook = payload.get("hook_event_name")
    session = identifier(payload.get("session_id"))
    if not isinstance(hook, str) or not session:
        return None

    subagent = identifier(payload.get("agent_id"))
    actor = {"id": f"{host}:{stable_id(session, subagent or '')}", "name": LABELS[host], "kind": "agent"}
    if subagent:
        actor_type = identifier(payload.get("agent_type"))
        actor["name"] = actor_type or f"{LABELS[host]} subagent {actor['id'][-8:]}"

    event = {
        "version": 1,
        "id": f"{host}:{uuid.uuid4().hex}",
        "runId": identifier(os.environ.get("GLASSBOX_RUN")) or session,
        "sandboxId": identifier(os.environ.get("GLASSBOX_SANDBOX")) or "local",
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "actor": actor,
        "source": f"{host}.hook",
        "evidence": {"detail": hook},
    }
    if hook in LIFECYCLE_EVENTS:
        operation, phase = LIFECYCLE_EVENTS[hook]
        if operation == "subagent" and not subagent:
            return None
        return event | {"kind": "lifecycle", "operation": operation, "phase": phase}

    if hook not in TOOL_EVENTS:
        return None
    if host != "claude" and hook in {"PostToolUseFailure", "PermissionDenied"}:
        return None
    phase, outcome = TOOL_EVENTS[hook]
    if hook == "PostToolUse":
        # Codex sends this hook after nonzero Bash exits too.
        outcome = "unknown" if host == "codex" else "ok"
        if host == "antigravity" and payload["failed"]:
            outcome = "error"
    tool = identifier(payload.get("tool_name"))
    if not tool:
        return None
    event.update(kind="tool", operation=tool, phase=phase)
    if outcome:
        event["outcome"] = outcome
    tool_use = identifier(payload.get("tool_use_id"))
    if tool_use:
        event["correlationId"] = f"{host}:{stable_id(session, tool_use)}"
    return event


def endpoint():
    config = urllib.parse.urlsplit(os.environ.get("GLASSBOX_URL") or "http://127.0.0.1:7337")
    if (
        config.scheme != "http"
        or config.hostname not in {"127.0.0.1", "::1", "localhost"}
        or config.username is not None
        or config.password is not None
        or config.path not in {"", "/"}
        or config.query
        or config.fragment
    ):
        return None
    port = config.port or 80
    host = "127.0.0.1" if config.hostname == "localhost" else config.hostname
    return host, port


def deliver(data):
    target = endpoint()
    if not target:
        return
    connection = http.client.HTTPConnection(*target, timeout=REQUEST_TIMEOUT)
    try:
        connection.request("POST", "/api/events", data, {"Content-Type": "application/json"})
        connection.getresponse().close()
    finally:
        connection.close()


def enqueue(data):
    # Codex waits for its hook command. The short-lived child owns the HTTP
    # request and cannot keep the hook host's stdin/stdout/stderr pipes open.
    detach = {"start_new_session": True} if os.name == "posix" else {
        "creationflags": subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    }
    child = subprocess.Popen(
        [sys.executable, "-I", __file__, "--deliver"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **detach,
    )
    with child.stdin:
        child.stdin.write(data)


def main():
    if len(sys.argv) < 2:
        return
    mode = sys.argv[1]
    if mode == "--deliver":
        deliver(sys.stdin.buffer.read(8192))
        return
    if mode not in LABELS:
        return
    antigravity_hook = None
    if mode == "antigravity":
        if len(sys.argv) != 3 or sys.argv[2] not in ANTIGRAVITY_EVENTS:
            return
        antigravity_hook = sys.argv[2]
        # 'allow' delegates to the next hook or normal policy.
        print('{"decision":"allow"}' if antigravity_hook == "PreToolUse" else "{}")
    source = sys.stdin.buffer.read(MAX_HOOK_BYTES + 1)
    if len(source) > MAX_HOOK_BYTES:
        return
    event = normalize(mode, json.loads(source), antigravity_hook)
    if event:
        if event.get("outcome") == "denied":
            decision = event | {
                "id": event["id"] + "-policy",
                "kind": "policy",
                "phase": "instant",
                "evidence": event["evidence"] | {"decision": "deny", "component": "Claude Code"},
            }
            payload = [event | {"outcome": "error"}, decision]
        else:
            payload = event
        enqueue(json.dumps(payload, separators=(",", ":")).encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        # This is best-effort observation. The hook always exits silently.
        pass
