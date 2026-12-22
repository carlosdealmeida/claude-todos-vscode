# 适用于 VSCode 和 JetBrains 的 Claude Todos

[Português](README.md) · [English](README.en.md) · [Español](README.es.md) · **简体中文** · [繁體中文](README.zh-tw.md)

> 本翻译由 AI 生成，尚未经过母语者审校。欢迎提交改进 —— 术语表见 [docs/i18n/glossary-zh.md](docs/i18n/glossary-zh.md)。

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/CarlosJunior1992.claude-todos.svg?label=VS%20Code%20Marketplace&color=007ACC&style=flat)](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos)
[![Open VSX](https://img.shields.io/open-vsx/v/CarlosJunior1992/claude-todos?label=Open%20VSX&color=c160ef)](https://open-vsx.org/extension/CarlosJunior1992/claude-todos)
[![JetBrains Marketplace](https://img.shields.io/jetbrains/plugin/v/33074-claude-todos?label=JetBrains%20Marketplace&color=fe2857)](https://plugins.jetbrains.com/plugin/33074-claude-todos)
[![CI](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**你的 Claude Code 智能体的任务列表，实时呈现** — 含智能体树、耗时、令牌和缓存，且仅限于当前 VSCode 窗口打开的工作区。一切都是 100% 本地的：不同项目的两个窗口永远不会看到彼此的数据。

![Claude Todos 面板：主智能体和子智能体的任务实时从 pending → in_progress → completed 推进，并显示每个任务的耗时](screenshots/claude-todos-demo.gif)

> ⚠️ **正在使用 Claude Code 2.1.233 或更新版本？** 在新模型上，任务工具（`TodoWrite`、`TaskCreate`）**默认关闭**，本面板的任务列表会一直为空，直到你重新开启它们 — 见[安装](#安装)。扩展在安装后会提示一键开启，并在它们关闭期间于面板中显示一条横幅。

## 你能获得什么

- **实时任务** — 每个项目随着智能体工作从 `pending → in_progress → completed` 转变；点击一个任务会在对话记录中打开其最后一次状态变化所在的行。如果编排者在子智能体仍在运行时停止更新任务列表，面板会标记出这种滞后。将鼠标悬停在任务上，会显示它的创建、开始和完成时间。
- **实时智能体树（“任务指挥中心”）** — 主智能体 → 子智能体 → 嵌套智能体，附带智能体类型徽章（Explore、Plan、general-purpose…）、状态和每个智能体的令牌数。每个运行中的子智能体都会显示最近一次活动；超过 10 分钟未写入对话记录时会发出提醒。每个智能体还会显示它留在后台运行的 shell，鼠标悬停可看到列表：每个已运行多久、最近一次输出是什么时候。
- **每个任务的耗时** — 每个已完成任务的持续时间、进行中任务的实时计时器，以及剩余部分的（已标注的）预估。
- **令牌、上下文和缓存** — 按模型或按智能体的表格、带红绿灯提示的上下文窗口指示器，以及缓存效率（复用 × 创建 × 新增）。
- **“最近 7 天”仪表盘** — 按模型和按智能体类型汇总的项目使用情况。
- **通知** — 当会话空闲等待你时，或所有任务完成时（仅在窗口未获得焦点时）弹出提示。
- **待处理的问题** — 面板顶部的一条状态栏列出会话正在等待的内容（智能体提出的问题，或等待批准的计划），无论窗口是否获得焦点都会显示；点击可跳转到对话记录中的对应行。
- **进行中的会话和真实名称** — 会话选择器会用"● 进行中"标记 Claude Code 进程仍在运行的会话，自动模式会优先选择进行中的会话；通过 `/session-name` 设置的名称会显示出来，取代自动生成的标题。
- **界面支持 5 种语言** — en、pt-br、es、zh-cn 和 zh-tw；跟随 VS Code 的显示语言，也可通过设置覆盖。

## 工作原理

![Claude Todos 面板在 Claude Code 会话期间实时更新](screenshots/panel-live-during-smoke-test.png)

**Claude Todos** 面板（位于左侧活动栏）读取 Claude Code 已经写入磁盘的对话记录 — 无需代理、无需 API — 并在智能体工作时实时反映所有内容。每次刷新只读取每个对话记录新增的部分，因此有数百个子智能体的会话和超过 512 MB 的对话记录也不会拖慢面板。

`claude` 在**哪里**运行并不重要：可以是 VSCode 的集成终端、任何外部终端（Windows Terminal、iTerm、gnome-terminal），或者在单独窗口中运行的 Claude Code CLI。只要会话的工作目录与 VSCode 中打开的工作区一致，面板就会反映出来。

任务来自智能体写入对话记录的 `TodoWrite` 和 `TaskCreate` 调用。智能体树、令牌、上下文、通知和待回答的问题来自对话记录的其余部分，不依赖这些调用。

## 安装

| 编辑器 | 安装位置 |
|---|---|
| VS Code | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos) |
| Cursor · Windsurf · VSCodium | [Open VSX](https://open-vsx.org/extension/CarlosJunior1992/claude-todos) |
| IntelliJ IDEA · PyCharm · WebStorm · Rider · …（2024.2+） | [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/33074-claude-todos) |
| 任意（离线） | `.vsix`（VS Code）/ `.zip`（JetBrains）— [GitHub Release](https://github.com/carlosdealmeida/claude-todos-vscode/releases) |

> **JetBrains 插件：** 同一个面板也运行在 JetBrains 系列 IDE 中 — 同样的智能体树、
> 耗时、令牌和仪表盘，配有原生 toast 通知、点击任务打开对话记录，以及会话选择器。
> 需要 **Node.js 在 PATH 中**（使用 Claude Code 的用户通常已经具备）。
> 钩子是共用的：从一个 IDE 安装后，另一个也会同时生效。

1. 安装扩展（见上表）。“开始使用 Claude Todos”引导会出现在编辑器的 *Welcome/Get Started* 页面，并指引你完成下面的步骤。
2. 首次启动时，接受安装钩子到 `~/.claude/settings.json` 的提示 — 扩展会添加两个：`SessionStart` 和 `UserPromptSubmit`。已有的钩子会被保留。
3. 打开一个文件夹，在任意终端中运行 `claude`。一旦会话有活动，**Claude Todos** 视图（活动栏）就会开始填充。

**安装钩子时已经在运行的会话** 会在你向它们发送下一条消息时被识别（这正是 `UserPromptSubmit` 的作用）。新会话会被立即跟踪。

### 重新开启任务工具（Claude Code 2.1.233 或更新版本）

从 **2.1.233** 版（2026-08-14）起，当模型为 Opus 4.8、Sonnet 5、Fable 5、Mythos 5 或更新版本时，Claude Code 默认关闭任务列表工具 — `TodoWrite`、`TaskCreate`、`TaskUpdate`、`TaskList` 和 `TaskGet`。这是 Anthropic 的决定：记录在 [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) 中，并在 [#86929](https://github.com/anthropics/claude-code/issues/86929) 中被确认为有意为之；跟踪此事的 issue 是 [#80015](https://github.com/anthropics/claude-code/issues/80015)。没有这些工具，智能体不会在对话记录中记录任务，本面板的任务列表会保持为空。智能体树、令牌、上下文、缓存、通知和待回答的问题仍然正常工作。

要重新开启它们，请在 `~/.claude/settings.json` 中添加 `CLAUDE_CODE_ENABLE_TODO_TOOLS` 变量。如果 `env` 键已经存在，把这一行加到它里面：

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"
  }
}
```

`settings.json` 中的 `env` 键适用于所有 Claude Code 会话，不限模型和界面（终端、官方 VS Code 扩展）。请重启已打开的会话：工具集在会话开始时就已确定。如果 Claude 回答说“没有 TaskCreate 或 TodoWrite 工具”，原因就在这里。本扩展不会替你修改这项设置。

## 命令

| 命令 | 默认快捷键 |
|---|---|
| Claude Todos: Open in Editor | `Ctrl+Alt+T` / `Cmd+Alt+T` |
| Claude Todos: Choose Session | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| Claude Todos: Refresh | — |
| Claude Todos: Install Session Hook | — |
| Claude Todos: Choose Theme | — |

## 设置

| 设置 | 默认值 | 作用 |
|---|---|---|
| `claudeTodos.claudeDir` | `""`（通过 `os.homedir()` 自动检测） | 覆盖 `~/.claude` 的位置。 |
| `claudeTodos.autoInstallHook` | `true` | 显示首次运行时询问是否安装钩子的提示。 |
| `claudeTodos.language` | `auto` | 面板界面语言（`auto` \| `en` \| `pt-br` \| `es` \| `zh-cn` \| `zh-tw`）。 |
| `claudeTodos.theme` | `classic` | 面板主题（`classic` \| `papel` \| `painel` \| `terminal` \| `mission` \| `newlook`）。高对比度下始终使用经典主题。 |
| `claudeTodos.notifications` | `true` | 会话空闲或所有任务完成时弹出提示（窗口未获得焦点时）。 |
| `claudeTodos.activeFolder` | `""` | 多根工作区：要跟踪的工作区文件夹；留空 = 跟随最活跃的会话。 |

### 主题

面板有六种主题，每种都有浅色和深色，跟随你的编辑器：

- **经典**（默认）：跟随编辑器主题，与以往相同。
- **纸张**：安静宽松，只有一种强调色。
- **面板**：按用途使用编辑器的蓝色，实色表示用量，亮色表示正在运行，并有一排智能体圆环。点击圆环可打开该智能体的卡片。
- **终端**：等宽字体，文本状态和 ASCII 进度条。
- **任务控制**：紧凑，顶部是仪表，智能体以带状态灯的行显示。
- **NewLook**：仿照 Claude Code 的新外观，线条和底色取自编辑器文字颜色，卡片略微浮起，标签为中性色。

在 VS Code 中，运行 `Claude Todos: Choose Theme` 可实时预览（按 Esc 取消），也可以使用 `claudeTodos.theme` 设置。在 JetBrains 中，使用面板标题上的“主题…”按钮。高对比度下始终使用经典主题：边框使用编辑器的对比色，以轮廓代替彩色底色，文字不做半透明处理。

<img src="screenshots/theme-classic-dark.png" width="320" alt="经典主题，深色"> <img src="screenshots/theme-classic-light.png" width="320" alt="经典主题，浅色">

<img src="screenshots/theme-papel-dark.png" width="320" alt="纸张主题的面板，深色"> <img src="screenshots/theme-papel-light.png" width="320" alt="纸张主题的面板，浅色">

<img src="screenshots/theme-painel-dark.png" width="320" alt="面板主题，深色"> <img src="screenshots/theme-painel-light.png" width="320" alt="面板主题，浅色">

<img src="screenshots/theme-terminal-dark.png" width="320" alt="终端主题，深色"> <img src="screenshots/theme-terminal-light.png" width="320" alt="终端主题，浅色">

<img src="screenshots/theme-mission-dark.png" width="320" alt="任务控制主题，深色"> <img src="screenshots/theme-mission-light.png" width="320" alt="任务控制主题，浅色">

<img src="screenshots/theme-newlook-dark.png" width="320" alt="NewLook 主题，深色"> <img src="screenshots/theme-newlook-light.png" width="320" alt="NewLook 主题，浅色">

## 隐私与数据流

此扩展**完全本地运行**。不会向任何服务器发送任何内容。

| 文件 | 访问方式 | 原因 |
|---|---|---|
| `~/.claude/settings.json` | 读取 + 写入（仅在你授权时） | 在 `hooks.SessionStart` 和 `hooks.UserPromptSubmit` 下添加两个钩子命令；当你点击**开启任务工具**时，写入 `env.CLAUDE_CODE_ENABLE_TODO_TOOLS`；当你开启**准确数据**时，把 mod 文件夹写入 `env.CLAUDE_CODE_PLUGIN_DIRS`。其他钩子和设置会被保留；无效的文件绝不会被覆盖。 |
| `~/.claude/.vscode-todos-bridge/sessions.json` | 由内置的钩子脚本写入 | 记录 `{cwd, sessionId, terminalPid, startedAt}`，让扩展知道哪个 Claude 会话属于哪个 VSCode 窗口。最多保留 200 条记录。 |
| `~/.claude/.vscode-todos-bridge/mod/` | 由扩展写入（仅在你授权时） | Claude Code mod `todos-panel-bridge` 的副本以及开启的时间。关闭准确数据时会被删除。 |
| `~/.claude/.vscode-todos-bridge/live/<sessionId>.json` | 由 mod 在 Claude Code 内写入 | 每个会话：上下文窗口、5 小时和 7 天的用量限制、最后一轮的结束时间，以及每个子智能体的状态（运行中或已结束，附最后一次事件的时间；类型、描述、模型）。不包含费用和消息内容。超过 30 天的文件会被删除。 |
| `~/.claude/projects/{cwd-encoded}/…` | 只读 | 由 Claude Code 自身写入的会话和子智能体对话记录（`.jsonl` + `.meta.json`）— 任务、树状结构、耗时和令牌数据的来源。 |
| `~/.claude/todos/` | 不会被访问 | Claude Code 1.x 的旧版位置，已被忽略。 |

此扩展不会修改你的对话记录。它只会删除自己创建的内容：关闭准确数据时的 mod 副本，以及超过 30 天的桥接文件。

## 环境要求

- VSCode 1.85 或更新版本
- Claude Code 2.x（任何会将对话记录写入 `~/.claude/projects/` 的版本）。从 **2.1.233** 起，在新模型上任务列表需要 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` — 见[安装](#安装)。
- Node.js 20+ 且在 `PATH` 中（钩子脚本是一个小型 Node 程序）

## 从源码构建

```bash
git clone <repo-url>
cd claude-todos-vscode
npm install
npm test         # vitest
npm run build    # esbuild for the extension + hook, vite for the Svelte webview
npx vsce package # produces claude-todos-<version>.vsix
```

要在开发主机中运行扩展：在 VSCode 中打开该文件夹并按 F5（使用 `.vscode/launch.json`）。

## 已知限制

- 钩子脚本必须始终可以通过 `~/.claude/settings.json` 中存储的路径访问。如果你手动删除扩展而没有卸载它，那些钩子命令会变成空操作（no-op）— 需要手动移除它们，或者重新安装并再次运行 `Claude Todos: Install Session Hook`。
- 如果 Claude Code 的任务工具处于关闭状态（自 2.1.233 起在新模型上为默认），列表会为空，即使智能体正在工作，面板也只显示“会话进行中 — 等待任务”。面板的其余部分不依赖这些工具。如何开启：见[安装](#安装)。
- **准确数据**依赖 Claude Code 的 Mod 功能，目前处于抢先体验阶段。如果用量区块底部显示桥接没有响应，可能是你的账户关闭了 Mod，或者环境中设置的 `CLAUDE_CODE_PLUGIN_DIRS` 覆盖了 `settings.json` 中的设置；面板会继续使用估算值。卸载扩展不会删除 mod 文件夹和 `settings.json` 中的条目：请先运行 `Claude Todos: Disable exact data from Claude Code`，或手动删除两者。

## 贡献

参见 [CONTRIBUTING.md](CONTRIBUTING.md) 获取冒烟测试（smoke-test）清单和手动测试计划。

## 许可证

[MIT](LICENSE)
