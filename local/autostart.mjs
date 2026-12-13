import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const home = homedir();
const server = fileURLToPath(new URL("./server.mjs", import.meta.url));
const launcher = null;
const command = launcher ? [launcher] : [process.execPath, server];
const label = "org.remotecoding.workbench";
const target = {
  darwin: join(home, "Library", "LaunchAgents", label + ".plist"),
  linux: join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "autostart", label + ".desktop"),
  win32: process.env.APPDATA && join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu",
    "Programs", "Startup", "RemoteCoding.lnk"),
}[process.platform];

export function openLocal(url) {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] :
    process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  spawn(command, args, { stdio:"ignore", windowsHide:true }).on("error", () => {}).unref();
}

export function loginStartup() {
  return target ? existsSync(target) : null;
}

function launchAgent() {
  const xml = str => "<string>" + str.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;") + "</string>";
  // Never persist the caller's environment (it may contain model credentials).
  const path = process.env.PATH.split(":").filter(p => p.startsWith("/") && !p.endsWith("/node_modules/.bin"));
  return '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
    "<key>Label</key>" + xml(label) + "<key>RunAtLoad</key><true/>" +
    "<key>ProgramArguments</key><array>" + [...command, "--background"].map(xml).join("") +
    "</array><key>EnvironmentVariables</key><dict><key>PATH</key>" + xml([...new Set(path)].join(":")) +
    "</dict></dict></plist>\n";
}

function desktopEntry() {
  const quote = value => {
    if (/[\r\n]/.test(value)) throw Error();
    return '"' + value.replace(/["$\\\x60]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%") + '"';
  };
  return "[Desktop Entry]\nType=Application\nName=RemoteCoding\nExec=" +
    command.map(quote).join(" ") + " --background\nTerminal=false\n";
}

export function setLoginStartup(enabled) {
  if (!target || typeof enabled !== "boolean") throw Error();
  if (!enabled) return rmSync(target, { force:true });
  mkdirSync(dirname(target), { recursive:true, mode:0o700 });
  const temp = join(dirname(target), "." + randomUUID() + (process.platform === "win32" ? ".lnk" : ".tmp"));
  try {
    if (process.platform === "win32") {
      const ps = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      execFileSync(ps, ["-NoProfile", "-NonInteractive", "-Command", [
        "$ErrorActionPreference='Stop'",
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:RC_LINK)",
        "$s.TargetPath=$env:RC_NODE",
        launcher ? "$s.Arguments='--background'" : "$s.Arguments='\"'+$env:RC_SERVER+'\" --background'",
        "$s.WorkingDirectory=Split-Path $env:RC_SERVER",
        "$s.WindowStyle=7", "$s.Save()",
      ].join(";")], { windowsHide:true, timeout:5000,
        env:{ ...process.env, RC_LINK:temp, RC_NODE:command[0], RC_SERVER:server } });
    } else {
      writeFileSync(temp, process.platform === "darwin" ? launchAgent() : desktopEntry(),
        { flag:"wx", mode:0o600 });
    }
    renameSync(temp, target);
  } finally { rmSync(temp, { force:true }); }
}
