// The boat an outing was rowed in, as rowers write it (World Rowing short
// codes, plus the C-boats of club and touring rowing). Saved with each outing
// (outing.boat) and kept when it is published.
export const BOATS = [
  ['1x', 'Skiff'], ['2x', 'Double scull'], ['2-', 'Pair'], ['4x', 'Quad'], ['4x+', 'Coxed quad'],
  ['4-', 'Four'], ['4+', 'Coxed four'], ['8+', 'Eight'],
  ['C1x', ''], ['C2x', ''], ['C4x+', ''], ['C4+', ''], ['other', 'Other'],
];
export const BOAT_CODES = BOATS.map((b) => b[0]);
// How a boat shows in a list: its code, or "Other boat".
export const boatText = (code) => (code === 'other' ? 'Other boat' : BOAT_CODES.includes(code) ? code : '');
