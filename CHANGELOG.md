# Reelspace Server releases

## 1.0.1

- Refresh catalog details and artwork on a 60-day schedule. When the catalog is offline, requests, saved choices, ownership and storage balances stay intact.
- Fetch posters without persistent browser caching. Keep local artwork available in the demo.
- Exclude cached catalog fields from new portable backups. Restored servers can refresh missing details from your catalog.

## 1.0.0

First public server release. Runs beside Plex on a Linux Docker host and serves a mobile web app.

- Sign in with Plex and approve members individually. Grant a storage allowance and matching movie and TV quality profiles.
- Request movies and individual seasons. Overlapping requests share availability without charging a second member.
- Follow each request through approval, download, import and verification. Progress and time estimates depend on the manager queue.
- Enable auto-approval for selected members. New requests still pass the profile, duplicate, quota and free space checks.
- Optionally read existing Plex libraries, playback activity and disk capacity from a local read-only inventory service. Review storage without an automatic deletion policy.
- Use a separate in-memory demo and a read-only setup check before enabling delivery.

See the [installation guide](README.md). This download contains the web app, server source and Docker configuration. Bring your own Plex, Radarr, Sonarr and catalog provider.
