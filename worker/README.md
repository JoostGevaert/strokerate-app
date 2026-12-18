# Publish service (publish.strokerate.app)

A Cloudflare Worker that takes an anonymized outing `.parquet` from /dash's Publish
button and stores it in the public R2 bucket behind `r2.eu.strokerate.app`.
The site itself stays static; this is the only server-side part.

- `src/publish.js`: the endpoints (below), the delete tokens and `index.json`.
- `src/index.js`: the Worker's entry point.
- `../site/js/anonymize.js`: anonymizing in the browser, and `anonymityProblems()`, the
  check the Worker runs on the file's metadata before it stores anything.
- Tests: `node --test test/worker.test.mjs test/anonymize.test.mjs` (from the repo root,
  with an in-memory bucket).

| Request | Does |
| --- | --- |
| `POST /outings?listed=1` (or `0`), body = the `.parquet`, header `CF-Turnstile-Token` | Checks it is anonymized, stores `outings/<id>.parquet`, adds it to `index.json` if listed. Returns `{ id, token, url, listed }`. |
| `POST /outings/<id>/list`, header `Authorization: Bearer <token>` | Adds an unlisted outing to `index.json`. |
| `DELETE /outings/<id>`, header `Authorization: Bearer <token>` | Unpublishes: deletes the file and its `index.json` entry. |

The bucket holds `outings/<id>.parquet` (random 16-character ids) and `index.json`
(`{ format, licence, attribution, base_url, outings: [{ id, path, published, distance_m, sec, strokes, phone, bytes }] }`).
Only a SHA-256 hash of each delete token is kept, in the file's custom metadata.
A public bucket on a custom domain can't be listed, so unlisted outings are only
found by their link.

Published data is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credit "strokerate.app contributors".

## One-time setup (Cloudflare dashboard)

1. **R2 bucket**: R2 → Create bucket, name `strokerate-outings`, Location → Specify
   jurisdiction → **EU** (can't be changed later).
   - Settings → Custom Domains → connect `r2.eu.strokerate.app`. Leave the r2.dev URL off.
   - Settings → CORS policy:
     ```json
     [{ "AllowedOrigins": ["*"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["Content-Length", "Content-Range", "ETag"], "MaxAgeSeconds": 86400 }]
     ```
2. **Turnstile**: Turnstile → Add widget, name `strokerate.app publish`, hostname
   `strokerate.app`, mode Managed. Put the **site key** in `TURNSTILE_SITEKEY` in
   `site/dash/publish.js` (it is public; the Publish button stays hidden while it is empty).
   Keep the **secret key** for step 3.
3. **Deploy the Worker**, from this folder on a computer with Node.js:
   ```sh
   npx wrangler login
   npx wrangler deploy                      # creates publish.strokerate.app too
   npx wrangler secret put TURNSTILE_SECRET # paste the Turnstile secret key
   ```
   Redeploy with `npx wrangler deploy` after changing anything in `worker/` or `site/js/anonymize.js`.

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
