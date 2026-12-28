const zlib = require('zlib');

// Kleinste mögliche ZIP für Tests (ohne Kompression). dateien: { Pfad: Inhalt }
function zip(dateien) {
  const lokal = [];
  const zentral = [];
  let ort = 0;
  for (const [name, inhalt] of Object.entries(dateien)) {
    const n = Buffer.from(name);
    const d = Buffer.from(inhalt);
    const crc = zlib.crc32(d);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    const z = Buffer.alloc(46);
    z.writeUInt32LE(0x02014b50, 0); z.writeUInt16LE(20, 4); z.writeUInt16LE(20, 6); z.writeUInt32LE(crc, 16);
    z.writeUInt32LE(d.length, 20); z.writeUInt32LE(d.length, 24); z.writeUInt16LE(n.length, 28); z.writeUInt32LE(ort, 42);
    lokal.push(l, n, d);
    zentral.push(z, n);
    ort += 30 + n.length + d.length;
  }
  const verzeichnis = Buffer.concat(zentral);
  const ende = Buffer.alloc(22);
  const anzahl = Object.keys(dateien).length;
  ende.writeUInt32LE(0x06054b50, 0); ende.writeUInt16LE(anzahl, 8); ende.writeUInt16LE(anzahl, 10);
  ende.writeUInt32LE(verzeichnis.length, 12); ende.writeUInt32LE(ort, 16);
  return Buffer.concat([...lokal, verzeichnis, ende]);
}

module.exports = { zip };
