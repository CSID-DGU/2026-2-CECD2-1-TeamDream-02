function respond(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
async function schedules(req, env, url) {
  if (
    !env.ADMIN_KEY ||
    req.headers.get("Authorization") !== "Bearer " + env.ADMIN_KEY
  )
    return respond({}, 401);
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
  if (stmt && !(await stmt.run()).meta.changes) return respond({}, 409);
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

function infer(rows, current, now) {
  const grid = 300000,
    end = (Math.floor((current.time + 60000) / grid) - 1) * grid;
  const threshold =
    current.value > 0 && !current.partial ? (current.value * 3) / 10 : null;
  const result = { auto: false, threshold, status: "waiting" };
  if (
    !threshold ||
    !current.time ||
    now - current.time > 600000 ||
    now < current.time
  )
    return result;
  const buckets = Array.from({ length: 49 }, () => []);
  for (const row of rows || []) {
    const i = 48 + Math.floor((row.time - end) / grid);
    if (i >= 0 && i <= 48 && !row.partial && row.time <= current.time)
      buckets[i].push(row);
  }
  const data = [];
  for (const key of ["value", "temp", "humidity", "pressure"]) {
    const col = buckets.map((b) => {
      const a = b.map((r) => r[key]).filter(Number.isFinite);
      return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    });
    for (let i = 0; i < 49; i++)
      if (col[i] === null) {
        if (!i || i === 48 || col[i + 1] === null) return result;
        col[i] = (col[i - 1] + col[i + 1]) / 2;
      }
    data.push(col);
  }
  const y = data[0].map(Math.log1p),
    last = y.slice(-12),
    avg = last.reduce((a, b) => a + b, 0) / 12;
  const angle = (2 * Math.PI * ((Math.floor(end / 3600000) + 9) % 24)) / 24;
  const x = [
    ...data.map((c) => c[48]),
    ...[1, 2, 3, 6, 12, 24, 48].map((i) => y[48 - i]),
    (y[48] - y[42]) / 6,
    (y[48] - y[36]) / 12,
    Math.sqrt(last.reduce((a, b) => a + (b - avg) ** 2, 0) / 11),
    Math.sin(angle),
    Math.cos(angle),
    data[3][48] - data[3][42],
  ];
  if (!x.every(Number.isFinite)) return result;
  let score = model.base;
  for (const tree of model.trees) {
    let n = tree[0];
    while (n.length > 1) n = tree[x[n[0]] <= n[1] ? n[2] : n[3]];
    score += n[0];
  }
  const predicted = Math.expm1(score);
  return {
    ...result,
    predicted,
    target: end + 3600000,
    status: predicted >= threshold ? "simulation" : "below",
  };
}
async function persist(db, d) {
  const max =
    (await db.prepare("SELECT max(id) AS id FROM measurements").first()).id ??
    0;
  const rows = d.list.filter((r) => r.id > max).sort((a, b) => a.id - b.id);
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
  const v = d.ventilation;
  if (v.predicted != null)
    queries.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO forecasts(time,predicted,threshold,status) VALUES(?,?,?,?)",
        )
        .bind(d.current.time, v.predicted, v.threshold, v.status),
    );
  for (let i = 0; i < queries.length; i += 40)
    await db.batch(queries.slice(i, i + 40));
}
