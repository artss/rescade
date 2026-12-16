# Бекенди restic {#restic-backends}

rescade нічого не знає про протоколи: усе, що потрібно restic, задається в репозиторії чотирма полями.

| Поле | Як його отримує restic |
| --- | --- |
| `path` | `RESTIC_REPOSITORY` (`RESTIC_FROM_REPOSITORY` для джерела `copy` і `from`) |
| `password` | `RESTIC_PASSWORD` (`RESTIC_FROM_PASSWORD`) |
| `env` | змінні середовища процесу restic поверх середовища демона |
| `options` | `-o key=value` |

Секрети не пишуться в YAML. Значення приходять із середовища демона через `${VAR}`, а файли (ключі ssh, JSON
сервісного акаунта, сертифікати) задаються шляхами. Із systemd середовище найпростіше задати так:

```ini
[Service]
EnvironmentFile=/etc/rescade/rescade.env    # chmod 600, власник root
```

Змінні, які rescade задає сам (`RESTIC_REPOSITORY*`, `RESTIC_PASSWORD*` та їхні варіанти `FROM_`), у `env`
репозиторію заборонені й не передаються із середовища демона.

## За бекендами {#by-backend}

Опції звірено з `restic options` у restic 0.19.1. Кожен бекенд має `<backend>.connections`.

### local {#local}

`path: /srv/restic/system`. Без автентифікації: доступ визначають права на каталог. Ім’я каталогу з двокрапкою
потребує префікса: `local:backups:2024`. Опції: `local.connections`.

### sftp {#sftp}

`sftp:user@host:/abs/path`, `sftp:host:relative/path`, `sftp://user@[::1]:2222//abs/path`, `sftp:alias:/path`
(alias з `~/.ssh/config`).

Автентифікація лише ключем без парольної фрази: restic запускає `ssh`, і ввести пароль нікому. Ключ задається або:

- у `~/.ssh/config` користувача, від якого працює демон (зазвичай root: `/root/.ssh/config`):
  `Host i1.backups.lan` з `IdentityFile /etc/rescade/ssh/id_ed25519`, `User`, `Port`, `ServerAliveInterval`;
- або опцією репозиторію: `options: { sftp.args: "-i /etc/rescade/ssh/id_ed25519 -o BatchMode=yes" }`.

restic запускає ssh без термінала, тож підтвердити невідомий ключ хоста нікому: ssh відмовляється
(`Host key verification failed.`), а сам restic каже лише `unexpected EOF`. rescade додає рядок ssh до причини збою
з підказкою.

- **В образі Docker** про це подбано (`/etc/ssh/ssh_config.d/rescade.conf`): з
  `StrictHostKeyChecking accept-new` ключ хоста приймається під час першого підключення і записується
  в `/var/lib/rescade/known_hosts` (том даних, тож він переживає перестворення контейнера). Якщо згодом ключ
  зміниться, ssh відмовить; ключі з `~/.ssh/known_hosts` теж враховуються. Готувати `known_hosts` не треба: досить
  ключа (і `config`, якщо потрібен) у `/root/.ssh`, і його можна змонтувати лише для читання.
  Змонтовані файли зберігають власника і права з хоста, а ssh у контейнері працює від root: він відкидає `config`,
  що належить комусь іншому (`Bad owner or permissions on /root/.ssh/config`), і ігнорує ключ root, доступний іншим
  на читання (`UNPROTECTED PRIVATE KEY FILE`). Звідси `sudo chown root:root ssh/* && sudo chmod 600 ssh/*`.
  Власний `~/.ssh/config` зі `StrictHostKeyChecking` або `UserKnownHostsFile` має пріоритет.
- **Без Docker** хост уже має бути в `known_hosts` користувача демона:
  `ssh-keyscan -H i1.backups.lan >> ~/.ssh/known_hosts` (перевірте відбиток) або один раз підключіться вручну.
  Або задайте той самий `StrictHostKeyChecking accept-new` у його `~/.ssh/config`.

Змінних середовища в бекенду немає. Опції: `sftp.command` (уся команда своя), `sftp.args`.

### rest (rest-server) {#rest-rest-server}

`rest:https://host:8000/`, `rest:https://user:pass@host:8000/repo/`, `rest:http+unix:///run/rest.sock:/repo/`.

Логін і пароль HTTP basic: в URL (`rest:https://backup:${REST_PASSWORD}@host:8000/repo/`) або через
`RESTIC_REST_USERNAME` / `RESTIC_REST_PASSWORD` в `env`. URL кращий: там вони належать одному репозиторію (див.
[copy](#copy-and-from-one-restic-for-two-repos) нижче). `GET /api/repos` показує пароль з URL як `***`.

TLS: `RESTIC_CACERT` (власний CA або самопідписаний сертифікат; системні CA тоді не використовуються),
`RESTIC_TLS_CLIENT_CERT` (клієнтський сертифікат і його ключ в одному файлі PEM).

### s3 (AWS, MinIO, Wasabi, Alibaba OSS, інші S3-сумісні) {#s3-aws-minio-wasabi-alibaba-oss-other-s3-compatible}

`s3:s3.eu-central-1.amazonaws.com/bucket/path`, `s3:https://minio.lan:9000/bucket`.

- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` і `AWS_SESSION_TOKEN` для тимчасових ключів;
- `AWS_DEFAULT_REGION` або опція `s3.region` (поза AWS за замовчуванням `us-east-1`);
- `AWS_PROFILE` з `AWS_SHARED_CREDENTIALS_FILE`: профіль із файлу облікових даних;
- без ключів restic пробує роль IAM інстансу (EC2/ECS).

Опції: `s3.region`, `s3.bucket-lookup` (`auto|dns|path`; MinIO зазвичай `path`, OSS `dns`), `s3.storage-class`,
`s3.list-objects-v1`, `s3.retries`, `s3.unsafe-anonymous-auth`, `s3.enable-restore` і `s3.restore-*` (Glacier).

### swift (OpenStack) {#swift-openstack}

`swift:container:/path`. Змінні — ті, що у файлі OpenStack RC, залежно від способу входу:

- Keystone v1: `ST_AUTH`, `ST_USER`, `ST_KEY`;
- v2: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME`, `OS_PASSWORD`, `OS_TENANT_ID`, `OS_TENANT_NAME`;
- v3: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME` або `OS_USER_ID`, `OS_PASSWORD`, `OS_USER_DOMAIN_NAME`
  або `OS_USER_DOMAIN_ID`, `OS_PROJECT_NAME`, `OS_PROJECT_DOMAIN_NAME` або `OS_PROJECT_DOMAIN_ID`, `OS_TRUST_ID`;
- application credential: `OS_AUTH_URL`, `OS_APPLICATION_CREDENTIAL_ID` з `OS_APPLICATION_CREDENTIAL_SECRET`
  (або `OS_USERNAME`, `OS_USER_DOMAIN_NAME`, `OS_APPLICATION_CREDENTIAL_NAME` із секретом);
- готовий токен: `OS_STORAGE_URL`, `OS_AUTH_TOKEN`.

Також `SWIFT_DEFAULT_CONTAINER_POLICY`. Опції: `swift.connections`.

### b2 (Backblaze) {#b2-backblaze}

`b2:bucket:path`. `B2_ACCOUNT_ID` (keyID) і `B2_ACCOUNT_KEY` (applicationKey); ключ не мусить бути головним, але
потребує доступу на читання і запис. Опції: `b2.connections`. Документація restic радить ходити в B2 через його
S3 API (бекенд `s3`): рідний гірше обробляє помилки.

### azure (Blob Storage) {#azure-blob-storage}

`azure:container:/path`. `AZURE_ACCOUNT_NAME` і одне з:

- `AZURE_ACCOUNT_KEY`;
- `AZURE_ACCOUNT_SAS` (токен SAS);
- нічого: тоді стандартний ланцюжок Azure (managed identity, workload identity, змінні service principal
  `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_CLIENT_SECRET`), а з `AZURE_FORCE_CLI_CREDENTIAL=true` — вхід
  через `az login`. Потрібна роль Storage Blob Data Contributor.

`AZURE_ENDPOINT_SUFFIX` для хмар поза публічним Azure. Опції: `azure.access-tier` (`Hot|Cool|Cold`).

### gs (Google Cloud Storage) {#gs-google-cloud-storage}

`gs:bucket:/path`. `GOOGLE_PROJECT_ID` і одне з:

- `GOOGLE_APPLICATION_CREDENTIALS`: шлях до ключа JSON сервісного акаунта (файл із правами 600);
- нічого: сервісний акаунт інстансу GCE;
- `GOOGLE_ACCESS_TOKEN`: короткоживучий токен (має пріоритет над іншими і потребує scope
  `devstorage.read_write`). Не для розкладу: він спливає.

Опції: `gs.region` (де створити бакет, за замовчуванням `us`).

### rclone (усе, до чого дістає rclone) {#rclone-anything-rclone-can-reach}

`rclone:remote:path`. restic запускає `rclone serve restic --stdio`, і автентифікація цілком на rclone:

- remote в `rclone.conf`; шлях до нього в `RCLONE_CONFIG` в `env` (інакше `~/.config/rclone/rclone.conf`
  користувача демона), пароль зашифрованого конфігу в `RCLONE_CONFIG_PASS`;
- або весь remote зі змінних, без файлу: `RCLONE_CONFIG_<REMOTE>_TYPE`, `RCLONE_CONFIG_<REMOTE>_<KEY>`
  (ім’я remote великими літерами). Так у кожного репозиторію свій remote зі своїми ключами.

Опції: `rclone.program` (`ssh user@host rclone` працює), `rclone.args`, `rclone.timeout`. `RCLONE_VERBOSE` для
налагодження, `RCLONE_BWLIMIT`, щоб обмежити швидкість.

rclone в образі Docker немає.

## copy і `from`: один restic на два репозиторії {#copy-and-from-one-restic-for-two-repos}

`copy` і `init --from-repo` запускають один процес restic. Окремі змінні для джерела (`RESTIC_FROM_*`) є лише в адреси
і пароля; ключі бекенду та опції `-o` спільні для обох репозиторіїв. rescade кладе в середовище `env` джерела, а поверх
нього `env` цілі, тож за однакових імен перемагає ціль.

Решта кроків (`backup`, `retain`, `prune`, `check`) запускають restic на одному репозиторії, тож скільки завгодно
репозиторіїв на одному бекенді з різними ключами не заважають одне одному. Обмеження стосується лише пар
`copy`/`from`:

- репозиторії на різних бекендах (local → s3, sftp → b2) не заважають;
- два репозиторії на одному бекенді з однаковими ключами (один бакет, різні шляхи) працюють;
- між двома репозиторіями на одному бекенді з різними ключами копіювати напряму не можна.

Обхідні шляхи для останнього випадку, від найкращого:

1. Копіювати в обидва з репозиторію на іншому бекенді: не ланцюжок `s3-a → s3-b`, а зірка `local → s3-a`,
   `local → s3-b`, з `from: system-local` в обох. Читати з локального репозиторію ще й швидше, ніж із хмари.
2. Для rest — логін в URL; для sftp — `Host` у `~/.ssh/config` з власним `IdentityFile`: ці налаштування належать
   одному репозиторію.
3. rclone з окремим remote на кожен акаунт: `RCLONE_CONFIG_<A>_*` і `RCLONE_CONFIG_<B>_*` не перетинаються. Досить
   перевести на rclone одну сторону пари. Формат репозиторію не залежить від бекенду, тож репозиторій, створений
   через `s3:`, відкривається через `rclone:` з тим самим бакетом і шляхом.

```yaml
repos:
  system-s3-a:
    path: s3:s3.eu-central-1.amazonaws.com/bucket-a/system
    password: ${SYSTEM_S3_A_PASSWORD}
    env:
      AWS_ACCESS_KEY_ID: ${S3_A_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${S3_A_SECRET}
  system-s3-b:
    # інший акаунт: через rclone, щоб його ключі не зіткнулися з AWS_* джерела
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

## Що перевіряє `validate` {#what-validate-checks}

- `path` із префіксом, якого restic не знає (`i1.lan:backups` без `sftp:`, `S3:bucket`), — помилка: restic 0.19 теж
  його відкидає (`invalid backend`), але лише коли виконується крок. Для каталогу з двокрапкою використовуйте
  `local:`.
- Опція іншого бекенду (`s3.region` у репозиторію sftp) — помилка: restic мовчки її ігнорує. Опція без простору
  імен або з невідомим — помилка. Невідоме ім’я у власному просторі імен репозиторію (`sftp.argz`) — попередження:
  restic його відкидає, але новіші версії можуть додати опції.
- `RESTIC_REPOSITORY*` / `RESTIC_PASSWORD*` в `env` — помилка.
- У парі `copy` чи `from`: те саме ім’я в `env` чи `options` з різними значеннями на одному бекенді — помилка,
  на різних бекендах (лише `env`) — попередження; налаштування, задане лише в одному репозиторії пари на одному
  бекенді, — попередження (воно діє й на інший репозиторій).

Чи існують файли за шляхами в `env` і `options`, не перевіряється: конфігурацію можуть перевіряти на іншій машині.

## Поки не підтримується {#not-supported-yet}

- Пароль репозиторію з файлу (`RESTIC_PASSWORD_FILE`), як їх надають `LoadCredential=` у systemd і секрети Docker.
  Поки секрети приходять лише із середовища демона.
- Пароль із команди (`RESTIC_PASSWORD_COMMAND`, наприклад із `pass` чи Vault), з тієї ж причини.
