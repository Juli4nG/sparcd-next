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

## Deferred from share links

- A photo tagged through a share link can't be uploaded by the helper later: its row keeps it out (FORMAT.md, Resume), and the Done screen says it is in an upload someone shared. Undecided: moving it to their own upload would send no tags of theirs back to the owner any more, would count the photo in two packages, and could make public one the owner has since tagged Human.

## Deferred from Taggers, site grants and dates

- The Explorer and the Tagger don't say that a person with dates sees only photos taken in them; show the range where the data is.
- A Tagger has no end-to-end test through the gate and the Tagger; add a Playwright case that tags an upload as one.
- Keeping each row's day and photo for filtered views adds about 14 MiB of peak heap to a filtered read of 50,000 photos and 25,000 observations (93 to 108 MiB in the gate test); keep days only once a caller with dates asks.
- The first request for someone else's photos reads every helper's tags file in that bucket for Human tags, and a save reads the stored file to compare rows. Fine at a few helpers per upload; index Human tags per upload if owners collect many large files.
- A request already in flight when an admin changes a person's grant finishes under the grant it started with. Check the grant again before answering.
- The Admin API checks areas and sites against the gate's copy of the site list. A save on the Sites page renews it, but a list put another way, such as `settings put` from the CLI, counts only once that copy is 30 s old. Read the list fresh on a save that names a site.
- A listing of someone's `tags/` comes in one page and ignores `max-keys`, `start-after` and `continuation-token`. Page it if an owner's tags files pass a thousand.
- The gate keeps what a helper's tags file says under its listing's ETag, since on MinIO with SSE-C a listing's ETag isn't the one a GET gives, so a save between the listing and the read is missed until the file changes again. Decided: only the file's author can cause it, and they can reveal the photo anyway by removing their own Human tag.
- A listing of `tags/` and a later GET or HEAD of a tags file can see two versions of it, so a file listed may answer 404 once its last visible row is gone. The Tagger reads that as no file.
- The filtered `sites.csv` trusts the stored file's header to name `locationID` and `deploymentGroups`, since settings writes check it; refuse a file without them.

## Deferred from the species-first keys

- Opening the Tagger first in a new browser starts `tagger-keys.json` without the number keys another browser still keeps only in its local storage; bring them in when that browser next opens the Tagger and the file has no number keys.

## Deferred from the video player

- A video in the Tagger whose link expires while open errors, and BigPhoto swaps the player for its still and "This video can't play in this browser."; sign the link again and keep the player, as a photo does.

## Deferred from the upload count

- `uploading:<n>` belongs to the upload, not to a folder. Two runs for the same site and date at once: the one that finishes first clears the tag (and may drop a row it thinks it made) until the other's next save puts it back; if that tab closes first, the count is lost. A different folder finishing also clears a count an earlier unfinished folder left. Fixing it needs a record per folder.
- Removing an empty row this run made can land in deployments.csv and fail on datapackage.json, leaving its `spatial` and `temporal` wider than the rows until the next save.
- Non-admins can read the planned count in deployments.csv through the gate; the Uploader shows it only to the uploader and admins.
