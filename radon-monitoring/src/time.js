export const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR,
  KST = 9 * HOUR;
export const week = ["일", "월", "화", "수", "목", "금", "토"];
const iso = (t) => new Date(t + KST).toISOString();
export const hm = (t) => (t == null ? "-" : iso(t).slice(11, 16));
export const ymd = (t) => iso(t).slice(0, 10);
export const md = (t) => iso(t).slice(5, 10);
export const mdhm = (t) =>
  t == null ? "-" : iso(t).slice(5, 10) + " " + iso(t).slice(11, 16);
export const full = (t) =>
  t == null ? "-" : ymd(t) + " " + iso(t).slice(11, 19);
export const wday = (t) => week[new Date(t + KST).getUTCDay()];
export const span = (ms) => {
  const m = Math.round(ms / MIN),
    h = Math.floor(m / 60);
  return (
    (h ? h + "시간 " : "") + (m % 60 || !h ? (m % 60) + "분" : "")
  ).trim();
};
export const fix = (v, n = 0) =>
  v == null || !Number.isFinite(v) ? "-" : v.toFixed(n);
