# UI text

Rules for any words the user sees: the app, /dash, /stroke-detector, file names, share cards.

## Rowing jargon stays in English

Split, stroke rate, rate, spm, /500m, boat codes (1x, 4x+, 8+) and other short rowing terms are never translated. Rowers use these words in every language.

Mark them with `translate="no"` so browser auto-translate (Chrome, Google Translate) leaves them alone. Put it on the smallest container that holds them: the on-water display (`#screen`), the layout and boat pickers, outing lists and summaries, the outing views on /dash and /stroke-detector, and chips that copy another app's button names (the iPhone install steps quote Safari's own wording). Menus, help text and messages stay translatable. Set it from JS with `el.translate = false`.

## Words

- **Outing** for one row on the water, in UI, code, paths and file names. "Session" is the old word.
- **Publish as open data** / **Published as open data**, and "Also publish as open data" for an unlisted outing.
- American spelling: color, anonymize.
- Tagline: "Offline rowing computer". Long form: "Offline rowing computer for your phone: stroke rate, split and more. Free, open source, no ads."

## Times and dates

24-hour times everywhere. Dates read like "Wed 16 Dec 2026, 10:18": use `when()` in `site/js/format.js`, not the browser locale.
