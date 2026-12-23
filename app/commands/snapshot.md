---
description: Save a Subagent Console snapshot - one HTML file with every subagent of this session and its whole workflow up to now
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *)
disable-model-invocation: true
---

Make a Subagent Console snapshot for the person now. It shows Claude Code subagents, so it works in a Claude Code session only; in a plain chat, say so and stop.

Run this once with your shell tool (Bash or PowerShell, the line is the same), exactly as written:

    node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" snapshot

It prints a short report that begins with `SUBAGENT-CONSOLE-RESULT`. Then answer in the person's language, in two or three plain sentences:

- The report has `file:` - that is the snapshot. Do not read it yourself: it can be several megabytes. If `mode:` is `cloud`, call `SendUserFile` with that file and `display: "render"`. If `mode:` is `local`, it was opened in their browser unless `browser:` says otherwise; give them the file's full path.
- Say that it is a copy from this moment. Things that look like passwords and keys are masked, but everything else the agents read and wrote is in it, so they should share it only with people who may see that.
- The report says `result: error`, or `node` was not found - say why in one sentence.
