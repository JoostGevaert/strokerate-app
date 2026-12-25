// The sliders: built from your version's PARAMETERS, and the values set with them.
import { retune } from './run.js';
import { flatParams } from './params.js';
import { $, APP_GROUPS, KEYS, S, store, stored, valueOf } from './state.js';

// Slider values are kept in this browser, so a reload keeps them.
export function loadParams() {
  const saved = stored(KEYS.params, null);
  if (!saved || typeof saved !== 'object') return;
  // before PARAMETERS: values per detector ({ catch: {...}, peak: {...} }); keep the app detector's tuned ones
  const from = saved.values || saved.catch || {};
  const app = Object.fromEntries(flatParams(APP_GROUPS).map((p) => [p.key, p.value]));
  for (const [k, v] of Object.entries(from)) if (typeof v === 'number' && Number.isFinite(v) && (saved.values || v !== app[k])) S.values[k] = v;
  if (saved.linear === false) S.linear = false;
}
export function saveParams() { store(KEYS.params, { values: S.values, linear: S.linear }); }

const fmt = (v) => String(+v.toPrecision(6));

export function buildParams() {
  const box = $('params'), lin = $('linear').closest('label');
  box.textContent = '';
  // one folding section per group; open where a value differs from the code's
  for (const { title, params } of S.groups) {
    const sec = document.createElement('details'); sec.className = 'group';
    const sum = document.createElement('summary');
    const h = document.createElement('b'); h.textContent = title;
    const n = document.createElement('span'); n.className = 'count';
    sum.append(h, n); sec.append(sum);
    const count = () => { const k = params.filter((p) => valueOf(p) !== p.value).length; n.textContent = k ? `${k} changed` : ''; return k; };
    for (const p of params) {
      const row = document.createElement('div'); row.className = 'param';
      const lab = document.createElement('label'); lab.htmlFor = 'p-' + p.key;
      lab.textContent = p.label;
      const small = document.createElement('small');
      small.textContent = `${p.key} · ${fmt(p.value)}${p.unit ? ' ' + p.unit : ''} in the code${p.help ? ' · ' + p.help : ''}`;
      lab.append(small);
      const num = document.createElement('input'); num.type = 'number'; num.id = 'p-' + p.key;
      const rng = document.createElement('input'); rng.type = 'range'; rng.setAttribute('aria-label', p.label);
      for (const el of [num, rng]) { el.min = p.min; el.max = p.max; el.step = p.step; el.value = valueOf(p); }
      const set = (v) => {
        v = Math.min(p.max, Math.max(p.min, +v));
        if (!Number.isFinite(v)) return;
        if (v === p.value) delete S.values[p.key]; else S.values[p.key] = v;
        num.value = v; rng.value = v;
        row.classList.toggle('changed', v !== p.value);
        count(); saveParams(); retune();
      };
      num.addEventListener('change', () => set(num.value));
      rng.addEventListener('input', () => set(rng.value));
      row.classList.toggle('changed', valueOf(p) !== p.value);
      row.append(lab, num, rng); sec.append(row);
    }
    // the phone's own gravity removal goes with the gravity setting
    if (params.some((p) => p.key === 'TAU_GRAVITY')) sec.insertBefore(lin, sec.children[1]);
    sec.open = count() > 0 || (!S.linear && sec.contains(lin));
    box.append(sec);
  }
  if (!lin.isConnected) box.after(lin);
  if (!S.groups.length) { const p = document.createElement('p'); p.className = 'note'; p.textContent = 'Your code exports no PARAMETERS, so there is nothing to tune here.'; box.append(p); }
  $('linear').checked = !S.linear; // ticked: pretend the phone can't remove gravity
}
