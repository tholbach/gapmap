# GapMap: Durchgang per Hand

Zum Abhaken. Zu jedem Schritt steht, was passieren soll. Wenn etwas anders ist oder sich komisch anfühlt, schreib es
unter **Notiz** auf. Am Ende jeder Reise steht, was du bewerten sollst.

## Vorbereitung

- [ ] Dev-Server läuft: `npm run dev` (Rechner) oder `npm run dev:phone` (Handy im WLAN), Adresse `http://localhost:5173`
- [ ] Zum Anmelden ohne Wikimedia: Server mit `DEV_LOGIN=1` starten, dann im Menü "Entwickler-Anmeldung" oder
      `http://localhost:5173/api/auth/dev-login?user=ExampleUser`
- [ ] Für den Upload-Test steht `WM_ACCESS_TOKEN` in `.env` und du bist als **ExampleUser** angemeldet (der Token gilt nur dafür)
- [ ] Frischer Start: im Browser Website-Daten löschen (sonst fehlt die Willkommenskarte)
- [ ] Am besten beides testen: Handy (echt oder Chrome-Geräteansicht) und Desktop

**Bekannt:** Der Upload auf Test Commons scheitert, bis dein Konto dort freigeschaltet ist. Das Formular und die Fehlermeldung
kannst du trotzdem prüfen (Reise 3).

---

## Reise 1: Erstbesuch und Karte entdecken (ohne Anmeldung)

1. [ ] `/` öffnen. **Erwartet:** Willkommenskarte "Find places that need a photo" mit drei Schritten und Knopf "Let's go".
2. [ ] "Let's go" tippen. **Erwartet:** Karte, kein riesiges Icon beim Laden, Filter "All / Needs photo / Has photo" mit Zahlen.
3. [ ] Standort verweigern. **Erwartet:** Karte zeigt eine ruhige Gegend, Hinweis "Allow your location ...".
4. [ ] Standort erlauben (oder Fadenkreuz oben rechts tippen). **Erwartet:** Karte springt zu dir, Orte in der Nähe laden.
5. [ ] Filter wechseln. **Erwartet:** Marker ohne Foto und mit Foto sind klar zu unterscheiden, Zähler passen.
6. [ ] "Nearest gap" tippen. **Erwartet:** Der nächste Ort ohne Foto öffnet sich, die Karte zoomt nicht ungefragt hinein.
7. [ ] Einen Marker tippen. **Erwartet:** Info-Blatt mit Name, Beschreibung, Entfernung und Richtung, Links (Wikidata, Commons, Directions).
8. [ ] Ortssuche (Lupe) benutzen, z. B. "Segovia". **Erwartet:** Treffer, Karte fliegt dorthin.
9. [ ] Burger-Menü öffnen. **Erwartet:** Explore, Campaigns, Account, Sprache, About. Kein Überlappen mit dem Info-Blatt.

**Bewerten:** Versteht man in 10 Sekunden, was zu tun ist? Fühlt sich die Karte lebendig an? Sind die Marker gut erkennbar?

**Notiz:**

---

## Reise 2: Ort wählen und Foto vorbereiten (ohne Anmeldung)

1. [ ] Ort ohne Foto öffnen, "From gallery" wählen, Testfoto auswählen. **Erwartet:** Vorschau, Hinweis zur Entfernung (nah oder weit).
2. [ ] Datenschutz-Liste ansehen. **Erwartet:** Es steht, was entfernt wird (Seriennummer, Besitzer, Software; Kameramodell, Uhrzeit und Standort bleiben).
3. [ ] Häkchen "Standort in der Datei behalten" ansehen. **Erwartet:** An, wenn das Foto (oder das Handy beim Aufnehmen) einen Standort hat; abwählbar.
4. [ ] Dateiname, Beschreibung, Kategorien, Lizenz ändern. **Erwartet:** Kategorienvorschläge, "I don't know" möglich, Lizenzauswahl.
4a. [ ] Beschreibung: **Erwartet:** ein Feld in der Sprache der Oberfläche. "+ Add a language" öffnet eine durchsuchbare Liste (Suche nach Eigenname, Name in deiner Sprache oder Code). Jede Sprache bekommt ein Feld mit ×, leere Sprachen werden nicht gesendet, die einzige Sprache lässt sich nicht entfernen.
5. [ ] Foto ohne Standortdaten, sehr großes Foto, Nicht-Bild (z. B. PDF) auswählen. **Erwartet:** verständliche Meldungen.
6. [ ] "Upload" ohne Anmeldung. **Erwartet:** Knopf bleibt aus und ein Hinweis erklärt, dass man sich anmelden muss.

**Bewerten:** Ist das Formular zu lang? Sind die Begriffe verständlich? Würdest du als Neuling hier abbrechen?

**Notiz:**

---

## Reise 3: Anmelden und hochladen (Test Commons)

1. [ ] Im Menü anmelden (Entwickler-Anmeldung als ExampleUser). **Erwartet:** Menü zeigt "Logged in as ExampleUser".
2. [ ] Ort ohne Foto öffnen, Foto wählen, Formular ausfüllen. **Erwartet:** Gelber Hinweis "Test mode ... Test Commons".
3. [ ] Häkchen "Own work" und "Auch als Bild des Wikidata-Elements setzen" ansehen. **Erwartet:** Upload-Knopf aktiv.
4. [ ] "Upload" tippen. **Erwartet bis zur Freischaltung:** verständliche Fehlermeldung von Commons, Knopf wieder benutzbar.
      **Erwartet nach der Freischaltung:** Konfetti, "Uploaded to Commons!", Link zur Datei, Hinweis zum Wikidata-Bild.
5. [ ] Dieselbe Datei nochmal hochladen. **Erwartet:** Meldung "Name vergeben" oder "Duplikat", kein zweiter Upload.
6. [ ] Mit einem anderen Konto angemeldet hochladen. **Erwartet:** Meldung, dass der Entwickler-Token nur für ein Konto gilt.

**Bewerten:** Ist klar, was nach dem Upload passiert ist? Fehlt ein Zwischenschritt wie "Vorschau" oder "Bestätigen"?

**Notiz:**

---

## Reise 4: Kampagne besuchen

1. [ ] Menü, "Campaigns". **Erwartet:** Karten mit Titelbild oder Farbe, Titel, Autor, Suchfeld ab mehr als 6 Einträgen.
2. [ ] Eine Kampagne öffnen. **Erwartet:** Intro-Karte mit Titelbild und Quellenangabe, Karte zeigt alle Orte der Kampagne.
3. [ ] "Nearest gap" in der Kampagne. **Erwartet:** Nur Orte dieser Kampagne.
4. [ ] Link zur Kampagne teilen (Adresse kopieren, im Chat einfügen). **Erwartet:** Vorschau mit Titel und Bild.

**Bewerten:** Weckt die Kampagnenseite Lust mitzumachen? Gibt es einen sichtbaren Fortschritt (aktuell nicht)?

**Notiz:**

---

## Reise 5: Kampagne erstellen (angemeldet)

1. [ ] Menü, "New campaign". **Erwartet:** Zwei Wege, "Easy" und "Advanced".
2. [ ] Easy: Art der Orte wählen (z. B. Friedhöfe), Gebiet wählen (z. B. Castilla y León). **Erwartet:** Erklärungsbox, Titelvorschlag.
3. [ ] Prüfen: Enthält "Castilla y León" auch Orte, die nur einer Gemeinde zugeordnet sind? (Frage von früher)
4. [ ] Titelbild von Commons wählen. **Erwartet:** Vorschau mit Quellenangabe, Warnung bei ungültigem Dateinamen.
5. [ ] Startansicht: "Show all places" und "A view I choose" ausprobieren.
6. [ ] Feste Kategorien mehrere angeben. **Erwartet:** Hinweis, wie man mehrere schreibt.
7. [ ] Speichern. **Erwartet:** Weiterleitung zur Kampagne, Adresse mit Namen.
8. [ ] Dieselbe Adresse nochmal verwenden. **Erwartet:** Warnung.
9. [ ] Advanced: eigene SPARQL-Abfrage testen. **Erwartet:** Testknopf, Zahl der Treffer, verständliche Fehler.

**Bewerten:** Ist "Easy" wirklich leicht? Fehlen Beispiele? Was würde ein Neuling falsch verstehen?

**Notiz:**

---

## Reise 6: Kampagne verwalten und privat kartieren

1. [ ] Menü, "My maps". **Erwartet:** Feld "Neue Karte", Liste eigener privater Karten und Kampagnen.
2. [ ] Neue private Karte anlegen. **Erwartet:** Karte startet an der aktuellen Ansicht.
3. [ ] Im Info-Blatt "Add to my map" wählen. **Erwartet:** Ort erscheint in der Karte, "Remove from this map" möglich.
4. [ ] Karte umbenennen, Daten aktualisieren, Karte löschen. **Erwartet:** Löschen fragt zuerst nach.
5. [ ] Eigene Kampagne bearbeiten, aktualisieren, löschen. **Erwartet:** Bestätigungsdialog nennt den Namen.
6. [ ] Private Karte im Privatfenster ohne Anmeldung öffnen. **Erwartet:** nicht sichtbar, wie bei einer fehlenden Karte.

**Bewerten:** Ist der Unterschied zwischen "Kampagne" (öffentlich) und "Karte" (privat) für Außenstehende klar?

**Notiz:**

---

## Reise 7: Sprache, Hilfe, Datenschutz

1. [ ] Sprache wechseln (EN, ES, DE). **Erwartet:** Alle Texte wechseln, auch Fehlermeldungen und das Upload-Formular.
2. [ ] "About" öffnen. **Erwartet:** Erklärung zu Datenschutz, Fotos (laufen beim Hochladen über unseren Server, werden nicht gespeichert), Quellen.
3. [ ] Standort-Freigabe im Browser zurücknehmen. **Erwartet:** App funktioniert weiter, Hinweis statt Fehler.
4. [ ] Abmelden. **Erwartet:** Menü zeigt wieder "Log in", Upload nicht mehr möglich.

**Notiz:**

---

## Reise 8: Wenn etwas schiefgeht

1. [ ] Netz ausschalten und Karte bewegen. **Erwartet:** verständliche Meldung, kein leerer Bildschirm.
2. [ ] Sehr schnell hintereinander Daten laden. **Erwartet:** kein Absturz, Hinweis bei Wikidata-Überlastung.
3. [ ] Nicht vorhandene Adresse (`/c/gibt-es-nicht`). **Erwartet:** freundliche Meldung.
4. [ ] Handy quer und Hochformat, kleines Display. **Erwartet:** nichts abgeschnitten, Info-Blatt gut bedienbar.

**Notiz:**

---

## Übergreifend: Was dir beim Durchgehen auffallen soll

- [ ] Wo hast du gezögert oder nicht gewusst, was als Nächstes kommt?
- [ ] Welche Wörter sind zu technisch (Item, Wikidata, SPARQL, Commons)?
- [ ] Was fehlt dir am Ende eines Uploads (Fortschritt, Dank, nächster Ort)?
- [ ] Welcher Schritt fühlt sich zu lang an?
- [ ] Was würdest du beim ersten Kontakt mit einer Community zeigen, und was lieber nicht?

## Verbesserungsliste

| Schritt | Problem oder Wunsch | Wichtig (1 bis 3) |
|---|---|---|
|  |  |  |
|  |  |  |
|  |  |  |
