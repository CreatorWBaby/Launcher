const { app, BrowserWindow, dialog, ipcMain, Menu, net, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const achievements = require('./lib/achievements');
const katalog = require('./lib/katalog');
const mac = require('./lib/mac');
const windows = require('./lib/windows');
const { GitHub } = require('./lib/github');
const { Verwaltung } = require('./lib/verwaltung');
const { Sperre } = require('./lib/sperre');
const { Merker } = require('./lib/merker');
const { SelbstUpdate } = require('./lib/selbstupdate');
const { Automatik } = require('./lib/automatik');

const WURZEL = path.join(__dirname, '..');
const EIGENES_REPO = 'CreatorWBaby/Launcher';
const AUF_MAC = process.platform === 'darwin';
const system = AUF_MAC ? mac : windows;
const EIGENE_DATEI = AUF_MAC ? `W-BABY-Launcher-mac-${process.arch}.zip` : 'W-BABY-Launcher_Installer.exe';
const MINUTE = 60 * 1000;
const NACHSEHEN_ALLE_MS = 30 * MINUTE;

// Schalter für die Tests. In der ausgelieferten EXE sind sie abgeschaltet.
const TEST = app.isPackaged ? {} : {
  daten: process.env.WBABY_TEST_DATEN,
  api: process.env.WBABY_TEST_API,
  web: process.env.WBABY_TEST_WEB,
  sperreMs: Number(process.env.WBABY_TEST_SPERRE_MS) || undefined,
  katalog: process.env.WBABY_TEST_KATALOG,
  selbst: !!process.env.WBABY_TEST_SELBST,
};
if (TEST.daten) app.setPath('userData', path.join(TEST.daten, 'einstellungen'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let fenster;
  let verwaltung;
  let github;
  let merker;
  let selbst;
  let automatik;
  let sperre;
  let fehler = null;
  let naechsteSuche;
  let erreicht = [];
  let laedtGerade = null;

  const holen = (url, opt) => net.fetch(url, opt);

  // Fragt nur ab, wohin eine Adresse weiterleitet. net.fetch kann Weiterleitungen nicht anhalten.
  function umleitung(url) {
    return new Promise((ok, nein) => {
      const anfrage = net.request({ method: 'HEAD', url, redirect: 'manual', cache: 'no-store' });
      const uhr = setTimeout(() => { nein(new Error('Zeitüberschreitung')); anfrage.abort(); }, 15000);
      const fertig = (antwort) => { clearTimeout(uhr); ok(antwort); };
      anfrage.on('redirect', (status, _methode, ziel) => fertig({ status, ziel }));
      anfrage.on('response', (r) => { r.on('data', () => {}); fertig({ status: r.statusCode }); });
      anfrage.on('error', (e) => { clearTimeout(uhr); nein(e); });
      anfrage.end();
    });
  }

  const daten = () => TEST.daten || (AUF_MAC
    ? app.getPath('userData')
    : path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'W-BABY Launcher'));
  const passend = (apps) => (AUF_MAC ? katalog.fuerMac(apps) : apps);

  // Gemeinsamer Ordner, in den die Apps ihre Achievements schreiben
  const achievementsOrdner = () => path.join(TEST.daten || app.getPath('appData'), 'W-BABY', 'Achievements');

  function liesAchievements() {
    erreicht = achievements.lies(achievementsOrdner(), [...verwaltung.apps.values()].map((a) => a.k));
  }

  function beobachteAchievements() {
    try {
      fs.mkdirSync(achievementsOrdner(), { recursive: true });
      let uhr;
      fs.watch(achievementsOrdner(), () => {
        clearTimeout(uhr);
        uhr = setTimeout(() => { liesAchievements(); melde(); }, 300);
      }).on('error', () => {});
    } catch {
      // Dann aktualisiert sich die Ansicht erst, wenn das Fenster wieder nach vorn kommt
    }
  }

  function melde() {
    if (!fenster || fenster.isDestroyed()) return;
    fenster.webContents.send('zustand', {
      apps: verwaltung.zustand(),
      achievements: erreicht,
      hinweis: fehler && hinweis(fehler),
      laedt: !!laedtGerade,
      sperreBis: sperre.bis(),
      launcher: { version: app.getVersion(), frisch: !!selbst.frisch, update: selbst.zustand() },
    });
  }

  async function frage({ text, detail, ja }) {
    const { response } = await dialog.showMessageBox(fenster, {
      type: 'question', message: text, detail, buttons: [ja, 'Abbrechen'], defaultId: 1, cancelId: 1, noLink: true,
    });
    return response === 0;
  }

  function hinweis({ art, message, bis }) {
    const uhrzeit = bis && new Date(bis).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const rat = art === 'netz' ? ' Prüfe dein Internet.' : uhrzeit ? ` Ab ${uhrzeit} Uhr sucht der Launcher von selbst weiter.` : '';
    return `${message}${rat} Installierte Apps kannst du trotzdem starten.`;
  }

  // Sucht höchstens alle fünf Minuten. Startet der Launcher früher neu, reichen die gemerkten Angaben.
  function aktualisiere() {
    laedtGerade ??= (async () => {
      const nurUnbekannte = !!sperre.bis();
      if (!nurUnbekannte) sperre.setze(TEST.sperreMs);
      melde();
      try {
        verwaltung.setzeKatalog(passend(await katalog.lade({
          fetch: holen, wurzel: WURZEL, cacheDatei: path.join(daten(), 'katalog.json'), url: TEST.katalog,
        })));
        liesAchievements();
        await verwaltung.pruefeAlleInstalliert();
        fehler = await verwaltung.pruefeNeues({ nurUnbekannte });
        await pruefeLauncher(nurUnbekannte);
        // Ohne Internet kostet ein neuer Versuch nichts
        if (!nurUnbekannte && fehler && fehler.art === 'netz') sperre.setze(MINUTE / 2);
      } finally {
        laedtGerade = null;
        plane(nurUnbekannte);
        melde();
        automatik.anstossen();
      }
    })();
    return laedtGerade;
  }

  function plane(nurUnbekannte) {
    let warten = NACHSEHEN_ALLE_MS;
    if (nurUnbekannte) warten = sperre.bis() - Date.now() + 1000;
    else if (fehler && fehler.art === 'netz') warten = 2 * MINUTE;
    else if (fehler && fehler.bis) warten = fehler.bis - Date.now() + 5000;
    clearTimeout(naechsteSuche);
    naechsteSuche = setTimeout(aktualisiere, Math.max(warten, 1000));
  }

  async function pruefeLauncher(nurUnbekannte) {
    let neu = github.gemerkt(EIGENES_REPO, EIGENE_DATEI);
    try {
      if (!nurUnbekannte || neu === undefined) neu = await github.neuestes(EIGENES_REPO, EIGENE_DATEI);
    } catch {
      // Ohne Auskunft gilt der gemerkte Stand
    }
    selbst.gefunden(neu);
  }

  // Knopf im Launcher. Wer klickt, will nicht auf ein Spiel warten, nur Installationen der Apps gehen vor.
  async function launcherVonHand() {
    if (!selbst.neu || selbst.phase === 'installieren') return;
    merker.launcher = null;
    if (!(await selbst.lade())) return;
    const apps = async () => ([...verwaltung.apps.values()].some((a) => a.arbeit) ? { apps: true } : null);
    selbst.wartet = await apps();
    if (selbst.wartet || !(await selbst.installiere(apps))) {
      melde();
      automatik.anstossen();
    }
  }

  const fensterLage = () => (fenster.isMinimized() ? 'minimiert' : fenster.isFocused() ? 'vorn' : 'hinten');

  // Liefert das Symbol als data-URL: mitgeliefert, sonst von GitHub (für später ergänzte Apps)
  async function icon(id) {
    const a = verwaltung.apps.get(id);
    if (!a || !a.k.icon) return null;
    const lokal = [path.join(WURZEL, 'assets', 'icons', a.k.icon), path.join(daten(), 'icons', a.k.icon)];
    for (const p of lokal) if (fs.existsSync(p)) return png(fs.readFileSync(p));
    try {
      const res = await holen(katalog.ICON_URL + encodeURIComponent(a.k.icon));
      const bild = Buffer.from(await res.arrayBuffer());
      if (!res.ok || bild.length > 2e6 || bild.readUInt32BE(0) !== 0x89504e47) return null;
      fs.mkdirSync(path.dirname(lokal[1]), { recursive: true });
      fs.writeFileSync(lokal[1], bild);
      return png(bild);
    } catch {
      return null;
    }
  }
  const png = (b) => `data:image/png;base64,${b.toString('base64')}`;

  function oeffne() {
    // Nach einem automatischen Update soll sich der Launcher nicht vor andere Fenster drängen.
    const lage = selbst.frisch && selbst.frisch.fenster;
    const leise = lage === 'minimiert' || lage === 'hinten';
    fenster = new BrowserWindow({
      show: !leise,
      width: 980, height: 660, minWidth: 680, minHeight: 460,
      backgroundColor: '#12141a',
      icon: path.join(WURZEL, 'assets', 'launcher.png'),
      title: 'W-BABY Launcher',
      // Auf dem Mac sitzen die Fensterknöpfe links, unter Windows malt Electron sie rechts
      ...(AUF_MAC
        ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 15 } }
        : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#12141a', symbolColor: '#e8ecf4', height: 44 } }),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
    });
    fenster.removeMenu();
    if (leise) {
      fenster.once('ready-to-show', () => {
        fenster.showInactive();
        if (lage === 'minimiert') fenster.minimize();
      });
    }
    fenster.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    fenster.webContents.on('will-navigate', (e) => e.preventDefault());
    fenster.loadFile(path.join(__dirname, 'ui', 'index.html'));
    // Apps können auch außerhalb des Launchers installiert, aktualisiert oder entfernt werden.
    fenster.on('focus', () => {
      liesAchievements();
      verwaltung.pruefeAlleInstalliert().then(() => automatik.anstossen());
    });
  }

  app.on('second-instance', () => {
    if (fenster.isMinimized()) fenster.restore();
    fenster.focus();
  });
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    if (AUF_MAC) {
      // Nur das Nötige in der Menüleiste, damit Beenden und Ausblenden mit der Tastatur gehen
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'windowMenu' }]));
    } else {
      app.setAppUserModelId('de.wbaby.launcher');
    }
    try {
      fs.rmSync(path.join(daten(), 'temp'), { recursive: true, force: true });
    } catch {
      // Ein noch offener Installer hält seine Datei fest. Beim nächsten Start klappt es.
    }
    sperre = new Sperre({ datei: path.join(daten(), 'suche.json') });
    github = new GitHub({ fetch: holen, umleitung, cacheDatei: path.join(daten(), 'releases.json'), api: TEST.api, web: TEST.web, aeltere: true });
    merker = new Merker({ datei: path.join(daten(), 'automatik.json') });
    verwaltung = new Verwaltung({
      github, windows: system, fetch: holen, melde, frage, merker,
      appsOrdner: path.join(daten(), 'Apps'), updateOrdner: path.join(daten(), 'update'),
    });
    selbst = new SelbstUpdate({
      version: app.getVersion(), ordner: path.join(daten(), 'update', 'launcher'), datei: EIGENE_DATEI,
      repo: EIGENES_REPO, fetch: holen, windows: system, github, merker, fensterLage, melde, beenden: () => app.quit(),
    });
    // Im Entwicklungsbetrieb aktualisiert sich der Launcher nicht von selbst.
    automatik = new Automatik({ verwaltung, selbst, melde, selbstAuto: app.isPackaged || !!TEST.selbst });
    verwaltung.setzeKatalog(passend(katalog.mitgeliefert(WURZEL)));
    if (AUF_MAC && app.isPackaged) mac.raeumeAuf();
    verwaltung.raeumeAuf();
    liesAchievements();
    beobachteAchievements();

    const nurId = (f) => (_e, id) => (typeof id === 'string' ? f(id) : undefined);
    ipcMain.handle('bereit', () => { melde(); aktualisiere(); });
    ipcMain.handle('neu-pruefen', () => (sperre.bis() ? undefined : aktualisiere()));
    ipcMain.handle('icon', nurId(icon));
    ipcMain.handle('installieren', nurId((id) => verwaltung.installiere(id)));
    ipcMain.handle('abbrechen', nurId((id) => verwaltung.brichAb(id)));
    ipcMain.handle('starten', nurId(async (id) => {
      await verwaltung.starteOhneUpdate(id);
      automatik.anstossen();
    }));
    ipcMain.handle('entfernen', nurId((id) => verwaltung.entferne(id)));
    ipcMain.handle('launcher-aktualisieren', launcherVonHand);
    ipcMain.handle('github', nurId((id) => {
      const a = verwaltung.apps.get(id);
      // Dort, wo die angebotene Fassung liegt
      if (a) shell.openExternal(`https://github.com/${(a.neu && a.neu.repo) || a.k.repo}`);
    }));

    oeffne();
  });
}
