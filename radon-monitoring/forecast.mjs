// Pump-room radon: forecast and fan planner. Plain ES module, no dependencies, no I/O.
// Physics: dC/dt = S - (lambda0 + kfan * fan(t)) * (C - Cin);  the sensor shows the 4 h mean of 1 h means of C.
// All times are ms since 1970. Constants live in model.json and are passed once with setModel(json).
let M = null, KER = null;
const MIN = 60000, BIN = 10, HOUR = 3600000;                 // BIN: minutes per step of every grid below
export function setModel(m) { M = m; KER = null; }
export function getModel() { return M; }

function kernel() {                                          // 60 min mean, then 240 min mean: 299 one-minute weights
  if (KER) return KER;
  const r = 60, w = 240, k = new Float64Array(r + w - 1);
  for (let i = 0; i < r; i++) for (let j = 0; j < w; j++) k[i + j] += 1 / (r * w);
  KER = k; return k;
}
const clean = (a, f) => (a || []).map(x => ({ t: +new Date(x.time), v: f(x) })).filter(x => Number.isFinite(x.t) && Number.isFinite(x.v)).sort((p, q) => p.t - q.t);
function lastAt(a, t) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t <= t) lo = m + 1; else hi = m; } return lo - 1; }
function stepAt(a, t, d) { const i = lastAt(a, t); return i >= 0 ? a[i].v : (a.length ? a[0].v : d); }

// ---- 1. air levels behind the sensor's average: non-negative least squares on the last 36 h, in 10-min bins.
// Unique solution; block pivoting on a banded system (one sensor value touches 31 neighbouring bins).
function bandSolve(Q, n, bw, idx, rhs) {                     // Cholesky of Q[idx,idx] (band kept), returns the solution
  const m = idx.length, W = bw + 1, L = new Float64Array(m * W), x = new Float64Array(m), first = new Int32Array(m);
  let p = 0;
  for (let i = 0; i < m; i++) {
    while (idx[i] - idx[p] > bw) p++;
    first[i] = p;
    for (let j = p; j <= i; j++) {
      let s = Q[idx[i] * W + (idx[i] - idx[j])];
      for (let q = Math.max(p, first[j]); q < j; q++) s -= L[i * W + (i - q)] * L[j * W + (j - q)];
      L[i * W + (i - j)] = i === j ? Math.sqrt(s) : s / L[j * W];
    }
  }
  for (let i = 0; i < m; i++) { let s = rhs[idx[i]]; for (let q = first[i]; q < i; q++) s -= L[i * W + (i - q)] * x[q]; x[i] = s / L[i * W]; }
  for (let i = m - 1; i >= 0; i--) { const v = x[i] /= L[i * W]; for (let q = first[i]; q < i; q++) x[q] -= L[i * W + (i - q)] * v; }
  return x;
}
function recover(R, now) {
  const k = kernel(), HIST = 2160, n = Math.floor((HIST + k.length) / BIN) + 1, bw = 31, W = bw + 1;
  const rho = 0.35 / 277, Q = new Float64Array(n * W), b = new Float64Array(n);
  const ys = []; let sum = 0;
  for (let a = 0; a < HIST; a += 4) { const t = now - a * MIN, i = lastAt(R, t); if (i < 0 || t - R[i].t > 20 * MIN || t <= R[0].t + 10 * MIN) continue; ys.push([a, R[i].v]); sum += R[i].v; }
  if (ys.length < 15) return null;
  const m = Math.max(5, sum / ys.length);
  const pat = [];                                            // weights per bin depend only on the minute within the bin
  for (let o = 0; o < BIN; o += 2) { const p = new Float64Array(W); for (let j = 0; j < k.length; j++) p[Math.floor((o + j) / BIN)] += k[j]; pat.push(p); }
  for (const [a, y] of ys) {
    const lo = Math.floor(a / BIN), p = pat[(a % BIN) / 2];
    for (let i = 0; i < W && lo + i < n; i++) { const v = p[i], z = (lo + i) * W; if (!v) continue; b[lo + i] += v * y; for (let j = 0; j <= i; j++) Q[z + i - j] += v * p[j]; }
  }
  for (let i = 0; i < n; i++) { Q[i * W] += rho * rho; b[i] += rho * rho * m; }
  const free = new Uint8Array(n).fill(1), x = new Float64Array(n); let best = n + 1, tries = 3;
  for (let it = 0; it < 5000; it++) {                         // usually 15 to 50 rounds; the one-at-a-time rule can need over 1,000
    const idx = []; for (let i = 0; i < n; i++) if (free[i]) idx.push(i);
    const s = bandSolve(Q, n, bw, idx, b); x.fill(0); idx.forEach((i, j) => { x[i] = s[j]; });
    const bad = [];
    for (let i = 0; i < n; i++) {
      if (free[i]) { if (x[i] < -1e-9) bad.push(i); continue; }
      let g = -b[i]; for (let j = Math.max(0, i - bw); j <= i; j++) g += Q[i * W + (i - j)] * x[j];
      for (let j = i + 1; j <= Math.min(n - 1, i + bw); j++) g += Q[j * W + (j - i)] * x[j];
      if (g < -1e-12) bad.push(i);
    }
    if (!bad.length) break;
    if (bad.length < best) { best = bad.length; tries = 3; bad.forEach(i => { free[i] ^= 1; }); }
    else if (tries > 0) { tries--; bad.forEach(i => { free[i] ^= 1; }); }
    else free[bad[bad.length - 1]] ^= 1;                     // safe rule: one at a time
  }
  for (let i = 0; i < n; i++) if (x[i] < 0) x[i] = 0;
  return x;                                                  // x[b] = mean air level b*10 .. b*10+10 min before now
}

// ---- 2. source term: recent mass balance, corrected by the small network
function mlp(net, x) {
  let out = 0;
  for (const p of net.members) {
    let h = x.map((v, i) => Math.max(-net.clip, Math.min(net.clip, (v - net.mean[i]) / net.sd[i])));
    for (let l = 0; l < p.W.length; l++) {
      const W = p.W[l], b = p.b[l], o = new Array(b.length);
      for (let j = 0; j < b.length; j++) { let s = b[j]; for (let i = 0; i < h.length; i++) s += W[j][i] * h[i]; o[j] = l < p.W.length - 1 ? Math.tanh(s) : s; }
      h = o;
    }
    out += net.cap * Math.tanh(h[0] / net.cap);
  }
  return out / net.members.length;
}
function setup({ now, radon, fan, weather, hours }) {
  if (!M) throw new Error('call setModel(json) with the contents of model.json first');
  const R = clean(radon, x => +x.value), F = clean(fan, x => (x.on ? 1 : 0)), A = [...(weather || [])].map(w => ({ t: +new Date(w.time), w })).sort((p, q) => p.t - q.t);
  now = +new Date(now); hours = Math.min(72, hours || 24);
  const N = Math.round(hours * 60 / BIN), x = recover(R, now);
  if (!x) return null;
  const nH = M.filter.length, c = []; for (let j = 0; j < 36; j++) { let s = 0; for (let i = 0; i < 6; i++) s += x[j * 6 + i]; c.push(s / 6); }
  const fanBack = []; for (let j = 0; j < 36; j++) { let s = 0; for (let i = 0; i < 6; i++) s += stepAt(F, now - (j * 60 + i * 10 + 5) * MIN, 1); fanBack.push(s / 6); }
  let l48 = 0, n48 = 0; for (const r of R) if (r.t > now - 48 * HOUR && r.t <= now) { l48 += r.v; n48++; } l48 /= Math.max(1, n48);
  const wAt = (t, key) => { let v = null; for (const a of A) { if (a.t > t) break; const q = a.w[key]; if (q !== null && q !== undefined && Number.isFinite(+q)) v = +q; } return v; };
  const w0 = (key, d) => { const v = wAt(now, key); return v === null ? d : v; };
  const p0 = wAt(now, 'pressure'), dp = h => { const q = wAt(now - h * HOUR, 'pressure'); return p0 === null || q === null ? 0 : p0 - q; };
  const base = { dT: M.room_temp - w0('temp', M.room_temp - 18), dp3: dp(3), dp12: dp(12), rh: w0('humidity', 60), lvl: Math.log(Math.max(20, l48) / 130) };
  // weights of the sensor average: known share (air already inside the window) for every 10-min step
  const k = kernel(), known = new Float64Array(N + 1);
  for (let s = 0; s <= N; s++) { let v = 0; for (let j = s * BIN; j < k.length; j++) v += k[j] * x[((j - s * BIN) / BIN) | 0]; known[s] = v; }
  const kw = []; for (let a = 0; a < 30; a++) { let s = 0; for (let j = a * BIN; j < Math.min(k.length, (a + 1) * BIN); j++) s += k[j]; kw.push(s); }
  const net = new Float64Array(N);
  if (M.net) for (let s = 0; s < N; s += 6) {                // the network is read once per hour ahead
    const h = (((now + (s * BIN + 30) * MIN) / HOUR + 9) % 24) * Math.PI / 12, f = { ...base, s1: Math.sin(h), k1: Math.cos(h), s2: Math.sin(2 * h), k2: Math.cos(2 * h) };
    const g = mlp(M.net, M.net.inputs.map(q => f[q])); for (let i = s; i < Math.min(N, s + 6); i++) net[i] = g;
  }
  const phys = (kf, l0) => {                                 // start level and source for one pair of exchange rates
    let S = 0; for (let j = 0; j < 36; j++) S += (l0 + kf * fanBack[j]) * (c[j] - M.c_in) / 36;
    S = M.s_keep * S + (1 - M.s_keep) * (l0 + kf * M.fan_mean) * (M.level_mean - M.c_in); S = Math.max(0.5, S);
    const eq = M.c_in + S / (l0 + kf * (fanBack.reduce((a, b) => a + b, 0) / 36)); let C0 = M.filter_rest * eq; for (let j = 0; j < nH; j++) C0 += M.filter[j] * c[j];
    return { kf, l0, S, C0: Math.max(0, C0) };
  };
  return { now, N, F, known, kw, net, phys, mid: phys(M.kfan, M.lambda0), range: [[M.kfan_lo, M.lambda0], [M.kfan_hi, M.lambda0], [M.kfan, M.lambda0_lo], [M.kfan_hi, M.lambda0_lo]].map(z => phys(...z)), fanNow: stepAt(F, now, 1) };
}
// exact step of the mass balance for a fan vector (one value per 10 min); returns air level and sensor value
function run(u, p, f) {
  const N = u.N, C = new Float64Array(N + 1), B = new Float64Array(N), V = new Float64Array(N + 1), dt = BIN / 60; C[0] = p.C0;
  const E = [Math.exp(-p.l0 * dt), Math.exp(-(p.l0 + p.kf) * dt)];
  for (let i = 0; i < N; i++) { const L = p.l0 + p.kf * f[i], e = E[f[i]], q = M.c_in + p.S * Math.exp(u.net[i]) / L, d = C[i] - q; C[i + 1] = q + d * e; B[i] = q + d * (1 - e) / (L * dt); }
  for (let s = 0; s <= N; s++) { let v = u.known[s]; for (let a = Math.max(0, s - 30); a < s; a++) v += u.kw[s - 1 - a] * B[a]; V[s] = v; }
  return { C, V };
}
function errAt(h) { const e = M.err, n = e.h.length; let i = 0; while (i < n - 1 && e.h[i + 1] < h) i++; if (h >= e.h[n - 1]) return [e.lo[n - 1], e.hi[n - 1]]; const w = (h - e.h[i]) / (e.h[i + 1] - e.h[i]); return [e.lo[i] + w * (e.lo[i + 1] - e.lo[i]), e.hi[i] + w * (e.hi[i + 1] - e.hi[i])]; }
function lines(u, f) {                                       // error of past forecasts, widened by the range of fan strength and natural air exchange
  const a = run(u, u.mid, f), alt = u.range.map(p => run(u, p, f).V), out = [], r = q => Math.round(q * 10) / 10;
  for (let s = 0; s <= u.N; s++) {
    const [lo, hi] = errAt(s * BIN / 60), v = a.V[s], d = alt.map(V => V[s] - v), up = Math.max(0, ...d), dn = Math.max(0, ...d.map(x => -x));
    out.push({ time: u.now + s * BIN * MIN, value: r(v), lo: r(Math.max(0, v - Math.hypot(lo, dn))), hi: r(v + Math.hypot(hi, up)), level: r(a.C[s]) });
  }
  return out;
}
const fanVector = (u, P) => { const f = new Uint8Array(u.N); for (let i = 0; i < u.N; i++) { const j = lastAt(P, u.now + (i * BIN + 5) * MIN); f[i] = j >= 0 ? P[j].v : u.fanNow; } return f; };
const toList = (u, f) => { const o = []; for (let i = 0; i < u.N; i++) if (i === 0 || f[i] !== f[i - 1]) o.push({ time: u.now + i * BIN * MIN, on: !!f[i] }); return o; };

export function forecast(a) { const u = setup(a); return u ? lines(u, fanVector(u, clean(a.plan, x => (x.on ? 1 : 0)))) : []; }

// ---- 3. planner: fewest fan hours with the predicted radon at or below the target while people are inside.
// basis 'both' (default): the sensor value AND the air level must be at or below the target; 'sensor' or 'air': only that one.
export function plan(a) {
  const { entries = [], overrides = [], target = 148, minRunMin = 30, minOffMin = 30, basis = 'both', margin = 0 } = a, u = setup(a);
  if (!u) return { fan: [], forecast: [], feasible: false, note: 'Not enough radon readings to plan.' };
  const N = u.N, mr = Math.max(1, Math.ceil(minRunMin / BIN)), mo = Math.max(1, Math.ceil(minOffMin / BIN)), T = target - margin, at = t => (+new Date(t) - u.now) / (BIN * MIN);
  const fix = new Int8Array(N).fill(-1); for (const o of overrides) for (let i = Math.max(0, Math.floor(at(o.start))); i < Math.min(N, Math.ceil(at(o.end))); i++) fix[i] = o.on ? 1 : 0;
  const ent = entries.map(e => [Math.max(0, Math.floor(at(e.start))), Math.min(N, Math.ceil(at(e.end)))]).filter(e => e[1] > 0 && e[0] < N && e[1] >= e[0]).sort((p, q) => p[0] - q[0]);
  // a switch shortly before now still counts for the minimum run / off time
  let since = 1e9; for (let i = u.F.length - 1; i >= 0; i--) if (u.F[i].t <= u.now && u.F[i].v !== u.fanNow) { since = Math.floor((u.now - (u.F[i + 1] ? u.F[i + 1].t : u.now)) / (BIN * MIN)); break; }
  const hold = Math.max(0, (u.fanNow ? mr : mo) - since); for (let i = 0; i < Math.min(N, hold); i++) if (fix[i] < 0) fix[i] = u.fanNow ? 3 : 2;
  const force = f => { for (let i = 0; i < N; i++) if (fix[i] >= 0) f[i] = fix[i] & 1; return f; };
  const peak = (f, e) => { const r = run(u, u.mid, f); let m = 0; for (let i = e[0]; i <= e[1]; i++) m = Math.max(m, basis === 'air' ? 0 : r.V[i], basis === 'sensor' ? 0 : r.C[i]); return m; };
  const tidy = f => {                                        // enforce minimum off, then minimum run; manual settings always win
    force(f);
    for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < N;) { let j = i; while (j < N && f[j] === f[i]) j++; if (!f[i] && i > 0 && j < N && j - i < mo) { let free = true; for (let q = i; q < j; q++) if (fix[q] >= 0) free = false; if (free) f.fill(1, i, j); } i = j; }
    for (let i = 0; i < N;) { let j = i; while (j < N && f[j] === f[i]) j++; if (f[i] && (i > 0 || !u.fanNow) && j - i < mr) { for (let q = i - 1; q >= 0 && j - q <= mr && fix[q] < 0; q--) { f[q] = 1; i = q; } for (let q = j; q < N && q - i < mr && fix[q] < 0; q++) { f[q] = 1; j = q + 1; } } i = j; }
    }
    return f;
  };
  const on = f => { let s = 0; for (const v of f) s += v; return s; }, starts = f => { let s = 0, p = u.fanNow; for (const v of f) { if (v && !p) s++; p = v; } return s; };
  const ok = (f, upto) => { const r = run(u, u.mid, f); for (let q = 0; q <= upto; q++) for (let i = ent[q][0]; i <= ent[q][1]; i++) if ((basis !== 'air' && r.V[i] > T + 1e-6) || (basis !== 'sensor' && r.C[i] > T + 1e-6)) return false; return true; };
  let f = tidy(new Uint8Array(N)); const late = [];
  for (let q = 0; q < ent.length; q++) {
    const reach = ent.slice(0, q + 1).map((_, i) => i).filter(i => !late.includes(i)), good = g => { const r = run(u, u.mid, g); for (const z of reach) for (let i = ent[z][0]; i <= ent[z][1]; i++) if ((basis !== 'air' && r.V[i] > T + 1e-6) || (basis !== 'sensor' && r.C[i] > T + 1e-6)) return false; return true; };
    if (good(f)) continue;
    let best = null; const [s, e] = ent[q];
    for (let b = Math.max(1, s - 6); b <= Math.max(1, e); b++) {       // last minute of the run, then the latest start that still works
      const mk = a0 => { const g = f.slice(); g.fill(1, a0, b); return tidy(g); };
      if (!good(mk(0))) continue;
      let lo = 0, hi = b; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (good(mk(m))) lo = m; else hi = m; }
      const g = mk(lo), c = on(g) + starts(g) * 1e-3; if (!best || c < best.c) best = { c, g };
    }
    if (best) f = best.g; else { late.push(q); f.fill(1, 0, Math.max(1, e)); f = tidy(f); }
  }
  const list = late.length ? ent.filter((_, i) => !late.includes(i)) : ent, fits = g => { const r = run(u, u.mid, g); for (const z of list) for (let i = z[0]; i <= z[1]; i++) if ((basis !== 'air' && r.V[i] > T + 1e-6) || (basis !== 'sensor' && r.C[i] > T + 1e-6)) return false; return true; };
  if (!late.length) for (let again = true, n = 0; again && n < 40; n++) {   // trim: drop any 10 min at the edge of a run that is not needed
    again = false;
    for (let i = 0; i < N; i++) if (f[i] && fix[i] < 0 && (i === 0 || !f[i - 1] || i === N - 1 || !f[i + 1])) { const g = f.slice(); g[i] = 0; tidy(g); if (on(g) < on(f) && fits(g)) { f = g; again = true; } }
  }
  const h = on(f) * BIN / 60, worst = ent.map(e => Math.round(peak(f, e))), clock = t => new Date(t + 9 * HOUR).toISOString().slice(5, 16).replace('T', ' ');
  const bad = ent.map((e, i) => [e, worst[i]]).filter(z => z[1] > target + 0.5);
  const note = !ent.length ? 'No entries in this period: the fan stays off unless set by hand.'
    : bad.length ? `Target ${target} not reached for the entry at ${bad.map(z => `${clock(u.now + z[0][0] * BIN * MIN)} (predicted peak ${z[1]})`).join(', ')}, even with the fan on.`
      : `Fan on ${h.toFixed(1)} h of ${(N * BIN / 60).toFixed(0)} h, ${starts(f)} start(s); highest predicted value during entries ${Math.max(...worst)}.`;
  return { fan: toList(u, f), forecast: lines(u, f), feasible: !bad.length, note, fanHours: h, starts: starts(f), entryPeaks: worst };
}
