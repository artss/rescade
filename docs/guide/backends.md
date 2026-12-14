# restic backends

rescade knows nothing about protocols: whatever restic needs is set in the repo with four fields.

| Field | How restic gets it |
| --- | --- |
| `path` | `RESTIC_REPOSITORY` (`RESTIC_FROM_REPOSITORY` for the source of `copy` and `from`) |
| `password` | `RESTIC_PASSWORD` (`RESTIC_FROM_PASSWORD`) |
| `env` | environment variables of the restic process, on top of the daemon's environment |
| `options` | `-o key=value` |

Secrets are not written into the YAML. Values come from the daemon's environment through `${VAR}`, and files (ssh
keys, service account JSON, certificates) are given by their paths. With systemd the environment is easiest to set
like this:

```ini
[Service]
EnvironmentFile=/etc/rescade/rescade.env    # chmod 600, owned by root
```

The variables rescade sets itself (`RESTIC_REPOSITORY*`, `RESTIC_PASSWORD*` and their `FROM_` variants) are not
allowed in a repo's `env`, and they are not passed on from the daemon's environment.

## By backend

The options are checked against `restic options` of restic 0.19.1. Every backend has `<backend>.connections`.

### local

`path: /srv/restic/system`. No authentication: access is decided by the permissions on the directory. A directory
name with a colon needs the prefix: `local:backups:2024`. Options: `local.connections`.

### sftp

`sftp:user@host:/abs/path`, `sftp:host:relative/path`, `sftp://user@[::1]:2222//abs/path`, `sftp:alias:/path`
(an alias from `~/.ssh/config`).

Authentication is by a key without a passphrase only: restic runs `ssh`, and nobody is there to type a password.
The key is set either:

- in `~/.ssh/config` of the user the daemon runs as (usually root: `/root/.ssh/config`):
  `Host i1.backups.lan` with `IdentityFile /etc/rescade/ssh/id_ed25519`, `User`, `Port`, `ServerAliveInterval`;
- or with a repo option: `options: { sftp.args: "-i /etc/rescade/ssh/id_ed25519 -o BatchMode=yes" }`.

restic runs ssh without a terminal, so nobody can confirm an unknown host key: ssh refuses
(`Host key verification failed.`), and restic itself only says `unexpected EOF`. rescade adds ssh's line to the
reason of the failure, with a hint.

- **In the Docker image** this is taken care of (`/etc/ssh/ssh_config.d/rescade.conf`): with
  `StrictHostKeyChecking accept-new` a host key is accepted on the first connection and written to
  `/var/lib/rescade/known_hosts` (the data volume, so it survives recreating the container). If the key changes
  later, ssh refuses; keys from `~/.ssh/known_hosts` count too. There is no need to prepare `known_hosts`: a key
  (and a `config`, if needed) in `/root/.ssh` is enough, and it can be mounted read-only.
  Mounted files keep their owner and mode from the host, while ssh in the container runs as root: it rejects a
  `config` owned by someone else (`Bad owner or permissions on /root/.ssh/config`) and ignores a root key readable
  by others (`UNPROTECTED PRIVATE KEY FILE`). Hence `sudo chown root:root ssh/* && sudo chmod 600 ssh/*`.
  A `~/.ssh/config` of your own with `StrictHostKeyChecking` or `UserKnownHostsFile` takes precedence.
- **Without Docker** the host must already be in `known_hosts` of the daemon's user:
  `ssh-keyscan -H i1.backups.lan >> ~/.ssh/known_hosts` (check the fingerprint), or connect by hand once.
  Or set the same `StrictHostKeyChecking accept-new` in its `~/.ssh/config`.

The backend has no environment variables. Options: `sftp.command` (a whole command of your own), `sftp.args`.

### rest (rest-server)

`rest:https://host:8000/`, `rest:https://user:pass@host:8000/repo/`, `rest:http+unix:///run/rest.sock:/repo/`.

HTTP basic login and password: in the URL (`rest:https://backup:${REST_PASSWORD}@host:8000/repo/`) or through
`RESTIC_REST_USERNAME` / `RESTIC_REST_PASSWORD` in `env`. The URL is better: there they belong to one repo (see
[copy](#copy-and-from-one-restic-for-two-repos) below). `GET /api/repos` shows a password from the URL as `***`.

TLS: `RESTIC_CACERT` (your own CA or a self-signed certificate; the system CAs are not used then),
`RESTIC_TLS_CLIENT_CERT` (a client certificate and its key in one PEM file).

### s3 (AWS, MinIO, Wasabi, Alibaba OSS, other S3-compatible)

`s3:s3.eu-central-1.amazonaws.com/bucket/path`, `s3:https://minio.lan:9000/bucket`.

- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` for temporary keys;
- `AWS_DEFAULT_REGION` or the option `s3.region` (`us-east-1` by default outside AWS);
- `AWS_PROFILE` with `AWS_SHARED_CREDENTIALS_FILE`: a profile from a credentials file;
- without keys restic tries the instance's IAM role (EC2/ECS).

Options: `s3.region`, `s3.bucket-lookup` (`auto|dns|path`; MinIO usually `path`, OSS `dns`), `s3.storage-class`,
`s3.list-objects-v1`, `s3.retries`, `s3.unsafe-anonymous-auth`, `s3.enable-restore` and `s3.restore-*` (Glacier).

### swift (OpenStack)

`swift:container:/path`. The variables are those of an OpenStack RC file, by the way of signing in:

- Keystone v1: `ST_AUTH`, `ST_USER`, `ST_KEY`;
- v2: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME`, `OS_PASSWORD`, `OS_TENANT_ID`, `OS_TENANT_NAME`;
- v3: `OS_AUTH_URL`, `OS_REGION_NAME`, `OS_USERNAME` or `OS_USER_ID`, `OS_PASSWORD`, `OS_USER_DOMAIN_NAME`
  or `OS_USER_DOMAIN_ID`, `OS_PROJECT_NAME`, `OS_PROJECT_DOMAIN_NAME` or `OS_PROJECT_DOMAIN_ID`, `OS_TRUST_ID`;
- application credential: `OS_AUTH_URL`, `OS_APPLICATION_CREDENTIAL_ID` with `OS_APPLICATION_CREDENTIAL_SECRET`
  (or `OS_USERNAME`, `OS_USER_DOMAIN_NAME`, `OS_APPLICATION_CREDENTIAL_NAME` with the secret);
- a ready token: `OS_STORAGE_URL`, `OS_AUTH_TOKEN`.

Also `SWIFT_DEFAULT_CONTAINER_POLICY`. Options: `swift.connections`.

### b2 (Backblaze)

`b2:bucket:path`. `B2_ACCOUNT_ID` (the keyID) and `B2_ACCOUNT_KEY` (the applicationKey); the key need not be the
master key, but it needs read and write access. Options: `b2.connections`. restic's documentation recommends going
to B2 through its S3 API (the `s3` backend): the native one handles errors worse.

### azure (Blob Storage)

`azure:container:/path`. `AZURE_ACCOUNT_NAME` and one of:

- `AZURE_ACCOUNT_KEY`;
- `AZURE_ACCOUNT_SAS` (a SAS token);
- nothing: then the standard Azure chain (managed identity, workload identity, service principal variables
  `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_CLIENT_SECRET`), and with `AZURE_FORCE_CLI_CREDENTIAL=true` the
  login of `az login`. The Storage Blob Data Contributor role is needed.

`AZURE_ENDPOINT_SUFFIX` for clouds outside the public Azure. Options: `azure.access-tier` (`Hot|Cool|Cold`).

### gs (Google Cloud Storage)

`gs:bucket:/path`. `GOOGLE_PROJECT_ID` and one of:

- `GOOGLE_APPLICATION_CREDENTIALS`: the path to the JSON key of a service account (a file with mode 600);
- nothing: the service account of the GCE instance;
- `GOOGLE_ACCESS_TOKEN`: a short-lived token (it takes precedence over the others and needs the
  `devstorage.read_write` scope). Not for schedules: it expires.

Options: `gs.region` (where to create the bucket, `us` by default).

### rclone (anything rclone can reach)

`rclone:remote:path`. restic runs `rclone serve restic --stdio`, and authentication is entirely rclone's:

- a remote in `rclone.conf`; its path in `RCLONE_CONFIG` in `env` (otherwise `~/.config/rclone/rclone.conf` of the
  daemon's user), the password of an encrypted config in `RCLONE_CONFIG_PASS`;
- or a whole remote from variables, without a file: `RCLONE_CONFIG_<REMOTE>_TYPE`, `RCLONE_CONFIG_<REMOTE>_<KEY>`
  (the remote's name in upper case). This way each repo has a remote with keys of its own.

Options: `rclone.program` (`ssh user@host rclone` works), `rclone.args`, `rclone.timeout`. `RCLONE_VERBOSE` for
debugging, `RCLONE_BWLIMIT` to limit the bandwidth.

rclone is not in the Docker image.

## copy and `from`: one restic for two repos

`copy` and `init --from-repo` run a single restic process. Only the address and the password have separate
variables for the source (`RESTIC_FROM_*`); backend keys and `-o` options are shared by both repos. rescade puts the
source's `env` into the environment and the target's `env` on top of it, so on equal names the target wins.

The other steps (`backup`, `retain`, `prune`, `check`) run restic on one repo, so any number of repos on one backend
with different keys do not get in each other's way. The limit concerns only `copy`/`from` pairs:

- repos on different backends (local → s3, sftp → b2) do not interfere;
- two repos on one backend with the same keys (one bucket, different paths) work;
- two repos on one backend with different keys cannot be copied between directly.

Ways around the last case, best first:

1. Copy into both from a repo on another backend: not a chain `s3-a → s3-b`, but a star `local → s3-a`,
   `local → s3-b`, with `from: system-local` on both. Reading from a local repo is faster than from a cloud, too.
2. For rest, the login in the URL; for sftp, a `Host` in `~/.ssh/config` with its own `IdentityFile`: these
   settings belong to one repo.
3. rclone with a remote per account: `RCLONE_CONFIG_<A>_*` and `RCLONE_CONFIG_<B>_*` do not overlap. Moving one side
   of the pair to rclone is enough. The repository format does not depend on the backend, so a repo created through
   `s3:` opens through `rclone:` with the same bucket and path.

```yaml
repos:
  system-s3-a:
    path: s3:s3.eu-central-1.amazonaws.com/bucket-a/system
    password: ${SYSTEM_S3_A_PASSWORD}
    env:
      AWS_ACCESS_KEY_ID: ${S3_A_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${S3_A_SECRET}
  system-s3-b:
    # another account: through rclone, so that its keys do not collide with the source's AWS_*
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

## What `validate` checks

- A `path` with a prefix restic does not know (`i1.lan:backups` without `sftp:`, `S3:bucket`) is an error: restic
  0.19 rejects it too (`invalid backend`), but only when a step runs. For a directory with a colon use `local:`.
- An option of another backend (`s3.region` on an sftp repo) is an error: restic silently ignores it. An option
  without a namespace or with an unknown one is an error. An unknown name in the repo's own namespace (`sftp.argz`)
  is a warning: restic rejects it, but newer versions may add options.
- `RESTIC_REPOSITORY*` / `RESTIC_PASSWORD*` in `env` is an error.
- In a `copy` or `from` pair: the same name in `env` or `options` with different values on one backend is an error,
  on different backends (only `env`) a warning; a setting given on only one repo of a pair on one backend is a
  warning (it acts on the other repo too).

Whether the files at the paths in `env` and `options` exist is not checked: a config may be validated on another
machine.

## Not supported yet

- A repo password from a file (`RESTIC_PASSWORD_FILE`), as systemd `LoadCredential=` and Docker secrets provide
  them. For now secrets come only from the daemon's environment.
- A password from a command (`RESTIC_PASSWORD_COMMAND`, for example from `pass` or Vault), for the same reason.
