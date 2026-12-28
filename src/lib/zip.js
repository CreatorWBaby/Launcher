const fs = require('./dateien');
const path = require('path');
const { pipeline } = require('stream/promises');
const yauzl = require('yauzl');

// Entpackt eine ZIP. yauzl weist absolute Pfade und ".." selbst ab, Verknüpfungen werden hier abgelehnt.
async function entpacke(zip, ziel, fortschritt) {
  const z = await yauzl.openPromise(zip);
  try {
    let n = 0;
    for await (const e of z.eachEntry()) {
      const pfad = path.join(ziel, e.fileName);
      if (((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new Error('Die ZIP enthält Verknüpfungen und wird nicht entpackt.');
      if (e.fileName.endsWith('/')) {
        await fs.promises.mkdir(pfad, { recursive: true });
      } else {
        await fs.promises.mkdir(path.dirname(pfad), { recursive: true });
        await pipeline(await z.openReadStreamPromise(e), fs.createWriteStream(pfad));
      }
      fortschritt?.(++n / z.entryCount);
    }
  } finally {
    z.close();
  }
}

// Das Programm darf direkt in der ZIP liegen oder in genau einem Unterordner.
function programmOrdner(ordner, exe) {
  if (fs.existsSync(path.join(ordner, exe))) return ordner;
  const inhalt = fs.readdirSync(ordner, { withFileTypes: true });
  if (inhalt.length === 1 && inhalt[0].isDirectory()) {
    const unter = path.join(ordner, inhalt[0].name);
    if (fs.existsSync(path.join(unter, exe))) return unter;
  }
  throw new Error(`In der ZIP fehlt ${exe}.`);
}

// Erst komplett entpacken, dann tauschen: Bricht etwas ab, bleibt die alte Version startbar.
async function installiereZip({ zip, ziel, exe, version, fortschritt }) {
  const neu = `${ziel}.neu`;
  const alt = `${ziel}.alt`;
  await fs.promises.rm(neu, { recursive: true, force: true });
  await fs.promises.rm(alt, { recursive: true, force: true });
  try {
    await entpacke(zip, neu, fortschritt);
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
    return fs.existsSync(path.join(ziel, exe)) ? { version, ordner: ziel } : null;
  } catch {
    return null;
  }
}

module.exports = { installiereZip, zipEintrag };
