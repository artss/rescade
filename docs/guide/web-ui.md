# Web interface

The daemon serves the web interface on its own address, <http://127.0.0.1:8765/> by default. It asks for the API
token once per browser tab; "Remember" keeps it in the browser.

<p>
  <img height="240" alt="Cascades" src="https://github.com/user-attachments/assets/b30336b8-de3b-47f6-a75b-9be179cbc456" />
  <img height="240" alt="A run" src="https://github.com/user-attachments/assets/660f1922-38c4-4036-a0a2-4cfe83beb98b" />
  <img height="240" alt="Repos" src="https://github.com/user-attachments/assets/21d246fa-1762-4c18-a8cc-b7b7a9f78f95" />
</p>

## Pages

- **Cascades**: each cascade with its last and next run and the run in progress; Run starts it, and after a failed
  run Rerun from failed continues it from the failed step. Cascades with a `group` are under a collapsible heading.
- **Runs**: the history, filtered by cascade, 50 runs a page.
- **A run**: its steps with their status, summary and the end of restic's output, the live log, Cancel and Rerun
  from failed.
- **Repos**: each repo's state (ok, unreachable, wrong password...), which run holds it, restic's locks (stale
  ones marked). A repo opens with its snapshots; a snapshot opens as a file tree for [restoring](./restore).
- **Config** (only with `--config-edit`, see below).

Everything updates live through one event stream from the daemon. The header menu has Reload config, which rereads
the config files; while a reload has failed, a warning stays on screen.

## Editing the config

With `--config-edit` (`RESCADE_CONFIG_EDIT=1`) the Config page lists the config files (add, rename, delete) and
edits them in a YAML editor with completion and descriptions of keys, and with names of repos, sources and cascades
offered where a field refers to one. While you type, what does not fit the file format is marked at once, and the
daemon checks the unsaved changes (references, `${VAR}`, backends, cron) after a short pause.

Save (or Ctrl/Cmd+S) writes the file and reloads the config. A file with errors is saved all the same, and the config
loaded before stays in use: a change sometimes only fits together with a change in another file. Fix it before the
daemon restarts, or it will not start. A save over a file that changed on disk since it was opened is refused; Revert
rereads it.

::: danger It is off by default for a reason
With config editing on, anyone with the token can make the daemon run any command (a `run` step) as its user,
root in the Docker image, and read the daemon's environment through `${VAR}`. Without it the token only controls
cascades.
:::

In Docker, mount the config directory writable (without `:ro`) for this.

## Opening it from other machines

The daemon listens on `127.0.0.1` by default (in the Docker example the port is published on `127.0.0.1` too).
To reach it from elsewhere:

- put a reverse proxy with TLS in front of it, and set `RESCADE_PUBLIC_URL` to the address people open (for links
  in notifications);
- set `RESCADE_ALLOWED_HOSTS` to the names it is opened under, so that the daemon rejects requests with any other
  `Host` (a guard against DNS rebinding).

All data and control need the token in the `Authorization` header, which a browser never adds on its own. Without the
token the daemon serves only the static files of the interface, the health check and the API description.
