const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sauber } = require('./version');

const API = 'https://api.github.com';

// Ohne Anmeldung erlaubt GitHub 60 Anfragen pro Stunde. Unveränderte Antworten (ETag, 304) zählen nicht mit.
class GitHub {
  constructor({ fetch, cacheDatei, api = API }) {
    this.fetch = fetch;
    this.cacheDatei = cacheDatei;
    this.api = api;
    try {
      this.cache = JSON.parse(fs.readFileSync(cacheDatei, 'utf8'));
    } catch {
      this.cache = {};
    }
  }

  // Liefert das neueste Release, null wenn es noch keins gibt. Wirft, wenn GitHub nicht antwortet.
  async neuestes(repo, datei) {
    const alt = this.cache[repo];
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'W-BABY-Launcher' };
    if (alt && alt.etag) headers['If-None-Match'] = alt.etag;
    const res = await this.fetch(`${this.api}/repos/${repo}/releases/latest`, {
      headers, cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    if (res.status === 304) return this.auswahl(alt.release, datei);
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429) throw new Error('GitHub lässt gerade keine weiteren Anfragen zu. Versuch es in einer Stunde wieder.');
    if (!res.ok) throw new Error(`GitHub antwortet mit Fehler ${res.status}.`);
    const d = await res.json();
    const release = {
      tag: d.tag_name,
      text: String(d.body || '').slice(0, 20000),
      dateien: (d.assets || []).map((a) => ({ name: a.name, groesse: a.size, digest: a.digest, url: a.browser_download_url })),
    };
    this.cache[repo] = { etag: res.headers.get('etag'), release };
    fs.mkdirSync(path.dirname(this.cacheDatei), { recursive: true });
    fs.writeFileSync(this.cacheDatei, JSON.stringify(this.cache));
    return this.auswahl(release, datei);
  }

  // Zuletzt bekannter Stand, wenn GitHub nicht erreichbar ist
  gemerkt(repo, datei) {
    const alt = this.cache[repo];
    return alt ? this.auswahl(alt.release, datei) : null;
  }

  // Ein Release ohne die erwartete Datei zählt als "noch nicht erschienen"
  auswahl(release, datei) {
    const d = release.dateien.find((x) => x.name === datei);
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
      throw new Error('Der Download ist unvollständig oder beschädigt. Versuch es noch einmal.');
    }
    ok = true;
  } finally {
    await out.close();
    if (!ok) fs.rmSync(ziel, { force: true });
  }
}

module.exports = { GitHub, ladeDatei };
