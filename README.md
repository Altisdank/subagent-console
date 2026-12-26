# Subagent Console for Claude

**See what every Claude Code subagent is doing, step by step.** Subagents are helpers that Claude Code starts for parts of a job. Open any one of them and read its task, every step and its final report, live or afterwards. Free, open source and read-only. Nothing is uploaded.

**[Website with a live demo and a short film](https://altisdank.com/subagent-console/)** · [Watch it in 88 seconds](docs/media/subagent-console-short.mp4) · [The new pods in 33 seconds](docs/media/pods-pane-short.mp4) · [Start on Windows](#start-it-on-windows-in-one-minute) · [Mac and Linux](#macos-and-linux) · [Inside Claude Code](#inside-claude-code) · [Questions](https://github.com/Altisdank/subagent-console/issues)

<a href="https://altisdank.com/subagent-console/#film"><picture>
  <source media="(min-width: 768px)" srcset="docs/images/film.gif">
  <img src="docs/images/film-phone.gif" alt="Five subagents start in Claude Code and show up in Subagent Console">
</picture></a>

## Start it on Windows in one minute

1. **Open PowerShell:** press the `Windows` key, type `powershell` and press `Enter`.
2. **Paste this line** and press `Enter`:

   ```powershell
   irm https://raw.githubusercontent.com/Altisdank/subagent-console/main/install.ps1 | iex
   ```

3. **Use Claude Code as usual.** The console opens in a window of its own, beside Claude. As soon as Claude starts a subagent, it shows up there.

Nothing to sign in to, and no administrator rights, Git or Node.js needed.

**On macOS or Linux,** with Git and [Node.js](https://nodejs.org) 18.3 or newer, run this in a terminal instead:

```
npx github:Altisdank/subagent-console
```

You can also have it [inside Claude Code](#inside-claude-code).

It shows the Claude Code sessions that run on this computer, not cloud sessions. More about that under [Where does it work?](#where-does-it-work)

- **Free and open source** (MIT). An independent community tool, not affiliated with Anthropic.
- **Read-only and private.** It reads the logs Claude Code already keeps on your computer. Nothing is uploaded.
- **Made to be read.** "Read `cancel.js`" and "Ran `npm test`" instead of raw log files.

## What you see

<picture>
  <source media="(min-width: 768px)" srcset="docs/images/overview.png">
  <img src="docs/images/site-phone.png" alt="Subagent Console: the subagents of a conversation in one list, with who is working, done, quiet or failed">
</picture>

- **All subagents of a conversation in one list:** who is working, who is done, who failed and who has gone quiet. Subagents started by other subagents, and those in workflows, are there too.
- **One subagent from start to finish:** the task it was given, what it wrote, every command and file change with the result, and the report it handed back.
- **The pods:** press **Pods** at the top to see the same subagents as people in pods, with cables that draw out what they find. The fluid glows while somebody works, and turns dull when they go quiet. Whoever is done wakes up, red means that something failed, and then the robot comes and carries them out of the picture. A dark, empty pod means that it was stopped. Click one to send the robot there and read what that subagent is doing.
- **Every conversation, in one menu.** Click the name at the top to switch between them. Earlier ones are there for as long as Claude Code keeps the logs.

| At work | Done |
| --- | --- |
| ![A subagent at work: what it wrote, what it thought and the file it is writing now](docs/images/at-work.png) | ![The final report a subagent handed back](docs/images/final-report.png) |

![The pods: every subagent as a person in a pod in a dark hall, with a name, a job and how it is going](docs/images/pods.jpg)

## Get started

### Windows

[Paste the line above in PowerShell.](#start-it-on-windows-in-one-minute) It

1. downloads Subagent Console from this page and unpacks it in `%LOCALAPPDATA%\subagent-console`
2. puts the shortcut **Subagent Console for Claude** on your desktop and in the Start menu
3. starts it. The console opens in a window of its own, without address bar or tabs, narrow and at the right edge of the screen so that it fits beside Claude. Make it wider for the full view. Next time it opens where you closed it.

After that:

- **Start it again:** use the shortcut.
- **Stop it:** close the window. The rest stops by itself. If it opened as a tab in your browser (you used `-Tab`, or have neither Edge nor Chrome), or if you used `-Lan`, close the PowerShell window called **Subagent Console for Claude** instead. It may be minimized in the taskbar.
- **Rather have it in your browser?** The address is normally `http://127.0.0.1:4477`. To open a browser tab from the start, use this line in PowerShell:
  ```powershell
  & "$env:LOCALAPPDATA\subagent-console\Start-Subagent-Console.cmd" -Tab
  ```
- **Update it:** stop it, then paste the same line again.
- **Remove it:** stop it, then paste the line below. It removes the folder and the shortcuts, never your Claude Code logs.

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Altisdank/subagent-console/main/install.ps1))) -Uninstall
```

The window is drawn by Microsoft Edge (or Chrome), which Windows already has. You never sign in to anything. Without Node.js the console runs on a small built-in server. With [Node.js](https://nodejs.org) 18.3 or newer it uses the full one, which is faster. It picks the right one by itself.

> Every change is tested automatically on Windows: installing, starting with and without Node.js, updating and removing, in Windows PowerShell 5.1 and PowerShell 7. Those tests do not open the window itself, and it has **not been tried on many people's own computers yet**. If something goes wrong, please [open an issue](https://github.com/Altisdank/subagent-console/issues). Never attach real logs: they can hold private things.

### macOS and Linux

With Node.js 18.3 or newer and Git (this works on Windows too):

```
npx github:Altisdank/subagent-console
```

To stop it, close the window. If it opened in your browser, or you used `--tab` or `--lan`, press `Ctrl` + `C` in the terminal instead. Add `--help` to see every option.

### Without installing anything

Download the ZIP (**Code > Download ZIP**) and unpack it. Then

- on Windows, double-click `Start-Subagent-Console.cmd` (Windows may first ask whether you trust a downloaded file), or
- on any computer, open `app/web/standalone.html` in Chrome or Edge and choose your `.claude` folder. It is `C:\Users\<your name>\.claude` on Windows and `~/.claude` on macOS and Linux. This way you see everything up to now. Choose the folder again to see what is new.

### Inside Claude Code

As a plugin, it can open a pane beside the chat. In a Claude Code session in the terminal (needs Git):

```
/plugin install subagent-console --marketplace Altisdank/subagent-console
```

Start a new session, then type one of these, or just ask Claude to "show my subagents":

| Type | What happens |
| --- | --- |
| `/subagents` | Opens the pane beside the chat. Needs Claude Code 2.1.333 or newer, no Node.js. |
| `/subagent-console` | Claude picks the best way to show your subagents in this session. |
| `/subagent-console:open` | Opens the full page in a window of its own. Needs Node.js. |
| `/subagent-console:snapshot` | Saves the conversation as one HTML file. Needs Node.js. |
| `/subagent-console:stop` | Stops the page that `open` started. |

In the pane, press **Pods** (or the key `v` in a terminal) to see everybody as people in pods, and **List** to go back. Claude is the glowing core, with light in the hoses of those at work. In the desktop app everyone has a name and a job: press a pod and the robot goes there, with its assignment and latest steps right below. Whoever fails is carried up and out of the picture, and the pod stays red and empty. In a terminal they are coarse pixels, and the robot holds whoever has just failed until the pod is empty.

| The pictures it draws in the desktop app | In a terminal |
| --- | --- |
| ![A dark hall with a glowing core and pods on both sides, each with a name and a job. The robot holds the chosen one, and its assignment and work log stand below](docs/images/pane-pods.jpg) | ![Pods and the core in coarse pixels in a terminal](docs/images/pane-terminal.png) |

- **To update or remove it,** run `claude plugin update subagent-console@subagent-console` or `claude plugin uninstall subagent-console@subagent-console` in your terminal.
- **Claude desktop app:** `/plugin` does not run there. Click **+** beside the message box, then **Plugins**, **Add marketplace**, type `Altisdank/subagent-console`, and add the plugin.
- **Cloud sessions** (claude.ai/code, or in the desktop app): add it to your Claude account instead. On [claude.ai/customize/plugins](https://claude.ai/customize/plugins) choose **Add > Add marketplace**, type `Altisdank/subagent-console`, and add the plugin. It is there from your next new session.

## Where does it work?

There are three ways to look, and they show the same subagents and steps:

- **The pane** opens inside Claude Code, beside the chat. It comes with the plugin.
- **The page** opens in a window of its own, so you can have it beside Claude or on a second screen. It works in any browser too.
- **A saved page** is one HTML file with everything up to that moment. It opens in any browser, also without internet, and does not update. [How to save one](#good-to-know)

✅ tested · 🟡 should work, not tested yet · ❓ unknown · ❌ does not work

| Where you use Claude Code | Pane | Page in its own window | Saved page |
| --- | --- | --- | --- |
| **PowerShell on Windows** | 🟡 | ✅ the page, with or without Node.js, 🟡 its own window | ✅ needs Node.js |
| **Terminal on Linux or macOS** | ✅ Linux, 🟡 macOS | ✅ the page, 🟡 its own window on macOS | ✅ |
| **Claude desktop app**, session on your computer | 🟡 not in WSL or SSH sessions | 🟡 reads the same logs | 🟡 |
| **Claude desktop app**, cloud session | 🟡 it loads there, but the app may not show panes in every session | ❌ the logs are in the cloud, not on your computer | 🟡 Claude hands it to you in the chat |
| **claude.ai/code in a browser**, cloud session | ❓ | ❌ same reason | 🟡 |
| **Claude app on your phone** | ❓ do not count on it | ❌ but see below | 🟡 tested at phone size, not on a real phone |
| **VS Code** | 🟡 | 🟡 | 🟡 |

**On your phone,** you can follow a session that runs on your computer. On Windows, paste this in PowerShell (needs Node.js):

```powershell
& "$env:LOCALAPPDATA\subagent-console\Start-Subagent-Console.cmd" -Lan
```

On macOS and Linux, run `npx github:Altisdank/subagent-console --lan`. Then open the address it shows for the phone, on the same Wi-Fi. The address holds an access code. Do this only on a network you trust.

<img src="docs/images/phone.png" width="640" alt="The list of subagents and one subagent at work, at phone size">

## Seeing what they think

Normally Claude Code saves only **how long** a subagent thought, not what. The console then shows just that. You can ask Claude Code to save a short summary from now on. On Windows, after installing, paste this in PowerShell:

```powershell
& "$env:LOCALAPPDATA\subagent-console\Start-Subagent-Console.cmd" -EnableThinking
```

It tells you what it will change, asks first, and keeps a copy of the old file. Or add these two settings yourself to `settings.json` in your `.claude` folder (`C:\Users\<your name>\.claude` on Windows, `~/.claude` on macOS and Linux):

```json
{
  "showThinkingSummaries": true,
  "env": { "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT": "1" }
}
```

- The first line, the one `-EnableThinking` adds, covers the main conversation and subagents that work in the background.
- The `env` line is also needed for subagents in workflows and those Claude waits for.
- You get a summary in English, not every word. It applies to new sessions. Old logs cannot be filled in.

## Privacy

- Only programs on your own computer can reach the page, unless you start it with `--lan`. There is no account, no tracking and no request to any other site.
- **On a computer you share,** other people get a console of their own. But while yours runs, someone who is signed in at the same time can open its address too. To ask for an access code, start it with `npx github:Altisdank/subagent-console --token`.
- It never changes a log. The only Claude Code file it can change is `settings.json`, when you run `-EnableThinking` and say yes.
- **Look through a saved page before you share it.** Text that looks like passwords and keys is masked, but that can miss some, and everything else the subagents read and wrote is in the file.

## Good to know

- It shows, it does not steer. You stop or redirect subagents in Claude Code as usual.
- A step appears when Claude Code has written it to the log, not word by word.
- Claude Code normally deletes logs from the terminal after 30 days. To keep the latest conversation, save it as a page. This needs Node.js. On Windows, after installing, paste this in PowerShell:
  ```powershell
  node "$env:LOCALAPPDATA\subagent-console\app\cli.mjs" --export subagents.html
  ```
  With npx: `npx github:Altisdank/subagent-console --export subagents.html`. Both say where the file is.
- The log format belongs to Claude Code and can change. After a Claude Code update, something may be missing here until Subagent Console is updated too.
- In a very long conversation, a saved page leaves out the oldest steps or shortens long results. It says where.

## If something goes wrong

| Problem | Try this |
| --- | --- |
| The install line fails and mentions `SSL/TLS` or a closed connection | This happens on an older Windows 10. Paste `[Net.ServicePointManager]::SecurityProtocol = 'Tls12'` and press `Enter`, then paste the install line again in the same window. |
| Nothing opens | On Windows, look in the taskbar for a minimized window called **Subagent Console for Claude**. It says what went wrong, or shows the address to open in your browser. On macOS and Linux, look in the terminal. |
| It finds no Claude Code logs, or stays empty | Use Claude Code once on this computer. If the logs are elsewhere, point to the folder with `--root <folder>` (`-ClaudeDir <folder>` on Windows). |
| The page says it lost contact | The console was stopped. Start it again with the shortcut. |
| Updating says a folder could not be replaced | Close the Subagent Console window first, then paste the line again. |
| Installing the plugin fails and mentions `git` | Install [Git](https://git-scm.com/downloads), open a new terminal and try again. |
| PowerShell says it is locked down | Your organization limits PowerShell. Unpack the ZIP and open `app/web/standalone.html` instead. |

## For developers

No dependencies and no build tools: Node.js 18.3 or newer and plain JavaScript.

```
git clone https://github.com/Altisdank/subagent-console.git
cd subagent-console
npm start                # the console, for your own logs
npm test                 # tests that need no browser (the others are skipped)
npm run test:browser     # tests in a real browser, needs Playwright
npm run build            # rebuilds app/web/standalone.html after a change in app/web or app/core
npm run check:mod        # checks the plugin, needs Claude Code
```

| Folder | What is in it |
| --- | --- |
| `app/` | Everything that ships, and the plugin itself |
| `app/core/` | Turns log lines into steps, the same code in Node.js and the browser |
| `app/server/`, `app/cli.mjs` | The local server and the command line |
| `app/web/` | The page |
| `app/hooks/` | The pane inside Claude Code |
| `*.ps1`, `*.cmd` | The Windows installer, launcher and built-in server |
| `test/` | Tests and invented example logs |
| `docs/` | The pictures above. `node docs/screenshots.mjs` takes them again. |

Issues and pull requests are welcome. Please never attach real logs: they can hold private things.

## License

[MIT](LICENSE). The pictures show invented example data. The 88-second film and the 33-second clip have an AI-generated voice and the music "zalek2" by Nikola Whallon, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), shortened. Claude is a trademark of Anthropic, which has no part in this project.
