const fs = require('fs');
const path = require('path');

const KATALOG_URL = 'https://raw.githubusercontent.com/CreatorWBaby/Launcher/main/katalog.json';
const ICON_URL = 'https://raw.githubusercontent.com/CreatorWBaby/Launcher/main/assets/icons/';

const DATEINAME = /^[\w][\w .-]*$/;

const programm = (n) => DATEINAME.test(n) && /\.exe$/i.test(n);
// Nur eigene Repositorys: Der Launcher führt aus, was er dort findet.
const eigenes = (repo) => /^CreatorWBaby\/[\w.-]+$/.test(repo);

function istGueltig(a) {
  return !!a
    && /^[a-z0-9-]{1,40}$/.test(a.id)
    && typeof a.name === 'string' && a.name.length > 0
    && typeof a.beschreibung === 'string'
    && /^#[0-9a-f]{6}$/i.test(a.farbe)
    && eigenes(a.repo)
    && DATEINAME.test(a.datei)
    && programm(a.exe)
    && (a.prozesse === undefined || (Array.isArray(a.prozesse) && a.prozesse.every(programm)))
    && (a.umbenannt === undefined || (a.art === 'zip' && !!a.umbenannt && /\.zip$/i.test(a.umbenannt.datei)
      && DATEINAME.test(a.umbenannt.datei) && programm(a.umbenannt.exe)
      && (a.umbenannt.repo === undefined || eigenes(a.umbenannt.repo))))
    && (a.icon === undefined || (DATEINAME.test(a.icon) && /\.png$/i.test(a.icon)))
    && (a.spiel === undefined || typeof a.spiel === 'boolean')
    && (a.mac === undefined || (!!a.mac && eigenes(a.mac.repo) && DATEINAME.test(a.mac.datei) && /\.zip$/i.test(a.mac.datei)
      && DATEINAME.test(a.mac.app) && /\.app$/i.test(a.mac.app)))
    && ((a.art === 'zip' && /\.zip$/i.test(a.datei))
      || (a.art === 'installer' && /\.exe$/i.test(a.datei) && /^\{[0-9A-F-]{36}\}$/i.test(a.appId)));
}

// Einträge, die diese Launcher-Version nicht versteht, werden ausgelassen statt alles zu blockieren.
function pruefe(daten) {
  if (!daten || daten.format !== 1 || !Array.isArray(daten.apps)) throw new Error('Unbekanntes Katalogformat');
  const ids = new Set();
  return daten.apps.filter((a) => istGueltig(a) && !ids.has(a.id) && ids.add(a.id));
}

function mitgeliefert(wurzel) {
  return pruefe(JSON.parse(fs.readFileSync(path.join(wurzel, 'katalog.json'), 'utf8')));
}

// Reihenfolge: GitHub, zuletzt geladene Liste, mitgelieferte Liste.
async function lade({ fetch, wurzel, cacheDatei, url = KATALOG_URL }) {
  try {
    const res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const daten = await res.json();
    const apps = pruefe(daten);
    fs.mkdirSync(path.dirname(cacheDatei), { recursive: true });
    fs.writeFileSync(cacheDatei, JSON.stringify(daten));
    return apps;
  } catch {
    try {
      return pruefe(JSON.parse(fs.readFileSync(cacheDatei, 'utf8')));
    } catch {
      return mitgeliefert(wurzel);
    }
  }
}

// Auf dem Mac erscheinen nur Apps mit Mac-Fassung, mit deren Angaben. Die Windows-Angaben gelten dort nicht.
function fuerMac(apps) {
  return apps.filter((a) => a.mac).map(({ mac, umbenannt, prozesse, appId, ...a }) => (
    { ...a, art: 'zip', repo: mac.repo, datei: mac.datei, exe: mac.app }
  ));
}

module.exports = { lade, mitgeliefert, pruefe, fuerMac, ICON_URL };
