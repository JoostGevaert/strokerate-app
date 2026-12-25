// Number formats for the display.
export function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}
// A length of time without seconds, for summaries: { value: '1:11', unit: 'hr' },
// { value: '47', unit: 'min' }, or seconds under a minute. text(): "1:11 hr".
export function duration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60;
  const d = h ? { value: `${h}:${String(m).padStart(2, '0')}`, unit: 'hr' } : m ? { value: `${m}`, unit: 'min' } : { value: `${sec}`, unit: 's' };
  return { ...d, text: () => d.value + ' ' + d.unit };
}
export function split(sec) {
  if (sec === null || sec === undefined || !isFinite(sec) || sec >= 600) return '-:--.-';
  const t = Math.round(sec * 10) / 10, m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

// An outing in a list: "11.88 km · 1:11:10 · 2:35.1 /500m". Leaves out what isn't known.
// split_s: the average split while rowing (rests left out, as on the dashboard),
// where known; otherwise time / distance (older outings).
export function totals({ distance_m, sec, split_s } = {}) {
  const km = Number.isFinite(distance_m) ? (distance_m / 1000).toFixed(2) + ' km' : null;
  const t = Number.isFinite(sec) && sec > 0 ? clock(sec) : null;
  const sp = Number.isFinite(split_s) && split_s > 0 ? split(split_s) + ' /500m' : km && t && distance_m > 0 ? split(sec / (distance_m / 500)) + ' /500m' : null;
  return [km, t, sp].filter(Boolean).join(' · ');
}

// Dates and times everywhere: "Wed 16 Dec 2026, 10:18" (day before month, 24-hour), the same on every phone.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function when(d, { year = false } = {}) {
  d = d instanceof Date ? d : new Date(d);
  if (isNaN(d)) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}${year ? ' ' + d.getFullYear() : ''}, ${hm}`;
}

// The app's Distance tile: meters below 1 km, then km with 2 decimals (every 10 m),
// rounded down so it never runs ahead. joost: five digits got squeezed and nobody
// needs the last meter on the water.
export function distance(m) {
  const v = Math.max(0, m || 0);
  if (v < 1000) return { text: String(Math.floor(v)), unit: 'm' };
  return { text: (Math.floor(v / 10) / 100).toFixed(2), unit: 'km' };
}

// A count with a narrow no-break space between thousands (1 188 strokes), easier to read.
export function count(n) {
  return String(Math.floor(n || 0)).replace(/\B(?=(\d{3})+$)/g, '\u202f');
}
