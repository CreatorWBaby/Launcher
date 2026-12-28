# W-BABY Launcher

Alle Programme von W-BABY an einem Ort: herunterladen, starten und aktuell halten.

## Installieren (Windows 10 und 11)

1. Unter [Releases](https://github.com/CreatorWBaby/Launcher/releases/latest) die Datei `W-BABY-Launcher_Installer.exe` herunterladen.
2. Doppelklick. Der Launcher installiert sich ohne Rückfragen, legt ein Symbol auf den Desktop und öffnet sich.
3. Meldet sich Windows mit „Der Computer wurde durch Windows geschützt“, auf „Weitere Informationen“ und dann „Trotzdem ausführen“ klicken. Das passiert bei neuen Programmen ohne gekauftes Zertifikat.

## Neue App aufnehmen

In `katalog.json` auf `main` einen Eintrag ergänzen. Alle Launcher zeigen die App beim nächsten Start, ein neues Launcher-Release ist nicht nötig.

| Feld | Bedeutung |
| --- | --- |
| `id` | kurzer Name aus Kleinbuchstaben, Ziffern und Bindestrich, später nicht mehr ändern |
| `name`, `beschreibung`, `farbe` | Anzeige im Launcher |
| `icon` | PNG in `assets/icons` (optional, sonst erscheint der Anfangsbuchstabe) |
| `repo` | öffentliches Repository unter `CreatorWBaby/` |
| `art` | `installer` (Inno Setup) oder `zip` (fertiges Programm in einer ZIP) |
| `datei` | Name der Datei im GitHub-Release |
| `exe` | Programm, das gestartet wird |
| `appId` | nur bei `installer`: `AppId` aus der `installer.iss`, mit geschweiften Klammern |

Die Versionsnummer kommt aus dem Tag des neuesten Releases (`v1.2.3`). Entwürfe und Vorabversionen zeigt der Launcher nicht an. Jeder Download wird mit der Prüfsumme von GitHub verglichen.

## Neue Launcher-Version veröffentlichen

`version` in `package.json` erhöhen, in `CHANGELOG.md` einen Abschnitt `## v…` ergänzen und auf `main` bringen. Das Release entsteht dann automatisch.

## Entwickeln

```
npm install
npm start
npm test
```

`npm run build` baut den Installer unter Windows. `npm run e2e` installiert echte Programme auf dem PC und ist für GitHub Actions gedacht.
