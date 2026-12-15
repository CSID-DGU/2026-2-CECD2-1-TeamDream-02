let cache, pending;
async function read(token) {
  const now = Date.now();
  async function get(path) {
    const res = await fetch("https://radon.kafu.moe/v1/" + path, {
      headers: { Authorization: "Bearer " + token },
      redirect: "manual",
    });
    if (!res.ok) throw Error("upstream " + res.status);
    return res;
  }
  const num = (v) => (Number.isFinite(v) ? v : null);
  function point(r, time) {
    return {
      time,
      value: r.zd100_preheat ? null : num(r.zd100?.avg_4h),
      day: r.zd100_preheat ? null : num(r.zd100?.avg_24h),
    };
  }
  async function history() {
    const list = [];
    let after = "";
    for (let i = 0; i < 5; i++) {
      const res = await get(
        "records?board=radon&event=sample&limit=5000&from_ms=" +
          (now - 86400000) +
          "&to_ms=" +
          now +
          after,
      );
      const raw = (await res.text()).trim();
      const rows = !raw
        ? []
        : raw.startsWith("[")
          ? JSON.parse(raw)
          : raw.split(/\n/).map((line) => JSON.parse(line));
      for (const row of rows)
        if (Number.isFinite(row.t_ms))
          list.push({
            ...point(row.record, row.t_ms),
            id: row.id,
            partial: !!row.record.zd100_avg_4h_partial,
            temp: num(row.record.bme280?.temp_c),
            humidity: num(row.record.bme280?.humidity_pct),
            pressure: num(row.record.bme280?.pressure_hpa),
          });
      if (rows.length < 5000) break;
      const cursor = res.headers.get("X-Last-Id");
      if (!cursor) throw Error("cursor");
      after = "&after=" + encodeURIComponent(cursor);
    }
    return list.sort((a, b) => a.time - b.time);
  }
  const [boards, list] = await Promise.all([
    get("boards").then((r) => r.json()),
    history().catch(() => null),
  ]);
  const last = (name) => boards.find((b) => b.board === name)?.last || {};
  const r = last("radon"),
    s = last("servo");
  return {
    now,
    list,
    current: {
      ...point(r, num(r.t_unix_ms)),
      heat: !!r.zd100_preheat,
      temp: num(r.bme280?.temp_c),
      humidity: num(r.bme280?.humidity_pct),
      partial: !!r.zd100_avg_4h_partial,
      partialDay: !!r.zd100_avg_24h_partial,
    },
    servoTime: num(s.t_unix_ms),
    lights: [0, 1].map((i) => ({
      on: typeof s.led_on?.[i] === "boolean" ? s.led_on[i] : null,
      check: s["ldr" + (i + 1) + "_v"] >= 3.295,
    })),
  };
}
export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    if (path === "/" || path === "/index.html")
      return new Response(html, {
        headers: { "Content-Type": "text/html;charset=utf-8" },
      });
    if (path.startsWith("/api/schedules"))
      return schedules(req, env, new URL(req.url));
    if (path != "/api/data") return new Response(null, { status: 404 });
    try {
      if (!cache || Date.now() - cache.now > 50000) {
        pending ??= read(
          env.RADON_TOKEN || globalThis.process?.env?.RADON_TOKEN,
        ).finally(() => (pending = null));
        cache = await pending;
        cache.ventilation = infer(cache.list, cache.current, cache.now);
        if (cache.list && env.DB)
          ctx.waitUntil(
            persist(env.DB, cache).catch((e) => console.error(e.message)),
          );
      }
      return Response.json(
        {
          ...cache,
          list:
            cache.list?.map(({ time, value, day }) => ({ time, value, day })) ??
            null,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (e) {
      console.error(e.name);
      return Response.json(
        {
          error: true,
          reason: e.message.startsWith("upstream ") ? e.message : e.name,
        },
        { status: 502 },
      );
    }
  },
};
