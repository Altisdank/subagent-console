---
description: Open the Subagent Console - every subagent of this session and its whole workflow, live in a window of its own (a snapshot in a cloud session)
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *)
disable-model-invocation: true
---

Open the Subagent Console for the person now. It shows Claude Code subagents, so it works in a Claude Code session only; in a plain chat, say so and stop.

Run this once with your shell tool (Bash or PowerShell, the line is the same), exactly as written:

    node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" open

It prints a short report that begins with `SUBAGENT-CONSOLE-RESULT`. Then answer in the person's language, in two or three plain sentences:

- The report has `url:` - the console is running on their own computer, and it opened in a window of its own unless `browser:` says otherwise. Give the url as a link, say it updates live, and that `/subagent-console:stop` stops it.
- The report has `file:` - it is a snapshot: one HTML file with everything up to now, not live. Call `SendUserFile` with that file and `display: "render"`. Do not read the file yourself: it can be several megabytes. Publish it as a private artifact only if they ask for a link to open elsewhere.
- The report says `result: error`, or `node` was not found - say why in one sentence, then offer the Subagents pane (`/subagents`) or the page `${CLAUDE_PLUGIN_ROOT}/web/standalone.html`, which they open in Chrome or Edge, where they choose their `.claude` folder with the button.
