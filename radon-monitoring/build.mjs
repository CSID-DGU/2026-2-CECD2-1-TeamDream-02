import fs from "node:fs";
import { build } from "esbuild";
const client = await build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  minify: true,
  write: false,
  loader: { ".svg": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const html = fs
  .readFileSync("src/index.html", "utf8")
  .replace("/*css*/", () => fs.readFileSync("src/styles.css", "utf8"))
  .replace("/*js*/", () =>
    client.outputFiles[0].text.replace(/<\/script/g, "<\\/script"),
  );
fs.mkdirSync("dist/server", { recursive: true });
fs.writeFileSync("dist/index.html", html);
fs.cpSync("public", "dist/public", { recursive: true });
// Worker: 화면(html), 모델(forecast.mjs, model.json)을 한 파일로 묶는다.
await build({
  entryPoints: ["worker.mjs"],
  bundle: true,
  format: "esm",
  target: "es2022",
  charset: "utf8",
  outfile: "dist/server/index.js",
  loader: { ".html": "text" },
});
