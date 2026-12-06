export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const today = () => new Date().toISOString().slice(0, 10);
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const money = (n) => Number(n || 0).toFixed(2);
export const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);

// Date ranges are [start, end): a new student may start on the day the previous one leaves.
export const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

export function need(ok, msg) {
  if (!ok) throw new Error(msg);
}

// Months billed so far for one allocation (first month is due on the start date).
export function monthsDue(start, end, asOf) {
  const last = asOf < end ? asOf : addDays(end, -1);
  if (last < start) return 0;
  const s = new Date(start);
  const l = new Date(last);
  let m = (l.getUTCFullYear() - s.getUTCFullYear()) * 12 + l.getUTCMonth() - s.getUTCMonth();
  if (l.getUTCDate() < s.getUTCDate()) m -= 1;
  return m + 1;
}
