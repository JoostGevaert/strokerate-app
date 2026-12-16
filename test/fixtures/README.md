# Real recordings

Two 4 m 55 s excerpts of a real session, used by `test/stroke-real.test.mjs`.

- Session: 16 Dec 2026, single scull, 71 min, 11.9 km. Android 10, Chrome 159, motion at ~60 Hz with 0.1 m/s² resolution. Phone mounted at a tilt (gravity along roughly (-0.37, 0.63, 0.66) in phone axes).
- `2026-12-16-rate24`: minutes 15:30-20:25 of the session, steady 24-26 spm.
- `2026-12-16-rate18`: minutes 34:45-39:40, steady 18 spm.
- Columns as in the app's `motion.csv` (`ax..az` without gravity, `gx..gz` with gravity, m/s²), time from 0, rotation columns dropped. The first 15 s are warm-up and are not scored.

No SpeedCoach ran alongside this session, so the reference in each `.json` comes from the recording itself, worked out offline with tools the phone can't use live:

- `rate`: `[t_s, spm]` every 5 s, from the autocorrelation of the fore-aft acceleration over 20 s windows (zero-phase filtered).
- `strokes_pos` / `strokes_neg`: strokes in the scored part, counted as peaks of the fore-aft acceleration low-passed at 1 Hz with a zero-phase filter, on each sign of the axis.

Sanity checks against the whole session: the offline count is about 1,150 strokes, which is 10.3 m per stroke over 11.9 km; joost's SpeedCoach sessions from 5-14 Dec average 9.0-10.6 m per stroke at 17-20 spm.
