// Ohne Entwicklerkonto bei Apple wird die App nur "ad hoc" signiert. Ganz ohne Signatur startet auf
// Apple-Chips nichts.
const { execFileSync } = require('child_process');
const path = require('path');

module.exports = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
