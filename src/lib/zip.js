const fs = require('./dateien');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const yauzl = require('yauzl');

const RESERVE = 200 * 1024 * 1024;

// Bricht vorher ab, wenn auf dem Laufwerk keine "bytes" mehr Platz haben.
async function pruefePlatz(ordner, bytes) {
  const s = await require('fs').promises.statfs(ordner).catch(() => null);
  const fehlt = s ? bytes + RESERVE - s.bavail * s.bsize : 0;
  if (fehlt <= 0) return;
  const gb = (Math.ceil(fehlt / 1e8) / 10).toLocaleString('de-DE');
  throw Object.assign(new Error(`Auf dem Laufwerk ist nicht genug Platz. Mach noch etwa ${gb} GB frei.`), { code: 'PLATZ' });
}

async function entpackteGroesse(zip) {
  const z = await yauzl.openPromise(zip);
  try {
    let summe = 0;
    for await (const e of z.eachEntry()) summe += e.uncompressedSize;
    return summe;
  } finally {
    z.close();
  }
}

// Entpackt eine ZIP. yauzl weist absolute Pfade und ".." selbst ab, Verknüpfungen werden hier abgelehnt.
async function entpacke(zip, ziel, fortschritt) {
  const gesamt = await entpackteGroesse(zip);
  await fs.promises.mkdir(path.dirname(ziel), { recursive: true });
  await pruefePlatz(path.dirname(ziel), gesamt);
  let fertig = 0;
  const zaehler = () => new Transform({
    transform(stueck, _kodierung, weiter) {
      fertig += stueck.length;
      fortschritt?.(fertig / gesamt);
      weiter(null, stueck);
    },
  });
  const z = await yauzl.openPromise(zip);
  try {
    for await (const e of z.eachEntry()) {
      const pfad = path.join(ziel, e.fileName);
      if (((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new Error('Die ZIP enthält Verknüpfungen und wird nicht entpackt.');
      if (e.fileName.endsWith('/')) {
        await fs.promises.mkdir(pfad, { recursive: true });
      } else {
        await fs.promises.mkdir(path.dirname(pfad), { recursive: true });
        await pipeline(await z.openReadStreamPromise(e), zaehler(), fs.createWriteStream(pfad));
      }
    }
  } finally {
    z.close();
  }
}

const vorhanden = (ordner, exe) => [].concat(exe).find((name) => fs.existsSync(path.join(ordner, name)));

// Das Programm darf direkt in der ZIP liegen oder in genau einem Unterordner.
// exe: ein Name oder mehrere, unter denen es liegen darf
function programmOrdner(ordner, exe) {
  if (vorhanden(ordner, exe)) return ordner;
  const inhalt = fs.readdirSync(ordner, { withFileTypes: true });
  if (inhalt.length === 1 && inhalt[0].isDirectory()) {
    const unter = path.join(ordner, inhalt[0].name);
    if (vorhanden(unter, exe)) return unter;
  }
  throw new Error(`In der ZIP fehlt ${[].concat(exe)[0]}.`);
}

// Erst komplett entpacken, dann tauschen: Bricht etwas ab, bleibt die alte Version startbar.
// entpacker: eigenes Entpacken des Systems, sonst das eingebaute
async function installiereZip({ zip, ziel, exe, version, fortschritt, entpacker = entpacke }) {
  const neu = `${ziel}.neu`;
  const alt = `${ziel}.alt`;
  await fs.promises.rm(neu, { recursive: true, force: true });
  await fs.promises.rm(alt, { recursive: true, force: true });
  try {
    await entpacker(zip, neu, fortschritt);
    const quelle = programmOrdner(neu, exe);
    await fs.promises.writeFile(path.join(quelle, 'launcher.json'), JSON.stringify({ version }));
    const hatteAlt = fs.existsSync(ziel);
    if (hatteAlt) await fs.promises.rename(ziel, alt);
    try {
      await fs.promises.rename(quelle, ziel);
    } catch (e) {
      if (hatteAlt) await fs.promises.rename(alt, ziel);
      throw e;
    }
  } finally {
    await fs.promises.rm(neu, { recursive: true, force: true }).catch(() => {});
    if (fs.existsSync(ziel)) await fs.promises.rm(alt, { recursive: true, force: true }).catch(() => {});
  }
}

function zipEintrag(ziel, exe) {
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(ziel, 'launcher.json'), 'utf8'));
    const name = vorhanden(ziel, exe);
    return name ? { version, ordner: ziel, exe: name } : null;
  } catch {
    return null;
  }
}

module.exports = { installiereZip, zipEintrag, pruefePlatz, entpackteGroesse };
