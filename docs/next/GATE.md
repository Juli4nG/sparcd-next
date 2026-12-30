# SPARC'd Next: the gate

The apps are plain S3 clients. Point them at any S3-compatible storage (MinIO,
AWS) with your own keys and they work without a gate.

The gate exists for storage that has only **one key for a whole project**, like
Jetstream2's Ceph RGW, where that key also reaches real, encrypted lab data. It
gives each person their own login and lets that login reach only their own
bucket. It does this by:

1. Checking each request's SigV4 signature against the person's own password.
2. Checking the request against the rules below.
3. Signing it again with the one project key.

It lives in `apps/gate`, slimmed from `apps/sparcd-shard-proxy/access`. It keeps
that code's SigV4 verify-then-re-sign, namespace guard, header allowlists,
people store and CLI.

## Login

- The **login name is the person code** (`ana`) and serves as the SigV4 access
  key ID. The **password is the SigV4 secret**.
- The apps lowercase and trim the login name, and trim the password.
- The CLI makes passwords of four common words joined by hyphens
  (`maple-river-stone-cloud`). They're easy to read aloud over the phone, at
  about 40 bits or more.
- The apps keep one record, `{ login, password, keep, rev }`, under
  `sparcd-next.signin`: in `localStorage` with "Keep me signed in on this
  computer", ticked by default, so it outlasts closing the browser, else in
  the tab's `sessionStorage`. A new sign-in replaces it: one account per
  browser. A tab signed in as someone else reloads and follows what's saved.
- `rev` is the logout revision, `sparcd-next.logout` in `localStorage`. Logout
  raises it, so no older record signs anyone in again, and signed-in tabs
  reload. A restore holds only if the record is unchanged when it finishes,
  else it starts over from the record saved then. The apps share all this
  because they're served from one origin.

### What a browser keeps

- With "Keep me signed in on this computer" ticked, the Explorer keeps the
  lists it downloads, and the view it made of them, in the IndexedDB database
  `sparcd-next-explorer-lists`. Photos aren't in it, nor is the password.
- A later visit shows the kept view once `/-/whoami` and `/-/lab` have
  answered, and only if it holds nobody the gate no longer names. Then it asks
  for each list with `If-None-Match` and downloads the ones that changed.
- A view with anyone else's photos is kept only for an admin. What another
  login may see of a person can narrow, and only the gate's answer for each
  list says so.
- What is kept answers to one login, its `rev`, and its `/-/whoami` answer.
  Anything else finds nothing and clears it. A refusal clears it too.
- A Logout in any app deletes the database, and so does signing in as someone
  else or with the box unticked.
- A Logout in any app also takes out the Explorer's old SPARC'd login, kept
  for the browser tab, and empties what it read, in the IndexedDB database
  `sparcd-explorer-old-sparcd`. The old login is kept with the logout revision
  too, so a tab that was on another website then drops it when it comes back.
- Nothing is saved from kept lists: the apps that write read the list again
  first.

## Where things are

One origin serves everything:

| path | what |
| --- | --- |
| `/` | home page with links to the two apps |
| `/upload/` | Uploader |
| `/tag/` | Tagger |
| `/explore/` | Explorer |
| `/admin/` | Admin: people and lab settings, for admins |
| `/config.json` | optional. Absent means "gate at this origin" |
| `/-/…` | gate JSON endpoints |
| `/sparcd-next-…` | S3, path-style, through the gate |

Caddy terminates TLS (HTTP/2 on 443), serves the built apps, and reverse-proxies
`/-/*` and `/sparcd-next-*` to the gate on `127.0.0.1:8787`. The origin is the
same for everything, so there's no CORS. Caddy must pass `Host` through
unchanged, because it's signed.

`config.json` lets the apps run without a gate:

```json
{ "gate": false, "endpoint": "https://minio.example.org", "region": "us-east-1",
  "settingsBucket": "sparcd-next-settings", "bucketPrefix": "sparcd-next-" }
```

Without a gate:

- The person code is the login name.
- The bucket is `bucketPrefix + code`.
- The display name is the code.

With the gate (the default), everything comes from whoami.

## Endpoints

- `GET /-/health` → `{ "ok": true }`, unsigned.

Every other endpoint is header-signed with the person's key like an S3 request,
with the real SHA-256 of the body in `x-amz-content-sha256` (of the empty body
for a GET). A wrong password returns 403. Errors are `{ "error": "…" }`.

- `GET /-/whoami` →
  `{ "name": "Ana", "code": "ana", "bucket": "sparcd-next-ana", "settingsBucket": "sparcd-next-settings", "admin": false, "canUpload": true, "areas": [], "sites": [], "areaAccess": "view", "dataFrom": null, "dataTo": null, "canShare": true, "gzipLists": true }`.
  The apps use this as their sign-in check. `canUpload`, `areas`, `sites`,
  `areaAccess`, `dataFrom` and `dataTo` are the person record's, with their
  defaults (People and buckets), and `canUpload` is always `true` for an
  admin. `canShare` is whether this person may make share links: false
  when `canUpload` is `false`, and for someone who isn't an admin while
  lab.json's `shareLinks` is `admins` (**Share links**, below). `gzipLists`
  says this gate takes compressed lists (**Compressed lists**, below).
- `GET /-/lab` → `{ "tagging": true, "people": [{ "code", "name", "bucket" }] }`:
  whose packages this person may read besides their own, by name.
  - An admin gets every other person, paused ones too.
  - With lab.json's `labTagging` on, anyone else who can upload gets every
    other active person.
  - Otherwise a person given areas or sites, and a login that can't upload
    whatever `labTagging` says, gets the active people with at least one
    upload in what they were given (Area access), and anyone else an empty
    list.
  - A read this depends on is tried again a few times. If storage still
    doesn't give it, the answer is a 503, never a shorter list.

  `tagging` says whether this person may tag what they read: they are an
  admin, or `labTagging` is on and they can upload, or they were given areas
  or sites and their `areaAccess` is `tag`, a Tagger's too.

Admin only; anyone else gets 403:

| endpoint | does |
| --- | --- |
| `GET /-/admin/people` | `[{ code, name, status, admin, canUpload, areas, sites, areaAccess, dataFrom, dataTo, createdAt, updatedAt }]`, by code, defaults filled in |
| `POST /-/admin/people` `{ code, name, canUpload?, areas?, sites?, areaAccess?, dataFrom?, dataTo? }` | creates the bucket and the person as the CLI's `add` does, and returns `{ password }`, shown once. 409 if the code or its bucket exists |
| `POST /-/admin/people/<code>` `{ name?, status?, canUpload?, areas?, sites?, areaAccess?, dataFrom?, dataTo?, updatedAt? }` | changes those fields and returns the person. 412 when `updatedAt` is sent and the person was changed since. `status` is `active` or `paused`; an admin can't pause themselves (400) |
| `POST /-/admin/people/<code>/password` | sets a new password and returns `{ password }`, shown once |
| `GET /-/admin/settings/<file>` | `lab.json`, `species.json` or `sites.csv` as stored, with its `ETag`; 404 when there is none. `sites.csv` is the exact list, `access/sites.csv` |
| `PUT /-/admin/settings/<file>` | checks and stores that file as the CLI's `settings put` does, and returns `{}` with the new `ETag`. 412 when someone else saved since; 400 with the reason when the file is refused |
| `POST /-/admin/uploads/<code>/<deploymentID>` `{ removed }` | takes that upload out of what everyone sees (`true`) or brings it back (`false`), under **Removed uploads** (below), and returns `{ removed: [deploymentID] }`, all of that person's uploads now out |

- The CLI and these endpoints run the same code (`people.mjs`, `settings.mjs`).
- The admin flag is set only with the CLI. Another admin's name, status and
  password are the CLI's to change too: these endpoints answer 403. An admin
  may change their own name and password here.
- **An admin can set any volunteer's password, and so sign in as them.** An
  admin is trusted with volunteers' accounts and everything in them.
- Changes to people take effect at once: the gate re-reads people after each.
- A people body is at most 64 KiB and a settings file at most 1 MiB (413). A
  people body with an unknown field is a 400.
- `canUpload` is `true` or `false`, `areaAccess` is `view` or `tag`, `areas`
  is a list of area names, each the `area:` group of a site in the lab's
  exact site list (`access/sites.csv`, else `sites.csv`) as it is now, and
  `sites` is a list of `locationID`s of the FORMAT.md form, each a site on
  that list as it is now. `dataFrom` and `dataTo` are each a real date
  written `YYYY-MM-DD`, or `null` for none, and with both set `dataFrom` is
  not after `dataTo`, judged on the record as it would be stored, so one
  alone can't pass the other. Anything else is a 400. Names and IDs are
  trimmed and kept once each. An admin's own `canUpload` can't be set to
  `false` (400), and another admin's is the CLI's like the rest of their
  record. The people list shows `canUpload` `true` for every admin.
- **Settings PUT guard:** exactly one, signed: `If-None-Match: *` to create the
  file, or `If-Match` with the tag from the GET to replace it. Neither, both,
  `If-Match: *` or a list of tags is a 400.
  - For `sites.csv` the guard and the tag are those of `access/sites.csv`. A
    lab whose list predates that file gets `sites.csv` from the GET with no
    `ETag`, and creates.
  - The gate stores settings one at a time, and re-reads the exact sites each
    time.

Everything else under `/-/` returns 404.

## Rules

A request that matches nothing below gets a 403 in S3 XML shape.

| bucket | allowed |
| --- | --- |
| the person's own `sparcd-next-<code>` | GetObject, HeadObject, ListObjectsV2, HeadBucket, GetBucketLocation, PutObject; `shares.json` and `shared/` only under **Share links** (below); no PutObject under `tags/`, whose files only their helpers write (**Lab tagging**, **Area access**), or of `removals.json`, which only the gate writes (**Removed uploads**); for a login with `canUpload: false`, no PutObject but a Tagger's `tagger-keys.json` (below) |
| `sparcd-next-settings` | GetObject, HeadObject, ListObjectsV2, except anything under `access/`; for a login with `canUpload: false`, only `lab.json`, `species.json` and a filtered `sites.csv` (below) |
| another person's `sparcd-next-<code>` | PutObject of `shared/<share id>/tags/<own code>.csv` only, while that share is live (below), by a person who can upload |
| another active person's `sparcd-next-<code>`, with `labTagging` on, for a person who can upload | the reads and the one write under **Lab tagging** (below) |
| another active person's `sparcd-next-<code>`, for a person given areas or sites | the same, filtered to the uploads given and the photos in their dates, under **Area access** (below). A login that can't upload gets only this, whatever `labTagging` says |
| any known person's `sparcd-next-<code>`, for an admin | GetObject, HeadObject, ListObjectsV2, HeadBucket, and in an active person's the write under **Lab tagging** |
| anything else | nothing |

- Clients upload each object with one PUT. Bucket listings require
  `list-type=2` and HeadBucket requires an empty query.
- **Tags back from a share** are a write into another person's bucket
  (FORMAT.md, Sharing). An active person who can upload may PUT into another person's
  `sparcd-next-<code>`, never the settings bucket, when all of these hold:
  - The key is exactly `shared/<share id>/tags/<their own code>.csv`, with a
    share id of 26 lowercase base32 characters.
  - The body is at most 20 MiB, counted in bytes, and its signed content type
    is `text/csv; charset=utf-8`. A Content-Length over 20 MiB is refused
    before the body is read.
  - There is no query, and the only signed header that would go upstream is
    the content type: Content-Encoding, Content-Disposition, Cache-Control,
    Expires, `x-amz-meta-*`, conditions and checksums are refused. Upstream
    the PUT carries its content type, length and payload hash, plus the
    bucket's data key.
  - The owner is a known, active person. Otherwise their `shares.json` isn't
    read.
  - The owner's `shares.json`, read with the project key and that bucket's
    data key, lists that share id with an `expiresAt` in the future. The gate
    reads at most 1 MiB of it and caches share id → expiry for 30 s. A file
    over 1 MiB, or one that isn't `{ "shares": [{ "id", "expiresAt" }] }`
    with string ids and ISO times, refuses every drop into that bucket.

  Each save overwrites that key. GET, HEAD and listing of the drop box stay
  refused; its owner reads it through the own-bucket rules.
- **Share links.** While lab.json's `shareLinks` is `admins`, a person who
  isn't an admin is refused a PutObject of `shares.json` or of any key under
  `shared/` in their own bucket. A login with `canUpload` `false` makes none
  whatever `shareLinks` says (below). Links made before keep working until
  they expire, and helpers' tags still come back through them, since a drop
  box is a write into another person's bucket.
- **Lab tagging.** An admin always, and any active person who can upload while
  lab.json's `labTagging` is `true`, may, in another active person's bucket
  and never in the settings bucket:
  - GetObject and HeadObject of exactly `media.csv` and `observations.csv`, of
    `tags/<deploymentID>/<code>.csv`, and of an authorized photo,
    header-signed or presigned for at most 7,200 s.
    - `media.csv` and `observations.csv` come as stored, until a helper's
      Human tag (below) withdraws a photo of that bucket from the caller. Then
      `media.csv` is answered by the gate: every row, with `filePublic=false`
      on the withdrawn photos, as on one the owner tagged Human, and the
      gate's own ETag (as under Area access). It is built from a copy of the
      stored file at most 30 s old, forgotten at once when the gate carries a
      write of it. A `media.csv` over 64 MiB or that doesn't parse is then
      refused. Admins always get the stored file.
    - Their own tags file comes as stored, with its ETag, which guards their
      next save. Someone else's is answered by the gate: its header and only
      its rows whose `deploymentID` is that upload's and whose `mediaID` is a
      photo of that upload offered to the caller, written out as CSV, with the
      gate's own ETag (as under Area access). With no such row it is answered
      as if it weren't there, a 404. A file over 20 MiB, one that doesn't
      parse or has no `deploymentID` or `mediaID` column, and any while that
      `media.csv` is unusable, is refused.
    - A `media.csv` row authorizes its photo when it is `filePublic=true` and
      its `filePath` is `Media/<its own mediaID>/<name>`. Then exactly that
      `filePath` and the `thumb.jpg` and `view.jpg` beside it may be read. A
      photo with no such row, or with any other row as well, is refused. A row
      copied from a share has an `https:` `filePath` and never authorizes one.
    - A helper's Human tag withdraws a photo from everyone but that helper
      (FORMAT.md, Lab tagging): a row with `observationType` `human` in their
      `tags/<deploymentID>/<code>.csv`, when the row's `deploymentID` is the
      file's and the photo is in that upload. A tags file the gate can't
      read withdraws every photo of its upload the same way: one storage
      refuses or no longer has, and one over 20 MiB or that doesn't parse.
      The authorized photos left are the ones **offered** to the caller, and
      only they may be read.
  - GetObject of `deployments.csv`, header-signed only. The gate answers a
    rebuilt file, 200 with the gate's own ETag (as under Area access), or 304
    for a matching `If-None-Match`: the FORMAT.md columns and no others,
    without rows whose `deploymentGroups` has a `share:` entry. When `lab.json`
    has `sitePositionDecimals`, every row's position is rounded to it,
    volunteers' own sites too, with `coordinateUncertainty` at least the
    matching meters (FORMAT.md); one that isn't a position is left empty. A
    file over 8 MiB or that doesn't parse is refused.
  - ListObjectsV2 with a prefix that is `tags/` or starts with it, and no
    delimiter. The gate answers it in one page: the keys of tags files, with
    `LastModified`, `ETag` and `Size` on the caller's own only. Anyone else's
    is served filtered, so its stored values would show edits to rows the
    caller can't see, and is listed only with a row the caller would be
    served. The page ignores `max-keys`, `start-after` and
    `continuation-token`.
  - PutObject of exactly `tags/<deploymentID>/<their own code>.csv`, under the
    same limits as a share's tags file (content type, headers, query) but up to
    20 MiB,
    when a photo of that deployment is offered to the caller.
    Besides its content type it must carry exactly one of `If-Match: <etag>`
    and `If-None-Match: *`, signed. The body must parse as a tags file, with
    `deploymentID` and `mediaID` columns. It is compared, row by row with
    columns matched by name, with the version its `If-Match` names, which
    the gate reads; another version stored is a 412, and the Tagger reads
    the file again. A create with `If-None-Match: *` is compared with no
    rows. Every row it adds, changes or takes away must be on a photo of
    that upload offered to the caller; rows left as they were may be on any.
    A stored file that doesn't parse refuses the save. It goes upstream with
    its condition, so a lost update is a 412 there too.

  `<deploymentID>` in those keys matches
  `^[a-z0-9]+(-[a-z0-9]+)*_\d{4}-\d{2}-\d{2}$`. The gate keeps `lab.json`'s
  settings, the exact site list's areas, each owner's authorized photos and
  what their helpers' tags files tag Human for 30 s, so turning lab tagging
  off, keeping share links to admins, or tagging a photo Human takes effect
  within 30 s, and at once when the gate itself carried the save. Tags files
  are read again only when their ETag in the listing changed, and one the
  gate couldn't read is tried again each time. A listing's ETag is compared
  only with another listing's: on MinIO with SSE-C it is an encrypted form
  of the one a GET gives. A file written between the listing and the read
  can then be kept under the older ETag until it changes again; only its
  author writes it, who could as well take their own Human tag away. A photo or deployment missing from a copy more than 2 s
  old is looked for once more, with at most one such read at a time per
  bucket. A `lab.json` that can't be read, or that `settings put` would
  refuse, counts as lab tagging off and share links for admins only; a
  `media.csv` over 64 MiB or that doesn't parse refuses every photo of that
  bucket. A failed read of `lab.json` or the site list is tried again by the
  next request.
- **Strict CSV.** The owner's `deployments.csv`, `media.csv` and
  `observations.csv` and every tags file the gate reads under Lab tagging and
  Area access count as not parsing when any row has another number of fields
  than the header, or a quote anywhere but around a whole field (`a"b`,
  `"a"b`), since such a row could be counted in an upload it isn't in. A line
  of just `""` is a row of one empty field, not a blank line. Files the apps
  write never have either.
- **Area access.** While `labTagging` is off, a person whose record gives
  them `areas` or `sites` may read another active person's uploads there, and
  with `areaAccess` `tag` tag them. A login that can't upload reads this way
  with `labTagging` on too. Nothing is copied: the gate answers filtered views
  of the owner's files.
  - **An upload's area** is the `area:` group of its `locationID`, trimmed and
    then matched exactly, in the lab's exact site list as it is now: a lab
    whose list predates `access/sites.csv` has it only as `sites.csv`, which
    has the same areas. For a site not on the list, one a volunteer added,
    it's the `area:` group in that upload's own `deploymentGroups`. A site on
    the list without one has no area.
  - **An upload is given** when its area is in the person's `areas`, or its
    `locationID`, trimmed and then matched exactly, is in their `sites`. A
    whole area given covers sites added to it later.
  - **Dates.** A record with `dataFrom` or `dataTo` sees, of what it was given,
    only photos taken from `dataFrom` through `dataTo`, either end open when
    unset. The login itself works at any time. A photo's day is the date its
    `media.csv` `timestamp` is written with, so a camera's local date. A
    timestamp not written `YYYY-MM-DDTHH:MM:SS±HH:MM` (FORMAT.md, Times), or
    on a day that doesn't exist, has no day, and its row is left out. An
    upload counts only when its `deploymentStart` and `deploymentEnd`, read
    the same way, both have a day, the end isn't before the start, and their
    days overlap the dates. Dates never limit a person's own uploads, an
    admin, or lab tagging.
  - The uploads given that overlap the dates are the **allowed** ones; copies
    from a share never are. The **allowed photos** are those offered to the
    caller as under lab tagging, in an allowed upload and, with dates, taken
    in them. Every view below is cut to these.
  - GetObject of `deployments.csv`, header-signed only: rebuilt as for lab
    tagging (positions rounded, no `share:` rows, `locationID` and
    `locationName` kept), allowed rows only.
  - GetObject and HeadObject of `media.csv` and `observations.csv`: the stored
    header and the allowed uploads' rows, in stored order. A `media.csv` row is
    kept only for an allowed photo, and an `observations.csv` row with a
    `mediaID` only on one. One with an empty `mediaID`, an event's, is kept
    for an allowed upload and, with dates, when the day of its `eventStart` is
    in them.
  - ListObjectsV2 with a prefix inside `tags/` and no delimiter, as under lab
    tagging: allowed uploads' tags files only. GetObject and HeadObject of an
    allowed upload's `tags/<deploymentID>/<code>.csv`, as under lab tagging:
    their own as stored, anyone else's with only its rows on allowed photos,
    and as if absent with none. Their own comes whole even when their grant
    has narrowed since they tagged: the Tagger needs every row to save
    without losing any, and the rows are their own work.
  - Photos: allowed photos only.
  - PutObject of their own `tags/<deploymentID>/<code>.csv`: only with
    `areaAccess` `tag`, for an allowed upload with an allowed photo, under lab
    tagging's limits, changing rows only on allowed photos. A file of no rows
    needs an allowed photo too.
  - Taking a site off the list takes nothing away. A site in a person's
    `sites` still gives its uploads by `locationID`, and an upload at a site
    not on the list counts in the area it was made with.
  - A filtered or rebuilt file carries the gate's own ETag, a hash of its key
    and the exact bytes sent, the same for GET and HEAD. It changes only when
    what the caller gets does, so an edit to rows they can't see never shows,
    and a matching `If-None-Match` gets a 304. The gate keeps each owner's
    tables for 30 s, and forgets one at once when it carries a write of it.
    A filtered answer is built from the same reads of `deployments.csv` and
    `media.csv` that allowed the request, so a write in between never shows.
    What it keeps of them stays under `TABLE_CACHE_BYTES`: past it, the
    owners read least recently are dropped first and read again when asked.
  - With no allowed upload in that bucket, or no areas or sites, a request
    gets the same refusal as any other there. A `lab.json` that can't be read or
    checked shuts area access, as it does lab tagging. So does an exact site
    list that can't be read, is over 1 MiB or doesn't parse, and that shuts
    nothing else: `lab.json`'s settings still apply. A list without a
    `locationID` column counts as one that doesn't parse. A `media.csv` or
    `observations.csv` over 64 MiB, one that doesn't parse, or one without the
    columns this reads (`deploymentID`; `mediaID` for `observations.csv`; and
    for `media.csv` those lab tagging reads) is refused.
  - **Ambiguous files shut the bucket.** A `deployments.csv` that gives one
    `deploymentID` two rows, or a `media.csv` with two rows that each
    authorize the same photo, could put one upload or photo in two areas. A
    person who sees by area or site is then refused everything of that bucket: its
    filtered files, tags files and photos, as for an unusable file. Lab
    tagging and admins read it as before.
- **An admin** reads every person's bucket as stored, photos with people
  included. They tag any active person's uploads as lab tagging does, whatever
  `labTagging` says, and otherwise write only their own bucket.
- **Removed uploads.** An admin takes an upload out of what everyone sees, or
  brings it back ("Archive" and "Bring back" in Admin), with
  `POST /-/admin/uploads/<code>/<deploymentID>`. Nothing in the package changes
  and nothing is deleted: the gate adds an event to the owner's `removals.json`
  (FORMAT.md, removals.json), which no login writes.
  - The person must be known (404) and their bucket inside `BUCKET_ALLOW`
    (403), the upload one of their own rows in `deployments.csv` as stored,
    not a copy from a share (404), and the body `{ "removed": true }` or
    `{ "removed": false }` (400). An upload whose `deploymentTags` still has
    `uploading:<n>` can't be removed (409), since its photos would keep
    arriving into an upload nobody sees.
  - The gate reads `removals.json` and writes it back with one event more,
    under `If-Match`, or `If-None-Match: *` when there is none yet, trying
    three times before a 409. An upload already in the state asked for adds
    nothing, so a repeat or a second admin finds it done. `by` is the
    caller's code, never the body's. An event that would take the file past
    1 MiB is a 409, and the file stays as it was.
  - Removing hides; it doesn't withdraw what someone already has. A helper
    with the upload open under lab tagging can go on tagging it until they
    reload, share links made before keep working until they expire, and an
    Uploader run that starts its save in the seconds between the gate's
    check and its write still lands in the hidden upload. Nothing is lost in
    any of these: bringing the upload back shows it all.
  - Under lab tagging and area access, `deployments.csv` has no removed
    upload's row, and so area access offers none of its photos, tags files or
    rows. Lab tagging still serves its rows in `media.csv` and
    `observations.csv`; the apps build an upload from its `deployments.csv` row, so a
    removed one shows nowhere. A `removals.json` over 1 MiB, or not
    `{ "events": [{ deploymentID, removed, by, at }] }`, could be hiding any
    upload: that owner's `deployments.csv` is then unusable to others, and a
    change is a 409.
  - The owner and admins read `removals.json` as stored, and the apps leave
    removed uploads out themselves. No one else may read it.
- **`canUpload: false`** makes a login that uploads nothing and makes no
  shares. Of other people's uploads it reads only what it was given (Area
  access), with `labTagging` on or off. It has no effect on an admin, who
  reads and writes as above whatever their record says.
  - With `areaAccess` `view` it is a **partner's**, and every PutObject is
    refused, the person's own bucket included.
  - With `areaAccess` `tag` it is a **Tagger's**. It writes its own
    `tags/<deploymentID>/<code>.csv` in another active person's bucket, as
    under Area access, and its own keys: `tagger-keys.json` in its own
    bucket, JSON of at most 64 KiB with the signed content type
    `application/json`, no query, no signed header but the content type and
    exactly one of `If-Match: <etag>` and `If-None-Match: *`. Every other
    PutObject is refused: the rest of its own bucket, the settings bucket, a
    share's drop box, photos and tables.
  - Its GetObject and HeadObject of the settings bucket's `sites.csv` are
    answered by the gate: the header and only the sites whose area is in the
    person's `areas`, a site's area found as an upload's is (Area access), or
    whose `locationID` is in their `sites`, with the gate's own ETag (as under
    Area access). Nothing given is the header alone. A `lab.json` or site list
    that can't be read or checked refuses it. Everyone
    else reads `sites.csv` as stored, since a volunteer picks an upload's site
    from it.
  - Of the rest of the settings bucket it reads only `lab.json` and
    `species.json`, by GetObject or HeadObject; any other key is refused.
  - Its listings of the settings bucket look up `lab.json`, `species.json`
    and `sites.csv` by name rather than list the bucket: one page of those
    that exist, honouring `start-after` and `max-keys`, with no continuation
    token. `sites.csv` has no `LastModified`, `ETag` or `Size`, which are
    the whole list's.
- **Settings listings** show only the keys the caller may read. For everyone
  else the gate lists the bucket without a delimiter, steps over `access/`,
  then groups what's left by the caller's delimiter itself, so `access/`
  never shows. A key or folder at or before `start-after` isn't listed, and
  a continuation token takes its place when both are given. A `max-keys`
  over 1000, or not a whole number, counts as 1000, and `MaxKeys` says what
  was used; 0 lists nothing and isn't truncated.
- **Compressed lists.** A PutObject of the person's own `deployments.csv`,
  `media.csv` or `observations.csv` with a signed
  `x-amz-sparcd-list-encoding: gzip` is unpacked by the gate and stored as the
  plain file, so the bucket and its ETag are the same as after a plain PUT.
  `x-amz-content-sha256` is the hash of the bytes sent, the compressed ones.
  The unpacked file counts against the same size and memory limits as a body:
  413 over `MAX_BODY_BYTES`. A body that isn't gzip is a 400. On any other
  request the header is refused, as a gate from before this does on every one,
  so a compressed list is never stored by mistake.
- **Write-once photos:**
  - A PutObject under `Media/` must carry `If-None-Match: *`, and is refused
    without it.
  - The client gets the upstream's 412 back when the file already exists.
- **Entity tags:** `If-Match` goes upstream without its quotes, which is how
  RGW compares tags. An `If-Match` or `If-None-Match` carrying the quoted tag
  `"*"` is a 400, since without quotes it would become the wildcard. The
  `-gzip`, `-zstd` or `-br` that Caddy's compression adds to a tag the client
  read comes off both before they go upstream or meet the gate's own tags.
- **Refused for everyone:**
  - DeleteObject, so nothing is ever deleted through the gate.
  - CopyObject and ListBuckets.
  - Bucket create and delete, ACL, policy, versioning and tagging.
  - Unknown operations and unknown or repeated query parameters.
  - GET or HEAD with a nonzero Content-Length or any Transfer-Encoding.
- **The namespace guard is a hard wall:**
  - Every bucket must start with `sparcd-next-` and match `BUCKET_ALLOW`.
  - The gate and CLI reject a `SETTINGS_BUCKET` that a person could own.
    The suffix must be invalid as a person code or reserved (`settings`,
    `gate`, `admin` or `backups`).
  - A response naming any other bucket is a 502.
- A header-signed request dated more than 15 minutes from the gate's own time
  is a 403 whose text says `x-amz-date outside the window`. The apps read that
  as a wrong clock, not a wrong password, and keep the saved sign-in.
- **Payload hashing:**
  - UNSIGNED-PAYLOAD is refused on header-signed requests. Clients send the
    real body hash. For a photo or video PUT that is the hash of the stored
    file, with its camera data removed, so it is not the `mediaID`.
  - Streaming payloads are refused.
  - The signature is checked before any of the body is read. The body is
    hashed as it arrives and must match `x-amz-content-sha256`, which then
    goes upstream as the signed payload hash.
- **Presigned query-string URLs:**
  - GET and HEAD only, verified with the person's key.
  - `X-Amz-Expires` is at most 7,200 s.
  - Exception: up to 604,800 s (7 days) in the person's own bucket, for keys matching
    `^Media/[0-9a-f]{64}/(thumb|view)\.jpg$` or starting `shared/`. Originals
    never get a long-lived link.
  - Apps presign `<img>` sources with `X-Amz-Date` floored to the hour and a
    7,200 s expiry. That keeps URLs stable, so the browser cache hits within
    the hour.
- Only presigned GetObject 200 or 206 responses under `Media/` get
  `Cache-Control: private, max-age=7200, immutable`. Other responses use
  `Cache-Control: no-store`.
- Responses use `X-Content-Type-Options: nosniff`. GetObject and HeadObject
  responses carrying upstream object data or metadata also use
  `Content-Security-Policy: sandbox; default-src 'none'`.
- Upstream errors use S3 XML with a gate message. Upstream fetches have a
  60-second deadline and return 504 if it expires before the response starts.
  A GetObject that has started takes as long as the client's connection needs,
  and is cut off when nothing has gone out for 60 to 120 seconds.
  A client that disconnects stops its upstream request.
- A paused person gets 403 on everything.

## Encryption at rest

Every object the gate or its CLI reads or writes is stored encrypted with S3
customer keys (SSE-C, AES-256), which Jetstream2's Ceph RGW supports over TLS.

- `DATA_KEY` (32 bytes, base64) lives only in the gate's env file. Each
  bucket's key is HKDF-SHA256(`DATA_KEY`, info `sparcd-next/data/v1/<bucket>`).
- The gate adds the key to every object GET, HEAD and PUT on the way upstream,
  so the apps and signed links work unchanged. Listings and bucket calls carry
  no key. Clients cannot send a key of their own: `x-amz-server-side-encryption-*`
  headers are refused.
- Someone holding only the project key sees ciphertext: a GET or HEAD without
  the bucket's key is refused by storage.
- It does not protect against someone who controls the gate's host, which holds
  both keys, nor against a person reading their own photos, which is the point.
- **Back up `DATA_KEY` offline** (a password manager and a sealed copy). Losing
  it loses every stored photo and table. Changing it needs a re-encryption run
  and is not supported yet.
- Objects stored before `DATA_KEY` existed still read: RGW ignores a customer
  key for an unencrypted object. `node cli.mjs encrypt-stored` encrypts them in
  place, safe while the gate runs.
- `DATA_KEY=none` turns encryption off. It is for local MinIO without TLS,
  which refuses customer keys.

## People and buckets

- **People records:**
  - Stored in the settings bucket at `access/people/<code>.json`:
    `{ schemaVersion: 1, code, name, status: "active"|"paused", admin?, canUpload?, areas?, sites?, areaAccess?, dataFrom?, dataTo?, wrappedSecret, createdAt, updatedAt }`.
  - `admin: true` makes the person an admin. A record without it isn't one.
  - `canUpload` defaults to `true`; `false` makes a login that uploads
    nothing, unless it is an admin's.
  - `areas` defaults to `[]`: the areas whose uploads this person also sees.
  - `sites` defaults to `[]`: the sites, by `locationID`, whose uploads this
    person also sees.
  - `areaAccess` defaults to `view`; `tag` lets them tag those uploads too.
  - `dataFrom` and `dataTo` are absent or `null` by default, else
    `YYYY-MM-DD`: of what `areas` and `sites` give, only photos taken from the
    one through the other (Area access, Dates).
  - Admin offers three kinds: a **volunteer** (`canUpload` `true`,
    `areaAccess` `tag`), a **Tagger** (`canUpload` `false`, `areaAccess`
    `tag`) and a **partner** (`canUpload` `false`, `areaAccess` `view`). A
    record with `canUpload` `true` and `areaAccess` `view` stays valid: such
    a volunteer sees what they were given without tagging it.
  - `wrappedSecret` is AES-256-GCM under `ACCESS_MASTER_KEY`.
  - Only the gate reads or writes `access/`.
- **Sites:** `access/sites.csv` is the lab's site list exactly as given. The
  CLI writes it and publishes `sites.csv` from it (FORMAT.md).
- **Bucket:** a person's bucket is `sparcd-next-<code>`, created by the CLI with
  the project key.

CLI (`node apps/gate/cli.mjs …`, run where the gate's env file is):

| command | does |
| --- | --- |
| `init` | creates `sparcd-next-settings` if missing |
| `add <code> --name "Ana"` | creates `sparcd-next-<code>` and the person, and prints the password once. Refused when that bucket exists, as it may hold someone's photos; `--adopt-bucket` takes over one a failed `add` left behind |
| `password <code>` | sets a new password and prints it once |
| `pause <code>` / `resume <code>` | stops or restores access. The bucket is untouched |
| `admin <code> on\|off` | makes the person an admin, or not |
| `list` | code, name, status, admin |
| `settings put <file>…` | uploads `lab.json`, `sites.csv` or `species.json` to the settings bucket |
| `encrypt-stored` | encrypts objects stored before `DATA_KEY` was set; safe to repeat |

- `settings put` checks every file before writing any. JSON must parse,
  `lab.json`'s `sitePositionDecimals` is a whole number from 0 to 5, its
  `volunteerSites` and `labTagging` are `true` or `false`, and its
  `shareLinks` is `everyone` or `admins`. Every site has its own `locationID`
  of the FORMAT.md form and a position that is a number in range.
  `species.json` is a list whose entries each have their own `name` and
  `scientificName`, a `keyBinding` that is one character, `Shift` or null, and an
  `observationType` that is absent or one of FORMAT.md's four.
- It stores `sites.csv` exactly as given at `access/sites.csv`, then
  publishes `sites.csv`: the same bytes, or rounded when `lab.json` (the one
  in the same command, else the stored one) has `sitePositionDecimals`.
- Putting `lab.json` re-publishes `sites.csv` from `access/sites.csv` under
  the new setting, so the two never disagree. A lab whose `sites.csv` predates
  `access/sites.csv` has it exact, so that copy is taken as the exact list.
- When publishing fails after the exact list is stored, the same `sites.csv`
  sent again with its old tag is published, not a 412. Any other list sent
  with that tag is a 412.
- The CLI refuses any bucket name outside `sparcd-next-`, using the same
  namespace guard.
- It never deletes a bucket or an object.

## Configuration (environment, 0600 file)

| variable | example |
| --- | --- |
| `UPSTREAM` | `https://<object store host>:<port>` |
| `S3_REGION` | `us-east-1` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the project key, never logged |
| `ACCESS_MASTER_KEY` | base64, 32 bytes |
| `DATA_KEY` | base64, 32 bytes; `none` only for storage without TLS |
| `SETTINGS_BUCKET` | `sparcd-next-settings` |
| `BUCKET_ALLOW` | `sparcd-next-*` |
| `ALLOWED_HOSTS` | `server.example.org` (the Host clients sign) |
| `PORT` | `8787` |
| `MAX_BODY_BYTES` | `268435456` (256 MiB, the default): one request body; bigger is a 413 |
| `MAX_BUFFERED_BYTES` | `536870912` (512 MiB, the default): all bodies held in memory at once. A person may hold a quarter of it, or one whole body if that is more; past that a PUT gets 503 `SlowDown` |
| `TABLE_CACHE_BYTES` | `201326592` (192 MiB, the default): owners' `deployments.csv`, `media.csv` and `observations.csv` kept for lab tagging and area access, counted at a byte a character |

Node uses its bundled CA list. If the upstream's certificate chain fails, run
the gate with `NODE_OPTIONS=--use-system-ca`.

## Running it locally

`apps/gate/README.md` gives one recipe for MinIO, the gate and both apps on one
origin. It's the same layout as the server, so the 5,000-photo test runs
against the real gate code.
