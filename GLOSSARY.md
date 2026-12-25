# strokerate.app

An offline rowing computer on a phone: it counts **Strokes** from the accelerometer, times the boat with GPS and keeps every **Outing** on the phone.

## Language

Rowers use these words in English whatever language they speak, so none of them is translated (see `docs/agents/ui-text.md`). Add a term here only if it should stay English too.

**Outing**:
One trip on the water in a boat. In the app: one recording from Start to Stop, with all raw sensor samples.
_Avoid_: session, workout, activity

**Stroke detector**:
The code that finds **Catches** in the accelerometer data. Versioned on its own; the app and /dash run the same one.

**Stroke**:
One cycle of the oars: **Catch**, **Drive**, **Release**, then the recovery back to the next **Catch**.

**Catch**:
The moment the blades enter the water; the boat brakes sharply. The **Stroke detector** counts a **Stroke** here.

**Drive**:
The part of a **Stroke** with the blades in the water, pushing the boat forward.

**Release**:
The moment the blades leave the water at the end of the **Drive**.

**Stroke rate**:
**Strokes** per minute (spm), averaged over the last 3 **Strokes**.
_Avoid_: cadence

**Split**:
Time to cover 500 m at the current speed, written m:ss.s /500m.
_Avoid_: pace

**Avg split**:
The **Split** over an **Outing**'s rowing only, leaving out rests.

**Piece**:
One effort rowed without stopping, set by distance or time ("a 2k piece", "3 x 10 minute pieces"), with rests between them.
_Avoid_: interval, set

**Boat**:
The boat class of an **Outing**, by its code: 1x, 2x, 2-, 4x, 4x+, 4-, 4+, 8+, C1, C2, C4, Other.
