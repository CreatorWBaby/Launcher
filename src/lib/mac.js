// Alles, was auf dem Mac anders ist als unter Windows (siehe windows.js). Ein Programm ist hier ein Ordner
// mit der Endung .app. Gepackt und getauscht wird mit den Werkzeugen von macOS, die Verknüpfungen,
// Ausführungsrechte und Signatur erhalten.
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('./dateien');
const { pruefePlatz, entpackteGroesse } = require('./zip');

function lauf(exe, args, env = process.env) {
  return new Promise((ok, nein) => {
    execFile(exe, args, { encoding: 'utf8', maxBuffer: 16e6, env }, (fehler, aus, meldung) => (fehler ? nein(new Error(String(meldung || fehler.message).trim())) : ok(aus)));
  });
}

// Läuft das Programm aus diesem .app-Ordner? Der Name allein sagt das auf dem Mac nicht.
async function laeuft(_name, app) {
  const echt = await fs.promises.realpath(app).catch(() => null);
  if (!echt) return false;
  // Ohne UTF-8 schreibt ps Umlaute als Codes, und macOS startet Programme mit zerlegten Umlauten
  const aus = await lauf('/bin/ps', ['-axww', '-o', 'command='], { ...process.env, LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }).catch(() => '');
  const anfaenge = [app, echt].map((a) => `${a}/Contents/MacOS/`.normalize('NFC'));
  return aus.normalize('NFC').split('\n').some((zeile) => anfaenge.some((a) => zeile.startsWith(a)));
}

const starte = (app) => lauf('/usr/bin/open', [app]);

// Gibt es auf dem Mac nicht
const installerEintrag = async () => null;

async function entpacke(zip, ziel) {
  await fs.promises.mkdir(ziel, { recursive: true });
  await pruefePlatz(ziel, await entpackteGroesse(zip));
  await lauf('/usr/bin/ditto', ['-x', '-k', zip, ziel]);
}

// Der .app-Ordner, aus dem der Launcher gerade läuft
const eigeneApp = (exe = process.execPath) => path.resolve(exe, '..', '..', '..');

// Reste eines früheren Selbst-Updates
async function raeumeAuf(app = eigeneApp()) {
  if (!app.endsWith('.app')) return;
  for (const rest of [`${app}.alt`, `${app}.neu`]) await fs.promises.rm(rest, { recursive: true, force: true }).catch(() => {});
}

// Tauscht den laufenden Launcher gegen den neuen aus der ZIP und öffnet ihn wieder, sobald dieser Prozess
// beendet ist. Der alte bleibt bis zum nächsten Start liegen, weil er noch läuft.
async function installiereSelbst(zip, { exe = process.execPath, pid = process.pid } = {}) {
  const app = eigeneApp(exe);
  const darfSchreiben = await fs.promises.access(path.dirname(app), fs.constants.W_OK).then(() => true, () => false);
  // Direkt aus dem Download geöffnet, startet macOS ein Programm aus einem schreibgeschützten Zwischenort
  if (!app.endsWith('.app') || app.split(path.sep).includes('AppTranslocation') || !darfSchreiben) {
    throw new Error('Zieh den Launcher zuerst in den Ordner „Programme“, dann kann er sich selbst aktualisieren.');
  }
  await raeumeAuf(app);
  const neu = `${app}.neu`;
  await entpacke(zip, neu);
  const name = (await fs.promises.readdir(neu)).find((n) => n.endsWith('.app'));
  if (!name) throw new Error('Im Download fehlt der Launcher.');
  await fs.promises.rename(app, `${app}.alt`);
  try {
    await fs.promises.rename(path.join(neu, name), app);
  } catch (e) {
    await fs.promises.rename(`${app}.alt`, app);
    throw e;
  }
  await fs.promises.rm(neu, { recursive: true, force: true }).catch(() => {});
  spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; /usr/bin/open -n "$2"', 'sh', String(pid), app],
    { detached: true, stdio: 'ignore' }).unref();
}

module.exports = { laeuft, starte, entpacke, installerEintrag, installiereSelbst, eigeneApp, raeumeAuf };
