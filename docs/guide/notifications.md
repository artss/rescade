# Notifications

rescade sends messages when a run fails, is interrupted or ends with a warning, when a cascade works again after a
failure, when a config reload fails and when a repo gets a problem (unreachable, wrong password...). They are sent
through [shoutrrr](https://shoutrrr.nickfedor.com/services/overview/), so anything it supports works: Telegram,
Discord, Slack, ntfy, Gotify, Matrix, email and more.

The Docker image ships shoutrrr. Elsewhere put it in `PATH` or point `--shoutrrr` / `RESCADE_SHOUTRRR` at it.

## Config

```yaml
notifications:
  ops:
    url: ${NOTIFY_URL}             # a shoutrrr URL; it holds secrets, so keep it in the environment
    events: [failed, interrupted]  # optional
    cascades: [system]             # optional: only these cascades
```

- **`url`** is a [shoutrrr service URL](https://shoutrrr.nickfedor.com/services/overview/).
- **`events`** are what to tell about. By default: `failed`, `interrupted`, `warning`, `recovered`,
  `reload-failed`, `repo-problem`. On request also `skipped`, `cancelled`, `success`.
- **`cascades`** limits runs to these cascades, and repo problems and restores to the repos they touch.
  `reload-failed` is always sent.

Several notifications can watch different things: failures of everything to one chat, the off-site cascades to
another.

## Events

| Event | When |
| --- | --- |
| `failed`, `interrupted`, `warning`, `skipped`, `cancelled`, `success` | a run of a cascade ended with this status |
| `recovered` | the first `success` or `warning` of a cascade after `failed` or `interrupted`; also a repo that is fine again, and a reload that succeeds after a failed one |
| `reload-failed` | a config reload failed; the message holds the first errors |
| `repo-problem` | a repo went from fine (or not yet checked) to a problem |

A run that recovered sends one message, about the recovery. A repo is reported when its state changes, not on every
check; after a restart of the daemon, a repo that is still bad is reported again. Restores are reported only when
they fail or are interrupted.

## Telegram

1. Create a bot with [@BotFather](https://t.me/BotFather) and add it to the chat.
2. Find the chat's id (a group's starts with `-100`).
3. `NOTIFY_URL=telegram://123456:ABC-token@telegram?chats=-1001234567890`

`chats=-1001234567890:12` sends into topic 12 of a forum group; `chats=@channel` into a public channel.

Earlier versions of rescade had `type: telegram` with `token`, `chat` and `thread`; such a config is now an error
that says how to write the URL instead.

## Messages

Plain text: the title (in Telegram, bold) says what happened, the body holds the reason, a line with the run's
id, trigger, duration and the host name, and, with `RESCADE_PUBLIC_URL` set, a link to the run or the repo in the
web interface:

```
❌ system: failed
check system-local: Fatal: repository contains errors
run 128 · schedule · 4m12s · host backup1
https://backup.example.com/runs/128
```

Sending never holds up a run. A message the service does not take is retried; after 3 attempts it is logged and
dropped. Errors of shoutrrr are cleaned of tokens before they reach the log.

## Testing

```sh
rescade notify-test ops
```

sends a test message through the notification `ops` once and prints what shoutrrr said. `rescade validate` checks
the form of the URL but sends nothing.
