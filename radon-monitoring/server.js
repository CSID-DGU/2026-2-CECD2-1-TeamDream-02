/* 자체 서버 실행 파일. Node 24 (22.13 이상), 외부 패키지 없음.
   Cloudflare Worker 와 같은 dist/server/index.js 를 node:http 와 node:sqlite 로 실행한다.
   환경 변수: RADON_TOKEN, ADMIN_KEY, RADON_DB (SQLite 파일) 필수,
   BOARD_TOKEN (현장 보드용, 없으면 /api/command 사용 안 함), COMMAND_LINK (on 일 때만
   지시 전달, 기본 off), HOST, PORT                                                    */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.dirname(fileURLToPath(import.meta.url));
const { RADON_TOKEN, ADMIN_KEY, RADON_DB } = process.env;
const HOST = process.env.HOST || "127.0.0.1",
  PORT = Number(process.env.PORT || 8091);
function stop(text) {
  console.error("시작 불가: " + text);
  process.exit(1);
}
for (const name of ["RADON_TOKEN", "ADMIN_KEY", "RADON_DB"])
  if (!process.env[name]?.trim()) stop("환경 변수 " + name + " 없음");
if (ADMIN_KEY.length < 12) stop("ADMIN_KEY 는 12자 이상이어야 함");
if (["0.0.0.0", "::", "*"].includes(HOST))
  stop("HOST 는 127.0.0.1 등 특정 주소만 허용");
const { default: worker } = await import("./dist/server/index.js");

/* ---- SQLite 파일을 D1 과 같은 방식으로 사용 ---- */
let sql;
try {
  sql = new DatabaseSync(RADON_DB);
  sql.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS _migrations(name TEXT PRIMARY KEY, applied_at INTEGER)",
  );
  const dir = path.join(root, "drizzle");
  for (const f of fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    if (sql.prepare("SELECT 1 FROM _migrations WHERE name=?").get(f)) continue;
    sql.exec("BEGIN");
    for (const s of fs
      .readFileSync(path.join(dir, f), "utf8")
      .split("--> statement-breakpoint"))
      sql.exec(s);
    sql.prepare("INSERT INTO _migrations VALUES(?,?)").run(f, Date.now());
    sql.exec("COMMIT");
    console.log("표 생성: " + f);
  }
} catch (e) {
  stop("데이터베이스 " + RADON_DB + ": " + e.message);
}
const plain = (r) => ({ ...r });
class Statement {
  constructor(text, args = []) {
    this.text = text;
    this.args = args;
  }
  bind(...args) {
    return new Statement(this.text, args);
  }
  exec() {
    const s = (cached[this.text] ??= sql.prepare(this.text));
    if (/^\s*(SELECT|WITH)/i.test(this.text))
      return {
        success: true,
        results: s.all(...this.args).map(plain),
        meta: { changes: 0 },
      };
    const r = s.run(...this.args);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(r.changes),
        last_row_id: Number(r.lastInsertRowid),
      },
    };
  }
  async all() {
    return this.exec();
  }
  async run() {
    return this.exec();
  }
  async first(column) {
    const row = this.exec().results[0] ?? null;
    return column && row ? row[column] : row;
  }
}
const cached = Object.create(null);
const DB = {
  prepare: (text) => new Statement(text),
  async batch(list) {
    sql.exec("BEGIN");
    try {
      const out = list.map((s) => s.exec());
      sql.exec("COMMIT");
      return out;
    } catch (e) {
      sql.exec("ROLLBACK");
      throw e;
    }
  },
};
const BOARD_TOKEN = (process.env.BOARD_TOKEN || "").trim();
if (!BOARD_TOKEN) console.log("BOARD_TOKEN 없음: /api/command 사용 안 함");
const env = {
  RADON_TOKEN: RADON_TOKEN.trim(),
  ADMIN_KEY: ADMIN_KEY.trim(),
  BOARD_TOKEN,
  DB,
};
env.COMMAND_LINK = process.env.COMMAND_LINK === "on" ? "on" : "off";
console.log("현장 지시 전달(COMMAND_LINK): " + env.COMMAND_LINK);
const ctx = {
  waitUntil: (p) => Promise.resolve(p).catch((e) => console.error(e.message)),
};

/* ---- 관리자 키 오입력 제한: 주소마다 15분에 10회, 전체 100회 ---- */
const WINDOW = 15 * 60000,
  fails = new Map();
const count = (k, now) => {
  const a = (fails.get(k) || []).filter((t) => now - t < WINDOW);
  if (a.length) fails.set(k, a);
  else fails.delete(k);
  return a;
};
const blocked = (ip, now) =>
  count(ip, now).length >= 10 || count("*", now).length >= 100;
setInterval(() => {
  const now = Date.now();
  for (const k of fails.keys()) count(k, now);
}, WINDOW).unref();

/* ---- 응답 머리글 ---- */
const page = await (
  await worker.fetch(new Request("http://localhost/"), env, ctx)
).text();
const hash = (tag) =>
  [...page.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))]
    .map(
      (m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`,
    )
    .join(" ");
const security = {
  "Content-Security-Policy":
    `default-src 'none'; script-src ${hash("script")}; style-src ${hash("style")}; ` +
    "font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
const types = { ".woff2": "font/woff2", ".txt": "text/plain;charset=utf-8" };
const statics = new Map();
const pub = path.join(root, "dist/public");
for (const f of fs.readdirSync(pub, { recursive: true })) {
  const full = path.join(pub, f);
  if (fs.statSync(full).isFile())
    statics.set("/" + String(f).split(path.sep).join("/"), {
      body: fs.readFileSync(full),
      type: types[path.extname(full)] || "application/octet-stream",
    });
}

const local = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
async function handle(req, res) {
  const peer = req.socket.remoteAddress,
    proxied = local.has(peer);
  const ip = (proxied && req.headers["x-real-ip"]) || peer;
  const proto =
    proxied && req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const send = (status, headers, body) => {
    const h = { ...security, ...headers };
    if (proto === "https") h["Strict-Transport-Security"] = "max-age=31536000";
    if (
      body?.length > 1400 &&
      /gzip/.test(req.headers["accept-encoding"] || "") &&
      /text|json/.test(h["content-type"] || "")
    ) {
      body = zlib.gzipSync(body, { level: 5 });
      h["content-encoding"] = "gzip";
      h.vary = "Accept-Encoding";
    }
    h["content-length"] = body?.length ?? 0;
    res.writeHead(status, h);
    res.end(req.method === "HEAD" ? undefined : body);
  };
  const url = new URL(req.url, proto + "://localhost");
  const file = statics.get(url.pathname);
  if (file && ["GET", "HEAD"].includes(req.method))
    return send(
      200,
      { "content-type": file.type, "cache-control": "public, max-age=2592000" },
      file.body,
    );

  const now = Date.now(),
    auth = req.headers.authorization;
  const tries = auth || url.pathname === "/api/login";
  if (tries && blocked(ip, now))
    return send(
      429,
      { "retry-after": "900", "content-type": "application/json" },
      Buffer.from("{}"),
    );
  // 다른 사이트에서 보낸 변경 요청 거부
  const origin = req.headers.origin;
  if (
    origin &&
    !["GET", "HEAD"].includes(req.method) &&
    URL.parse(origin)?.host !== req.headers.host
  )
    return send(403, { "content-type": "application/json" }, Buffer.from("{}"));
  let body;
  if (!["GET", "HEAD"].includes(req.method)) {
    const parts = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 16384) return send(413, { connection: "close" }, null);
      parts.push(c);
    }
    if (size) body = Buffer.concat(parts);
  }
  const headers = { "content-type": req.headers["content-type"] || "" };
  if (auth) headers.authorization = auth;
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  const out = await worker.fetch(
    new Request(url, {
      method: req.method === "HEAD" ? "GET" : req.method,
      headers,
      body,
    }),
    env,
    ctx,
  );
  if (tries && out.status === 401)
    for (const k of [ip, "*"]) fails.set(k, [...count(k, now), now]);
  send(
    out.status,
    Object.fromEntries(out.headers),
    Buffer.from(await out.arrayBuffer()),
  );
}
const server = http.createServer(
  { requestTimeout: 15000, headersTimeout: 10000 },
  (req, res) =>
    handle(req, res).catch((e) => {
      console.error(e.name, e.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }),
);
server.on("error", (e) => stop(e.message));
server.listen(PORT, HOST, () =>
  console.log(`http://${HOST}:${PORT} 실행 중, 자료 ${RADON_DB}`),
);
for (const s of ["SIGTERM", "SIGINT"])
  process.on(s, () => {
    server.close(() => {
      sql.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  });
