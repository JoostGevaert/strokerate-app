# strokerate-app
Offline rowing computer for your phone: stroke rate, split and more. Free, open source, no ads.

## The app

`site/` is the app, served at https://strokerate.app. Mount the phone firmly in the boat at any angle and tap Start: stroke rate comes from the accelerometer, split, average split and distance from GPS. Hold the button for a second to stop. Every outing keeps all raw sensor samples on the phone; save one as a single `.parquet` file from the settings panel.

- `site/js/stroke-detector.js`: the app's stroke detection. Smooths out hull vibration, finds the boat's fore-aft axis, decides which way is forward from the stroke's timing, and counts a stroke at each catch (the boat's sharp braking dip) that is followed by a drive. Ignores the phone being handled.
- `site/js/rate.js`: stroke rate from the stroke times: the average over the last 3 strokes, starting afresh after a pause of more than 6 s.
- `site/js/stroke-peak.js`: the earlier detector (one peak per stroke, catch or drive), kept for comparison in /dash.
- `site/js/speed.js`: GPS speed averaged over 5 s, distance, and the 5 s dropout rule.
- `site/js/recorder.js`: raw samples to IndexedDB, export as one `.parquet` (or a zip of CSV files).
- `site/js/app.js`: wires them to the display.
- `site/mockup/`: the early design mock-up with simulated numbers (no longer linked from the app).
- `site/record/`: a bare raw-data recorder.
- `site/dash/`: outing dashboard (strokerate.app/dash). Drop an outing `.parquet` from the app's Save button, or open one recorded in the same browser. It shows the GPS track, rate and split, the stroke, and a replay of the app's display, all with the stroke detector the app uses on the water (`site/js/stroke-detector.js`, its own settings). uPlot and MapLibre GL JS are vendored in `site/dash/vendor/` (MIT and BSD-3). The map uses OpenFreeMap vector tiles (no account or key).
- `site/stroke-detector/`: stroke detector workbench (strokerate.app/stroke-detector). The same outings as the dashboard (same browser storage), or a dropped `.parquet`. Compares the detectors (at the catch as in the app, at the peak from PR 12, the old one) against an offline reference rate, with the fore-aft and raw acceleration, and sliders that try other settings live. Settings there change only that page: a better detector reaches the app and the dashboard by pull request. `/dash` links to it at the playhead (`?outing=…&t=<s>`).
- `site/js/parquet.js`: one outing as a single tidy GeoParquet file. hyparquet-writer and the hyparquet reader (MIT) are vendored as one plain ES module in `site/vendor/hyparquet/`, rebuilt with `tools/vendor-hyparquet.sh`.

### Outing Parquet file

`strokerate-<start>.parquet` holds a whole outing in one table: one row per motion sample, in time order (`time`, UTC). The GPS columns (`gps_time`, `gps_fix_time`, `lat`, `lon`, `accuracy_m`, `altitude_m`, `altitude_accuracy_m`, `speed_mps`, `heading_deg`, `geometry`) are filled on the sample where a fix arrived and empty on the rest; a fix with no motion sample within 100 ms gets a row of its own. `geometry` is a point (lon/lat, WGS 84) with both the native Parquet GEOMETRY type and GeoParquet 1.1 `geo` metadata, so DuckDB, QGIS/GDAL and GeoPandas read it as geometry. Outing info (start, end, phone, strokes, distance) is in the file's key-value metadata under `strokerate`:

```sql
select * from 'strokerate-2026-12-16T10-00-00.parquet' where geometry is not null;  -- the GPS track
select decode(value)::json from parquet_kv_metadata('strokerate-2026-12-16T10-00-00.parquet') where decode(key) = 'strokerate';
```

### Publishing outings (open data)

/dash's Publish button (cloud icon) puts an anonymized copy of an outing in a public bucket, `https://data.strokerate.app`, under CC BY 4.0 (credit "strokerate.app contributors"). *Publish as open data* adds it to the bucket's [Portolan](https://github.com/portolan-sdi/portolan-spec) catalog (STAC 1.1), `https://data.strokerate.app/catalog.json`; *Get unlisted share link* leaves it out of the catalog, for anyone with its `strokerate.app/dash/?pub=<id>` link. The browser that published it can copy the link, publish it as open data too, or Unpublish. The same anonymized file is in the Download menu as *Anonymized .parquet*.

`site/js/anonymize.js` does the anonymizing before anything leaves the phone: the track moves to start at 0° N 0° E ([Null Island](https://en.wikipedia.org/wiki/Null_Island)) with its shape and length kept, times start at 1970-01-01 00:00 UTC (the [Unix epoch](https://en.wikipedia.org/wiki/Unix_time)), altitude is dropped and the session info keeps only start, end, strokes, distance and Android/iOS. The motion data stays as recorded. The publish service in `worker/` (a Cloudflare Worker, see `worker/README.md`) checks that again from the file's column statistics, then stores it.

```sql
select unnest(links, recursive := true) from read_json('https://data.strokerate.app/outings/collection.json');  -- the listed outings (rel = 'item')
select * from 'https://data.strokerate.app/outings/<id>/<id>.parquet' limit 10;                                  -- one outing
```

Run the tests with `node --test test/*.mjs`. `test/stroke-real.test.mjs` and `test/stroke-detector.test.mjs` check stroke detection on excerpts of a real outing (`test/fixtures/`). To see how the detector does on an outing you saved, run `node tools/replay.mjs strokerate-<start>.parquet > strokes.csv`: one row per stroke with the rate the display would show.

Pushes to `main` that touch `site/` deploy it via `.github/workflows/pages.yml`. Installed copies update themselves: the service worker (`site/sw.js`) loads the page and its scripts from the network whenever the phone is online, and falls back to its cached copy when offline. Nothing needs bumping for a release.

## Working with Claude Code

`.claude/settings.json` enables [Matt Pocock's skills](https://github.com/mattpocock/skills) plugin (`mattpocock-skills` from the official Claude plugin marketplace). Claude Code offers to install it when you trust this folder. `AGENTS.md` is the agents' entry point (Claude Code reads it too); it points to the rules in `docs/agents/`. Issues are tracked in GitHub Issues.
