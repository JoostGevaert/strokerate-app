// The boat an outing was rowed in, as rowers write it (World Rowing short
// codes, plus the C-boats; in the app's 4-column grid in this order of club and touring rowing). Saved with each outing
// (outing.boat) and kept when it is published.
export const BOATS = [
  ['1x', 'Skiff'], ['2x', 'Double scull'], ['2-', 'Pair'], ['8+', 'Eight'],
  ['4x', 'Quad'], ['4x+', 'Coxed quad'], ['4-', 'Four'], ['4+', 'Coxed four'],
  ['C1', ''], ['C2', ''], ['C4', ''], ['other', 'Other'],
];
export const BOAT_CODES = BOATS.map((b) => b[0]);
// How a boat shows in a list: its code, or "Other boat".
export const boatText = (code) => (code === 'other' ? 'Other boat' : BOAT_CODES.includes(code) ? code : '');
// Its full name: "1x Skiff", "C2", "Other boat".
export const boatName = (code) => { const b = BOATS.find((x) => x[0] === code); return !b ? '' : code === 'other' ? 'Other boat' : b[1] ? code + ' ' + b[1] : code; };

// The boat as a small button with a ▾ ("Add boat" without one): tapping it opens
// the boat grid. The same everywhere an outing's boat can be changed: the
// outing lists (app and /dash), the /dash top bar and the publish dialog.
export function boatChip(code, { long = false } = {}) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'boat-chip';
  b.title = 'Change the boat'; b.setAttribute('aria-haspopup', 'true');
  b.append((long ? boatName(code) : boatText(code)) || 'Add boat');
  b.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>');
  return b;
}
// The 4-column grid of boats, as at Start; onPick(code).
export function boatGrid(current, onPick) {
  const g = document.createElement('div'); g.className = 'boat-grid';
  for (const [code, name] of BOATS) {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', String(code === current));
    b.append(code === 'other' ? 'Other' : code);
    if (name && code !== 'other') { const s = document.createElement('small'); s.textContent = name; b.append(s); }
    b.onclick = (e) => { e.stopPropagation(); for (const x of g.children) x.setAttribute('aria-pressed', String(x === b)); onPick(code); };
    g.append(b);
  }
  return g;
}

// In web addresses (a published outing's id) a + reads as a space, so: 4xplus, 4plus, and 8 (an eight always has a cox).
export const boatSlug = (code) => (code === '8+' ? '8' : BOAT_CODES.includes(code) ? code.replace('+', 'plus') : '');

// A boat picked later (boatChip): for an outing recorded without one (before
// boats existed), or to correct the one picked at Start. Kept in this
// browser by the outing's key (its id, or file:<id> on /dash), and it wins over
// the recorded one.
const STORE = 'strokerate-boats';
const picked = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } };
export const rememberedBoat = (key) => (BOAT_CODES.includes(picked()[key]) ? picked()[key] : null);
export function rememberBoat(key, code) {
  if (!key || !BOAT_CODES.includes(code)) return;
  try { localStorage.setItem(STORE, JSON.stringify({ ...picked(), [key]: code })); } catch (e) {}
}
// The outing's boat: the one picked later, else the recorded one.
export const boatOf = (key, recorded) => rememberedBoat(key) || (BOAT_CODES.includes(recorded) ? recorded : null);
// A list line ("1x · 11.88 km · …") with its boat changed to code.
export function lineWithBoat(line, code) {
  if (!line || !BOAT_CODES.includes(code)) return line;
  const rest = line.split(' · ');
  if (BOAT_CODES.some((c) => boatText(c) === rest[0])) rest.shift();
  return [boatText(code), ...rest].join(' · ');
}
// The outing's files (motion.csv, gps.csv, outing.json) with the boat in
// outing.json (replacing the recorded one).
export async function withBoat(files, code) {
  if (!BOAT_CODES.includes(code)) return files;
  return Promise.all(files.map(async (f) => {
    if (!/\.json$/i.test(f.name || '')) return f;
    let m = {};
    try { m = JSON.parse(await f.text()); } catch (e) {}
    if (m.boat === code) return f;
    return new File([JSON.stringify({ ...m, boat: code })], f.name, { type: 'application/json' });
  }));
}
// The outing's boat: the one picked later, else the one in its outing.json.
export async function filesBoat(files, key) {
  const f = files.find((x) => /\.json$/i.test(x.name || ''));
  let m = {};
  try { m = JSON.parse(await f.text()); } catch (e) {}
  return boatOf(key, m.boat);
}
