/* 로컬 시험 실행 (npm run local). 배포 대상 아님.
   RADON_TOKEN_FILE 의 토큰을 환경 변수로 넘겨 server.js 를 127.0.0.1:8788 에서 실행한다.
   로컬 키와 자료 파일은 LOCAL_DIR (기본 .local/) 에 생성하며 git 에 올리지 않는다.      */
import fs from "node:fs";
import { randomBytes } from "node:crypto";
const dir = process.env.LOCAL_DIR || ".local";
fs.mkdirSync(dir, { recursive: true });
for (const [name, file] of [
  ["ADMIN_KEY", "admin_key"],
  ["BOARD_TOKEN", "board_token"],
]) {
  const p = `${dir}/${file}`;
  if (!fs.existsSync(p))
    fs.writeFileSync(p, randomBytes(9).toString("base64url") + "\n", { mode: 0o600 });
  process.env[name] ||= fs.readFileSync(p, "utf8").trim();
}
if (process.env.RADON_TOKEN_FILE)
  process.env.RADON_TOKEN = fs.readFileSync(process.env.RADON_TOKEN_FILE, "utf8").trim();
process.env.RADON_DB ||= `${dir}/radon.db`;
process.env.HOST = "127.0.0.1";
process.env.PORT ||= "8788";
console.log(`로컬 키 파일: ${dir}/admin_key, ${dir}/board_token`);
await import("./server.js");
