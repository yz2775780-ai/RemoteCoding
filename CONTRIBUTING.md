# 参与开发

欢迎在 Issues 中说明系统、Node.js 版本和复现步骤，或加入 QQ 群 1137645739。请勿公开凭证、配对二维码、用户会话或未修复的安全问题。提交前检查 git diff，保留上游声明，使用 Apache-2.0 许可贡献。

## 开发与验证

本地开发无需构建桌面程序。使用 Node.js 22.13 以上版本，在根目录执行 npm start。测试需要额外安装中继依赖。以下命令在仓库根目录依次运行。

```sh
npm --prefix phodex-bridge ci --omit=optional --ignore-scripts
npm --prefix web-client ci --ignore-scripts
npm --prefix relay ci --ignore-scripts
npm test
npm --prefix web-client test
npm --prefix relay test
npm --prefix phodex-bridge test
```

浏览器界面从 web-client/index.html 加载，local/server.mjs 提供回环管理接口，local/worker.cjs 启动桥接。relay/server.js 支持自建服务。自建时按 [部署指南](docs/deployment.md) 独立运行两个服务。

## 可选的原生启动器

tools/package 保留原生启动器和工具源码，供审阅或本地构建。现有桌面安装包见 README。构建需干净的 Git 克隆、Bash、Python 3.12+、Go 1.26、Node.js 和 npm、curl、tar，macOS 还需 codesign。脚本按平台固定下载并校验 Node.js 运行时，在临时目录编译。使用未占用的仓库外路径。

```sh
bash tools/package/build.sh ../local-build
# 最后一个参数替换为当前目标，如 linux-x64、windows-arm64 或 macos-arm64
python3 tools/package/verify.py ../local-build macos-arm64
```

旧启动器使用单独的 .rc-free 数据目录和外置 SDK。自行构建时请阅读生成的 START-HERE.md，勿将构建记录、运行数据或本地压缩包提交到仓库。
