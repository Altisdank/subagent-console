---
name: subagent-console
description: "Open the Subagent Console - see every Claude Code subagent of this session and read each one's whole workflow live - the prompt it got, its thinking, every tool call with its result, and its final report. Use when the user wants to see, watch, follow, inspect or debug subagents, agents, background agents or workflow agents, or asks why an agent's thinking is not shown, in Swedish or English, for example 'visa subagenter', 'visa mina subagenter', 'öppna subagent-konsolen', 'vad gör agenterna', 'vad håller agenterna på med', 'jag vill se vad subagenterna skriver', 'jag vill se vad de tänker', 'show my subagents', 'open the subagent console', 'what are the agents doing', 'I want to see what they think', 'let me read the agent transcripts'."
allowed-tools: mcp__subagent-console__open_pane, Bash(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" *)
---

# Subagent Console

Shows every subagent of a Claude Code session and each one's whole workflow. Answer in the language the person writes in, in plain words and two or three sentences: they may not be a developer. In a plain chat there are no subagent logs to show; say so and stop.

## Open it

1. **The pane, if this session has one.** If your tool list already shows `mcp__subagent-console__open_pane`, call it: the live Subagents pane opens beside the chat. Do not search for the tool. Then do what its answer says:
   - the pane is open: say so, add in one sentence that `/subagent-console:open` shows the same as a full page in the browser, and stop there unless the person asked for the browser, a file or a link;
   - the window is too narrow: tell the person to type `/subagents`, and stop there;
   - nothing here can draw a pane, or the call was refused or failed: go on to step 2.

2. **Otherwise run the launcher once** with your shell tool (Bash or PowerShell, the line is the same), exactly as written:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" open
   ```

   It picks the right way for this session and prints a report that begins with `SUBAGENT-CONSOLE-RESULT`:

   | The report has | What you do |
   | --- | --- |
   | `url:` | The console runs on the person's own computer and updates live. Their browser was opened unless `browser:` says otherwise. Give the url as a link. |
   | `file:` | A snapshot: one HTML file with everything up to now, not live. A cloud session gets this. Call `SendUserFile` with that file and `display: "render"`. Do not read the file yourself: it can be several megabytes. Publish it as a private artifact only if they ask for a link, for example for their phone. |
   | `result: error` | Say what the `error:` line says, and offer a way from "If it does not work". |

   One run is enough: after a `url:` do not also make a snapshot. In Swedish, for example: *Subagent-konsolen är öppen i din webbläsare: (länken). Där ser du alla subagenter och kan klicka dig in på var och en. Den uppdateras medan de jobbar.*

## Other things they may ask for

| They want | Do this |
| --- | --- |
| A file to keep or send | `node "${CLAUDE_PLUGIN_ROOT}/launch.mjs" snapshot` |
| To stop the console, or know if it is running | the same line with `stop` or `status` |
| Another session than this one | add `--session <session id>` to `open` or `snapshot` |
| "I want to see what they think" / "jag vill se vad de tänker" | See the next section. |

They can type these themselves: `/subagents` (the pane), `/subagent-console:open`, `/subagent-console:snapshot`, `/subagent-console:stop`.

## Seeing what they think

By default Claude Code saves only how long an agent thought, not the words, and what was never saved cannot be brought back. A setting turns on summaries from now on. Tell the person:

- the summary is written in English by a helper model, not word for word;
- the first line covers the main conversation and subagents that run in the background; subagents that Claude waits for, and workflow agents, also need the `env` line and a new session;
- it goes in `settings.json` in the `.claude` folder in their home folder (on Windows `%USERPROFILE%\.claude\settings.json`). A cloud session has its own copy, so there it lasts only as long as that session.

```json
{
  "showThinkingSummaries": true,
  "env": { "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT": "1" }
}
```

Offer to add it, and change the file **only after they have said yes**. Then read the file first, add these two keys, keep everything else as it is, and say what you changed.

## If it does not work

- **`node` is not found.** Offer the pane (`/subagents`, needs no Node.js), or the page `${CLAUDE_PLUGIN_ROOT}/web/standalone.html`, which they open in Chrome or Edge and drag their `.claude` folder onto, or installing Node.js LTS from nodejs.org (on Windows `winget install OpenJS.NodeJS.LTS`) and trying again in a new session.
- **They are asked to allow the command.** It starts a small page on their own computer (127.0.0.1) that reads Claude Code's own log files. Nothing is uploaded. They can allow it.
- **The path still shows `${CLAUDE_PLUGIN_ROOT}`.** The launcher is `launch.mjs`, two folders above this skill's own folder.

## What to promise, and what not

- It only reads the logs. It never changes them and cannot steer an agent.
- A snapshot is a copy from one moment. Things that look like passwords and keys are masked, but everything else the agents read and wrote is in it. Hand it to the person only, never post it elsewhere unless they ask, and keep an artifact private.
