const { contextBridge, ipcRenderer } = require('electron');

const ruf = (name) => (id) => ipcRenderer.invoke(name, id);

contextBridge.exposeInMainWorld('launcher', {
  mac: process.platform === 'darwin',
  beiZustand: (f) => ipcRenderer.on('zustand', (_e, z) => f(z)),
  bereit: ruf('bereit'),
  neuPruefen: ruf('neu-pruefen'),
  icon: ruf('icon'),
  installieren: ruf('installieren'),
  abbrechen: ruf('abbrechen'),
  starten: ruf('starten'),
  entfernen: ruf('entfernen'),
  github: ruf('github'),
  launcherAktualisieren: ruf('launcher-aktualisieren'),
});
