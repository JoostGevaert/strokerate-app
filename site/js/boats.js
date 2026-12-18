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
// In web addresses (a published outing's id) a + reads as a space, so: 4xplus, 4plus, and 8 (an eight always has a cox).
export const boatSlug = (code) => (code === '8+' ? '8' : BOAT_CODES.includes(code) ? code.replace('+', 'plus') : '');

// A boat picked later for an outing recorded without one (before boats existed):
// kept in this browser by the outing's key (its id, or file:<id> on /dash).
const STORE = 'strokerate-boats';
const picked = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } };
export const rememberedBoat = (key) => (BOAT_CODES.includes(picked()[key]) ? picked()[key] : null);
export function rememberBoat(key, code) {
  if (!key || !BOAT_CODES.includes(code)) return;
  try { localStorage.setItem(STORE, JSON.stringify({ ...picked(), [key]: code })); } catch (e) {}
}
// The outing's files (motion.csv, gps.csv, outing.json) with the boat in
// outing.json, unless it already has one.
export async function withBoat(files, code) {
  if (!BOAT_CODES.includes(code)) return files;
  return Promise.all(files.map(async (f) => {
    if (!/\.json$/i.test(f.name || '')) return f;
    let m = {};
    try { m = JSON.parse(await f.text()); } catch (e) {}
    if (BOAT_CODES.includes(m.boat)) return f;
    return new File([JSON.stringify({ ...m, boat: code })], f.name, { type: 'application/json' });
  }));
}
// The outing's boat: from its outing.json, else the one picked later.
export async function filesBoat(files, key) {
  const f = files.find((x) => /\.json$/i.test(x.name || ''));
  let m = {};
  try { m = JSON.parse(await f.text()); } catch (e) {}
  return BOAT_CODES.includes(m.boat) ? m.boat : rememberedBoat(key);
}
