# Real recordings

Two 4 m 55 s excerpts of a real outing, used by `test/stroke-real.test.mjs`, and two excerpts of a later one, used by `test/stroke-rest.test.mjs`.

- Outing: 16 Dec 2026, single scull, 71 min, 11.9 km. Android 10, Chrome 159, motion at ~60 Hz with 0.1 m/s² resolution. Phone mounted at a tilt (gravity along roughly (-0.37, 0.63, 0.66) in phone axes).
- `2026-12-16-rate24`: minutes 15:30-20:25 of the outing, steady 24-26 spm.
- `2026-12-16-rate18`: minutes 34:45-39:40, steady 18 spm.
- Columns as in the app's `motion.csv` (`ax..az` without gravity, `gx..gz` with gravity, m/s²), time from 0, rotation columns dropped. The first 15 s are warm-up and are not scored.

No SpeedCoach ran alongside this outing, so the reference in each `.json` comes from the recording itself, worked out offline with tools the phone can't use live:

- `rate`: `[t_s, spm]` every 5 s, from the autocorrelation of the fore-aft acceleration over 20 s windows (zero-phase filtered).
- `strokes_pos` / `strokes_neg`: strokes in the scored part, counted as peaks of the fore-aft acceleration low-passed at 1 Hz with a zero-phase filter, on each sign of the axis.

Sanity checks against the whole outing: the offline count is about 1,150 strokes, which is 10.3 m per stroke over 11.9 km; joost's SpeedCoach outings from 5-14 Dec average 9.0-10.6 m per stroke at 17-20 spm.

## 20 Dec 2026, eight

Same phone and browser, lying in an eight (8+), 82 min. Motion only, time from 0, columns as above: no GPS and no clock time.

- `2026-12-20-rest-then-row`: minutes 28:30-32:30. Rowing until 37 s, a 100 s rest, then 35 strokes from 138 s. Detector 1.0 turned its fore-aft axis round during the rest and lost the first 17 strokes after it while it voted the direction again.
- `2026-12-20-piece-start`: minutes 58:30-61:30. Rowing until 46 s, a 105 s rest, then a piece from about 152.5 s. Its first catches pitch the boat by about 8 degrees for under a second, which detector 1.0 took for the phone being handled, so it dropped the first two strokes.

A second rowing computer in the boat (1 record a second, its own stroke rate) agreed with the detector within 1.5 spm in 95% of the seconds where its own reading was steady; where it wasn't, it often counted two strokes per stroke, so it can't be used as ground truth everywhere.
