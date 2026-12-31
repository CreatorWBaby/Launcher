# W-BABY Launcher

Alle Programme von W-BABY an einem Ort: herunterladen, starten und aktuell halten.

## Installieren (Windows 10 und 11)

1. Unter [Releases](https://github.com/CreatorWBaby/Launcher/releases/latest) die Datei `W-BABY-Launcher_Installer.exe` herunterladen.
2. Doppelklick. Der Launcher installiert sich ohne Rückfragen, legt ein Symbol auf den Desktop und öffnet sich.
3. Meldet sich Windows mit „Der Computer wurde durch Windows geschützt“, auf „Weitere Informationen“ und dann „Trotzdem ausführen“ klicken. Das passiert bei neuen Programmen ohne gekauftes Zertifikat.

## Installieren (Mac mit Apple-Chip)

1. Unter [Releases](https://github.com/CreatorWBaby/Launcher/releases/latest) die Datei `W-BABY-Launcher-mac-arm64.dmg` herunterladen und öffnen.
2. Den Launcher auf den Ordner „Programme“ ziehen und von dort starten. Nur von dort aus kann er sich selbst aktualisieren.
3. Beim ersten Start meldet macOS, dass es die App nicht prüfen kann. Dann auf „Fertig“ klicken, „Systemeinstellungen → Datenschutz & Sicherheit“ öffnen und unten „Trotzdem öffnen“ wählen. Das ist nur einmal nötig und kommt daher, dass es kein bezahltes Apple-Entwicklerkonto gibt.

Auf dem Mac zeigt der Launcher nur Programme, die es für den Mac gibt.

## Updates

Der Launcher sucht beim Start und dann alle 30 Minuten. Neue Versionen installiert er ohne Klick:

- zuerst sich selbst, dabei startet er neu
- dann die installierten Apps, eine nach der anderen. Nicht installierte bleiben unangetastet
- eine laufende App erst, wenn sie geschlossen ist, und gar nichts, solange ein Spiel läuft

Jede Version probiert er nur einmal von selbst. Klappt es nicht, bleibt der Knopf zum Aktualisieren.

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
| `spiel` | `true` bei Spielen: solange eins läuft, aktualisiert der Launcher nichts |
| `umbenannt` | nur bei `zip`, nach einer Umbenennung: neue `datei` und `exe`, auf Wunsch ein neues `repo` nur für die Downloads. Die oberen Angaben gelten, solange dort noch nichts erschienen ist. Mit eigenem `repo` beginnt dort eine neue Zählung: Die erste Version ersetzt das alte Programm, auch wenn ihre Nummer kleiner ist |
| `prozesse` | weitere Programmnamen, unter denen die App läuft (z. B. die `Shipping.exe` eines Unreal-Spiels) |
| `mac` | Mac-Fassung: `repo`, `datei` (ZIP) und `app` (Name des Ordners `….app` in der ZIP). Ohne diese Angabe erscheint die App auf dem Mac nicht |

Eine ZIP für den Mac wird mit `ditto -c -k --keepParent Name.app Name-mac-arm64.zip` gepackt, die App darin ist mindestens ad hoc signiert, und die ZIP hängt an einem normalen Release.

Die Versionsnummer kommt aus dem Tag des neuesten Releases (`v1.2.3`). Fehlt dort die Datei für Windows oder den Mac, gilt das jüngste Release, das sie hat. Entwürfe und Vorabversionen zeigt der Launcher nicht an. Jeder Download wird mit der Prüfsumme von GitHub verglichen.

## Achievements liefern

Eine App vergibt und speichert ihre Achievements selbst, der Launcher zeigt sie nur an. Dazu schreibt sie die Datei `%APPDATA%\W-BABY\Achievements\<id>.json` (auf dem Mac `~/Library/Application Support/W-BABY/Achievements/<id>.json`), mit der `id` aus `katalog.json`. Am besten legt sie die vollständige Liste schon beim ersten Start an, damit auch die gesperrten zu sehen sind. Erst als `.tmp` schreiben und dann umbenennen, sonst liest der Launcher vielleicht eine halbe Datei.

```json
{
  "format": 1,
  "app": "germankart",
  "achievements": [
    {
      "id": "inland-cup-gold",
      "name": "Gold im Inland-Cup",
      "beschreibung": "Gewinne einen Inland-Cup.",
      "zeichen": "🏆",
      "stufe": "gold",
      "freigeschaltet": "2026-12-28T05:31:00Z",
      "fortschritt": { "ist": 1, "ziel": 1 },
      "geheim": false
    }
  ]
}
```

| Feld | Bedeutung |
| --- | --- |
| `id` | Pflicht, Kleinbuchstaben, Ziffern und Bindestrich |
| `name` | Pflicht, höchstens 80 Zeichen |
| `beschreibung` | höchstens 200 Zeichen |
| `zeichen` | ein Emoji oder Buchstabe für die Medaille |
| `stufe` | `gold`, `silber` oder `bronze` |
| `freigeschaltet` | Zeitpunkt nach ISO 8601, fehlt oder `null` bei gesperrten |
| `fortschritt` | ganze Zahlen, erscheint nur bei gesperrten |
| `geheim` | bei `true` bleiben Name und Beschreibung bis zum Freischalten verborgen |

Höchstens 200 Einträge und 256 KB. Ungültige Einträge lässt der Launcher weg, Texte zeigt er nur als Text an.

## Neue Launcher-Version veröffentlichen

`version` in `package.json` erhöhen, in `CHANGELOG.md` einen Abschnitt `## v…` ergänzen und auf `main` bringen. Das Release entsteht dann automatisch.

## Entwickeln

```
npm install
npm start
npm test
```

`npm run build` baut den Installer unter Windows. Auf dem Mac bauen `npm run build:mac` die App und `bash build/packe-mac.sh` daraus DMG und ZIP. `npm run e2e` und `npm run e2e:mac` installieren und ändern Programme auf dem Rechner und sind für GitHub Actions gedacht.
