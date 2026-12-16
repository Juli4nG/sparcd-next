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

## Deferred from Taggers, site grants and dates

- A Tagger's key changes can't be stored, since the gate takes no write into its own bucket: the Tagger's Keys dialog says it couldn't save them and they last only on that computer. Keep a Tagger's keys on the computer without the warning, or let the gate take its `keys.json`.
- With dates, `observations.csv` keeps only rows on photos the caller may see, so a `human` row on a photo that isn't offered drops out; without dates every row of an allowed upload stays. Decide whether undated views should leave those rows out too.
- The Explorer and the Tagger don't say that a person with dates sees only photos taken in them; show the range where the data is.
- A Tagger has no end-to-end test through the gate and the Tagger; add a Playwright case that tags an upload as one.
- Keeping each row's day, and each observation's photo, for dated views adds about 14 MiB of peak heap to a filtered read of 50,000 photos and 25,000 observations (93 to 108 MiB in the gate test); keep them only once a caller with dates asks.
