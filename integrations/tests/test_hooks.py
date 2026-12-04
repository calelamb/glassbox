"""Exercise the plugin adapter through its documented command entry point."""

import http.server
import json
import os
import pathlib
import queue
import subprocess
import threading
import unittest

HOOK = pathlib.Path(__file__).parents[1] / "shared" / "hook.py"


class Receiver(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        payload = json.loads(data)
        for event in payload if isinstance(payload, list) else [payload]:
            self.server.events.put((self.path, event))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *_args):
        pass


class Hooks(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
        self.server.events = queue.Queue()
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()
        self.env = os.environ | {
            "GLASSBOX_URL": f"http://127.0.0.1:{self.server.server_port}",
            "GLASSBOX_RUN": "",
            "GLASSBOX_SANDBOX": "",
            "HTTP_PROXY": "http://127.0.0.1:1",
            "NO_PROXY": "",
        }

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def invoke(self, source, event, **data):
        arguments = ["python3", str(HOOK), source]
        payload = dict(session_id="abc123", hook_event_name=event) | data
        stdout = ""
        if source == "antigravity":
            arguments.append(event)
            payload = dict(conversationId="agy-123", hookEventName=event) | data
            stdout = '{"decision":"allow"}\n' if event == "PreToolUse" else "{}\n"
        completed = subprocess.run(
            arguments,
            input=json.dumps(payload),
            env=self.env,
            capture_output=True,
            text=True,
            timeout=2,
        )
        self.assertEqual((completed.returncode, completed.stdout, completed.stderr), (0, stdout, ""))

    def receive(self):
        path, event = self.server.events.get(timeout=2)
        self.assertEqual(path, "/api/events")
        return event

    def test_codex_pairs_events_without_leaking_tool_payload(self):
        fields = {
            "tool_name": "Bash",
            "tool_use_id": "call-17",
            "tool_input": {"command": "echo secret-fixture"},
            "tool_response": "secret-fixture",
            "cwd": "/secret-fixture",
            "transcript_path": "/secret-fixture",
        }
        self.invoke("codex", "PreToolUse", **fields)
        self.invoke("codex", "PostToolUse", **fields)
        by_phase = {event["phase"]: event for event in (self.receive(), self.receive())}
        before, after = by_phase["start"], by_phase["finish"]
        self.assertEqual(before["version"], 1)
        self.assertEqual(before["runId"], "abc123")
        self.assertEqual(before["kind"], "tool")
        self.assertEqual(before["operation"], "Bash")
        self.assertEqual(before["evidence"], {"detail": "PreToolUse"})
        self.assertEqual(before["actor"]["kind"], "agent")
        self.assertEqual(after["outcome"], "unknown")
        self.assertEqual(before["correlationId"], after["correlationId"])
        self.assertNotEqual(before["id"], after["id"])
        self.assertNotIn("secret-fixture", json.dumps(by_phase))

    def test_claude_subagent_correlation_failure_and_explicit_denial(self):
        self.env.update(GLASSBOX_RUN="combined", GLASSBOX_SANDBOX="local-sandbox")
        fields = dict(tool_name="Read", tool_use_id="toolu_1", agent_id="child")
        self.invoke("claude", "SubagentStart", agent_id="child")
        self.invoke("claude", "PostToolUseFailure", **fields)
        self.invoke("claude", "PermissionDenied", reason="sensitive reason", **fields)
        events = [self.receive() for _ in range(4)]
        start = next(event for event in events if event["kind"] == "lifecycle")
        failure = next(event for event in events if event.get("outcome") == "error")
        denial = next(event for event in events if event.get("outcome") == "denied")
        self.assertEqual(start["actor"]["id"], failure["actor"]["id"])
        self.assertEqual(start["actor"]["kind"], "agent")
        self.assertEqual(failure["correlationId"], denial["correlationId"])
        self.assertEqual(denial["kind"], "policy")
        self.assertEqual(denial["evidence"]["decision"], "deny")
        self.assertTrue(any(event["kind"] == "tool" and event.get("outcome") == "error"
                            and event["evidence"]["detail"] == "PermissionDenied" for event in events))
        self.assertEqual({event["runId"] for event in events}, {"combined"})
        self.assertEqual({event["sandboxId"] for event in events}, {"local-sandbox"})
        self.assertNotIn("sensitive reason", json.dumps(events))

    def test_unsupported_payload_and_offline_receiver_are_silent(self):
        self.invoke("claude", "UserPromptSubmit", prompt="secret-fixture")
        self.env["GLASSBOX_URL"] = "http://127.0.0.1:1"
        self.invoke("codex", "SessionStart")
        self.assertTrue(self.server.events.empty())

    def test_ignores_invalid_local_endpoint(self):
        self.env["GLASSBOX_URL"] += "/another-route"
        self.invoke("codex", "SessionStart")
        self.assertTrue(self.server.events.empty())

    def test_antigravity_namespaces_camelcase_tool_metadata(self):
        fields = {
            "toolCall": {"id": "toolu_01", "name": "run_command", "args": {"CommandLine": "secret"}},
            "lastUserInput": "secret",
        }
        self.invoke("antigravity", "PreToolUse", **fields)
        self.invoke("antigravity", "PostToolUse", error="secret", **fields)
        by_phase = {event["phase"]: event for event in (self.receive(), self.receive())}
        before, after = by_phase["start"], by_phase["finish"]
        self.assertEqual(before["runId"], "agy-123")
        self.assertEqual(before["source"], "antigravity.hook")
        self.assertEqual(before["operation"], "run_command")
        self.assertEqual(after["outcome"], "error")
        self.assertEqual(before["correlationId"], after["correlationId"])
        self.assertNotIn("secret", json.dumps(by_phase))


if __name__ == "__main__":
    unittest.main()
