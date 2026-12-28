const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { vergleiche, sauber } = require('../src/lib/version');
const katalog = require('../src/lib/katalog');
const { GitHub, ladeDatei } = require('../src/lib/github');
const { installiereZip, zipEintrag } = require('../src/lib/zip');
const { leseWerte } = require('../src/lib/windows');
const { Verwaltung } = require('../src/lib/verwaltung');
const { zip } = require('./hilfe');

const WURZEL = path.join(__dirname, '..');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-'));
const antwort = (body, init) => new Response(body, init);

test('Versionen vergleichen', () => {
  assert.ok(vergleiche('v6.8.10', '6.8.4') > 0);
  assert.ok(vergleiche('6.8', '6.8.1') < 0);
  assert.equal(vergleiche('v1.0', '1.0.0'), 0);
  assert.equal(sauber('v0,1'), '0.1');
});

test('Mitgelieferter Katalog ist vollständig gültig', () => {
  const roh = JSON.parse(fs.readFileSync(path.join(WURZEL, 'katalog.json'), 'utf8'));
  assert.equal(katalog.mitgeliefert(WURZEL).length, roh.apps.length);
  for (const a of roh.apps) if (a.icon) assert.ok(fs.existsSync(path.join(WURZEL, 'assets/icons', a.icon)));
});

test('Katalog lässt fremde Repositorys und Pfade in Dateinamen weg', () => {
  const gut = { id: 'a', name: 'A', beschreibung: '', farbe: '#ffffff', repo: 'CreatorWBaby/A', art: 'zip', datei: 'a.zip', exe: 'a.exe' };
  const apps = [gut, { ...gut, id: 'b', repo: 'fremd/A' }, { ...gut, id: 'c', exe: '..\\a.exe' }, { ...gut, id: 'd', datei: '../a.zip' }, { ...gut, id: '../e' }, gut];
  assert.deepEqual(katalog.pruefe({ format: 1, apps }).map((a) => a.id), ['a']);
});

test('Katalog: ohne Netz gilt die zuletzt geladene, sonst die mitgelieferte Liste', async () => {
  const cacheDatei = path.join(temp(), 'k.json');
  const kaputt = async () => { throw new Error('offline'); };
  assert.equal((await katalog.lade({ fetch: kaputt, wurzel: WURZEL, cacheDatei })).length, 3);
  const eine = JSON.parse(fs.readFileSync(path.join(WURZEL, 'katalog.json'), 'utf8'));
  eine.apps.length = 1;
  await katalog.lade({ fetch: async () => antwort(JSON.stringify(eine)), wurzel: WURZEL, cacheDatei });
  assert.equal((await katalog.lade({ fetch: kaputt, wurzel: WURZEL, cacheDatei })).length, 1);
});

test('GitHub: Release, ETag und fehlendes Release', async () => {
  const cacheDatei = path.join(temp(), 'r.json');
  const anfragen = [];
  const antworten = [
    antwort(JSON.stringify({ tag_name: 'v1.2', body: 'neu', assets: [{ name: 'a.zip', size: 3, digest: 'sha256:x', browser_download_url: 'u' }] }), { headers: { etag: '"1"' } }),
    { status: 304 }, { status: 404 },
  ];
  const g = new GitHub({ fetch: async (u, o) => { anfragen.push(o); return antworten.shift(); }, cacheDatei });
  assert.equal((await g.neuestes('r', 'a.zip')).version, '1.2');
  assert.equal((await g.neuestes('r', 'a.zip')).version, '1.2');
  assert.equal(anfragen[1].headers['If-None-Match'], '"1"');
  assert.equal(await g.neuestes('r', 'a.zip'), null);
  assert.equal(new GitHub({ cacheDatei }).gemerkt('r', 'a.zip').version, '1.2');
  assert.equal(new GitHub({ cacheDatei }).gemerkt('r', 'fehlt.zip'), null);
});

test('Download prüft Prüfsumme und Größe und räumt bei Fehlern auf', async () => {
  const inhalt = Buffer.from('hallo');
  const digest = `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}`;
  const ziel = path.join(temp(), 'x.exe');
  const fetch = async () => antwort(inhalt);
  const datei = { url: 'u', groesse: 5, digest };
  await ladeDatei({ fetch, datei, ziel });
  assert.equal(fs.readFileSync(ziel, 'utf8'), 'hallo');
  for (const schlecht of [{ ...datei, groesse: 4 }, { ...datei, groesse: 9 }, { ...datei, digest: `sha256:${'0'.repeat(64)}` }]) {
    await assert.rejects(ladeDatei({ fetch, datei: schlecht, ziel }), /beschädigt/);
    assert.ok(!fs.existsSync(ziel));
  }
  await assert.rejects(ladeDatei({ fetch, datei: { ...datei, digest: undefined }, ziel }), /Prüfsumme/);
});

test('ZIP installieren, aktualisieren und bei defekter ZIP alte Version behalten', async () => {
  const t = temp();
  const ziel = path.join(t, 'apps', 'spiel');
  const pack = (name, dateien) => { const p = path.join(t, name); fs.writeFileSync(p, zip(dateien)); return p; };
  await installiereZip({ zip: pack('1.zip', { 'Spiel.exe': '1', 'alt.txt': 'x' }), ziel, exe: 'Spiel.exe', version: '1.0' });
  assert.equal(zipEintrag(ziel, 'Spiel.exe').version, '1.0');
  await installiereZip({ zip: pack('2.zip', { 'Spiel/Spiel.exe': '2', 'Spiel/daten/a.bin': 'y' }), ziel, exe: 'Spiel.exe', version: '2.0' });
  assert.equal(zipEintrag(ziel, 'Spiel.exe').version, '2.0');
  assert.ok(!fs.existsSync(path.join(ziel, 'alt.txt')));
  await assert.rejects(installiereZip({ zip: pack('3.zip', { 'anders.exe': '3' }), ziel, exe: 'Spiel.exe', version: '3.0' }), /fehlt/);
  await assert.rejects(installiereZip({ zip: pack('4.zip', { '../boese.exe': '4', 'Spiel.exe': '4' }), ziel, exe: 'Spiel.exe', version: '4.0' }));
  assert.equal(zipEintrag(ziel, 'Spiel.exe').version, '2.0');
  assert.deepEqual(fs.readdirSync(path.join(t, 'apps')), ['spiel']);
});

test('Registry-Ausgabe lesen, auch mit Leerzeichen und Umlauten', () => {
  const w = leseWerte('\r\nHKEY_CURRENT_USER\\X\r\n    InstallLocation    REG_SZ    C:\\Users\\Jörg M\\TimeSaver\\\r\n    Inno Setup: App Path    REG_SZ    C:\\x\r\n    EstimatedSize    REG_DWORD    0x1\r\n');
  assert.equal(w.InstallLocation, 'C:\\Users\\Jörg M\\TimeSaver\\');
  assert.equal(w.EstimatedSize, '0x1');
});

function verwaltung({ installiert = null, laeuft = false, ja = true, code = 0 } = {}) {
  const t = temp();
  const inhalt = Buffer.from('installer');
  const aufrufe = [];
  fs.writeFileSync(path.join(t, 'A.exe'), '');
  const v = new Verwaltung({
    github: { neuestes: async () => ({ version: '2.0', text: '', groesse: inhalt.length, url: 'u', digest: `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}` }) },
    windows: {
      installerEintrag: async () => (installiert ? { version: installiert, ordner: t, deinstaller: 'd' } : null),
      laeuft: async () => laeuft,
      warteAuf: async (exe, args) => { aufrufe.push(args); return code; },
    },
    fetch: async () => antwort(inhalt),
    appsOrdner: path.join(t, 'apps'), tempOrdner: path.join(t, 'temp'), melde: () => {}, frage: async () => ja,
  });
  v.setzeKatalog([{ id: 'a', name: 'A', beschreibung: '', farbe: '#ffffff', art: 'installer', datei: 'A_Installer.exe', exe: 'A.exe', appId: 'x' }]);
  return { v, aufrufe, t };
}

test('Erste Installation zeigt den Installer, Updates laufen still', async () => {
  for (const [installiert, still] of [[null, false], ['1.0', true]]) {
    const { v, aufrufe, t } = verwaltung({ installiert });
    await v.pruefeAlleInstalliert();
    await v.pruefeNeues();
    assert.equal(v.zustand()[0].update, still);
    await v.installiere('a');
    assert.equal(aufrufe[0].includes('/SILENT'), still);
    assert.equal(v.zustand()[0].fehler, null);
    assert.deepEqual(fs.readdirSync(path.join(t, 'temp')), []);
  }
});

test('Läuft die App, wird vor dem Update gefragt', async () => {
  for (const ja of [true, false]) {
    const { v, aufrufe } = verwaltung({ installiert: '1.0', laeuft: true, ja });
    await v.pruefeAlleInstalliert();
    await v.pruefeNeues();
    await v.installiere('a');
    assert.equal(aufrufe.length, ja ? 1 : 0);
  }
});

test('Gescheitertes Update wird gemeldet, abgebrochene Erstinstallation nicht', async () => {
  for (const installiert of ['1.0', null]) {
    const { v } = verwaltung({ installiert, code: 2 });
    await v.pruefeAlleInstalliert();
    await v.pruefeNeues();
    await v.installiere('a');
    assert.equal(!!v.zustand()[0].fehler, !!installiert);
  }
});
