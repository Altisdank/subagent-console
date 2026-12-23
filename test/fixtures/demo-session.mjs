// The example conversation behind the README screenshots: guests of a small cabin rental get to cancel a
// booking and have their money back. Twelve subagents in mixed states, one with two helpers of its own.
// Everything is invented. Some thinking has words and some has only a time, as in real logs.
import { think, say, tool, handback, structured, spawn, interrupted, apiError } from './gen-fixtures.mjs';

const cwd = '/home/demo/cabin-booking';
const NOW = '14:32:02'; // the clock of the story; the generator moves it to the real now
const START = '14:18:00';
const sec = (hms) => { const [h, m, s] = hms.split(':').map(Number); return h * 3600 + m * 60 + s; };
const ago = (hms) => (sec(NOW) - sec(hms)) / 60;
/** `[time, step]` pairs of an agent that began at `start` (a thinking row is written when the thinking is over). */
const story = (start, pairs) => pairs.map(([time, step]) => ({ ...step, after: sec(time) - sec(start) }));

const numbered = (text, from = 1) => text.split('\n').map((l, i) => `${from + i}\t${l}`).join('\n');
const read = (file, text, extra) => tool('Read', { file_path: `${cwd}/${file}`, ...extra }, text === undefined ? undefined : numbered(text, extra && extra.offset), { secs: 0.4 });
const edit = (file, a, b) => tool('Edit', { file_path: `${cwd}/${file}`, old_string: a, new_string: b }, `The file ${cwd}/${file} has been updated.`, { secs: 0.3 });
const grep = (pattern, hits, files, rows) => tool('Grep', { pattern, path: cwd + '/src', output_mode: 'count' }, hits ? `Found ${hits} total occurrences across ${files} files.\n${rows.join('\n')}` : 'No matches found', { secs: 0.3 });
const bash = (command, out, o) => tool('Bash', { command }, out, { secs: 0.4, ...o });
const agent = (start, d) => ({ exact: true, background: !d.parent, model: 'claude-fable-5-2', minutesAgo: ago(start), ...d, steps: story(start, d.steps) });

const FILES = ['src/app.js', 'src/db.js', 'src/config.js', 'src/bookings/model.js', 'src/bookings/dates.js', 'src/bookings/price.js', 'src/cabins/model.js', 'src/cabins/photos.js', 'src/cabins/search.js',
  'src/guests/model.js', 'src/guests/login.js', 'src/legacy/reservations.js', 'src/mail/send.js', 'src/mail/templates.js', 'src/payments/client.js', 'src/payments/gateway.js', 'src/payments/receipts.js',
  'src/routes/admin.js', 'src/routes/bookings.js', 'src/routes/cabins.js', 'src/routes/guests.js', 'src/routes/payments.js', 'src/util/dates.js', 'src/util/money.js'];

const MODEL = `const db = require('../db');
const { assertFreeDates } = require('./dates');

const STATUS = ['pending', 'confirmed', 'checked_in', 'checked_out'];

// dates are ISO days, amounts are in cents
async function createBooking({ cabinId, guestId, from, to }) {
  await assertFreeDates(cabinId, from, to);
  return db.run(
    \`INSERT INTO bookings (cabin_id, guest_id, date_from, date_to, status)
     VALUES (?, ?, ?, ?, 'pending')\`,
    [cabinId, guestId, from, to]
  );
}

async function updateDates(id, from, to) {
  const booking = await db.get('SELECT * FROM bookings WHERE id = ?', [id]);
  await assertFreeDates(booking.cabin_id, from, to, id);
  return db.run('UPDATE bookings SET date_from = ?, date_to = ? WHERE id = ?', [from, to, id]);
}

module.exports = { STATUS, createBooking, updateDates };`;
const SCHEMA = `CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  cabin_id INTEGER NOT NULL,
  guest_id INTEGER NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  paid_amount INTEGER NOT NULL DEFAULT 0
);`;

function demoAgents() {
  const map = agent('14:18:05', {
    key: 'demo-map', desc: 'Map how bookings are stored', type: 'Explore', status: 'completed', big: 190, grow: [15_600, 2500],
    prompt: 'Go through the code in `cabin-booking/` and find out how a booking is stored and changed.\n\nI want to know:\n\n1. Which tables and fields are used.\n2. Where in the code a booking is created, changed and deleted.\n3. Whether there is already some support for cancelling.\n\nDo not change anything. Answer with a short report and point to files and lines.',
    steps: [
      ['14:18:10', think('', 4000)],
      ['14:18:10', say('I will start with an overview of the folders, and then look up everything that has to do with bookings.')],
      ['14:18:12', tool('Glob', { pattern: 'src/**/*.js' }, FILES.join('\n'), { secs: 0.3 })],
      ['14:18:13', grep('booking', 61, 14, ['src/bookings/model.js:19', 'src/legacy/reservations.js:11', 'src/routes/bookings.js:9', 'src/routes/admin.js:6'])],
      ['14:18:43', think('There is both `src/bookings/` and an older file, `src/legacy/reservations.js`. The old one is still imported from `routes/admin.js`, so I need to read both. Otherwise I could miss a place where bookings are written to the database.', 12_000)],
      ['14:18:44', read('src/bookings/model.js', MODEL)],
      ['14:18:46', read('src/legacy/reservations.js', "// Older booking code. Only the admin page uses it.\nconst db = require('../db');\n\nasync function adminOverride(id, fields) {\n  const names = Object.keys(fields).map((k) => `${k} = ?`).join(', ');\n  return db.run(`UPDATE bookings SET ${names} WHERE id = ?`, [...Object.values(fields), id]);\n}\n\nmodule.exports = { adminOverride };")],
      ['14:19:20', bash('sqlite3 data/dev.db ".schema bookings"', SCHEMA)],
      ['14:19:31', say('Now I have a first picture. Bookings are stored in the table `bookings`:\n\n| Field | Meaning |\n|---|---|\n| `status` | `pending`, `confirmed`, `checked_in` or `checked_out` |\n| `date_from`, `date_to` | Arrival and departure |\n| `paid_amount` | What the guest has paid, in cents |\n\nThere is **no status for a cancelled booking**. I will check whether anything else in the code removes bookings.')],
      ['14:19:40', bash('npm run db:describe', 'npm error Missing script: "db:describe"\nnpm error\nnpm error To see a list of scripts, run:\nnpm error   npm run', { error: true })],
      ['14:19:46', think('', 2000)],
      ['14:19:52', grep('DELETE FROM bookings', 2, 1, ['src/routes/admin.js:2'])],
      ['14:19:54', read('src/routes/admin.js', "router.delete('/bookings/:id', requireAdmin, async (req, res) => {\n  const { id } = req.params;\n  // note: nothing is refunded here\n  await db.run('DELETE FROM bookings WHERE id = ?', [id]);\n  res.sendStatus(204);\n});", { offset: 92, limit: 6 })],
      ['14:20:02', read('src/bookings/dates.js', "// Rules for which dates can be booked.\nconst db = require('../db');\n\nasync function assertFreeDates(cabinId, from, to, exceptId = 0) {\n  const clash = await db.get(\n    'SELECT id FROM bookings WHERE cabin_id = ? AND id != ? AND date_from < ? AND date_to > ?',\n    [cabinId, exceptId, to, from]\n  );\n  if (clash) throw new Error('These dates are taken');\n}\n\nmodule.exports = { assertFreeDates };")],
      ['14:21:58', think('', 48_000)],
      ['14:22:01', bash('git log --oneline -3 -- src/legacy/reservations.js', '3f1c9ab Move price calculation to bookings/price.js\n88d02e1 Admin: allow changing dates\n1b7e4c0 First version of bookings')],
      ['14:22:15', think('', 6000)],
      ['14:22:16', grep('paid_amount', 11, 4, ['src/bookings/price.js:4', 'src/payments/gateway.js:3', 'src/payments/receipts.js:2', 'src/routes/payments.js:2'])],
      ['14:22:26', read('src/payments/gateway.js', "const client = require('./client');\n\nasync function charge(booking, amount) {\n  return client.post('/charges', { reference: booking.id, amount });\n}\n\n// not called from anywhere yet\nasync function refund(chargeId, amount) {\n  return client.post(`/charges/${chargeId}/refunds`, { amount });\n}\n\nmodule.exports = { charge, refund };")],
      ['14:22:39', think('The gateway can already refund, but nothing calls it. That is worth a line in the report. I will also run the booking tests to see what is covered today.', 9000)],
      ['14:22:40', bash('npm test -- bookings', ' PASS  tests/bookings.test.js\n\nTests: 14 passed, 14 total', { secs: 6.4 })],
      ['14:23:04', think('', 7000)],
      ['14:23:05', grep('cancel', 0)],
      ['14:23:19', bash('git status --short', '')],
      ['14:23:57', think('', 26_000)],
      ['14:23:58', say('I have what I need and will sum it up in the report.')],
      ['14:24:38', handback("Bookings are stored in the table `bookings`. There is no support for cancelling at all.\n\n## How a booking is stored\n\nA booking is created in `src/bookings/model.js` (line 7) and changed in two places:\n\n- `updateDates()` in `src/bookings/model.js`, line 16\n- `adminOverride()` in `src/legacy/reservations.js`, line 4\n\n## Cancelling\n\nThe only thing that comes close is that an administrator can delete a booking, in `src/routes/admin.js` (line 95). The row disappears and no money is paid back.\n\n## Good to know before we build\n\n1. `status` has no value `cancelled`. It has to be added both to `STATUS` and to the database.\n2. `paid_amount` is stored in cents, not in whole euros.\n3. The admin page still uses the old file `reservations.js`.")],
    ],
  });

  const payments = agent('14:18:06', {
    key: 'demo-payments', desc: 'Find everything about payments', type: 'Explore', status: 'completed', grow: [16_000, 5200],
    prompt: 'Find all code that has to do with payments and explain how the money moves.',
    steps: [
      ['14:18:11', think('', 5000)],
      ['14:18:12', grep('payment|charge|refund', 38, 7, ['src/payments/gateway.js:12', 'src/routes/payments.js:9', 'src/payments/receipts.js:8'])],
      ['14:19:02', read('src/payments/receipts.js', "// One receipt per payment, sent by mail.\nconst { format } = require('../util/money');\n\nconst receiptFor = (payment) => `You paid ${format(payment.amount)} for cabin ${payment.cabin}.`;\n\nmodule.exports = { receiptFor };")],
      ['14:20:30', think('Every payment goes through one file. That makes this easier than I expected.', 8000)],
      ['14:20:31', bash('grep -rn "refund(" src tests', 'src/payments/gateway.js:8:async function refund(chargeId, amount) {')],
      ['14:22:08', handback('Payments go through `src/payments/gateway.js`. Refunds exist there but are never used.\n\n- `charge()` is called from `src/routes/payments.js` when a guest pays.\n- `refund()` is written, but nothing calls it.\n- Receipts are sent from `src/payments/receipts.js`. There is no receipt for a refund yet.')],
    ],
  });

  const docs = agent('14:18:08', {
    key: 'demo-docs', desc: 'Read up on refunds at the payment service', status: 'completed', grow: [15_000, 4300],
    prompt: 'Read the documentation of our payment service about refunds and sum up what we need to know.',
    steps: [
      ['14:18:14', think('', 5000)],
      ['14:18:15', tool('WebSearch', { query: 'payment service refunds partial refund how long' }, '1. Refunds - Developer guide\n2. Partial refunds\n3. Fees', { secs: 2 })],
      ['14:18:40', tool('WebFetch', { url: 'https://docs.payments.invalid/refunds', prompt: 'How do refunds work, how long do they take and what do they cost?' }, 'Refunds are made per charge and can be partial. The money arrives within five to ten days. The fee for the original charge is not returned.', { secs: 6 })],
      ['14:20:10', say('Partial refunds are supported, so half of the amount is no problem.')],
      ['14:21:00', handback('The money reaches the guest within five to ten days. Partial refunds work.\n\n- A refund belongs to one payment and can be a part of it.\n- The fee for the first payment is not paid back.\n- A refund cannot be undone.')],
    ],
  });

  const build = agent('14:18:30', {
    key: 'demo-build-log', desc: 'Keep an eye on the build log', status: 'running', grow: [6000, 850],
    prompt: 'Follow the build and tell me if anything breaks.',
    steps: [
      ['14:18:35', think('', 3000)],
      ['14:18:36', bash('tail -n 3 build.log', 'compiled 214 modules\nno warnings\nwatching for changes')],
      ['14:26:20', say('The build went through. I will wait for the next one.')],
      ['14:30:20', tool('Bash', { command: 'npm run build -- --wait', description: 'Waiting for the next build to finish' })],
    ],
  });

  const tests = agent('14:19:10', {
    key: 'demo-suite', desc: 'Run the whole test suite', status: 'failed', grow: [10_500, 600],
    prompt: 'Run the whole test suite with `npm test` and tell me which tests break.',
    steps: [
      ['14:19:13', think('', 3000)],
      ['14:19:14', bash('npm test', ' PASS  tests/bookings.test.js\n PASS  tests/price.test.js\n RUNS  tests/payments.e2e.test.js\n\nCommand timed out after 9m 50s', { error: true, secs: 590 })],
      ['14:29:12', apiError('API Error: 529 Overloaded. This is a server-side issue, usually temporary. Try again in a moment.')],
    ],
  });

  const migrations = agent('14:19:30', {
    key: 'demo-migrations', desc: 'Clean up old migrations', status: 'stopped', grow: [3900, 300], meta: { stoppedByUser: true },
    prompt: 'Remove migration files that are older than two years and no longer needed.',
    steps: [
      ['14:19:36', think('', 5000)],
      ['14:19:37', tool('Glob', { pattern: 'migrations/*.sql' }, 'migrations/001_init.sql\nmigrations/002_guests.sql\nmigrations/003_cabins.sql\nmigrations/004_payments.sql', { secs: 0.2 })],
      ['14:20:02', say('Four files. I will check which of them the database has already run before I remove anything.')],
      ['14:20:15', interrupted()],
    ],
  });

  const flow = agent('14:24:50', {
    key: 'demo-flow', desc: 'Write the cancellation flow', status: 'running', grow: [17_500, 5400],
    prompt: 'Build cancellation according to the plan in `docs/cancellation-plan.md`.\n\n- Add the status `cancelled`.\n- Work out how much the guest gets back.\n- Write tests.\n\nUse subagents of your own if that is faster.',
    steps: [
      ['14:24:56', think('', 6000)],
      ['14:24:58', say('I will read the plan first. Then a subagent can check the date rules while I start with the database.')],
      ['14:25:01', read('docs/cancellation-plan.md', '# Plan: let guests cancel a booking\n\n1. A guest can cancel until the day of arrival.\n2. The refund depends on how early they cancel.\n3. The guest gets a mail that says how much and when.')],
      ['14:26:08', spawn('demo-tests', { desc: 'Write tests for cancelling', prompt: 'Write tests for the new cancellation flow in `tests/cancel.test.js`.', background: true })],
      ['14:26:10', spawn('demo-dates', { desc: 'Check the date rules', type: 'Explore', prompt: 'Find out which rules apply to how late a guest can cancel.', out: 'Cancelling is free until seven days before arrival. After that, half of the amount is paid back.', secs: 156 })],
      ['14:28:59', think('Seven days is a hard line, so the comparison has to use whole days and not hours. A guest who cancels at 23:00 seven days before should still get everything back.', 9000)],
      ['14:29:00', say('The date rules are clear: cancelling is free until seven days before arrival, and after that the guest gets half back. Now I add the new status and write the flow itself.')],
      ['14:29:06', edit('src/bookings/model.js', "const STATUS = ['pending', 'confirmed', 'checked_in', 'checked_out'];", "const STATUS = ['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled'];")],
      ['14:30:12', tool('Write', { file_path: cwd + '/migrations/005_cancelled.sql', content: "ALTER TABLE bookings ADD COLUMN cancelled_at TEXT;\nALTER TABLE bookings ADD COLUMN refunded_amount INTEGER NOT NULL DEFAULT 0;\n" }, 'File created successfully.', { secs: 0.3 })],
      ['14:31:50', think('', 21_000)],
      ['14:31:56', tool('Write', { file_path: cwd + '/src/bookings/cancel.js', content: "const db = require('../db');\nconst { refund } = require('../payments/gateway');\nconst { daysUntil } = require('../util/dates');\n\nconst FREE_UNTIL = 7; // days before arrival\n\nfunction refundFor(booking, today) {\n  const days = daysUntil(booking.date_from, today);\n  if (days < 0) return 0;\n  return days >= FREE_UNTIL ? booking.paid_amount : Math.floor(booking.paid_amount / 2);\n}\n" })],
    ],
  });

  const dates = agent('14:26:10', {
    key: 'demo-dates', parent: 'demo-flow', depth: 2, desc: 'Check the date rules', type: 'Explore', status: 'completed', grow: [12_000, 2300],
    prompt: 'Find out which rules apply to how late a guest can cancel.',
    steps: [
      ['14:26:15', think('', 4000)],
      ['14:26:16', read('docs/terms.md', '## Cancelling\n\nFree until seven days before arrival.\nAfter that, half of the amount is paid back.\nNo refund from the day of arrival.')],
      ['14:27:20', say('The terms and the plan say the same thing.')],
      ['14:28:42', handback('Cancelling is free until seven days before arrival. After that, half of the amount is paid back.\n\nFrom the day of arrival nothing is paid back. The rules are in `docs/terms.md`.')],
    ],
  });

  const cancelTests = agent('14:26:08', {
    key: 'demo-tests', parent: 'demo-flow', depth: 2, desc: 'Write tests for cancelling', status: 'running', grow: [15_000, 2700], meta: { requestShape: 'background' },
    prompt: 'Write tests for the new cancellation flow in `tests/cancel.test.js`.',
    steps: [
      ['14:26:14', think('', 6000)],
      ['14:26:15', read('tests/bookings.test.js', "const { createBooking } = require('../src/bookings/model');\n\ntest('a cabin cannot be booked twice', async () => {\n  await createBooking({ cabinId: 1, guestId: 1, from: '2027-02-01', to: '2027-02-05' });\n  await expect(createBooking({ cabinId: 1, guestId: 2, from: '2027-02-03', to: '2027-02-08' })).rejects.toThrow();\n});")],
      ['14:28:20', say('Three cases matter most: eight days before, exactly seven, and six.')],
      ['14:30:05', tool('Write', { file_path: cwd + '/tests/cancel.test.js', content: "const { refundFor } = require('../src/bookings/cancel');\n\nconst booking = { date_from: '2027-02-10', paid_amount: 18000 };\n\ntest.each([\n  ['2027-02-02', 18000],\n  ['2027-02-03', 18000],\n  ['2027-02-04', 9000],\n])('cancelling on %s pays back %i cents', (today, amount) => {\n  expect(refundFor(booking, today)).toBe(amount);\n});\n" }, 'File created successfully.', { secs: 0.3 })],
      ['14:31:40', think('The file under test is not finished yet, so I expect the first run to fail.', 5000)],
      ['14:31:49', bash('npm test -- cancel')],
    ],
  });

  const mail = agent('14:25:02', {
    key: 'demo-mail', desc: 'Update the mail to the guest', status: 'running', grow: [15_000, 4100],
    prompt: 'Guests who cancel should get a mail that says how much they get back and when. Follow the tone of the other mails.',
    steps: [
      ['14:25:08', think('', 5000)],
      ['14:25:09', tool('Glob', { pattern: 'templates/*.html' }, 'templates/booking-confirmation.html\ntemplates/cancel-confirmation.html\ntemplates/receipt.html', { secs: 0.2 })],
      ['14:26:30', read('templates/booking-confirmation.html', '<h1>Your cabin is booked</h1>\n<p>Hi {{name}}! We look forward to seeing you on {{date_from}}.</p>')],
      ['14:28:02', say('The other mails are short and friendly and always say what happens next. I will write this one the same way.')],
      ['14:29:40', edit('templates/booking-confirmation.html', 'We look forward to seeing you on {{date_from}}.', 'We look forward to seeing you on {{date_from}}. Plans can change: you can cancel for free until {{free_until}}.')],
      ['14:31:53', think('', 9000)],
      ['14:31:58', read('templates/cancel-confirmation.html')],
    ],
  });

  const security = agent('14:25:10', {
    key: 'demo-security', desc: 'Review the security of refunds', status: 'running', grow: [14_000, 4000],
    prompt: 'Look for ways to misuse refunds: someone cancelling for another guest, or getting paid back twice.',
    steps: [
      ['14:25:18', think('', 7000)],
      ['14:25:19', read('src/routes/bookings.js', "router.post('/bookings/:id/dates', requireLogin, async (req, res) => {\n  const booking = await find(req.params.id);\n  if (booking.guest_id !== req.guest.id) return res.sendStatus(403);\n  res.json(await updateDates(booking.id, req.body.from, req.body.to));\n});")],
      ['14:27:44', think('Changing dates checks that the booking belongs to the guest. Cancelling needs the same check, and it must not be possible to send the request twice.', 11_000)],
      ['14:27:45', say('Two things to look at: who may cancel, and what happens if the button is pressed twice.')],
      ['14:29:41', tool('Bash', { command: 'npm audit --omit=dev', description: 'Checking the packages for known problems' })],
    ],
  });

  const translate = agent('14:31:57', {
    key: 'demo-translate', desc: 'Translate the new texts to German', status: 'running',
    prompt: 'Translate the new texts about cancelling to German. Use the same words as in `locales/de.json`.',
    steps: [],
  });

  return [map, payments, docs, build, tests, migrations, flow, dates, cancelTests, mail, security, translate];
}

export function demoSessions(session) {
  session('demo', {
    cwd, minutesAgo: ago(START), endsSecondsAgo: 18, aiTitle: 'Let guests cancel a booking',
    title: 'Guests should be able to cancel a booking and get their money back. Use subagents where it helps.',
    opening: [think('Several independent questions here: how bookings are stored, how payments work and what the payment service allows. Subagents can look into them side by side.', 3200), say('I will send out a few subagents to map the code first. Then we build.')],
    ending: [say('The map is done and the cancellation flow is being written. One subagent went wrong: the test suite got stuck on the payment tests. I will run it again when the flow is finished.')],
    agents: demoAgents(),
  });

  const day = 24 * 60;
  session('demo-yesterday', {
    cwd, aiTitle: 'Check the site before the release', title: 'Go through the whole site before we release on Friday.', minutesAgo: day + 40, ending: [say('Two things to fix before Friday: one dead link and three pictures without a description.')],
    flow: { runId: 'wf_5a1ee7c0-0f1', name: 'release-check', minutesAgo: day + 38, agents: [
      { key: 'demo-wf-links', desc: 'check:links', phase: 'Check', minutesAgo: day + 37, status: 'completed', prompt: 'Click through every link on the site and list the ones that do not work.',
        steps: [tool('Bash', { command: 'node tools/links.mjs' }, '112 links, 1 broken: /winter-offer', { secs: 14 }), structured({ links: 112, broken: ['/winter-offer'] })] },
      { key: 'demo-wf-words', desc: 'check:spelling', phase: 'Check', minutesAgo: day + 37, status: 'completed', prompt: 'Read every page and look for spelling mistakes.',
        steps: [think('', 3100), read('pages/about.html', '<p>We have rented out cabins since 1987.</p>'), structured({ mistakes: 0 })] },
      { key: 'demo-wf-a11y', desc: 'check:accessibility', phase: 'Check', minutesAgo: day + 37, status: 'completed', prompt: 'Can the site be used with a screen reader?',
        steps: [think('Pictures without a description are the most common problem, so I look for those first.', 2700), tool('Grep', { pattern: '<img(?![^>]*alt=)', path: cwd + '/pages' }, 'pages/index.html\npages/cabins.html'), structured({ picturesWithoutDescription: 3 })] },
      { key: 'demo-wf-sum', desc: 'summary', phase: 'Sum up', minutesAgo: day + 36, status: 'completed', prompt: 'Write a short list of what is left to do.',
        steps: [think('', 4000), handback('Two things are left: one dead link and three pictures without a description.')] },
    ] },
  });
  session('demo-club', {
    cwd: '/home/demo/book-club', aiTitle: 'Plan the spring readings', title: 'Help me plan the book club for the spring.', minutesAgo: 3 * day, ending: [say('The plan is in spring.md: five books, one each month.')],
    agents: [
      { key: 'demo-books', desc: 'Find five short novels', minutesAgo: 3 * day - 2, status: 'completed', prompt: 'Suggest five novels under 250 pages that are easy to talk about.', steps: [tool('WebSearch', { query: 'short novels for book clubs' }, '1. Fifteen short novels for a book club', { secs: 2 }), handback('Here are five novels under 250 pages, one for each month from January to May.')] },
      { key: 'demo-room', desc: 'Compare places to meet', minutesAgo: 3 * day - 3, status: 'completed', prompt: 'Compare the library and the café on the square.', steps: [tool('Read', { file_path: '/home/demo/book-club/places.txt' }, '1\tLibrary: free, closes at seven\n2\tCafé: a table for ten, open late'), handback('The library is free but closes at seven. The café is open late and has a table for ten.')] },
    ],
  });
}
