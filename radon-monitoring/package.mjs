/* npm run package : 서버에 복사할 파일만 release/ 에 모은다. */
import fs from "node:fs";
const out = "release";
for (const f of ["server.js", "dist/server/index.js"])
  if (!fs.existsSync(f)) throw Error(f + " 없음. npm run build 먼저 실행");
fs.mkdirSync(out + "/dist/server", { recursive: true });
fs.mkdirSync(out + "/drizzle", { recursive: true });
fs.copyFileSync("server.js", out + "/server.js");
fs.copyFileSync("dist/server/index.js", out + "/dist/server/index.js");
fs.cpSync("dist/public", out + "/dist/public", { recursive: true });
for (const f of fs.readdirSync("drizzle"))
  if (f.endsWith(".sql"))
    fs.copyFileSync("drizzle/" + f, out + "/drizzle/" + f);
fs.writeFileSync(
  out + "/package.json",
  JSON.stringify({ private: true, type: "module", engines: { node: ">=22.13" } }) + "\n",
);
console.log("release/ 준비 완료");
