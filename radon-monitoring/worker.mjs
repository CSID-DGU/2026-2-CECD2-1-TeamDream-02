import html from "./dist/index.html";
import {
  schedules,
  control,
  loadControl,
  persist,
  isBoard,
  decision,
  ack,
  lastAck,
  account,
  keep,
  restore,
} from "./backend.mjs";
import bootTimes from "./common_times.json";
import { observed, forecasted } from "./weather.mjs";
import { predict, RELIABLE_HOURS, info } from "./predict.mjs";

const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR,
  KST = 9 * HOUR;
const SPAN = 49 * HOUR; // 화면과 모델에 쓰는 과거 구간
const FIRST = Date.UTC(2026, 10, 11) - KST; // 설치일 2026-11-11 (KST)
const num = (v) => (Number.isFinite(v) ? v : null);

async function get(token, path) {
  const res = await fetch("https://radon.kafu.moe/v1/" + path, {
    headers: { Authorization: "Bearer " + token },
    redirect: "manual",
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("upstream " + res.status);
  return res;
}
async function records(token, query, after) {
  const out = [];
  for (let i = 0; i < 5; i++) {
    const res = await get(
      token,
      "records?" +
        query +
        "&limit=5000" +
        (after ? "&after=" + encodeURIComponent(after) : ""),
    );
    const raw = (await res.text()).trim();
    const rows = !raw ? [] : raw.split(/\n/).map((line) => JSON.parse(line));
    out.push(...rows);
    if (rows.length < 5000) break;
    after = res.headers.get("X-Last-Id");
    if (!after) throw Error("cursor");
  }
  return out;
}
const sample = (row) => {
  const r = row.record;
  return {
    id: row.id,
    time: row.t_ms,
    value: r.zd100_preheat ? null : num(r.zd100?.avg_4h),
    day: r.zd100_preheat ? null : num(r.zd100?.avg_24h),
    temp: num(r.bme280?.temp_c),
    humidity: num(r.bme280?.humidity_pct),
    pressure: num(r.bme280?.pressure_hpa),
  };
};

/* ---- 최근 자료: 처음에는 D1 저장분, 이후에는 새 기록만 받는다 ---- */
let samples = [],
  cursor = 0,
  leds = [],
  ledCursor = 0;
async function readRadon(token, db, now) {
  if (!cursor && db) {
    const { results } = await db
      .prepare("SELECT * FROM measurements WHERE time>=? ORDER BY time")
      .bind(now - SPAN)
      .all();
    const full =
      results.length > (SPAN / MIN) * 0.9 &&
      results[0].time < now - SPAN + 2 * HOUR;
    if (full) {
      samples = results;
      cursor = Math.max(...results.map((r) => r.id));
    }
  }
  const rows = (
    await records(
      token,
      `board=radon&event=sample&from_ms=${now - SPAN}&to_ms=${now}`,
      cursor,
    )
  ).filter((r) => Number.isFinite(r.t_ms));
  const known = new Set(samples.map((r) => r.id));
  const fresh = rows.map(sample).filter((r) => !known.has(r.id));
  samples = samples
    .concat(fresh)
    .filter((r) => r.time >= now - SPAN)
    .sort((a, b) => a.time - b.time);
  for (const r of fresh) cursor = Math.max(cursor, r.id);
  return samples;
}
/* 램프 1 (배기팬 운전) 점등·소등 구간 */
async function readFan(token, last, now) {
  const rows = await records(
    token,
    `board=servo&event=led_change&from_ms=${FIRST}&to_ms=${now}`,
    ledCursor,
  );
  for (const r of rows) {
    ledCursor = Math.max(ledCursor, r.id);
    if (Number.isFinite(r.t_ms) && Array.isArray(r.record.led_on))
      leds.push({
        time: r.t_ms,
        on: !!r.record.led_on[0],
        before: r.record.led_before?.[0],
      });
  }
  leds.sort((a, b) => a.time - b.time);
  const marks = leds.slice();
  if (marks.length && typeof marks[0].before === "boolean")
    marks.unshift({ time: FIRST + 15 * HOUR, on: marks[0].before });
  const lastOn = last.led_on?.[0];
  if (typeof lastOn === "boolean" && marks.at(-1)?.on !== lastOn)
    marks.push({ time: last.t_unix_ms, on: lastOn });
  const out = [];
  for (const m of marks)
    if (out.at(-1)?.on !== m.on) {
      if (out.length) out.at(-1).end = m.time;
      out.push({ start: m.time, end: null, on: m.on });
    }
  if (out.length) out.at(-1).end = num(last.t_unix_ms) ?? now;
  return out;
}

let weather = { obs: [], fc: [], issued: null, obsAt: 0, fcAt: 0, tried: 0 };
async function readWeather(now) {
  if (now - weather.tried < 10 * MIN) return;
  weather.tried = now;
  const [o, f] = await Promise.allSettled([observed(now), forecasted()]);
  const next = { ...weather };
  if (o.status === "fulfilled")
    Object.assign(next, { obs: o.value, obsAt: now });
  if (f.status === "fulfilled")
    Object.assign(next, {
      fc: f.value.rows,
      issued: f.value.issued,
      fcAt: now,
    });
  // 실패한 쪽이 있으면 2분 뒤 다시 시도
  if (o.status !== "fulfilled" || f.status !== "fulfilled") {
    next.tried = now - 8 * MIN;
    console.error("weather", o.reason?.message ?? "", f.reason?.message ?? "");
  }
  weather = next;
}

let cache,
  pending,
  tried = 0,
  failure;
async function read(token, db) {
  const now = Date.now();
  const boards = await get(token, "boards").then((r) => r.json());
  const last = (name) => boards.find((b) => b.board === name)?.last || {};
  const r = last("radon"),
    s = last("servo"),
    p = last("radon2");
  const [list, fan] = await Promise.all([
    readRadon(token, db, now),
    readFan(token, s, now),
    readWeather(now),
  ]);
  return {
    now,
    list,
    fan,
    current: {
      time: num(r.t_unix_ms),
      value: r.zd100_preheat ? null : num(r.zd100?.avg_4h),
      partial: !!r.zd100_avg_4h_partial,
      heat: !!r.zd100_preheat,
      temp: num(r.bme280?.temp_c),
      humidity: num(r.bme280?.humidity_pct),
      pressure: num(r.bme280?.pressure_hpa),
    },
    common: { time: num(p.t_unix_ms), value: num(p.zd100?.avg_4h) },
    servoTime: num(s.t_unix_ms),
    lights: [0, 1].map((i) =>
      typeof s.led_on?.[i] === "boolean" ? s.led_on[i] : null,
    ),
    boards: boards.map((b) => ({
      board: b.board,
      records: b.records,
      time: num(b.last?.t_unix_ms),
      received: num(b.last_received_ms),
      fw: b.last?.fw ?? null,
      rail: num(b.last?.power?.rail_v),
      temp: num(b.last?.board_temp_c),
    })),
  };
}
/* 모든 접속자가 1분에 한 번 받은 자료를 함께 쓴다. 수신 실패 때는 마지막 자료를 유지한다. */
async function latest(env, ctx) {
  if (
    (!cache || Date.now() - cache.now > 60000) &&
    Date.now() - tried > 15000
  ) {
    pending ??= read(
      env.RADON_TOKEN || globalThis.process?.env?.RADON_TOKEN,
      env.DB,
    )
      .then((d) => {
        cache = d;
        failure = null;
        // 기간 조회가 빨리 끝나도록 공용 구역 자료를 미리 받는다.
        ctx.waitUntil(
          readCommon(
            env.RADON_TOKEN || globalThis.process?.env?.RADON_TOKEN,
            Date.now(),
          ).catch((e) => console.error("common", e.message)),
        );
        if (env.DB)
          ctx.waitUntil(
            persist(env.DB, d.list)
              .then(() => keep(env.DB, d))
              .catch((e) => console.error(e.message)),
          );
      })
      .catch(async (e) => {
        await readWeather(Date.now()).catch(() => {});
        tried = Date.now();
        failure = e.message.startsWith("upstream ") ? e.message : e.name;
        console.error("read", failure);
      })
      .finally(() => (pending = null));
    // 수신이 늦으면 4초만 기다리고 마지막 자료로 답한다. 새 자료는 다음 조회에 쓴다.
    await Promise.race([pending, new Promise((r) => setTimeout(r, 4000))]);
  }
  if (!cache && env.DB) {
    const old = await restore(env.DB, Date.now() - SPAN).catch(() => null);
    cache ??= old;
  }
  if (!cache && pending) await pending;
  if (!cache) throw Error(failure || "unavailable");
  return cache;
}

/* 공용 구역 보드: 시계 없이 기록된 구간은 복원한 기동 시각(common_times.json, 오차 주간 5분, 야간 최대 48분)으로 시각을 정한다 */
let common = [],
  commonCursor = 0,
  commonAt = 0,
  commonJob;
function readCommon(token, now) {
  if (now - commonAt < 10 * MIN) return Promise.resolve(common);
  return (commonJob ??= loadCommon(token, now).finally(
    () => (commonJob = null),
  ));
}
async function loadCommon(token, now) {
  const rows = await records(token, "board=radon2&event=sample", commonCursor);
  for (const r of rows) {
    commonCursor = Math.max(commonCursor, r.id);
    const boot = bootTimes[r.record.boot_id];
    const time = Number.isFinite(r.t_ms)
      ? r.t_ms
      : boot
        ? boot + r.record.uptime_s * 1000
        : null;
    const { value } = sample(r);
    if (time && value != null) common.push({ time, value });
  }
  common.sort((a, b) => a.time - b.time);
  commonAt = now;
  return common;
}

/* ---- 기간 자료: 하루 단위로 받아 보관한다 ---- */
const daysKept = new Map();
async function oneDay(token, day, now) {
  const kept = daysKept.get(day);
  if (kept?.pending) return kept.pending;
  if (kept && (kept.done || now - kept.at < 60000)) return kept.rows;
  const load = records(
    token,
    `board=radon&event=sample&from_ms=${day}&to_ms=${day + DAY - 1}`,
  ).then((a) => {
    const rows = a.filter((r) => Number.isFinite(r.t_ms)).map(sample);
    if (daysKept.size > 45) daysKept.delete(daysKept.keys().next().value);
    daysKept.set(day, { at: now, done: now > day + DAY + HOUR, rows });
    return rows;
  });
  daysKept.set(day, { pending: load });
  return load.catch((e) => {
    daysKept.delete(day);
    throw e;
  });
}
const mean = (a) => {
  const v = a.filter((x) => x != null);
  return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null;
};
const fanAt = (fan, t) =>
  fan.find((f) => f.start <= t && t <= f.end)?.on ?? null;
/* 감시 장치는 5분마다 자료를 보낸다. 15분 안에 받은 상태는 현재까지 이어진 것으로 본다. */
const untilNow = (fan, servoTime) =>
  fan.length && Date.now() - servoTime < 15 * MIN
    ? [...fan.slice(0, -1), { ...fan.at(-1), end: Date.now() }]
    : fan;
async function history(env, ctx, url) {
  const date = url.searchParams.get("date") || "",
    days = Number(url.searchParams.get("days") || 1),
    step = Number(url.searchParams.get("step") || 600);
  const start = Date.parse(date + "T00:00:00+09:00"),
    now = Date.now();
  if (
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !(start >= FIRST && start <= now) ||
    ![1, 2, 3].includes(days) ||
    ![60, 600, 3600].includes(step)
  )
    return json({ error: true, reason: "range" }, 422);
  const last = await latest(env, ctx),
    fan = untilNow(last.fan, last.servoTime);
  const token = env.RADON_TOKEN || globalThis.process?.env?.RADON_TOKEN;
  const end = start + days * DAY;
  const shared = (await readCommon(token, now)).filter(
    (r) => r.time >= start && r.time < end,
  );
  const list = await Promise.all(
    Array.from({ length: days }, (_, i) => start + i * DAY)
      .filter((day) => day <= now)
      .map((day) => oneDay(token, day, now)),
  );
  const buckets = new Map(),
    ms = step * 1000;
  const slot = (t) => {
    const k = Math.floor(t / ms) * ms;
    if (!buckets.has(k)) buckets.set(k, { r: [], c: [] });
    return buckets.get(k);
  };
  for (const d of list) for (const r of d) slot(r.time).r.push(r);
  for (const r of shared) slot(r.time).c.push(r.value);
  return json({
    start,
    end,
    step,
    rows: [...buckets]
      .sort((a, b) => a[0] - b[0])
      .map(([time, b]) => ({
        time,
        value: mean(b.r.map((r) => r.value)),
        temp: mean(b.r.map((r) => r.temp)),
        humidity: mean(b.r.map((r) => r.humidity)),
        pressure: mean(b.r.map((r) => r.pressure)),
        common: mean(b.c),
        fan: fanAt(fan, Math.min(time + ms / 2, now)),
      })),
    fan: fan.filter((f) => f.end > start && f.start < end),
  });
}

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
/* 화면용 5분 평균 */
function thin(list) {
  const m = new Map();
  for (const r of list) {
    const k = Math.floor(r.time / 300000) * 300000;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return [...m].map(([time, a]) => ({
    time,
    value: mean(a.map((r) => r.value)),
    temp: mean(a.map((r) => r.temp)),
    humidity: mean(a.map((r) => r.humidity)),
    pressure: mean(a.map((r) => r.pressure)),
  }));
}
let calc = {},
  polled = null;
async function state(env, ctx) {
  const d = await latest(env, ctx);
  const control = await loadControl(env.DB, Date.now()).catch((e) => {
    console.error("control", e.message);
    return loadControl(null);
  });
  const old = Date.now() - d.current.time > 30 * MIN;
  const key = JSON.stringify([d.now, old, weather.tried, control]);
  if (calc.key !== key) {
    let model;
    const radon = d.list.filter((r) => r.value != null);
    try {
      if (!radon.length || old) throw Error("측정값 수신 지연");
      model = predict({
        now: d.now,
        radon,
        fan: d.fan,
        weather: [
          ...weather.obs,
          ...weather.fc.filter((f) => f.time > (weather.obs.at(-1)?.time ?? 0)),
        ],
        control,
      });
    } catch (e) {
      console.error("model", e.message);
      model = { error: e.message };
    }
    calc = { key, model };
  }
  return { d, control, model: calc.model };
}

/* GET /api/command : 현장 보드가 30초 간격 등으로 조회하는 지시값 (Authorization: Bearer BOARD_TOKEN)
   COMMAND_LINK=on 일 때만 지시를 보낸다. 기본값 off 에서는 항상 fan: null (현장 설비 조작 승인 전).
   fan: true 운전, false 정지, null 지시 없음. id 는 지시 내용이 바뀔 때만 바뀐다.
   자료가 10분 넘게 갱신되지 않았거나 관리자가 운전 방식을 저장한 적이 없으면 null 이다. */
const linked = (env) => env.COMMAND_LINK === "on";
async function command(env, ctx) {
  const now = Date.now();
  if (!linked(env)) {
    const { settings } = await loadControl(env.DB, now);
    return json({
      mode: settings.mode,
      fan: null,
      issued_ms: now,
      valid_until_ms: now + 5 * MIN,
      id: "link-off",
    });
  }
  polled = now;
  // 수동 지시는 측정 자료 수신과 무관하게 전달하고, 자동은 자료가 없으면 null 로 답한다.
  const { settings, commands } = await loadControl(env.DB, now);
  let fan = null,
    source = "none",
    until = Infinity;
  const c = commands.find((x) => x.start <= now && now < x.end);
  if (c) [fan, source, until] = [c.on, "manual-" + c.id, c.end];
  else if (settings.mode === "auto" && settings.revision > 0) {
    const s = await state(env, ctx).catch(() => null);
    if (s && !s.model.error && now - s.d.current.time < 10 * MIN) {
      const f = s.model.plan.fan.find((x) => x.start <= now && now < x.end);
      if (f) [fan, source, until] = [f.on, "plan", f.end];
    }
  }
  return json({
    mode: settings.mode,
    fan,
    issued_ms: now,
    valid_until_ms: Math.min(now + 5 * MIN, until),
    id: await decision(env.DB, now, settings.mode, fan, source),
  });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url),
      path = url.pathname;
    if (path === "/" || path === "/index.html")
      return new Response(html, {
        headers: {
          "Content-Type": "text/html;charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    try {
      if (["/api/session", "/api/login", "/api/logout"].includes(path))
        return await account(req, env, url);
      if (path.startsWith("/api/schedules"))
        return await schedules(req, env, url);
      if (path === "/api/control" || path.startsWith("/api/control/"))
        return await control(req, env, url);
      if (path === "/api/command" || path === "/api/command/ack") {
        if (!isBoard(req, env)) return json({}, 401);
        if (path === "/api/command/ack")
          return linked(env)
            ? await ack(req, env)
            : json({ ok: true, stored: false });
        if (req.method !== "GET") return json({}, 405);
        return await command(env, ctx);
      }
      if (req.method !== "GET") return json({}, 405);
      if (path === "/api/history") return await history(env, ctx, url);
      if (path !== "/api/data") return new Response(null, { status: 404 });
      const { d, control: c, model } = await state(env, ctx);
      const since = d.now - SPAN;
      return json({
        ...d,
        now: Date.now(),
        fetched: d.now,
        stale: failure || null,
        list: thin(d.list),
        commonList:
          d.common.time > since
            ? thin(
                (
                  await readCommon(
                    env.RADON_TOKEN || globalThis.process?.env?.RADON_TOKEN,
                    Date.now(),
                  ).catch(() => common)
                ).filter((r) => r.time >= since),
              ).map(({ time, value }) => ({ time, value }))
            : [],
        fan: untilNow(d.fan, d.servoTime).filter(
          (f) => f.end > d.now - 8 * DAY,
        ),
        weather: {
          obs: weather.obs.filter((o) => o.time >= since),
          fc: weather.fc.filter((f) => f.time > d.now - HOUR),
          issued: weather.issued,
          obsAt: weather.obsAt,
          fcAt: weather.fcAt,
        },
        // 작업자명은 공개하지 않는다. 이름은 관리자 키로 /api/schedules 에서만 조회한다.
        control: { ...c.settings, commands: c.commands, entries: c.entries },
        board: linked(env)
          ? { link: true, polled, ack: await lastAck(env.DB) }
          : { link: false },
        reliableHours: RELIABLE_HOURS,
        modelInfo: info,
        model,
      });
    } catch (e) {
      console.error(e.name, e.message);
      return json(
        {
          error: true,
          reason: e.message.startsWith("upstream ") ? e.message : e.name,
        },
        502,
      );
    }
  },
};
