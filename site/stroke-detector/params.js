// A detector's PARAMETERS (see site/js/stroke-detector.js): reading them, whoever wrote
// them, writing them back as JSON, and reading pasted values. No DOM, so tests run it.

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// A slider range for a bare number: from 0 to three times it, in about 100 steps.
function guess(value) {
  const max = value > 0 ? value * 3 : value < 0 ? 0 : 1;
  const min = value < 0 ? value * 3 : 0;
  const step = 10 ** Math.floor(Math.log10((max - min) / 100 || 0.01));
  return { min, max, step };
}

// PARAMETERS -> [{ title, params: [{ key, value, min, max, step, unit, label, help }] }].
// They may come from someone's file, so anything that isn't the expected shape is left
// out. A file with only flat numbers ({ NAME: 1.5 }) gets one group.
export function readParameters(groups) {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return [];
  const entries = Object.entries(groups);
  if (entries.some(([, v]) => num(v) !== null || (v && num(v.value) !== null))) groups = { Parameters: groups };
  const out = [];
  for (const [title, group] of Object.entries(groups).slice(0, 30)) {
    if (!group || typeof group !== 'object') continue;
    const params = [];
    for (const [key, p] of Object.entries(group).slice(0, 60)) {
      const value = num(p) ?? num(p && p.value);
      if (value === null) continue;
      const g = guess(value);
      let min = num(p.min) ?? g.min, max = num(p.max) ?? g.max;
      if (min > max) [min, max] = [max, min];
      min = Math.min(min, value); max = Math.max(max, value);
      const step = num(p.step) > 0 ? p.step : g.step;
      params.push({ key: str(key, 60), value, min, max, step, unit: str(p.unit, 20), label: str(p.label, 60) || key, help: str(p.help) });
    }
    if (params.length) out.push({ title: str(title, 80), params });
  }
  return out;
}

export const flatParams = (groups) => groups.flatMap((g) => g.params);

// The groups as JSON, laid out as in stroke-detector.js: one line per setting.
// values: { NAME: value } to write instead of the groups' own.
export function formatParameters(groups, values = {}) {
  const field = (p) => {
    const o = { value: values[p.key] ?? p.value, min: p.min, max: p.max, step: p.step, unit: p.unit, label: p.label, help: p.help };
    return '{ ' + Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ') + ' }';
  };
  return '{\n' + groups.map((g) => `  ${JSON.stringify(g.title)}: {\n`
    + g.params.map((p) => `    ${JSON.stringify(p.key)}: ${field(p)}`).join(',\n') + '\n  }').join(',\n') + '\n}';
}

// Where the PARAMETERS object is in a detector's code: [start, end) of its { ... },
// or null. It has to be JSON (strings in double quotes, no comments).
export function findParameters(code) {
  const m = /export\s+const\s+PARAMETERS\s*=\s*\{/.exec(code);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0, inStr = false;
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return [start, i + 1];
  }
  return null;
}

// The code with these values written into its PARAMETERS, keeping everything else.
// Returns null when the code has no PARAMETERS in JSON to write them into.
export function putIntoCode(code, values) {
  const at = findParameters(code);
  if (!at) return null;
  let obj;
  try { obj = JSON.parse(code.slice(...at)); } catch (e) { return null; }
  const groups = readParameters(obj);
  if (!groups.length) return null;
  // bare numbers stay bare numbers
  const flatOnly = Object.values(obj).every((v) => typeof v === 'number');
  const text = flatOnly ? JSON.stringify(Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, values[k] ?? v])), null, 2) : formatParameters(groups, values);
  return code.slice(0, at[0]) + text + code.slice(at[1]);
}

// Pasted values -> { NAME: number }. Takes the PARAMETERS JSON (grouped or flat),
// { "NAME": 1.2 }, or lines like "NAME: 1.2" (as in older Copy values text).
export function parsePasted(text) {
  const out = {};
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    let obj;
    try { obj = JSON.parse(trimmed); } catch (e) { throw new Error('That isn\'t valid JSON: ' + e.message); }
    for (const p of flatParams(readParameters(obj))) out[p.key] = p.value;
    return out;
  }
  for (const line of trimmed.split(/\r?\n/)) {
    const m = /^\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*[:=]\s*(-?[0-9.]+(?:e-?\d+)?)/.exec(line);
    if (m && Number.isFinite(+m[2])) out[m[1]] = +m[2];
  }
  return out;
}
