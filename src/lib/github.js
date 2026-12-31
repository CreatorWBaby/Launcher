const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sauber } = require('./version');

const API = 'https://api.github.com';
const WEB = 'https://github.com';
const STUNDE = 60 * 60 * 1000;
const DATEI_FEHLT_MS = 10 * 60 * 1000;

const kurz = (d) => ({
  tag: d.tag_name,
  text: String(d.body || '').slice(0, 20000),
  dateien: (d.assets || []).map((a) => ({ name: a.name, groesse: a.size, digest: a.digest, url: a.browser_download_url })),
});
const aelterSchluessel = (repo, datei) => `${repo} ${[].concat(datei).join(' ')}`;

// art: 'netz' (keine Verbindung), 'limit' (zu viele Abfragen, bis = Ende der Sperre), 'stoerung'
class GitHubFehler extends Error {
  constructor(art, text, bis = null) {
    super(text);
    this.art = art;
    this.bis = bis;
  }
}

// Ohne Anmeldung erlaubt die GitHub-API 60 Anfragen pro Stunde und Internetanschluss, auch unveränderte
// Antworten zählen mit. Deshalb verrät die Weiterleitung von github.com/…/releases/latest, welche Version
// die neueste ist. Die API wird nur gefragt, wenn es dazu noch keine gemerkten Angaben gibt.
class GitHub {
  // aeltere: Fehlt die Datei im neuesten Release, gilt das jüngste, das sie hat
  constructor({ fetch, umleitung, cacheDatei, api = API, web = WEB, jetzt = Date.now, aeltere = false }) {
    Object.assign(this, { fetch, umleitung, cacheDatei, api, web, jetzt, aeltere });
    try {
      this.cache = JSON.parse(fs.readFileSync(cacheDatei, 'utf8'));
    } catch {
      this.cache = {};
    }
  }

  // Liefert das neueste Release, null wenn es noch keins gibt. Wirft GitHubFehler.
  async neuestes(repo, datei) {
    const neueste = await this.ausNeuestem(repo, datei);
    if (neueste || !this.aeltere) return neueste;
    return this.ausAelterem(repo, datei);
  }

  async ausNeuestem(repo, datei) {
    const tag = await this.neuesterTag(repo);
    if (tag === null) return this.merke(repo, null, datei);
    const alt = this.cache[repo];
    if (alt && alt.release && alt.release.tag === tag) {
      // Fehlt die Datei, wird sie vielleicht gerade noch hochgeladen. Dann ab und zu erneut fragen.
      const frisch = this.jetzt() - (alt.zeit || 0) < DATEI_FEHLT_MS;
      if (frisch || this.auswahl(alt.release, datei)) return this.auswahl(alt.release, datei);
    }
    return this.merke(repo, await this.frageApi(repo), datei);
  }

  async neuesterTag(repo) {
    let antwort;
    try {
      antwort = await this.umleitung(`${this.web}/${repo}/releases/latest`);
    } catch {
      throw new GitHubFehler('netz', 'Keine Verbindung zu GitHub.');
    }
    if (antwort.ziel) {
      const m = /\/releases\/tag\/([^/?#]+)$/.exec(antwort.ziel);
      return m ? decodeURIComponent(m[1]) : null;
    }
    if (antwort.status === 404) return null;
    throw this.fehlerZu(antwort.status);
  }

  // Mac- und Windows-Fassung hängen am selben Release, werden aber nicht immer gleichzeitig fertig.
  // Die Liste wird nur geholt, wenn sich das neueste Release geändert hat.
  async ausAelterem(repo, datei) {
    const kopf = this.cache[repo] && this.cache[repo].release;
    if (!kopf) return null;
    const schluessel = aelterSchluessel(repo, datei);
    let alt = this.cache[schluessel];
    if (!alt || alt.kopf !== kopf.tag) {
      const liste = await this.frage(`/repos/${repo}/releases?per_page=15`);
      const release = (liste || []).filter((d) => !d.draft && !d.prerelease).map(kurz).find((r) => this.auswahl(r, datei));
      alt = this.cache[schluessel] = { kopf: kopf.tag, release: release || null };
      this.sichere();
    }
    return this.auswahl(alt.release, datei);
  }

  async frageApi(repo) {
    const d = await this.frage(`/repos/${repo}/releases/latest`);
    return d && kurz(d);
  }

  async frage(pfad) {
    if (this.cache.gesperrtBis > this.jetzt()) throw this.fehlerZu(429, this.cache.gesperrtBis);
    let res;
    try {
      res = await this.fetch(`${this.api}${pfad}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'W-BABY-Launcher' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new GitHubFehler('netz', 'Keine Verbindung zu GitHub.');
    }
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      this.cache.gesperrtBis = Math.min(reset > this.jetzt() ? reset : Infinity, this.jetzt() + STUNDE);
      this.sichere();
      throw this.fehlerZu(429, this.cache.gesperrtBis);
    }
    if (!res.ok) throw this.fehlerZu(res.status);
    return res.json();
  }

  fehlerZu(status, bis = null) {
    if (status === 429) return new GitHubFehler('limit', 'GitHub beantwortet gerade keine weiteren Abfragen von deinem Anschluss.', bis);
    return new GitHubFehler('stoerung', `GitHub hat gerade eine Störung (Fehler ${status}).`);
  }

  merke(repo, release, datei) {
    this.cache[repo] = { release, zeit: this.jetzt() };
    this.sichere();
    return this.auswahl(release, datei);
  }

  // Nach einem beschädigten Download: Angaben beim nächsten Mal neu holen
  vergiss(repo) {
    for (const k of Object.keys(this.cache)) if (k === repo || k.startsWith(`${repo} `)) delete this.cache[k];
    this.sichere();
  }

  sichere() {
    fs.mkdirSync(path.dirname(this.cacheDatei), { recursive: true });
    fs.writeFileSync(this.cacheDatei, JSON.stringify(this.cache));
  }

  // Zuletzt bekannter Stand ohne Netz: undefined, wenn diese App noch nie abgefragt wurde
  gemerkt(repo, datei) {
    const alt = this.cache[repo];
    if (!alt) return undefined;
    const aelter = this.aeltere && this.cache[aelterSchluessel(repo, datei)];
    return this.auswahl(alt.release, datei) || (aelter ? this.auswahl(aelter.release, datei) : null);
  }

  // datei: ein Name oder mehrere, der erste vorhandene zählt.
  // Ein Release ohne die erwartete Datei zählt als "noch nicht erschienen"
  auswahl(release, datei) {
    for (const name of release ? [].concat(datei) : []) {
      const d = release.dateien.find((x) => x.name === name);
      if (d) return { version: sauber(release.tag), text: release.text, ...d };
    }
    return null;
  }
}

// Lädt eine Release-Datei und prüft Größe und SHA-256 gegen die Angaben von GitHub.
// Ein abgebrochener Download geht beim nächsten Mal an derselben Stelle weiter.
async function ladeDatei({ fetch, datei, ziel, fortschritt, signal }) {
  const soll = /^sha256:([0-9a-f]{64})$/.exec(datei.digest || '');
  if (!soll) throw new Error('Zu dieser Datei fehlt die Prüfsumme. Sie wurde nicht geladen.');
  fs.mkdirSync(path.dirname(ziel), { recursive: true });
  // Der angefangene Teil trägt die Prüfsumme im Namen, damit er nie zu einer anderen Fassung passt.
  const angefangen = `${ziel}.${soll[1].slice(0, 16)}.teil`;
  let hash = crypto.createHash('sha256');
  let geladen = 0;
  const da = fs.statSync(angefangen, { throwIfNoEntry: false });
  if (da && da.size <= datei.groesse) {
    for await (const teil of fs.createReadStream(angefangen)) hash.update(teil);
    geladen = da.size;
  }
  if (!geladen || geladen < datei.groesse) {
    const res = await fetch(datei.url, { cache: 'no-store', signal, ...(geladen && { headers: { Range: `bytes=${geladen}-` } }) });
    if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (Fehler ${res.status}).`);
    if (geladen && res.status !== 206) {
      // Der Server schickt doch alles von vorn
      hash = crypto.createHash('sha256');
      geladen = 0;
    }
    const out = await fs.promises.open(angefangen, geladen ? 'a' : 'w');
    try {
      for await (const teil of res.body) {
        signal?.throwIfAborted();
        geladen += teil.length;
        if (geladen > datei.groesse) break;
        hash.update(teil);
        await out.writeFile(teil);
        fortschritt?.(geladen / datei.groesse);
      }
    } finally {
      await out.close();
    }
  }
  if (geladen < datei.groesse) throw new Error('Der Download wurde unterbrochen. Beim nächsten Versuch geht es an derselben Stelle weiter.');
  if (geladen > datei.groesse || hash.digest('hex') !== soll[1]) {
    fs.rmSync(angefangen, { force: true });
    throw Object.assign(new Error('Der Download ist unvollständig oder beschädigt. Versuch es noch einmal.'), { code: 'PRUEFSUMME' });
  }
  await fs.promises.rename(angefangen, ziel);
}

// Wie ladeDatei, nimmt aber eine schon vollständig geladene Datei, statt sie noch einmal zu holen.
async function holeDatei(auftrag) {
  const { datei, ziel, signal } = auftrag;
  try {
    if (fs.statSync(ziel).size === datei.groesse) {
      const hash = crypto.createHash('sha256');
      for await (const teil of fs.createReadStream(ziel)) hash.update(teil);
      if (`sha256:${hash.digest('hex')}` === datei.digest) return signal?.throwIfAborted();
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await ladeDatei(auftrag);
}

module.exports = { GitHub, GitHubFehler, ladeDatei, holeDatei };
