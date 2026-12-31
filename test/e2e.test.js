// Steuert den echten Launcher unter Windows und installiert dabei die echten Releases.
// Für die Update-Abläufe ersetzt zuerst ein kleines Testprogramm GermanKart, danach folgt das echte Spiel.
// Verändert den PC, auf dem er läuft: nur in GitHub Actions ausführen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const { _electron } = require('playwright-core');
const { zip } = require('./hilfe');
const { laeuft, installerEintrag } = require('../src/lib/windows');
const { holeDatei } = require('../src/lib/github');
const { installiereZip } = require('../src/lib/zip');

const WURZEL = path.join(__dirname, '..');
const BILDER = path.join(WURZEL, 'test-results');
const TTT = '{B3F1C2D4-7A55-4E0B-9C1E-5D2A8F6E1A11}';
const TS = '{6C2E0B7A-3F1D-4A9B-8E52-1D7C9A4F0B21}';
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function bis(was, pruefung, sekunden = 60) {
  for (let i = 0; i < sekunden * 2; i++) {
    if (await pruefung()) return;
    await pause(500);
  }
  throw new Error(`Nicht eingetreten: ${was}`);
}

function beende(exe) {
  try { execFileSync('taskkill', ['/IM', exe, '/F', '/T'], { stdio: 'ignore' }); } catch { /* lief nicht */ }
}

function bildschirm(name) {
  const ziel = path.join(BILDER, name).replace(/'/g, "''");
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $r=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $b=New-Object Drawing.Bitmap $r.Width,$r.Height; [Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${ziel}')`]);
}

// "exit 0": Ein nicht gefundener Prozess soll nicht als Fehler zählen
const powershell = (befehl) => execFileSync('powershell', ['-NoProfile', '-Command', `${befehl}\nexit 0`], { encoding: 'utf8' }).trim();

// Die laufenden Spielprozesse mit ihrem Fenstertitel, damit auch eine Fehlermeldung zu sehen ist
const spielFenster = () => powershell("Get-Process SpazzerX,GermanKart* -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName + ' [' + $_.MainWindowTitle + ']' }")
  .replace(/\r?\n/g, ', ') || 'kein Spielprozess';

// Warum das Spiel nicht mehr läuft, steht im Absturzbericht von Unreal oder im Ereignisprotokoll von Windows
const absturzBericht = () => powershell(`$s = "$env:LOCALAPPDATA\\GermanKart\\Saved"
  Get-ChildItem -Recurse "$s\\Crashes" -Filter CrashContext.runtime-xml -ErrorAction SilentlyContinue | ForEach-Object { Select-String -Path $_.FullName -Pattern '<(ErrorMessage|CrashType)>' -Context 0,3 | Out-String -Width 300 }
  Get-ChildItem "$s\\Logs" -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { $_.Name; Get-Content $_.FullName -Tail 40 }
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = (Get-Date).AddMinutes(-3); Level = 1, 2 } -ErrorAction SilentlyContinue | Select-Object -First 5 | ForEach-Object { $_.ProviderName + ': ' + $_.Message }
  'Grafik: ' + ((Get-CimInstance Win32_VideoController).Name -join ', ')`);

// Kleines echtes Windows-Programm mit dem angegebenen Rumpf
function programm(ordner, name, rumpf) {
  const cs = path.join(ordner, `${name}.cs`);
  const exe = path.join(ordner, `${name}.exe`);
  fs.writeFileSync(cs, `class P{static void Main(string[] a){${rumpf}}}`);
  execFileSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/target:winexe', `/out:${exe}`, cs]);
  return exe;
}

const testspiel = (ordner) => programm(ordner, 'GermanKart', 'System.Threading.Thread.Sleep(60000);');

const GITHUB = { 'User-Agent': 'e2e', ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }) };

test('Launcher unter Windows', { skip: process.platform !== 'win32', timeout: 15 * 60 * 1000 }, async (t) => {
  fs.mkdirSync(BILDER, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher e2e ü '));
  const exe = fs.readFileSync(testspiel(temp));
  const spiel = { repo: 'GermanKart', datei: 'GermanKart-win-x64.zip', version: '1.0.0', icon: 'germankart.png', zip: zip({ 'GermanKart/GermanKart.exe': exe, 'GermanKart/resources/app.asar': 'kein echtes Archiv' }) };
  // Alte Fassungen liegen in GermanKart, die umbenannten in SpazzerX
  const SPIEL = /\/(GermanKart|SpazzerX)\//;

  // Beantwortet GermanKart selbst und reicht alles andere an GitHub weiter
  const apiAnfragen = [];
  const server = http.createServer(async (req, res) => {
    const basis = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/spiel.zip') return res.end(spiel.zip);
    if (req.url === '/katalog.json') {
      const k = JSON.parse(fs.readFileSync(path.join(WURZEL, 'katalog.json'), 'utf8'));
      k.apps.find((a) => a.id === 'germankart').icon = spiel.icon;
      return res.end(JSON.stringify(k));
    }
    if (req.method === 'HEAD') {
      if (SPIEL.test(req.url)) {
        if (req.url.match(SPIEL)[1] !== spiel.repo) { res.statusCode = 404; return res.end(); }
        res.writeHead(302, { Location: `${basis}/CreatorWBaby/${spiel.repo}/releases/tag/v${spiel.version}` });
        return res.end();
      }
      const r = await fetch(`https://github.com${req.url}`, { method: 'HEAD', redirect: 'manual' });
      const ziel = r.headers.get('location');
      res.writeHead(ziel ? 302 : r.status, ziel ? { Location: ziel } : {});
      return res.end();
    }
    apiAnfragen.push(req.url);
    if (SPIEL.test(req.url)) {
      return res.end(JSON.stringify({ tag_name: `v${spiel.version}`, body: '- Testfassung', assets: [{
        name: spiel.datei, size: spiel.zip.length, browser_download_url: `${basis}/spiel.zip`,
        digest: `sha256:${crypto.createHash('sha256').update(spiel.zip).digest('hex')}`,
      }] }));
    }
    const r = await fetch(`https://api.github.com${req.url}`, { headers: GITHUB });
    res.statusCode = r.status;
    res.end(await r.text());
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const basis = `http://127.0.0.1:${server.address().port}`;

  // Ausgangslage: eine ältere Version von TimeTaskTweak ist schon installiert
  const alt = path.join(temp, 'ttt-alt.exe');
  const r = await fetch('https://github.com/CreatorWBaby/TimeTaskTweak/releases/download/v6.8.3/TimeTaskTweak_Installer.exe');
  fs.writeFileSync(alt, Buffer.from(await r.arrayBuffer()));
  execFileSync(alt, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/LANG=german']);

  const app = await _electron.launch({
    executablePath: require('electron'), args: [WURZEL],
    env: { ...process.env, WBABY_TEST_DATEN: path.join(temp, 'daten'), WBABY_TEST_API: basis, WBABY_TEST_WEB: basis, WBABY_TEST_SPERRE_MS: '20000', WBABY_TEST_KATALOG: `${basis}/katalog.json` },
  });
  const w = await app.firstWindow();
  const zeile = (id) => w.locator(`[data-id=${id}]`);
  const knopf = (id) => zeile(id).locator('button.haupt');
  const stand = (id) => zeile(id).locator('.stand');
  const warteStand = (id, text, s = 120) => bis(`${id}: ${text}`, async () => (await stand(id).textContent()).includes(text), s)
    .catch(async (e) => { throw new Error(`${e.message}, angezeigt wird: ${await stand(id).textContent()}`); });

  try {
    await t.test('zeigt den Stand aller Apps', async () => {
      await warteStand('timesaver', 'MB');
      await warteStand('germankart', 'Version 1.0.0');
      await w.screenshot({ path: path.join(BILDER, '1-start.png') });
    });

    await t.test('aktualisiert das installierte TimeTaskTweak ohne Klick', async () => {
      await warteStand('timetasktweak', 'aktuell', 240);
      assert.notEqual((await installerEintrag(TTT)).version, '6.8.3');
    });

    await t.test('startet TimeTaskTweak', async () => {
      await knopf('timetasktweak').click();
      await bis('TimeTaskTweak läuft', () => laeuft('TimeTaskTweak.exe'), 20);
      await pause(6000);
      assert.ok(await laeuft('TimeTaskTweak.exe'), 'Programm läuft nach 6 Sekunden noch');
      bildschirm('2-timetasktweak.png');
      beende('TimeTaskTweak.exe');
    });

    await t.test('installiert TimeSaver mit sichtbarem Installer', async () => {
      await knopf('timesaver').click();
      await bis('Installer offen', () => laeuft('TimeSaver_Installer.tmp'), 180);
      await pause(3000);
      bildschirm('3-installer.png');
      // Sprache bestätigen, Haftungshinweis annehmen (Alt+A), installieren, fertigstellen
      const tasten = ['{ENTER}', '%a', '{ENTER}', '', '', '{ENTER}'];
      execFileSync('powershell', ['-NoProfile', '-Command', `$s=New-Object -ComObject WScript.Shell; foreach($k in @(${tasten.map((k) => `'${k}'`).join(',')})){ $p=Get-Process | ? { $_.ProcessName -like 'TimeSaver_Installer*' -and $_.MainWindowHandle -ne 0 } | select -First 1; if($p){[void]$s.AppActivate($p.Id)}; Start-Sleep -Milliseconds 700; if($k){$s.SendKeys($k)}; Start-Sleep -Seconds 3 }`]);
      bildschirm('4-installer-ende.png');
      await warteStand('timesaver', 'aktuell', 60);
      assert.ok(await installerEintrag(TS));
      beende('TimeSaver.exe');
    });

    await t.test('installiert, startet und aktualisiert GermanKart aus der ZIP', async () => {
      // Reste eines abgebrochenen Versuchs dürfen die Installation nicht stören
      const rest = path.join(temp, 'daten', 'Apps', 'germankart.neu', 'resources');
      fs.mkdirSync(rest, { recursive: true });
      fs.writeFileSync(path.join(rest, 'app.asar'), 'halb');
      await knopf('germankart').click();
      await warteStand('germankart', 'Version 1.0.0, aktuell');
      await knopf('germankart').click();
      await bis('Spiel läuft', () => laeuft('GermanKart.exe'), 20);
      const icon = () => zeile('germankart').locator('.icon img').getAttribute('src');
      const altesIcon = await icon();
      spiel.icon = 'timesaver.png';
      spiel.version = '1.1.0';
      spiel.zip = zip({ 'GermanKart.exe': exe, 'resources/app.asar': 'auch keins' });
      await bis('Knopf wieder frei', () => w.locator('#pruefen').isEnabled(), 30);
      const vorher = apiAnfragen.length;
      await w.locator('#pruefen').click();
      await warteStand('germankart', 'sobald du SpazzerX schließt');
      assert.deepEqual(apiAnfragen.slice(vorher).map((u) => u.split('/')[3]), ['GermanKart'], 'nur die neue Version kostet eine API-Anfrage');
      await bis('Knopf gesperrt mit Countdown', async () => /^Wieder suchen in 0:\d\d$/.test(await w.locator('#pruefen').textContent()), 10);
      assert.ok(await w.locator('#pruefen').isDisabled());
      await bis('neues Symbol aus dem Katalog', async () => await icon() !== altesIcon, 10);
      await knopf('germankart').click();
      await warteStand('germankart', 'Beende SpazzerX zuerst');
      // Nach dem Schließen kommt das Update von selbst
      beende('GermanKart.exe');
      await warteStand('germankart', 'Version 1.1.0, aktuell', 60);
      assert.equal(fs.readFileSync(path.join(temp, 'daten', 'Apps', 'germankart', 'resources', 'app.asar'), 'utf8'), 'auch keins');
      await w.screenshot({ path: path.join(BILDER, '5-ende.png') });
    });

    await t.test('wechselt auf SpazzerX aus dem neuen Repository', async () => {
      assert.equal(await zeile('germankart').locator('h2').textContent(), 'SpazzerX');
      // Die neue Zählung beginnt unten: 0.4.0 ersetzt trotzdem die installierte 1.1.0
      Object.assign(spiel, { repo: 'SpazzerX', datei: 'SpazzerX-win-x64.zip', version: '0.4.0', zip: zip({
        'SpazzerX.exe': exe, 'GermanKart/Binaries/Win64/GermanKart-Win64-Shipping.exe': exe,
      }) });
      await bis('Knopf wieder frei', () => w.locator('#pruefen').isEnabled(), 30);
      await w.locator('#pruefen').click();
      await warteStand('germankart', 'Version 0.4.0, aktuell', 60);
      const ordner = path.join(temp, 'daten', 'Apps', 'germankart');
      assert.ok(fs.existsSync(path.join(ordner, 'SpazzerX.exe')));
      assert.ok(!fs.existsSync(path.join(ordner, 'GermanKart.exe')), 'die alte Fassung ist weg');
      await knopf('germankart').click();
      await bis('SpazzerX läuft', () => laeuft('SpazzerX.exe'), 20);
      await w.screenshot({ path: path.join(BILDER, '13-umbenannt.png') });
      beende('SpazzerX.exe');
    });

    await t.test('zeigt Achievements, sobald eine App sie schreibt', async () => {
      await w.locator('[data-ansicht=achievements]').click();
      assert.ok(await w.locator('#leer').isVisible());
      const datei = path.join(temp, 'daten', 'W-BABY', 'Achievements', 'germankart.json');
      const schreibe = (freigeschaltet) => {
        fs.writeFileSync(`${datei}.tmp`, JSON.stringify({ format: 1, app: 'germankart', achievements: [
          { id: 'cup', name: '<b>Gold</b>', stufe: 'gold', zeichen: '🏆', freigeschaltet },
          { id: 'reise', name: 'Reise', fortschritt: { ist: 4, ziel: 16 } },
        ] }));
        fs.renameSync(`${datei}.tmp`, datei);
      };
      schreibe(null);
      await bis('zwei gesperrte Achievements', async () => await w.locator('.achievement.gesperrt').count() === 2, 10);
      schreibe('2026-12-28T12:00:00Z');
      await bis('eins davon freigeschaltet', async () => await w.locator('.achievement.gesperrt').count() === 1, 10);
      assert.match(await w.locator('.achievement.gold').textContent(), /<b>Gold<\/b>[^]*Geschafft am 28\. Dezember 2026/);
      await w.screenshot({ path: path.join(BILDER, '8-achievements.png') });
    });
  } catch (e) {
    bildschirm('fehler.png');
    throw e;
  } finally {
    ['GermanKart.exe', 'SpazzerX.exe', 'TimeSaver.exe', 'TimeTaskTweak.exe', 'TimeSaver_Installer.exe'].forEach(beende);
    await app.close();
    server.close();
  }
});

// Das echte Spiel: installieren, starten, Achievements ansehen, entfernen. Ohne Testdaten, mit den echten Ordnern.
test('Das echte Spiel', { skip: process.platform !== 'win32', timeout: 25 * 60 * 1000 }, async () => {
  // Nur die API läuft über einen Vermittler, damit sie auf den geteilten Testrechnern nicht am Limit scheitert
  const server = http.createServer(async (req, res) => {
    const headers = { 'User-Agent': 'e2e' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const r = await fetch(`https://api.github.com${req.url}`, { headers });
    res.statusCode = r.status;
    res.end(await r.text());
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const spiel = path.join(process.env.LOCALAPPDATA, 'W-BABY Launcher', 'Apps', 'germankart');
  const datei = path.join(process.env.APPDATA, 'W-BABY', 'Achievements', 'germankart.json');
  fs.rmSync(datei, { force: true });

  // Ein halber Download liegt schon da: Der Launcher muss beim echten GitHub an der Stelle weiterladen
  const k = JSON.parse(fs.readFileSync(path.join(WURZEL, 'katalog.json'), 'utf8')).apps.find((a) => a.id === 'germankart');
  const releaseVon = async (repo) => (await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: GITHUB })).json();
  const asset = (r, name) => (r.assets || []).find((a) => a.name === name);
  const neuesRelease = await releaseVon(k.umbenannt.repo);
  const altesRelease = await releaseVon(k.repo);
  const neuDatei = asset(neuesRelease, k.umbenannt.datei);
  const altDatei = asset(altesRelease, k.datei);
  const zipDatei = neuDatei || altDatei;
  // Wer noch das alte Spiel hat, soll SpazzerX als Ersatz bekommen. Solange es beide Releases gibt, liegt das alte installiert da.
  const ersatz = !!(neuDatei && altDatei);
  if (ersatz) {
    const altZip = path.join(os.tmpdir(), 'altes-spiel.zip');
    await holeDatei({ fetch, datei: { url: altDatei.browser_download_url, groesse: altDatei.size, digest: altDatei.digest }, ziel: altZip });
    await installiereZip({ zip: altZip, ziel: spiel, exe: k.exe, version: altesRelease.tag_name.replace(/^v/, '') });
    fs.rmSync(altZip);
  }
  const halb = path.join(process.env.LOCALAPPDATA, 'W-BABY Launcher', 'update', 'germankart');
  fs.mkdirSync(halb, { recursive: true });
  const anfang = await fetch(zipDatei.browser_download_url, { headers: { Range: 'bytes=0-4194303' } });
  assert.equal(anfang.status, 206);
  fs.writeFileSync(path.join(halb, `${zipDatei.name}.${zipDatei.digest.slice(7, 23)}.teil`), Buffer.from(await anfang.arrayBuffer()));

  const app = await _electron.launch({
    executablePath: require('electron'), args: [WURZEL],
    env: { ...process.env, WBABY_TEST_API: `http://127.0.0.1:${server.address().port}` },
  });
  const w = await app.firstWindow();
  const zeile = w.locator('[data-id=germankart]');
  const stand = () => zeile.locator('.stand').textContent();
  try {
    // Mit dem alten Spiel auf der Platte läuft der Austausch von selbst
    if (!ersatz) {
      await bis('Spiel angeboten', async () => (await zeile.locator('button.haupt').textContent()) === 'Installieren', 60);
      await zeile.locator('button.haupt').click();
    }
    const fertig = ersatz ? `Version ${neuesRelease.tag_name.replace(/^v/, '')}, aktuell` : 'aktuell';
    await bis('Spiel installiert', async () => {
      if (await zeile.locator('.stand.fehler').count()) throw new Error(await stand());
      return (await stand()).includes(fertig);
    }, 900);

    // Die Unreal-Fassung braucht eine Grafikkarte, die die Testrechner nicht haben
    if (!fs.existsSync(path.join(spiel, 'resources', 'app.asar'))) {
      assert.ok(fs.existsSync(path.join(spiel, k.umbenannt.exe)), 'Startprogramm ist da');
      assert.ok(!fs.existsSync(path.join(spiel, k.exe)), 'die alte Fassung ist weg');

      // Starten im Launcher: Das Startprogramm muss den eigentlichen Spielprozess hochbringen
      const prozess = k.prozesse[0];
      await zeile.locator('button.haupt').click();
      await bis('Spiel läuft', () => laeuft(prozess), 90);
      for (let s = 3; s <= 30 && await laeuft(prozess); s += 3) {
        await pause(3000);
        console.log(`Nach ${s} s: ${spielFenster()}`);
      }
      bildschirm('9-spazzerx.png');
      if (!await laeuft(prozess)) console.log(absturzBericht());
      beende(prozess);
      await pause(3000);

      // Ohne Grafikkarte läuft es nur ohne Bild. Im Testmodus (-GK) legt das Spiel selbst ein Konto an
      // und schreibt seine Achievements in einen eigenen Ordner.
      const probe = path.join(process.env.LOCALAPPDATA, 'GermanKart', 'Saved', 'Testlauf', 'germankart.json');
      fs.rmSync(probe, { force: true });
      spawn(path.join(spiel, k.umbenannt.exe), ['-GK', '-nullrhi', '-nosound', '-unattended'], { detached: true, stdio: 'ignore' }).unref();
      await bis('Spiel schreibt seine Achievements', () => fs.existsSync(probe), 180);
      await pause(2000);
      beende(prozess);
      const inhalt = fs.readFileSync(probe, 'utf8').replace(/^\uFEFF/, '');
      const anzahl = JSON.parse(inhalt).achievements.length;
      fs.mkdirSync(path.dirname(datei), { recursive: true });
      fs.writeFileSync(datei, inhalt);
      await w.locator('[data-ansicht=achievements]').click();
      await bis('alle Achievements im Launcher', async () => await w.locator('.achievement').count() === anzahl, 15);
      assert.equal(await w.locator('.achievement', { hasText: 'Heidekönig' }).count(), 1);
      console.log(`Achievements aus dem Spiel, alle im Launcher: ${anzahl}`);
      await w.screenshot({ path: path.join(BILDER, '10-spazzerx-achievements.png') });
      await w.locator('[data-ansicht=apps]').click();

      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
      await zeile.locator('.entfernen').click();
      await bis('Spiel entfernt', () => !fs.existsSync(spiel), 120);
      return;
    }

    await zeile.locator('button.haupt').click();
    await bis('Spiel läuft', () => laeuft('GermanKart.exe'), 30);
    await pause(8000);
    assert.ok(await laeuft('GermanKart.exe'), 'Spiel läuft nach 8 Sekunden noch');
    bildschirm('9-germankart.png');
    beende('GermanKart.exe');
    await pause(2000);

    // Die Testrechner haben keine Grafikkarte. Mit diesen Schaltern rechnet der Prozessor das Bild.
    spawn(path.join(spiel, 'GermanKart.exe'), ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], { detached: true, stdio: 'ignore' }).unref();
    await bis('Spiel schreibt seine Achievements', () => fs.existsSync(datei), 180);
    beende('GermanKart.exe');

    await w.locator('[data-ansicht=achievements]').click();
    const anzahl = JSON.parse(fs.readFileSync(datei, 'utf8')).achievements.length;
    assert.ok(anzahl > 20);
    await bis('alle Achievements im Launcher', async () => await w.locator('.achievement').count() === anzahl, 15);
    await w.screenshot({ path: path.join(BILDER, '10-germankart-achievements.png') });

    await w.locator('[data-ansicht=apps]').click();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    await zeile.locator('.entfernen').click();
    await bis('GermanKart entfernt', () => !fs.existsSync(spiel), 60);
  } catch (e) {
    bildschirm('fehler-germankart.png');
    throw e;
  } finally {
    beende('GermanKart.exe');
    beende(k.prozesse[0]);
    await app.close();
    server.close();
  }
});

// Ein nachgebautes Release mit einem Installer, der nur mitschreibt, womit er aufgerufen wurde.
test('Der Launcher aktualisiert sich selbst', { skip: process.platform !== 'win32', timeout: 5 * 60 * 1000 }, async () => {
  fs.mkdirSync(BILDER, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher selbst ü '));
  const protokoll = path.join(temp, 'aufrufe.txt');
  const setup = fs.readFileSync(programm(temp, 'setup', `System.IO.File.AppendAllText(@"${protokoll}", string.Join(" ", a) + ";");`));
  const aufrufe = () => (fs.existsSync(protokoll) ? fs.readFileSync(protokoll, 'utf8').split(';').filter(Boolean) : []);
  const server = http.createServer((req, res) => {
    const basis = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/setup.exe') return res.end(setup);
    if (req.url === '/katalog.json') return res.end(fs.readFileSync(path.join(WURZEL, 'katalog.json')));
    if (!req.url.includes('/CreatorWBaby/Launcher/')) { res.statusCode = 404; return res.end(); }
    if (req.method === 'HEAD') {
      res.writeHead(302, { Location: `${basis}/CreatorWBaby/Launcher/releases/tag/v999.0.0` });
      return res.end();
    }
    res.end(JSON.stringify({ tag_name: 'v999.0.0', body: '', assets: [{
      name: 'W-BABY-Launcher_Installer.exe', size: setup.length, browser_download_url: `${basis}/setup.exe`,
      digest: `sha256:${crypto.createHash('sha256').update(setup).digest('hex')}`,
    }] }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const basis = `http://127.0.0.1:${server.address().port}`;
  const starte = async () => {
    const app = await _electron.launch({
      executablePath: require('electron'), args: [WURZEL],
      env: { ...process.env, WBABY_TEST_DATEN: path.join(temp, 'daten'), WBABY_TEST_API: basis, WBABY_TEST_WEB: basis, WBABY_TEST_KATALOG: `${basis}/katalog.json`, WBABY_TEST_SELBST: '1' },
    });
    const beendet = new Promise((ok) => app.on('close', () => ok(true)));
    return { app, w: await app.firstWindow(), beendet };
  };
  const banner = (w, text) => w.locator('#launcher-update span', { hasText: text }).waitFor({ timeout: 60000 });
  const endet = async (l) => assert.ok(await Promise.race([l.beendet, pause(60000)]), 'Launcher beendet sich für das Update');

  let l;
  try {
    spawn(testspiel(temp), { detached: true, stdio: 'ignore' }).unref();
    l = await starte();
    await banner(l.w, 'sobald du SpazzerX schließt');
    await pause(3000);
    assert.deepEqual(aufrufe(), [], 'während eines Spiels wird nicht installiert');
    await l.w.screenshot({ path: path.join(BILDER, '12-wartet.png') });
    beende('GermanKart.exe');
    await endet(l);
    await bis('Installer aufgerufen', () => aufrufe().length === 1, 20);
    assert.deepEqual(aufrufe(), ['--updated /S --force-run']);

    // Die Version ist immer noch die alte: kein zweiter Versuch ohne Klick
    l = await starte();
    await banner(l.w, 'hat nicht geklappt');
    await pause(5000);
    assert.equal(aufrufe().length, 1);
    await l.w.locator('#launcher-update button').click();
    await endet(l);
    await bis('Installer noch einmal aufgerufen', () => aufrufe().length === 2, 20);
  } catch (e) {
    bildschirm('fehler-selbst.png');
    throw e;
  } finally {
    beende('GermanKart.exe');
    await l?.app.close().catch(() => {});
    server.close();
  }
});

// Ganz echt: eine ältere Fassung installieren und zusehen, wie sie sich auf die veröffentlichte Version bringt.
test('Der installierte Launcher aktualisiert sich ohne Klick', { skip: process.platform !== 'win32' || !process.env.LAUNCHER_ALT, timeout: 10 * 60 * 1000 }, async () => {
  const name = 'W-BABY Launcher.exe';
  const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'wbaby-launcher', name);
  const daten = path.join(process.env.LOCALAPPDATA, 'W-BABY Launcher');
  const version = () => {
    try {
      return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`], { stdio: 'pipe' }).toString().trim();
    } catch {
      return ''; // wird gerade ausgetauscht
    }
  };

  // Die Angaben zum Release vorab merken, damit die Testrechner nicht am Abfragelimit scheitern
  const d = await (await fetch('https://api.github.com/repos/CreatorWBaby/Launcher/releases/latest', { headers: GITHUB })).json();
  const neu = d.tag_name.replace(/^v/, '');
  fs.mkdirSync(daten, { recursive: true });
  for (const f of ['suche.json', 'automatik.json']) fs.rmSync(path.join(daten, f), { force: true });
  fs.writeFileSync(path.join(daten, 'releases.json'), JSON.stringify({ 'CreatorWBaby/Launcher': { zeit: Date.now(), release: {
    tag: d.tag_name, text: d.body || '', dateien: d.assets.map((a) => ({ name: a.name, groesse: a.size, digest: a.digest, url: a.browser_download_url })),
  } } }));

  execFileSync(path.resolve(process.env.LAUNCHER_ALT), ['/S']);
  await bis('alte Fassung installiert', () => version().startsWith('0.0.1'), 60);
  try {
    spawn(exe, { detached: true, stdio: 'ignore' }).unref();
    await bis(`Launcher ist jetzt ${neu}`, () => version().startsWith(neu), 300);
    await bis('und läuft wieder', () => laeuft(name), 90);
    await pause(8000);
    bildschirm('11-selbst-aktualisiert.png');
  } catch (e) {
    bildschirm('fehler-alt.png');
    throw e;
  } finally {
    beende(name);
  }
});

// Prüft das fertige Installationsprogramm so, wie es ausgeliefert wird.
test('Installer des Launchers', { skip: process.platform !== 'win32' || !process.env.LAUNCHER_INSTALLER, timeout: 5 * 60 * 1000 }, async () => {
  const setup = path.resolve(process.env.LAUNCHER_INSTALLER);
  const name = 'W-BABY Launcher.exe';
  execFileSync(setup, ['/S']);
  const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'wbaby-launcher', name);
  await bis('Launcher installiert', () => fs.existsSync(exe), 60);
  spawn(exe, { detached: true, stdio: 'ignore' }).unref();
  await bis('Launcher läuft', () => laeuft(name), 20);
  await pause(8000);
  bildschirm('6-installierter-launcher.png');
  // So ruft der Launcher sein eigenes Update auf: beenden, still installieren, neu starten
  beende(name);
  spawn(setup, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
  await pause(3000);
  await bis('Launcher startet nach dem Update neu', () => laeuft(name), 90);
  await pause(5000);
  bildschirm('7-nach-update.png');
  beende(name);
});
