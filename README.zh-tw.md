# 適用於 VSCode 和 JetBrains 的 Claude Todos

[Português](README.md) · [English](README.en.md) · [Español](README.es.md) · [简体中文](README.zh-cn.md) · **繁體中文**

> 本翻譯由 AI 生成，尚未經過母語者審校。歡迎提交改進 —— 術語表見 [docs/i18n/glossary-zh.md](docs/i18n/glossary-zh.md)。

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/CarlosJunior1992.claude-todos.svg?label=VS%20Code%20Marketplace&color=007ACC&style=flat)](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos)
[![Open VSX](https://img.shields.io/open-vsx/v/CarlosJunior1992/claude-todos?label=Open%20VSX&color=c160ef)](https://open-vsx.org/extension/CarlosJunior1992/claude-todos)
[![JetBrains Marketplace](https://img.shields.io/jetbrains/plugin/v/33074-claude-todos?label=JetBrains%20Marketplace&color=fe2857)](https://plugins.jetbrains.com/plugin/33074-claude-todos)
[![CI](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**你的 Claude Code 智慧體的任務清單，即時呈現** — 含智慧體樹、耗時、權杖和快取，且僅限於目前 VSCode 視窗開啟的工作區。一切都是 100% 本機的：不同專案的兩個視窗永遠不會看到彼此的資料。

![Claude Todos 面板：主智慧體和子智慧體的任務即時從 pending → in_progress → completed 推進，並顯示每個任務的耗時](screenshots/claude-todos-demo.gif)

> ⚠️ **正在使用 Claude Code 2.1.233 或更新版本？** 在新模型上，任務工具（`TodoWrite`、`TaskCreate`）**預設關閉**，本面板的任務清單會一直是空的，直到你重新開啟它們 — 見[安裝](#安裝)。擴充功能在安裝後會提示一鍵開啟，並在它們關閉期間於面板中顯示一條橫幅。

## 你能獲得什麼

- **即時任務** — 每個項目隨著智慧體工作從 `pending → in_progress → completed` 轉變；點擊一個任務會在對話記錄中開啟其最後一次狀態變化所在的行。如果協調者在子智慧體仍在執行時停止更新任務清單，面板會標記出這種滯後。將滑鼠停在任務上，會顯示它的建立、開始和完成時間。
- **即時智慧體樹（「任務指揮中心」）** — 主智慧體 → 子智慧體 → 巢狀智慧體，附帶智慧體類型徽章（Explore、Plan、general-purpose…）、狀態和每個智慧體的權杖數。每個執行中的子智慧體都會顯示最近一次活動；超過 10 分鐘未寫入對話記錄時會發出提醒。每個智慧體還會顯示它留在背景執行的 shell，滑鼠停留可看到清單：每個已執行多久、最近一次輸出是什麼時候。
- **每個任務的耗時** — 每個已完成任務的持續時間、進行中任務的即時計時器，以及剩餘部分的（已標註的）預估。
- **權杖、上下文和快取** — 依模型或依智慧體的表格、附紅綠燈提示的上下文視窗指示器，以及快取效率（重複使用 × 建立 × 新增）。
- **「最近 7 天」儀表板** — 依模型和依智慧體類型彙總的專案使用情況。
- **通知** — 當工作階段閒置等待你時，或所有任務完成時（僅在視窗未取得焦點時）彈出提示。
- **待處理的問題** — 面板頂部的一條狀態列列出工作階段正在等待的內容（智慧體提出的問題，或等待核准的計畫），無論視窗是否取得焦點都會顯示；點擊可跳轉到對話記錄中的對應行。
- **進行中的工作階段和真實名稱** — 工作階段選擇器會用「● 進行中」標記 Claude Code 處理程序仍在執行的工作階段，自動模式會優先選擇進行中的工作階段；透過 `/session-name` 設定的名稱會顯示出來，取代自動產生的標題。
- **介面支援 5 種語言** — en、pt-br、es、zh-cn 和 zh-tw；跟隨 VS Code 的顯示語言，也可透過設定覆寫。

## 運作原理

![Claude Todos 面板在 Claude Code 工作階段期間即時更新](screenshots/panel-live-during-smoke-test.png)

**Claude Todos** 面板（位於左側活動列）讀取 Claude Code 已經寫入磁碟的對話記錄 — 無需代理、無需 API — 並在智慧體工作時即時反映所有內容。每次更新只讀取每個對話記錄新增的部分，因此有數百個子智慧體的工作階段和超過 512 MB 的對話記錄也不會拖慢面板。

`claude` 在**哪裡**執行並不重要：可以是 VSCode 的內建終端機、任何外部終端機（Windows Terminal、iTerm、gnome-terminal），或是在獨立視窗中執行的 Claude Code CLI。只要工作階段的工作目錄與 VSCode 中開啟的工作區一致，面板就會反映出來。

任務來自智慧體寫入對話記錄的 `TodoWrite` 和 `TaskCreate` 呼叫。智慧體樹、權杖、上下文、通知和待回答的問題來自對話記錄的其餘部分，不依賴這些呼叫。

## 安裝

| 編輯器 | 安裝位置 |
|---|---|
| VS Code | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos) |
| Cursor · Windsurf · VSCodium | [Open VSX](https://open-vsx.org/extension/CarlosJunior1992/claude-todos) |
| IntelliJ IDEA · PyCharm · WebStorm · Rider · …（2024.2+） | [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/33074-claude-todos) |
| 任意（離線） | `.vsix`（VS Code）/ `.zip`（JetBrains）— [GitHub Release](https://github.com/carlosdealmeida/claude-todos-vscode/releases) |

> **JetBrains 外掛：** 同一個面板也運行在 JetBrains 系列 IDE 中 — 相同的智慧體樹、
> 耗時、權杖和儀表板，配有原生 toast 通知、點擊任務開啟對話記錄，以及工作階段選擇器。
> 需要 **Node.js 在 PATH 中**（使用 Claude Code 的使用者通常已經具備）。
> 掛鉤是共用的：從一個 IDE 安裝後，另一個也會同時生效。

1. 安裝擴充功能（見上表）。「開始使用 Claude Todos」導覽會出現在編輯器的 *Welcome/Get Started* 頁面，並指引你完成下面的步驟。
2. 首次啟動時，接受安裝掛鉤到 `~/.claude/settings.json` 的提示 — 擴充功能會新增兩個：`SessionStart` 和 `UserPromptSubmit`。既有的掛鉤會被保留。
3. 開啟一個資料夾，在任一終端機中執行 `claude`。一旦工作階段有活動，**Claude Todos** 檢視（活動列）就會開始填入資料。

**安裝掛鉤時已經在執行的工作階段** 會在你向它們傳送下一則訊息時被偵測到（這正是 `UserPromptSubmit` 的作用）。新的工作階段會被立即追蹤。

### 重新開啟任務工具（Claude Code 2.1.233 或更新版本）

自 **2.1.233** 版（2026-08-14）起，當模型為 Opus 4.8、Sonnet 5、Fable 5、Mythos 5 或更新版本時，Claude Code 預設關閉任務清單工具 — `TodoWrite`、`TaskCreate`、`TaskUpdate`、`TaskList` 和 `TaskGet`。這是 Anthropic 的決定：記錄在 [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) 中，並在 [#86929](https://github.com/anthropics/claude-code/issues/86929) 中被確認為有意為之；追蹤此事的 issue 是 [#80015](https://github.com/anthropics/claude-code/issues/80015)。沒有這些工具，智慧體不會在對話記錄中記錄任務，本面板的任務清單會保持為空。智慧體樹、權杖、上下文、快取、通知和待回答的問題仍然正常運作。

要重新開啟它們，請在 `~/.claude/settings.json` 中加入 `CLAUDE_CODE_ENABLE_TODO_TOOLS` 變數。如果 `env` 鍵已經存在，把這一行加到它裡面：

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"
  }
}
```

`settings.json` 中的 `env` 鍵適用於所有 Claude Code 工作階段，不限模型和介面（終端機、官方 VS Code 擴充功能）。請重新啟動已開啟的工作階段：工具集在工作階段開始時就已確定。如果 Claude 回答說「沒有 TaskCreate 或 TodoWrite 工具」，原因就在這裡。本擴充功能不會替你修改這項設定。

## 命令

| 命令 | 預設快捷鍵 |
|---|---|
| Claude Todos: Open in Editor | `Ctrl+Alt+T` / `Cmd+Alt+T` |
| Claude Todos: Choose Session | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| Claude Todos: Refresh | — |
| Claude Todos: Install Session Hook | — |
| Claude Todos: Choose Theme | — |

## 設定

| 設定 | 預設值 | 作用 |
|---|---|---|
| `claudeTodos.claudeDir` | `""`（透過 `os.homedir()` 自動偵測） | 覆寫 `~/.claude` 的位置。 |
| `claudeTodos.autoInstallHook` | `true` | 顯示首次執行時詢問是否安裝掛鉤的提示。 |
| `claudeTodos.language` | `auto` | 面板介面語言（`auto` \| `en` \| `pt-br` \| `es` \| `zh-cn` \| `zh-tw`）。 |
| `claudeTodos.theme` | `classic` | 面板主題（`classic` \| `papel` \| `painel` \| `terminal` \| `mission` \| `newlook`）。高對比度下一律使用經典主題。 |
| `claudeTodos.notifications` | `true` | 工作階段閒置或完成所有任務時彈出提示（視窗未取得焦點時）。 |
| `claudeTodos.activeFolder` | `""` | 多根工作區：要追蹤的工作區資料夾；留空 = 跟隨最活躍的工作階段。 |

### 主題

面板有六種主題，每種都有淺色和深色，跟隨你的編輯器：

- **經典**（預設）：跟隨編輯器主題，與以往相同。
- **紙張**：安靜寬鬆，只有一種強調色。
- **面板**：依用途使用編輯器的藍色，實色表示用量，亮色表示正在執行，並有一排智慧體圓環。點擊圓環可開啟該智慧體的卡片。
- **終端**：等寬字型，文字狀態與 ASCII 進度條。
- **任務控制**：緊湊，頂部是儀表，智慧體以帶狀態燈的列顯示。
- **NewLook**：仿照 Claude Code 的新外觀，線條和底色取自編輯器文字顏色，卡片略微浮起，標籤為中性色。

在 VS Code 中，執行 `Claude Todos: Choose Theme` 可即時預覽（按 Esc 取消），也可以使用 `claudeTodos.theme` 設定。在 JetBrains 中，使用面板標題上的「主題…」按鈕。高對比度下一律使用經典主題：邊框使用編輯器的對比色，以輪廓取代彩色底色，文字不做半透明處理。

<img src="screenshots/theme-classic-dark.png" width="320" alt="經典主題，深色"> <img src="screenshots/theme-classic-light.png" width="320" alt="經典主題，淺色">

<img src="screenshots/theme-papel-dark.png" width="320" alt="紙張主題的面板，深色"> <img src="screenshots/theme-papel-light.png" width="320" alt="紙張主題的面板，淺色">

<img src="screenshots/theme-painel-dark.png" width="320" alt="面板主題，深色"> <img src="screenshots/theme-painel-light.png" width="320" alt="面板主題，淺色">

<img src="screenshots/theme-terminal-dark.png" width="320" alt="終端主題，深色"> <img src="screenshots/theme-terminal-light.png" width="320" alt="終端主題，淺色">

<img src="screenshots/theme-mission-dark.png" width="320" alt="任務控制主題，深色"> <img src="screenshots/theme-mission-light.png" width="320" alt="任務控制主題，淺色">

<img src="screenshots/theme-newlook-dark.png" width="320" alt="NewLook 主題，深色"> <img src="screenshots/theme-newlook-light.png" width="320" alt="NewLook 主題，淺色">

## 隱私與資料流

此擴充功能**完全在本機執行**。不會向任何伺服器傳送任何內容。

| 檔案 | 存取方式 | 原因 |
|---|---|---|
| `~/.claude/settings.json` | 讀取 + 寫入（僅在你授權時） | 在 `hooks.SessionStart` 和 `hooks.UserPromptSubmit` 下新增兩個掛鉤命令；當你點擊**開啟任務工具**時，寫入 `env.CLAUDE_CODE_ENABLE_TODO_TOOLS`；當你開啟**精確資料**時，把 mod 資料夾寫入 `env.CLAUDE_CODE_PLUGIN_DIRS`。其他掛鉤和設定會被保留；無效的檔案絕不會被覆寫。 |
| `~/.claude/.vscode-todos-bridge/sessions.json` | 由內建的掛鉤指令碼寫入 | 記錄 `{cwd, sessionId, terminalPid, startedAt}`，讓擴充功能知道哪個 Claude 工作階段屬於哪個 VSCode 視窗。最多保留 200 筆記錄。 |
| `~/.claude/.vscode-todos-bridge/mod/` | 由擴充功能寫入（僅在你授權時） | Claude Code mod `todos-panel-bridge` 的副本以及開啟的時間。關閉精確資料時會被刪除。 |
| `~/.claude/.vscode-todos-bridge/live/<sessionId>.json` | 由 mod 在 Claude Code 內寫入 | 每個工作階段：上下文視窗、5 小時和 7 天的用量限制、最後一輪的結束時間，以及每個子智慧體的狀態（執行中或已結束，附最後一次事件的時間；類型、描述、模型）。不包含費用和訊息內容。超過 30 天的檔案會被刪除。 |
| `~/.claude/projects/{cwd-encoded}/…` | 唯讀 | 由 Claude Code 自身寫入的工作階段和子智慧體對話記錄（`.jsonl` + `.meta.json`）— 任務、樹狀結構、耗時和權杖資料的來源。 |
| `~/.claude/todos/` | 不會被存取 | Claude Code 1.x 的舊版位置，已被忽略。 |

此擴充功能不會修改你的對話記錄。它只會刪除自己建立的內容：關閉精確資料時的 mod 副本，以及超過 30 天的橋接檔案。

## 環境需求

- VSCode 1.85 或更新版本
- Claude Code 2.x（任何會將對話記錄寫入 `~/.claude/projects/` 的版本）。自 **2.1.233** 起，在新模型上任務清單需要 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` — 見[安裝](#安裝)。
- Node.js 20+ 且位於 `PATH` 中（掛鉤指令碼是一個小型 Node 程式）

## 從原始碼建置

```bash
git clone <repo-url>
cd claude-todos-vscode
npm install
npm test         # vitest
npm run build    # esbuild for the extension + hook, vite for the Svelte webview
npx vsce package # produces claude-todos-<version>.vsix
```

要在開發主機中執行擴充功能：在 VSCode 中開啟該資料夾並按 F5（使用 `.vscode/launch.json`）。

## 已知限制

- 掛鉤指令碼必須始終可以透過 `~/.claude/settings.json` 中儲存的路徑存取。如果你手動刪除擴充功能而未解除安裝它，那些掛鉤命令會變成空操作（no-op）— 需要手動移除它們，或是重新安裝並再次執行 `Claude Todos: Install Session Hook`。
- 如果 Claude Code 的任務工具處於關閉狀態（自 2.1.233 起在新模型上為預設），清單會是空的，即使智慧體正在工作，面板也只顯示「工作階段進行中 — 等待任務」。面板的其餘部分不依賴這些工具。如何開啟：見[安裝](#安裝)。
- **精確資料**依賴 Claude Code 的 Mod 功能，目前處於搶先體驗階段。如果用量區塊底部顯示橋接沒有回應，可能是你的帳戶關閉了 Mod，或者環境中設定的 `CLAUDE_CODE_PLUGIN_DIRS` 覆蓋了 `settings.json` 中的設定；面板會繼續使用估算值。解除安裝擴充功能不會刪除 mod 資料夾和 `settings.json` 中的項目：請先執行 `Claude Todos: Disable exact data from Claude Code`，或手動刪除兩者。

## 貢獻

參見 [CONTRIBUTING.md](CONTRIBUTING.md) 取得冒煙測試（smoke-test）清單和手動測試計畫。

## 授權條款

[MIT](LICENSE)
