const fs = require('fs');
const path = require('path');
const { holeDatei } = require('./github');
const { vergleiche } = require('./version');
const { verstaendlich, PAUSE_MS } = require('./verwaltung');

// Das Update des Launchers selbst: laden, installieren lassen, beenden. Der Installer startet ihn neu.
// Wann das passiert, entscheidet die Automatik.
class SelbstUpdate {
  constructor({ version, ordner, datei, fetch, windows, github, repo, merker, fensterLage, beenden, melde, ansageMs = 2500 }) {
    Object.assign(this, { version, ordner, datei, fetch, windows, github, repo, merker, fensterLage, beenden, melde, ansageMs });
    this.neu = null;
    this.phase = null; // 'laden', 'bereit' (geladen) oder 'installieren'
    this.anteil = 0;
    this.fehler = null;
    this.wartet = null; // { apps: true } oder { spiel: Name }

    // Nach einem gelungenen Update: Fensterlage merken, Installer wegräumen
    const letztes = merker.launcher;
    this.frisch = null;
    if (letztes && vergleiche(letztes.version, version) <= 0) {
      this.frisch = letztes;
      merker.launcher = null;
      try {
        fs.rmSync(ordner, { recursive: true, force: true });
      } catch {
        // Der Installer hält seine Datei noch fest, beim nächsten Update wird sie überschrieben
      }
    }
  }

  gefunden(release) {
    if (this.phase === 'laden' || this.phase === 'installieren') return;
    const neu = release && vergleiche(release.version, this.version) > 0 ? release : null;
    if (!neu || !this.neu || neu.version !== this.neu.version) {
      this.phase = null;
      this.fehler = null;
      this.wartet = null;
    }
    this.neu = neu;
  }

  // Diese Version wurde schon installiert und der Launcher ist trotzdem noch der alte.
  gescheitert() {
    const letztes = this.merker.launcher;
    return !!(this.neu && letztes && letztes.version === this.neu.version);
  }

  offen() {
    return !!this.neu && !this.gescheitert() && this.phase !== 'installieren' && !(this.pause > Date.now());
  }

  // Ergebnis: true, wenn der Installer geladen ist
  lade() {
    this.ladend ||= this.ladeJetzt().finally(() => { this.ladend = null; });
    return this.ladend;
  }

  async ladeJetzt() {
    if (this.phase === 'bereit') return true;
    this.phase = 'laden';
    this.anteil = 0;
    this.fehler = null;
    this.wartet = null;
    this.melde();
    let gezeigt = 0;
    try {
      await holeDatei({
        fetch: this.fetch, datei: this.neu, ziel: path.join(this.ordner, this.datei),
        fortschritt: (x) => {
          this.anteil = x;
          if (x - gezeigt >= 0.01) { gezeigt = x; this.melde(); }
        },
      });
      this.phase = 'bereit';
      return true;
    } catch (e) {
      if (e.code === 'PRUEFSUMME') this.github.vergiss(this.repo);
      this.phase = null;
      this.fehler = verstaendlich(e);
      this.pause = Date.now() + PAUSE_MS;
      return false;
    } finally {
      this.melde();
    }
  }

  // hindernis() sagt, warum gerade nicht neu gestartet werden darf, sonst null.
  // Ergebnis: true, wenn der Installer läuft
  async installiere(hindernis) {
    if (this.phase === 'installieren') return true;
    this.phase = 'installieren';
    this.wartet = null;
    this.fehler = null;
    this.melde();
    // Kurz ansagen, damit das Fenster nicht einfach verschwindet
    await new Promise((ok) => setTimeout(ok, this.ansageMs));
    this.wartet = await hindernis();
    if (this.wartet) {
      this.phase = 'bereit';
      this.melde();
      return false;
    }
    try {
      this.merker.launcher = { version: this.neu.version, fenster: this.fensterLage() };
      const neu = path.join(this.ordner, this.datei);
      // Auf dem Mac tauscht der Launcher sich selbst aus, unter Windows macht das der Installer
      if (this.windows.installiereSelbst) await this.windows.installiereSelbst(neu);
      else await this.windows.starte(neu, ['--updated', '/S', '--force-run']);
      this.beenden();
      return true;
    } catch (e) {
      this.phase = null;
      this.fehler = `Das Update ließ sich nicht starten: ${e.message}`;
      this.melde();
      return false;
    }
  }

  zustand() {
    return this.neu && {
      version: this.neu.version, phase: this.phase, anteil: this.anteil,
      fehler: this.fehler, wartet: this.wartet, gescheitert: this.gescheitert(),
    };
  }
}

module.exports = { SelbstUpdate };
