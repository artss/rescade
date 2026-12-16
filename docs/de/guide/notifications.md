# Benachrichtigungen {#notifications}

rescade sendet Nachrichten, wenn ein Lauf fehlschlägt, unterbrochen wird oder mit einer Warnung endet, wenn eine
Kaskade nach einem Fehlschlag wieder funktioniert, wenn das Neuladen der Konfiguration scheitert und wenn ein Repo ein
Problem bekommt (unerreichbar, falsches Passwort...). Sie gehen über
[shoutrrr](https://shoutrrr.nickfedor.com/services/overview/), alles, was es unterstützt, funktioniert also: Telegram,
Discord, Slack, ntfy, Gotify, Matrix, E-Mail und mehr.

Das Docker-Image enthält shoutrrr. Anderswo legen Sie es in `PATH` oder geben es mit `--shoutrrr` /
`RESCADE_SHOUTRRR` an.

## Konfiguration {#config}

```yaml
notifications:
  ops:
    url: ${NOTIFY_URL}             # eine shoutrrr-URL; sie enthält Geheimnisse, also in der Umgebung halten
    events: [failed, interrupted]  # optional
    cascades: [system]             # optional: nur diese Kaskaden
```

- **`url`** ist eine [shoutrrr-Dienst-URL](https://shoutrrr.nickfedor.com/services/overview/).
- **`events`** legt fest, worüber berichtet wird. Standard: `failed`, `interrupted`, `warning`, `recovered`,
  `reload-failed`, `repo-problem`. Auf Wunsch auch `skipped`, `cancelled`, `success`.
- **`cascades`** beschränkt Läufe auf diese Kaskaden und Repo-Probleme und Wiederherstellungen auf die Repos, die sie
  berühren. `reload-failed` wird immer gesendet.

Mehrere Benachrichtigungen können Verschiedenes beobachten: Fehlschläge von allem in einen Chat, die externen Kaskaden
in einen anderen.

## Ereignisse {#events}

| Ereignis | Wann |
| --- | --- |
| `failed`, `interrupted`, `warning`, `skipped`, `cancelled`, `success` | ein Lauf einer Kaskade endete mit diesem Status |
| `recovered` | der erste `success` oder `warning` einer Kaskade nach `failed` oder `interrupted`; auch ein Repo, das wieder in Ordnung ist, und ein erfolgreiches Neuladen nach einem gescheiterten |
| `reload-failed` | das Neuladen der Konfiguration ist gescheitert; die Nachricht enthält die ersten Fehler |
| `repo-problem` | ein Repo ging von in Ordnung (oder noch nicht geprüft) zu einem Problem über |

Ein Lauf, der sich erholt hat, sendet eine Nachricht, über die Erholung. Über ein Repo wird berichtet, wenn sich sein
Zustand ändert, nicht bei jeder Prüfung; nach einem Neustart des Daemons wird ein Repo, das noch fehlerhaft ist, erneut
gemeldet. Wiederherstellungen werden nur gemeldet, wenn sie fehlschlagen oder unterbrochen werden.

## Telegram {#telegram}

1. Erstellen Sie einen Bot mit [@BotFather](https://t.me/BotFather) und fügen Sie ihn dem Chat hinzu.
2. Ermitteln Sie die ID des Chats (bei einer Gruppe beginnt sie mit `-100`).
3. `NOTIFY_URL=telegram://123456:ABC-token@telegram?chats=-1001234567890`

`chats=-1001234567890:12` sendet in Thema 12 einer Forum-Gruppe; `chats=@channel` in einen öffentlichen Kanal.

Frühere Versionen von rescade hatten `type: telegram` mit `token`, `chat` und `thread`; eine solche Konfiguration ist
jetzt ein Fehler, der sagt, wie die URL stattdessen lautet.

## Nachrichten {#messages}

Reiner Text: Der Titel (in Telegram fett) sagt, was passiert ist, der Text enthält den Grund, eine Zeile mit ID,
Auslöser und Dauer des Laufs und dem Hostnamen und, wenn `RESCADE_PUBLIC_URL` gesetzt ist, einen Link zum Lauf oder
Repo in der Weboberfläche:

```
❌ system: failed
check system-local: Fatal: repository contains errors
run 128 · schedule · 4m12s · host backup1
https://backup.example.com/runs/128
```

Das Senden hält einen Lauf nie auf. Eine Nachricht, die der Dienst nicht annimmt, wird erneut versucht; nach
3 Versuchen wird sie protokolliert und verworfen. Fehler von shoutrrr werden von Tokens bereinigt, bevor sie ins Log
gelangen.

## Testen {#testing}

```sh
rescade notify-test ops
```

sendet einmal eine Testnachricht über die Benachrichtigung `ops` und gibt aus, was shoutrrr geantwortet hat.
`rescade validate` prüft die Form der URL, sendet aber nichts.
