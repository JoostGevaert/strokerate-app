# strokerate.app

An offline rowing computer on a phone: it counts **Strokes** from the accelerometer, times the boat with GPS and keeps every **Outing** on the phone.

## Rowing terms

Rowers use these words in English whatever language they speak, so they are never translated (see `docs/agents/ui-text.md`).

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
A stretch of continuous rowing between rests.
_Avoid_: interval, set

**Boat**:
The boat class of an **Outing**, by its code: 1x, 2x, 2-, 4x, 4x+, 4-, 4+, 8+, C1, C2, C4, Other.

## App terms

**Outing**:
One recording from Start to Stop, with all raw sensor samples.
_Avoid_: session, workout, activity

**Stroke detector**:
The code that finds **Catches** in the accelerometer data. Versioned on its own; the app and /dash run the same one.

**Publish as open data**:
Put an anonymized **Outing** in the public catalog at data.strokerate.app, under CC BY 4.0.
_Avoid_: publish to open data, upload

**Share by link**:
Publish an anonymized **Outing** unlisted, reachable only through its link.
