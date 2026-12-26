# strokerate.app

Offline rowing computer for your phone: stroke rate, split and more. Free, open source, no ads.

Open **[strokerate.app](https://strokerate.app)** on your phone and install it from the banner (or the browser menu). Mount the phone firmly in the boat at any angle, pick your boat and tap Start. Hold the button for a second to stop.

## Features

- **Stroke rate** from the phone's accelerometer, at any mounting angle, counted at each catch. Strokes count only while the boat moves.
- **Split, average split and distance** from GPS.
- **Works offline** on the water, with the screen kept on and display colors readable in sunlight.
- **Data stays on your phone** with all raw sensor samples. Download an outing as a single `.parquet` file.
- **Share an outing** with an unlisted link, anonymized, with a preview picture of the track and numbers in chat apps.
- **Help improve stroke detection** by publishing your outings as open data: anonymized, under CC BY 4.0, for anyone to test stroke detectors on.
- **Dashboard** at [strokerate.app/dash](https://strokerate.app/dash): look back on an outing with its track on a map, stroke rate and split over time, each stroke from catch through drive and release to recovery, tables per stroke and per 500 m, and a replay of what the app showed on the water.
- **Stroke detector workbench** at [strokerate.app/stroke-detector](https://strokerate.app/stroke-detector): make your own version of the stroke detector, by tuning its parameters or editing its code, and compare it with the current one on any outing.

## Outing file format

An outing `.parquet` (for example `2026-12-16T10-18_1x_11.9km_1h11m_2m59split_outing.parquet`) holds the whole outing in one table: one row per motion sample, in time order (`time`, UTC). The GPS columns (`gps_time`, `gps_fix_time`, `lat`, `lon`, `accuracy_m`, `altitude_m`, `altitude_accuracy_m`, `speed_mps`, `heading_deg`, `geometry`) are filled on the sample where a fix arrived and empty on the rest. A fix with no motion sample within 100 ms gets a row of its own. `geometry` is a point (lon/lat, WGS 84) with both the native Parquet GEOMETRY type and GeoParquet 1.1 `geo` metadata, so DuckDB, QGIS/GDAL and GeoPandas read it as geometry. Outing info (start, end, phone, boat, summary) is in the file's key-value metadata under `strokerate`:

```sql
select * from 'outing.parquet' where geometry is not null;  -- the GPS track
select decode(value)::json from parquet_kv_metadata('outing.parquet') where decode(key) = 'strokerate';
```

## Sharing and publishing outings

Publishing puts an anonymized copy of an outing in a public bucket, `https://data.strokerate.app`, under CC BY 4.0 (credit "strokerate.app contributors"). *Publish as open data* adds it to the bucket's [Portolan](https://github.com/portolan-sdi/portolan-spec) catalog (STAC 1.1), `https://data.strokerate.app/catalog.json`. *Get unlisted share link* leaves it out of the catalog, for anyone with its link. The browser that published it can copy the link, publish it as open data too, or unpublish it. The same anonymized file is in /dash's Download menu.

Anonymizing happens before anything leaves the phone: the track moves to start at 0° N 0° E ([Null Island](https://en.wikipedia.org/wiki/Null_Island)) with its shape and length kept, times start at 1970-01-01 00:00 UTC (the [Unix epoch](https://en.wikipedia.org/wiki/Unix_time)), altitude is dropped, and the phone is reduced to Android or iOS. The motion data stays as recorded. The publish service checks that again from the file's column statistics, then stores it.

```sql
select unnest(links, recursive := true) from read_json('https://data.strokerate.app/outings/collection.json');  -- the listed outings (rel = 'item')
select * from 'https://data.strokerate.app/outings/<id>/<id>.parquet' limit 10;                                  -- one outing
```

## Repo structure

```
strokerate-app/
├── site/                       # the app, served at strokerate.app (GitHub Pages)
│   ├── index.html              # the app: display, settings panel, outing list, install banner
│   ├── app.css                 # its styles
│   ├── sw.js                   # service worker: network first, cached copy offline
│   ├── manifest.webmanifest    # install name, icons, share target for .parquet files
│   ├── js/                     # the app, and what /dash and /stroke-detector share with it
│   │   ├── app.js              # wires the sensors to the display
│   │   ├── look.js             # layout, colors and the settings panel
│   │   ├── install.js          # installing the app
│   │   ├── stroke-detector.js  # finds each stroke at the catch (the stroke detector used on the water); its PARAMETERS become the workbench's sliders
│   │   ├── stroke-rate.js      # stroke rate from the stroke times (average of the last 3)
│   │   ├── moving.js           # strokes count only while GPS says the boat moves
│   │   ├── speed.js            # split, speed and distance from GPS
│   │   ├── outing.js           # reads an outing and replays it: strokes, speed, pieces
│   │   ├── detect-pool.js      # runs the stroke detector in the background (Web Workers)
│   │   ├── recorder.js         # keeps every raw sample on the phone (IndexedDB)
│   │   ├── parquet.js          # an outing as one GeoParquet file
│   │   ├── anonymize.js        # anonymizing, and the bar for open data
│   │   ├── publish.js          # publishing, shared by the app and /dash
│   │   ├── boats.js            # boat classes and the boat picker
│   │   ├── summary.js          # an outing's summary statistics
│   │   └── link-preview.js     # the link preview picture of a published outing
│   ├── dash/                   # the dashboard (strokerate.app/dash); map tiles from OpenFreeMap
│   ├── stroke-detector/        # the stroke detector workbench (strokerate.app/stroke-detector); edited code runs walled off (sandbox.js)
│   ├── public/                 # the example outing
│   └── vendor/                 # third-party libraries
│       ├── hyparquet/          # Parquet reader and writer (MIT), built by tools/vendor-hyparquet.sh
│       ├── uplot/              # plots on /dash and /stroke-detector (MIT)
│       ├── maplibre/           # the map on /dash (MapLibre GL JS, BSD-3)
│       └── code-editor/        # CodeJar and Prism (MIT): the code editor on /stroke-detector, by tools/vendor-code-editor.sh
├── worker/                     # publish service (Cloudflare Worker, R2 bucket), see worker/README.md
├── test/                       # node --test, with excerpts of real outings in fixtures/
├── tools/                      # replay an outing, make the example, vendor libraries
├── docs/agents/                # rules for coding agents, reached from AGENTS.md
├── .github/workflows/          # tests, Pages deploy, Worker deploy
├── CONTRIBUTING.md             # proposing a better stroke detector, and other changes
├── AGENTS.md                   # entry point for coding agents
└── GLOSSARY.md                 # the project's words
```

## Development

The site is plain static HTML with ES modules and plain CSS: no build step and no npm dependencies. Serve `site/` with any static server.

- Run the tests with `node --test test/*.mjs`. The stroke tests use excerpts of real outings in `test/fixtures/`.
- `node tools/replay.mjs <outing>.parquet > strokes.csv` shows how the stroke detector does on a saved outing: one row per stroke, with the stroke rate the display would show.
- Pushes to `main` that touch `site/` deploy it. Installed copies update themselves: the service worker loads the page from the network whenever the phone is online, so nothing needs bumping for a release.
- The Worker deploys from `main` too (`.github/workflows/worker.yml`).

## Working with agents

`AGENTS.md` is the entry point for coding agents (Claude Code reads it too) and points to the rules in `docs/agents/` and the words in `GLOSSARY.md`. `.claude/settings.json` enables [Matt Pocock's skills](https://github.com/mattpocock/skills) (`mattpocock-skills` from the official Claude plugin marketplace). Issues are tracked in GitHub Issues.

## License

Code: [Apache 2.0](LICENSE). Published outings: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
