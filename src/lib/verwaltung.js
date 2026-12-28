const fs = require('fs');
const dateien = require('./dateien');
const path = require('path');
const { holeDatei } = require('./github');
const { installiereZip, zipEintrag } = require('./zip');
const { vergleiche } = require('./version');

// Nach einem gescheiterten automatischen Versuch ist eine Weile Ruhe, damit nichts ständig neu lädt.
const PAUSE_MS = 10 * 60 * 1000;

// Hält den Zustand aller Apps und führt Installieren, Starten und Entfernen aus.
class Verwaltung {
  constructor({ github, windows, fetch, appsOrdner, updateOrdner, merker, melde, frage, jetzt = Date.now }) {
    Object.assign(this, { github, windows, fetch, appsOrdner, updateOrdner, merker, melde, frage, jetzt });
    this.apps = new Map();
  }

  setzeKatalog(liste) {
    const alt = this.apps;
    // Bekannte Einträge bleiben dieselben Objekte, sonst verlöre eine laufende Installation ihre Zeile.
    this.apps = new Map(liste.map((k) => [k.id, Object.assign(
      alt.get(k.id) || { installiert: null, neu: null, geprueft: false, arbeit: null, fehler: null, wartet: null }, { k },
    )]));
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
      arbeit: a.arbeit && { art: a.arbeit.art, anteil: a.arbeit.anteil, auto: a.arbeit.auto },
      fehler: a.fehler,
      wartet: a.wartet,
    }));
  }

  // Führt eine Aufgabe pro App gleichzeitig höchstens einmal aus und zeigt Fehler an der App an.
  arbeite(id, art, tu, auto = false) {
    const a = this.apps.get(id);
    if (!a || a.arbeit) return Promise.resolve();
    a.fehler = null;
    a.wartet = null;
    a.arbeit = { art, anteil: null, auto, abbruch: new AbortController() };
    this.melde();
    a.fertig = (async () => {
      try {
        await tu(a);
      } catch (e) {
        if (!a.arbeit.abbruch.signal.aborted) a.fehler = verstaendlich(e);
      } finally {
        await this.pruefeInstalliert(a).catch(() => {});
        a.arbeit = null;
        this.melde();
      }
    })();
    return a.fertig;
  }

  // Installierte Apps, deren Update ohne Klick laufen darf. Jede Version nur einmal, damit nichts im Kreis läuft.
  autoKandidaten() {
    return [...this.apps.values()].filter((a) => a.installiert && a.neu && !a.arbeit
      && vergleiche(a.neu.version, a.installiert.version) > 0
      && !a.installiert.fuerAlle
      && a.uebersprungen !== a.neu.version
      && !(a.pause > this.jetzt())
      && this.merker.app(a.k.id) !== a.neu.version);
  }

  schritt(a, art, anteil) {
    const vorher = a.arbeit;
    const gleich = vorher.art === art && anteil !== null && vorher.anteil !== null && Math.abs(anteil - vorher.anteil) < 0.005 && anteil < 1;
    if (gleich) return;
    vorher.art = art;
    vorher.anteil = anteil;
    this.melde();
  }

  // Mit auto ohne Klick: nichts fragen, nichts anzeigen und nie eine laufende App anfassen.
  installiere(id, { auto = false } = {}) {
    return this.arbeite(id, 'laden', async (a) => {
      const { k, neu } = a;
      if (!neu) throw new Error(`${k.name} ist noch nicht erschienen.`);
      const istUpdate = !!a.installiert;
      if (istUpdate && await this.windows.laeuft(k.exe)) {
        if (auto) return;
        const weiter = k.art === 'installer' && await this.frage({
          text: `${k.name} läuft gerade`,
          detail: `Für das Update wird ${k.name} geschlossen. Nicht gespeicherte Arbeit darin geht verloren.`,
          ja: 'Schließen und aktualisieren',
        });
        if (k.art === 'zip') throw new Error(`Beende ${k.name} zuerst, dann klappt das Update.`);
        if (!weiter) return;
      }
      const ordner = path.join(this.updateOrdner, k.id);
      const datei = path.join(ordner, k.datei);
      let aufheben = false;
      try {
        await holeDatei({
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
        if (auto) {
          // Während des Downloads gestartet: Die Datei bleibt liegen, bis die App wieder zu ist.
          if (await this.windows.laeuft(k.exe)) { aufheben = true; return; }
          this.merker.setzeApp(k.id, neu.version);
        }
        this.schritt(a, 'installieren', null);
        if (k.art === 'zip') {
          await installiereZip({ zip: datei, ziel: this.ziel(k), exe: k.exe, version: neu.version });
        } else {
          // Beim ersten Mal zeigt der Installer Sprache und Haftungsausschluss. Updates laufen still,
          // von Hand mit denselben Schaltern wie die eingebaute Update-Funktion von TimeTaskTweak,
          // automatisch ganz ohne Fenster.
          let args = [];
          if (auto) args = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'];
          else if (istUpdate) args = ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS'];
          const code = await this.windows.warteAuf(datei, args);
          if (code !== 0 && istUpdate) throw new Error(`Das Update wurde nicht abgeschlossen (Code ${code}).`);
        }
      } catch (e) {
        // Scheitert es nur, weil die App gerade gestartet wurde, zählt der Versuch nicht.
        if (auto && await this.windows.laeuft(k.exe)) this.merker.setzeApp(k.id, null);
        if (auto && !a.arbeit.abbruch.signal.aborted) a.pause = this.jetzt() + PAUSE_MS;
        throw e;
      } finally {
        if (!aufheben) await fs.promises.rm(ordner, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
      }
    }, auto);
  }

  brichAb(id) {
    const a = this.apps.get(id);
    if (!a || !a.arbeit || a.arbeit.art !== 'laden') return;
    // Ein abgebrochenes automatisches Update fängt in diesem Lauf nicht wieder von selbst an.
    if (a.arbeit.auto) a.uebersprungen = a.neu.version;
    a.arbeit.abbruch.abort();
  }

  // "Ohne Update starten", auch während das Update schon lädt. Es läuft weiter, wenn die App wieder zu ist.
  async starteOhneUpdate(id) {
    const a = this.apps.get(id);
    if (a && a.arbeit && a.arbeit.auto && a.arbeit.art === 'laden') {
      a.arbeit.abbruch.abort();
      await a.fertig;
    }
    return this.starte(id);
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

function verstaendlich(e) {
  if (e.code === 'ENOSPC') return 'Auf dem Laufwerk ist nicht genug Platz.';
  if (['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return 'Windows oder der Virenschutz hat den Zugriff blockiert. Schließe das Programm und versuch es noch einmal.';
  if (/ERR_(INTERNET|NAME|NETWORK|CONNECTION|ADDRESS|TIMED)|fetch failed|terminated/i.test(e.message)) return 'Keine Verbindung zu GitHub. Prüfe dein Internet und versuch es noch einmal.';
  return e.message;
}

module.exports = { Verwaltung, verstaendlich, PAUSE_MS };
