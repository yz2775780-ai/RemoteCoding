import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { homedir } from "node:os";

if (+process.versions.node.split(".")[0] < 22) throw Error("需要 Node.js 22 或以上版本");
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
process.env.PATH = [join(homedir(), ".local/bin"), process.env.PATH].join(process.platform === "win32" ? ";" : ":");
// Check before npm ci so a second launch never replaces live dependencies.
const origin = "http://127.0.0.1:8787";
const running = await fetch(origin, { redirect:"error", signal:AbortSignal.timeout(1500) })
  .then(async res => res.ok && (await res.text()).includes('<html data-local="true"'))
  .catch(() => false);
if (running) {
  if (process.argv.includes("--reset-key")) throw Error("请先停止正在运行的工作台，再重置密钥。");
  console.log("工作台已运行", origin, origin + "/admin");
  if (process.env.REMOTE_CODING_NO_OPEN !== "1") {
    const { openLocal } = await import("./autostart.mjs");
    openLocal(origin + "/admin");
  }
  process.exit(0);
}
for (const folder of ["phodex-bridge", "web-client"]) {
  const hash = createHash("sha256").update(readFileSync(folder + "/package-lock.json")).digest("hex");
  const mark = folder + "/node_modules/.remote-coding-install";
  if (existsSync(mark) && readFileSync(mark, "utf8") === hash) continue;
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "ci", "--omit=optional",
    "--ignore-scripts", "--no-audit", "--no-fund"], { cwd:folder, stdio:"inherit" });
  if (result.status !== 0) process.exit(1);
  writeFileSync(mark, hash);
}
await import("./server.mjs");
