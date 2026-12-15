# rescade: the daemon (entrypoint), the CLI, the web UI, restic, shoutrrr (notifications) and the PostgreSQL client
# (postgres sources) in one image.

# the build gives plain JS (no native modules), so it runs on the build machine's platform, not emulated
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
# Node 26 no longer bundles corepack; it installs the pnpm from packageManager
RUN npm install -g corepack@0.36.0 && corepack enable
WORKDIR /src
# manifests first: the install layer is reused while only sources change
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/daemon/package.json packages/daemon/
COPY packages/cli/package.json packages/cli/
COPY packages/web/package.json packages/web/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.base.json ./
COPY packages packages
COPY scripts scripts
# the version comes from CI (the next git tag); local builds stay 0.0.0-dev
ARG VERSION
RUN if [ -n "$VERSION" ]; then node scripts/version.mjs set "$VERSION"; fi \
 && pnpm build \
 && pnpm --filter @rescade/daemon deploy --prod /out/daemon \
 && pnpm --filter @rescade/cli deploy --prod /out/cli

# restic from its release, checked against the published sums (distribution packages can be older than 0.17)
FROM --platform=$BUILDPLATFORM alpine:3.22 AS restic
ARG RESTIC_VERSION=0.20.0
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) sum=0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7 ;; \
      arm64) sum=1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef ;; \
      *) echo "no restic checksum for $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && wget -qO /tmp/restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${TARGETARCH}.bz2" \
 && echo "$sum  /tmp/restic.bz2" | sha256sum -c - \
 && bunzip2 /tmp/restic.bz2 \
 && install -m 755 /tmp/restic /usr/local/bin/restic \
 && wget -qO /tmp/restic-LICENSE "https://raw.githubusercontent.com/restic/restic/v${RESTIC_VERSION}/LICENSE"

# shoutrrr sends the notifications; the maintained fork (containrrr/shoutrrr has had no release since 0.8.0)
FROM --platform=$BUILDPLATFORM alpine:3.22 AS shoutrrr
ARG SHOUTRRR_VERSION=0.26.0
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) arch=amd64; sum=6e521065e044dedf7db74fb6e78013efe611365b446fe1066ad365402402d60c ;; \
      arm64) arch=arm64v8; sum=5c55e544b81c2905a9df1323d8a0523e5876c5db82786866bda764c353c9f094 ;; \
      *) echo "no shoutrrr checksum for $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && wget -qO /tmp/shoutrrr.tar.gz "https://github.com/nicholas-fedor/shoutrrr/releases/download/v${SHOUTRRR_VERSION}/shoutrrr_linux_${arch}_${SHOUTRRR_VERSION}.tar.gz" \
 && echo "$sum  /tmp/shoutrrr.tar.gz" | sha256sum -c - \
 && mkdir /tmp/shoutrrr && tar xzf /tmp/shoutrrr.tar.gz -C /tmp/shoutrrr \
 && install -m 755 /tmp/shoutrrr/shoutrrr /usr/local/bin/shoutrrr \
 && wget -qO /tmp/shoutrrr-LICENSE "https://raw.githubusercontent.com/nicholas-fedor/shoutrrr/v${SHOUTRRR_VERSION}/LICENSE.md"

# the PostgreSQL license, for the client below (the Alpine package does not carry it)
FROM --platform=$BUILDPLATFORM alpine:3.22 AS pglicense
ARG PG_MAJOR=19
RUN wget -qO /tmp/postgresql-COPYRIGHT "https://raw.githubusercontent.com/postgres/postgres/REL_${PG_MAJOR}_STABLE/COPYRIGHT"

FROM node:26-alpine
# tini reaps orphaned grandchildren of steps; openssh-client for sftp; tzdata for cascade time zones;
# the PostgreSQL client of the latest major version dumps postgres sources (pg_dump reads older servers, not newer)
ARG PG_MAJOR=19
RUN apk add --no-cache tini openssh-client ca-certificates tzdata "postgresql${PG_MAJOR}-client"
COPY --from=restic /usr/local/bin/restic /usr/local/bin/restic
# restic's BSD-2-Clause, shoutrrr's MIT and the PostgreSQL License ask for their licenses next to the binaries;
# ours ships with NOTICE
COPY --from=restic /tmp/restic-LICENSE /usr/share/licenses/restic/LICENSE
COPY --from=shoutrrr /usr/local/bin/shoutrrr /usr/local/bin/shoutrrr
COPY --from=shoutrrr /tmp/shoutrrr-LICENSE /usr/share/licenses/shoutrrr/LICENSE
COPY --from=pglicense /tmp/postgresql-COPYRIGHT /usr/share/licenses/postgresql/COPYRIGHT
COPY LICENSE NOTICE /usr/share/licenses/rescade/
COPY --from=build /out/daemon /opt/rescade/daemon
COPY --from=build /out/cli /opt/rescade/cli
# tsc does not set the exec bit on dist/*.js, so both get a wrapper
RUN printf '#!/bin/sh\nexec node /opt/rescade/daemon/dist/index.js "$@"\n' \
      > /usr/local/bin/rescaded \
 && printf '#!/bin/sh\nexec node /opt/rescade/cli/dist/index.js "$@"\n' > /usr/local/bin/rescade \
 && chmod +x /usr/local/bin/rescaded /usr/local/bin/rescade \
 && mkdir -p /etc/rescade/config /var/lib/rescade
# restic runs ssh without a terminal, so nobody can confirm an unknown host key: the first one is remembered
# (a changed key still fails), in the data volume so that recreating the container does not forget it;
# a ~/.ssh/config of its own takes precedence
RUN printf '%s\n' 'Host *' '    StrictHostKeyChecking accept-new' \
      '    UserKnownHostsFile /var/lib/rescade/known_hosts ~/.ssh/known_hosts' > /etc/ssh/ssh_config.d/rescade.conf

ENV RESCADE_ADDR=0.0.0.0:8765 \
    RESCADE_URL=http://127.0.0.1:8765 \
    RESCADE_CONFIG_DIR=/etc/rescade/config \
    RESCADE_DATA_DIR=/var/lib/rescade \
    RESCADE_TOKEN_FILE=/run/secrets/rescade_token \
    RESTIC_CACHE_DIR=/var/lib/rescade/cache
VOLUME /var/lib/rescade
EXPOSE 8765
# the warm-up checks every repo before the API listens; an unreachable one can take RESCADE_REPO_CHECK_TIMEOUT
HEALTHCHECK --interval=30s --timeout=5s --start-period=5m \
  CMD wget -qO /dev/null http://127.0.0.1:8765/api/health || exit 1
ENTRYPOINT ["/sbin/tini", "--", "rescaded"]
