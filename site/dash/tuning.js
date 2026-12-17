// The Stroke detection tab's sliders: building them, loading and saving the values.
import { retune } from './detect.js';
import { $, K, KEYS, KINDS, S, store, stored } from './state.js';

// Tuned values are kept in this browser, so a reload keeps them.
export function loadParams() {
  let saved = stored(KEYS.params, null);
  if (!saved || typeof saved !== 'object') return;
  // before the catch detector, the peak detector's values were saved flat
  if (!saved.catch && !saved.peak) saved = { peak: saved, linear: saved.linear };
  for (const kind of Object.keys(KINDS)) {
    const from = saved[kind];
    if (!from || typeof from !== 'object') continue;
    for (const [key, , , min, max] of KINDS[kind].PARAMS) {
      const v = from[key];
      if (typeof v === 'number' && v >= min && v <= max) S.saved[kind][key] = v;
    }
  }
  if (saved.kind in KINDS) S.kind = saved.kind;
  if (saved.linear === false) S.linear = false;
}
export function saveParams() {
  store(KEYS.params, { kind: S.kind, catch: S.saved.catch, peak: S.saved.peak, linear: S.linear });
}

export function buildParams() {
  const box = $('params'); box.textContent = '';
  const { PARAMS, DEFAULTS } = K();
  for (const b of document.querySelectorAll('#kind button')) b.setAttribute('aria-pressed', String(b.dataset.kind === S.kind));
  $('kind-help').textContent = S.kind === 'catch'
    ? 'Counts every stroke at the catch: the sharp dip when the boat brakes as you reach full slide. Which way is forward comes from the timing (the dip is followed quickly by the push of the drive), and stays put.'
    : 'Counts a stroke at the clearest peak of the fore-aft signal. That can be the catch or the push of the drive, and it switches between the two when the other gets clearer.';
  for (const [key, label, help, min, max, step] of PARAMS) {
    const row = document.createElement('div'); row.className = 'param';
    const lab = document.createElement('label'); lab.htmlFor = 'p-' + key;
    lab.textContent = label;
    const sm = document.createElement('small'); sm.textContent = `${key} · default ${DEFAULTS[key]} · ${help}`; lab.append(sm);
    const num = document.createElement('input'); num.type = 'number'; num.id = 'p-' + key;
    const rng = document.createElement('input'); rng.type = 'range'; rng.setAttribute('aria-label', label);
    for (const el of [num, rng]) { el.min = min; el.max = max; el.step = step; el.value = S.params[key]; }
    const set = (v) => {
      v = Math.min(max, Math.max(min, +v));
      if (!Number.isFinite(v)) return;
      S.params[key] = v; num.value = v; rng.value = v;
      row.classList.toggle('changed', v !== DEFAULTS[key]);
      saveParams(); retune();
    };
    num.addEventListener('change', () => set(num.value));
    rng.addEventListener('input', () => set(rng.value));
    row.classList.toggle('changed', S.params[key] !== DEFAULTS[key]);
    row.append(lab, num, rng); box.append(row);
  }
  $('linear').checked = S.linear;
}
