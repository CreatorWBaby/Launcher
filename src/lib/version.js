// "v6.8.4" -> "6.8.4". Auch Tags mit Komma ("v0,1") kommen in den Repositorys vor.
function sauber(tag) {
  return String(tag || '').trim().replace(/^v/i, '').replace(/,/g, '.');
}

// > 0, wenn a neuer ist als b
function vergleiche(a, b) {
  const teile = (v) => sauber(v).split(/[.+-]/).map((t) => parseInt(t, 10) || 0);
  const x = teile(a);
  const y = teile(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

module.exports = { sauber, vergleiche };
