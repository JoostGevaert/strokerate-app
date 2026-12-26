# UI text

Rules for any words the user sees: the app, /dash, /stroke-detector, file names, share cards.

## Glossary terms stay in English

Every term in `GLOSSARY.md` stays English, with its units (spm, /500m) and its short form on screen (avg spm).

Mark them with `translate="no"` so browser auto-translate (Chrome, Google Translate) leaves them alone. Put it on the smallest container that holds them: the on-water display (`#screen`), the layout and boat pickers, outing lists and summaries, the outing views on /dash and /stroke-detector, and chips that copy another app's button names (the iPhone install steps quote Safari's own wording). Menus, help text and messages stay translatable. Set it from JS with `el.translate = false`.

## The one translated part

The app is English. Only the install steps' chips are translated: they quote the browser's own button names (`WORDS` in `site/js/install.js`, picked from the phone's language, English otherwise). Take new wording from Apple's or Google's own help pages in that language, never from a guess.

## Words

- Use the terms in `GLOSSARY.md`, in UI, code, paths and file names.
- **Publish as open data** (never "to" or "in" open data), "Published as open data" once done, and "Also publish as open data" for an outing with an unlisted link. **Get unlisted share link** for the unlisted option, "Shared with an unlisted link" once done. Never "private": anyone with the link can open it.
- American spelling: color, anonymize.
- Tagline: "Offline rowing computer". Long form: "Offline rowing computer for your phone: stroke rate, split and more. Free, open source, no ads."

## Times and dates

24-hour times everywhere. Dates read like "Wed 16 Dec 2026, 10:18": use `when()` in `site/js/format.js`, not the browser locale.
