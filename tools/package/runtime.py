"""Extract only the pinned runtime and license from a Node.js release."""
import gzip
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import zipfile

VERSION = "v26.14.0"
# https://nodejs.org/dist/v26.14.0/SHASUMS256.txt
HASHES = {
    "darwin-arm64": "1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe",
    "darwin-x64": "beb83702da2b17cef03a9b714ece776ccdc4cc424c21d6403e4f5d12d9a74ce8",
    "linux-arm64": "206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7",
    "linux-x64": "a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c",
    "win-arm64": "0ac064b041fe012ca8f95ee97f021f1d9538bb01b891d069a26a1874d1a17c20",
    "win-x64": "3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c",
}


def main(platform, arch):
    target = {"windows": "win", "macos": "darwin"}.get(platform, platform) + "-" + arch
    base = "node-" + VERSION + "-" + target
    windows = platform == "windows"
    filename = base + (".zip" if windows else ".tar.gz")
    if os.environ.get("RC_NODE_ARCHIVE"):
        archive = Path(os.environ["RC_NODE_ARCHIVE"])
    else:
        archive = Path(filename)
        subprocess.run(["curl", "-fsSL", "--proto", "=https", "--retry", "2", "--max-time", "180",
                        "-o", filename, "https://nodejs.org/dist/" + VERSION + "/" + filename], check=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != HASHES[target]:
        raise SystemExit("Node.js archive digest mismatch")
    if windows:
        with zipfile.ZipFile(archive) as package:
            node = package.read(base + "/node.exe")
            license_text = package.read(base + "/LICENSE")
    else:
        with tarfile.open(archive, "r:gz") as package:
            node = package.extractfile(base + "/bin/node").read()
            license_text = package.extractfile(base + "/LICENSE").read()
    binary = Path("node.exe" if windows else "node")
    binary.write_bytes(node)
    binary.chmod(0o700)
    Path("node-license.txt").write_bytes(license_text)
    payload = Path("tools/package/payload/runtime")
    payload.mkdir(parents=True)
    (payload / (binary.name + ".gz")).write_bytes(gzip.compress(node, compresslevel=5, mtime=0))
    Path("tools/package/node.sha256").write_text(hashlib.sha256(node).hexdigest())


if __name__ == "__main__":
    main(*sys.argv[1:])
