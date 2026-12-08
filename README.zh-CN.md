<div align="center">
  <img src="docs/assets/pocketdeck-logo.png" alt="PocketDeck Logo" width="112" height="112" />
  <h1>PocketDeck</h1>
  <p><strong>简单、自托管的手机端 AI Coding Agent 遥控器（Claude Code / Codex / AGY）。</strong></p>
  <p><a href="README.md">English</a> | <strong>简体中文</strong></p>

  <p>
    <a href="https://1-pluto1.github.io/pocket-deck/"><img src="https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%20Demo-%E5%85%8D%E9%83%A8%E7%BD%B2%E7%AB%8B%E5%8D%B3%E4%BD%93%E9%AA%8C-4d669e?style=for-the-badge" alt="在线 Demo" /></a>
  </p>

  <p>
    <a href="https://github.com/1-pluto1/pocket-deck/actions/workflows/ci.yml"><img src="https://github.com/1-pluto1/pocket-deck/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/1-pluto1/pocket-deck/actions/workflows/android-apk.yml"><img src="https://github.com/1-pluto1/pocket-deck/actions/workflows/android-apk.yml/badge.svg" alt="Android APK" /></a>
    <img src="https://img.shields.io/badge/License-MIT-4d669e" alt="License: MIT" />
    <img src="https://img.shields.io/badge/Android-Zero%20GMS-3f9a6b" alt="Zero GMS" />
    <img src="https://img.shields.io/badge/CLI-Native%20Zero%20ACP-b2826c" alt="Zero ACP" />
    <img src="https://img.shields.io/badge/PTY-Zero%20node--gyp-f59e0b" alt="Zero node-gyp" />
  </p>
</div>

---

PocketDeck 把任意一台 Linux / macOS 开发机变成手机可随时遥控的 AI 编程中控台。单个轻量 Node.js 守护进程同时提供 HTTP/WebSocket API 与「素描纸」极简风 PWA（以及可选的无 GMS 安卓 APK）—— 无需云账号、无需中间协议封装、无需 C++ 编译环境。

> **想先体验手感？** 直接打开 **[免部署在线互动 Demo](https://1-pluto1.github.io/pocket-deck/)**（零后端、手机浏览器即开即玩），亲手试用交互式选项弹窗、`/` 斜杠命令、一键切模型、全屏 Markdown 表格、三页签手机电脑键盘和 Git Diff 阅读器。

## 为什么选择 PocketDeck？

坚持 **“三零原则”**，主打简单、轻量、易维护：

1. **Zero-ACP（100% 原生 CLI）**：直接驱动本机原生 `claude` / `codex` / `agy`（一等集成 `herdr` 实时交互 Agent，无 `herdr` 时也可独立托管运行），不经中间协议降智，完整保留原生工具与会话恢复。
2. **Zero-GMS / Zero-Firebase**：手机浏览器打开即可使用，也提供零谷歌框架、约 4 MB 的 Capacitor Android APK（CI 强制校验）；推送通知原生支持 `ntfy`、Server酱、通用 Webhook 和本地通知。
3. **Zero `node-gyp`**：终端 PTY 采用 Python 3 标准库 `pty/termios` 桥接，支持 `TIOCSWINSZ` 窗口自适应，在极简 Linux 服务器上安装零编译失败。

## 核心特性

### 1. 面向手机雕琢的 Agent 对话
- **实时接管 & 独立会话**：实时查看与指挥 `herdr` 在线交互式 Agent（增量读取原生转录，不丢消息），或直接发起独立托管 CLI 会话并导入本机历史。
- **交互式选项 / 审批弹窗**：自动识别 Agent 的提问与终端审批菜单，弹出移动端原生风格选择卡（单选 / 多选 / 自定义回复 / `Esc` 取消）。
- **斜杠命令 & 一键切模型**：输入 `/` 唤起命令补全，点击顶栏胶囊或 `/model` 一键切换模型（带顶部持久显示与对话流内切换提示），支持后台直接执行 `/compact`。
- **手机端流畅阅读体验**：工具调用按窗口折叠防止刷屏锁死滚动、KaTeX 数学公式、横向可滑 + **全屏 Markdown 表格查看器**、输入框直接粘贴截图/图片上传、按状态/项目分组与独立草稿。

### 2. Agent 实时终端 + 手机电脑全键盘
- **直连 Agent 实时终端**：一键切入任意在线 Agent 的实时终端画面而不中断当前任务，切网/息屏自动重连。
- **三页签手机电脑键盘**：完整 `QWERTY` + 粘滞 `Ctrl`/`Alt`/`Shift`、`F1–F12` 与编程符号、Agent/Shell/tmux/Vim 常用快捷键；点击 **`中文`** 自动收起虚拟键盘，只保留干净输入框直接呼出手机自带输入法。

### 3. 代码审查、多节点与用量
- **代码与 Git Diff 阅读器**：零依赖双主题语法高亮与统一 Diff 视图，支持点选任意代码行直接发给 Agent 提问。
- **多节点与免 GMS 通知**：节点自定义别名、基于轻量 `/api/health` 的真实网络 RTT 延迟显示、远程 SSH NVIDIA GPU 状态查询，以及 `ntfy` / Server酱 / Webhook 推送。
- **本机用量与测速分析**：本地扫描 CLI 日志统计 Token、吞吐（TPS/TTFT）与活跃热力图。

### 4. 安全边界与网络调优
- 严格 `allowedRoot` 路径/符号链接隔离、`git --literal-pathspecs`、SHA-256 常量时间 Bearer 鉴权、LRU 有界 IP 防爆破限流、`/api/files/raw` 沙箱 CSP 与 PTY 并发上限/防僵尸回收。
- 深度适配 **Cloudflare Tunnel** 与 **Tailscale**：`95s` HTTP `keepAliveTimeout`、`TCP_NODELAY`、`25s` 服务端 WebSocket 心跳、`/api/info` Stale-While-Revalidate 缓存与 `herdr`/GPU/tmux 并发去重缓存。

---

## 快速开始（被控服务器）

环境要求：**Node.js >= 20**、**Python 3**（标准库用于 PTY）；可选 `herdr`、`tmux`、`tailscale`、`cloudflared`。

### 方式 A：一行命令直接运行（免 `git clone`、免装 `pnpm`）

内置已编译好的守护进程与 PWA 前端，直接通过 `npx` 即可起服出二维码：

```bash
# 直接通过 GitHub Release 最新独立包启动（开箱即用）：
npx --yes https://github.com/1-pluto1/pocket-deck/releases/latest/download/pocket-deck-cli.tgz start --cwd ~/code

# 或发布到 npm 后直接：
npx pocket-deck start --cwd ~/code
```

### 方式 B：从源码构建

```bash
git clone https://github.com/1-pluto1/pocket-deck.git
cd pocket-deck
./scripts/install.sh
```

或手动构建并启动：

```bash
pnpm install
pnpm build

# 启动守护进程（默认监听 0.0.0.0:8787）并输出配对二维码
node packages/daemon/dist/cli.js start --cwd /path/to/your/workspace --name 主力机

# 本地打包独立的 npx CLI 压缩包（dist-npm/pocket-deck-cli.tgz）
pnpm pack:npm
```

### 常用管理子命令

```bash
pocket-deck start [options]       # 启动守护进程并打印配对二维码
pocket-deck set-name <别名>        # 设置节点显示别名
pocket-deck set-password --stdin  # 设置自定义登录密码（至少 8 位）
pocket-deck token                 # 查看当前 Bearer Token
pocket-deck qr                    # 打印配对 URI 与终端二维码
pocket-deck doctor                # 自检 CLI / Herdr / Tailscale / tmux / PTY
```

### 常用环境变量

| 变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `POCKET_DECK_HOST` | 监听地址（配合 Tunnel/反代建议 `127.0.0.1`） | `0.0.0.0` |
| `POCKET_DECK_PORT` | 监听端口 | `8787` |
| `POCKET_DECK_NAME` | 机器显示别名 | 主机名 |
| `POCKET_DECK_CWD` | 默认工作目录 | 当前目录 |
| `POCKET_DECK_ALLOWED_ROOT` | 允许访问的根目录安全边界 | 同 `defaultCwd` |
| `POCKET_DECK_TOKEN` | 自定义登录密码 / Bearer Token | 首次启动自动随机生成（`0600`） |
| `POCKET_DECK_TRUST_PROXY` | 仅非回环反代时设为 `1` | 未设置（仅信任本机回环） |
| `POCKET_DECK_USAGE_URL` | 可选的远程 `usage.json` 数据源 | 空（仅本机扫描） |

### 常驻部署（`systemd --user` + Cloudflare Tunnel）

1. 运行 [`scripts/install-systemd-user.sh`](scripts/install-systemd-user.sh) 或参考 [`scripts/pocket-deck.service.example`](scripts/pocket-deck.service.example) 注册常驻服务（建议监听 `127.0.0.1:8787`）。
2. 使用 Cloudflare Tunnel 暴露公网 HTTPS 时，建议在 `~/.cloudflared/config.yml` 中配置以下回源参数：

```yaml
originRequest:
  connectTimeout: 10s
  tcpKeepAlive: 30s
  keepAliveConnections: 100
  keepAliveTimeout: 60s
  noHappyEyeballs: true
```

---

## 手机端安装与使用

### 方式 1：浏览器 / PWA（即开即用）
1. 在手机 **Chrome / Edge / Safari** 打开 Tailscale 地址或 HTTPS Tunnel 域名。
2. 输入密码或扫描终端打印的 `pocketdeck://pair` 二维码完成配对。
3. 点击浏览器菜单 **「安装应用 / 添加到主屏幕」** —— 项目内置完整 `192×192` / `512×512` PNG 图标与 `standalone`/`fullscreen` 配置，桌面启动即享独立全屏窗口，侧滑返回留在应用内不退全屏。

### 方式 2：无 GMS 原生 Android APK
- [`.github/workflows/android-apk.yml`](.github/workflows/android-apk.yml) 会自动构建无 GMS 的 Capacitor Android APK（通过 [`scripts/patch-android-project.mjs`](scripts/patch-android-project.mjs) 注入 Android 10–16 全面屏避让、软键盘隐藏底栏与系统返回手势接管），并在 CI 中强校验零谷歌服务依赖。

---

## 项目结构

```text
pocket-deck/
├── packages/
│   ├── shared/                       # 共享 TypeScript 协议与事件模型
│   └── daemon/                       # 轻量被控端守护进程
│       └── src/
│           ├── server.ts             # 服务组成根（HTTP/WS + 优雅退出）
│           ├── server/               # 模块化 auth / http-utils / static / ws / notifications / routes/*
│           ├── adapters/             # Herdr 桥接、原生 CLI 驱动、转录与流式解析
│           ├── terminal.ts           # 零 node-gyp Python 3 标准库 PTY 桥接
│           ├── system.ts             # SWR /api/info 缓存、GPU/tmux 探测、Tailscale 与 SSH 解析
│           ├── files.ts              # allowedRoot 安全边界、只读文件/Diff 与上传
│           ├── notify.ts             # 免 GMS 多通道通知（ntfy / Server酱 / Webhook）
│           └── usage.ts              # 本机 CLI 用量与测速扫描
├── apps/
│   └── web/                          # 移动优先 React + Tailwind + xterm.js PWA & Capacitor Android
│       ├── public/                   # 品牌图标（SVG + 192/512 PNG）、manifest.webmanifest 与 sw.js
│       └── src/
│           ├── App.tsx               # 极简顶栏、/api/health 真实 RTT 监控、双主题与导航
│           ├── components/           # ChatTab (+ chat/*)、TerminalTab (+ terminal/*)、WorkspaceTab (+ workspace/*)、UsageTab (+ usage/*)、ServersTab
│           └── lib/                  # API 客户端、Markdown/KaTeX、选项解析、终端键位与斜杠命令
├── docs/                             # 品牌素材、架构图与威胁模型
├── scripts/                          # 一键安装脚本、systemd 模板与 Android 补丁脚本
└── .github/workflows/                # CI 测试套件与零 GMS Android APK 自动构建
```

## 开发与验证

```bash
pnpm build                      # 构建 shared -> web -> daemon
pnpm -r typecheck               # 全仓库 TypeScript 类型检查
VITEST_MAX_THREADS=2 pnpm test  # 运行 daemon + web 全量单元测试与集成测试
```

## 相关文档

- [English README (README.md)](README.md)
- [系统架构与威胁模型 (docs/ARCHITECTURE.md)](docs/ARCHITECTURE.md)
- [安全策略与部署加固 (SECURITY.md)](SECURITY.md)
- [变更日志 (CHANGELOG.md)](CHANGELOG.md)
- [贡献指南 (CONTRIBUTING.md)](CONTRIBUTING.md)

## 开源协议

[MIT](LICENSE)
