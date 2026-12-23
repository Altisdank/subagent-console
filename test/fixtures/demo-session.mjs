// The example conversation behind the README screenshots: a small café gets its website fixed.
// Everything is invented. Thinking is in English because that is what Claude Code stores.
import { think, say, tool, handback, structured, spawn, interrupted, apiError } from './gen-fixtures.mjs';

const site = '/home/demo/kaffeboden/';
const read = (file, out) => tool('Read', { file_path: site + file }, out);
const edit = (file, a, b) => tool('Edit', { file_path: site + file, old_string: a, new_string: b }, `The file ${site}${file} has been updated.`);

export function demoSessions(session) {
  session('demo', {
    cwd: '/home/demo/kaffeboden', minutesAgo: 24, pace: 4, endsSecondsAgo: 25,
    title: 'Kan du fixa till vår hemsida innan helgen? Den är seg i mobilen, menyn är svår att hitta och texterna är från förra året.',
    ending: [say('Menyn och slutkollen är igång. Jag säger till när allt är klart.')],
    opening: [think('Several independent parts here. Subagents can work on them side by side.', 4200), say('Jag delar upp det på några subagenter så går det fortare.')],
    agents: [
      { key: 'demo-survey', desc: 'Gå igenom hemsidan', type: 'Explore', minutesAgo: 22, status: 'completed',
        prompt: 'Gå igenom hemsidan för Kaffeboden (mappen kaffeboden). Berätta vilka sidor som finns, vad som är gammalt och vad som borde fixas först. Ändra ingenting.',
        steps: [
          think('I will start with the list of pages, then read the start page the way a visitor would see it.', 3800),
          tool('Glob', { pattern: '**/*.html' }, 'index.html\nmeny.html\nboka.html\nom-oss.html'),
          read('index.html', '<h1>Välkommen till Kaffeboden</h1>\n<p>Sommaröppet till 31 augusti!</p>'),
          read('meny.html', '<h2>Lunch vecka 23</h2>'),
          think('The start page still announces summer opening hours. That is the first thing a guest reads, so it goes on top of the list.', 5100),
          tool('Grep', { pattern: 'augusti|vecka 23', path: site }, 'index.html:14\nmeny.html:6'),
          handback('**Sidor:** start, meny, boka bord och om oss.\n\n**Fixa först:**\n1. Startsidan visar fortfarande sommarens öppettider.\n2. Lunchmenyn är från vecka 23.\n3. Menyknappen syns knappt i mobilen.\n4. Bilderna är väldigt stora, så sidan laddar långsamt.\n\nJag har inte ändrat något.'),
        ] },
      { key: 'demo-speed', desc: 'Ta reda på varför sidan är seg', minutesAgo: 20, status: 'completed',
        prompt: 'Sidan laddar långsamt i mobilen. Ta reda på varför och gör den snabbare utan att den ser annorlunda ut.',
        steps: [
          think('Large images are the usual suspect. I will list the biggest files first.', 2900),
          tool('Bash', { command: 'ls -lhS bilder | head -5', description: 'Visa de största bilderna' }, '6,2M  uteservering.jpg\n4,8M  bakverk.jpg\n3,9M  espresso.jpg\n120K  logga.png'),
          say('Tre bilder väger nästan 15 MB tillsammans. Det förklarar det mesta.'),
          tool('Bash', { command: 'cwebp -q 80 bilder/uteservering.jpg -o bilder/uteservering.webp', description: 'Gör om en bild till webp' }, 'cwebp: command not found', { error: true }),
          think('The converter is not installed. The project already has sharp, so a small script can do the same job.', 3300),
          tool('Write', { file_path: site + 'verktyg/bilder.mjs', content: "import sharp from 'sharp';\nfor (const namn of ['uteservering', 'bakverk', 'espresso']) {\n  await sharp(`bilder/${namn}.jpg`).resize(1600).webp({ quality: 80 }).toFile(`bilder/${namn}.webp`);\n}\n" }, 'File created successfully.'),
          tool('Bash', { command: 'node verktyg/bilder.mjs && ls -lh bilder/*.webp', description: 'Gör om alla tre bilderna' }, '210K  uteservering.webp\n164K  bakverk.webp\n138K  espresso.webp', { secs: 9 }),
          edit('index.html', 'bilder/uteservering.jpg', 'bilder/uteservering.webp'),
          handback('Det var bilderna. De tre största vägde nästan 15 MB, nu väger de en halv MB tillsammans.\n\nStartsidan laddar på 1,4 sekunder i stället för 9, och den ser likadan ut.'),
        ] },
      { key: 'demo-copy', desc: 'Skriv nya texter', model: 'claude-haiku-5-5', minutesAgo: 19, status: 'completed',
        prompt: 'Skriv nya texter till startsidan: vinterns öppettider och en kort välkomsttext. Kort och vänligt, som man pratar över disken.',
        steps: [
          read('oppettider.txt', 'Mån-fre 7-18\nLör-sön 9-16'),
          think('Friendly and short. No slogans.', 1800),
          say('Förslag: ”Kom in och värm dig! Kaffet är nybryggt och bullarna är varma från klockan sju.”'),
          edit('index.html', 'Sommaröppet till 31 augusti!', 'Kom in och värm dig! Kaffet är nybryggt och bullarna är varma från klockan sju.'),
          handback('Startsidan har fått en ny välkomsttext och vinterns öppettider:\n\n- Måndag till fredag 7–18\n- Lördag och söndag 9–16'),
        ] },
      { key: 'demo-font', desc: 'Byt typsnitt på hela sidan', minutesAgo: 17, status: 'stopped', meta: { stoppedByUser: true },
        prompt: 'Byt till ett typsnitt som är lättare att läsa.', steps: [read('stil.css', 'body { font-family: Georgia; }'), say('Jag testar tre olika typsnitt.'), interrupted()] },
      { key: 'demo-booking', desc: 'Testa bordsbokningen', minutesAgo: 16, status: 'failed',
        prompt: 'Boka ett bord för två på testsidan och kontrollera att bekräftelsen kommer fram.',
        steps: [think('', 2100), tool('WebFetch', { url: 'https://test.kaffeboden.invalid/boka', prompt: 'Find the booking form' }, 'Formuläret har fälten namn, telefon, dag och tid.'), apiError('API Error: 529 Overloaded. Claude har mycket att göra just nu. Försök igen om en stund.')] },
      { key: 'demo-menu', desc: 'Bygg om menyn för mobilen', minutesAgo: 0, endsSecondsAgo: 5, status: 'running',
        prompt: 'Menyknappen syns knappt i mobilen. Gör den tydlig och lätt att trycka på. Låt någon annan kolla att färgerna går att läsa.',
        steps: [
          think('The button is grey on beige. It needs more contrast and a larger touch area.', 4600),
          read('stil.css', '.menyknapp { color: #b8a98f; width: 24px; }'),
          edit('stil.css', 'width: 24px;', 'width: 48px; height: 48px;'),
          spawn('demo-contrast', { desc: 'Kolla kontrasten på knapparna', type: 'Explore', prompt: 'Går texten på knapparna att läsa mot bakgrunden? Räkna ut kontrasten.', out: 'Menyknappen behöver bli mörkare. #6b4f2a ger 7,1 till 1.', secs: 95 }),
          say('Den nya bruna färgen är mycket tydligare. Nu testar jag i en smal skärm.'),
          edit('stil.css', '#b8a98f', '#6b4f2a'),
          tool('Bash', { command: 'npm test -- meny', description: 'Testa menyn' }),
        ] },
      { key: 'demo-contrast', parent: 'demo-menu', depth: 2, type: 'Explore', desc: 'Kolla kontrasten på knapparna', status: 'completed',
        prompt: 'Går texten på knapparna att läsa mot bakgrunden? Räkna ut kontrasten.',
        steps: [think('Contrast needs at least 4.5 to 1 for normal text.', 2200), tool('Bash', { command: 'node kontrast.mjs "#b8a98f" "#f4ecdf"' }, '1,96'), tool('Bash', { command: 'node kontrast.mjs "#6b4f2a" "#f4ecdf"' }, '7,1'), handback('Menyknappen behöver bli mörkare. #6b4f2a ger 7,1 till 1.')] },
    ],
    flow: { runId: 'wf_5a1ee7c0-0f1', name: 'slutkoll', minutesAgo: 6, agents: [
      { key: 'demo-wf-links', desc: 'Länkar', phase: 'Granska', minutesAgo: 5.9, status: 'completed', prompt: 'Klicka igenom alla länkar på hemsidan och lista de som inte fungerar.',
        steps: [tool('Bash', { command: 'node verktyg/lankar.mjs' }, '38 länkar, 1 trasig: /julbord-2024', { secs: 14 }), structured({ antal: 38, trasiga: ['/julbord-2024'] })] },
      { key: 'demo-wf-words', desc: 'Stavning', phase: 'Granska', minutesAgo: 5.9, status: 'completed', prompt: 'Läs alla sidor och leta efter stavfel.',
        steps: [think('', 3100), read('om-oss.html', '<p>Vi har rostat kaffe sen 1987.</p>'), structured({ fel: 2, exempel: 'cappucino → cappuccino' })] },
      { key: 'demo-wf-a11y', desc: 'Skärmläsare', phase: 'Granska', minutesAgo: 5.9, status: 'completed', prompt: 'Går sidan att använda med skärmläsare?',
        steps: [think('Images without text descriptions are the most common problem.', 2700), tool('Grep', { pattern: '<img(?![^>]*alt=)' }, 'index.html:22\nmeny.html:9'), structured({ saknarBildtext: 2 })] },
      { key: 'demo-wf-sum', desc: 'Sammanfattning', phase: 'Sammanfatta', minutesAgo: 0, endsSecondsAgo: 11, status: 'running', prompt: 'Skriv en kort lista över det som är kvar att göra.', steps: [think('', 4000), read('granskning.json', '{"trasiga":1,"stavfel":2,"bildtexter":2}')] },
    ] },
  });
  session('demo-yesterday', {
    cwd: '/home/demo/foreningen', title: 'Gör en enkel budget för föreningens julfest.', minutesAgo: 26 * 60,
    ending: [say('Budgeten ligger i julfest.csv. Totalt 8 400 kronor för 60 personer.')],
    agents: [
      { key: 'demo-budget', desc: 'Räkna på mat och dryck', minutesAgo: 26 * 60 - 2, status: 'completed', prompt: 'Vad kostar glögg, pepparkakor och gröt till 60 personer?', steps: [tool('WebSearch', { query: 'pris risgrynsgröt storpack' }, 'Storpack 10 kg: 349 kr'), handback('Räkna med ungefär 90 kronor per person, alltså 5 400 kronor för 60 personer.')] },
      { key: 'demo-hall', desc: 'Jämför lokaler', minutesAgo: 26 * 60 - 3, status: 'completed', prompt: 'Jämför hyran för bygdegården och skolans matsal.', steps: [read('lokaler.txt', 'Bygdegården 3 000 kr\nMatsalen 4 500 kr'), handback('Bygdegården är billigast: 3 000 kronor för en kväll.')] },
    ],
  });
}
