// The open dataset as a Portolan catalog (https://github.com/portolan-sdi/portolan-spec):
// a static STAC 1.1 catalog in the bucket, kept current by the publish Worker.
//
//   catalog.json, README.md, AGENTS.md          the root
//   outings/collection.json, README.md, AGENTS.md, thumbnail.png
//   outings/<id>/<id>.parquet                    every published outing (listed or not)
//   outings/<id>/<id>.json                       its STAC item, only when listed in open data
//
// Shared-by-link outings sit in the same place, so "Add to open data" doesn't
// move the file and an earlier link keeps working; they just have no item, and
// collection.json doesn't link them. Everything links relatively, except the
// root's self link, which names where the catalog lives.

export const PORTOLAN = 'https://schemas.portolan-sdi.org/portolan/v0.4.0/schema.json';
const FILE_EXT = 'https://stac-extensions.github.io/file/v2.1.0/schema.json';
const TABLE_EXT = 'https://stac-extensions.github.io/table/v1.2.0/schema.json';
const REPO = 'https://github.com/JoostGevaert/strokerate-app';
export const COLLECTION = 'outings';
export const fileKey = (id) => `${COLLECTION}/${id}/${id}.parquet`;
// SHA-256 as a multihash (0x12 = sha2-256, 0x20 = 32 bytes), as the file extension wants.
export async function multihash(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return '1220' + [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const itemKey = (id) => `${COLLECTION}/${id}/${id}.json`;
export const collectionKey = `${COLLECTION}/collection.json`;

// All anonymized outings start at Null Island on 1 Jan 1970, and the Worker
// refuses anything beyond 2° or 2 days of that (anonymize.js), so the
// collection's extent is fixed.
const BBOX = [-2, -2, 2, 2];
const T0 = '1970-01-01T00:00:00Z', T1 = '1970-01-03T00:00:00Z';

const PROVIDERS = [{ name: 'strokerate.app', roles: ['producer', 'licensor', 'processor', 'host'], url: REPO, description: 'Outings recorded and published by people rowing with strokerate.app. Questions and takedown requests: GitHub issues.' }];

const json = 'application/json';
const md = (rel, title) => ({ rel, href: rel === 'agents' ? './AGENTS.md' : './README.md', type: 'text/markdown', title });

export const COLUMNS = [
  ['time', 'timestamp[us, tz=UTC]', 'When the motion sample was taken. Anonymized: the outing starts at 1970-01-01 00:00:00 UTC.'],
  ['interval_ms', 'float', 'The phone\'s motion sampling interval, ms.'],
  ['ax', 'float', 'Acceleration along the phone\'s x axis without gravity, m/s².'],
  ['ay', 'float', 'Acceleration along the phone\'s y axis without gravity, m/s².'],
  ['az', 'float', 'Acceleration along the phone\'s z axis without gravity, m/s².'],
  ['gx', 'float', 'Acceleration along the phone\'s x axis including gravity, m/s². The stroke detector uses these.'],
  ['gy', 'float', 'Acceleration along the phone\'s y axis including gravity, m/s².'],
  ['gz', 'float', 'Acceleration along the phone\'s z axis including gravity, m/s².'],
  ['rot_alpha', 'float', 'Rotation rate around the phone\'s z axis, deg/s.'],
  ['rot_beta', 'float', 'Rotation rate around the phone\'s x axis, deg/s.'],
  ['rot_gamma', 'float', 'Rotation rate around the phone\'s y axis, deg/s.'],
  ['gps_time', 'timestamp[us, tz=UTC]', 'When the GPS fix reached the phone, on the same clock as time. Null on rows without a fix.'],
  ['gps_fix_time', 'timestamp[us, tz=UTC]', 'When the GPS took the fix, aligned to the same clock. Null on rows without a fix.'],
  ['lat', 'double', 'Latitude of the fix, degrees. Anonymized: the track is moved so it starts at 0° N 0° E, keeping its shape and length.'],
  ['lon', 'double', 'Longitude of the fix, degrees, moved the same way.'],
  ['accuracy_m', 'float', 'Horizontal accuracy the phone gave for the fix, m.'],
  ['altitude_m', 'float', 'Always null: altitude is removed when anonymizing.'],
  ['altitude_accuracy_m', 'float', 'Always null: removed with the altitude.'],
  ['speed_mps', 'float', 'Speed the phone\'s GPS reported, m/s.'],
  ['heading_deg', 'float', 'Direction of travel the GPS reported, degrees clockwise from north.'],
  ['geometry', 'binary', 'The fix as a WKB point (lon, lat), WGS 84; native Parquet GEOMETRY with GeoParquet 1.1 metadata.'],
].map(([name, type, description]) => ({ name, type, description }));

export function catalogJson(base) {
  return {
    type: 'Catalog',
    stac_version: '1.1.0',
    stac_extensions: [PORTOLAN],
    id: 'strokerate-open-data',
    title: 'strokerate.app open data',
    description: 'Anonymized rowing outings recorded with strokerate.app, a free phone rowing computer: every accelerometer sample and GPS fix, one GeoParquet file per outing. Tracks are moved to start at Null Island (0° N 0° E) and times to 1 Jan 1970.',
    links: [
      { rel: 'self', href: base + '/catalog.json', type: json },
      { rel: 'root', href: './catalog.json', type: json, title: 'strokerate.app open data' },
      { rel: 'child', href: './' + collectionKey, type: json, title: 'Rowing outings' },
      md('agents', 'Guidance for AI agents'),
      md('describedby', 'Human-readable documentation'),
    ],
  };
}

// The collection, with an item link for every listed outing:
// [{ id, title, distance_m, sec }]. thumb: { size, checksum } of thumbnail.png, when known.
// Each link carries the outing's distance and duration, and 'strokerate:totals'
// adds them up, so a page can show how much open rowing data there is with one fetch.
export function collectionJson(items, { licence = 'CC-BY-4.0', updated = new Date().toISOString(), thumb } = {}) {
  return {
    type: 'Collection',
    stac_version: '1.1.0',
    stac_extensions: [PORTOLAN, FILE_EXT, TABLE_EXT],
    id: COLLECTION,
    title: 'Rowing outings',
    description: 'One anonymized rowing outing per item, as a GeoParquet file with one row per motion sample (about 60 a second) and the GPS columns filled where a fix arrived (about once a second). Outing info (start, end, strokes, distance) is in each file\'s key-value metadata under "strokerate".',
    keywords: ['rowing', 'sculling', 'accelerometer', 'gps', 'stroke rate', 'sport'],
    license: licence,
    updated,
    providers: PROVIDERS,
    extent: { spatial: { bbox: [BBOX] }, temporal: { interval: [[T0, T1]] } },
    'table:primary_geometry': 'geometry',
    'table:columns': COLUMNS,
    'strokerate:totals': collectionTotals(items),
    assets: {
      thumbnail: { href: './thumbnail.png', type: 'image/png', title: 'Example outing', description: 'The track of an example outing as it looks after anonymizing, around Null Island.', roles: ['thumbnail'], ...(thumb ? { 'file:size': thumb.size, 'file:checksum': thumb.checksum } : {}) },
    },
    links: [
      { rel: 'root', href: '../catalog.json', type: json, title: 'strokerate.app open data' },
      { rel: 'parent', href: '../catalog.json', type: json, title: 'strokerate.app open data' },
      { rel: 'license', href: 'https://creativecommons.org/licenses/by/4.0/', type: 'text/html', title: 'CC BY 4.0: credit "strokerate.app contributors"' },
      md('agents', 'Guidance for AI agents'),
      md('describedby', 'Human-readable documentation'),
      ...items.map((x) => ({ rel: 'item', href: `./${x.id}/${x.id}.json`, type: 'application/geo+json', title: x.title,
        ...(Number.isFinite(x.distance_m) ? { 'strokerate:distance_m': Math.round(x.distance_m) } : {}),
        ...(Number.isFinite(x.sec) ? { 'strokerate:duration_s': Math.round(x.sec) } : {}) })),
    ],
  };
}

// How much is in open data: { outings, distance_m, duration_s }.
export function collectionTotals(items) {
  const sum = (k) => Math.round(items.reduce((a, x) => a + (Number.isFinite(x[k]) ? x[k] : 0), 0));
  return { outings: items.length, distance_m: sum('distance_m'), duration_s: sum('sec') };
}
// An item link of collection.json back to { id, title, distance_m, sec }. Links
// written before these numbers were added have them only in the title ("11.90 km · 1:11:10").
export function linkItem(l) {
  const x = { id: l.href.split('/')[1], title: l.title };
  let d = l['strokerate:distance_m'], s = l['strokerate:duration_s'];
  if (!Number.isFinite(d)) { const m = /([\d.]+) km/.exec(l.title || ''); if (m) d = Math.round(parseFloat(m[1]) * 1000); }
  if (!Number.isFinite(s)) {
    const m = /(?:^|· )(?:(\d+):)?(\d+):(\d\d)(?: ·|$)/.exec(l.title || '');
    if (m) s = (m[1] ? +m[1] * 3600 : 0) + +m[2] * 60 + +m[3];
  }
  if (Number.isFinite(d)) x.distance_m = d;
  if (Number.isFinite(s)) x.sec = s;
  return x;
}

const km = (m) => (Number.isFinite(m) ? (m / 1000).toFixed(2) + ' km' : null);
const hms = (s) => {
  if (!Number.isFinite(s)) return null;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.round(s % 60);
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
};
export const itemTitle = (x) => [x.boat && x.boat !== 'other' ? x.boat : null, km(x.distance_m), hms(x.sec), x.published && 'published ' + x.published].filter(Boolean).join(' · ') || x.id;

// One outing's STAC item. x: what the Worker read from the file's metadata:
// { id, published, distance_m, sec, strokes, phone, boat, bytes, checksum, bbox: [w, s, e, n] or null, endedAt }
export function itemJson(x) {
  const b = x.bbox;
  return {
    type: 'Feature',
    stac_version: '1.1.0',
    stac_extensions: [FILE_EXT, TABLE_EXT],
    id: x.id,
    collection: COLLECTION,
    bbox: b || undefined,
    geometry: b ? { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] } : null,
    properties: {
      title: itemTitle(x),
      datetime: T0,
      start_datetime: T0,
      end_datetime: x.endedAt || T0,
      created: x.published ? x.published + 'T00:00:00Z' : undefined,
      'strokerate:distance_m': x.distance_m,
      'strokerate:duration_s': x.sec,
      'strokerate:strokes': x.strokes,
      'strokerate:rate_spm': x.rate_spm ?? null,
      'strokerate:split_s_per_500m': x.split_s_per_500m ?? null,
      'strokerate:m_per_stroke': x.m_per_stroke ?? null,
      'strokerate:stroke_detector': x.stroke_detector ?? null,
      'strokerate:phone': x.phone || null,
      'strokerate:boat': x.boat || null,
      'table:primary_geometry': 'geometry',
      'table:columns': COLUMNS,
    },
    assets: {
      data: {
        href: `./${x.id}.parquet`,
        type: 'application/vnd.apache.parquet',
        title: 'Outing (GeoParquet)',
        description: 'Every motion sample and GPS fix of the outing, anonymized.',
        roles: ['data'],
        'file:size': x.bytes,
        ...(x.checksum ? { 'file:checksum': x.checksum } : {}),
      },
    },
    links: [
      { rel: 'root', href: '../../catalog.json', type: json, title: 'strokerate.app open data' },
      { rel: 'parent', href: '../collection.json', type: json, title: 'Rowing outings' },
      { rel: 'collection', href: '../collection.json', type: json, title: 'Rowing outings' },
    ],
  };
}

export const CATALOG_README = (base) => `# strokerate.app open data

Anonymized rowing outings recorded with [strokerate.app](https://strokerate.app), a free, open-source rowing computer that runs on a phone. Rowers choose to publish an outing from the dashboard at strokerate.app/dash.

- **Collection**: [Rowing outings](./${COLLECTION}/README.md): one GeoParquet file per outing.
- **License**: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit "strokerate.app contributors".
- **Provenance**: recorded by rowers' phones with strokerate.app (accelerometer, gyroscope and GPS), anonymized in the browser before upload and checked again by the publish service. Source code: ${REPO}.
- **Catalog**: ${base}/catalog.json (STAC 1.1, [Portolan](https://github.com/portolan-sdi/portolan-spec)).

Anonymizing moves each track to start at 0° N 0° E ([Null Island](https://en.wikipedia.org/wiki/Null_Island)) with its shape and length kept, resets the time so the outing starts at 00:00 on 1 Jan 1970 (the [Unix epoch](https://en.wikipedia.org/wiki/Unix_time)), and removes altitude and the phone model.
`;

export const CATALOG_AGENTS = (base) => `# AGENTS.md: strokerate.app open data

Static STAC catalog of anonymized rowing outings. Start at ${base}/catalog.json, then ${base}/${collectionKey}: every \`item\` link there is one outing (\`${COLLECTION}/<id>/<id>.json\`), whose \`data\` asset is the GeoParquet file. Files are served over HTTPS with range requests and open CORS; no key needed.

Licence CC BY 4.0, credit "strokerate.app contributors". See ${COLLECTION}/AGENTS.md for the schema and example queries.
`;

export const COLLECTION_README = (base) => `# Rowing outings

One anonymized rowing outing per item. Each outing is one GeoParquet file: one row per motion sample (about 60 Hz) in time order, with the GPS columns filled on the row where a fix arrived (about 1 Hz) and null elsewhere.

- **License**: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credit "strokerate.app contributors".
- **Provenance**: recorded with strokerate.app on rowers' own phones, mounted in the boat at any angle; published by the rowers themselves. Anonymized in the browser and checked by the publish service (${REPO}, \`site/js/anonymize.js\`).
- **Anonymized**: tracks start at 0° N 0° E with shape and length kept; times start at 1970-01-01 00:00 UTC; altitude and phone model removed. The motion data is as recorded.
- **Outing info** (start, end, strokes, distance, Android or iOS) is in each file's key-value metadata under \`strokerate\`, and in the item's properties.

## Columns

| Column | Type | Description |
| --- | --- | --- |
${COLUMNS.map((c) => `| \`${c.name}\` | ${c.type} | ${c.description} |`).join('\n')}
`;

export const COLLECTION_AGENTS = (base) => `# AGENTS.md: Rowing outings

List the outings from ${base}/${collectionKey} (\`links\` with \`rel: "item"\`, titled with distance, duration and publish date). Each item's \`assets.data.href\` is the GeoParquet file, relative to the item.

\`\`\`sql
-- DuckDB
select * from '${base}/${COLLECTION}/<id>/<id>.parquet' where geometry is not null;           -- the GPS track
select decode(value)::json from parquet_kv_metadata('${base}/${COLLECTION}/<id>/<id>.parquet')
  where decode(key) = 'strokerate';                                                      -- outing info
\`\`\`

Notes:
- The fore-aft axis of the boat isn't any fixed phone axis: the phone can be mounted at any angle. strokerate.app finds it from the data (${REPO}, \`site/js/stroke-detector.js\`).
- Rows with no motion sample within 100 ms of a GPS fix are rows of their own, with the motion columns null.
- Coordinates are WGS 84 degrees, but only shapes and distances are real: every track starts at 0° N 0° E.
- Times are real durations, but every outing starts at 1970-01-01 00:00 UTC.
`;
