function respond(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
/* ---- 관리자: 환경 변수 ADMIN_KEY 하나. 화면은 세션 쿠키, API 는 Bearer 키 ---- */
const SESSION_MS = 8 * 3600000;
const hash = async (text) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const same = async (a, b) => !!a && !!b && (await hash(a)) === (await hash(b));
const cookieOf = (req) =>
  req.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)radon_session=([0-9a-f]{64})(?:;|$)/)?.[1];
const cookie = (value, age) =>
  `radon_session=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
async function session(req, env) {
  const token = cookieOf(req);
  if (!token || !env.DB) return null;
  return env.DB.prepare(
    "SELECT * FROM admin_sessions WHERE token_hash=? AND expires_at>?",
  )
    .bind(await hash(token), Date.now())
    .first();
}
async function isAdmin(req, env) {
  if (!env.ADMIN_KEY) return false;
  const bearer = req.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
  return bearer ? same(bearer, env.ADMIN_KEY) : !!(await session(req, env));
}
/* GET /api/session, POST /api/login {key}, POST /api/logout */
export async function account(req, env, url) {
  const now = Date.now();
  if (url.pathname === "/api/session" && req.method === "GET") {
    const s = await session(req, env);
    return respond({ admin: !!s, expires: s?.expires_at ?? null });
  }
  if (req.method !== "POST") return respond({}, 405);
  let value = "",
    age = 0;
  if (url.pathname === "/api/login") {
    const body = await req.json().catch(() => null);
    if (
      typeof body?.key !== "string" ||
      !(await same(body.key.trim(), env.ADMIN_KEY))
    )
      return respond({}, 401);
    value = [...crypto.getRandomValues(new Uint8Array(32))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    age = SESSION_MS / 1000;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at<=?").bind(
        now,
      ),
      env.DB.prepare(
        "INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES(?,?,?)",
      ).bind(await hash(value), now, now + SESSION_MS),
      log(env.DB, "관리자", "로그인"),
    ]);
  } else {
    const token = cookieOf(req);
    if (token)
      await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?")
        .bind(await hash(token))
        .run();
  }
  return Response.json(
    { admin: !!value, expires: value ? now + SESSION_MS : null },
    {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": cookie(value, age),
      },
    },
  );
}
const log = (db, action, detail) =>
  db
    .prepare("INSERT INTO control_log(time,action,detail) VALUES(?,?,?)")
    .bind(Date.now(), action, detail);

export async function schedules(req, env, url) {
  if (!(await isAdmin(req, env))) return respond({}, 401);
  const db = env.DB,
    method = req.method;
  const match = url.pathname.match(/^\/api\/schedules(?:\/(\d+)(\/toggle)?)?$/);
  if (!match) return respond({}, 404);
  const id = Number(match[1]),
    rev = Number(url.searchParams.get("revision"));
  let stmt;
  if (
    (method === "POST" && !match[1]) ||
    (method === "PUT" && id && !match[2])
  ) {
    const e = await req.json().catch(() => null);
    const time = (t) =>
      typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
    if (
      !e ||
      typeof e.name !== "string" ||
      !e.name.trim() ||
      e.name.length > 60 ||
      !time(e.start) ||
      !time(e.end) ||
      e.start === e.end ||
      !Array.isArray(e.days) ||
      !e.days.length ||
      e.days.length > 7 ||
      !e.days.every((i) => Number.isInteger(i) && i >= 0 && i <= 6) ||
      typeof e.enabled !== "boolean"
    )
      return respond({}, 422);
    const fields = [
      e.name.trim(),
      e.start,
      e.end,
      JSON.stringify([...new Set(e.days)].sort()),
      +e.enabled,
      Date.now(),
    ];
    stmt =
      method === "POST"
        ? db
            .prepare(
              "INSERT INTO work_schedules(name,start,end,days,enabled,updated_at,created_at) VALUES(?,?,?,?,?,?,?)",
            )
            .bind(...fields, Date.now())
        : db
            .prepare(
              "UPDATE work_schedules SET name=?,start=?,end=?,days=?,enabled=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?",
            )
            .bind(...fields, id, rev);
  } else if (method === "PATCH" && match[2])
    stmt = db
      .prepare(
        "UPDATE work_schedules SET enabled=1-enabled,revision=revision+1,updated_at=? WHERE id=? AND revision=?",
      )
      .bind(Date.now(), id, rev);
  else if (method === "DELETE" && id && !match[2])
    stmt = db
      .prepare("DELETE FROM work_schedules WHERE id=? AND revision=?")
      .bind(id, rev);
  else if (method !== "GET" || match[1]) return respond({}, 405);
  if (stmt) {
    if (!(await stmt.run()).meta.changes) return respond({}, 409);
    const word = {
      POST: "등록",
      PUT: "수정",
      PATCH: "사용 변경",
      DELETE: "삭제",
    };
    await log(
      db,
      "출입 일정",
      word[method] + (id ? " (번호 " + id + ")" : ""),
    ).run();
  }
  const rows = await db
    .prepare("SELECT * FROM work_schedules ORDER BY start,id")
    .all();
  return respond({
    schedules: rows.results.map((r) => ({
      ...r,
      days: JSON.parse(r.days),
      enabled: !!r.enabled,
    })),
  });
}

export async function persist(db, list) {
  const max =
    (await db.prepare("SELECT max(id) AS id FROM measurements").first()).id ??
    0;
  const rows = list.filter((r) => r.id > max).sort((a, b) => a.id - b.id);
  const queries = [];
  for (let i = 0; i < rows.length; i += 14) {
    const group = rows.slice(i, i + 14);
    queries.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO measurements(id,time,value,day,temp,humidity,pressure) VALUES " +
            group.map(() => "(?,?,?,?,?,?,?)").join(","),
        )
        .bind(
          ...group.flatMap((r) => [
            r.id,
            r.time,
            r.value,
            r.day,
            r.temp,
            r.humidity,
            r.pressure,
          ]),
        ),
    );
  }
  for (let i = 0; i < queries.length; i += 40)
    await db.batch(queries.slice(i, i + 40));
}

/* ---- 운전 제어: 설정, 수동 지시, 변경 이력 ---- */
export const defaults = {
  mode: "auto",
  target: 148,
  margin: 20, // 계획은 목표값에서 이 값을 뺀 농도를 기준으로 세운다
  minRun: 60,
  minOff: 60,
  revision: 0,
  updatedAt: null,
};

export async function loadControl(db, now) {
  if (!db) return { settings: defaults, commands: [], entries: [] };
  const [set, cmd, sched] = await db.batch([
    db.prepare("SELECT * FROM control_settings WHERE id=1"),
    db
      .prepare(
        "SELECT * FROM control_commands WHERE cancelled_at IS NULL AND end>? ORDER BY start,id",
      )
      .bind(now),
    db.prepare(
      "SELECT id,start,end,days,enabled FROM work_schedules ORDER BY start,id",
    ),
  ]);
  const s = set.results[0];
  return {
    settings: s
      ? {
          mode: s.mode,
          target: s.target,
          margin: s.margin,
          minRun: s.min_run,
          minOff: s.min_off,
          revision: s.revision,
          updatedAt: s.updated_at,
        }
      : defaults,
    commands: cmd.results.map((c) => ({
      id: c.id,
      on: c.state === "on",
      start: c.start,
      end: c.end,
      createdAt: c.created_at,
    })),
    entries: sched.results.map((r) => ({
      id: r.id,
      start: r.start,
      end: r.end,
      days: JSON.parse(r.days),
      enabled: !!r.enabled,
    })),
  };
}

const modeWord = { auto: "자동", manual: "수동" };
const within = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;

/* PUT    /api/control              {mode,target,margin,minRun,minOff,revision}
   POST   /api/control/commands     {state:"on"|"off", minutes}   -> 수동 방식으로 전환
   DELETE /api/control/commands/:id
   GET    /api/control/log                                                     */
export async function control(req, env, url) {
  if (!(await isAdmin(req, env))) return respond({}, 401);
  const db = env.DB,
    now = Date.now(),
    path = url.pathname.slice("/api/control".length);
  const body = ["PUT", "POST"].includes(req.method)
    ? await req.json().catch(() => null)
    : null;
  const { settings } = await loadControl(db, now);
  const store = (s) =>
    db
      .prepare(
        "INSERT INTO control_settings(id,mode,target,margin,min_run,min_off,revision,updated_at) VALUES(1,?,?,?,?,?,?,?) " +
          "ON CONFLICT(id) DO UPDATE SET mode=excluded.mode,target=excluded.target,margin=excluded.margin,min_run=excluded.min_run," +
          "min_off=excluded.min_off,revision=excluded.revision,updated_at=excluded.updated_at WHERE control_settings.revision=excluded.revision-1",
      )
      .bind(
        s.mode,
        s.target,
        s.margin,
        s.minRun,
        s.minOff,
        settings.revision + 1,
        now,
      );

  if (req.method === "GET" && path === "") return respond({ ok: true });
  if (req.method === "GET" && path === "/log") {
    const rows = await db
      .prepare("SELECT * FROM control_log ORDER BY id DESC LIMIT 100")
      .all();
    return respond({ log: rows.results });
  }
  if (req.method === "PUT" && path === "") {
    if (
      !body ||
      !(body.mode in modeWord) ||
      !within(body.target, 20, 1000) ||
      !within(body.margin, 0, body.target / 2) ||
      !Number.isInteger(body.minRun) ||
      !within(body.minRun, 10, 720) ||
      !Number.isInteger(body.minOff) ||
      !within(body.minOff, 10, 720)
    )
      return respond({}, 422);
    if (body.revision !== settings.revision) return respond({}, 409);
    const done = await store(body).run();
    if (!done.meta.changes) return respond({}, 409);
    // 자동으로 바꾸면 남아 있는 수동 지시를 해제한다.
    if (body.mode === "auto")
      await db
        .prepare(
          "UPDATE control_commands SET cancelled_at=? WHERE cancelled_at IS NULL AND end>?",
        )
        .bind(now, now)
        .run();
    await log(
      db,
      "운전 설정",
      `${modeWord[body.mode]}, 목표값 ${body.target} Bq/㎥, 목표 여유 ${body.margin} Bq/㎥, 최소 운전 ${body.minRun}분, 최소 정지 ${body.minOff}분`,
    ).run();
    return respond({ ok: true });
  }
  if (req.method === "POST" && path === "/commands") {
    if (
      !body ||
      !["on", "off"].includes(body.state) ||
      !Number.isInteger(body.minutes) ||
      !within(body.minutes, 10, 1440)
    )
      return respond({}, 422);
    const end = now + body.minutes * 60000;
    // 새 지시가 앞선 지시를 대신한다.
    await db.batch([
      db
        .prepare(
          "UPDATE control_commands SET cancelled_at=? WHERE cancelled_at IS NULL AND end>?",
        )
        .bind(now, now),
      db
        .prepare(
          "INSERT INTO control_commands(state,start,end,created_at) VALUES(?,?,?,?)",
        )
        .bind(body.state, now, end, now),
      store({ ...settings, mode: "manual" }),
      log(
        db,
        "수동 지시",
        `${body.state === "on" ? "운전" : "정지"} ${body.minutes}분`,
      ),
    ]);
    return respond({ ok: true });
  }
  const m = path.match(/^\/commands\/(\d+)$/);
  if (req.method === "DELETE" && m) {
    const done = await db
      .prepare(
        "UPDATE control_commands SET cancelled_at=? WHERE id=? AND cancelled_at IS NULL",
      )
      .bind(now, Number(m[1]))
      .run();
    if (!done.meta.changes) return respond({}, 409);
    await log(db, "수동 지시", `해제 (번호 ${m[1]})`).run();
    return respond({ ok: true });
  }
  return respond({}, 404);
}

/* ---- 현장 보드 연동 ---- */
export const isBoard = (req, env) =>
  !!env.BOARD_TOKEN &&
  req.headers.get("Authorization") === "Bearer " + env.BOARD_TOKEN;

/* 같은 지시가 이어지면 같은 번호, 내용이 바뀌면 새 번호 */
export async function decision(db, now, mode, fan, source) {
  const last = await db
    .prepare("SELECT * FROM board_commands ORDER BY id DESC LIMIT 1")
    .first();
  const value = fan == null ? null : +fan;
  if (
    last &&
    last.mode === mode &&
    last.fan === value &&
    last.source === source
  )
    return "c" + last.id;
  const done = await db
    .prepare("INSERT INTO board_commands(time,mode,fan,source) VALUES(?,?,?,?)")
    .bind(now, mode, value, source)
    .run();
  return "c" + done.meta.last_row_id;
}

const results = ["pressed", "already", "dry_run", "refused", "failed"];
export async function ack(req, env) {
  if (req.method !== "POST") return respond({}, 405);
  const b = await req.json().catch(() => null);
  const lamp = (v) => v === null || typeof v === "boolean";
  if (
    !b ||
    typeof b.id !== "string" ||
    !b.id ||
    b.id.length > 40 ||
    !results.includes(b.result) ||
    !Array.isArray(b.lamp) ||
    b.lamp.length !== 2 ||
    !b.lamp.every(lamp) ||
    !Number.isFinite(b.at_ms)
  )
    return respond({}, 422);
  const bit = (v) => (v === null ? null : +v);
  await env.DB.prepare(
    "INSERT INTO board_acks(command_id,result,lamp1,lamp2,at_ms,received_at) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      b.id,
      b.result,
      bit(b.lamp[0]),
      bit(b.lamp[1]),
      Math.round(b.at_ms),
      Date.now(),
    )
    .run();
  return respond({ ok: true });
}
export const lastAck = (db) =>
  db
    ? db
        .prepare("SELECT * FROM board_acks ORDER BY id DESC LIMIT 1")
        .first()
        .catch(() => null)
    : null;

/* 마지막 수신 자료 보관·복원 */
export const keep = (db, d) =>
  db
    .prepare(
      "INSERT INTO last_data(id,time,json) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET time=excluded.time,json=excluded.json",
    )
    .bind(d.now, JSON.stringify({ ...d, list: undefined }))
    .run();
export async function restore(db, since) {
  const [last, rows] = await db.batch([
    db.prepare("SELECT json FROM last_data WHERE id=1"),
    db
      .prepare("SELECT * FROM measurements WHERE time>=? ORDER BY time")
      .bind(since),
  ]);
  return last.results[0]
    ? { ...JSON.parse(last.results[0].json), list: rows.results }
    : null;
}
