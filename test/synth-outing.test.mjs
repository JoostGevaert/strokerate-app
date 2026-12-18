import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpeedCoach, synthesize, trackAt, COURSE, COURSE_M } from '../tools/synth-outing.mjs';
import { StrokeDetector } from '../site/js/stroke-detector.js';
import { csvColumns } from '../site/js/parquet.js';

// A SpeedCoach-shaped export: 60 strokes at 20 spm, a 20 s rest, 60 at 26 spm.
function speedCoachText() {
  const rows = [];
  let t = 2, d = 0;
  for (let k = 1; k <= 120; k++) {
    const rate = k <= 60 ? 20 : 26;
    if (k === 61) t += 20;
    t += 60 / rate; d += 9.5;
    const hms = `00:${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;
    rows.push(`1,${d.toFixed(1)},0.0,${hms},00:02:30.0,3.30,00:00:00.0,0.00,${rate}.0,${k},9.5,0.0,---,---,---,---,---,---,---,---,---,---,52.0,4.4`);
  }
  return ['Outing Information:', 'Name:,JustGo-1140M', 'Start Time:,12/13/2026 10:10:25,,,Model:,SpeedCoach GPS Pro', '',
    'Per-Stroke Data:', '',
    'Interval,Distance (GPS),Distance (IMP),Elapsed Time,Split (GPS),Speed (GPS),Split (IMP),Speed (IMP),Stroke Rate,Total Strokes,Distance/Stroke (GPS),Distance/Stroke (IMP),Heart Rate,Power,Catch,Slip,Finish,Wash,Force Avg,Work,Force Max,Max Force Angle,GPS Lat.,GPS Lon.',
    '(Interval),(Meters),(Meters),(HH:MM:SS.tenths)', ...rows].join('\n');
}

test('parses the per-stroke rows of a SpeedCoach export', () => {
  const sc = parseSpeedCoach(speedCoachText());
  assert.equal(sc.strokes.length, 120);
  assert.deepEqual(sc.start, { y: 2026, mo: 12, d: 13, h: 10, mi: 10, s: 25 });
  assert.equal(sc.strokes[0].rate, 20);
  assert.ok(Math.abs(sc.strokes[0].t - 5) < 0.06);
});

test('the track stays on the course and turns at both ends', () => {
  const lat = [COURSE.south[0], COURSE.north[0]], lon = [COURSE.south[1], COURSE.north[1]];
  for (let d = 0; d < 2 * COURSE_M + 200; d += 25) {
    const [la, lo] = trackAt(d).latlon;
    assert.ok(la > lat[0] - 0.0003 && la < lat[1] + 0.0003, `lat ${la} at ${d} m`);
    assert.ok(lo > lon[0] - 0.0005 && lo < lon[1] + 0.0005, `lon ${lo} at ${d} m`);
  }
  assert.ok(Math.abs(trackAt(COURSE_M * 1.5 + 50).heading - trackAt(COURSE_M / 2).heading - 180) < 1);
});

test("the app's catch detector finds the synthetic strokes on the catch", () => {
  const sc = parseSpeedCoach(speedCoachText());
  const { motion, gps, meta } = synthesize(sc, { seed: 7, startMs: 0 });
  assert.equal(meta.strokes, 120);
  const m = csvColumns(motion, ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz']);
  const d = new StrokeDetector();
  const found = [];
  for (let i = 0; i < m.rows; i++) {
    d.push({ t: m.t_ms[i], ax: m.gx[i], ay: m.gy[i], az: m.gz[i], lx: m.ax[i], ly: m.ay[i], lz: m.az[i] });
    found.push(...d.added);
  }
  const onCatch = sc.strokes.filter((s) => found.some((t) => Math.abs(t / 1000 - s.t) < 0.3)).length;
  assert.ok(onCatch >= 115, `${onCatch} of 120 strokes found on the catch`);
  assert.ok(found.length <= 123, `${found.length} strokes counted`);
  const g = csvColumns(gps, ['t_ms', 'lat', 'lon', 'speed_mps']);
  assert.ok(g.rows > 300);
  assert.ok(Math.abs(g.speed_mps[100] - 9.5 * 20 / 60) < 0.3);
});
