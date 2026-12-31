const L = window.launcher;
if (L.mac) document.body.classList.add('mac');
const $ = (s, w = document) => w.querySelector(s);
const zeilen = new Map();

const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const prozent = (x) => `${Math.floor(x * 100)} %`;

const ARBEIT = {
  laden: (a) => `Wird geladen: ${prozent(a.arbeit.anteil || 0)} von ${mb(a.neu.groesse)}`,
  // Beim Entpacken gibt es einen Fortschritt, bei Installern nicht
  installieren: (a) => {
    if (a.arbeit.anteil !== null) return `${a.installiert ? 'Update' : 'Spiel'} wird installiert: ${prozent(a.arbeit.anteil)}`;
    if (a.installiert) return 'Update wird installiert';
    return L.mac ? 'Wird installiert' : 'Wird installiert. Folge dem Installer, falls sich einer öffnet.';
  },
  starten: () => 'Wird gestartet',
  entfernen: () => 'Wird entfernt',
};

// Eine einzige Hauptaktion pro App
function hauptaktion(a) {
  if (a.arbeit) return a.arbeit.art === 'laden' ? ['Abbrechen', L.abbrechen] : [null];
  if (a.update) return ['Aktualisieren', L.installieren, true];
  if (a.installiert) return ['Starten', L.starten, true];
  if (a.neu) return ['Installieren', L.installieren];
  return [null];
}

function stand(a) {
  if (a.fehler) return a.fehler;
  if (a.arbeit && a.arbeit.auto && a.arbeit.art === 'laden') return `Update ${a.neu.version} wird geladen: ${prozent(a.arbeit.anteil || 0)} von ${mb(a.neu.groesse)}`;
  if (a.arbeit) return ARBEIT[a.arbeit.art](a);
  if (a.update && a.wartet) return `Version ${a.neu.version} ist da. Das Update startet, sobald du ${a.wartet} schließt.`;
  if (a.ersatz) return `Neu: Version ${a.neu.version}. Sie ersetzt deine alte Version ${a.installiert}.`;
  if (a.update) return `Version ${a.neu.version} ist da, installiert ist ${a.installiert}`;
  if (a.installiert) return `Version ${a.installiert}${a.geprueft && a.neu ? ', aktuell' : ''}`;
  if (a.neu) return `Version ${a.neu.version}, ${mb(a.neu.groesse)}`;
  return a.geprueft ? 'Noch nicht erschienen' : 'Noch keine Angaben von GitHub';
}

function notizen(ziel, text) {
  ziel.replaceChildren();
  for (const roh of text.split(/\r?\n/)) {
    const zeile = roh.trim().replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    if (!zeile) continue;
    const p = document.createElement('p');
    const punkt = /^[-*]\s+/.test(zeile);
    const titel = /^#+\s+/.test(zeile);
    p.className = punkt ? 'punkt' : titel ? 'titel' : '';
    p.textContent = punkt ? `•  ${zeile.replace(/^[-*]\s+/, '')}` : zeile.replace(/^#+\s+/, '');
    ziel.append(p);
  }
}

// Der geladene Katalog kann ein anderes Symbol nennen als der mitgelieferte.
async function ladeIcon(li, a) {
  li.icon = a.icon;
  const url = await L.icon(a.id);
  if (!url || li.icon !== a.icon) return;
  const img = new Image();
  img.alt = '';
  img.src = url;
  $('.icon', li).classList.add('bild');
  $('.icon', li).replaceChildren(img);
}

function neueZeile(a) {
  const li = $('#vorlage').content.firstElementChild.cloneNode(true);
  li.dataset.id = a.id;
  $('.icon', li).textContent = a.name[0];
  $('button.haupt', li).addEventListener('click', () => li.aktion?.(a.id));
  $('.trotzdem', li).addEventListener('click', () => L.starten(a.id));
  $('.github', li).addEventListener('click', () => L.github(a.id));
  $('.entfernen', li).addEventListener('click', () => L.entfernen(a.id));
  $('.neues', li).addEventListener('click', (e) => {
    const n = $('.notizen', li);
    n.hidden = !n.hidden;
    e.target.setAttribute('aria-expanded', String(!n.hidden));
  });
  return li;
}

// Nach jeder Suche ist der Knopf eine Weile gesperrt und zählt herunter.
let suche = { laedt: true, sperreBis: 0 };
function zeichneSuche() {
  const rest = Math.max(0, Math.ceil((suche.sperreBis - Date.now()) / 1000));
  const knopf = $('#pruefen');
  knopf.disabled = suche.laedt || rest > 0;
  if (suche.laedt) knopf.textContent = 'Suche nach Updates';
  else if (rest) knopf.textContent = `Wieder suchen in ${Math.floor(rest / 60)}:${String(rest % 60).padStart(2, '0')}`;
  else knopf.textContent = 'Nach Updates suchen';
}
setInterval(zeichneSuche, 1000);

function zeichneAchievements(apps) {
  const neu = JSON.stringify(apps);
  if (neu === zeichneAchievements.zuletzt) return;
  zeichneAchievements.zuletzt = neu;
  $('#leer').hidden = apps.length > 0;
  $('#erreicht').replaceChildren(...apps.map((app) => {
    const bereich = document.createElement('section');
    bereich.style.setProperty('--farbe', app.farbe);
    const kopf = document.createElement('h2');
    kopf.textContent = app.name;
    const zahl = document.createElement('span');
    zahl.textContent = `${app.liste.filter((e) => e.freigeschaltet !== null).length} von ${app.liste.length} geschafft`;
    kopf.append(' ', zahl);
    const ul = document.createElement('ul');
    ul.append(...app.liste.map(achievement));
    bereich.append(kopf, ul);
    return bereich;
  }));
}

// Alle Texte stammen aus fremden Dateien und kommen nur über textContent in die Seite.
function achievement(e) {
  const li = $('#vorlage-achievement').content.firstElementChild.cloneNode(true);
  const frei = e.freigeschaltet !== null;
  li.classList.toggle('gesperrt', !frei);
  if (e.stufe) li.classList.add(e.stufe);
  $('.medaille', li).textContent = e.zeichen || e.name[0];
  $('h3', li).textContent = e.name;
  $('.beschreibung', li).textContent = e.beschreibung;
  const f = !frei && e.fortschritt;
  $('.stand', li).textContent = frei
    ? `Geschafft am ${new Date(e.freigeschaltet).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}`
    : f ? `${f.ist.toLocaleString('de-DE')} von ${f.ziel.toLocaleString('de-DE')}` : 'Noch nicht geschafft';
  const p = $('progress', li);
  p.hidden = !f;
  if (f) { p.max = f.ziel; p.value = f.ist; p.setAttribute('aria-label', 'Fortschritt'); }
  return li;
}

for (const reiter of document.querySelectorAll('.reiter')) {
  reiter.addEventListener('click', () => {
    for (const r of document.querySelectorAll('.reiter')) {
      const aktiv = r === reiter;
      if (aktiv) r.setAttribute('aria-current', 'page');
      else r.removeAttribute('aria-current');
      $(`#ansicht-${r.dataset.ansicht}`).hidden = !aktiv;
    }
    $('#pruefen').hidden = reiter.dataset.ansicht !== 'apps';
  });
}

function zeichne(z) {
  zeichneAchievements(z.achievements);
  for (const [id, li] of zeilen) {
    if (!z.apps.some((a) => a.id === id)) { li.remove(); zeilen.delete(id); }
  }
  z.apps.forEach((a, i) => {
    let li = zeilen.get(a.id);
    if (!li) zeilen.set(a.id, li = neueZeile(a));
    if ($('#apps').children[i] !== li) $('#apps').insertBefore(li, $('#apps').children[i] || null);

    li.style.setProperty('--farbe', a.farbe);
    li.style.setProperty('--anteil', a.arbeit ? (a.arbeit.art === 'laden' ? a.arbeit.anteil || 0 : 1) : 0);
    li.classList.toggle('arbeitet', !!a.arbeit);
    li.classList.toggle('wartet', !!a.arbeit && a.arbeit.art !== 'laden');
    if (a.icon && li.icon !== a.icon) ladeIcon(li, a);
    $('h2', li).textContent = a.name;
    $('.beschreibung', li).textContent = a.beschreibung;
    $('.stand', li).textContent = stand(a);
    $('.stand', li).classList.toggle('fehler', !!a.fehler);

    const [text, aktion, betont] = hauptaktion(a);
    const knopf = $('button.haupt', li);
    knopf.hidden = !text;
    knopf.textContent = text || '';
    knopf.classList.toggle('betont', !!betont);
    li.aktion = aktion;

    const nt = (a.neu && a.neu.text.trim()) || '';
    $('.neues', li).hidden = !nt;
    if (!nt) $('.notizen', li).hidden = true;
    if (li.notiz !== nt) { li.notiz = nt; notizen($('.notizen', li), nt); }
    // Auch während ein automatisches Update lädt, kommt man noch ins Spiel
    $('.trotzdem', li).hidden = !a.update || (!!a.arbeit && !(a.arbeit.auto && a.arbeit.art === 'laden'));
    $('.entfernen', li).hidden = !a.installiert || !!a.arbeit;
  });

  suche = z;
  zeichneSuche();
  $('#hinweis').hidden = !z.hinweis;
  $('#hinweis').textContent = z.hinweis || '';

  const u = z.launcher.update;
  $('#launcher-update').hidden = !u;
  if (u) {
    const [text, knopf] = launcherStand(u);
    $('#launcher-update span').textContent = text;
    $('#launcher-update button').hidden = !knopf;
    $('#launcher-update button').textContent = knopf || '';
  }
  $('#fuss').textContent = `Version ${z.launcher.version}${z.launcher.frisch ? ', gerade aktualisiert' : ''}. Updates installieren sich von selbst.`;
}

// Text und Knopf für das Update des Launchers
function launcherStand(u) {
  const was = `Launcher ${u.version}`;
  if (u.phase === 'laden') return [`${was} wird geladen: ${prozent(u.anteil)}. Danach startet er neu.`];
  if (u.phase === 'installieren') return [`${was} wird installiert. Er startet gleich neu.`];
  if (u.fehler) return [u.fehler, 'Noch einmal versuchen'];
  if (u.wartet && u.wartet.apps) return [`${was} wird installiert, sobald die Apps fertig sind.`];
  if (u.wartet) return [`${was} wird installiert, sobald du ${u.wartet.spiel} schließt.`, 'Jetzt installieren'];
  if (u.gescheitert) return [`Das automatische Update auf ${was} hat nicht geklappt.`, 'Noch einmal versuchen'];
  return [`${was} ist da. Er startet nach dem Update neu.`, 'Launcher aktualisieren'];
}

$('#pruefen').addEventListener('click', () => L.neuPruefen());
$('#launcher-update button').addEventListener('click', () => L.launcherAktualisieren());
L.beiZustand(zeichne);
L.bereit();
