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
const { Sperre, ABSTAND_MS } = require('../src/lib/sperre');
const achievements = require('../src/lib/achievements');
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

// Nachgebautes GitHub: zählt API-Anfragen und lässt sich stören
function github(cacheDatei = path.join(temp(), 'r.json')) {
  const w = { tag: 'v1.2', dateien: ['a.zip'], api: 0, zeit: 1e12, offline: false, limit: null, status: 200, cacheDatei };
  w.neu = () => new GitHub({
    cacheDatei,
    jetzt: () => w.zeit,
    umleitung: async (url) => {
      if (w.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
      return { status: 302, ziel: w.tag ? `${url.replace(/latest$/, 'tag/')}${encodeURIComponent(w.tag)}` : url.replace(/\/latest$/, '') };
    },
    fetch: async () => {
      w.api++;
      if (w.limit) return antwort('{}', { status: 403, headers: { 'x-ratelimit-reset': String(w.limit / 1000) } });
      return antwort(JSON.stringify({ tag_name: w.tag, body: 'neu', assets: w.dateien.map((name) => ({ name, size: 3, digest: 'sha256:x', browser_download_url: 'u' })) }), { status: w.status });
    },
  });
  w.g = w.neu();
  return w;
}

test('GitHub: hundert Suchen kosten nur eine API-Anfrage pro neuer Version', async () => {
  const w = github();
  for (let i = 0; i < 100; i++) assert.equal((await w.neu().neuestes('r', 'a.zip')).version, '1.2');
  assert.equal(w.api, 1);
  w.tag = 'v1.3';
  assert.equal((await w.g.neuestes('r', 'a.zip')).version, '1.3');
  assert.equal(w.api, 2);
});

test('GitHub: ohne Release keine API-Anfrage, danach als bekannt gemerkt', async () => {
  const w = github();
  w.tag = null;
  assert.equal(w.g.gemerkt('r', 'a.zip'), undefined);
  assert.equal(await w.g.neuestes('r', 'a.zip'), null);
  assert.equal(w.api, 0);
  assert.equal(w.neu().gemerkt('r', 'a.zip'), null);
});

test('GitHub: noch nicht hochgeladene Datei wird höchstens alle zehn Minuten nachgefragt', async () => {
  const w = github();
  w.dateien = [];
  for (let i = 0; i < 5; i++) assert.equal(await w.g.neuestes('r', 'a.zip'), null);
  assert.equal(w.api, 1);
  w.dateien = ['a.zip'];
  w.zeit += 11 * 60 * 1000;
  assert.equal((await w.g.neuestes('r', 'a.zip')).version, '1.2');
});

test('GitHub: bei erreichtem Limit bis zum Ablauf nicht weiter anfragen, auch nach Neustart', async () => {
  const w = github();
  w.limit = w.zeit + 20 * 60 * 1000;
  for (let i = 0; i < 3; i++) {
    await assert.rejects(w.neu().neuestes('r', 'a.zip'), (e) => e.art === 'limit' && e.bis === w.limit);
  }
  assert.equal(w.api, 1);
  w.zeit = w.limit + 1;
  w.limit = null;
  assert.equal((await w.neu().neuestes('r', 'a.zip')).version, '1.2');
});

test('GitHub: fehlendes Internet und Störung werden unterschieden', async () => {
  const w = github();
  w.offline = true;
  await assert.rejects(w.g.neuestes('r', 'a.zip'), { art: 'netz' });
  w.offline = false;
  w.status = 502;
  await assert.rejects(w.g.neuestes('r', 'a.zip'), { art: 'stoerung' });
});

test('GitHub: gemerkte Angaben aus Version 1.0.1 bleiben brauchbar', async () => {
  const w = github();
  fs.writeFileSync(w.cacheDatei, JSON.stringify({ r: { etag: '"1"', release: { tag: 'v1.2', text: '', dateien: [{ name: 'a.zip' }] } } }));
  assert.equal((await w.neu().neuestes('r', 'a.zip')).version, '1.2');
  assert.equal(w.api, 0);
});

test('Suchsperre übersteht einen Neustart und hängt nicht bei verstellter Uhr', () => {
  const datei = path.join(temp(), 'suche.json');
  let zeit = 1e12;
  const neu = () => new Sperre({ datei, jetzt: () => zeit });
  assert.equal(neu().bis(), 0);
  neu().setze();
  assert.equal(neu().bis(), zeit + ABSTAND_MS);
  zeit += ABSTAND_MS;
  assert.equal(neu().bis(), 0);
  zeit -= 24 * 60 * 60 * 1000;
  assert.equal(neu().bis(), 0);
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
    github: { gemerkt: () => undefined, neuestes: async () => ({ version: '2.0', text: '', groesse: inhalt.length, url: 'u', digest: `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}` }) },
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

test('Während der Sperre wird nur nach unbekannten Apps gefragt', async () => {
  const { v } = verwaltung();
  let fragen = 0;
  const echt = v.github.neuestes;
  v.github.neuestes = async () => { fragen++; return echt(); };
  await v.pruefeNeues({ nurUnbekannte: true });
  assert.equal(fragen, 1);
  v.github.gemerkt = () => null;
  assert.equal(await v.pruefeNeues({ nurUnbekannte: true }), null);
  assert.equal(fragen, 1);
  assert.deepEqual([v.zustand()[0].geprueft, v.zustand()[0].neu], [true, null]);
});

test('Achievements: fremde Datei wird geprüft, gekürzt und sortiert', () => {
  const liste = achievements.pruefe({ format: 1, app: 'a', achievements: [
    { id: 'offen', name: 'Offen', fortschritt: { ist: 9, ziel: 5 } },
    { id: 'frei', name: 'Frei\u202e\n<b>x</b>', zeichen: '🏆🏆', stufe: 'gold', freigeschaltet: '2026-12-28T05:31:00Z' },
    { id: 'geheim', name: 'Verrat', beschreibung: 'Verrat', geheim: true },
    { id: 'lang', name: 'x'.repeat(500), stufe: 'platin', freigeschaltet: 'gestern', fortschritt: { ist: 'viel', ziel: 0 } },
    { id: 'frei', name: 'doppelt' }, { id: '../x', name: 'Pfad' }, { id: 'ohne-name' }, { id: 5, name: 'Zahl' }, null, 'text',
  ] }, 'a');
  assert.deepEqual(liste.map((e) => e.id), ['offen', 'frei', 'geheim', 'lang']);
  assert.deepEqual(liste[0].fortschritt, { ist: 5, ziel: 5 });
  assert.equal(liste[1].name, 'Frei <b>x</b>');
  assert.equal(liste[1].zeichen, '🏆');
  assert.ok(!JSON.stringify(liste[2]).includes('Verrat'));
  assert.deepEqual([liste[3].name.length, liste[3].stufe, liste[3].freigeschaltet, liste[3].fortschritt], [80, null, null, null]);
});

test('Achievements: fehlende, kaputte, zu große und fremde Dateien ergeben eine leere Ansicht', () => {
  const ordner = temp();
  const apps = ['fehlt', 'kaputt', 'gross', 'fremd', 'gut'].map((id) => ({ id, name: id, farbe: '#ffffff' }));
  const gut = (app) => JSON.stringify({ format: 1, app, achievements: [{ id: 'b', name: 'B' }, { id: 'c', name: 'C', freigeschaltet: '2026-01-01T00:00:00Z' }, { id: 'd', name: 'D', freigeschaltet: '2026-02-01T00:00:00Z' }] });
  assert.deepEqual(achievements.lies(path.join(ordner, 'gibt-es-nicht'), apps), []);
  fs.writeFileSync(path.join(ordner, 'kaputt.json'), '{"format":1,');
  fs.writeFileSync(path.join(ordner, 'gross.json'), gut('gross') + ' '.repeat(300 * 1024));
  fs.writeFileSync(path.join(ordner, 'fremd.json'), gut('gut'));
  fs.writeFileSync(path.join(ordner, 'gut.json'), gut('gut'));
  const a = achievements.lies(ordner, apps);
  assert.deepEqual(a.map((x) => x.id), ['gut']);
  assert.deepEqual(a[0].liste.map((e) => e.id), ['d', 'c', 'b']);
});
