# Конфігурація {#configuration}

Конфігурація резервних копій живе у файлах YAML. Власні налаштування демона (адреса, токен, каталоги) — ні: вони
беруться з прапорців і змінних середовища, див. [Налаштування демона](../reference/daemon). Усі ключі перелічено
в [довіднику конфігурації](../reference/config).

## Файли {#files}

Демон читає каталог (`--config-dir`, `RESCADE_CONFIG_DIR`; в образі `/etc/rescade/config`) або один файл. У каталозі
він бере кожен файл `*.yaml` і `*.yml`, що лежить прямо в ньому: не приховані файли, не файли із `~` наприкінці, не
підкаталоги.

Кожен файл містить до чотирьох секцій: `repos`, `sources`, `cascades` і `notifications`. Записи всіх файлів
об’єднуються за іменем, тож конфігурацію можна ділити як завгодно: репозиторії в одному файлі, файл на машину чи на
каскад. Те саме ім’я у двох файлах — помилка. Якорі YAML працюють лише в межах одного файлу.

Перевірка сувора: невідомий ключ — помилка, і кожна помилка має файл, рядок і колонку. Одна перевірка повідомляє
стільки помилок, скільки може знайти:

```sh
rescade validate --config-dir /etc/rescade/config
```

```
/etc/rescade/config/home.yaml:2:3: error: missing required field "password"
/etc/rescade/config/home.yaml:4:5: error: unknown key "pasword"
/etc/rescade/config/home.yaml:12:36: error: unknown repo "home-locl"
failed: 3 errors
```

`--allow-missing-env` перетворює незадані змінні на попередження, щоб перевірити конфігурацію на машині без її
секретів.

## Секрети і `${VAR}` {#secrets-and-var}

Секретам не місце в YAML. Значення беруть їх із середовища демона:

- `${VAR}` — значення `VAR`; незадана змінна — помилка.
- `${VAR:-default}` бере `default`, коли `VAR` не задана або порожня.
- `$$` — це сам символ `$`.

Змінні підставляються в значення, не в ключі. Файли, потрібні бекендам (ключі ssh, JSON сервісного акаунта,
сертифікати), вказуються шляхами.

## Пастки YAML {#yaml-pitfalls}

- **Глоби, що починаються з `*`**, треба брати в лапки: `**/node_modules` без лапок — це alias YAML. rescade
  повідомляє про це з підказкою, а не загадковою помилкою.
- **`${VAR}` усередині `{}` або `[]`** треба брати в лапки: `{ password: "${PW}" }`.
- **`true`, `123`** у списку `command` — це логічне значення і число, не рядки; беріть їх у лапки:
  `["--retries", "3"]`.

## Репозиторії {#repos}

Репозиторій — це репозиторій restic:

```yaml
repos:
  system-local:
    path: /mnt/backups/system
    password: ${SYSTEM_LOCAL_PASSWORD}
    retention: { hourly: 24, daily: 7, weekly: 4, monthly: 12, yearly: 2 }

  system-offsite:
    path: sftp:backup.example.lan:backups/system
    password: ${SYSTEM_OFFSITE_PASSWORD}
    from: system-local
    retention: { daily: 30, weekly: 12, monthly: 24 }
```

- **`path`** — репозиторій у тому вигляді, як його приймає restic (`RESTIC_REPOSITORY`): каталог, `sftp:...`,
  `rest:...`, `s3:...` тощо. Репозиторії перелічуються явно, і їхні імена не мусять збігатися зі шляхами.
- **`password`** — пароль репозиторію, із середовища.
- **`retention`** — що зберігає крок `retain`, як `restic forget --keep-*`: кількості `last`, `hourly`, `daily`,
  `weekly`, `monthly`, `yearly` і `within` (`"2y6m"`). Репозиторій, використаний у кроці `retain`, мусить її мати.
- **`from`** називає репозиторій, з якого створюється цей. Ініціалізуючи його, rescade виконує
  `restic init --from-repo <from> --copy-chunker-params`, тож `copy` між ними дедуплікується. Перед кожним `copy`
  rescade порівнює параметри chunker обох репозиторіїв і попереджає, якщо вони різні.
- **`env`** і **`options`** несуть те, що потрібно бекенду: ключі й токени як змінні середовища restic, опції бекенду
  як `-o key=value`. Див. [Бекенди restic](./backends).
- **`group`** ставить репозиторій під згортуваний заголовок у вебінтерфейсі.

Команди `init` немає: перед кожним кроком rescade перевіряє репозиторій (`restic cat config`) і створює його, якщо
його немає. Недоступний репозиторій ніколи не ініціалізується.

## Джерела {#sources}

Джерело — те, що резервувати:

```yaml
sources:
  projects:
    type: files
    include: [/home/user/projects]
    exclude:
      - "**/venv"
      - "**/node_modules"
    tags: [projects]
    one-file-system: true
    exclude-caches: true
```

`include` — шляхи, `exclude` — шаблони `restic backup --exclude`, `tags` — теги знімків; `one-file-system`
і `exclude-caches` — однойменні прапорці restic. Одне джерело можна резервувати в кілька репозиторіїв. `type` — вид
джерела: `files` (за замовчуванням, тож його можна не писати) або `postgres`, сервер PostgreSQL, дамп якого
знімається через мережу (див. [Бази PostgreSQL](./postgres)).

Кожен знімок отримує від rescade два теги: `source:<name>` і `type:<type>`. `retain` групує знімки за першим,
а відновлення читає обидва. Ваші власні `tags` не можуть починатися з `source:` чи `type:`.

## Каскади {#cascades}

Каскад — список кроків і коли їх виконувати:

```yaml
cascades:
  system:
    description: System files, copied off-site
    group: backups
    schedule: "0 */4 * * *"
    timezone: Europe/Kyiv
    on-busy: skip
    steps:
      - run:
          command: [/usr/local/bin/dump-databases.sh]
          timeout: 10m
      - backup: { source: system, repo: system-local }
      - retain: { repo: system-local }
      - check: { repo: system-local, read-data-subset: 5% }
      - copy: { from: system-local, to: system-offsite }
      - retain: { repo: system-offsite }
```

- **`schedule`** — cron-вираз або їх список. П’ять полів (хвилина, година, день місяця, місяць, день тижня) або
  шість із секундами першими. Без розкладу каскад запускається лише вручну. Вирази, що спрацьовують в одну мить,
  запускають один запуск. Час, пропущений, поки демон не працював, не надолужується.
- **`timezone`** — часовий пояс розкладу (`Europe/Kyiv`); за замовчуванням — пояс демона.
- **`on-busy`** каже, що робити, коли крок застає свій репозиторій зайнятим іншим запуском: `skip`
  (за замовчуванням) пропускає решту запуску, `wait` чекає на репозиторій, не довше за **`wait-timeout`** на крок,
  якщо його задано. Див. [Як проходять запуски](./runs#busy-repos).
- **`description`** показується на картці каскаду у вебінтерфейсі, **`group`** ставить її під заголовок.

### Кроки {#steps}

Кожен крок має рівно одну дію і необов’язковий `name`, що показується в запусках і журналах.

| Крок | Команда restic | Які репозиторії утримує |
| --- | --- | --- |
| `backup: { source, repo, tags? }` | `restic backup` джерела в репозиторій; `tags` додаються до тегів джерела | `repo` |
| `retain: { repo }` | `restic forget` за `retention` репозиторію, без `--prune`, для кожного джерела окремо (див. нижче) | `repo` |
| `prune: { repo, max-unused? }` | `restic prune` | `repo` |
| `check: { repo, read-data-subset? }` | `restic check`, за бажанням із читанням частини даних (`5%`, `1/10`) | `repo` |
| `copy: { from, to }` | `restic copy` усіх знімків `from` у `to` | обидва |
| `run: { command, ... }` | будь-яка програма | репозиторії з `lock` |

`retain` застосовує політику до кожного джерела окремо: `restic forget --tag source:<name> --group-by host`, по разу
для кожного джерела, що має знімки в репозиторії, включно з джерелами, яких у конфігурації вже немає. Джерело
зберігає одну історію, коли змінюються його шляхи чи інші теги (до джерела postgres додали базу, на кроці з’явився
ще один тег). Знімки без тегу `source:` (зроблені до того, як rescade почав їх позначати, або вручну) зберігаються
як раніше, згруповані за хостом і шляхами: rescade питає `restic forget --dry-run`, що політика видаляє, і забуває
з цього лише непозначені знімки. Старі непозначені знімки з тими самими шляхами, що в нових позначених знімків
джерела `files`, відходять у міру появи нових.

`prune` бере ексклюзивне блокування репозиторію, і на великому репозиторії він триває довго. Якщо винести його
в окремий каскад з `on-busy: wait`, він не блокуватиме часті резервні копії:

```yaml
  maintenance:
    schedule: "0 4 * * 0"
    on-busy: wait
    wait-timeout: 6h
    steps:
      - prune: { repo: system-local }
      - prune: { repo: system-offsite }
```

### Крок `run` {#the-run-step}

```yaml
      - name: Dump databases
        run:
          command: [pg_dumpall, --file, /var/backups/pg.sql]
          env: { PGHOST: /run/postgresql }
          cwd: /var/backups
          timeout: 30m
          lock: [system-local]
```

- **`command`** — список: програма та її аргументи, що запускаються без оболонки. З **`shell: true`** це один рядок,
  який виконує `/bin/sh -c`.
- **`env`** — усе середовище програми: із середовища демона нічого не передається, тож секрети демона не
  потрапляють у скрипти. Без `PATH` програма шукається в системному шляху за замовчуванням.
- **`timeout`** зупиняє програму (SIGTERM, потім SIGKILL); за замовчуванням 1 година.
- **`lock`** називає репозиторії, які крок утримує, поки виконується, так ніби це крок restic на них. Використовуйте
  його для скриптів, що самі запускають restic.

Ненульовий код виходу провалює крок.

## Сповіщення {#notifications}

```yaml
notifications:
  ops:
    url: ${NOTIFY_URL}
    events: [failed, interrupted, recovered]
    cascades: [system]
```

Див. [Сповіщення](./notifications).

## Застосування змін {#applying-changes}

Демон читає конфігурацію під час старту і знову за SIGHUP, `rescade reload`, `POST /api/reload` або Reload config
у вебінтерфейсі. Про конфігурацію з помилками буде повідомлено (у журналі, у стані, у вебінтерфейсі та, якщо
налаштовано, сповіщенням), а в роботі залишиться стара. Запуски, що вже йдуть, завершуються з тією конфігурацією,
з якою почалися.

Повний приклад із кількома каскадами, віддаленими копіями на кожен бекенд і сповіщеннями — у
[examples/config](https://github.com/artss/rescade/tree/main/examples/config).
