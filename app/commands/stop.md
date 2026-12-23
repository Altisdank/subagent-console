---
description: Stop the Subagent Console that is running on this computer
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" *), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" *)
disable-model-invocation: true
---

Stop the Subagent Console for the person now.

Run this once with your shell tool (Bash or PowerShell, the line is the same), exactly as written:

    node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs" stop

Then tell the person in one sentence, in their language, what the report's `result:` line says: `stopped` means it was running and is now stopped; `not-running` means there was nothing to stop.
