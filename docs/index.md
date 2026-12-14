---
layout: home

hero:
  name: rescade
  text: restic on a schedule, in cascades
  tagline: Describe backups, copies, retention and checks in YAML; a small daemon runs them, keeps the history and shows it all in a web interface.
  actions:
    - theme: brand
      text: Get started
      link: /guide/introduction
    - theme: alt
      text: Install
      link: /guide/install
    - theme: alt
      text: GitHub
      link: https://github.com/artss/rescade

features:
  - title: Cascades
    details: A cascade is a list of steps (backup, retain, prune, check, copy, run) run in order, on cron schedules or by hand. The first failing step stops it.
  - title: Plain YAML
    details: A directory of files, strict validation with file, line and column for every error, ${VAR} for secrets from the environment.
  - title: Any restic backend
    details: Local, sftp, rest-server, S3, B2, Azure, Google Cloud Storage, Swift, rclone. Missing repos are initialized, copies keep the chunker parameters.
  - title: Safe in parallel
    details: Each step holds the repos it touches, so cascades on different repos run side by side and never fight over one repo.
  - title: Web interface and CLI
    details: Live logs, history, repo state and restic locks, snapshot browser and restore; the same through the rescade command and the HTTP API.
  - title: Notifications
    details: Failures, warnings, recoveries and repo problems to Telegram, Slack, Discord, ntfy, email and more through shoutrrr.
---
