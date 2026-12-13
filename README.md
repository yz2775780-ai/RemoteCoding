# RemoteCoding

**电脑跑 Codex 或 Claude Code，手机浏览器接着聊。** 离开工位后，查看任务进度、展开命令输出，或者接着上一轮继续提问。项目和执行环境留在自己的电脑上。

[源码安装](docs/installation.md) · [手机配对](docs/usage.md) · [自建中继](docs/deployment.md) · [常见问题](docs/FAQ.md) · [社区许可与商业授权](LICENSE)

![RemoteCoding 使用流程，从开启远程、显示配对二维码到手机扫码和接续会话](docs/quickstart.png)

图中界面由 v0.2.7 前端渲染，连接状态和对话为示例。

## 使用许可

本版采用 [RemoteCoding 社区许可证](LICENSE)。个人使用、学习研究、非商业二次开发和企业内部自用免费。转售、换皮销售、对外收费服务或集成到对外提供的商业产品中，须事先取得书面商业授权。商业授权请联系微信 `vx1498375239`。此前 Apache-2.0 版本与第三方材料保留原许可。

## 选择运行方式

- **源码版**　可按下方步骤启动，也可让 AI 助手从 [AGENTS.md](AGENTS.md) 开始安装。
- **桌面版**　[下载 v0.3.1](https://github.com/yz2775780-ai/RemoteCoding/releases/tag/v0.3.1) 的六个平台安装包及 SHA256SUMS，按[桌面安装指南](https://github.com/yz2775780-ai/RemoteCoding/blob/v0.3.1/docs/installation.md) 校验。旧包按[随版许可](https://github.com/yz2775780-ai/RemoteCoding/blob/v0.3.1/LICENSE.md) 使用。

两种方式共用默认端口，数据目录独立。切换前先退出正在运行的工作台，参阅[迁移说明](docs/installation.md)。

## 加入交流群

欢迎加入 **QQ 群 1137645739**，交流 AI 编程、远程开发和自建中继经验。想参与开发，可以在 [Issues](https://github.com/yz2775780-ai/RemoteCoding/issues) 讨论需求，或按[贡献指南](CONTRIBUTING.md)提交改进。微信联系 `vx1498375239`。

交流时请隐藏管理密钥、二维码、访问令牌和个人项目内容。社区许可范围内使用软件免费，公益中继和群交流免费，使用无需加群。

## 三步上手

**1. 在电脑启动。** 准备 Node.js 22.13 或更高版本（推荐 24 LTS）、npm 和已授权的编程引擎。在普通用户终端执行

```sh
git clone https://github.com/yz2775780-ai/RemoteCoding.git
cd RemoteCoding
npm start
```

也可用 GitHub 的 Code → Download ZIP，解压到固定目录后在含 package.json 的根目录运行 `npm start`。首次启动自动安装依赖。自己保存终端显示的管理密钥，保持启动终端打开。

**2. 选择连接方式。** 只在本机用，打开[聊天面板](http://127.0.0.1:8787/)。想用手机，在[本机后台](http://127.0.0.1:8787/admin)登录，选择「官方公益中继」并点击「开启远程」。也可[自建中继](docs/deployment.md)。

**3. 用手机接续。** 电脑显示「中继已连接」后点击「显示配对二维码」。手机浏览器打开后台给出的手机网页，在网页内扫码，确认设备后打开会话。电脑保持联网和唤醒。首次默认只读，权限由电脑设置。

使用安装助手时可把下面这段话发给它。

> 请先读 AGENTS.md 和 docs/installation.md，检查我的系统、Node.js 和编程引擎。保留原配置，帮我从源码启动，再带我扫码。密钥、登录与扫码由我自己操作。

## 工作方式

手机网页通过加密连接与本机桥接通信。中继可看到网络地址、时间和流量大小。请只使用信任的网页和中继。模型请求仍由电脑上的引擎发往你配置的提供方，费用由提供方决定。

- 本机工作台和管理后台在 `local/`，浏览器界面在 `web-client/`。
- 双引擎适配与会话管理在 `phodex-bridge/`，中继和配对路由在 `relay/`。
- [源码验证与构建](CONTRIBUTING.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [上游与修改说明](NOTICE)

可继续使用自己的模型配置，也可了解 [Coding 优惠订阅](https://api.superclaude.org/)。购买与否不影响软件使用。
