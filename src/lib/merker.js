const fs = require('fs');
const path = require('path');

// Merkt sich über Neustarts, welche Version schon einmal automatisch installiert werden sollte.
// Klappt ein Update nicht, versucht der Launcher dieselbe Version nicht von selbst noch einmal.
class Merker {
  constructor({ datei }) {
    this.datei = datei;
    try {
      this.daten = JSON.parse(fs.readFileSync(datei, 'utf8'));
    } catch {
      this.daten = {};
    }
    this.daten.apps ||= {};
  }

  app(id) { return this.daten.apps[id]; }

  setzeApp(id, version) {
    if (version) this.daten.apps[id] = version;
    else delete this.daten.apps[id];
    this.sichere();
  }

  // { version, fenster } des letzten Updates des Launchers, sonst null
  get launcher() { return this.daten.launcher || null; }

  set launcher(wert) {
    this.daten.launcher = wert;
    this.sichere();
  }

  sichere() {
    fs.mkdirSync(path.dirname(this.datei), { recursive: true });
    fs.writeFileSync(this.datei, JSON.stringify(this.daten));
  }
}

module.exports = { Merker };
