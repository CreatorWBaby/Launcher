const fs = require('fs');
const path = require('path');

const KATALOG_URL = 'https://raw.githubusercontent.com/CreatorWBaby/Launcher/main/katalog.json';
const ICON_URL = 'https://raw.githubusercontent.com/CreatorWBaby/Launcher/main/assets/icons/';

const DATEINAME = /^[\w][\w .-]*$/;

function istGueltig(a) {
  return !!a
    && /^[a-z0-9-]{1,40}$/.test(a.id)
    && typeof a.name === 'string' && a.name.length > 0
    && typeof a.beschreibung === 'string'
    && /^#[0-9a-f]{6}$/i.test(a.farbe)
    // Nur eigene Repositorys: Der Launcher führt aus, was er dort findet.
    && /^CreatorWBaby\/[\w.-]+$/.test(a.repo)
    && DATEINAME.test(a.datei)
    && DATEINAME.test(a.exe) && /\.exe$/i.test(a.exe)
    && (a.icon === undefined || (DATEINAME.test(a.icon) && /\.png$/i.test(a.icon)))
    && (a.spiel === undefined || typeof a.spiel === 'boolean')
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

module.exports = { lade, mitgeliefert, pruefe, ICON_URL };
