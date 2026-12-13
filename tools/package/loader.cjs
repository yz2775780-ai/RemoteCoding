const vm = require("node:vm");
const fs = require("node:fs");
const v8 = require("node:v8");
v8.setFlagsFromString("--no-lazy");
const expected = VERSION_TUPLE;
if ([process.version,process.platform,process.arch,v8.cachedDataVersionTag()].join() !== expected.join()) {
  throw Error("Incompatible Node runtime. Required " + expected.slice(0,3).join(" "));
}
const cache = fs.readFileSync(__filename.slice(0,-4)+".bin");
if (require("node:crypto").createHash("sha256").update(cache).digest("hex") !== "BYTECODE_HASH") {
  throw Error("Runtime integrity check failed");
}
const script = new vm.Script(" ".repeat(CODE_LENGTH), {
  filename:"Runtime", cachedData:cache,
});
if (script.cachedDataRejected) throw Error("Incompatible runtime cache");
if (!__filename.endsWith("worker.cjs")) {
  const pidFile = __filename.slice(0,-4)+".running";
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error("Invalid PID");
    process.kill(pid,0);
    console.log("Service already running.");
    if (__filename.endsWith("workbench.cjs") && process.env.REMOTE_CODING_NO_OPEN !== "1") {
      const url = "http://127.0.0.1:" + Number(process.env.REMOTE_CODING_PORT || 8787) + "/admin";
      const [cmd,...args] = process.platform === "darwin" ? ["open",url] :
        process.platform === "win32" ? ["rundll32.exe","url.dll,FileProtocolHandler",url] : ["xdg-open",url];
      require("node:child_process").spawn(cmd,args,{stdio:"ignore",windowsHide:true}).on("error",()=>{}).unref();
    }
    process.exit(0);
  } catch (error) {
    if (error.code === "ESRCH") fs.unlinkSync(pidFile);
    else if (error.code !== "ENOENT") throw error;
  }
  fs.writeFileSync(pidFile,String(process.pid),{flag:"wx",mode:0o600});
  process.on("exit",()=>{try {if (fs.readFileSync(pidFile,"utf8") === String(process.pid)) fs.unlinkSync(pidFile);} catch {}});
  if (process.env.RC_SUPERVISED === "1") {
    delete process.env.RC_SUPERVISED;
    process.stdin.once("end", () => {
      if (!__filename.endsWith("workbench.cjs") || !process.emit("SIGTERM")) process.exit(0);
    });
    process.stdin.resume();
    process.stdin.unref?.();
  }
}
async function loadSDK() {
  const path = require("node:path");
  const home = require("node:os").homedir();
  const sdk = path.join(home, ".rc-free", "claude", "node_modules", "@anthropic-ai", "claude-agent-sdk", "sdk.mjs");
  if (!fs.existsSync(sdk)) throw Error("请按安装指南在本机安装 Claude Agent SDK。");
  return import(require("node:url").pathToFileURL(sdk).href);
}
script.runInThisContext()(require,__dirname,module,loadSDK);
