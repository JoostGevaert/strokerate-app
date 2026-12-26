// Your version's code: an editor holding a copy of the app's detector to change, a
// .js file to load into it, and moving slider values between the sliders and the code.
import { CodeJar } from '../vendor/code-editor/codejar.js';
import Prism from '../vendor/code-editor/prism.js';
import { flatParams, formatParameters, parsePasted, putIntoCode } from './params.js';
import { retune, whenGroups } from './run.js';
import { renderSummary } from './plots.js';
import { stopSandbox } from './sandbox.js';
import { $, APP_GROUPS, KEYS, S, store, stored, valueOf } from './state.js';
import { buildParams, saveParams } from './tuning.js';

let jar = null, appCode = '';
const status = (text) => { $('code-status').textContent = text; };

// The app's code, fetched once (the service worker keeps it offline).
export async function loadAppCode() {
  appCode = await (await fetch('../js/stroke-detector.js')).text();
  const saved = stored(KEYS.code, null);
  if (saved && typeof saved.code === 'string' && saved.code !== appCode) { S.code = saved.code; S.codeName = typeof saved.name === 'string' ? saved.name : ''; }
  showCode();
}

function showCode() {
  if (jar) jar.updateCode(S.code ?? appCode);
  $('code-what').textContent = S.code === null ? 'The app\'s code' : S.codeName ? `From ${S.codeName}` : 'Edited';
  $('code-app').disabled = S.code === null;
}
const saveCode = () => store(KEYS.code, S.code === null ? null : { code: S.code, name: S.codeName });

// New code for your version: the sliders follow its PARAMETERS once it runs.
function setCode(code, name = '') {
  S.code = code === appCode ? null : code; S.codeName = S.code === null ? '' : name;
  if (S.code === null) { S.groups = APP_GROUPS; buildParams(); }
  saveCode(); showCode(); renderSummary();
  retune(true);
}

function openEditor() {
  if (!$('code-box').hidden) return;
  $('code-box').hidden = false; $('code-toggle').textContent = 'Hide'; $('code-toggle').setAttribute('aria-expanded', 'true');
  if (!jar) {
    jar = CodeJar($('code'), (el) => { el.innerHTML = Prism.highlight(el.textContent, Prism.languages.javascript, 'javascript'); }, { tab: '  ' });
    jar.updateCode(S.code ?? appCode);
  }
}

export function setupEditor() {
  whenGroups(() => { buildParams(); renderSummary(); });
  $('code-toggle').addEventListener('click', () => {
    if ($('code-box').hidden) openEditor();
    else { $('code-box').hidden = true; $('code-toggle').textContent = 'Show'; $('code-toggle').setAttribute('aria-expanded', 'false'); }
  });
  const run = () => setCode(jar.toString(), S.code !== null ? S.codeName : '');
  $('code-run').addEventListener('click', run);
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });
  $('code-app').addEventListener('click', () => { stopSandbox(); setCode(appCode); status(''); });
  $('code-load').addEventListener('click', () => $('code-file').click());
  $('code-file').addEventListener('change', () => { const f = $('code-file').files[0]; if (f) loadFile(f); $('code-file').value = ''; });

  // the slider values: copy as JSON, paste JSON (or NAME: value lines), write into the code
  $('copy').addEventListener('click', async () => {
    const text = formatParameters(S.groups, S.values);
    $('copied').textContent = text; $('copied').hidden = false;
    try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500); } catch (e) {}
  });
  $('paste').addEventListener('click', () => { $('paste-box').hidden = !$('paste-box').hidden; if (!$('paste-box').hidden) $('paste-text').focus(); });
  $('paste-cancel').addEventListener('click', () => { $('paste-box').hidden = true; });
  $('paste-apply').addEventListener('click', () => {
    let got;
    try { got = parsePasted($('paste-text').value); } catch (e) { $('paste-status').textContent = e.message; return; }
    const known = new Map(flatParams(S.groups).map((p) => [p.key, p]));
    const used = [], skipped = [];
    for (const [k, v] of Object.entries(got)) {
      const p = known.get(k);
      if (!p) { skipped.push(k); continue; }
      const x = Math.min(p.max, Math.max(p.min, v));
      if (x === p.value) delete S.values[k]; else S.values[k] = x;
      used.push(k);
    }
    if (!used.length) { $('paste-status').textContent = skipped.length ? `None of these are settings of your version: ${skipped.join(', ')}` : 'No values found in that.'; return; }
    $('paste-status').textContent = skipped.length ? `Skipped, not settings of your version: ${skipped.join(', ')}` : '';
    if (!skipped.length) { $('paste-box').hidden = true; $('paste-text').value = ''; }
    buildParams(); saveParams(); renderSummary(); retune();
  });
  $('put').addEventListener('click', () => {
    const code = putIntoCode(S.code ?? appCode, Object.fromEntries(flatParams(S.groups).map((p) => [p.key, valueOf(p)])));
    if (code === null) { status('Your code has no PARAMETERS written as JSON to put the values into.'); openEditor(); return; }
    S.values = {}; saveParams();
    openEditor();
    setCode(code, S.codeName);
    $('tune-status').textContent = 'The values are in the code now.';
    setTimeout(() => { $('tune-status').textContent = ''; }, 4000);
  });
}

// A .js file, picked or dropped on the page: into the editor, and run.
export function loadFile(file) {
  return file.text().then((code) => { openEditor(); setCode(code, file.name); });
}
