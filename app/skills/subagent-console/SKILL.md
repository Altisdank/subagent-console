---
name: subagent-console
description: "Open the Subagent Console - see every Claude Code subagent of this session and read each one's whole workflow live - the prompt it got, its thinking, every tool call with its result, and its final report. Use when the user wants to see, watch, follow, inspect or debug subagents, agents, background agents or workflow agents, in Swedish or English, for example 'visa subagenter', 'visa mina subagenter', 'öppna subagent-konsolen', 'subagent-konsolen', 'vad gör agenterna', 'vad håller agenterna på med', 'jag vill se vad subagenterna skriver och tänker', 'show my subagents', 'open the subagent console', 'what are the agents doing', 'what is that agent thinking', 'let me read the agent transcripts'."
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" *)
---

# Subagent Console

Lets the person see every subagent of a Claude Code session and read each one's whole workflow. Answer in the language the person writes in, in plain words: they may not be a developer.

This works in Claude Code sessions: the terminal (PowerShell too), the desktop app, VS Code and cloud sessions. In a plain chat there are no subagent logs to show; say so and stop.

## What to do

1. **Open the pane, if this session has one.** If your tool list already shows `mcp__subagent-console__open_pane`, call it: it opens the live Subagents pane beside the chat. Do not search for the tool; if you do not see it, go to step 2. After opening the pane, say in one sentence that `/subagent-console:open` shows the same as a full page in the browser, and stop there unless the person asked for the browser, a file or a link.

2. **Otherwise run the launcher once** with your shell tool (Bash or PowerShell, the line is the same), exactly as written:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" open
   ```

   It chooses the right way for this session by itself and prints a short report that begins with `SUBAGENT-CONSOLE-RESULT`. Act on it:

   | The report has | What happened | What you do |
   | --- | --- | --- |
   | `url:` | A web console is running on the person's own computer, and their browser was opened unless `browser:` says otherwise. It updates live. | Give the url as a link. Say it keeps running until they stop it. |
   | `file:` | A snapshot was written: one HTML file with everything up to now, not live. A cloud session gets this, because a page on localhost there cannot reach the person. | Call `SendUserFile` with that file and `display: "render"`. Do not read the file yourself: it can be several megabytes. Publish it as a private artifact only if the person asks for a link to open elsewhere, such as on their phone. |
   | `result: error` | Neither could be made. | Tell them what the `error:` line says and offer a fallback from the list below. |

   One run is enough: after a `url:` do not also make a snapshot. Keep the answer to two or three sentences. In Swedish, for example: *Subagent-konsolen är öppen i din webbläsare: (länken). Där ser du alla subagenter och kan klicka dig in på var och en. Den uppdateras medan de jobbar.*

## Other things the person may ask for

| They want | Run |
| --- | --- |
| A snapshot file to keep or send, also on their own computer | `node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" snapshot` |
| To stop the console on their computer | `node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" stop` |
| To know whether it is running | `node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" status` |
| Another session than this one | add `--session <session id>` to `open` or `snapshot` |

The person can type these themselves: `/subagent-console:open`, `/subagent-console:snapshot`, `/subagent-console:stop`.

## If it does not work

- **`node` is not found.** The launcher needs Node.js 18 or newer. Offer the Subagents pane (`/subagents`, which needs no Node.js); or the page `${CLAUDE_PLUGIN_ROOT}/web/standalone.html`, which they open in Chrome or Edge and point at their `.claude` folder; or installing Node.js LTS from nodejs.org (on Windows: `winget install OpenJS.NodeJS.LTS`) and trying again in a new session.
- **The person is asked to allow the command.** It starts a small web page on their own computer (address 127.0.0.1) that reads Claude Code's own log files. Nothing is uploaded. They can allow it.
- **The path above still shows `${CLAUDE_PLUGIN_ROOT}`.** Then the launcher is `scripts/launch.mjs`, two folders above this skill's own folder.

## What to promise, and what not

- It shows what Claude Code wrote to its log files: each subagent's prompt, its text, every tool call with its result, and its final report. Where Claude Code stored no thinking text, it shows that the agent thought, for how long and with how many tokens, but not the words.
- The console on their computer is live. A snapshot is a copy from one moment; make a new one to see more.
- A snapshot holds everything the agents read and wrote, which can include private data. Hand it to the person only. Never post it anywhere else unless they ask, and keep an artifact private.
- It only reads the logs. It never changes or deletes them, and it cannot steer an agent.
