# Встановлення {#installation}

rescade працює або з образу Docker, або з вихідного коду на Node.js. Образ — простіший шлях: у ньому демон, CLI,
вебінтерфейс, restic, shoutrrr і клієнтські програми PostgreSQL, і їхні версії перевірено разом.

## Docker {#docker}

Образ — `ghcr.io/artss/rescade` для `linux/amd64` і `linux/arm64`. Теги: `latest`, реліз `X.Y.Z`
і серія `X.Y`.

### 1. Підготуйте каталог {#_1-prepare-a-directory}

```sh
mkdir rescade && cd rescade
mkdir config ssh
(umask 077; openssl rand -hex 32 > token)   # токен API, його ж вводять у вебінтерфейсі
touch rescade.env && chmod 600 rescade.env  # паролі репозиторіїв та інші секрети
```

Демон ніколи не вигадує токен сам: без нього він не запускається.

### 2. Напишіть `docker-compose.yaml` {#_2-write-docker-compose-yaml}

```yaml
services:
  rescade:
    image: ghcr.io/artss/rescade:latest
    restart: unless-stopped
    # restic записує ім'я хоста в кожен знімок і шукає батьківський знімок за хостом і шляхами;
    # без сталого імені кожен перестворений контейнер — новий хост, і кожен backup читає всі файли знову
    hostname: myserver
    # більше за 30 с між SIGTERM і SIGKILL у restic, щоб запуски завершувалися як interrupted і зберігали стан
    stop_grace_period: 1m
    ports:
      - "127.0.0.1:8765:8765"
    environment:
      TZ: Europe/Kyiv
      RESCADE_RESTORE_DIR: /restore
    env_file: rescade.env
    secrets:
      - rescade_token
    volumes:
      - ./config:/etc/rescade/config:ro
      # історія, журнали, кеш restic і known_hosts хостів sftp
      - rescade-data:/var/lib/rescade
      # ключ ssh для репозиторіїв sftp (необов'язково)
      - ./ssh:/root/.ssh:ro
      # локальний репозиторій
      - /mnt/backups:/backups
      # джерела резервних копій, лише для читання, під /host
      - /home:/host/home:ro
      - /etc:/host/etc:ro
      # куди йдуть відновлені файли
      - /srv/restore:/restore

secrets:
  rescade_token:
    file: ./token

volumes:
  rescade-data:
```

Той самий файл із докладнішими коментарями (англійською) лежить у
[examples/docker](https://github.com/artss/rescade/tree/main/examples/docker).

На що звернути увагу:

- **`hostname`.** restic записує ім’я хоста в кожен знімок і шукає батьківський знімок за хостом і шляхами.
  Контейнер отримує нове ім’я щоразу, коли його перестворюють, тож без `hostname:` кожен backup читає всі файли
  заново. Не використовуйте для цього `RESTIC_HOST`: restic бере його ще й як фільтр хоста за замовчуванням у `forget`,
  `copy` і `check`, і `retain` мовчки чіпав би лише знімки цього хоста.
- **Куди монтувати джерела.** Обирайте шляхи всередині контейнера, що не перетинаються зі шляхами самого образу
  (`/etc`, `/usr`, `/var/lib/rescade`, ...) і не зміняться згодом: знімки записують шляхи, і новий шлях змушує
  наступний backup прочитати все знову. Префікс `/host` — безпечний вибір: `/home:/host/home:ro`, а в конфігурації
  `/host/home`. Монтуйте джерела лише для читання.
- **Root.** Демон працює в контейнері від root, щоб restic міг прочитати будь-який файл джерел.
- **Ключі ssh.** Змонтовані файли зберігають власника і права з хоста, а ssh у контейнері працює від root: він
  відкидає `config`, що не належить root, і ігнорує ключ, доступний іншим на читання. Виконайте
  `sudo chown root:root ssh/* && sudo chmod 600 ssh/*`. `known_hosts` не потрібен: образ приймає ключ хоста під час
  першого підключення і запам’ятовує його в томі даних (див. [sftp](./backends#sftp)).
- **Docker Desktop на macOS** не може резервувати каталоги хоста, змонтовані через bind mount: restic вмикає
  `O_NOATIME` на кожному файлі, який читає, а спільний доступ до файлів Docker Desktop провалює кожне таке читання
  з `input/output error`. Іменовані томи там працюють; на хостах Linux bind mount це не стосується.

### 3. Напишіть конфігурацію {#_3-write-a-config}

Шляхи в конфігурації такі, як їх бачить контейнер. `config/rescade.yaml`:

```yaml
repos:
  home-local:
    path: /backups/home
    password: ${HOME_LOCAL_PASSWORD}
    retention: { hourly: 24, daily: 7, weekly: 4, monthly: 12 }

sources:
  home:
    include: [/host/home, /host/etc]
    exclude:
      - "/host/home/*/.cache"
      - "**/node_modules"

cascades:
  home:
    schedule: "0 */6 * * *"
    steps:
      - backup: { source: home, repo: home-local }
      - retain: { repo: home-local }

  maintenance:
    schedule: "0 4 * * 0"
    on-busy: wait
    steps:
      - prune: { repo: home-local }
```

І пароль у `rescade.env`:

```sh
HOME_LOCAL_PASSWORD=a-long-random-password
```

::: warning Зберігайте паролі репозиторіїв ще десь
Без пароля репозиторій restic не прочитати. Тримайте копію `rescade.env` поза машиною, резервні копії якої
робите.
:::

### 4. Запустіть {#_4-start-it}

```sh
docker compose up -d
docker compose logs -f rescade
```

Під час старту демон перевіряє кожен репозиторій і ініціалізує відсутні. Він відмовляється стартувати, якщо
в конфігурації є помилки або досяжний репозиторій неможливо використати (неправильний пароль, невдалий init);
недоступні репозиторії лише показуються в стані репозиторіїв. Коли в журналі з’явиться `rescade daemon started`,
відкрийте <http://127.0.0.1:8765/> і введіть токен із `./token`.

CLI — у тому самому контейнері:

```sh
docker compose exec rescade rescade status
docker compose exec rescade rescade run home
```

Після правок конфігурації перечитайте її командою `docker compose kill -s HUP rescade` (або `rescade reload`, або
Reload config у вебінтерфейсі). Про конфігурацію з помилками буде повідомлено, а в роботі залишиться стара.

### Оновлення {#updating}

```sh
docker compose pull && docker compose up -d
```

Історія, журнали та кеш restic живуть у томі `rescade-data` і переживають оновлення. Запуски, що в цей момент
виконувалися, завершуються як `interrupted`.

## З вихідного коду {#from-source}

Для хоста без Docker. Потрібні:

- **Node.js 26** або новіший, з [nodejs.org](https://nodejs.org) або з пакетів дистрибутива.
- **pnpm**: `npm install -g pnpm`.
- **restic 0.17** або новіший. Пакети дистрибутивів бувають старші (в Ubuntu 24.04 — 0.16.4);
  [бінарники з релізів](https://github.com/restic/restic/releases) підходять завжди.
- **restic 0.19** або новіший для [джерел PostgreSQL](./postgres), і клієнт PostgreSQL (`psql`, `pg_dump`,
  `pg_dumpall`) мажорної версії, не старшої за ваш найновіший сервер: наприклад, `postgresql-client-19`
  з [apt.postgresql.org](https://wiki.postgresql.org/wiki/Apt). Вкажіть його через `--pg-bin-dir`, якщо це не той, що
  в `PATH` (Debian кладе кожну версію в `/usr/lib/postgresql/<major>/bin`).
- **shoutrrr**, лише для [сповіщень](./notifications), з його
  [релізів](https://github.com/nicholas-fedor/shoutrrr/releases).

### Збирання і встановлення {#build-and-install}

```sh
git clone https://github.com/artss/rescade.git
cd rescade
git checkout "$(git describe --tags --abbrev=0)"   # останній реліз; main теж працює
pnpm install --frozen-lockfile
pnpm build
rm -rf /tmp/rescade
pnpm --filter @rescade/daemon deploy --prod /tmp/rescade/daemon
pnpm --filter @rescade/cli deploy --prod /tmp/rescade/cli
sudo mkdir -p /opt/rescade
sudo cp -r /tmp/rescade/daemon /tmp/rescade/cli /opt/rescade/
```

`pnpm deploy` копіює пакет лише з його залежностями часу виконання; копія демона містить зібраний вебінтерфейс.
Далі дві невеликі обгортки:

```sh
printf '#!/bin/sh\nexec node /opt/rescade/daemon/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescaded
printf '#!/bin/sh\nexec node /opt/rescade/cli/dist/index.js "$@"\n' | sudo tee /usr/local/bin/rescade
sudo chmod +x /usr/local/bin/rescaded /usr/local/bin/rescade
```

### Токен, конфігурація і секрети {#token-config-and-secrets}

```sh
sudo mkdir -p /etc/rescade/config
sudo install -m 600 /dev/null /etc/rescade/token
openssl rand -hex 32 | sudo tee /etc/rescade/token > /dev/null
sudo install -m 600 /dev/null /etc/rescade/rescade.env
```

Запишіть конфігурацію в `/etc/rescade/config/*.yaml` (див. [приклад для Docker вище](#_3-write-a-config), але зі
шляхами хоста замість `/host/...`, і [Конфігурацію](./configuration)), а паролі — в `/etc/rescade/rescade.env`.
Перевірте її:

```sh
sudo sh -c 'set -a; . /etc/rescade/rescade.env; rescade validate --config-dir /etc/rescade/config'
```

### systemd {#systemd}

`/etc/systemd/system/rescaded.service`:

```ini
[Unit]
Description=rescade: restic cascades
After=network-online.target
Wants=network-online.target
# локальні репозиторії та джерела мають бути змонтовані, перш ніж демон на них подивиться
RequiresMountsFor=/mnt/backups

[Service]
ExecStart=/usr/local/bin/rescaded --config-dir /etc/rescade/config --restore-dir /srv/restore
ExecReload=/bin/kill -HUP $MAINPID
EnvironmentFile=/etc/rescade/rescade.env
# демон сам зупиняє restic (SIGTERM, потім SIGKILL через 30 с) і позначає запуски interrupted
KillMode=mixed
TimeoutStopSec=60
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Демон працює від root, щоб restic міг прочитати кожен файл; токен він читає з `/etc/rescade/token`, а історію
зберігає в `/var/lib/rescade`. Без `--restore-dir` відновлення вимкнене.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now rescaded
journalctl -u rescaded -f
```

`systemctl reload rescaded` перечитує конфігурацію. Власний журнал демона — рядки JSON у stdout, їх зберігає
journald.

### Клієнт {#the-client}

CLI шукає токен у `~/.config/rescade/token` (або `$RESCADE_TOKEN_FILE`, `$RESCADE_TOKEN`):

```sh
mkdir -p ~/.config/rescade
sudo install -m 600 -o "$USER" /etc/rescade/token ~/.config/rescade/token
rescade status
```

Вебінтерфейс — на <http://127.0.0.1:8765/>. Щоб відкривати його з інших машин, поставте перед ним зворотний проксі
з TLS або задайте `RESCADE_ADDR` і `RESCADE_ALLOWED_HOSTS` (див. [Налаштування демона](../reference/daemon)).

### Оновлення {#updating-1}

```sh
cd rescade && git fetch --tags && git checkout vX.Y.Z
pnpm install --frozen-lockfile && pnpm build
rm -rf /tmp/rescade
pnpm --filter @rescade/daemon deploy --prod /tmp/rescade/daemon
pnpm --filter @rescade/cli deploy --prod /tmp/rescade/cli
sudo systemctl stop rescaded
sudo rm -rf /opt/rescade/daemon /opt/rescade/cli
sudo cp -r /tmp/rescade/daemon /tmp/rescade/cli /opt/rescade/
sudo systemctl start rescaded
```

База історії оновлюється на місці під час першого старту.
