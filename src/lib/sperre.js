const fs = require('fs');
const path = require('path');

const ABSTAND_MS = 5 * 60 * 1000;

// Mindestabstand zwischen zwei Suchen nach Updates. Steht in einer Datei, damit ein Neustart ihn nicht umgeht.
class Sperre {
  constructor({ datei, jetzt = Date.now }) {
    this.datei = datei;
    this.jetzt = jetzt;
    try {
      this.ende = Number(JSON.parse(fs.readFileSync(datei, 'utf8')).bis) || 0;
    } catch {
      this.ende = 0;
    }
  }

  // Zeitpunkt, bis zu dem gesperrt ist, sonst 0. Eine verstellte Uhr darf nicht ewig sperren.
  bis() {
    const rest = this.ende - this.jetzt();
    return rest > 0 && rest <= ABSTAND_MS ? this.ende : 0;
  }

  setze(ms = ABSTAND_MS) {
    this.ende = this.jetzt() + Math.min(ms, ABSTAND_MS);
    fs.mkdirSync(path.dirname(this.datei), { recursive: true });
    fs.writeFileSync(this.datei, JSON.stringify({ bis: this.ende }));
  }
}

module.exports = { Sperre, ABSTAND_MS };
