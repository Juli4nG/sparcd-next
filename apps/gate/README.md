# Gate

A small SigV4 access proxy for object storage that has one key for a whole
project. Each person signs in with their own login and password, and reaches
only their own bucket `sparcd-next-<code>` plus the readable part of
`sparcd-next-settings`. Into another person's bucket it lets through a helper's
tags file for a live share and, with lab tagging on for someone who uploads,
the reads and the tags file that takes. A person given areas or sites gets the
same, filtered to the uploads there and the photos taken in the dates they were
given, and a login that can't upload gets only that, a Tagger its tags file
and its own `tagger-keys.json` too; an admin may read every person's bucket
and tag anyone's uploads.
A lab may keep share links to its admins. The gate checks each request's
signature against the person's password, checks it against the rules, and
signs it again with the project key, which never leaves the process.

The contract is [`docs/next/GATE.md`](../../docs/next/GATE.md); the bucket
layout is [`docs/next/FORMAT.md`](../../docs/next/FORMAT.md).

| file | what |
| --- | --- |
| `server.mjs` | the HTTP server: verify, decide, re-sign, stream back |
| `sigv4.mjs` | signature verification, header and presigned |
| `namespace.mjs` | bucket guard, path parsing, response bucket checks |
| `rules.mjs` | request → S3 operation, and the access table |
| `dropbox.mjs` | tags back from a share, and the limits on any tags file |
| `labtagging.mjs` | lab tagging, area access, an admin's reads of other people's buckets, and who may make share links |
| `admin.mjs` | the `/-/` endpoints, the admin ones included |
| `settings.mjs` | checking and storing the lab's settings files |
| `csv.mjs` | CSV rows in and out |
| `listing.mjs` | settings-bucket listings of only what the caller may read, with `access/` stepped over |
| `people.mjs` | people records and the registry that changes them, passwords |
| `upstream.mjs` | the one upstream client |
| `cli.mjs` | lab admin commands |
| `backup.mjs` | hourly copies of tables, tags and settings, and putting them back |
| `backup-file.mjs` | the encrypted file a copy leaves the server in, and checking how the backups stand |
| `video-times.mjs` | correcting the stored times of videos whose camera writes UTC, and undoing that |

## Configuration

Environment variables, kept in a 0600 file:

| variable | default | |
| --- | --- | --- |
| `UPSTREAM` | | `https://<object store host>:<port>` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | | the project key |
| `ACCESS_MASTER_KEY` | | 32 bytes, base64: `openssl rand -base64 32` |
| `ALLOWED_HOSTS` | | the Host clients sign, e.g. `server.example.org` |
| `S3_REGION` | `us-east-1` | |
| `SETTINGS_BUCKET` | `sparcd-next-settings` | |
| `BUCKET_ALLOW` | `sparcd-next-*` | nothing outside it is ever touched |
| `PORT` | `8787` | always bound to 127.0.0.1 |
| `MAX_BODY_BYTES` | 256 MiB | one request body |
| `MAX_BUFFERED_BYTES` | 512 MiB | all bodies in flight; per person a quarter, or one whole body if that is more |
| `TABLE_CACHE_BYTES` | 192 MiB | owners' tables kept for lab tagging and area access; the least recently read owners go first |

If the upstream's certificate chain fails, run with
`NODE_OPTIONS=--use-system-ca`.

People are re-read every 5 s, so `pause`, `resume` and `password` take effect
within a few seconds. If the gate can't refresh them for 30 s it answers 503
until it can.

## CLI

```sh
node --env-file=<env file> cli.mjs init                  # creates the settings bucket if missing
node --env-file=<env file> cli.mjs add ana --name "Ana"  # bucket + person; prints the password once
node --env-file=<env file> cli.mjs password ana          # new password, printed once
node --env-file=<env file> cli.mjs pause ana             # or resume
node --env-file=<env file> cli.mjs admin ana on          # or off
node --env-file=<env file> cli.mjs list
node --env-file=<env file> cli.mjs settings put lab.json sites.csv species.json
```

Besides `list`, the password is the only thing on stdout. The CLI never deletes
anything. `add` refuses a bucket that already exists; `--adopt-bucket` takes
over one a failed `add` left behind.
`settings-example/` holds a made-up lab, sites and species list to start from.

## Backups

`sparcd-backup.timer` runs `backup.mjs run` every hour. It copies everything in
each person's bucket but `Media/`, and the settings bucket, to
`sparcd-next-backups`, which no login can reach. Only files that changed are
read, and a person gets a new copy only when something of theirs changed.

- **Photos and videos aren't in it.** They are write-once and nothing is deleted
  through the gate, but a lost bucket or project takes them with it.
- **How long:** every copy for 30 days, then the last of each day for a year. The
  newest copy always stays, and so does the newest one with nothing wrong.
- **What's wrong shows up:** a run fails when a bucket can't be read, its tables
  are gone or don't fit together, or someone's login and bucket are both gone.
  `check` says so, and also fails when the last run is over 3 hours old.
- **Size:** a person with 300,000 photos takes a run about 540 MB of memory. The
  service allows 1 GB, so raise `MemoryMax` before anyone passes 500,000.
- **To drop a person for good**, delete `sets/<code>/` in the backups bucket as
  well as their login and bucket.

```sh
node --env-file=<env file> backup.mjs check
node --env-file=<env file> backup.mjs list ana                          # the times ana can go back to
node --env-file=<env file> cli.mjs pause ana                            # so an open page can't save over it
node --env-file=<env file> backup.mjs restore ana 2026-11-20T17-07-02Z
node --env-file=<env file> cli.mjs resume ana
node --env-file=<env file> backup.mjs restore settings 2026-11-20T17-07-02Z
```

- `restore` copies what's there first, so it can be undone the same way, and
  reads every saved file once before it changes any. Files added since that time
  stay. Right after a pause it waits a minute for saves already on their way.
- A person who is gone from the list comes back with the password and access
  they last had.
- `restore settings` brings back `lab.json`, the sites and the species list,
  position rounding included. It leaves people alone; restore them by code.

**Times of videos that were stored in UTC.** GardePro cameras write UTC in
their videos. The Uploader corrects that as it reads them; `video-times.mjs`
corrects the ones uploaded before it did: the video's time, its tags' and its
upload's first and last date.

```sh
node --env-file=<env file> video-times.mjs plan                         # who has some, and how many
node --env-file=<env file> backup.mjs run
node --env-file=<env file> cli.mjs pause ana                            # so an open page can't save over it
node --env-file=<env file> video-times.mjs apply ana 120                # the number "plan" gave
node --env-file=<env file> cli.mjs resume ana
node --env-file=<env file> video-times.mjs list
node --env-file=<env file> video-times.mjs undo ana 2026-11-20T17-07-02Z
```

Every correction is recorded before anything changes, and `undo` puts back
those times only: tags made since stay. It needs the person paused too, and also
clears up after an `apply` that stopped half way. After `resume`, ask the
person and their helpers to reload any page they left open: it still shows the
old times.

**A copy away from the server.** `deploy/fetch-backup.mjs` runs on another
computer once a day. It fetches the newest copy of everything as one encrypted
file, checks every copy in it, and keeps the newest 60:

```sh
node --env-file=<file with the server's DATA_KEY> apps/gate/deploy/fetch-backup.mjs \
  ubuntu@server.example.org <folder> --identity <ssh key>
```

`check`, `list` and `restore` read such a file with `--from <file>`. On a new
server, put the old `DATA_KEY` and `ACCESS_MASTER_KEY` in its env file, then
restore `settings` and each person. **Keep both keys somewhere else too:**
without `DATA_KEY` the file can't be opened, and without `ACCESS_MASTER_KEY`
everyone needs a new password.

## Local recipe (Windows, Apple-silicon Mac or Linux x64)

One origin, `http://localhost:8080`, laid out like the server:

| path | goes to |
| --- | --- |
| `/-/*`, `/sparcd-next-*` | the gate on 127.0.0.1:8787, then MinIO on 127.0.0.1:9000 |
| `/upload/` | `apps/uploader/dist`, SPA fallback |
| `/tag/` | `apps/tagger/dist`, SPA fallback |
| `/explore/` | `apps/explorer/dist`, SPA fallback |
| `/admin/` | `apps/admin/dist`, SPA fallback |
| `/` | `apps/sparcd-home` |

```sh
pnpm install
node apps/gate/local/up.mjs     # starts all three in the background, seeds settings, ana and ben
node apps/gate/local/down.mjs   # stops them; data stays
```

- The front is Caddy with `local/Caddyfile.local`, the same routing as
  production's `deploy/Caddyfile`, so what works locally is what ships.
- `up.mjs` downloads pinned MinIO (the pgsty community build; MinIO no longer
  ships binaries) and Caddy into `local/bin/`, checked against their published
  hashes.
- MinIO data goes to `~/avante-media/sparcd-next/local/minio`, or to
  `SPARCD_LOCAL_DATA` when set.
- The MinIO root key, the master key and the passwords for `ana` and `ben` are
  in `~/.secrets/sparcd-next-local.env` as `ANA_PASSWORD` and `BEN_PASSWORD`.
  Re-running `up.mjs` keeps them.
- Logs and PIDs are in `local/run/`. The MinIO console is on
  `http://127.0.0.1:9001`.

Check the whole chain:

```sh
set -a; . ~/.secrets/sparcd-next-local.env; set +a
SMOKE_ENDPOINT=http://localhost:8080 SMOKE_LOGIN=ana SMOKE_PASSWORD="$ANA_PASSWORD" SMOKE_OTHER=ben \
  node apps/gate/deploy/smoke.mjs
```

### Vite dev servers

A dev server proxies to the gate with its own Host, which is what the browser
signs. The app dev ports, 5191 to 5194, and ports 5173 to 5176 are
in the local `ALLOWED_HOSTS`.

```js
// vite.config.ts
server: {
  proxy: {
    '/-': 'http://127.0.0.1:8787',
    '/sparcd-next-': 'http://127.0.0.1:8787',
  },
},
```

Leave `changeOrigin` off: rewriting Host breaks every signature.

### What the apps must send

- `x-amz-content-sha256` with the real body hash on every header-signed
  request, including `/-/whoami` (the hash of the empty body). UNSIGNED-PAYLOAD
  and streaming payloads are refused, so turn off the AWS SDK's flexible
  checksums (`requestChecksumCalculation: 'WHEN_REQUIRED'`) and hash Blob
  bodies yourself.
- One PUT per object, with a signed `If-None-Match: *` under `Media/`.
- `list-type=2` for bucket listings and an empty query for HeadBucket.
- Presigned URLs: GET or HEAD, at most 7,200 s, or 604,800 s in the person's
  own bucket for `Media/<sha256>/thumb.jpg`, `Media/<sha256>/view.jpg` and
  `shared/…`.
- A signed `If-Match` or `If-None-Match: *` on a lab tags file and on a
  settings PUT.

## Server recipe (Ubuntu 24.04)

Files are in `deploy/`. On the VM, from a checkout of this repo:

```sh
sudo SITE_ADDRESS=server.example.org bash apps/gate/deploy/install.sh
sudoedit /etc/sparcd-next/gate.env          # fill in UPSTREAM and the project key
sudo systemctl restart sparcd-gate
sudo node --env-file=/etc/sparcd-next/gate.env /opt/sparcd-next/gate/cli.mjs init
sudo node --env-file=/etc/sparcd-next/gate.env /opt/sparcd-next/gate/cli.mjs \
  settings put /opt/sparcd-next/gate/settings-example/{lab.json,sites.csv,species.json}
sudo node --env-file=/etc/sparcd-next/gate.env /opt/sparcd-next/gate/cli.mjs add ana --name "Ana"
```

- `install.sh` installs Node 24 and Caddy, creates the `sparcd` and
  `sparcd-site` users, copies the gate to `/opt/sparcd-next/gate`, writes
  `/etc/sparcd-next/gate.env` (root, 0600, with a fresh `ACCESS_MASTER_KEY`)
  if it doesn't exist, and installs the services, the hourly backup and the
  Caddyfile.
- Re-running `install.sh` updates the code and keeps the env file. It also
  restarts Caddy and the gate, which cuts off requests in flight.
- Then run `deploy/smoke.mjs` against `https://server.example.org` as a demo
  login.

### Deploys

- **The site deploys itself.** Whenever the Next tests finish on `main`,
  `.github/workflows/deploy.yml` takes `main`'s newest commit that passed them,
  builds the Uploader, Tagger, Explorer, Admin app and home page, and
  force-pushes them to the `deploy` branch. A commit that is overtaken before its tests pass is skipped. Every minute `sparcd-site.timer`
  runs `site-update.sh`, which unpacks a new build into
  `/srv/sparcd-next/site/releases/<commit>/` and moves the `current` symlink to
  it, so they all switch together. `journalctl -u sparcd-site` shows what it
  served and `releases/<commit>/SOURCE` names the `main` commit.
- Each build also keeps the previous build's hashed files, so a tab opened
  before the switch can still load its worker. App pages are sent with
  `Cache-Control: no-cache`, so the next load picks up a new build; the hashed
  files under `assets/` are kept for a year.
- **The gate is deployed by hand**, because a restart cuts off requests in
  flight. When only `*.mjs` files changed, from the checkout on the VM:
  `sudo install -m 0644 apps/gate/*.mjs apps/gate/package.json /opt/sparcd-next/gate/`
  and `sudo systemctl restart sparcd-gate`. Otherwise re-run `install.sh`.
  Update the gate before merging an app change that needs the new gate.
- **To roll back**, revert on `main`. For an immediate rollback, run
  `sudo systemctl stop sparcd-site.timer sparcd-site.service`, then point
  `current` at an older folder in `releases/` (the last three are kept):
  `sudo -u sparcd-site ln -sfn releases/<commit> /srv/sparcd-next/site/current`.
  Start the timer again once the fix is on the `deploy` branch.
- A fork sets `SITE_REPO=owner/name` in a drop-in for `sparcd-site.service`.
