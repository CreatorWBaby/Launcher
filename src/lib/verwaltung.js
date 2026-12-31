const fs = require('fs');
const dateien = require('./dateien');
const path = require('path');
const { holeDatei } = require('./github');
const { installiereZip, zipEintrag, pruefePlatz } = require('./zip');
const { vergleiche } = require('./version');

// Nach einem gescheiterten automatischen Versuch ist eine Weile Ruhe, damit nichts ständig neu lädt.
const PAUSE_MS = 10 * 60 * 1000;

// Bei umbenannten Apps gelten die neuen Namen zuerst und die alten für ältere Fassungen weiter.
const exenVon = (k) => (k.umbenannt ? [k.umbenannt.exe, k.exe] : [k.exe]);

// Wo nach dem neuesten Release gesucht wird, in dieser Reihenfolge. Die neuen Fassungen können in einem
// eigenen Repository liegen. Solange dort nichts ist, gilt das alte.
function quellen(k) {
  const u = k.umbenannt;
  if (!u) return [{ repo: k.repo, datei: k.datei }];
  if (!u.repo || u.repo === k.repo) return [{ repo: k.repo, datei: [u.datei, k.datei] }];
  return [{ repo: u.repo, datei: u.datei }, { repo: k.repo, datei: k.datei }];
}

// Ob "neu" die installierte Fassung ablöst: null, 'update' oder 'ersatz'. Liegt die umbenannte App in einem
// eigenen Repository, beginnt dort eine neue Zählung. Sie ersetzt das alte Programm auch mit kleinerer
// Versionsnummer, und zurück auf das alte geht es nie.
function abloesung({ k, installiert, neu }) {
  if (!installiert || !neu) return null;
  const u = k.umbenannt;
  if (u && u.repo && u.repo !== k.repo && u.exe !== k.exe) {
    const hatNeues = installiert.exe === u.exe;
    if (hatNeues !== (neu.repo === u.repo)) return hatNeues ? null : 'ersatz';
  }
  return vergleiche(neu.version, installiert.version) > 0 ? 'update' : null;
}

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
      a.installiert = zipEintrag(this.ziel(a.k), exenVon(a.k));
      return;
    }
    const e = await this.windows.installerEintrag(a.k.appId);
    a.installiert = e && fs.existsSync(path.join(e.ordner, a.k.exe)) ? e : null;
  }

  // Ob die App läuft, unter welchem ihrer Programmnamen auch immer
  async laeuft(k) {
    for (const exe of [...exenVon(k), ...(k.prozesse || [])]) {
      // Der Mac braucht den ganzen Pfad, Windows nur den Namen
      if (await this.windows.laeuft(exe, path.join(this.ziel(k), exe))) return true;
    }
    return false;
  }

  // Reste eines Entpackens, bei dem der Launcher geschlossen wurde. Das können mehrere GB sein.
  async raeumeAuf() {
    for (const { k } of this.apps.values()) {
      if (k.art === 'zip') await dateien.promises.rm(`${this.ziel(k)}.neu`, { recursive: true, force: true }).catch(() => {});
    }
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
      let neu = null;
      let geprueft = true;
      for (const { repo, datei } of quellen(a.k)) {
        let release = this.github.gemerkt(repo, datei);
        if (!nurUnbekannte || release === undefined) {
          try {
            release = await this.github.neuestes(repo, datei);
          } catch (e) {
            fehler = e;
          }
        }
        if (release === undefined) geprueft = false;
        if (release) {
          neu = { ...release, repo };
          break;
        }
      }
      a.neu = neu;
      a.geprueft = geprueft || !!neu;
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
      update: !!abloesung(a),
      ersatz: abloesung(a) === 'ersatz',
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
    return [...this.apps.values()].filter((a) => !a.arbeit && abloesung(a)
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
      if (istUpdate && await this.laeuft(k)) {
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
      const datei = path.join(ordner, neu.name || k.datei);
      let geladen = false;
      let aufheben = false;
      try {
        fs.mkdirSync(ordner, { recursive: true });
        if (!fs.existsSync(datei)) await pruefePlatz(ordner, neu.groesse);
        await holeDatei({
          fetch: this.fetch, datei: neu, ziel: datei, signal: a.arbeit.abbruch.signal,
          fortschritt: (x) => this.schritt(a, 'laden', x),
        }).catch(async (e) => {
          if (e.code === 'PRUEFSUMME') {
            // Vielleicht wurde die Datei im Release ausgetauscht: Angaben für den nächsten Versuch neu holen
            const repo = neu.repo || k.repo;
            this.github.vergiss(repo);
            const frisch = await this.github.neuestes(repo, neu.name || k.datei).catch(() => null);
            a.neu = frisch ? { ...frisch, repo } : neu;
          }
          throw e;
        });
        geladen = true;
        if (auto) {
          // Während des Downloads gestartet: Die Datei bleibt liegen, bis die App wieder zu ist.
          if (await this.laeuft(k)) { aufheben = true; return; }
          this.merker.setzeApp(k.id, neu.version);
        }
        this.schritt(a, 'installieren', null);
        if (k.art === 'zip') {
          await installiereZip({
            // Aus dem neuen Repository muss auch das neue Programm kommen
            zip: datei, ziel: this.ziel(k), exe: neu.repo !== k.repo ? k.umbenannt.exe : exenVon(k), version: neu.version,
            fortschritt: (x) => this.schritt(a, 'installieren', x), entpacker: this.windows.entpacke,
          });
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
        if (auto && await this.laeuft(k)) this.merker.setzeApp(k.id, null);
        // Ein halber Download bleibt zum Fortsetzen liegen, außer er wurde mit "Abbrechen" verworfen.
        // Nach einem gesperrten Zugriff muss die fertige Datei nicht noch einmal geladen werden.
        aufheben = geladen ? ['EPERM', 'EBUSY', 'EACCES'].includes(e.code) : !a.arbeit.verwerfen;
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
    a.arbeit.verwerfen = true;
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
      await this.windows.starte(path.join(a.installiert.ordner, a.installiert.exe || a.k.exe));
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
      if (await this.laeuft(a.k)) throw new Error(`Beende ${a.k.name} zuerst.`);
      const ja = await this.frage({
        text: `${a.k.name} entfernen?`,
        detail: 'Das Programm wird gelöscht. Du kannst es jederzeit wieder installieren.',
        ja: 'Entfernen',
      });
      if (!ja) return;
      await dateien.promises.rm(this.ziel(a.k), { recursive: true, force: true });
      await fs.promises.rm(path.join(this.updateOrdner, a.k.id), { recursive: true, force: true }).catch(() => {});
    });
  }
}

function verstaendlich(e) {
  if (e.code === 'ENOSPC') return 'Auf dem Laufwerk ist nicht genug Platz.';
  if (['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
    const wer = process.platform === 'darwin' ? 'macOS hat' : 'Windows oder der Virenschutz hat';
    return `${wer} den Zugriff blockiert. Schließe das Programm und versuch es noch einmal.`;
  }
  if (/ERR_(INTERNET|NAME|NETWORK|CONNECTION|ADDRESS|TIMED)|fetch failed|terminated/i.test(e.message)) return 'Keine Verbindung zu GitHub. Prüfe dein Internet und versuch es noch einmal.';
  return e.message;
}

module.exports = { Verwaltung, verstaendlich, PAUSE_MS };
