# SPARC'd Next: follow-ups

## Deferred from the access-model release

- Helper tags files are read whole into memory before they're filtered; stream them instead.
- `TABLE_CACHE_BYTES` counts only the rows the gate keeps; charge each table's header and the photo index to it too.
- A people refresh that fails after an admin change is only logged, so a pause or narrower access waits for the next poll; fail closed instead.
- Lab tagging and admins get `media.csv` and `observations.csv` as stored; check them as area access does.
- A photo read before access to it ends stays in that browser's private cache for up to 2 hours. Decided: the price of stable presigned links.
- The gate strips Caddy's `-gzip`, `-zstd` or `-br` from any tag it's sent. Accepted: S3 ETags are hex, so a real tag never ends in one.
- Area access builds a filtered `media.csv` from a read of its own, not the one that allowed the request, so a row moved into an allowed upload within the 30 s cache shows; the caller may see that upload anyway. Build it from the same read.
- A settings listing steps over `access/` by starting after `access0`, so a key named exactly `access0` is never listed; start just before it.
- A view-only login's settings listing names `sites.csv` even while `access/sites.csv` can't be read and its GET is refused; leave it out then.
- A listing of one's own bucket goes upstream as asked, so it can list or group keys the gate's path guard refuses to GET; drop them from it.

## Deferred from the species-first keys

- Opening the Tagger first in a new browser starts `tagger-keys.json` without the number keys another browser still keeps only in its local storage; bring them in when that browser next opens the Tagger and the file has no number keys.
