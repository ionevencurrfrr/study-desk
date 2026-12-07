# ClassAmigo deployment runbook (VPS, Docker + existing Traefik)

Two **independent** stacks from one codebase:

| Stack (compose project) | Branch | Host | Container | Network | Volume | Loopback port |
| --- | --- | --- | --- | --- | --- | --- |
| `classamigo` | `v2` | `classamigo.com` (+ `www` → apex 301) | `classamigo-app` | `classamigo_net` | `classamigo_data` | `127.0.0.1:4281` |
| `classamigo-rdhs` | `rdhs` | `rdhs.classamigo.com` | `classamigo-rdhs-app` | `classamigo_rdhs_net` | `classamigo_rdhs_data` | `127.0.0.1:4282` |

Each stack has its own SQLite database (`/app/data/community.sqlite` in its own volume), accounts, secrets and push keys. Nothing is shared with `hermes*`, `gslw-app`/`gslw_net`/`gslw_app_data` or `traefik-traefik-1`/`traefik-letsencrypt`. No stack binds 80, 443 or 8080.

> **Status:** these files were written and statically reviewed without a Docker daemon. The image has not been built and the stacks have not been started anywhere. Treat the first run below as the real verification.

## How traffic reaches the app (and why)

The host Traefik (`traefik-traefik-1`) runs with `network_mode: host`, the Docker provider with `exposedByDefault=false`, entrypoints `web`/`websecure` (global `web → websecure` redirect) and a certresolver named **`letsencrypt`** (HTTP challenge on `web`). We use the **Docker-label** route — the same pattern as the existing gslw app:

- `traefik.enable=true` (required because exposedByDefault is false)
- `traefik.docker.network=<stack network>` so Traefik picks the container IP on that bridge (a host-network Traefik can reach bridge IPs directly)
- router `Host(...)`, `entrypoints=websecure`, `tls=true`, `tls.certresolver=letsencrypt`
- explicit `loadbalancer.server.port=3000` (the container port)

No file-provider config is needed, so the shared Traefik config is never edited. The `127.0.0.1:428x` publish is only a fallback for health checks / emergency access from the host shell; it is not reachable from the internet.

## Prerequisites (once)

1. DNS A/AAAA records → the VPS for `classamigo.com`, `www.classamigo.com`, `rdhs.classamigo.com`. Port 80 must reach Traefik for the HTTP challenge.
2. The `v2` and `rdhs` branches are pushed to GitHub (they currently exist only locally in the build workspace).
3. Logged in as `classamigo` (docker group, **no sudo needed** for anything below). Disk: the image is ~250–350 MB; keep ≥2 GB free.
4. Docker Compose v2.24+ (`docker compose version`) — the compose files use `env_file` with `required:`.

## First deployment

```sh
# As classamigo
mkdir -p /opt/classamigo && cd /opt/classamigo
git clone git@github-classamigo:ionevencurrfrr/study-desk.git app
cd app && git checkout v2
# Second checkout for the River Dell stack (shares the same .git objects)
git worktree add /opt/classamigo/app-rdhs rdhs

# Secrets live only on the server, mode 600
cp deploy/classamigo/.env.example deploy/classamigo/.env && chmod 600 deploy/classamigo/.env
cp /opt/classamigo/app-rdhs/deploy/classamigo-rdhs/.env.example /opt/classamigo/app-rdhs/deploy/classamigo-rdhs/.env
chmod 600 /opt/classamigo/app-rdhs/deploy/classamigo-rdhs/.env
# Edit both .env files (REGISTRATION_OPEN stays false until review; VAPID optional)

# Sanity-check the rendered config before starting
cd /opt/classamigo/app
docker compose -f deploy/classamigo/compose.yaml config >/dev/null && echo classamigo-config-ok
cd /opt/classamigo/app-rdhs
docker compose -f deploy/classamigo-rdhs/compose.yaml config >/dev/null && echo rdhs-config-ok

# Build + start
cd /opt/classamigo/app      && docker compose -f deploy/classamigo/compose.yaml up -d --build
cd /opt/classamigo/app-rdhs && docker compose -f deploy/classamigo-rdhs/compose.yaml up -d --build
```

### Verify

```sh
docker ps --filter name=classamigo --format '{{.Names}}\t{{.Status}}'          # both "healthy"
curl -fsS -H 'Host: classamigo.com'      http://127.0.0.1:4281/api/health
curl -fsS -H 'Host: rdhs.classamigo.com' http://127.0.0.1:4282/api/health
curl -fsS -H 'Host: rdhs.classamigo.com' http://127.0.0.1:4282/api/config | grep -o '"id":"river-dell"'
curl -sI https://www.classamigo.com/ | grep -i '^location: https://classamigo.com/'
curl -fsS https://classamigo.com/api/health && curl -fsS https://rdhs.classamigo.com/api/health
docker logs --tail 50 classamigo-app
```

If HTTPS fails: `docker logs traefik-traefik-1 2>&1 | grep -i classamigo` (router/cert errors) and confirm DNS resolves to this host.

### Create the first school administrator (per stack)

The password is read from the TTY (hidden); never pass it as a flag or paste it into chat.

```sh
docker exec -it classamigo-app      node server/admin.mjs --db /app/data/community.sqlite --username site.admin --display-name "Site Admin" --campus rdhs
docker exec -it classamigo-rdhs-app node server/admin.mjs --db /app/data/community.sqlite --username rd.admin   --display-name "Site Admin" --campus rdhs
```

Store the printed one-time recovery code offline.

## Update (deploy a new version)

```sh
cd /opt/classamigo/app            # or /opt/classamigo/app-rdhs for the rdhs stack
STACK=deploy/classamigo/compose.yaml; IMG=classamigo-app      # rdhs: deploy/classamigo-rdhs/compose.yaml / classamigo-rdhs-app
./deploy/backup.sh classamigo                                  # rdhs: ./deploy/backup.sh classamigo-rdhs
docker tag $IMG:local $IMG:prev 2>/dev/null || true            # keep the running image for rollback
git rev-parse --short HEAD > /opt/classamigo/$IMG.prev-commit
git pull --ff-only
docker compose -f $STACK up -d --build
docker ps --filter name=$IMG --format '{{.Status}}'           # wait for (healthy)
docker image prune -f                                          # drop dangling layers only
```

## Backup

`deploy/backup.sh <stack>` makes a **consistent** online copy with SQLite `VACUUM INTO` (safe with WAL; never copy the live `.sqlite` file directly), copies it to `/opt/classamigo/backups/<stack>/`, and keeps the newest 14.

```sh
/opt/classamigo/app/deploy/backup.sh classamigo
/opt/classamigo/app/deploy/backup.sh classamigo-rdhs
ls -lh /opt/classamigo/backups/*/
```

Optional nightly cron for `classamigo` (user crontab, no sudo): `crontab -e` →

```
17 3 * * * /opt/classamigo/app/deploy/backup.sh classamigo >> /opt/classamigo/backups/backup.log 2>&1
27 3 * * * /opt/classamigo/app/deploy/backup.sh classamigo-rdhs >> /opt/classamigo/backups/backup.log 2>&1
```

Copy backups off the server periodically; they contain account data (password hashes, messages). Keep them private (`chmod 700 /opt/classamigo/backups`).

## Restore

Restores replace the whole database for that stack. Take a fresh backup first.

```sh
STACK=classamigo; CONTAINER=classamigo-app; VOLUME=classamigo_data; IMG=classamigo-app:local
# rdhs: STACK=classamigo-rdhs; CONTAINER=classamigo-rdhs-app; VOLUME=classamigo_rdhs_data; IMG=classamigo-rdhs-app:local
FILE=/opt/classamigo/backups/$STACK/community-YYYYMMDD-HHMMSS.sqlite

/opt/classamigo/app/deploy/backup.sh $STACK          # safety copy of the current state
docker stop $CONTAINER
docker run --rm --user 0 --entrypoint sh \
  -v $VOLUME:/data -v "$FILE":/restore.sqlite:ro $IMG \
  -c 'cp /restore.sqlite /data/community.sqlite && rm -f /data/community.sqlite-wal /data/community.sqlite-shm && chown node:node /data/community.sqlite && chmod 600 /data/community.sqlite'
docker start $CONTAINER
curl -fsS -H "Host: $( [ $STACK = classamigo ] && echo classamigo.com || echo rdhs.classamigo.com )" \
  http://127.0.0.1:$( [ $STACK = classamigo ] && echo 4281 || echo 4282 )/api/health
```

Restore-test a backup into a scratch volume now and then (`docker volume create classamigo_restore_test`, same `docker run` with that volume, then `docker volume rm classamigo_restore_test`).

## Rollback

Fast (previous image, no rebuild):

```sh
IMG=classamigo-app; STACK=deploy/classamigo/compose.yaml      # rdhs: classamigo-rdhs-app / deploy/classamigo-rdhs/compose.yaml
docker tag $IMG:prev $IMG:local
docker compose -f $STACK up -d --no-build
git checkout "$(cat /opt/classamigo/$IMG.prev-commit)"         # keep the checkout in sync with the running code
```

If the new version changed data in an incompatible way, also restore the backup taken just before the update (see Restore). Return the checkout to the branch afterwards with `git checkout v2` (or `rdhs`).

## Stop / remove

```sh
docker compose -f deploy/classamigo/compose.yaml down          # keeps the data volume
# Deleting data is irreversible — back up first:
# docker volume rm classamigo_data
```

## Notes and limits

- Production defaults: `NODE_ENV=production`, secure cookies, explicit `ALLOWED_HOSTS` (requests for other Host headers get 403), registration closed unless `REGISTRATION_OPEN=true` in that stack's `.env`.
- Containers run as the unprivileged `node` user with a read-only root filesystem, all capabilities dropped, `no-new-privileges`, 512 MB memory and 1 CPU each.
- The app logs client IPs as seen by the container (Traefik's address); it does not trust `X-Forwarded-For`.
- Push notifications stay off until VAPID keys are set; real-device delivery has not been verified.
- Launching to real students still needs the privacy/security/school review described in the README.
