# Vorstand

Der Vorstand sieht im Menü alle Seiten: **Mitglieder**, **Anträge**, **LDAP**,
**Mahnungen**, **SEPA**, **Protokoll** und **Unterweisungen**. Die Zeilen der
Tabellen haben am Ende ein Menü (≡) mit den Aktionen für diese Zeile.

## Anträge

Die Seite **Anträge** listet alle Mitgliedsanträge. Die Zahl am Menüpunkt
zeigt, wie viele auf Bearbeitung warten.

![Die Liste der Anträge](../assets/screenshots/antraege.png#only-light)
![Die Liste der Anträge](../assets/screenshots/antraege-dark.png#only-dark)

| Status | Bedeutung |
| --- | --- |
| Unbestätigt | Der Antragsteller hat den Link in seiner E-Mail noch nicht bestätigt |
| Offen | Bestätigt, wartet auf den Vorstand |
| Angenommen | Es gibt ein Mitglied dazu |
| Abgelehnt | Mit Begründung abgelehnt |

Das Zeilenmenü bietet:

- **Antrag ansehen:** alle Angaben, Unterschrift und Erklärungen mit Zeitpunkt.
- **Als PDF herunterladen:** der unterschriebene Antrag.
- **Annehmen** (nur bei „Offen“): fragt das Eintrittsdatum ab, Standard ist
  heute. Mit **Mitglied anlegen** entstehen das Mitglied, sein Konto und die
  Willkommens-E-Mail; der Antragsteller bekommt seinen Antrag als PDF.
- **Ablehnen** (bei „Offen“ und „Unbestätigt“): die **Begründung** geht per
  E-Mail an den Antragsteller.
- **Bestätigungsmail erneut senden** (nur bei „Unbestätigt“): ein neuer Link,
  sieben Tage gültig, der alte verfällt.
- **Antrag löschen:** endgültig.

![Ein Antrag in der Detailansicht](../assets/screenshots/antrag-ansehen.png#only-light)
![Ein Antrag in der Detailansicht](../assets/screenshots/antrag-ansehen-dark.png#only-dark)
![Antrag annehmen](../assets/screenshots/antrag-annehmen.png#only-light)
![Antrag annehmen](../assets/screenshots/antrag-annehmen-dark.png#only-dark)

## Mitglieder

![Die Mitgliederliste](../assets/screenshots/mitglieder.png#only-light)
![Die Mitgliederliste](../assets/screenshots/mitglieder-dark.png#only-dark)

Oben stehen **Neues Mitglied**, **CSV importieren**, **LDAP automatisch
verknüpfen**, **Aktualisieren** und **Exportieren**. Rechts filtern Typ,
Status (alle, aktiv, beendet) und die Einwilligung zur Veröffentlichung; das
Feld **Suche** findet Namen, Nummern und E-Mail-Adressen.

### Mitglied anlegen und bearbeiten

**Neues Mitglied** öffnet das Formular, im Zeilenmenü steht **Mitglied
bearbeiten**. Das Formular prüft beim Speichern alle Felder, markiert
Fehlendes und springt zum ersten Fehler. Die Mitgliedsnummer schlägt Applica
vor. Neue Mitglieder bekommen automatisch ein Konto und eine
Willkommens-E-Mail.

![Das Formular für ein neues Mitglied](../assets/screenshots/mitglied-neu.png#only-light)
![Das Formular für ein neues Mitglied](../assets/screenshots/mitglied-neu-dark.png#only-dark)

- **Zahlungsweise:** SEPA-Lastschrift (Standard, braucht Kontoinhaber, IBAN
  und BIC) oder Überweisung. Bei Überweisung speichert Applica keine
  Bankdaten, und das Mitglied fehlt in den SEPA-Läufen.
- **IBAN:** Das Feld ist beim Bearbeiten leer, die gespeicherte IBAN steht
  nur gekürzt darunter. Leer lassen behält sie.
- **SEPA-Mandat unterschrieben am:** wird aus dem Antrag oder dem Eintritt
  übernommen und kann korrigiert werden.

Weitere Einträge im Zeilenmenü: **Mitglied ansehen**, **Mitgliedschaft
beenden** (das Datum ist vorbelegt, danach steht dort **Kündigungsbestätigung
herunterladen**), **LDAP-Benutzer erstellen**, **verknüpfen** oder **trennen**
und **Mitglied/Benutzer löschen**.

![Die Detailansicht eines Mitglieds](../assets/screenshots/mitglied-ansehen.png#only-light)
![Die Detailansicht eines Mitglieds](../assets/screenshots/mitglied-ansehen-dark.png#only-dark)

Wählst du mehrere Zeilen mit den Kästchen aus, erscheint eine Leiste mit
**Kündigen**, **Löschen**, **Mahnung senden** und **Auswahl aufheben**.
Kündigen und Löschen verlangen, dass du die Anzahl eintippst.

### CSV importieren und exportieren

1. **CSV importieren**, dann **Vorlage herunterladen** und ausfüllen.
   Pflicht sind Vorname, Nachname und Startdatum.
2. **CSV-Datei auswählen.** Der **Probelauf** prüft jede Zeile und speichert
   nichts: *Anlegen*, *Duplikat* oder *Fehler* mit Grund. Der
   **Fehlerbericht (CSV)** listet die Fehler.
3. **N Mitglieder importieren** speichert genau die geprüften Zeilen, ganz
   oder gar nicht.

![Der Probelauf eines Imports](../assets/screenshots/mitglieder-import.png#only-light)
![Der Probelauf eines Imports](../assets/screenshots/mitglieder-import-dark.png#only-dark)

!!! note "Import legt keine Konten an"
    Der Import erzeugt nur Mitglieder: keine Konten, keine E-Mails. Konten
    entstehen später über das Zeilenmenü oder **LDAP automatisch verknüpfen**.

**Exportieren** lädt alle Mitgliederdaten als CSV, mit gekürzter IBAN. Eine
Datei mit lesbaren IBANs gibt es nicht; Lastschriften laufen über
[SEPA](#sepa-lastschriften).

## Mahnungen

Mahnungen verschickt der Vorstand von Hand, nichts geht automatisch.

1. Wähle in der Mitgliederliste die Mitglieder aus und klicke auf **Mahnung
   senden**.
2. Gib die **offenen Semester**, Gebühren für die Rückbuchung und das
   **Zahlungsziel** an. Telefon und Text sind optional.
3. **Vorschau** und **PDF ansehen** zeigen E-Mail und Brief. **An N Mitglieder
   senden** verschickt nach einer Rückfrage. Wer ausgelassen wird (zum
   Beispiel Ehrenmitglieder, ohne E-Mail oder mit offener Mahnung), nennt
   Applica vorher.

![Eine Mahnung senden](../assets/screenshots/mahnung-senden.png#only-light)
![Eine Mahnung senden](../assets/screenshots/mahnung-senden-dark.png#only-dark)

Die Seite **Mahnungen** zeigt alle Fälle mit Betrag, Mahnungen und
Zahlungsziel.

![Die Mahnungen](../assets/screenshots/mahnungen.png#only-light)
![Die Mahnungen](../assets/screenshots/mahnungen-dark.png#only-dark)

Im Zeilenmenü gibt es **PDF öffnen**, **2. Mahnung senden** (sobald das
Zahlungsziel verstrichen ist), **Als bezahlt markieren**, **Stornieren** und
**Wieder öffnen**.

**Mahnung nachtragen** erfasst eine Mahnung, die ihr außerhalb von Applica
verschickt habt (E-Mail oder Brief): Mitglied, Semester, Betrag, Stufe,
Daten, Versandweg. Es wird nichts gesendet. Solche Fälle lassen sich mit
**Nachtrag bearbeiten** oder **Nachtrag löschen** korrigieren, solange sie
offen sind.

![Eine Mahnung nachtragen](../assets/screenshots/mahnung-nachtragen.png#only-light)
![Eine Mahnung nachtragen](../assets/screenshots/mahnung-nachtragen-dark.png#only-dark)

## SEPA-Lastschriften

Auf der Seite **SEPA** läuft ein Einzug in vier Schritten.

1. **Entwurf anlegen:** Fälligkeitsdatum (ein Bankarbeitstag, mindestens
   14 Tage voraus, so lange die Voreinstellung gilt), Betrag je Mitglied und
   Verwendungszweck. Alle Mitglieder mit Lastschrift kommen in den Lauf.
   Wer nicht eingezogen werden kann, steht mit Grund unter **Nicht im Lauf**:
   Daten korrigieren und einen neuen Entwurf anlegen.
2. **Ankündigungen senden:** Jedes Mitglied bekommt eine E-Mail mit Betrag
   und Datum. Danach sind Betrag und Datum fest; einzelne Mitglieder lassen
   sich noch mit **Entfernen** herausnehmen.
3. **XML herunterladen:** die Datei für die Bank. Sie ist ab jetzt
   festgelegt, ein erneuter Download liefert dieselbe Datei.
4. **Rücklastschriften erfassen:** siehe unten.

Bis zum Export bricht **Lauf abbrechen** den Lauf ab.

![Die Seite SEPA](../assets/screenshots/sepa.png#only-light)
![Die Seite SEPA](../assets/screenshots/sepa-dark.png#only-dark)
![Ein exportierter Lauf](../assets/screenshots/sepa-lauf.png#only-light)
![Ein exportierter Lauf](../assets/screenshots/sepa-lauf-dark.png#only-dark)

### Rücklastschrift

Meldet die Bank eine Rücklastschrift, klicke in der Zeile des Mitglieds auf
**Rücklastschrift erfassen**, wähle den Rückgabegrund (R-Code), das
Rückgabedatum der Bank und eine Bankgebühr. Applica legt dazu einen Fall unter
[Mahnungen](#mahnungen) an; die Rücklastschrift-Info schickst du von dort
mit **Rücklastschrift-Info senden**. Bei manchen Gründen (kein Mandat, falsche
oder gesperrte IBAN) bleibt das Mitglied von neuen Läufen ausgeschlossen, bis
Mandatsdatum oder IBAN geändert sind. **Zurücknehmen** geht sieben Tage lang,
solange noch keine Mahnung rausging.

![Eine Rücklastschrift erfassen](../assets/screenshots/sepa-ruecklastschrift.png#only-light)
![Eine Rücklastschrift erfassen](../assets/screenshots/sepa-ruecklastschrift-dark.png#only-dark)

## Unterweisungen

Die Seite **Unterweisungen** hat drei Reiter.

**Übersicht:** jedes aktive Mitglied mit Status je Unterweisung. Der Schalter
**Nur fehlende oder abgelaufene** filtert, **CSV exportieren** speichert,
**PDF** neben einem Status lädt den Nachweis mit Unterschrift.

![Die Übersicht der Unterweisungen](../assets/screenshots/unterweisungen-uebersicht.png#only-light)
![Die Übersicht der Unterweisungen](../assets/screenshots/unterweisungen-uebersicht-dark.png#only-dark)

**Bestätigungen:** unterschriebene Unterweisungen mit **Bestätigen** oder
**Ablehnen**, wie beim [Unterweiser](unterweiser.md). Das darfst auch du.

![Bestätigungen](../assets/screenshots/unterweisungen-bestaetigungen.png#only-light)
![Bestätigungen](../assets/screenshots/unterweisungen-bestaetigungen-dark.png#only-dark)

**Unterweisungen:** die Vorlagen.

- **Erstellen** legt eine an: Name, Inhalt, Gültigkeit (einmalig oder in
  Monaten), für wen sie gilt (alle Mitglieder oder bestimmte Bereiche) und ob
  sie aktiv ist. Unterweisungen werden nie gelöscht, nur deaktiviert; die
  Unterschriften bleiben als Nachweis.
- **Bearbeiten** ändert sie. Mit dem Haken **Inhalt geändert: neue Version N**
  müssen alle neu unterschreiben (Status „neue Version“); unbestätigte
  Unterschriften der alten Version verfallen.
- **Zuweisungen** fügt einzelne Mitglieder hinzu, zusätzlich zu den
  Bereichen (zum Beispiel Hochvolt nur für bestimmte Mitglieder).

![Die Vorlagen](../assets/screenshots/unterweisungen-verwalten.png#only-light)
![Die Vorlagen](../assets/screenshots/unterweisungen-verwalten-dark.png#only-dark)
![Eine neue Version anlegen](../assets/screenshots/unterweisung-bearbeiten.png#only-light)
![Eine neue Version anlegen](../assets/screenshots/unterweisung-bearbeiten-dark.png#only-dark)
![Mitglieder zuweisen](../assets/screenshots/unterweisung-zuweisen.png#only-light)
![Mitglieder zuweisen](../assets/screenshots/unterweisung-zuweisen-dark.png#only-dark)

**Papier erfassen** (Übersicht, rechts in der Zeile, oder in den
Mitgliedsdetails) trägt eine Unterweisung ein, die auf Papier stattfand:
Unterweisung, Datum und optional eine Notiz. Der Eintrag zählt sofort als
bestätigt, die Gültigkeit läuft ab dem Datum. Einträge lassen sich
bearbeiten und löschen.

![Papiereintrag](../assets/screenshots/unterweisung-papier.png#only-light)
![Papiereintrag](../assets/screenshots/unterweisung-papier-dark.png#only-dark)

## Protokoll

Die Seite **Protokoll** zeigt, wer wann was getan hat: Zeitpunkt, Aktion,
Person, Ziel und Details. Nach Aktion und Zeitraum lässt sich filtern. Es
stehen nur Kennungen, Anzahlen und Feldnamen darin, nie Namen, IBANs oder
andere Werte. Alte Einträge werden nach der eingestellten Frist (Standard 24
Monate) gelöscht.

![Das Protokoll](../assets/screenshots/protokoll.png#only-light)
![Das Protokoll](../assets/screenshots/protokoll-dark.png#only-dark)
