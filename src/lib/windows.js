const { execFile, spawn } = require('child_process');
const path = require('path');

const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

function lauf(exe, args, opt = {}) {
  return new Promise((ok) => {
    execFile(exe, args, { windowsHide: true, encoding: 'utf8', ...opt }, (fehler, aus) => ok(fehler ? null : aus));
  });
}

function leseWerte(text) {
  const werte = {};
  for (const zeile of String(text || '').split(/\r?\n/)) {
    const m = /^\s{4}(.+?)\s{4}REG_\w+\s{4}(.*)$/.exec(zeile);
    if (m) werte[m[1]] = m[2].trim();
  }
  return werte;
}

// Eintrag, den die Inno-Setup-Installer unter "Apps" in Windows anlegen
async function installerEintrag(appId) {
  const orte = [['HKCU', '64'], ['HKLM', '64'], ['HKLM', '32']];
  for (const [wurzel, sicht] of orte) {
    // chcp 65001: sonst kommen Umlaute im Benutzernamen kaputt an
    const befehl = `chcp 65001>nul & "${SYS}\\reg.exe" query "${wurzel}\\${UNINSTALL}\\${appId}_is1" /reg:${sicht}`;
    const aus = await lauf(path.join(SYS, 'cmd.exe'), ['/d', '/s', '/c', `"${befehl}"`], { windowsVerbatimArguments: true });
    const w = leseWerte(aus);
    if (w.InstallLocation && w.DisplayVersion) {
      return {
        version: w.DisplayVersion,
        ordner: w.InstallLocation,
        deinstaller: (w.UninstallString || '').replace(/^"|"$/g, ''),
        // Für alle Benutzer installiert: Ein Update würde nach Administratorrechten fragen
        fuerAlle: wurzel === 'HKLM',
      };
    }
  }
  return null;
}

async function laeuft(exe) {
  const aus = await lauf(path.join(SYS, 'tasklist.exe'), ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH']);
  return String(aus || '').toLowerCase().includes(`"${exe.toLowerCase()}"`);
}

function umgebung() {
  // Mit PyInstaller gebaute Programme sollen keine Reste einer anderen Instanz erben.
  return { ...process.env, PYINSTALLER_RESET_ENVIRONMENT: '1' };
}

// Startet ein Programm unabhängig vom Launcher
function starte(exe, args = [], ordner = path.dirname(exe)) {
  return new Promise((ok, nein) => {
    const p = spawn(exe, args, { cwd: ordner, detached: true, stdio: 'ignore', env: umgebung() });
    p.once('error', nein);
    p.once('spawn', () => { p.unref(); ok(p.pid); });
  });
}

// Startet ein Programm und wartet, bis es fertig ist. Ergebnis: Rückgabewert
function warteAuf(exe, args = []) {
  return new Promise((ok, nein) => {
    const p = spawn(exe, args, { stdio: 'ignore', env: umgebung() });
    p.once('error', nein);
    p.once('exit', (code) => ok(code));
  });
}

module.exports = { installerEintrag, laeuft, starte, warteAuf, leseWerte };
