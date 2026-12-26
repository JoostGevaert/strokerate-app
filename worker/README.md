# Publish service (publish.strokerate.app)

A Cloudflare Worker that takes an anonymized outing `.parquet` from /dash's Publish
button and stores it in the public R2 bucket behind `data.strokerate.app`.
The site itself stays static; this is the only server-side part.

- `src/publish.js`: the endpoints (below) and the delete tokens.
- `src/catalog.js`: the bucket as a [Portolan](https://github.com/portolan-sdi/portolan-spec) catalog (STAC 1.1): catalog.json, the `outings` collection, one STAC item per listed outing, and the README.md/AGENTS.md files. `src/thumbnail.png` is the collection's thumbnail (`tools/catalog-thumbnail.mjs`).
- `src/index.js`: the Worker's entry point.
- `../site/js/anonymize.js`: anonymizing in the browser, and `anonymityProblems()`, the
  check the Worker runs on the file's metadata before it stores anything.
- Tests: `node --test test/worker.test.mjs test/anonymize.test.mjs` (from the repo root,
  with an in-memory bucket).

| Request | Does |
| --- | --- |
| `POST /outings?listed=1` (or `0`), body = the `.parquet`, header `CF-Turnstile-Token` | Checks it is anonymized, stores `outings/<id>/<id>.parquet`; if listed, writes its STAC item and links it from `outings/collection.json`. Returns `{ id, token, url, listed }`. |
| `POST /outings/<id>/list`, header `Authorization: Bearer <token>` | Adds an unlisted outing to the catalog (the file stays where it is, so its link keeps working). |
| `DELETE /outings/<id>`, header `Authorization: Bearer <token>` | Unpublishes: deletes the file, its item and its link. |

An `<id>` reads like the outing's anonymized file name plus a random part, e.g. `4xplus_11.9km_1h11m_2m59split_Xk3J9aQ2bLw` (site/js/names.js `outingSlug`; `+` is spelled `plus`, an 8+ is `8`). The random part keeps unlisted outings unguessable and ids unique.

The bucket is a static Portolan catalog, written by the Worker (the fixed files on the first listed publish):

```
catalog.json  README.md  AGENTS.md
outings/collection.json  README.md  AGENTS.md  thumbnail.png
outings/<id>/<id>.parquet     every published outing (random 16-character id)
outings/<id>/<id>.json        its STAC item, only when listed in open data
```
`portolan check` passes on it (checked with portolan-cli on a local copy). Two things it flags: with exactly one listed outing it reports an error (it wants a single file as a collection asset, not an item), which goes away from the second; and the files use native Parquet geospatial statistics but no bbox covering column (a warning).
Only a SHA-256 hash of each delete token is kept, in the file's custom metadata.
A public bucket on a custom domain can't be listed, so unlisted outings are only
found by their link.

Published data is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credit "strokerate.app contributors".

## Share links with the outing's own link preview

Copy link gives `https://share.strokerate.app/<id>`, served by this Worker (`src/share.js`).
Link previews (WhatsApp, Signal, Slack…) don't run JavaScript, so the page carries
the outing's own Open Graph tags: a title like `1x · 11.9 km in 1:11:10`, the numbers
as description, and a 1200×630 picture. People who open the link go straight on to
`strokerate.app/dash/?pub=<id>` (those links keep working, with the generic card).

The picture is drawn in the publisher's browser right after publishing (`site/js/link-preview.js`,
from the anonymized file) and sent with `POST /outings/<id>/card` and the delete token.
The Worker only checks it is a 1200×630 PNG under 512 KB, and keeps it at `.cards/<id>.png`
in the bucket; Unpublish deletes it. Outings without one get `strokerate.app/share.png`.

`wrangler deploy` adds the `share.strokerate.app` custom domain (its DNS record too).

## One-time setup (Cloudflare dashboard)

1. **R2 bucket**: R2 → Create bucket, name `strokerate-outings`, Location → Specify
   jurisdiction → **EU** (can't be changed later).
   - Settings → Custom Domains → connect `data.strokerate.app`. Leave the r2.dev URL off.
   - Settings → CORS policy:
     ```json
     [{ "AllowedOrigins": ["*"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag"], "MaxAgeSeconds": 86400 }]
     ```
2. **Turnstile**: Turnstile → Add widget, name `strokerate.app publish`, hostname
   `strokerate.app`, mode Managed. Put the **site key** in `TURNSTILE_SITEKEY` in
   `site/js/publish.js` (it is public; the Publish button stays hidden while it is empty).
   Keep the **secret key** for step 3.
3. **Deploy the Worker**, from this folder on a computer with Node.js:
   ```sh
   npx wrangler login
   npx wrangler deploy                      # creates publish.strokerate.app too
   npx wrangler secret put TURNSTILE_SECRET # paste the Turnstile secret key
   ```
4. **Deploys from GitHub** (`.github/workflows/worker.yml`): every push to main that
   touches `worker/`, `site/js/` or `site/vendor/hyparquet/` runs the tests and deploys. Pull
   requests run the tests and a dry-run bundle, without any secret.
   - Cloudflare → Manage Account → Account API Tokens → Create Token → Custom token,
     as narrow as it can be: Account · Workers · Editor (updates existing Workers; can't
     create or delete) and Zone · Workers Routes · Edit, zone resources strokerate.app only.
     No R2 permission: the Worker uses its binding. A deploy that adds a new custom
     domain may need one `npx wrangler deploy` by hand.
   - GitHub → Settings → Environments → `cloudflare`: deployment branches `main` only, and
     environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (Workers &
     Pages overview). Only the deploy job on main can read them.
   The Turnstile secret stays on Cloudflare; deploys keep it. By hand still works:
   `npx wrangler deploy` from this folder.

Limits: 32 MB per outing (a 3-hour outing is about 13 MB), 5 publishes per minute
per IP address (`ratelimits` in `wrangler.toml`). Worker logs: Workers → strokerate-publish → Logs.

## Testing against a local Worker

```sh
cd worker && npx wrangler dev --port 8787 --var ALLOWED_ORIGINS:http://localhost:8000
cd site && python3 -m http.server 8000
```
Then, in the browser console on http://localhost:8000/dash/:
`localStorage['strokerate-publish-api'] = 'http://localhost:8787'` (shows Publish
without Turnstile). Remove it again with `localStorage.removeItem('strokerate-publish-api')`.
