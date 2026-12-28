const fs = require('fs');
const dateien = require('./dateien');
const path = require('path');
const { ladeDatei } = require('./github');
const { installiereZip, zipEintrag } = require('./zip');
const { vergleiche } = require('./version');

// Hält den Zustand aller Apps und führt Installieren, Starten und Entfernen aus.
class Verwaltung {
  constructor({ github, windows, fetch, appsOrdner, tempOrdner, melde, frage }) {
    Object.assign(this, { github, windows, fetch, appsOrdner, tempOrdner, melde, frage });
    this.apps = new Map();
  }

  setzeKatalog(liste) {
    const alt = this.apps;
    this.apps = new Map(liste.map((k) => [k.id, {
      k, installiert: null, neu: null, geprueft: false, arbeit: null, fehler: null, ...pick(alt.get(k.id)),
    }]));
  }

  ziel(k) { return path.join(this.appsOrdner, k.id); }

  async pruefeInstalliert(a) {
    if (a.k.art === 'zip') {
      a.installiert = zipEintrag(this.ziel(a.k), a.k.exe);
      return;
    }
    const e = await this.windows.installerEintrag(a.k.appId);
    a.installiert = e && fs.existsSync(path.join(e.ordner, a.k.exe)) ? e : null;
  }

  async pruefeAlleInstalliert() {
    await Promise.all([...this.apps.values()].filter((a) => !a.arbeit).map((a) => this.pruefeInstalliert(a)));
    this.melde();
  }

  // Gibt den Grund zurück, wenn GitHub für mindestens eine App keine Auskunft gab, sonst null.
  // Mit nurUnbekannte reichen gemerkte Angaben, gefragt wird nur nach Apps ohne solche.
  async pruefeNeues({ nurUnbekannte = false } = {}) {
    let fehler = null;
    await Promise.all([...this.apps.values()].map(async (a) => {
      let neu = this.github.gemerkt(a.k.repo, a.k.datei);
      if (!nurUnbekannte || neu === undefined) {
        try {
          neu = await this.github.neuestes(a.k.repo, a.k.datei);
        } catch (e) {
          fehler = e;
        }
      }
      a.neu = neu || null;
      a.geprueft = neu !== undefined;
    }));
    this.melde();
    return fehler;
  }

  zustand() {
    return [...this.apps.values()].map((a) => ({
      id: a.k.id,
      name: a.k.name,
      beschreibung: a.k.beschreibung,
      farbe: a.k.farbe,
      icon: a.k.icon || null,
      installiert: a.installiert && a.installiert.version,
      neu: a.neu && { version: a.neu.version, text: a.neu.text, groesse: a.neu.groesse },
      update: !!(a.installiert && a.neu && vergleiche(a.neu.version, a.installiert.version) > 0),
      geprueft: a.geprueft,
      arbeit: a.arbeit && { art: a.arbeit.art, anteil: a.arbeit.anteil },
      fehler: a.fehler,
    }));
  }

  // Führt eine Aufgabe pro App gleichzeitig höchstens einmal aus und zeigt Fehler an der App an.
  async arbeite(id, art, tu) {
    const a = this.apps.get(id);
    if (!a || a.arbeit) return;
    a.fehler = null;
    a.arbeit = { art, anteil: null, abbruch: new AbortController() };
    this.melde();
    try {
      await tu(a);
    } catch (e) {
      if (!a.arbeit.abbruch.signal.aborted) a.fehler = verstaendlich(e);
    } finally {
      await this.pruefeInstalliert(a).catch(() => {});
      a.arbeit = null;
      this.melde();
    }
  }

  schritt(a, art, anteil) {
    const vorher = a.arbeit;
    const gleich = vorher.art === art && anteil !== null && vorher.anteil !== null && Math.abs(anteil - vorher.anteil) < 0.005 && anteil < 1;
    if (gleich) return;
    vorher.art = art;
    vorher.anteil = anteil;
    this.melde();
  }

  installiere(id) {
    return this.arbeite(id, 'laden', async (a) => {
      const { k, neu } = a;
      if (!neu) throw new Error(`${k.name} ist noch nicht erschienen.`);
      const istUpdate = !!a.installiert;
      if (istUpdate && await this.windows.laeuft(k.exe)) {
        const weiter = k.art === 'installer' && await this.frage({
          text: `${k.name} läuft gerade`,
          detail: `Für das Update wird ${k.name} geschlossen. Nicht gespeicherte Arbeit darin geht verloren.`,
          ja: 'Schließen und aktualisieren',
        });
        if (k.art === 'zip') throw new Error(`Beende ${k.name} zuerst, dann klappt das Update.`);
        if (!weiter) return;
      }
      fs.mkdirSync(this.tempOrdner, { recursive: true });
      const ordner = fs.mkdtempSync(path.join(this.tempOrdner, `${k.id}-`));
      const datei = path.join(ordner, k.datei);
      try {
        await ladeDatei({
          fetch: this.fetch, datei: neu, ziel: datei, signal: a.arbeit.abbruch.signal,
          fortschritt: (x) => this.schritt(a, 'laden', x),
        }).catch(async (e) => {
          if (e.code === 'PRUEFSUMME') {
            // Vielleicht wurde die Datei im Release ausgetauscht: Angaben für den nächsten Versuch neu holen
            this.github.vergiss(k.repo);
            a.neu = await this.github.neuestes(k.repo, k.datei).catch(() => neu);
          }
          throw e;
        });
        this.schritt(a, 'installieren', null);
        if (k.art === 'zip') {
          await installiereZip({ zip: datei, ziel: this.ziel(k), exe: k.exe, version: neu.version });
        } else {
          // Beim ersten Mal zeigt der Installer Sprache und Haftungsausschluss. Updates laufen still,
          // mit denselben Schaltern wie die eingebaute Update-Funktion von TimeTaskTweak.
          const args = istUpdate ? ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS'] : [];
          const code = await this.windows.warteAuf(datei, args);
          if (code !== 0 && istUpdate) throw new Error(`Das Update wurde nicht abgeschlossen (Code ${code}).`);
        }
      } finally {
        await fs.promises.rm(ordner, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
      }
    });
  }

  brichAb(id) {
    const a = this.apps.get(id);
    if (a && a.arbeit && a.arbeit.art === 'laden') a.arbeit.abbruch.abort();
  }

  starte(id) {
    return this.arbeite(id, 'starten', async (a) => {
      await this.pruefeInstalliert(a);
      if (!a.installiert) throw new Error(`${a.k.name} ist nicht mehr installiert.`);
      await this.windows.starte(path.join(a.installiert.ordner, a.k.exe));
    });
  }

  entferne(id) {
    return this.arbeite(id, 'entfernen', async (a) => {
      if (!a.installiert) return;
      if (a.k.art === 'installer') {
        // Der Deinstaller fragt selbst nach
        await this.windows.warteAuf(a.installiert.deinstaller);
        return;
      }
      if (await this.windows.laeuft(a.k.exe)) throw new Error(`Beende ${a.k.name} zuerst.`);
      const ja = await this.frage({
        text: `${a.k.name} entfernen?`,
        detail: 'Das Programm wird gelöscht. Du kannst es jederzeit wieder installieren.',
        ja: 'Entfernen',
      });
      if (ja) await dateien.promises.rm(this.ziel(a.k), { recursive: true, force: true });
    });
  }
}

function pick(a) {
  return a ? { installiert: a.installiert, neu: a.neu, geprueft: a.geprueft, arbeit: a.arbeit, fehler: a.fehler } : {};
}

function verstaendlich(e) {
  if (e.code === 'ENOSPC') return 'Auf dem Laufwerk ist nicht genug Platz.';
  if (['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return 'Windows oder der Virenschutz hat den Zugriff blockiert. Schließe das Programm und versuch es noch einmal.';
  if (/ERR_(INTERNET|NAME|NETWORK|CONNECTION|ADDRESS|TIMED)|fetch failed|terminated/i.test(e.message)) return 'Keine Verbindung zu GitHub. Prüfe dein Internet und versuch es noch einmal.';
  return e.message;
}

module.exports = { Verwaltung };
