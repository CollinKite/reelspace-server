# Reelspace Server

Run a private request app alongside Plex. Members sign in with Plex, choose movies or individual seasons, see the storage cost and track delivery. Admins set allowances and decide whose requests can start automatically.

[Download the server](https://github.com/CollinKite/reelspace-server/releases/latest/download/reelspace-server.tar.gz) · [Release notes](https://github.com/CollinKite/reelspace-server/releases/latest) · [Install guide](https://reelspace.collinkite.com/download/) · [Help](https://reelspace.collinkite.com/support/) · [Privacy](https://reelspace.collinkite.com/privacy/)

![Discover in the fictional demo library, with a featured film and six posters](docs/preview.jpg)

## Before you start

Install on an always-on Linux host that can reach your media services. It can share a host with Plex. Reelspace runs as a separate web app. Plex manages playback and library sharing. Members need a browser, a Plex account and access to your private network.

| Requirement | What to check |
| --- | --- |
| Docker Engine and the [Compose plugin](https://docs.docker.com/compose/install/) | Run `docker compose version`. Use a recent version supporting `up --wait`. The initial build downloads dependencies. No local Node installation is required. |
| Persistent local storage | Compose creates a named volume for SQLite. Use a single web instance on local storage. |
| Plex Media Server | Use the numeric Plex account ID of the person who will administer Reelspace. Configure Plex sharing separately. |
| Radarr **and** Sonarr | Check both API keys, root folders, quality profiles, free space and a working download client. Test imports in both services first. |
| One catalog and delivery route | Choose Overseerr with default Radarr and Sonarr services, or direct Radarr and Sonarr with a TMDB read token. |
| Private HTTPS | Use a dedicated hostname and trusted certificate with a private proxy or [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve). Restrict network access to your members. |

This package includes the web app, server source, Docker setup and tests. Bring your own media services and credentials. Use media you have permission to acquire and share.

## 1. Download and verify

Run in a **new directory** on the server. For an existing installation, see [Backup and upgrades](#backup-and-upgrades).

```sh
mkdir reelspace-install && cd reelspace-install
base=https://github.com/CollinKite/reelspace-server/releases/latest/download
curl -fLO "$base/reelspace-server.tar.gz"
curl -fLO "$base/SHA256SUMS"
sha256sum -c SHA256SUMS && tar -xzf reelspace-server.tar.gz
cd reelspace-server
```

Stop if the checksum fails. Download both files again from the [same release](https://github.com/CollinKite/reelspace-server/releases). If you cloned the repository instead, continue from the clone.

## 2. Try the demo

Optional. It uses fictional records in memory, with no service credentials, persistent database or media mounts.

```sh
docker compose -f compose.demo.yaml up -d --build --wait
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) on the server. For a headless server, run this on your computer with your SSH destination, then open the same address on your computer.

```sh
ssh -N -L 8787:127.0.0.1:8787 user@host
```

In **People**, edit your demo owner account and enable **Auto-approve requests**. In **Discover**, request a movie that fits and select **Track**. Use **Finish import** to complete the simulation. Stop the demo before starting live mode on the same port.

```sh
docker compose -f compose.demo.yaml down
```

## 3. Connect your services

Create a private configuration on the server. Keep credentials out of screenshots, shared logs and Git.

```sh
umask 077
test -e .env || cp .env.example .env
chmod 600 .env
docker compose build web
```

If you need the numeric Plex account ID, run this in a private interactive terminal. Follow the temporary link, sign in to Plex as the intended owner, then copy the resulting `PLEX_OWNER_ID` line into `.env`. This helper uses an in-memory sign-in and leaves server settings unchanged.

```sh
docker compose run --rm --no-deps web node setup.cjs owner-id
```

Edit `.env` on the host and leave `ENABLE_REQUESTS=false` for now.

- Set `APP_ORIGIN` to your private HTTPS address, including any nonstandard port. Leave off the path, query and fragment. Set `SERVER_NAME` to a recognizable name. `REELSPACE_PORT` is the local host port, default 8787.
- Enter the owner’s numeric Plex account ID in `PLEX_OWNER_ID`. The machine identifier, email and Overseerr ID are different values. Optional `PLEX_SERVER_ID` enables player links where available.
- Fill `RADARR_URL`, `RADARR_KEY`, `SONARR_URL` and `SONARR_KEY`. Use base URLs reachable from the container. `127.0.0.1` inside Docker points at that container. `host.docker.internal` maps to the host gateway here. A service bound only to host loopback needs a private route. Keep manager APIs off the public internet.
- Choose a conservative `STORAGE_GB` budget, initial `OWNER_GB` share and `RESERVE_GB` physical safety margin. Use whole decimal GB. The owner’s share must fit. Later edits happen in **Server settings** and **People**. Allow for temporary downloads and upgrades. Request limits cannot enforce a filesystem quota.

### Choose one route

| Route | Configuration |
| --- | --- |
| **Overseerr** | Keep `REQUEST_PROVIDER=overseerr`. Set `OVERSEERR_URL` and `OVERSEERR_KEY`. Configure standard default servers in Overseerr with matching profile IDs, names and folders. Sync the owner into its user directory. |
| **Direct** | Set `REQUEST_PROVIDER=arr` and clear both `OVERSEERR_URL` and `OVERSEERR_KEY`. Supply `TMDB_READ_TOKEN` with a [TMDB API read token](https://developer.themoviedb.org/docs/authentication-application). Set `RADARR_PROFILE_ID`, `SONARR_PROFILE_ID`, `RADARR_ROOT_FOLDER` and `SONARR_ROOT_FOLDER` to the exact values reported by each service. |

The optional `PROFILE_RATES` setting adjusts estimated GB per hour by manager profile ID. The imported size replaces the estimate.

## 4. Check and start

```sh
docker compose config --quiet
docker compose run --rm --no-deps web node setup.cjs config
docker compose run --rm --no-deps web node setup.cjs check
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:8787/api/health
```

Stop at any failed check. `config` validates local settings. `check` reads queues, folders, profiles and discovery without sending requests. With Overseerr it also checks the owner directory. The health URL checks the app and database. Expect `"ok":true`. Substitute your port if changed. Avoid sharing unrestricted `docker compose config` output because it can include keys.

Point your private HTTPS proxy at `http://127.0.0.1:8787` on the host. Forward the whole site, preserving browser origin, request path, cookies and response headers. Overwrite untrusted forwarded address headers. For Tailscale, check existing listeners first. With Serve configured and HTTPS port 443 free, this example adds a private listener.

```sh
tailscale serve status
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

Confirm the HTTPS address matches `APP_ORIGIN`. Limit network access. Leave public tunnels and router forwarding off. After editing `.env`, apply changes with `docker compose up -d --force-recreate --wait web`.

## 5. Onboard the first member

1. Open your private Reelspace HTTPS address and select **Continue with Plex** using the owner account.
2. In **Server settings**, sync and check the profiles, capacity and reserve. To import the existing Plex catalog, see [Existing libraries](#existing-libraries).
3. In **People**, invite a member or approve a pending sign-in. Set their allowance and movie and TV profiles. Invitations reserve capacity. Verify Plex sharing and private network access separately.
4. Make a first request with delivery disabled. Review the estimated size, selections and remaining storage. Reservations work while live delivery is off.
5. When ready, set `ENABLE_REQUESTS=true` and run `docker compose up -d --force-recreate --wait web`. Review pending requests individually. To opt in a trusted member, enable **People → member → Auto-approve requests**. Pausing them resets the preference.

**Requests → Downloads** shows active transfers. Progress and ETA depend on manager data. Reelspace waits for measured files before showing **Done**. Plex may still need a scan. Check stalled or uncertain deliveries in the manager before retrying.

Two people can reserve different seasons with one compatible show profile. Overlapping movie or season requests cannot both reserve space. Targeted searches for removed files still need admin review.

## Existing libraries

The optional reader supports a local Plex database and two media roots on **one filesystem**. The reader runs as UID/GID 1000, with read-only mounts and no host port. Give it read and traversal access only where needed. Avoid mounting a whole home directory.

1. Uncomment `COMPOSE_FILE=compose.yaml:compose.plex.yaml`, `PLEX_DATABASE_DIR`, `PLEX_MOVIE_DIR` and `PLEX_TV_DIR` in `.env`. Use the directory containing `com.plexapp.plugins.library.db`. Absolute media paths must match the paths recorded in Plex. Check container path mappings before proceeding.
2. Optionally enable `AUTO_STORAGE=true` to size the pool from measured capacity after the reserve. Run `docker compose config --quiet` and `docker compose up -d --build --wait`.
3. Sync in **Server settings**. Verify counts, sizes and free space. Existing media starts shared. Assign files only when you know whose allowance to charge.
4. Tell members that admins can review Plex playback history and saved progress with inventory enabled. **Move to shared** changes who pays and keeps the file. Reelspace has no automatic deletion job.

For external removals, review monitoring in the manager to avoid a new download. Let Plex and both managers rescan, then sync. Missing or conflicting evidence can hold the charge until healthy scans confirm the change. A removal record supports a later request but cannot restore a file.

## Catalog details and artwork

Version 1.0.1 checks saved titles, requests, archived records and library artwork at startup and periodically. A catalog lookup is valid for 60 days. A library scan or request edit does not reset its age. An unverified title may temporarily show a number while the catalog is unreachable. Sync to fetch a fresh description when the service returns. Your choice, season claims, approval state and storage balances stay intact.

New portable backups exclude cached catalog fields and artwork links. The updated server also checks restored copies before serving them. Backups made before this upgrade may still hold old responses. Review your backup retention policy and replace old copies with verified exports before the provider’s retention window ends. Check other services independently. See the [TMDB API terms](https://www.themoviedb.org/api-terms-of-use).

## Backup and upgrades

Make an online backup and save a copy outside the project. The copy removes sessions, outstanding invitations, sign-in challenges and rate limits. It retains private account and library data.

```sh
umask 077
save="../reelspace-backup-$(date +%Y%m%d-%H%M%S)"
mkdir "$save"
snapshot=$(docker compose exec -T web node scripts/backup.mjs)
docker compose cp "web:$snapshot" "$save/reelspace.sqlite"
```

Protect `.env` separately. Back up Plex, media and manager settings independently.

For updates, verify the next archive in a **fresh directory**. Keep the old folder and backup. Stop the old project with `docker compose down`. Never add `-v` to the live command. Copy the protected `.env` to the new directory. Keep the same Compose project name so the named volume stays attached. Read the release notes, build, rerun setup checks, start with `docker compose up -d --build --wait`, and verify account and library counts.

For rollback, stop the new release and use the previous compatible version. If you need to roll data back, preserve the current database, WAL and SHM files together first. Put a verified backup in a separate empty volume at `/data/reelspace.sqlite` with UID 1000 and mode 600. Keep older WAL and SHM files away from the restored copy. Verify the restored data before switching back. Everyone will need to sign in again.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Demo won’t open | Use exactly `127.0.0.1` and the selected port on the host, or use an SSH tunnel. Stop the demo before starting live mode. |
| Plex returns to the wrong page | Match `APP_ORIGIN` to the full private address. Check DNS, HTTPS, proxy headers and network access. |
| Waiting for access | Confirm the numeric owner ID. Other accounts need an admin grant or an invitation matching their verified Plex email. |
| Service check fails | Check routing from Docker, API keys, profile IDs, default server, folders, free space and permissions. |
| No percentage | Inspect the manager queue for unknown sizes, pauses, blocked imports or partial seasons. |
| Request held | Review quota, shared pool, reserve, existing claims, import status and `ENABLE_REQUESTS`. |
| Inventory missing | Verify read permissions, database directory and media path mappings on one filesystem. Leave the optional reader disabled if your layout is unsupported. |

For help, use [Reelspace support](https://reelspace.collinkite.com/support/). Share only the version, symptom and redacted steps. Keep account details, tokens, viewing records, private URLs and databases out of public issues.

## Development

Use Node.js 24.14 or later with npm. Run `npm ci`, `npm run check`, `npm test` and `npm run build`. Start the disconnected development app on loopback with `npm run dev`. Keep production credentials and databases separate from tests. The browser suite uses isolated fixtures and requires Chrome or Playwright WebKit.

Reelspace is independent of Plex, Overseerr, Radarr and Sonarr. This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability data is provided by [JustWatch](https://www.justwatch.com/us).
