---
name: open
description: Open a run or pinned event in the local Glassbox companion.
argument-hint: "RUN [EVENT]"
disable-model-invocation: true
---

Use the run ID and optional event ID from the invocation. If the run ID is omitted, use the value of `GLASSBOX_RUN` if set. Ask for the run ID if neither is available.

Run `glassbox open RUN [EVENT]` with the selected IDs as individual literal arguments. Quote each argument for the shell and reject IDs beginning with a dash. If you cannot open a browser in this environment, give the exact terminal command to the user.
