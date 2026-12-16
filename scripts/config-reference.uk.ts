// Ukrainian words of the config reference (docs/uk/reference/config.md), see config-reference.ts. The descriptions
// are keyed by the English text of DESCRIPTIONS in core's jsonschema.ts: when one changes there, the test names it.
import type { Strings } from "./config-reference.js";

export const UK: Strings = {
  header: `---
outline: [2, 3]
---

# Довідник конфігурації {#config-reference}

<!-- Generated from the config schema by scripts/config-reference.ts; do not edit by hand. -->

Усі ключі, які можуть бути у файлі конфігурації. Ключ, якого тут немає, — помилка. Як частини поєднуються між собою,
пояснює [посібник з конфігурації](../guide/configuration); повний приклад —
[examples/config](https://github.com/artss/rescade/tree/main/examples/config).

У файлі конфігурації до чотирьох секцій: \`repos\`, \`sources\`, \`cascades\` і \`notifications\`. Кожна — словник
від імен до записів; записи всіх файлів об’єднуються за іменем, і те саме ім’я у двох файлах — помилка.
Імена починаються з літери або цифри і складаються з літер, цифр, \`.\`, \`_\` і \`-\`.

Будь-яке значення може взяти \`\${VAR}\` або \`\${VAR:-default}\` із середовища демона; \`$$\` — це сам символ \`$\`.

### Тривалості {#durations}

Тривалість — число та одиниця: \`250ms\`, \`30s\`, \`10m\`, \`2h\`, \`1d\`.
`,
  stepsHeading: "## Кроки {#steps}",
  stepsIntro: `Кожен крок — словник рівно з одним ключем дії (\`backup\`, \`retain\`, \`prune\`, \`check\`, \`copy\`
або \`run\`) і необов’язковим \`name\`:

\`\`\`yaml
steps:
  - backup: { source: home, repo: home-local }
  - name: Dump databases
    run:
      command: [/usr/local/bin/dump-databases.sh]
\`\`\`

| Ключ | Тип | Обов’язковий | Опис |
| --- | --- | --- | --- |
| \`name\` | рядок | | Назва кроку в запусках і журналах. |
`,
  sourceIntros: {
    files: "Файли й каталоги на диску; тип за замовчуванням, тому `type` можна не писати.",
    postgres:
      "Сервер PostgreSQL, доступний через мережу: кожен запуск знімає дампи баз у простому SQL (pg_dump, або " +
      "pg_dumpall для `all`) в один знімок. Пароль передається клієнтським програмам як `PGPASSWORD`, ніколи " +
      "аргументом.",
  },
  tableHead: "| Ключ | Тип | Обов’язковий | Опис |",
  yes: "так",
  types: {
    steps: "список [кроків](#steps)",
    ref: { repos: "ім’я репозиторію", sources: "ім’я джерела", cascades: "ім’я каскаду" },
    refs: { repos: "імен репозиторіїв", sources: "імен джерел", cascades: "імен каскадів" },
    mappingSee: (link) => `словник, див. ${link}`,
    mapping: "словник",
    mappingOfStrings: "словник рядків",
    or: "або",
    oneOf: (values) => `одне з ${values}`,
    listOf: (item) => `список ${item}`,
    duration: "[тривалість](#durations)",
    string: "рядок",
    strings: "рядків",
    integer: "ціле число",
    integerMin0: "ціле число ≥ 0",
    boolean: "логічне значення",
  },
  descriptions: {
    "restic repositories by name": "Репозиторії restic за іменами",
    "A restic repository": "Репозиторій restic",
    "Heading the repo is shown under in the web UI": "Заголовок, під яким репозиторій показано у вебінтерфейсі",
    'Where the repository is, as restic takes it: "/mnt/backup", "sftp:host:/dir", "s3:...", "rest:..."':
      'Де репозиторій, у тому вигляді, як його приймає restic: "/mnt/backup", "sftp:host:/dir", "s3:...", "rest:..."',
    "The repository password; give it as ${VAR} from the daemon's environment":
      "Пароль репозиторію; задавайте його як ${VAR} із середовища демона",
    "Repo this one is made from: init copies its chunker parameters, so copy between them deduplicates":
      "Репозиторій, з якого створено цей: init копіює його параметри chunker, тож copy між ними дедуплікується",
    "What retain keeps (restic forget --keep-*); at least one field":
      "Що зберігає retain (restic forget --keep-*); хоча б одне поле",
    "Keep the last N snapshots": "Зберігати N останніх знімків",
    "Keep the last N hourly snapshots": "Зберігати по одному знімку на годину за N останніх годин, коли вони є",
    "Keep the last N daily snapshots": "Зберігати по одному знімку на день за N останніх днів, коли вони є",
    "Keep the last N weekly snapshots": "Зберігати по одному знімку на тиждень за N останніх тижнів, коли вони є",
    "Keep the last N monthly snapshots": "Зберігати по одному знімку на місяць за N останніх місяців, коли вони є",
    "Keep the last N yearly snapshots": "Зберігати по одному знімку на рік за N останніх років, коли вони є",
    'Keep all snapshots within this time of the latest, e.g. "2y6m", "30d"':
      'Зберігати всі знімки в межах цього часу від найновішого, наприклад "2y6m", "30d"',
    "Environment for restic on this repo: backend keys and tokens, values as ${VAR}":
      "Середовище restic для цього репозиторію: ключі й токени бекенду, значення як ${VAR}",
    "Backend options, passed as -o key=value": "Опції бекенду, передаються як -o key=value",
    "What to back up, by name": "Що резервувати, за іменами",
    "A backup source": "Джерело резервної копії",
    "Kind of source: files (the default) or postgres": "Вид джерела: files (за замовчуванням) або postgres",
    "Paths to back up": "Шляхи для резервного копіювання",
    'Patterns to leave out (restic --exclude); quote globs such as "**/.cache"':
      'Шаблони того, що пропустити (restic --exclude); глоби на кшталт "**/.cache" беріть у лапки',
    "Tags of the snapshots": "Теги знімків",
    "Do not cross file system boundaries": "Не виходити за межі файлової системи",
    "Leave out directories with a CACHEDIR.TAG": "Пропускати каталоги з CACHEDIR.TAG",
    "PostgreSQL server to connect to over the network": "Сервер PostgreSQL, до якого підключатися через мережу",
    "Port of the server (default 5432)": "Порт сервера (за замовчуванням 5432)",
    "Login of the dumps": "Логін, під яким знімаються дампи",
    "Password of the login; give it as ${VAR} from the daemon's environment (passed as PGPASSWORD)":
      "Пароль логіну; задавайте його як ${VAR} із середовища демона (передається як PGPASSWORD)",
    'Databases to dump with pg_dump, or "all" for the whole cluster with pg_dumpall':
      'Бази для дампу через pg_dump, або "all" для всього кластера через pg_dumpall',
    "libpq sslmode (PGSSLMODE)": "sslmode libpq (PGSSLMODE)",
    "Steps run in order, on a schedule or by hand": "Кроки, що виконуються по черзі, за розкладом або вручну",
    "A cascade": "Каскад",
    "Heading the cascade is shown under in the web UI": "Заголовок, під яким каскад показано у вебінтерфейсі",
    "Shown on the cascade's card": "Показується на картці каскаду",
    'A cron expression such as "0 3 * * *", or a list of them; none = only by hand':
      'Cron-вираз на кшталт "0 3 * * *" або їх список; без нього — лише вручну',
    'Time zone of the schedule, e.g. "Europe/Berlin"; default: the daemon\'s':
      'Часовий пояс розкладу, наприклад "Europe/Kyiv"; за замовчуванням — пояс демона',
    "When a step's repo is busy: skip the run (default) or wait for the repo":
      "Коли репозиторій кроку зайнятий: пропустити запуск (за замовчуванням) або чекати на репозиторій",
    'With on-busy: wait, how long each step waits, e.g. "30m"; none = no limit':
      'При on-busy: wait — скільки чекає кожен крок, наприклад "30m"; без нього — без обмеження',
    "The steps; the first that fails stops the cascade": "Кроки; перший, що завершився помилкою, зупиняє каскад",
    "restic backup of a source into a repo": "restic backup джерела в репозиторій",
    "The source to back up": "Джерело для резервного копіювання",
    "The repo to back up into": "Репозиторій, у який іде копія",
    "Tags added to the source's own": "Теги на додачу до тегів джерела",
    "restic forget by the repo's retention, without pruning": "restic forget за retention репозиторію, без prune",
    "The repo to forget snapshots in": "Репозиторій, у якому забувати знімки",
    "restic prune: remove data no snapshot uses": "restic prune: видалити дані, які не використовує жоден знімок",
    "The repo to prune": "Репозиторій для prune",
    'restic --max-unused, e.g. "5%"': 'restic --max-unused, наприклад "5%"',
    "restic check": "restic check",
    "The repo to check": "Репозиторій для перевірки",
    'Also read this part of the data, e.g. "1/10" or "5%"': 'Також прочитати цю частину даних, наприклад "1/10" або "5%"',
    "restic copy of snapshots from one repo to another": "restic copy знімків з одного репозиторію в інший",
    "The repo to copy from": "Репозиторій, з якого копіювати",
    "The repo to copy to": "Репозиторій, у який копіювати",
    "Run a program": "Запустити програму",
    "The program and its arguments as a list; a single string with shell: true":
      "Програма та її аргументи списком; один рядок при shell: true",
    "Run command through /bin/sh -c": "Запускати command через /bin/sh -c",
    "The program's environment; nothing of the daemon's is passed on":
      "Середовище програми; із середовища демона нічого не передається",
    "Working directory": "Робочий каталог",
    'Stop the program after this long, e.g. "30m" (default 1h)':
      'Зупинити програму через стільки часу, наприклад "30m" (за замовчуванням 1h)',
    "Repos the step holds while it runs, as restic steps do":
      "Репозиторії, які крок утримує, поки виконується, як це роблять кроки restic",
    "Messages about runs and repos through shoutrrr, by name": "Повідомлення про запуски й репозиторії через shoutrrr, за іменами",
    "A notification": "Сповіщення",
    'shoutrrr URL, e.g. "telegram://TOKEN@telegram?chats=CHAT"; give secrets as ${VAR}':
      'URL shoutrrr, наприклад "telegram://TOKEN@telegram?chats=CHAT"; секрети задавайте як ${VAR}',
    "What to tell about; default: failed, interrupted, warning, recovered, reload-failed, repo-problem":
      "Про що повідомляти; за замовчуванням: failed, interrupted, warning, recovered, reload-failed, repo-problem",
    "Only these cascades (and repos they touch); default: all":
      "Лише ці каскади (і репозиторії, яких вони торкаються); за замовчуванням — усі",
  },
};
