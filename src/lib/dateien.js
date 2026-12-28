// Electron behandelt .asar-Dateien wie Ordner. Beim Entpacken und Löschen fremder Programme
// (GermanKart bringt resources/app.asar mit) braucht es das unveränderte Dateisystem.
let fs;
try {
  fs = require('original-fs');
} catch {
  fs = require('fs'); // in den Tests ohne Electron
}

module.exports = fs;
