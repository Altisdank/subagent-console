#!/usr/bin/env node
// Writes app/web/standalone.html: the whole web app in one file that opens from disk, with nothing
// installed. The file is committed, because the plugin and the zip download are used without a build.
//   node app/scripts/build-standalone.mjs           write it
//   node app/scripts/build-standalone.mjs --check   exit 1 when the committed file is not up to date
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPage, WEB_DIR } from '../server/bundle.mjs';

export const STANDALONE = path.join(WEB_DIR, 'standalone.html');

export function renderStandalone() {
  return buildPage({
    blocks: { 'sc-copy': JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'copy.json'), 'utf8')) },
    title: 'Subagent Console for Claude',
    description: 'Visar Claude Codes subagenter och allt de gjorde: uppdrag, tankar, verktyg, resultat och slutrapport. Dra mappen .claude till sidan. Allt läses i webbläsaren och inget lämnar datorn. Shows what Claude Code subagents did, read from the folder you drop on the page.',
    lang: 'sv',
    connect: "'self'", // opened through one of the two local servers it reads from there; from disk there is no 'self'
  });
}

export const isCurrent = () => fs.existsSync(STANDALONE) && fs.readFileSync(STANDALONE, 'utf8').replace(/\r\n/g, '\n') === renderStandalone().html;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--check')) {
    const ok = isCurrent();
    console.log(ok ? 'standalone.html is up to date' : 'standalone.html is out of date: run  node app/scripts/build-standalone.mjs');
    process.exitCode = ok ? 0 : 1;
  } else {
    const { html, bytes, files } = renderStandalone();
    fs.writeFileSync(STANDALONE, html);
    console.log(`wrote ${path.relative(process.cwd(), STANDALONE)} (${Math.round(bytes / 1024)} kB, ${files.length} modules)`);
  }
}
