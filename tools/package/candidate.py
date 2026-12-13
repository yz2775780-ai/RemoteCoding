"""Assemble a private candidate only. This does not approve a release."""
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile, ZipInfo

sys.dont_write_bytecode = True
from bundle import bundled_docs

out = Path(sys.argv[1])
platform, arch, exe = sys.argv[2:]
tools = Path("tools/package")
guides = Path(".")
payload = tools / "payload"
audit = {}
for f in payload.rglob("*"):
    if f.is_dir():
        continue
    name = f.relative_to(payload).as_posix()
    if not name.endswith(".gz") or f.is_symlink():
        raise SystemExit("Unexpected resource")
    raw = gzip.decompress(f.read_bytes())
    audit[name] = [f.stat().st_size, hashlib.sha256(f.read_bytes()).hexdigest(), hashlib.sha256(raw).hexdigest()]
    if name == "community.json.gz":
        # The complete, reviewed public endpoint resource only. Keep scanning all code.
        if hashlib.sha256(raw).hexdigest() != "0cde475d2da25928fd2dd9de999e3da5dd302963fa0d6589a2889af3d7cf3dfa":
            raise SystemExit("Review official community address")
        continue
    if name in ("runtime/node.gz", "runtime/node.exe.gz"):
        if hashlib.sha256(raw).hexdigest() != (tools/"node.sha256").read_text():
            raise SystemExit("Runtime mismatch")
        continue
    if not name.startswith("web/") and not re.fullmatch(
        r"(?:(?:workbench|worker|web|relay)\.(?:cjs|bin))\.gz",name):
        raise SystemExit("Unexpected internal file")
    if re.search(rb"(?i)/[U]sers/|/private/(?:tmp|var)/|/home/\w+/|[a-z]:\\Users\\|"
                 rb"\.ssh/|private-defaults\.json=|"
                 rb"@qq\.com|-----BEGIN [A-Z ]*PRIVATE KEY|(?:sk-|ghp_)[\w-]{18,}|"
                 rb"sourceMappingURL=|[\"']sourcesContent[\"']\s*:", raw):
        raise SystemExit("Review embedded resource " + name)
    if name.endswith(".bin.gz") and (b"function(require,__dirname,module,loadSDK)" in raw
                                    or b"const { startBridge }" in raw):
        raise SystemExit("Source fallback in runtime cache")

notices = [(guides / "THIRD_PARTY_NOTICES.md").read_text(),
           "Includes QRCode for JavaScript, Copyright (c) 2009 Kazuhiko Arase (MIT).",
           "Browser and runtime licenses, including transitive dependencies"]
lock = json.loads(Path("web-client/package-lock.json").read_text())
packages = [Path("phodex-bridge/node_modules")/n for n in ("smol-toml","ws","qrcode-terminal")]
packages.append(Path("relay/node_modules/ws"))
packages.extend(Path("web-client")/key for key, meta in sorted(lock["packages"].items())
                if key and not meta.get("dev") and not meta.get("optional"))
for node in packages:
    meta = json.loads((node/"package.json").read_text())
    if meta.get("license") not in {"MIT","ISC","Apache-2.0","Unlicense","BSD-3-Clause",
                                   "(MPL-2.0 OR Apache-2.0)"} and meta["name"] not in ("khroma","qrcode-terminal"):
        raise SystemExit("Review license: " + meta["name"])
    if meta["name"] in ("fastdom","strictdom"):
        notice = (node/"README.md").read_text().split("## License\n")[1]
    else:
        notice = next(p for p in node.iterdir() if p.name.lower() in
                      ("license","license.md","license.txt","licence","licence.md")).read_text()
    notices += ["## "+meta["name"]+" "+meta["version"],notice]
    for fn in ("NOTICE", "NOTICE.txt", "THIRD_PARTY_NOTICES"):
        if (node/fn).exists():
            notices.append((node/fn).read_text())
go = Path(subprocess.check_output(["go","env","GOROOT"],text=True).strip())
notices += ["## Node.js runtime",Path("node-license.txt").read_text()]
notices += ["## Go runtime",next(p.read_text() for p in (go/"LICENSE", go.parent/"LICENSE") if p.exists())]
files = {exe:(tools/exe).read_bytes(),
         "Apache-2.0.txt":Path("LICENSE").read_bytes(),
         "THIRD_PARTY_NOTICES.md":"\n\n".join(notices).encode(),
         "NOTICE.txt":b"RemoteCoding - free to use. See Apache-2.0.txt and THIRD_PARTY_NOTICES.md.\nRemoteCoding modifies Remodex by Emanuele Di Pietro.\n"}
out.mkdir(mode=0o700, parents=True)
(out/"audit.json").write_text(json.dumps({
    "resources":audit, "notices":hashlib.sha256(files["THIRD_PARTY_NOTICES.md"]).hexdigest()
},sort_keys=True))
version = (tools/"VERSION").read_text().strip()
if not re.fullmatch(r"\d+\.\d+\.\d+", version):
    raise SystemExit("Invalid candidate version")
files.update(bundled_docs(version, platform+"-"+arch, hashlib.sha256(files[exe]).hexdigest()))
name = "RemoteCoding-"+version+"-"+platform+"-"+arch+".zip"
with ZipFile(out/name,"x") as z:
    for path,data in files.items():
        info = ZipInfo(path)
        info.create_system = 3
        info.external_attr = (0o100755 if path == exe else 0o100644) << 16
        z.writestr(info,data)
digest = hashlib.sha256((out/name).read_bytes()).hexdigest()
(out/"SHA256SUMS").write_bytes((digest + "  " + name + "\n").encode("ascii"))
print(name,digest)
