// The outings in this browser and how the lists name them, shared by /dash and
// /stroke-detector (one site, so one IndexedDB): recorded with strokerate.app on this
// device (recorder.js), .parquet files opened here before (files.js), and the example.
import { listFiles } from './files.js';
import { boatOf, boatText } from '../js/boats.js';
import { totals, when } from '../js/format.js';
import { listOutings } from '../js/recorder.js';

export async function outingsHere() {
  let rec = [], kept = [];
  try { rec = await listOutings(); } catch (e) {}
  try { kept = await listFiles(); } catch (e) {}
  return { rec, kept };
}

// A recorded outing's totals, and the same with its boat in front.
export const recRest = (x) => (x.endedAt ? totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, split_s: x.avg_split_s }) : 'not finished') || '0:00';
export const recLine = (x) => [boatText(boatOf(x.id, x.boat)), recRest(x)].filter(Boolean).join(' · ');
// A kept file's: its date (or its name), totals, and the same with its boat in front.
export const keptTitle = (x) => (x.startedAt ? when(new Date(x.startedAt)) : x.name);
export const keptRest = (x) => totals({ distance_m: x.distance_m, sec: x.sec, split_s: x.split_s });
export const keptLine = (x) => [boatText(boatOf('file:' + x.id, x.boat)), keptRest(x)].filter(Boolean).join(' · ');

// The example outing, published with the site: always on offer, also offline once
// fetched (the browser's cache). exampleThere: whether the file is there.
export const EXAMPLE_URL = new URL('../public/example-outing.parquet', import.meta.url).href;
export const EXAMPLE_LINE = '1x · 11.88 km · 1:11:10 · 2:35.1 /500m';
export const exampleThere = fetch(EXAMPLE_URL, { method: 'HEAD' }).then((r) => r.ok, () => false);

// Which outing the address asks for, by its key: ?example, ?pub=<id> (a published
// outing), ?outing=<id> (a recording), ?file=<id> (a kept file); null for none.
export const addressKey = (q) => (q.has('example') ? 'example' : q.has('pub') ? 'pub:' + q.get('pub') : q.has('outing') ? q.get('outing') : q.has('file') ? 'file:' + q.get('file') : null);
