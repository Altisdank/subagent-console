# Subagent Console for Claude

See every subagent Claude Code starts, open any one of them, and read all of what it did: the task it was given, each step with its result, its thinking when Claude Code saved it, and its final report. Live while the subagents work, and afterwards.

```
/plugin install subagent-console --marketplace Altisdank/subagent-console
```

Start a new session, then type one of these, or ask Claude to "show my subagents":

| Type | What happens |
| --- | --- |
| `/subagents` | Opens a pane beside the chat, as a list or as pods. Needs Claude Code 2.1.333 or newer. |
| `/subagent-console` | Claude picks the best way to show your subagents in this session. |
| `/subagent-console:open` | Opens the full page in your browser. Needs Node.js 18.3 or newer. |
| `/subagent-console:snapshot` | Saves the conversation as one HTML file. |
| `/subagent-console:stop` | Stops the page that `open` started. |

In a cloud session the page in your browser cannot reach the logs, so Claude gives you a saved page instead.

It only reads the logs Claude Code already keeps. It never changes them, cannot steer a subagent, and uploads nothing. Look through a saved page before you share it: text that looks like passwords and keys is masked, but the rest of what the subagents read and wrote is in it.

Other ways to install it, a list of where it works, and help: https://github.com/Altisdank/subagent-console

MIT license. An independent community tool, not affiliated with Anthropic.
