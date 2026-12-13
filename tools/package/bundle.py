"""Generate guides for developers building the optional native launcher."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def bundled_docs(version, target, checksum):
    cmd = r".\RemoteCoding.exe" if target.startswith("windows-") else "./RemoteCoding"
    text = f"""# RemoteCoding {version} · {target}

本地构建的可选启动器。请先阅读随包的 LICENSE 和 Apache-2.0.txt。确认来源并核对可执行文件 SHA-256：{checksum}

```
{cmd} install
{cmd} start
```

首次启动本人保存密钥。使用 http://127.0.0.1:8787/admin ，手机连接见 docs/usage.md。
保留前台终端，退出用管理后台或 Ctrl+C。卸载用 {cmd} uninstall，用户数据保留。
AGENTS.md 与 README.md 介绍源码工作流，使用此启动器时以上述命令为准。
只用 Codex 无需 SDK。若使用 Claude Code，请自行安装 CLI 并配置 API 授权。
接受供应商条款后在终端或 PowerShell 单独执行以下命令，再重启。

```
npm install --prefix "$HOME/.rc-free/claude" --ignore-scripts --omit=optional @anthropic-ai/claude-agent-sdk@0.3.325
```
"""
    return {"START-HERE.md": text.encode(), **{
        name:(ROOT/name).read_bytes() for name in ("AGENTS.md","README.md","docs/usage.md","NOTICE","LICENSE","Apache-2.0.txt")
    }}


def check_bundle(z, version, target):
    import hashlib
    exe = "RemoteCoding.exe" if target.startswith("windows-") else "RemoteCoding"
    docs = bundled_docs(version, target, hashlib.sha256(z.read(exe)).hexdigest())
    names = set(docs) | {exe,"THIRD_PARTY_NOTICES.md","NOTICE.txt"}
    if sorted(z.namelist()) != sorted(names) or any(z.read(k) != v for k,v in docs.items()):
        raise ValueError("Unexpected files or guides")
