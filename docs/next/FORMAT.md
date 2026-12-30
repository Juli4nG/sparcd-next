# SPARC'd Next: storage format

Every person has one bucket, and that bucket is always one valid
[Camtrap DP 1.0](https://camtrap-dp.tdwg.org/) package. Lab settings live in a
separate settings bucket. This file is the contract the Uploader, the Tagger,
the gate and `packages/bucket` are built against.

## Buckets

| bucket | holds | who writes |
| --- | --- | --- |
| `sparcd-next-<person code>` | one Camtrap DP package | its owner, plus helpers' tags files (see Sharing, Lab tagging and Area access) |
| `sparcd-next-settings` | lab settings | the lab admin (gate CLI) |
| `sparcd-next-backups` | hourly copies of both, without `Media/` | `backup.mjs` on the server |

Apps never hard-code a bucket name. With the gate they learn both names from
`/-/whoami` (see GATE.md); without it, from `config.json`.

### A person's bucket

```
datapackage.json
deployments.csv
media.csv
observations.csv
Media/<sha256>/<original file name>   the photo or video without its camera data (see below)
Media/<sha256>/thumb.jpg              320 px long side, no EXIF; a still frame for a video
Media/<sha256>/view.jpg               1600 px long side, no EXIF; a still frame for a video
Media/<sha256>/camera-data.exif       the camera data taken out of it, but where it was taken (see below)
shares.json                           share recipes (sharing only)
tagger-keys.json                      the person's own Tagger keys (below)
removals.json                         uploads an admin removed, written by the gate (below)
keys.json                             their Tagger keys before 2026-12-16, read once (below)
shared/<share id>/...                 one generated package per share
shared/<share id>/tags/<code>.csv     one helper's tags for that share (drop box)
tags/<deploymentID>/<code>.csv        one lab member's tags on that upload (lab tagging, area access)
```

An empty bucket has no package files yet. The first saved card writes all four
package files.

### The backups bucket

No login reaches it, and the apps don't know it. `apps/gate/README.md`
(Backups) has the commands.

```
files/<sha256>.gz          a file's bytes, gzipped, stored once however many copies name it
sets/<who>/<time>.json     one copy of a person's bucket, or of `settings`, taken when something had changed
status.json                { "at", "problems", "pruned" }: when the last run ended and what it found wrong
running.json               there while a run or a restore works, so there's one at a time
corrections/<code>/<time>.json   the video times one correction changed, old and new, to undo it by
```

`<time>` is UTC, `2026-11-20T17-07-02Z`. A copy lists every file by key:

```json
{
  "files": { "media.csv": { "etag": "...", "sha256": "...", "contentType": "text/csv; charset=utf-8" } },
  "had": true,
  "rows": { "deployments.csv": 3, "media.csv": 410, "observations.csv": 388 },
  "problems": []
}
```

`had` says there have been tables, so losing them all counts as a problem.
`etag` is the listing's, used only to see what changed. `sha256` names the file
under `files/` and is checked whenever it's read.

### The settings bucket

```
lab.json        { "title", "timeZone", "shareLicenses", "sitePositionDecimals", "volunteerSites", "labTagging", "shareLinks", "oldSparcdStorage" }
sites.csv       the site list people read
species.json    the species list
access/         gate only: people, their wrapped passwords and the exact site list. No person can read it.
```

`lab.json`:

```json
{
  "title": "Example Wildlife Lab",
  "timeZone": "America/Phoenix",
  "shareLicenses": [
    { "name": "CC-BY-NC-4.0", "path": "https://creativecommons.org/licenses/by-nc/4.0/", "scope": "data" },
    { "name": "CC-BY-NC-4.0", "path": "https://creativecommons.org/licenses/by-nc/4.0/", "scope": "media" }
  ]
}
```

- `timeZone` is an IANA zone. It applies to camera times that carry no offset
  of their own.
- `sitePositionDecimals` is optional, a whole number from 0 to 5. It rounds
  the site positions people read (below). Absent means they read the exact
  positions.
- `volunteerSites` is optional and defaults to `true`. `false` hides "Add a
  new site" in the Uploader.
- `labTagging` is optional and defaults to `false`. `true` lets everyone in the
  lab who can upload see and tag everyone's uploads (Lab tagging, below). With
  it off, admins still see and tag everything, and a person given areas or
  sites sees, and may tag, the uploads there (Area access, below). A Tagger or
  a partner, who can't upload, sees only what it was given either way.
- `shareLinks` is optional: `everyone`, the default, or `admins`, which lets
  only the lab's admins make share links (Sharing, below). A login that can't
  upload makes none either way.
- `oldSparcdStorage` is optional: the https URL of an old SPARC'd storage
  server, such as `https://old.example.org`. When it's set, the Explorer offers
  to add that server's data, read in the browser with the person's old SPARC'd
  login. Its photos and videos hold camera data, most with the site's exact
  position: the Explorer takes it out, as at upload (Derived images, below),
  before it shows or saves one, and shows none it can't clean. It's a bridge
  until the old data is migrated; the gate and Admin keep it as written.

The lab's site list (header row, UTF-8):

```
locationID,locationName,latitude,longitude,deploymentGroups
juniper-draw,Juniper Draw,31.84213,-110.61942,area:East Range
```

- `locationID` matches `^[a-z0-9]+(-[a-z0-9]+)*$`. It's part of every
  deploymentID, so it never changes once used.
- `latitude` and `longitude` are decimal degrees, from -90 to 90 and -180 to
  180. The CLI refuses a list with any other position.
- `deploymentGroups` uses the Camtrap form: `key:value` pairs joined by ` | `.
  It may be empty. Its `area:` entry is the site's area, which Admin offers
  when it gives a person areas or sites (Area access, below).

The CLI keeps the list exactly as given at `access/sites.csv` and publishes
`sites.csv` from it (see GATE.md). Without `sitePositionDecimals` the two are
the same. With it, `sites.csv` has `latitude` and `longitude` rounded to that
many decimals and a `coordinateUncertainty` column after `longitude`, in
meters: half a rounding step each way at the equator, rounded up, as for a
share. A login that can't upload reads only the sites in its areas and the
sites given it, and of the rest of the settings bucket only `lab.json` and
`species.json` (GATE.md).

| `sitePositionDecimals` | 0 | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- | --- |
| `coordinateUncertainty` | 80000 | 8000 | 800 | 80 | 8 | 1 |

Rounding covers what people read from then on. Uploads made earlier keep the
positions they were made with, and an Uploader already open keeps the list it
loaded until it reloads.

The list must have the `locationID`, `locationName`, `latitude` and
`longitude` columns, with no column named twice. A `coordinateUncertainty`
column, when the lab gives one, holds whole meters or is empty.

A volunteer can also add a site of their own in the Uploader:

- Its `locationID` is their person code, a hyphen and a slug of the name they
  give, such as `ana-creek-bend` for Ana's "Creek Bend". The code keeps it
  apart from other people's sites, and the Uploader refuses an ID that is
  already a lab site or one of theirs.
- Its position is what they typed, in decimal degrees.
- It's stored only in their own package, in the `deployments.csv` rows of
  uploads made there. Nothing is written to the settings bucket.
- The Uploader lists it again from those rows: a `locationID` that starts with
  the person code and isn't in `sites.csv`.

`species.json` keeps today's shape, one global list:

```json
[{ "name": "Bobcat", "scientificName": "Lynx rufus", "speciesIconURL": "https://…", "keyBinding": "C", "observationType": "animal" }]
```

- `observationType` is optional and defaults to `animal`. `Homo sapiens` is
  `human`, the "Unknown" entry is `unknown`, and "Ghost" (a false trigger) is
  `blank`. At most one entry is `unknown` and one `blank`, expired ones
  included, since their tags carry no name; Admin refuses a second.
- `scientificName` is the species key. Values are trimmed. Tags name a species
  by it, so Admin doesn't change it once the species is on the list.
- `keyBinding` is one character, `Shift` or null. The Tagger takes a letter, in
  either case, or `Shift`, spelled so, and ignores any other character.
- `expired` is optional, `true` or `false`. An expired species, "archived" in
  Admin, is no longer tagged: the Tagger leaves it out of its lists and off
  every key, the lab's and the person's own. Its entry still names the tags it
  has, in the Tagger, the Explorer and the old storage's tags the Explorer
  reads. Admin clears its `keyBinding` when it expires one and when it brings
  one back, and offers to remove only an expired species. The lab's `blank`
  entry isn't expired: it only names "Nothing in the photo", which the Tagger
  always offers.

## IDs

| ID | rule | example |
| --- | --- | --- |
| person code | `^[a-z][a-z0-9]{1,19}$`. `settings`, `gate`, `admin` and `backups` are reserved | `ana` |
| `mediaID` | lowercase hex SHA-256 of the file's bytes as it came off the card | `9f2c…` (64 chars) |
| `deploymentID` | `<locationID>_<YYYY-MM-DD>`, using the date the card came out of the camera | `juniper-draw_2026-11-17` |
| `observationID` | `<mediaID>-<person code>-<n>`, n = 1, 2, … within that photo | `9f2c…-ana-1` |
| share id | 26 random lowercase base32 chars (128 bits) | `k3…` |

One SD card is one deployment. Sending a second card for the same site and date
adds to the same deployment.

The same photo (same `mediaID`) is stored once per bucket. If it's already in
`media.csv` it's skipped, and it keeps the deployment it first arrived with.

## Times

- Every time in a CSV is `YYYY-MM-DDTHH:MM:SS±HH:MM`: the camera's local wall
  clock with its offset. No fractional seconds and no `Z`.
- Camera time comes from EXIF `DateTimeOriginal`. Its offset is
  `OffsetTimeOriginal` when present, else `lab.json` `timeZone` at that
  instant.
- A video's camera time is the creation time in its `mvhd` box, as local wall
  clock in the lab zone. GardePro cameras write UTC there, and name the file by
  their own clock (`<camera>_<YYMMDDhhmmss>_<0001>.MP4`). Where such a name and
  the `mvhd` time are whole quarter hours apart (within 2 s, and at most 14 h),
  the name's clock is the camera time.
- A photo with no camera time gets an estimate, using the existing logic from
  `apps/sparcd-uploader/src/lib/estimateCaptureTime.ts`:
  - Its neighbours in natural file-name order are interpolated.
  - If that isn't possible, the estimate is offset from the nearest photo, or
    falls back to the file's modified time.
  - Its `mediaComments` is `Time estimated from nearby photos.`
  - Times are never invented beyond that.
- `deploymentStart` and `deploymentEnd` are the earliest and latest media
  `timestamp` in that deployment, compared as instants. While the row has an
  `uploading:` tag they also take in the files still to come.
- `classificationTimestamp` is the tagger's browser clock with its own offset.

## Derived images

They're written by the Uploader at upload time, in a worker with
`createImageBitmap` and `OffscreenCanvas`:

- They're JPEG, with the EXIF orientation applied, so no EXIF is needed.
- Never upscaled.
- `thumb.jpg`: long side 320 px, quality 0.75.
- `view.jpg`: long side 1600 px, quality 0.82.
- For a video, both are a still frame from 1 s in (half way through a shorter
  video), taken on the main thread with a `<video>` element. When the browser
  can't decode the video, both are a placeholder: the paper colour with a play
  triangle. The video is stored either way.

The Tagger shows `thumb.jpg` in grids and `view.jpg` in the large view. It never
loads originals in a grid. Shares link to `view.jpg` and `thumb.jpg`, never to
an original.

The stored original is the card's file with its camera data removed: every
APPn segment except JFIF (APP0), the color profile (APP2 `ICC_PROFILE`) and
Adobe's color transform (APP14), plus comments and any bytes after the image.
That drops EXIF (time, GPS, camera serial, maker notes such as temperature),
XMP and IPTC. The image data is unchanged. What the package needs from the
camera, the time and a few settings, is read first and kept in `media.csv`;
the rest is kept in `camera-data.exif`; the place is the deployment's. So the
stored original's SHA-256 is not its `mediaID`.

A stored MP4 or MOV video has every `udta`, `meta` and `uuid` box, at the top
level and anywhere inside `moov`, turned into a `free` box of the same size
with a zeroed payload. That drops user data such as the `©xyz` location, maker
tags and XMP. Every `free` and `skip` box keeps its header and has its payload
zeroed, since some cameras leave logs there. Every sample of a timed metadata,
text or subtitle track (a `trak` whose handler is `meta`, `sbtl`, `text` or
`subt`, or whose samples are `gpmd`, `camm`, `mett`, `mebx`, `tx3g`, `text`,
`wvtt` or `stpp`), which is where GPS logs live, is zeroed in place in `mdat`.
Box sizes don't change, so chunk offsets stay valid and the video still plays.
A video with a compressed movie header (`cmov`), or a fragmented one with such
a track, can't be cleaned this way and isn't uploaded; one whose sample table
points outside `mdat` is malformed and left out too. Its creation time is read
first (Times, above); zero or a time before 2000 counts as missing and is
estimated.

### camera-data.exif

What cleaning took out of a photo or video, less its position, so nothing the
camera recorded is lost. ExifTool reads it. Only the owner and the lab's admins
can open it: the gate gives helpers, partners and Taggers the cleaned original,
`thumb.jpg` and `view.jpg` of a photo and nothing else, and a share never links
to it.

- For a photo it's a JPEG with no picture: the segments cleaning took out, in
  order. EXIF is the camera's bytes as they were, so maker notes still read,
  except that every GPS directory with its values, text that says where, and
  the embedded thumbnail are zeros. EXIF too damaged to find its GPS in is left
  out. So is any other segment that says where, holds a picture with EXIF of its
  own, or is extended XMP. Bytes after the image aren't kept.
- For a video it's an MP4 with no tracks: its `ftyp` box, then a `moov` with
  the `mvhd` and every `udta`, `meta` and `uuid` box cleaning blanked. A box,
  or one box of a `udta`, that says where is left out. Metadata tracks, where GPS
  logs live, and free space aren't kept.
- Text says where when it names GPS, a latitude, a longitude or a location
  (`©xyz` and `loci` in a video), or has coordinates such as
  `+31.1234-110.1234`. A maker note isn't searched: it's the maker's own binary
  format, and none of the lab's cameras seen so far puts a position there.
- It's always written, so a photo that held nothing has one of four bytes.
- Files uploaded before 2026-12-18 have none.

Every object is also encrypted at rest by the gate (see `GATE.md`).

An original is stored under its file name, except:

- Runs of dots collapse to one, because Camtrap DP forbids `..` in a
  `filePath`.
- A backslash, which a Mac or Linux allows in a name, becomes `_`, because the
  gate takes no key with one.
- A name of `thumb.jpg` or `view.jpg` in any case becomes `original-<name>`.

`fileName` always keeps the name as it was on the card.

## Package files

All CSVs follow these rules:

- UTF-8 with no BOM and `\n` line endings.
- A header row, with columns exactly as listed below and in that order.
- RFC 4180 quoting: a field is quoted only if it contains `,`, `"`, CR or LF.
- An empty field means missing.
- Booleans are `true` and `false`.
- Readers map columns by header name and ignore unknown columns. Writers always
  write the full standard set.

### deployments.csv (Camtrap DP 1.0, 24 columns)

```
deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentStart,deploymentEnd,setupBy,cameraID,cameraModel,cameraDelay,cameraHeight,cameraDepth,cameraTilt,cameraHeading,detectionDistance,timestampIssues,baitUse,featureType,habitat,deploymentGroups,deploymentTags,deploymentComments
```

The Uploader fills:

- `deploymentID`, plus `locationID`, `locationName`, `latitude`, `longitude`,
  `coordinateUncertainty` and `deploymentGroups` from the site: a `sites.csv`
  row or the volunteer's own site. A lab site keeps the position the
  volunteer reads, rounded when the lab rounds; the lab finds the exact one by
  `locationID` in `access/sites.csv`.
- `deploymentStart` and `deploymentEnd`.
- `cameraModel`, as `<Make>-<Model>` from the first photo whose EXIF has both.
- `deploymentTags`: `uploading:<n>` while an upload of this deployment hasn't
  finished, among any other tags, joined with ` | `. `n` is the photos and
  videos the deployment should end up with: its media rows plus the files the
  run plans for it, to upload or only to add a row for. Second copies of a
  file in the folder aren't counted, nor are files left out when the folder
  is read: unreadable, empty or too big.
  - The row and its tag are written once the volunteer has given the site and
    date and the folder has been read, before the first photo is uploaded, so
    the row may have no media rows yet. Every save of the run keeps the tag;
    when two runs disagree the larger `n` stays.
  - The run's last save takes the tag away when nothing it planned could still
    go on another try: each file is stored, or can't be uploaded at all
    (damaged, camera data that couldn't be removed, too big). A run that
    stops, loses its connection or is closed keeps it, and so does a run that
    couldn't read a file this time while `n` is still more than the media
    rows. Uploading the same folder again with the same site and date counts
    `n` again and finishes it.
  - When the last save takes the tag away, the dates become the media rows'
    own, never narrower than the row's dates before that run began. A row the
    run itself added then goes in one more save if it has no media rows,
    observations or files under `tags/<deploymentID>/` and isn't the only row
    in the file; when storage can't say, it stays. A row without the tag is
    only ever widened.
- `deploymentComments`, the volunteer's notes. Notes given with a later upload
  to the same deployment go on a new line under the ones it has, unless they're
  already there.

The rest are empty.

### media.csv (11 columns)

```
mediaID,deploymentID,captureMethod,timestamp,filePath,filePublic,fileName,fileMediatype,exifData,favorite,mediaComments
```

The Uploader fills:

- `mediaID` and `deploymentID`.
- `timestamp`.
- `filePath`, as `Media/<sha256>/<stored name>`, relative to the package root.
- `filePublic`, as `true`.
- `fileName`, the original name.
- `fileMediatype`: `image/jpeg`, `video/mp4` or `video/quicktime`.
- `exifData`, for a photo whose camera wrote any of them: a JSON object of
  `Make`, `Model`, `SerialNumber`, `ExposureTime` in seconds, `FNumber`, `ISO`
  and `Flash` in words. Never a position. A share leaves it empty.
- `mediaComments`, only for estimated times.

`filePublic` means "may be shown outside this bucket", for example in a share.
When the owner records a `human` observation on their own photo, the Tagger sets
`filePublic` to `false` on that row. It sets it back to `true` once no `human`
observation remains. Shares include only `filePublic = true` photos.

The Uploader accepts photos (`.jpg` and `.jpeg`) and videos (`.mp4` and
`.mov`), in any case. Other files on the card are ignored, and so is
anything in a hidden folder on it (one whose name starts with a dot, such as
`.Trashes`) or in `$RECYCLE.BIN`. A file over 256 MiB
is left out and the volunteer is told.

### observations.csv (28 columns)

```
observationID,deploymentID,mediaID,eventID,eventStart,eventEnd,observationLevel,observationType,cameraSetupType,scientificName,count,lifeStage,sex,behavior,individualID,individualPositionRadius,individualPositionAngle,individualSpeed,bboxX,bboxY,bboxWidth,bboxHeight,classificationMethod,classifiedBy,classificationTimestamp,classificationProbability,observationTags,observationComments
```

The rows in a bucket are its owner's own tags, nobody else's.

The Tagger writes one row per species per photo:

- `observationLevel` is `media`.
- `eventStart` and `eventEnd` are both the media `timestamp`.
- `mediaID` and `deploymentID` come from the media row.
- `observationType` comes from the species entry (`animal`, `human`,
  `unknown` or `blank`).
- `scientificName` is filled for `animal` and `human`, and is empty
  otherwise.
- `count` is a whole number, 1 or more, and is empty for `blank`.
- `classificationMethod` is `human`, `classifiedBy` is the person code (a
  helper's code for a tag the owner adopted, see Sharing), and
  `classificationTimestamp` is the time of the edit.
- `eventID` is empty, except when one tag is applied to a whole burst. Then
  every row in the burst gets `<deploymentID>-<first 12 hex of the burst's
  first mediaID>`. The rows stay media-level.

"Nothing in this photo" is one row with `observationType` `blank`, no
`scientificName` and no `count`.

Tag state is read from `observationType`, with no extra status column:

- A photo with no rows is untagged.
- `blank` means nothing is in it.
- Anything else is tagged.

### datapackage.json

It's rewritten whenever the CSVs change.

```json
{
  "profile": "https://raw.githubusercontent.com/tdwg/camtrap-dp/1.0/camtrap-dp-profile.json",
  "name": "sparcd-next-ana",
  "title": "Photos from Ana",
  "created": "2026-11-19T07:10:00Z",
  "contributors": [{ "title": "Ana", "role": "rightsHolder" }],
  "project": {
    "title": "Example Wildlife Lab",
    "samplingDesign": "opportunistic",
    "captureMethod": ["activityDetection"],
    "individualAnimals": false,
    "observationLevel": ["media"]
  },
  "spatial": { "type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
  "temporal": { "start": "2026-11-02", "end": "2026-11-17" },
  "taxonomic": [{ "scientificName": "Lynx rufus" }],
  "resources": [
    { "name": "deployments", "path": "deployments.csv", "profile": "tabular-data-resource", "format": "csv", "mediatype": "text/csv", "encoding": "utf-8",
      "schema": "https://raw.githubusercontent.com/tdwg/camtrap-dp/1.0/deployments-table-schema.json" },
    { "name": "media", "path": "media.csv", "...": "same shape, media-table-schema.json" },
    { "name": "observations", "path": "observations.csv", "...": "same shape, observations-table-schema.json" }
  ]
}
```

- `spatial` is a `Point` when every deployment is at one position, and
  otherwise the bounding-box `Polygon`.
- `temporal` takes its dates from the deployments' first and last times.
- `taxonomic` is required by the profile. It lists each distinct
  `scientificName` in `observations.csv`, sorted, and is `[]` when there are
  none.
- `name` is the bucket name. `title` and the contributor come from the person's
  display name, and `project.title` comes from `lab.json`.
- The published profile is the authority; this file follows it. Check a
  package with
  `uvx --with "jsonschema<4.18" frictionless validate datapackage.json`. The
  pin is needed because the 1.0 profile's `#$defs/version` reference is
  rejected by newer `jsonschema` releases.

### tagger-keys.json

The person's own Tagger keys, so they follow them to any computer. It isn't a
package resource.

```json
{ "numbers": ["Lynx rufus", null, "Ursus americanus"], "letters": { "x": "Panthera onca", "l": null, "Shift": "Canis latrans" } }
```

- A species is named by its `scientificName`, or by its `observationType` for
  the `unknown` and `blank` entries, as in `species.json`.
- `numbers` holds keys 1 to 9 in order, at most nine entries: the species the
  person put on each. null, or no entry, is a key that tags nothing. Only the
  person changes a key; nothing fills or moves one by itself. 0 always marks
  the photo with the lab's blank entry and isn't in the file.
- `letters` are the person's own letter keys, lower-case, and `Shift`, over the
  lab's `keyBinding`s. null turns one of the lab's off. `Shift`, here and in a
  `keyBinding`, is either Shift key, which tags when let go with nothing else
  pressed while it was down.
- The Tagger keeps a species on one key: giving it a key takes it off any
  other, the lab's letter included, and the species that had that key loses
  it. A lab letter given back to its own species is left out of `letters`.
- The Tagger rewrites the whole file when a key changes, with `If-Match` on
  the copy it read, and re-reads and re-applies the change on `412`, so two
  tabs don't erase each other's keys. A file that doesn't have this shape
  counts as no keys of their own, and the next change replaces it.
- **Starting it.** A Tagger tab that finds no `tagger-keys.json` writes one with
  `If-None-Match: *`, so the first tab to do it wins. It starts from
  `keys.json`, the file the Tagger app kept the keys in before 2026-12-16, which has
  the same shape:
  - Its number keys with a species were ones the person kept, and stay theirs,
    beside any letter that species has. A null number key there showed a
    common species "for now" and passed to whatever was tagged more; it starts
    as a key that tags nothing.
  - When `keys.json` is missing or has no number keys, the number keys come
    from the browser, where the Tagger app kept them per site before `keys.json`:
    those of the site with the most photos the person tagged.
  - Its letters carry over as they are.

  After that `keys.json` is never read again. A Tagger tab left open from
  before keeps rewriting it, moving number keys, and that changes nothing.

### removals.json

The uploads an admin removed, "archived" in Admin: hidden from everyone, with
nothing in the package changed or deleted. It isn't a package resource, so
other Camtrap DP readers still see every upload.

```json
{ "events": [{ "deploymentID": "juniper-draw_2026-11-17", "removed": true, "by": "eve", "at": "2026-12-21T17:02:11.000Z" }] }
```

- Events are only ever added, oldest first. The latest event of an upload
  decides: `removed: true` takes it out, `false` brings it back. `by` is the
  admin's code and `at` the gate's time.
- Only the gate writes it, for an admin (GATE.md, Removed uploads). No file
  means nothing was removed.
- The Uploader, the Tagger, the Explorer and Admin's Overview leave a removed
  upload out: its row in `deployments.csv`, its photos and its tags. Admin's
  Uploads lists it apart, with who removed it and when, to bring it back.
- Writes start from the stored rows, so a save never drops a removed upload.
- The Uploader won't save a folder into a removed upload, and a photo already
  in one stays there, as any photo stays in its first upload.

## Writing safely

- **Order:**
  1. Photo files (original, `thumb.jpg`, `view.jpg`, `camera-data.exif`).
  2. `deployments.csv`.
  3. `media.csv`.
  4. `observations.csv`.
  5. `datapackage.json` last.

  A CSV row never points at something that isn't stored yet. On the first
  write, a header-only `observations.csv` is created before `datapackage.json`.
- **One writer per bucket.** Every CSV write re-reads the file (never from a
  browser cache), merges, and writes the whole file back when the merge
  changed it. The re-read sends `If-None-Match` with the tag this page last
  read or wrote, so storage answers 304 and sends nothing when no one else has
  written the file since. It doesn't rely on `If-Match`, because Ceph answers
  412 to a quoted tag.
  - Saves hold a Web Lock named after the bucket, so the Uploader and the
    Tagger in two tabs of one browser take turns.
  - Two devices saving to one bucket at the same moment can still lose one
    save. That's an accepted limit for now.
  - A file that doesn't parse cleanly (an unclosed quote or a repeated
    column) is refused rather than rewritten.
- **Merge rules:**
  - `deployments.csv` is keyed by `deploymentID`. The Uploader widens an
    existing row's `deploymentStart` and `deploymentEnd`, sets its `uploading:`
    tag, adds new notes to its `deploymentComments`, and keeps its other
    values; an upload's last save sets the dates and
    tag as `deploymentTags` above says. Copied rows (see sharing) are only
    inserted when absent.
  - `media.csv` is keyed by `mediaID`. It's insert-only, except for the owner's
    `filePublic` rule above.
  - `observations.csv`: saving a photo's tags replaces every row with that
    `mediaID`. A page may be older than the file, in another tab or on another
    computer, so the Tagger first compares the stored tags with the ones each
    edit was made on. Where they differ, the photo's rows and `filePublic` stay
    as stored, and the person picks which tags are right. The other photos in
    the save are written. A save of a helper's tags file (Lab tagging) does the
    same, at each try.
- **Row order on write:**
  - Deployments by `deploymentID`.
  - Media by `deploymentID`, then `timestamp`, then `mediaID`.
  - Observations by `deploymentID`, then `eventStart`, then `mediaID`, then
    `observationID`.
- **Write-once photos.** Every PUT under `Media/` carries `If-None-Match: *`. A
  412 means the file is already stored, and counts as success.
  - Photos and videos go up as one PUT each, up to the gate's 256 MiB body
    limit, with no multipart. The Uploader keeps the files it has in flight
    to 192 MiB together; one bigger file goes alone.
  - Ceph ignores `If-None-Match` on CompleteMultipartUpload, so multipart
    under `Media/` would allow overwrites. The gate refuses it.
- **Checkpoints.** The Uploader writes CSV rows after the first 25 photos, then
  every 250, and at the end.
  A row is written only once all three of its files are stored.
- **Resume.** At the start, the Uploader lists `Media/` once. A photo whose
  `mediaID` is in `media.csv` is skipped. A photo with all three files stored
  but no row only gets its row. Anything else is sent.
- **Content types** are always signed: `text/csv; charset=utf-8`,
  `application/json`, `image/jpeg`, `video/mp4` and `video/quicktime`.

## Sharing

A share lets another volunteer tag one card without any access to the owner's
bucket.

lab.json's `shareLinks` says who may make one. With `admins`, the gate refuses
a volunteer's writes of `shares.json` and `shared/` in their own bucket, and
the Tagger offers Share only where `/-/whoami` says `canShare` (GATE.md), which
it never does for a login that can't upload. Links
made before keep working until they expire, and helpers' tags still come back
through them.

`shares.json` holds the recipes:

```json
{ "shares": [{
  "id": "k3…",
  "createdAt": "2026-11-19T09:00:00-07:00",
  "expiresAt": "2026-11-26T09:00:00-07:00",
  "deploymentIDs": ["juniper-draw_2026-11-17"],
  "positionDecimals": 1,
  "image": "view"
}] }
```

The share package is generated by software into `shared/<id>/`:

- `datapackage.json`:
  - Same shape as the owner's, with `licenses` from `lab.json`
    `shareLicenses`.
  - Each resource `path` is a signed URL to the sibling CSV, valid for 7 days.
  - `spatial` is computed from the rounded positions.
  - `sparcdThumbs` (a custom property) is a signed URL to `thumbs.json`.
- `deployments.csv`:
  - Shared deployments use `<share id>-<n>`, numbered from 1 in recipe order.
    The owner's ID stays in `recipe.deploymentIDs[n-1]`.
  - `latitude` and `longitude` are rounded to `positionDecimals`, and
    `coordinateUncertainty` is `8000`.
  - `locationID` and `locationName` are empty, and media rows use the same shared `deploymentID`.
  - `deploymentGroups` gets ` | share:<id>` appended (or `share:<id>` if it
    was empty).
  - `deploymentTags` leaves out `uploading:<n>`.
- `media.csv`:
  - Only `filePublic = true` photos of those deployments, and never a photo
    with a stored `human` observation, the owner's or a helper's (Lab tagging,
    below, and tags back from earlier shares).
  - The share is built from the owner's current rows, read at the moment of
    sharing.
  - `filePath` is a signed URL to `Media/<sha256>/view.jpg`.
  - `mediaComments` is kept.
- `observations.csv`: header only, with no tags.
- `thumbs.json`: `{ "<mediaID>": "<signed URL to thumb.jpg>" }`, for the grid.
  This isn't a package resource.

`shares.json` and `shared/<id>/` are written together, under the same lock as
package saves.

The link the owner copies is
`<origin>/tag/#share=<encodeURIComponent(signed URL of shared/<id>/datapackage.json)>`.
The fragment keeps the signed URL out of server logs.

A recipient tags while signed in as themselves:

- Their tags go to their own `observations.csv`.
- The deployment and media rows they tagged are copied into their own
  `deployments.csv` and `media.csv`, insert-only, so their package still
  validates.
- The Tagger opens a share only when its package is one deployment,
  `<share id>-1` with the `share:<share id>` group, the id taken from the
  link. Media rows are rebuilt from the fields a package needs; a row of
  another deployment, not `filePublic = true`, or without a 64-hex `mediaID`
  and a Camtrap DP `fileMediatype` is dropped.
- A photo already in the recipient's `media.csv` under another deployment is
  left out, so tagging a share never changes their own rows. When none are
  left, the Tagger says the photos are already in their uploads.
- Copies carry the `share:<id>` group. The Tagger lists those cards as shared
  with you.
- Copies are never the authority.
- A copied media row keeps the share's signed `filePath`, which stops working
  when the share expires (7 days). The tags and rows stay valid; only the
  picture link goes stale.
- Each save also sends their tags back to the owner (below).

### Tags back to the owner

The owner's bucket holds one drop box file per helper per share:
`shared/<share id>/tags/<helper code>.csv`.

- It holds the `observations.csv` header and the helper's current rows for
  that share's photos, with the share's deploymentIDs (`<share id>-<n>`).
- The helper's Tagger rewrites the whole file after each save of their own
  package, and as they open the share again with tags in it. A failed write
  never fails that save: it is tried once more half a minute later, and the
  next save or opening heals it. Tabs of one browser take turns, and each
  reads the rows as it sends them.
- Only that helper writes it, and only while the share is live (GATE.md). It
  isn't a package resource.
- The owner's Tagger reads the files of every share of an upload in
  `shares.json`, ended ones too, so finished work stays visible:
  - `<share id>-<n>` maps back to `recipe.deploymentIDs[n-1]`, and photos
    match by `mediaID`. A row whose photo isn't in that upload is ignored.
  - Tags are credited to the code in the file name, never the file's own
    `classifiedBy`. A file that doesn't parse is skipped.
  - When an upload was shared more than once, the later share wins for a
    photo both cover.
- A helper's tags are offered only on photos the owner hasn't tagged, and
  nothing is copied in by itself. Adopting them writes ordinary owner rows
  through the normal save, with `classifiedBy` set to the helper's code. Until
  then the photo counts as untagged.

## Lab tagging

With lab.json's `labTagging` on, everyone who can upload can tag everyone's
uploads, with nothing to share first. The lab's admins can tag them either
way. A login that can't upload still sees only what it was given (Area access, below).
An upload appears for the others as soon as its rows are in the owner's
package.

- The gate lets lab members read the owner's three tables and public photos
  (GATE.md), so nothing is copied: no share package, no signed links, and no
  rows in the helper's own package. `observations.csv` comes as stored, and so
  does `media.csv`, but for `filePublic=false` on the photos another helper
  tagged Human. `deployments.csv` is rebuilt for them: positions rounded, and no
  `share:` rows. Another helper's tags file comes with only its rows on that
  upload's photos offered to the reader, and not at all with none; a
  helper's own comes as stored.
- Only photos and videos with `filePublic=true`, no `human` observation and a
  `filePath` under `Media/<their own mediaID>/` are offered to others. A
  `human` observation counts whoever made it, the owner or any helper, and
  whoever's tags win below; the helper who made it still has the photo.
  The gate enforces a helper's: a photo with a `human` row in their tags file
  for its own upload isn't offered to anyone else.
- A helper's tags on an upload are one file in the owner's bucket,
  `tags/<deploymentID>/<helper code>.csv`: the `observations.csv` header and
  that helper's current rows for the upload, with the owner's deploymentIDs.
  This file is the only copy, so a failed write is a failed save and is
  retried. A save may add, change or take away rows only on photos offered
  to that helper, against the version it read; rows it leaves as they were
  may be on any. An upload with no photo offered to them takes no file. Each save reads the file and its ETag, replaces the rows of the
  photos edited in that save, and writes the whole file with `If-Match` (or
  `If-None-Match: *` when there was none). On a 412 it reads the file again and
  reapplies the same photos, a few times at most, then fails.
- A photo is left for a helper to tag when neither the owner nor another
  helper has tagged it. Photos they tagged themselves stay theirs to change.
- Copies already made from a share (`share:<id>` deployments) belong to the
  person who was sent the share and aren't offered again.

**Reading tags with helpers' included.** The owner's rows win, photo by photo.
For a photo the owner hasn't tagged, one helper's whole set of tags counts: the
set whose latest `classificationTimestamp` is newest, a time in the future
counting as the oldest, and on a tie the code that sorts first. A helper who
untags a photo withdraws only their own set, and the next helper's counts.

`helperObservations` in `@sparcd/bucket` is the one reader of these files,
shares' included. It keeps only a row's `observationType`, `scientificName`,
`count` and `classificationTimestamp`, checked as for a share's drop box, and
rebuilds the rest from the owner's media row and the code in the file's name,
which is the `classifiedBy`. `eventID` is empty. A file it can't use is
skipped. An animal the lab has since renamed or taken off its list keeps the
name it was tagged with in a `tags/<deploymentID>/` file; in a share's it counts
only if the owner has tagged it too. The owner's Tagger offers them to adopt, which writes ordinary owner
rows. The Explorer and the Admin app count them without adopting.

## Area access

Most people see only their own uploads. An admin sees and tags everyone's.
Admin gives the others one of three kinds, and picks the areas and sites of
others' uploads each sees:

- A **volunteer** uploads and tags their own, and also sees and tags others'
  uploads at the sites picked: `canUpload` `true`, `areaAccess` `tag`.
- A **Tagger** tags others' uploads at the sites picked and uploads nothing:
  `canUpload` `false`, `areaAccess` `tag`.
- A **partner** is read-only, an Explorer login that sees the sites picked:
  `canUpload` `false`, `areaAccess` `view`.

These are fields of the person's record (GATE.md, People and buckets), set in
Admin. An upload is given when its area is in the person's `areas`, or its
site's `locationID` is in their `sites`. An upload's area is its site's
`area:` group in the lab's exact site list; for a site a volunteer added, the
`area:` group the upload was made with. A whole area given covers sites added
to it later.

`dataFrom` and `dataTo`, both optional, limit what is given to photos taken
on those days and between, by the date a photo's `timestamp` is written with.
They don't limit the login itself, nor anyone's own uploads. A photo whose
`timestamp` isn't written as under Times, or is on a day that doesn't exist,
is outside any dates, and so is an upload whose `deploymentEnd` is before
its `deploymentStart`.

The gate serves the owner's files filtered to the uploads given and the
photos in those dates, in the same layout lab tagging uses (GATE.md, Area
access): `deployments.csv` rebuilt with rounded positions, the allowed rows
of `media.csv` and `observations.csv`, their public photos and their
`tags/<deploymentID>/` files. An observation on a photo comes only with that
photo, and one on none, an event's, with its upload and, given dates, by its
`eventStart`. A volunteer or Tagger who tags writes their own
`tags/<deploymentID>/<code>.csv` exactly as under lab tagging, and is read
back the same way, whole, even rows outside what they're given now. A
Tagger's only other write is `tagger-keys.json` in its own bucket, its
Tagger keys. Taking a site off the lab's list takes nothing away: a site
given by `locationID` stays given, and an upload at a site not on the list
counts in the area it was made with.
Nothing is copied, and the bucket layout is the same. While lab tagging is
on, everyone who can upload sees everything it offers, whatever they were
given and on any day. Taggers and partners see only what they were given with
it on or off.
