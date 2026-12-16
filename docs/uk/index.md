---
layout: home

hero:
  name: rescade
  text: restic за розкладом, каскадами
  tagline: Опишіть резервні копії, копіювання, зберігання та перевірки в YAML; невеликий демон виконує їх, зберігає історію і показує все у вебінтерфейсі.
  actions:
    - theme: brand
      text: Почати
      link: /uk/guide/introduction
    - theme: alt
      text: Встановлення
      link: /uk/guide/install
    - theme: alt
      text: GitHub
      link: https://github.com/artss/rescade

features:
  - title: Каскади
    details: Каскад — список кроків (backup, retain, prune, check, copy, run), що виконуються по черзі, за cron-розкладом або вручну. Перший невдалий крок його зупиняє.
  - title: Звичайний YAML
    details: Каталог файлів, сувора перевірка з файлом, рядком і колонкою для кожної помилки, ${VAR} для секретів із середовища.
  - title: Будь-який бекенд restic
    details: Локальний, sftp, rest-server, S3, B2, Azure, Google Cloud Storage, Swift, rclone. Відсутні репозиторії ініціалізуються, копії зберігають параметри chunker.
  - title: Безпечно паралельно
    details: Кожен крок утримує репозиторії, яких торкається, тож каскади на різних репозиторіях ідуть поруч і ніколи не змагаються за один.
  - title: Вебінтерфейс і CLI
    details: Живі журнали, історія, стан репозиторіїв і блокувань restic, перегляд знімків і відновлення; те саме через команду rescade та HTTP API.
  - title: Сповіщення
    details: Збої, попередження, відновлення роботи й проблеми з репозиторіями в Telegram, Slack, Discord, ntfy, email та інші через shoutrrr.
---
