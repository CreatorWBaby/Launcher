const fs = require('fs');
const path = require('path');

const MAX_BYTES = 256 * 1024;
const MAX_ANZAHL = 200;
const STUFEN = ['gold', 'silber', 'bronze'];

// Steuerzeichen und Zeichen, die die Schreibrichtung umdrehen, haben in Anzeigetexten nichts verloren.
function text(wert, laenge) {
  if (typeof wert !== 'string') return '';
  return [...wert.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim()].slice(0, laenge).join('');
}

function erstesZeichen(wert) {
  const [erstes] = new Intl.Segmenter('de').segment(text(wert, 16));
  return erstes ? erstes.segment : '';
}

function zeitpunkt(wert) {
  const ms = typeof wert === 'string' ? Date.parse(wert) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

function fortschritt(wert) {
  if (!wert || !Number.isSafeInteger(wert.ist) || !Number.isSafeInteger(wert.ziel) || wert.ziel < 1) return null;
  return { ist: Math.min(Math.max(wert.ist, 0), wert.ziel), ziel: wert.ziel };
}

function eintrag(e) {
  const name = text(e.name, 80);
  if (typeof e.id !== 'string' || !/^[a-z0-9-]{1,60}$/.test(e.id) || !name) return null;
  const freigeschaltet = zeitpunkt(e.freigeschaltet);
  const stufe = STUFEN.includes(e.stufe) ? e.stufe : null;
  if (e.geheim === true && freigeschaltet === null) {
    return { id: e.id, name: 'Geheimes Achievement', beschreibung: 'Spiel weiter, um es zu entdecken.', zeichen: '?', stufe, freigeschaltet, fortschritt: null };
  }
  return { id: e.id, name, beschreibung: text(e.beschreibung, 200), zeichen: erstesZeichen(e.zeichen), stufe, freigeschaltet, fortschritt: fortschritt(e.fortschritt) };
}

// Die Datei schreibt ein anderes Programm. Was nicht zum Format passt, wird ausgelassen.
function pruefe(daten, appId) {
  if (!daten || daten.format !== 1 || daten.app !== appId || !Array.isArray(daten.achievements)) return [];
  const ids = new Set();
  return daten.achievements.slice(0, MAX_ANZAHL)
    .map((e) => (e && typeof e === 'object' ? eintrag(e) : null))
    .filter((e) => e && !ids.has(e.id) && ids.add(e.id));
}

function liesDatei(datei, appId) {
  try {
    const s = fs.statSync(datei);
    if (!s.isFile() || s.size > MAX_BYTES) return [];
    return pruefe(JSON.parse(fs.readFileSync(datei, 'utf8').replace(/^\uFEFF/, '')), appId);
  } catch {
    return [];
  }
}

// Zuletzt Freigeschaltetes zuerst, danach Gesperrtes in der Reihenfolge der App
function sortiere(liste) {
  const offen = liste.filter((e) => e.freigeschaltet === null);
  const frei = liste.filter((e) => e.freigeschaltet !== null).sort((a, b) => b.freigeschaltet - a.freigeschaltet);
  return [...frei, ...offen];
}

// Nur Apps aus dem Katalog, jeweils aus <ordner>/<id>.json
function lies(ordner, apps) {
  return apps
    .map((k) => ({ id: k.id, name: k.name, farbe: k.farbe, liste: sortiere(liesDatei(path.join(ordner, `${k.id}.json`), k.id)) }))
    .filter((a) => a.liste.length > 0);
}

module.exports = { lies, pruefe };
