const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sauber } = require('./version');

const API = 'https://api.github.com';
const WEB = 'https://github.com';
const STUNDE = 60 * 60 * 1000;
const DATEI_FEHLT_MS = 10 * 60 * 1000;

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
  constructor({ fetch, umleitung, cacheDatei, api = API, web = WEB, jetzt = Date.now }) {
    Object.assign(this, { fetch, umleitung, cacheDatei, api, web, jetzt });
    try {
      this.cache = JSON.parse(fs.readFileSync(cacheDatei, 'utf8'));
    } catch {
      this.cache = {};
    }
  }

  // Liefert das neueste Release, null wenn es noch keins gibt. Wirft GitHubFehler.
  async neuestes(repo, datei) {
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

  async frageApi(repo) {
    if (this.cache.gesperrtBis > this.jetzt()) throw this.fehlerZu(429, this.cache.gesperrtBis);
    let res;
    try {
      res = await this.fetch(`${this.api}/repos/${repo}/releases/latest`, {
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
    const d = await res.json();
    return {
      tag: d.tag_name,
      text: String(d.body || '').slice(0, 20000),
      dateien: (d.assets || []).map((a) => ({ name: a.name, groesse: a.size, digest: a.digest, url: a.browser_download_url })),
    };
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
    delete this.cache[repo];
    this.sichere();
  }

  sichere() {
    fs.mkdirSync(path.dirname(this.cacheDatei), { recursive: true });
    fs.writeFileSync(this.cacheDatei, JSON.stringify(this.cache));
  }

  // Zuletzt bekannter Stand ohne Netz: undefined, wenn diese App noch nie abgefragt wurde
  gemerkt(repo, datei) {
    const alt = this.cache[repo];
    return alt ? this.auswahl(alt.release, datei) : undefined;
  }

  // Ein Release ohne die erwartete Datei zählt als "noch nicht erschienen"
  auswahl(release, datei) {
    const d = release && release.dateien.find((x) => x.name === datei);
    return d ? { version: sauber(release.tag), text: release.text, ...d } : null;
  }
}

// Lädt eine Release-Datei und prüft Größe und SHA-256 gegen die Angaben von GitHub.
async function ladeDatei({ fetch, datei, ziel, fortschritt, signal }) {
  const soll = /^sha256:([0-9a-f]{64})$/.exec(datei.digest || '');
  if (!soll) throw new Error('Zu dieser Datei fehlt die Prüfsumme. Sie wurde nicht geladen.');
  const res = await fetch(datei.url, { cache: 'no-store', signal });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (Fehler ${res.status}).`);
  fs.mkdirSync(path.dirname(ziel), { recursive: true });
  const hash = crypto.createHash('sha256');
  const out = await fs.promises.open(ziel, 'w');
  let geladen = 0;
  let ok = false;
  try {
    for await (const teil of res.body) {
      signal?.throwIfAborted();
      geladen += teil.length;
      if (geladen > datei.groesse) break;
      hash.update(teil);
      await out.writeFile(teil);
      fortschritt?.(geladen / datei.groesse);
    }
    if (geladen !== datei.groesse || hash.digest('hex') !== soll[1]) {
      throw Object.assign(new Error('Der Download ist unvollständig oder beschädigt. Versuch es noch einmal.'), { code: 'PRUEFSUMME' });
    }
    ok = true;
  } finally {
    await out.close();
    if (!ok) fs.rmSync(ziel, { force: true });
  }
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
