const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { vergleiche, sauber } = require('../src/lib/version');
const katalog = require('../src/lib/katalog');
const { GitHub, ladeDatei, holeDatei } = require('../src/lib/github');
const { Merker } = require('../src/lib/merker');
const { SelbstUpdate } = require('../src/lib/selbstupdate');
const { Automatik } = require('../src/lib/automatik');
const { installiereZip, zipEintrag, pruefePlatz } = require('../src/lib/zip');
const { leseWerte } = require('../src/lib/windows');
const mac = require('../src/lib/mac');
const { Sperre, ABSTAND_MS } = require('../src/lib/sperre');
const achievements = require('../src/lib/achievements');
const { Verwaltung, PAUSE_MS } = require('../src/lib/verwaltung');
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
  fs.rmSync(ziel);
  for (const [schlecht, warum] of [[{ groesse: 4 }, /beschädigt/], [{ groesse: 9 }, /unterbrochen/], [{ digest: `sha256:${'0'.repeat(64)}` }, /beschädigt/]]) {
    await assert.rejects(ladeDatei({ fetch, datei: { ...datei, ...schlecht }, ziel }), warum);
    assert.ok(!fs.existsSync(ziel));
  }
  await assert.rejects(ladeDatei({ fetch, datei: { ...datei, digest: undefined }, ziel }), /Prüfsumme/);
});

test('Abgebrochener Download geht an derselben Stelle weiter', async () => {
  const inhalt = 'ein großes Spiel';
  const datei = { url: 'u', groesse: Buffer.byteLength(inhalt), digest: `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}` };
  for (const kannFortsetzen of [true, false]) {
    const ziel = path.join(temp(), 'x.zip');
    const bereiche = [];
    const fetch = async (_url, opt) => {
      const bereich = opt.headers && opt.headers.Range;
      bereiche.push(bereich);
      if (bereiche.length === 1) {
        // Verbindung reißt nach den ersten Bytes ab
        return antwort(new ReadableStream({ start(c) { c.enqueue(Buffer.from(inhalt).subarray(0, 7)); }, pull(c) { c.error(new Error('net::ERR_CONNECTION_RESET')); } }));
      }
      const ab = kannFortsetzen ? Number(/\d+/.exec(bereich)[0]) : 0;
      return antwort(Buffer.from(inhalt).subarray(ab), { status: kannFortsetzen ? 206 : 200 });
    };
    await assert.rejects(ladeDatei({ fetch, datei, ziel }), /RESET/);
    assert.ok(!fs.existsSync(ziel));
    await ladeDatei({ fetch, datei, ziel });
    assert.deepEqual(bereiche, [undefined, 'bytes=7-']);
    assert.equal(fs.readFileSync(ziel, 'utf8'), inhalt);
    assert.deepEqual(fs.readdirSync(path.dirname(ziel)), ['x.zip']);
  }
});

test('Halber Download bleibt nach einem Abbruch der Verbindung liegen, nach "Abbrechen" nicht', async () => {
  for (const vonHand of [false, true]) {
    const { v, t } = verwaltung();
    await v.pruefeAlleInstalliert();
    await v.pruefeNeues();
    v.fetch = async () => antwort(new ReadableStream({
      start(c) { c.enqueue(Buffer.from('inst')); },
      pull(c) {
        if (vonHand) v.brichAb('a');
        c.error(new Error('net::ERR_CONNECTION_RESET'));
      },
    }));
    await v.installiere('a');
    const ordner = path.join(t, 'update', 'a');
    assert.equal(fs.existsSync(ordner) && fs.readdirSync(ordner).some((n) => n.endsWith('.teil')), !vonHand);
  }
});

test('Zu wenig Platz wird vorher gemeldet', async () => {
  await assert.rejects(pruefePlatz(temp(), 1e18), /nicht genug Platz/);
  await pruefePlatz(temp(), 1);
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
    appsOrdner: path.join(t, 'apps'), updateOrdner: path.join(t, 'update'), merker: new Merker({ datei: path.join(t, 'm.json') }),
    melde: () => {}, frage: async () => ja,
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
    assert.deepEqual(fs.readdirSync(path.join(t, 'update')), []);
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

// Nachgebauter PC: welche Programme laufen und was installiert ist
function pc() {
  const t = temp();
  const p = { t, laufen: new Set(), aufrufe: [], starts: [], beendet: 0, code: 0, version: '2.0', installiert: { a: '1.0', b: '1.0' }, fuerAlle: false, netz: true, zeit: 1e12 };
  const inhalt = Buffer.from('installer');
  const release = () => ({ version: p.version, text: '', groesse: inhalt.length, url: 'u', digest: `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}` });
  const fetch = async () => {
    if (!p.netz) throw new Error('net::ERR_INTERNET_DISCONNECTED');
    p.beimLaden?.();
    return antwort(inhalt);
  };
  for (const id of ['a', 'b', 'c']) fs.writeFileSync(path.join(t, `${id}.exe`), '');
  const windows = {
    installerEintrag: async (id) => (p.installiert[id] ? { version: p.installiert[id], ordner: t, deinstaller: 'd', fuerAlle: p.fuerAlle } : null),
    laeuft: async (exe) => p.laufen.has(exe),
    warteAuf: async (exe, args) => {
      const id = path.basename(exe)[0].toLowerCase();
      p.aufrufe.push([id, args]);
      if (!p.code) p.installiert[id] = p.version;
      return p.code;
    },
    starte: async (exe, args) => { p.starts.push([path.basename(exe), args]); },
  };
  const github = { gemerkt: () => undefined, neuestes: async () => release(), vergiss: () => {} };
  const merker = () => new Merker({ datei: path.join(t, 'm.json') });
  // So startet der Launcher: Version 1.0, Apps a (Werkzeug), b (Spiel) und c (nicht installiert)
  p.launcher = async ({ version = '1.0', neu = null } = {}) => {
    const m = merker();
    const v = new Verwaltung({ github, windows, fetch, merker: m, jetzt: () => p.zeit, appsOrdner: path.join(t, 'apps'), updateOrdner: path.join(t, 'update'), melde: () => {}, frage: async () => true });
    v.setzeKatalog(['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), beschreibung: '', farbe: '#ffffff', art: 'installer', datei: `${id}_Installer.exe`, exe: `${id}.exe`, appId: id, spiel: id === 'b' })));
    const selbst = new SelbstUpdate({
      version, ordner: path.join(t, 'update', 'launcher'), datei: 'L.exe', fetch, windows, github, repo: 'r', merker: m,
      fensterLage: () => 'minimiert', beenden: () => { p.beendet++; }, melde: () => {}, ansageMs: 0,
    });
    const automatik = new Automatik({ verwaltung: v, selbst, selbstAuto: true, melde: () => {}, warteMs: 60000 });
    await v.pruefeAlleInstalliert();
    await v.pruefeNeues();
    selbst.gefunden(neu && { ...release(), version: neu });
    const los = async () => { await automatik.anstossen(); clearTimeout(automatik.uhr); };
    return { v, selbst, automatik, los, zeile: (id) => v.zustand().find((a) => a.id === id) };
  };
  return p;
}

test('Automatik: installierte Apps werden ohne Klick und ohne Fenster aktualisiert, andere nicht', async () => {
  const p = pc();
  const l = await p.launcher();
  await l.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['a', 'b']);
  assert.ok(p.aufrufe.every(([, args]) => args.includes('/VERYSILENT') && !args.includes('/CLOSEAPPLICATIONS')));
  assert.equal(p.installiert.c, undefined);
  await l.los();
  assert.equal(p.aufrufe.length, 2);
});

test('Automatik: eine laufende App wird erst nach dem Schließen aktualisiert', async () => {
  const p = pc();
  p.laufen.add('a.exe');
  const l = await p.launcher();
  await l.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['b']);
  assert.equal(l.zeile('a').wartet, 'A');
  p.laufen.clear();
  await l.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['b', 'a']);
  assert.equal(l.zeile('a').wartet, null);
});

test('Automatik: solange ein Spiel läuft, passiert nichts', async () => {
  const p = pc();
  p.laufen.add('b.exe');
  const l = await p.launcher({ neu: '1.1' });
  await l.los();
  assert.deepEqual([p.aufrufe.length, p.starts.length], [0, 0]);
  assert.equal(l.zeile('a').wartet, 'B');
  assert.deepEqual(l.selbst.zustand().wartet, { spiel: 'B' });
  assert.equal(l.selbst.phase, null, 'während des Spiels wird auch nichts geladen');
});

test('Automatik: startet die App während des Downloads, wartet das Update mit der geladenen Datei', async () => {
  const p = pc();
  p.installiert.b = null;
  p.beimLaden = () => p.laufen.add('a.exe');
  const l = await p.launcher();
  await l.los();
  assert.equal(p.aufrufe.length, 0);
  assert.equal(l.zeile('a').wartet, 'A');
  p.laufen.clear();
  p.netz = false; // die Datei liegt schon da
  await l.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['a']);
});

test('Automatik: ein gescheitertes Update läuft nicht im Kreis, auch nicht nach einem Neustart', async () => {
  const p = pc();
  p.code = 2;
  let l = await p.launcher();
  await l.los();
  await l.los();
  assert.equal(p.aufrufe.length, 2);
  assert.match(l.zeile('a').fehler, /nicht abgeschlossen/);
  l = await p.launcher();
  await l.los();
  assert.equal(p.aufrufe.length, 2);
  p.version = '3.0';
  p.code = 0;
  l = await p.launcher();
  await l.los();
  assert.equal(p.aufrufe.length, 4);
});

test('Automatik: ohne Netz später noch einmal, abgebrochen erst beim nächsten Start', async () => {
  const p = pc();
  p.installiert.b = null;
  p.netz = false;
  const l = await p.launcher();
  await l.los();
  assert.match(l.zeile('a').fehler, /Keine Verbindung/);
  p.netz = true;
  await l.los();
  assert.equal(p.aufrufe.length, 0, 'nicht sofort wieder');
  p.zeit += PAUSE_MS;
  p.beimLaden = () => { p.beimLaden = null; l.v.brichAb('a'); };
  await l.los();
  p.zeit += PAUSE_MS;
  await l.los();
  assert.equal(p.aufrufe.length, 0);
  const neu = await p.launcher();
  await neu.los();
  assert.equal(p.aufrufe.length, 1);
});

test('Automatik: "Ohne Update starten" bricht den Download ab und holt ihn nach dem Schließen nach', async () => {
  const p = pc();
  p.installiert.a = null;
  const l = await p.launcher();
  let start;
  p.beimLaden = () => { p.beimLaden = null; start = l.v.starteOhneUpdate('b').then(() => p.laufen.add('b.exe')); };
  await l.los();
  await start;
  assert.deepEqual([p.aufrufe.length, p.starts.map(([exe]) => exe)], [0, ['b.exe']]);
  await l.los();
  assert.equal(p.aufrufe.length, 0);
  p.laufen.clear();
  await l.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['b']);
});

test('Automatik: für alle Benutzer installierte Apps bleiben dem Knopf überlassen', async () => {
  const p = pc();
  p.fuerAlle = true;
  const l = await p.launcher();
  await l.los();
  assert.equal(p.aufrufe.length, 0);
});

test('Selbst-Update: zuerst der Launcher, still mit Neustart, Apps danach der neue', async () => {
  const p = pc();
  const l = await p.launcher({ neu: '1.1' });
  await l.los();
  assert.deepEqual(p.starts, [['L.exe', ['--updated', '/S', '--force-run']]]);
  assert.deepEqual([p.beendet, p.aufrufe.length], [1, 0]);
  const neu = await p.launcher({ version: '1.1' });
  assert.deepEqual(neu.selbst.frisch, { version: '1.1', fenster: 'minimiert' });
  assert.ok(!fs.existsSync(path.join(p.t, 'update', 'launcher')));
  await neu.los();
  assert.deepEqual(p.aufrufe.map(([id]) => id), ['a', 'b']);
  assert.equal((await p.launcher({ version: '1.1' })).selbst.frisch, null);
});

test('Selbst-Update: klappt es nicht, startet der alte Launcher es nicht noch einmal von selbst', async () => {
  const p = pc();
  await (await p.launcher({ neu: '1.1' })).los();
  const l = await p.launcher({ neu: '1.1' });
  await l.los();
  assert.equal(p.starts.length, 1);
  assert.equal(l.selbst.zustand().gescheitert, true);
  assert.equal(p.aufrufe.length, 2, 'die Apps werden trotzdem aktualisiert');
  const spaeter = await p.launcher({ neu: '1.2' });
  await spaeter.los();
  assert.equal(p.starts.length, 2);
});

test('Selbst-Update: wartet, bis Installationen fertig und Spiele zu sind', async () => {
  const p = pc();
  const l = await p.launcher({ neu: '1.1' });
  let fertig;
  const arbeit = l.v.arbeite('a', 'laden', () => new Promise((ok) => { fertig = ok; }));
  await l.los();
  assert.deepEqual(l.selbst.zustand().wartet, { apps: true });
  assert.equal(p.starts.length, 0);
  fertig();
  await arbeit;
  p.laufen.add('b.exe');
  await l.los();
  assert.deepEqual(l.selbst.zustand().wartet, { spiel: 'B' });
  p.laufen.clear();
  await l.los();
  assert.equal(p.starts.length, 1);
});

test('Geladene Datei wird wiederverwendet, eine halbe oder andere neu geholt', async () => {
  const ziel = path.join(temp(), 'x.exe');
  let downloads = 0;
  const fetch = async () => { downloads++; return antwort('hallo'); };
  const datei = { url: 'u', groesse: 5, digest: `sha256:${crypto.createHash('sha256').update('hallo').digest('hex')}` };
  await holeDatei({ fetch, datei, ziel });
  await holeDatei({ fetch, datei, ziel });
  assert.equal(downloads, 1);
  fs.writeFileSync(ziel, 'hal');
  await holeDatei({ fetch, datei, ziel });
  fs.writeFileSync(ziel, 'HALLO');
  await holeDatei({ fetch, datei, ziel });
  assert.equal(downloads, 3);
  assert.equal(fs.readFileSync(ziel, 'utf8'), 'hallo');
});

test('Liste neu laden während einer Installation lässt die Zeile nicht hängen', async () => {
  const p = pc();
  const l = await p.launcher();
  let fertig;
  const arbeit = l.v.arbeite('a', 'laden', () => new Promise((ok) => { fertig = ok; }));
  l.v.setzeKatalog([...l.v.apps.values()].map((a) => ({ ...a.k })));
  assert.ok(l.zeile('a').arbeit);
  fertig();
  await arbeit;
  assert.equal(l.zeile('a').arbeit, null);
});

// Das Spiel vor und nach der Umbenennung: erst aus dem alten Repository, dann aus dem eigenen mit neuer Zählung
function umbenanntesSpiel() {
  const t = temp();
  const p = { laufen: new Set(), starts: [], releases: {}, dateien: {} };
  p.veroeffentliche = (repo, version, name, inhalt) => {
    const daten = zip(inhalt);
    p.dateien[name] = daten;
    p.releases[repo] = { version, text: '', name, groesse: daten.length, url: name, digest: `sha256:${crypto.createHash('sha256').update(daten).digest('hex')}` };
  };
  const passt = (repo, datei) => (p.releases[repo] && [].concat(datei).includes(p.releases[repo].name) ? p.releases[repo] : null);
  p.spiel = katalog.mitgeliefert(WURZEL).find((a) => a.id === 'germankart');
  p.v = new Verwaltung({
    github: { gemerkt: () => undefined, neuestes: async (repo, datei) => passt(repo, datei), vergiss: () => {} },
    windows: { laeuft: async (exe) => p.laufen.has(exe), starte: async (exe) => p.starts.push(path.basename(exe)) },
    fetch: async (url) => antwort(p.dateien[url]),
    merker: new Merker({ datei: path.join(t, 'm.json') }), appsOrdner: path.join(t, 'apps'), updateOrdner: path.join(t, 'update'),
    melde: () => {}, frage: async () => true,
  });
  p.v.setzeKatalog([p.spiel]);
  p.suche = async () => { await p.v.pruefeAlleInstalliert(); await p.v.pruefeNeues(); return p.v.zustand()[0]; };
  return p;
}

test('Umbenennung: SpazzerX ersetzt das installierte GermanKart, ältere Fassungen bleiben installierbar', async () => {
  const p = umbenanntesSpiel();
  assert.equal(p.spiel.name, 'SpazzerX');
  p.veroeffentliche('CreatorWBaby/GermanKart', '1.11.0', 'GermanKart-win-x64.zip', { 'GermanKart.exe': '1', 'alt.txt': 'x' });
  assert.equal((await p.suche()).neu.version, '1.11.0', 'im neuen Repository ist noch nichts');
  await p.v.installiere('germankart');
  await p.v.starte('germankart');

  p.veroeffentliche('CreatorWBaby/SpazzerX', '0.4.0', 'SpazzerX-win-x64.zip', { 'SpazzerX.exe': '2', 'GermanKart/Binaries/Win64/GermanKart-Win64-Shipping.exe': 's' });
  const vorher = await p.suche();
  assert.deepEqual([vorher.update, vorher.ersatz], [true, true], 'trotz kleinerer Nummer');
  p.laufen.add('GermanKart.exe');
  await p.v.installiere('germankart', { auto: true });
  assert.equal((await p.suche()).installiert, '1.11.0', 'das laufende alte Spiel bleibt');
  p.laufen.clear();
  await p.v.installiere('germankart', { auto: true });
  const nachher = await p.suche();
  assert.deepEqual([nachher.installiert, nachher.update], ['0.4.0', false]);
  assert.ok(!fs.existsSync(path.join(p.v.ziel(p.spiel), 'alt.txt')));
  await p.v.starte('germankart');
  assert.deepEqual(p.starts, ['GermanKart.exe', 'SpazzerX.exe']);

  // Unreal läuft unter einem eigenen Prozessnamen
  p.laufen.add('GermanKart-Win64-Shipping.exe');
  assert.ok(await p.v.laeuft(p.spiel));
  await p.v.entferne('germankart');
  assert.match(p.v.zustand()[0].fehler, /Beende SpazzerX/);

  // Ist das neue Repository einmal leer, kommt das alte Spiel trotz größerer Nummer nicht zurück
  p.laufen.clear();
  const erschienen = p.releases['CreatorWBaby/SpazzerX'];
  delete p.releases['CreatorWBaby/SpazzerX'];
  const ohne = await p.suche();
  assert.deepEqual([ohne.neu.version, ohne.update], ['1.11.0', false]);
  assert.deepEqual(p.v.autoKandidaten(), []);
  p.releases['CreatorWBaby/SpazzerX'] = erschienen;

  // Später wird das alte Repository privat: Für den Launcher ändert sich nichts
  delete p.releases['CreatorWBaby/GermanKart'];
  assert.equal((await p.suche()).neu.version, '0.4.0');

  // Danach zählt wieder nur die Nummer
  p.veroeffentliche('CreatorWBaby/SpazzerX', '1.0.0', 'SpazzerX-win-x64.zip', { 'SpazzerX.exe': '3' });
  const eins = await p.suche();
  assert.deepEqual([eins.update, eins.ersatz], [true, false]);
});

test('Umbenennung: ein Paket ohne das neue Programm ersetzt das alte Spiel nicht', async () => {
  const p = umbenanntesSpiel();
  p.veroeffentliche('CreatorWBaby/GermanKart', '1.11.0', 'GermanKart-win-x64.zip', { 'GermanKart.exe': '1' });
  await p.suche();
  await p.v.installiere('germankart');
  p.veroeffentliche('CreatorWBaby/SpazzerX', '0.4.0', 'SpazzerX-win-x64.zip', { 'GermanKart.exe': 'falsch verpackt' });
  await p.suche();
  await p.v.installiere('germankart');
  const z = await p.suche();
  assert.equal(z.installiert, '1.11.0');
  assert.equal(z.fehler, 'In der ZIP fehlt SpazzerX.exe.');
});

test('Umbenennung: der Katalog lässt auch für die neuen Namen nur eigene Repositorys zu', () => {
  const spiel = katalog.mitgeliefert(WURZEL).find((a) => a.id === 'germankart');
  const pruefe = (aenderung) => katalog.pruefe({ format: 1, apps: [{ ...spiel, ...aenderung }] }).length;
  assert.equal(pruefe({}), 1);
  for (const umbenannt of [{ ...spiel.umbenannt, repo: 'fremd/SpazzerX' }, { ...spiel.umbenannt, exe: '..\\x.exe' }, { ...spiel.umbenannt, datei: undefined }, null]) {
    assert.equal(pruefe({ umbenannt }), 0);
  }
  assert.equal(pruefe({ prozesse: ['a b.exe', '..\\x.exe'] }), 0);
});

test('Mac: nur Apps mit Mac-Fassung, mit deren Angaben', () => {
  const apps = katalog.fuerMac(katalog.mitgeliefert(WURZEL));
  assert.deepEqual(apps.map((a) => [a.id, a.art, a.repo, a.datei, a.exe]), [['germankart', 'zip', 'CreatorWBaby/SpazzerX', 'SpazzerX-mac-arm64.zip', 'SpazzerX.app']]);
  assert.equal(apps[0].umbenannt, undefined);
  assert.equal(apps[0].prozesse, undefined);
});

test('Mac: der Katalog lässt nur eigene Repositorys und Programmordner zu', () => {
  const eintrag = (mac) => ({ id: 'a', name: 'A', beschreibung: '', farbe: '#ffffff', repo: 'CreatorWBaby/A', art: 'zip', datei: 'A.zip', exe: 'A.exe', mac });
  const gut = { repo: 'CreatorWBaby/A', datei: 'A-mac.zip', app: 'A.app' };
  const gueltig = (mac) => katalog.pruefe({ format: 1, apps: [eintrag(mac)] }).length === 1;
  assert.ok(gueltig(gut));
  assert.ok(!gueltig({ ...gut, repo: 'fremd/A' }));
  assert.ok(!gueltig({ ...gut, app: '../A.app' }));
  assert.ok(!gueltig({ ...gut, app: 'A.sh' }));
  assert.ok(!gueltig({ ...gut, datei: 'A.dmg' }));
});

test('Mac: eine .app aus der ZIP gilt als installiert', async () => {
  const t = temp();
  const datei = path.join(t, 'spiel.zip');
  fs.writeFileSync(datei, zip({ 'SpazzerX.app/Contents/MacOS/SpazzerX': 'x' }));
  const ziel = path.join(t, 'Apps', 'germankart');
  await installiereZip({ zip: datei, ziel, exe: ['SpazzerX.app'], version: '1.0' });
  // Die Notiz des Launchers liegt neben der App, damit die Signatur der App heil bleibt
  assert.ok(fs.existsSync(path.join(ziel, 'launcher.json')));
  assert.ok(!fs.existsSync(path.join(ziel, 'SpazzerX.app', 'launcher.json')));
  assert.deepEqual(zipEintrag(ziel, ['SpazzerX.app']), { version: '1.0', ordner: ziel, exe: 'SpazzerX.app' });
});

test('Mac: aus einem schreibgeschützten Zwischenort heraus gibt es einen Hinweis statt eines Updates', async () => {
  const exe = path.join(temp(), 'AppTranslocation', 'x', 'W-BABY Launcher.app', 'Contents', 'MacOS', 'W-BABY Launcher');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  await assert.rejects(mac.installiereSelbst('gibt-es-nicht.zip', { exe }), /Programme/);
});

test('Mac: ob ein Programm läuft, entscheidet sein ganzer Pfad', { skip: process.platform === 'win32' }, async () => {
  const app = path.join(temp(), 'Mein Spiel.app');
  const programm = path.join(app, 'Contents', 'MacOS', 'Spiel');
  fs.mkdirSync(path.dirname(programm), { recursive: true });
  fs.copyFileSync('/bin/sleep', programm);
  fs.chmodSync(programm, 0o755);
  assert.equal(await mac.laeuft('Spiel', app), false);
  const p = require('child_process').spawn(programm, ['30']);
  await new Promise((ok) => p.on('spawn', ok));
  try {
    assert.equal(await mac.laeuft('Spiel', app), true);
    assert.equal(await mac.laeuft('Spiel', path.join(temp(), 'Mein Spiel.app')), false);
  } finally {
    p.kill();
  }
});

test('Selbst-Update: auf dem Mac tauscht der Launcher sich selbst aus', async () => {
  const t = temp();
  const inhalt = Buffer.from('zip');
  const aufrufe = [];
  let beendet = 0;
  const merker = new Merker({ datei: path.join(t, 'm.json') });
  const selbst = new SelbstUpdate({
    version: '1.0', ordner: path.join(t, 'launcher'), datei: 'L-mac.zip', repo: 'r', merker, ansageMs: 0,
    fetch: async () => antwort(inhalt), github: { vergiss: () => {} },
    windows: { installiereSelbst: async (d) => aufrufe.push(path.basename(d)), starte: async () => assert.fail('kein Installer') },
    fensterLage: () => 'vorn', beenden: () => { beendet++; }, melde: () => {},
  });
  selbst.gefunden({ version: '2.0', groesse: inhalt.length, url: 'u', digest: `sha256:${crypto.createHash('sha256').update(inhalt).digest('hex')}` });
  assert.ok(await selbst.lade());
  assert.ok(await selbst.installiere(async () => null));
  assert.deepEqual(aufrufe, ['L-mac.zip']);
  assert.equal(beendet, 1);
});

test('GitHub: fehlt die Datei im neuesten Release, gilt das jüngste, das sie hat', async () => {
  const asset = (name) => ({ name, size: 3, digest: 'sha256:x', browser_download_url: 'u' });
  const releases = [
    { tag_name: 'v3', assets: [asset('win.zip')] },
    { tag_name: 'v2b', prerelease: true, assets: [asset('mac.zip')] },
    { tag_name: 'v2', assets: [asset('win.zip'), asset('mac.zip')] },
    { tag_name: 'v1', assets: [asset('mac.zip')] },
  ];
  const anfragen = [];
  const cacheDatei = path.join(temp(), 'releases.json');
  let kopf = 'v3';
  const neu = () => new GitHub({
    cacheDatei, aeltere: true,
    umleitung: async (url) => ({ status: 302, ziel: `${url.replace(/latest$/, 'tag/')}${kopf}` }),
    fetch: async (url) => {
      anfragen.push(url.replace(/^.*\/releases/, ''));
      return antwort(JSON.stringify(url.endsWith('/latest') ? releases.find((r) => r.tag_name === kopf) : releases));
    },
  });
  for (let i = 0; i < 20; i++) assert.equal((await neu().neuestes('r', 'mac.zip')).version, '2');
  assert.deepEqual(anfragen, ['/latest', '?per_page=15']);
  assert.equal(neu().gemerkt('r', 'mac.zip').version, '2');
  assert.equal((await neu().neuestes('r', 'win.zip')).version, '3');
  assert.equal(await neu().neuestes('r', 'linux.zip'), null);
  // Kommt die Datei ans neueste Release nach, zählt wieder das
  releases[0].assets.push(asset('mac.zip'));
  const g = neu();
  g.jetzt = () => Date.now() + 11 * 60 * 1000;
  assert.equal((await g.neuestes('r', 'mac.zip')).version, '3');
  g.vergiss('r');
  assert.equal(g.gemerkt('r', 'mac.zip'), undefined);
});

test('Mac: Umlaute im Pfad zählen auch zerlegt', { skip: process.platform === 'win32' }, async () => {
  const basis = temp();
  const app = (form) => path.join(basis, `Spiel für alle`.normalize(form), 'X.app');
  const programm = path.join(app('NFD'), 'Contents', 'MacOS', 'X');
  fs.mkdirSync(path.dirname(programm), { recursive: true });
  fs.mkdirSync(path.join(app('NFC'), 'Contents'), { recursive: true });
  fs.copyFileSync('/bin/sleep', programm);
  fs.chmodSync(programm, 0o755);
  const p = require('child_process').spawn(programm, ['30']);
  await new Promise((ok) => p.on('spawn', ok));
  try {
    assert.equal(await mac.laeuft('X', app('NFC')), true);
  } finally {
    p.kill();
  }
});
