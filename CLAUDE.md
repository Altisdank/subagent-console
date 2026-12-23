# Working on Subagent Console for Claude

- Everything in this repository is in English, and only English: UI, pane, terminal text, docs, demo data, comments, commits. It is an international open-source project.
- The approved look is dark, warm and calm (see `docs/images/`). Keep its layout, colours and type when you change the page.
- For people who are not developers: plain words, one clear thing per row, no raw JSON in sight.
- Tell the truth. Silence is not progress and not "done"; say when something is unknown.
- Read-only, nothing leaves the computer, no runtime dependencies, no build step except `node app/scripts/build-standalone.mjs`, which must run after every change in `app/web` or `app/core`.
- Transcript text is untrusted: `textContent` only, never markup.
- `app/` is the plugin and must work when copied alone. Its version lives in `app/.claude-plugin/plugin.json`.
- Never commit real transcripts. Test data is invented (`test/fixtures/`).
- Checks: `npm test`, `npm run check:mod`.

- **Ponytail (owner's rule, 2026-12-23):** use the skill `ponytail` (`.claude/skills/ponytail/`) for every coding task: the smallest change that fully solves it, reuse what is already here, nothing nobody asked for. It is about code, never a reason to make a design, picture, sound or text poorer.
