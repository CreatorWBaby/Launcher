// Aktualisiert ohne Klick: erst den Launcher selbst, dann die installierten Apps, eine nach der anderen.
// Solange ein Spiel läuft, passiert nichts. Eine laufende App ist erst nach dem Schließen dran.
class Automatik {
  constructor({ verwaltung, selbst, selbstAuto, windows, melde, warteMs = 10000 }) {
    Object.assign(this, { verwaltung, selbst, selbstAuto, windows, melde, warteMs });
    this.laeuft = null;
    this.nochmal = false;
    this.uhr = null;
  }

  anstossen() {
    if (this.laeuft) {
      this.nochmal = true;
      return this.laeuft;
    }
    clearTimeout(this.uhr);
    this.laeuft = (async () => {
      let wartet = false;
      try {
        do {
          this.nochmal = false;
          wartet = await this.durchgang();
        } while (this.nochmal);
      } finally {
        this.laeuft = null;
        if (wartet) this.uhr = setTimeout(() => this.anstossen(), this.warteMs);
      }
    })();
    return this.laeuft;
  }

  async laufendesSpiel() {
    for (const a of this.verwaltung.apps.values()) {
      if (a.k.spiel && await this.windows.laeuft(a.k.exe)) return a.k.name;
    }
    return null;
  }

  // Warum der Launcher gerade nicht neu starten darf, sonst null
  async hindernis() {
    if ([...this.verwaltung.apps.values()].some((a) => a.arbeit)) return { apps: true };
    const spiel = await this.laufendesSpiel();
    return spiel ? { spiel } : null;
  }

  // Ergebnis: true, wenn etwas wartet und später noch einmal nachzusehen ist
  async durchgang() {
    const launcher = this.selbstAuto && this.selbst.offen();
    for (const a of this.verwaltung.apps.values()) a.wartet = null;
    if (!launcher && !this.verwaltung.autoKandidaten().length) {
      this.melde();
      return false;
    }

    const spiel = await this.laufendesSpiel();
    if (spiel) {
      if (launcher) this.selbst.wartet = { spiel };
      for (const a of this.verwaltung.autoKandidaten()) a.wartet = spiel;
      this.melde();
      return true;
    }

    // Der Launcher zuerst: Sein Neustart darf keine App-Installation abschneiden.
    if (launcher && await this.selbst.lade()) {
      this.selbst.wartet = await this.hindernis();
      if (!this.selbst.wartet && await this.selbst.installiere(() => this.hindernis())) return false;
      if (this.selbst.wartet) {
        this.melde();
        return true;
      }
    }

    let wartet = false;
    for (const { k } of this.verwaltung.autoKandidaten()) {
      const a = this.verwaltung.apps.get(k.id);
      const stoert = await this.windows.laeuft(k.exe) ? k.name : await this.laufendesSpiel();
      if (stoert) {
        a.wartet = stoert;
        wartet = true;
        continue;
      }
      await this.verwaltung.installiere(k.id, { auto: true });
      // Während des Downloads gestartet: wartet, bis die App wieder zu ist
      if (this.verwaltung.autoKandidaten().includes(a) && await this.windows.laeuft(k.exe)) {
        a.wartet = k.name;
        wartet = true;
      }
    }
    this.melde();
    return wartet;
  }
}

module.exports = { Automatik };
