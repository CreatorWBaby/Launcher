// Steuert den Launcher auf einem Mac. Statt SpazzerX installiert er ein kleines Testprogramm, das genauso
// gepackt ist. Der zweite Test lässt die gebaute App sich selbst austauschen, so wie beim echten Update.
// Verändert den Mac, auf dem er läuft: nur in GitHub Actions ausführen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { _electron } = require('playwright-core');
const { laeuft } = require('../src/lib/mac');

const WURZEL = path.join(__dirname, '..');
const BILDER = path.join(WURZEL, 'test-results');
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const summe = (b) => `sha256:${crypto.createHash('sha256').update(b).digest('hex')}`;

async function bis(was, pruefung, sekunden = 60) {
  for (let i = 0; i < sekunden * 2; i++) {
    if (await pruefung()) return;
    await pause(500);
  }
  throw new Error(`Nicht eingetreten: ${was}`);
}

const beende = (muster) => {
  try { execFileSync('/usr/bin/pkill', ['-f', muster], { stdio: 'ignore' }); } catch { /* lief nicht */ }
};

function bildschirm(name) {
  try { execFileSync('/usr/sbin/screencapture', ['-x', path.join(BILDER, name)], { stdio: 'ignore' }); } catch { /* ohne Bild weiter */ }
}

// Eine .app wie von der Werkzeugkette: Programm, Verknüpfung im Paket, mit ditto gepackt
function testspiel(temp) {
  const bau = fs.mkdtempSync(path.join(temp, 'bau-'));
  const inhalt = path.join(bau, 'SpazzerX.app', 'Contents');
  fs.mkdirSync(path.join(inhalt, 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(bau, 'spiel.c'), '#include <unistd.h>\nint main(void){ sleep(600); return 0; }\n');
  execFileSync('/usr/bin/clang', ['-o', path.join(inhalt, 'MacOS', 'SpazzerX'), path.join(bau, 'spiel.c')]);
  fs.symlinkSync('MacOS/SpazzerX', path.join(inhalt, 'verweis'));
  fs.writeFileSync(path.join(inhalt, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
    + '<key>CFBundleExecutable</key><string>SpazzerX</string><key>CFBundleIdentifier</key><string>de.wbaby.testspiel</string>'
    + '<key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>\n');
  const zip = path.join(bau, 'SpazzerX-mac-arm64.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', path.join(bau, 'SpazzerX.app'), zip]);
  return fs.readFileSync(zip);
}

test('Launcher auf dem Mac', { skip: process.platform !== 'darwin', timeout: 8 * 60 * 1000 }, async (t) => {
  fs.mkdirSync(BILDER, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher mac ü '));
  const spiel = { version: '1.0.0', zip: testspiel(temp) };
  const server = http.createServer((req, res) => {
    const basis = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/katalog.json') return res.end(fs.readFileSync(path.join(WURZEL, 'katalog.json')));
    if (req.url === '/spiel.zip') return res.end(spiel.zip);
    if (!req.url.includes('/CreatorWBaby/SpazzerX/')) { res.statusCode = 404; return res.end(); }
    if (req.method === 'HEAD') {
      res.writeHead(302, { Location: `${basis}/CreatorWBaby/SpazzerX/releases/tag/v${spiel.version}` });
      return res.end();
    }
    res.end(JSON.stringify({ tag_name: `v${spiel.version}`, body: '- Testfassung', assets: [{
      name: 'SpazzerX-mac-arm64.zip', size: spiel.zip.length, browser_download_url: `${basis}/spiel.zip`, digest: summe(spiel.zip),
    }] }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const basis = `http://127.0.0.1:${server.address().port}`;
  const daten = path.join(temp, 'daten');
  const spielApp = path.join(daten, 'Apps', 'germankart', 'SpazzerX.app');

  let app;
  let w;
  const oeffne = async () => {
    app = await _electron.launch({
      executablePath: require('electron'), args: [WURZEL],
      env: { ...process.env, WBABY_TEST_DATEN: daten, WBABY_TEST_API: basis, WBABY_TEST_WEB: basis, WBABY_TEST_SPERRE_MS: '1000', WBABY_TEST_KATALOG: `${basis}/katalog.json` },
    });
    w = await app.firstWindow();
  };
  const zeile = () => w.locator('[data-id=germankart]');
  const warteStand = (text, s = 90) => bis(text, async () => (await zeile().locator('.stand').textContent()).includes(text), s)
    .catch(async (e) => { throw new Error(`${e.message}, angezeigt wird: ${await zeile().locator('.stand').textContent()}`); });

  try {
    await oeffne();

    await t.test('zeigt nur Apps, die es für den Mac gibt', async () => {
      await warteStand('Version 1.0.0');
      assert.deepEqual(await w.locator('[data-id]').evaluateAll((l) => l.map((e) => e.dataset.id)), ['germankart']);
      assert.ok(await w.evaluate(() => document.body.classList.contains('mac')));
      await w.screenshot({ path: path.join(BILDER, 'mac-1-start.png') });
    });

    await t.test('installiert mit Rechten und Verknüpfungen', async () => {
      await zeile().locator('button.haupt').click();
      await warteStand('aktuell');
      assert.ok(fs.statSync(path.join(spielApp, 'Contents', 'MacOS', 'SpazzerX')).mode & 0o100, 'Programm ist ausführbar');
      assert.ok(fs.lstatSync(path.join(spielApp, 'Contents', 'verweis')).isSymbolicLink());
      await w.screenshot({ path: path.join(BILDER, 'mac-2-installiert.png') });
    });

    await t.test('startet das Spiel und erkennt, dass es läuft', async () => {
      assert.equal(await laeuft(null, spielApp), false);
      await zeile().locator('button.haupt').click();
      await bis('Spiel läuft', () => laeuft(null, spielApp), 20).catch(async (e) => {
        const prozesse = execFileSync('/bin/ps', ['-axww', '-o', 'command=']).toString().split('\n').filter((z) => z.includes('SpazzerX'));
        throw new Error(`${e.message}; angezeigt wird: ${await zeile().locator('.stand').textContent()}; Prozesse: ${JSON.stringify(prozesse)}; gesucht: ${spielApp}`);
      });
    });

    await t.test('wartet mit dem Update, bis das Spiel zu ist', async () => {
      await app.close();
      Object.assign(spiel, { version: '1.0.1' });
      await pause(1500);
      await oeffne();
      await warteStand('sobald du SpazzerX schließt');
      await w.screenshot({ path: path.join(BILDER, 'mac-3-wartet.png') });
      beende('SpazzerX.app/Contents/MacOS/');
      await warteStand('Version 1.0.1, aktuell');
    });

    await t.test('entfernt das Spiel', async () => {
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
      await zeile().locator('.entfernen').click();
      await bis('Ordner gelöscht', () => !fs.existsSync(spielApp), 30);
    });
  } catch (e) {
    bildschirm('mac-fehler.png');
    throw e;
  } finally {
    beende('SpazzerX.app/Contents/MacOS/');
    await app?.close().catch(() => {});
    server.close();
  }
});

test('Die gebaute Mac-App aktualisiert sich selbst', { skip: process.platform !== 'darwin' || !process.env.LAUNCHER_ALT, timeout: 8 * 60 * 1000 }, async () => {
  fs.mkdirSync(BILDER, { recursive: true });
  const ziel = '/Applications/W-BABY Launcher.app';
  const daten = path.join(os.homedir(), 'Library', 'Application Support', 'W-BABY Launcher');
  const neu = require('../package.json').version;
  const zip = fs.readFileSync(path.resolve(process.env.LAUNCHER_ZIP));
  const version = () => {
    try {
      return execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(ziel, 'Contents', 'Info.plist')], { stdio: 'pipe' }).toString().trim();
    } catch {
      return ''; // wird gerade ausgetauscht
    }
  };
  const pruefeSignatur = (a) => execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', a], { stdio: 'inherit' });

  const server = http.createServer((req, res) => res.end(zip));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  // Der Launcher fragt github.com nach der neuesten Version. Die Angaben dazu sind hier vorab gemerkt und
  // zeigen auf die eben gebaute ZIP.
  const antwort = await fetch('https://github.com/CreatorWBaby/Launcher/releases/latest', { method: 'HEAD', redirect: 'manual' });
  const tag = antwort.headers.get('location').split('/').pop();
  fs.mkdirSync(daten, { recursive: true });
  for (const f of ['suche.json', 'automatik.json']) fs.rmSync(path.join(daten, f), { force: true });
  fs.writeFileSync(path.join(daten, 'releases.json'), JSON.stringify({ 'CreatorWBaby/Launcher': { zeit: Date.now(), release: {
    tag, text: '', dateien: [{ name: `W-BABY-Launcher-mac-${process.arch}.zip`, groesse: zip.length, digest: summe(zip), url: `http://127.0.0.1:${server.address().port}/neu.zip` }],
  } } }));

  try {
    fs.rmSync(ziel, { recursive: true, force: true });
    execFileSync('/usr/bin/ditto', [path.resolve(process.env.LAUNCHER_ALT), ziel]);
    assert.equal(version(), '0.0.1');
    pruefeSignatur(ziel);
    execFileSync('/usr/bin/open', [ziel]);
    await bis(`Launcher ist jetzt ${neu}`, () => version() === neu, 180);
    await bis('und läuft wieder', () => laeuft(null, ziel), 60);
    await bis('alte Fassung ist aufgeräumt', () => !fs.existsSync(`${ziel}.alt`), 30);
    pruefeSignatur(ziel);
    await pause(8000);
    bildschirm('mac-4-selbst-aktualisiert.png');
    assert.ok(await laeuft(null, ziel), 'läuft nach 8 Sekunden noch');
  } catch (e) {
    bildschirm('mac-fehler-selbst.png');
    throw e;
  } finally {
    beende(`${ziel}/Contents/MacOS/`);
    server.close();
  }
});
