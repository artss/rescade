# Where `pnpm test:pg` runs the tests: Node with the PostgreSQL clients 17 and 19 from apt.postgresql.org (17 for
# "server newer than the client"). Debian, like the machine the repo's node_modules come from (glibc native modules).
FROM node:26-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-17 postgresql-client-19 \
 && rm -rf /var/lib/apt/lists/*
