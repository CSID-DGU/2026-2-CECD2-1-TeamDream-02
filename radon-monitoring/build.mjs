import fs from "node:fs";
import { build } from "esbuild";
const result = await build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  minify: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const html = fs
  .readFileSync("src/index.html", "utf8")
  .replace("/*css*/", () => fs.readFileSync("src/styles.css", "utf8"))
  .replace("/*js*/", () => result.outputFiles[0].text);
fs.mkdirSync("dist/server", { recursive: true });
fs.writeFileSync("dist/index.html", html);
fs.writeFileSync(
  "dist/server/index.js",
  "const html=" +
    JSON.stringify(html) +
    ";\n" +
    "const model=" +
    fs.readFileSync("hgb.json", "utf8") +
    ";\n" +
    fs.readFileSync("backend.mjs", "utf8") +
    "\n" +
    fs.readFileSync("worker.mjs", "utf8"),
);
