# SPARC'd Next: follow-ups

## Deferred from the access-model release

- Helper tags files are read whole into memory before they're filtered; stream them instead.
- `TABLE_CACHE_BYTES` counts only the rows the gate keeps; charge each table's header and the photo index to it too.
- A people refresh that fails after an admin change is only logged, so a pause or narrower access waits for the next poll; fail closed instead.
- Lab tagging and admins get `media.csv` and `observations.csv` as stored; check them as area access does.
- A photo read before access to it ends stays in that browser's private cache for up to 2 hours. Decided: the price of stable presigned links.
- The gate strips Caddy's `-gzip`, `-zstd` or `-br` from any tag it's sent. Accepted: S3 ETags are hex, so a real tag never ends in one.
