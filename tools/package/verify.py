"""Smoke-test an internal portable ZIP without credentials or a model call."""
import hashlib
import json
import os
from pathlib import Path
import re
import base64
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

sys.dont_write_bytecode = True
from bundle import check_bundle

ROOT = Path(__file__).resolve().parents[2]
VERSION = Path(__file__).with_name("VERSION").read_text().strip()
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def check(ok, label):
    if not ok:
        raise SystemExit("Failed: " + label)


def api(base, action, data, status, token=""):
    req = urllib.request.Request(base + "/api/" + action, json.dumps(data).encode(),
                                 {"Origin": base, "Content-Type": "application/json",
                                  "X-Local-Session": token})
    try:
        response = HTTP.open(req, timeout=5)
    except urllib.error.HTTPError as e:
        response = e
    with response:
        check(response.code == status, action)
        return json.load(response)


def alive(pid):
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = ctypes.c_void_p
        handle = kernel.OpenProcess(0x100000, 0, pid)
        if not handle:
            return False
        try:
            return kernel.WaitForSingleObject(ctypes.c_void_p(handle), 0) == 258
        finally:
            kernel.CloseHandle(ctypes.c_void_p(handle))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    stat = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
    return stat.stdout.strip()[:1] not in ("", "Z")


def chat(base, port, token, home):
    record = home / "children.json"
    record.unlink(missing_ok=True)
    with socket.create_connection(("127.0.0.1", int(port)), timeout=10) as ws:
        key = base64.b64encode(os.urandom(16)).decode()
        ws.sendall((f"GET /chat HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {base}\r\n"
                    "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                    f"Sec-WebSocket-Key: {key}\r\n\r\n").encode())
        stream = ws.makefile("rb")
        with stream:
            check(b"101" in stream.readline(), "chat handshake")
            while stream.readline().strip():
                pass
            mask = os.urandom(4)
            ws.sendall(bytes([129, 128 + len(token)]) + mask +
                       bytes(v ^ mask[i % 4] for i, v in enumerate(token.encode())))
            header = stream.read(2)
            check(len(header) == 2 and b"ready" in stream.read(header[1] & 127), "chat ready")
    for _ in range(100):
        if record.exists() and record.stat().st_size:
            break
        time.sleep(.05)
    pids = json.loads(record.read_text())
    time.sleep(.3)
    api(base, "status", {}, 200, token)
    check(all(map(alive, pids)), "browser closed, worker still active")
    return pids


def service(exe, env, mode, endpoint, marker, key=None):
    home = Path(env["HOME"])
    running = home / ".rc-free" / "app" / (("workbench" if mode == "start" else mode) + ".running")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = str(s.getsockname()[1])
    base = "http://127.0.0.1:" + port
    with tempfile.TemporaryFile() as output:
        command = [exe, "--background" if key else mode]
        proc = subprocess.Popen(command, cwd=exe.parent, stdout=output, stderr=output,
                                env=dict(env, PORT=port, REMOTE_CODING_PORT=port),
                                start_new_session=os.name != "nt")
        try:
            for _ in range(150):
                check(proc.poll() is None, mode + " terminated early")
                try:
                    with HTTP.open(base + endpoint, timeout=2) as response:
                        check(response.status == 200 and marker in response.read(), mode)
                        break
                except urllib.error.URLError:
                    time.sleep(.2)
            else:
                raise SystemExit(mode + " did not start")
            pids = [int(running.read_text())]
            graceful = mode == "start" and key is None
            if mode == "start":
                output.seek(0)
                keys = re.findall(rb"(?<![\w-])[\w-]{43}(?![\w-])", output.read())
                if graceful:
                    check(len(keys) == 1, "initial key")
                    key = keys[0].decode()
                else:
                    check(not keys, "no key reprint")
                api(base, "shutdown", {}, 401)
                api(base, "status", {}, 401)
                api(base, "login", {"key": "invalid"}, 401)
                token = api(base, "login", {"key": key}, 200)["token"]
                state = api(base, "status", {}, 200, token)
                check(state["remote"] == state["control"] == "off", "default isolation")
                api(base, "access", {"mode":"danger-full-access"}, 401)
                if graceful:
                    check(state["execution"] == {"mode":"read-only"}, "new install access")
                    directory = home / "project"
                    directory.mkdir()
                    api(base, "access", {"mode":"workspace-write","workspace":str(home)}, 400, token)
                    change = api(base, "access", {"mode":"workspace-write","workspace":str(directory)}, 200, token)
                    check(change["execution"]["mode"] == "workspace-write", "project access")
                    api(base, "access", {"mode":"danger-full-access"}, 200, token)
                else:
                    check(state["execution"] == {"mode":"danger-full-access"}, "saved access")
                if env.get("EXPECTED_COMMUNITY"):
                    check(state["community"] == env["EXPECTED_COMMUNITY"], "official address")
                if graceful:
                    check(api(base, "local-only", {}, 200, token)["localOnly"], "local-only choice")
                else:
                    check(state["localOnly"], "local-only retained")
                api(base, "logout", {}, 200, token)
                api(base, "status", {}, 401, token)
                token = api(base, "login", {"key": key}, 200)["token"]
                pids.extend(chat(base, port, token, home))
                if graceful:
                    subprocess.run([exe, mode], env=env, timeout=15, check=True, stdout=subprocess.DEVNULL)
                    check(int(running.read_text()) == pids[0], "duplicate launch")
                    api(base, "shutdown", {}, 200, token)
                    check(proc.wait(timeout=15) == 0, "admin exit")
                else:
                    check(proc.poll() is None, "launcher live")
        finally:
            if proc.poll() is None:
                proc.kill()  # Only the launcher. Never kill descendants from the test.
                proc.wait(timeout=12)
        for _ in range(120):
            if not running.exists() and not any(map(alive, pids)):
                break
            time.sleep(.1)
        check(not running.exists(), mode + " running marker")
        check(not any(map(alive, pids)), mode + " descendants")
        with socket.socket() as probe:
            check(probe.connect_ex(("127.0.0.1", int(port))) != 0, mode + " listener")
    print(mode, "admin exit" if graceful else "launcher killed", "OK")
    return key


def verify(out, target):
    check(re.fullmatch(r"(macos|linux|windows)-(arm64|x64)", target), "target")
    archive = out / ("RemoteCoding-" + VERSION + "-" + target + ".zip")
    sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    check((out/"SHA256SUMS").read_text().strip() == sha + "  " + archive.name, "digest")
    name = "RemoteCoding.exe" if target.startswith("windows") else "RemoteCoding"
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp) / "user profile"
        home.mkdir()
        with zipfile.ZipFile(archive) as z:
            check_bundle(z, VERSION, target)
            check(z.testzip() is None, "ZIP integrity")
            z.extractall(temp)
            exe = Path(temp)/name
            entry = (Path(temp)/"START-HERE.md").read_text(encoding="utf8")
            cmd = r".\RemoteCoding.exe" if os.name == "nt" else "./RemoteCoding"
            check(f"{cmd} install\n{cmd} start\n" in entry and "AGENTS.md" in entry, "quick start")
            usage = (Path(temp)/"docs/usage.md").read_text(encoding="utf8")
            check(all(label in usage for label in ("官方公益中继", "开启远程", "显示配对二维码",
                                                    "127.0.0.1:8787/admin")), "phone guide")
        exe.chmod(0o700)
        env = {k:v for k,v in os.environ.items() if k.upper() in
               {"SYSTEMROOT", "COMSPEC", "WINDIR", "PATHEXT", "TMP", "TEMP", "TMPDIR", "LANG"}}
        env.update(HOME=str(home), USERPROFILE=str(home), APPDATA=str(home),
                   LOCALAPPDATA=str(home), REMOTE_CODING_NO_OPEN="1",
                   PATH=os.path.join(os.environ["SystemRoot"], "System32") if os.name=="nt" else "/usr/bin:/bin")
        origin = json.loads(Path(__file__).with_name("community.json").read_text())["origin"]
        env["EXPECTED_COMMUNITY"] = origin.replace("https://", "wss://") + "/community/relay"
        def run(action):
            subprocess.run([exe, action], cwd=temp, env=env, check=True, timeout=60)
        run("install")
        run("install")
        root = home / ".rc-free"
        runtime = root / "app" / "runtime" / ("node.exe" if os.name == "nt" else "node")
        arch = subprocess.check_output([runtime, "-p", "process.arch"], env=env, text=True).strip()
        check(target.endswith("-" + arch), "architecture")
        check(not (root / "app" / "claude.mjs").exists(), "external SDK only")
        # Verify the installed web resource, including any build-time transformations.
        subprocess.run([runtime, "--input-type=module", "-e", """
import { modelEffort } from "./model-effort.mjs";
import assert from "node:assert/strict";
assert.deepEqual(modelEffort("codex", {model:"gpt-6.3-astra"}).levels,
                 ["low","medium","high","xhigh","max"]);
"""], cwd=root / "app" / "web", env=env, check=True, timeout=15)
        stub = home / ("codex.cmd" if os.name == "nt" else "codex")
        stub.write_text('@node "%USERPROFILE%\\fixture.cjs"\n' if os.name == "nt" else
                        '#!/bin/sh\nexec node "$HOME/fixture.cjs"\n')
        stub.chmod(0o700)
        (home / "fixture.cjs").write_text("""
const child = require("child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {stdio:"ignore"});
require("fs").writeFileSync(require("path").join(__dirname, "children.json"),
    JSON.stringify([process.ppid,process.pid,child.pid]));
setInterval(()=>{},1000);
""")
        env["PATH"] = str(home) + os.pathsep + env["PATH"]
        sibling = subprocess.Popen([runtime, "-e", "setInterval(()=>{},1000)"], env=env)
        try:
            key = service(exe, env, "start", "/admin", b"controlOn")
            service(root / "app" / name, env, "start", "/admin", b"controlOn", key)
            with socket.socket() as other:
                other.bind(("127.0.0.1", 0))
                other.listen()
                port = str(other.getsockname()[1])
                conflict = subprocess.run([exe, "start"], env=dict(env, REMOTE_CODING_PORT=port),
                                          capture_output=True, timeout=15)
                check(conflict.returncode != 0, "occupied port rejected")
                other.settimeout(3)
                with socket.create_connection(other.getsockname(), timeout=3) as probe:
                    conn, _ = other.accept()
                    with conn:
                        check(conn.getpeername() == probe.getsockname(), "occupied port protected")
                check(not (root / "app" / "workbench.running").exists(), "conflict marker")
            check(sibling.poll() is None, "independent Node untouched")
        finally:
            sibling.kill()
            sibling.wait(timeout=10)
        service(exe, env, "web", "/admin", b"admin.mjs")
        service(exe, env, "relay", "/health", b"ok")
        original = (root / "admin.json").read_bytes()
        run("uninstall")
        check(not (root/"app").exists() and (root/"admin.json").read_bytes() == original, "uninstall")
    (out / "build.json").write_text(json.dumps({
        "source": subprocess.check_output(["git","rev-parse","HEAD"], cwd=ROOT, text=True).strip(),
        "version": VERSION, "platform": target, "file": archive.name, "sha256": sha,
        "status":"internal-candidate", "audit":json.loads((out/"audit.json").read_text())
    },indent=2) + "\n")


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve(), sys.argv[2])
