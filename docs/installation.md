# 安装与升级

## 选择与验证

- macOS 和 Linux 执行 `uname -sm`。Darwin 选 macos，Linux 选 linux。arm64 或 aarch64 选 arm64，x86_64 选 x64。Mac 如在转译环境，`sysctl -n hw.optional.arm64` 返回 1 时选 arm64。
- Windows 在 PowerShell 执行 `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture`，Arm64 选 windows-arm64，X64 选 windows-x64。无法识别时先核对系统信息。
- 从本项目 Releases 下载对应平台的 ZIP 和同一版本的 SHA256SUMS。逐字比对相应文件名和摘要。该版没有开发者身份签名和苹果公证。系统可能阻止首次启动，摘要可检查下载完整性，无法证明发布者身份。不要关闭系统保护。
- 将下列文件名替换为实际路径。macOS 用 `shasum -a 256 "文件名"`，Linux 用 `sha256sum "文件名"`，PowerShell 用 `Get-FileHash -Algorithm SHA256 "文件名"`。先核对 ZIP，再完整解压，按同样方法核对 START-HERE.md 里的程序摘要。包内摘要只能发现不一致。来源不明、摘要不符或被系统拦截时停止。

## 在本机启动

1. 程序自带运行时，无需拉源码或为工作台安装 npm。准备 Codex CLI，运行 `codex --version` 和 `codex login status`，需要登录时本人执行 `codex login`。仅使用 Codex 可跳过下方 Claude Code 步骤。
2. 用普通用户在解压目录打开终端。macOS 和 Linux 校验通过后若缺执行位，执行 `chmod u+x ./RemoteCoding`。依次执行 `./RemoteCoding install` 和 `./RemoteCoding start`。Windows PowerShell 依次执行 `.\RemoteCoding.exe install` 和 `.\RemoteCoding.exe start`。安装失败时先排错。
3. 首次在本人可见终端保存管理密钥。保持前台终端开启。打开[本机聊天](http://127.0.0.1:8787/)和[管理后台](http://127.0.0.1:8787/admin)，本人登录，检查引擎。需要手机时继续[配对](usage.md)。本机使用无需服务器。
4. 退出后再次使用只需在原目录执行对应的 start 命令。关闭网页不会退出程序。可在本机后台按需开启登录启动。

## 升级、回退与卸载

先保存任务，记录权限和登录启动选项，关闭登录启动，按[退出说明](usage.md)停止工作台及独立服务。安全备份用户主目录下的 `.rc-free` 并保留旧版压缩包，备份含敏感信息，勿上传。使用旧版 `./RemoteCoding uninstall` 或 `.\RemoteCoding.exe uninstall` 卸载程序，配置与配对保留。再按上文安装新版，确认权限、会话和手机连接后按需恢复登录启动。回退时先停用并卸载新版，再安装已验证的旧版。配置不兼容时保留新旧两份备份，请用户确认后再恢复。

## 可选的 Claude Code

先按厂商说明安装 Claude Code 和 Node.js（含 npm），检查 `claude --version` 和 `npm --version`。使用本人获准的 API 密钥或受支持的云服务，不能用个人订阅登录代替。请在本机自行配置，勿把凭证发给安装助手。阅读并接受厂商条款后，在 macOS、Linux 终端或 Windows PowerShell 执行以下命令，再重启工作台。

```
npm install --prefix "$HOME/.rc-free/claude" --ignore-scripts --omit=optional --no-audit --no-fund @anthropic-ai/claude-agent-sdk@0.3.325
```

该依赖由用户单独安装。卸载时如不再需要，可在确认没有其他文件后移除个人目录下的 `.rc-free/claude`。

## 从源码版切换

保存任务并关闭源码版登录启动，退出工作台，保留源码版的原有数据目录。安装包独立使用 `.rc-free`，如之前用过安装包，请核对原有权限和配对。首次使用需保存新密钥并重新扫码。不要直接覆盖数据目录。
