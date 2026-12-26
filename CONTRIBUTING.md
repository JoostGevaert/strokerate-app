# Contributing

Bugs, ideas and questions: open a [GitHub issue](https://github.com/JoostGevaert/strokerate-app/issues). `README.md` has the repo structure and how to run the site and the tests; `GLOSSARY.md` has the words to use.

## A better stroke detector

The app, /dash and /stroke-detector all run the same stroke detector: `site/js/stroke-detector.js`. A better one gets into the app with a pull request.

1. **Try it** on [strokerate.app/stroke-detector](https://strokerate.app/stroke-detector). Tune the parameters or edit the code, and compare **Yours** with **Current** on several outings: your own, or [published ones](https://data.strokerate.app/catalog.json). *Write into the code* puts tuned values in the code.
2. **Put it in** `site/js/stroke-detector.js`. It has to run live on a phone: one sample at a time, with no look ahead, no network and no libraries.
3. **Raise the version**, `STROKE_DETECTOR` in the same file. Outing files record it, so a stroke count can be traced to the code that made it.
4. **Run the tests** with `node --test test/*.mjs`. They replay excerpts of real outings (`test/fixtures/`). `test/summary.test.mjs` fails until you add your version there, with the fingerprint it prints. If the example outing's stroke count changes on purpose, say so in the pull request.
5. **Open a pull request** with:
   - what goes wrong now, and why your change fixes it;
   - the rows for Current and Yours from the workbench's table, for each outing you tried, including any that got worse;
   - links to those outings if they are published, with the boat class and where the phone was.

There is no fixed benchmark yet, so pull requests are judged on those comparisons. The workbench's reference is worked out from the same accelerometer data, so it is not independent. Numbers from another rowing computer in the same boat are very welcome.

`site/js/stroke-rate.js` (stroke rate from the strokes) and `site/js/moving.js` (strokes count only while the boat moves) are part of the stroke detector too: the same steps apply.

## Anything else

Open an issue first for anything bigger than a small fix. The site has no build step and no npm dependencies, and the app has to keep working offline: list any new file it needs in `site/sw.js` (a test checks this).
