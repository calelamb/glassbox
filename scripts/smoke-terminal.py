"""Inspect the pinned event through an actual PTY, without launching a browser."""

import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


exe, run, event = sys.argv[1:]
pid, terminal = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execv(exe, [exe, "tui", run, event])

child_exited = False
try:
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 45, 110, 0, 0))
    deadline = time.monotonic() + 8
    output = bytearray()
    while time.monotonic() < deadline and event.encode() not in output:
        ready, _, _ = select.select([terminal], [], [], 0.1)
        if ready:
            try:
                output.extend(os.read(terminal, 65536))
            except OSError as exc:
                if exc.errno != errno.EIO:
                    raise
                break
    if b"GLASSBOX" not in output or event.encode() not in output:
        raise RuntimeError(f"pinned event was not rendered in the terminal ({len(output)} output bytes)")
    os.write(terminal, b"q")
    while time.monotonic() < deadline:
        child, status = os.waitpid(pid, os.WNOHANG)
        if child:
            child_exited = True
            if os.waitstatus_to_exitcode(status):
                raise RuntimeError("terminal view exited with an error")
            break
        time.sleep(0.02)
finally:
    if not child_exited:
        os.kill(pid, signal.SIGTERM)
        os.waitpid(pid, 0)
    os.close(terminal)
