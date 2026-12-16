# restic-Backends {#restic-backends}

rescade weiß nichts über Protokolle: Alles, was restic braucht, wird im Repo mit vier Feldern angegeben.

| Feld | Wie restic es erhält |
| --- | --- |
| `path` | `RESTIC_REPOSITORY` (`RESTIC_FROM_REPOSITORY` für die Quelle von `copy` und `from`) |
| `password` | `RESTIC_PASSWORD` (`RESTIC_FROM_PASSWORD`) |
| `env` | Umgebungsvariablen des restic-Prozesses, über der Umgebung des Daemons |
| `options` | `-o key=value` |

Geheimnisse werden nicht ins YAML geschrieben. Werte kommen über `${VAR}` aus der Umgebung des Daemons, und Dateien
(ssh-Schlüssel, JSON eines Dienstkontos, Zertifikate) werden über ihre Pfade angegeben. Mit systemd setzt man die
Umgebung am einfachsten so:

```ini
[Service]
EnvironmentFile=/etc/rescade/rescade.env    # chmod 600, Besitzer root
```

Die Variablen, die rescade selbst setzt (`RESTIC_REPOSITORY*`, `RESTIC_PASSWORD*` und ihre `FROM_`-Varianten), sind
im `env` eines Repos nicht erlaubt und werden aus der Umgebung des Daemons nicht weitergegeben.

## Nach Backend {#by-backend}

Die Optionen sind mit `restic options` von restic 0.19.1 abgeglichen. Jedes Backend hat `<backend>.connections`.

### local {#local}

`path: /srv/restic/system`. Keine Authentifizierung: Den Zugriff bestimmen die Rechte am Verzeichnis. Ein
Verzeichnisname mit Doppelpunkt braucht das Präfix: `local:backups:2024`. Optionen: `local.connections`.

### sftp {#sftp}

`sftp:user@host:/abs/path`, `sftp:host:relative/path`, `sftp://user@[::1]:2222//abs/path`, `sftp:alias:/path`
(ein Alias aus `~/.ssh/config`).

Authentifizierung nur mit einem Schlüssel ohne Passphrase: restic startet `ssh`, und niemand ist da, um ein Passwort
einzugeben. Der Schlüssel wird angegeben entweder:

- in `~/.ssh/config` des Benutzers, unter dem der Daemon läuft (meist root: `/root/.ssh/config`):
  `Host i1.backups.lan` mit `IdentityFile /etc/rescade/ssh/id_ed25519`, `User`, `Port`, `ServerAliveInterval`;
- oder mit einer Repo-Option: `options: { sftp.args: "-i /etc/rescade/ssh/id_ed25519 -o BatchMode=yes" }`.

restic startet ssh ohne Terminal, niemand kann also einen unbekannten Host-Schlüssel bestätigen: ssh verweigert
(`Host key verification failed.`), und restic selbst sagt nur `unexpected EOF`. rescade fügt die Zeile von ssh mit
einem Hinweis zum Fehlergrund hinzu.

- **Im Docker-Image** ist dafür gesorgt (`/etc/ssh/ssh_config.d/rescade.conf`): Mit
  `StrictHostKeyChecking accept-new` wird ein Host-Schlüssel bei der ersten Verbindung akzeptiert und in
  `/var/lib/rescade/known_hosts` geschrieben (das Datenvolume, er übersteht also eine Neuerstellung des Containers).
  Ändert sich der Schlüssel später, verweigert ssh; Schlüssel aus `~/.ssh/known_hosts` zählen ebenfalls. `known_hosts`
  muss nicht vorbereitet werden: Ein Schlüssel (und bei Bedarf eine `config`) in `/root/.ssh` genügt, und er kann nur
  lesbar eingehängt werden.
  Eingehängte Dateien behalten Besitzer und Rechte vom Host, während ssh im Container als root läuft: Es lehnt eine
  `config` ab, die jemand anderem gehört (`Bad owner or permissions on /root/.ssh/config`), und ignoriert einen
  root-Schlüssel, den andere lesen dürfen (`UNPROTECTED PRIVATE KEY FILE`). Daher
  `sudo chown root:root ssh/* && sudo chmod 600 ssh/*`. Eine eigene `~/.ssh/config` mit `StrictHostKeyChecking` oder
  `UserKnownHostsFile` hat Vorrang.
- **Ohne Docker** muss der Host schon in `known_hosts` des Daemon-Benutzers stehen:
  `ssh-keyscan -H i1.backups.lan >> ~/.ssh/known_hosts` (prüfen Sie den Fingerabdruck), oder verbinden Sie sich einmal
  von Hand. Oder setzen Sie dasselbe `StrictHostKeyChecking accept-new` in seiner `~/.ssh/config`.

Das Backend hat keine Umgebungsvariablen. Optionen: `sftp.command` (ein ganz eigener Befehl), `sftp.args`.

### rest (rest-server) {#rest-rest-server}

`rest:https://host:8000/`, `rest:https://user:pass@host:8000/repo/`, `rest:http+unix:///run/rest.sock:/repo/`.

HTTP-Basic-Login und -Passwort: in der URL (`rest:https://backup:${REST_PASSWORD}@host:8000/repo/`) oder über
`RESTIC_REST_USERNAME` / `RESTIC_REST_PASSWORD` in `env`. Die URL ist besser: Dort gehören sie zu einem Repo (siehe
[copy](#copy-and-from-one-restic-for-two-repos) unten). `GET /api/repos` zeigt ein Passwort aus der URL als `***`.

TLS: `RESTIC_CACERT` (eine eigene CA oder ein selbstsigniertes Zertifikat; die System-CAs werden dann nicht verwendet),
`RESTIC_TLS_CLIENT_CERT` (ein Client-Zertifikat und sein Schlüssel in einer PEM-Datei).

### s3 (AWS, MinIO, Wasabi, Alibaba OSS, andere S3-kompatible) {#s3-aws-minio-wasabi-alibaba-oss-other-s3-compatible}

`s3:s3.eu-central-1.amazonaws.com/bucket/path`, `s3:https://minio.lan:9000/bucket`.

- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` und `AWS_SESSION_TOKEN` für temporäre Schlüssel;
- `AWS_DEFAULT_REGION` oder die Option `s3.region` (außerhalb von AWS standardmäßig `us-east-1`);
- `AWS_PROFILE` mit `AWS_SHARED_CREDENTIALS_FILE`: ein Profil aus einer Credentials-Datei;
- ohne Schlüssel versucht restic die IAM-Rolle der Instanz (EC2/ECS).

Optionen: `s3.region`, `s3.bucket-lookup` (`auto|dns|path`; MinIO meist `path`, OSS `dns`), `s3.storage-class`,
`s3.list-objects-v1`, `s3.retries`, `s3.unsafe-anonymous-auth`, `s3.enable-restore` und `s3.restore-*` (Glacier).

### swift (OpenStack) {#swift-openstack}

`swift:container:/path`. Die Variablen sind die einer OpenStack-RC-Datei, je nach Art der Anmeldung:

- Keystone v1: `ST_AUTH`, `ST_USER`, `ST_KEY`;
- v2: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME`, `OS_PASSWORD`, `OS_TENANT_ID`, `OS_TENANT_NAME`;
- v3: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME` oder `OS_USER_ID`, `OS_PASSWORD`, `OS_USER_DOMAIN_NAME`
  oder `OS_USER_DOMAIN_ID`, `OS_PROJECT_NAME`, `OS_PROJECT_DOMAIN_NAME` oder `OS_PROJECT_DOMAIN_ID`, `OS_TRUST_ID`;
- Application Credential: `OS_AUTH_URL`, `OS_APPLICATION_CREDENTIAL_ID` mit `OS_APPLICATION_CREDENTIAL_SECRET`
  (oder `OS_USERNAME`, `OS_USER_DOMAIN_NAME`, `OS_APPLICATION_CREDENTIAL_NAME` mit dem Secret);
- ein fertiges Token: `OS_STORAGE_URL`, `OS_AUTH_TOKEN`.

Außerdem `SWIFT_DEFAULT_CONTAINER_POLICY`. Optionen: `swift.connections`.

### b2 (Backblaze) {#b2-backblaze}

`b2:bucket:path`. `B2_ACCOUNT_ID` (die keyID) und `B2_ACCOUNT_KEY` (der applicationKey); der Schlüssel muss nicht der
Master-Key sein, braucht aber Lese- und Schreibzugriff. Optionen: `b2.connections`. Die Dokumentation von restic
empfiehlt, B2 über seine S3-API anzusprechen (das Backend `s3`): Das native behandelt Fehler schlechter.

### azure (Blob Storage) {#azure-blob-storage}

`azure:container:/path`. `AZURE_ACCOUNT_NAME` und eines von:

- `AZURE_ACCOUNT_KEY`;
- `AZURE_ACCOUNT_SAS` (ein SAS-Token);
- nichts: dann die Standardkette von Azure (Managed Identity, Workload Identity, die Service-Principal-Variablen
  `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_CLIENT_SECRET`), und mit `AZURE_FORCE_CLI_CREDENTIAL=true` die
  Anmeldung von `az login`. Die Rolle Storage Blob Data Contributor ist nötig.

`AZURE_ENDPOINT_SUFFIX` für Clouds außerhalb des öffentlichen Azure. Optionen: `azure.access-tier` (`Hot|Cool|Cold`).

### gs (Google Cloud Storage) {#gs-google-cloud-storage}

`gs:bucket:/path`. `GOOGLE_PROJECT_ID` und eines von:

- `GOOGLE_APPLICATION_CREDENTIALS`: der Pfad zum JSON-Schlüssel eines Dienstkontos (eine Datei mit Rechten 600);
- nichts: das Dienstkonto der GCE-Instanz;
- `GOOGLE_ACCESS_TOKEN`: ein kurzlebiges Token (hat Vorrang vor den anderen und braucht den Scope
  `devstorage.read_write`). Nicht für Zeitpläne: Es läuft ab.

Optionen: `gs.region` (wo der Bucket angelegt wird, standardmäßig `us`).

### rclone (alles, was rclone erreicht) {#rclone-anything-rclone-can-reach}

`rclone:remote:path`. restic startet `rclone serve restic --stdio`, und die Authentifizierung liegt ganz bei rclone:

- ein Remote in `rclone.conf`; sein Pfad in `RCLONE_CONFIG` in `env` (sonst `~/.config/rclone/rclone.conf` des
  Daemon-Benutzers), das Passwort einer verschlüsselten Konfiguration in `RCLONE_CONFIG_PASS`;
- oder ein ganzes Remote aus Variablen, ohne Datei: `RCLONE_CONFIG_<REMOTE>_TYPE`, `RCLONE_CONFIG_<REMOTE>_<KEY>`
  (der Name des Remotes in Großbuchstaben). So hat jedes Repo ein Remote mit eigenen Schlüsseln.

Optionen: `rclone.program` (`ssh user@host rclone` funktioniert), `rclone.args`, `rclone.timeout`. `RCLONE_VERBOSE`
zur Fehlersuche, `RCLONE_BWLIMIT` zur Begrenzung der Bandbreite.

rclone ist nicht im Docker-Image enthalten.

## copy und `from`: ein restic für zwei Repos {#copy-and-from-one-restic-for-two-repos}

`copy` und `init --from-repo` laufen als ein einziger restic-Prozess. Nur Adresse und Passwort haben für die Quelle
eigene Variablen (`RESTIC_FROM_*`); Backend-Schlüssel und `-o`-Optionen teilen sich beide Repos. rescade legt das
`env` der Quelle in die Umgebung und das `env` des Ziels darüber, bei gleichen Namen gewinnt also das Ziel.

Die anderen Schritte (`backup`, `retain`, `prune`, `check`) starten restic auf einem Repo, beliebig viele Repos auf
einem Backend mit verschiedenen Schlüsseln kommen sich also nicht in die Quere. Die Einschränkung betrifft nur
`copy`/`from`-Paare:

- Repos auf verschiedenen Backends (local → s3, sftp → b2) stören sich nicht;
- zwei Repos auf einem Backend mit denselben Schlüsseln (ein Bucket, verschiedene Pfade) funktionieren;
- zwischen zwei Repos auf einem Backend mit verschiedenen Schlüsseln kann nicht direkt kopiert werden.

Auswege für den letzten Fall, der beste zuerst:

1. In beide aus einem Repo auf einem anderen Backend kopieren: keine Kette `s3-a → s3-b`, sondern ein Stern
   `local → s3-a`, `local → s3-b`, mit `from: system-local` bei beiden. Aus einem lokalen Repo zu lesen ist außerdem
   schneller als aus einer Cloud.
2. Bei rest der Login in der URL; bei sftp ein `Host` in `~/.ssh/config` mit eigenem `IdentityFile`: Diese
   Einstellungen gehören zu einem Repo.
3. rclone mit einem Remote pro Konto: `RCLONE_CONFIG_<A>_*` und `RCLONE_CONFIG_<B>_*` überschneiden sich nicht. Es
   genügt, eine Seite des Paars auf rclone umzustellen. Das Repository-Format hängt nicht vom Backend ab, ein über `s3:`
   angelegtes Repo öffnet sich also über `rclone:` mit demselben Bucket und Pfad.

```yaml
repos:
  system-s3-a:
    path: s3:s3.eu-central-1.amazonaws.com/bucket-a/system
    password: ${SYSTEM_S3_A_PASSWORD}
    env:
      AWS_ACCESS_KEY_ID: ${S3_A_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${S3_A_SECRET}
  system-s3-b:
    # ein anderes Konto: über rclone, damit seine Schlüssel nicht mit den AWS_* der Quelle kollidieren
    path: rclone:s3b:bucket-b/system
    password: ${SYSTEM_S3_B_PASSWORD}
    from: system-s3-a
    env:
      RCLONE_CONFIG_S3B_TYPE: s3
      RCLONE_CONFIG_S3B_PROVIDER: AWS
      RCLONE_CONFIG_S3B_REGION: eu-central-1
      RCLONE_CONFIG_S3B_ACCESS_KEY_ID: ${S3_B_KEY_ID}
      RCLONE_CONFIG_S3B_SECRET_ACCESS_KEY: ${S3_B_SECRET}
```

## Was `validate` prüft {#what-validate-checks}

- Ein `path` mit einem Präfix, das restic nicht kennt (`i1.lan:backups` ohne `sftp:`, `S3:bucket`), ist ein Fehler:
  restic 0.19 lehnt es ebenfalls ab (`invalid backend`), aber erst, wenn ein Schritt läuft. Für ein Verzeichnis mit
  Doppelpunkt verwenden Sie `local:`.
- Eine Option eines anderen Backends (`s3.region` bei einem sftp-Repo) ist ein Fehler: restic ignoriert sie
  stillschweigend. Eine Option ohne Namensraum oder mit unbekanntem ist ein Fehler. Ein unbekannter Name im eigenen
  Namensraum des Repos (`sftp.argz`) ist eine Warnung: restic lehnt ihn ab, aber neuere Versionen können Optionen
  hinzufügen.
- `RESTIC_REPOSITORY*` / `RESTIC_PASSWORD*` in `env` ist ein Fehler.
- In einem `copy`- oder `from`-Paar: derselbe Name in `env` oder `options` mit verschiedenen Werten auf einem Backend
  ist ein Fehler, auf verschiedenen Backends (nur `env`) eine Warnung; eine Einstellung, die nur bei einem Repo eines
  Paars auf einem Backend steht, ist eine Warnung (sie wirkt auch auf das andere Repo).

Ob die Dateien unter den Pfaden in `env` und `options` existieren, wird nicht geprüft: Eine Konfiguration kann auf
einem anderen Rechner validiert werden.

## Noch nicht unterstützt {#not-supported-yet}

- Ein Repo-Passwort aus einer Datei (`RESTIC_PASSWORD_FILE`), wie sie systemd `LoadCredential=` und Docker-Secrets
  bereitstellen. Vorerst kommen Geheimnisse nur aus der Umgebung des Daemons.
- Ein Passwort aus einem Befehl (`RESTIC_PASSWORD_COMMAND`, etwa aus `pass` oder Vault), aus demselben Grund.
