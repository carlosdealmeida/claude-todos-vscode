# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.30.0] - 2026-12-22

### Added
- **Each agent's card shows the shells it left running in the background.** A line under the header says "2 background shells · oldest started 12m ago", and hovering lists each command with how long it has been running and when it last wrote any output, so a shell that hangs stands out. Finished, failed and stopped shells leave the line. A shell launched by a sub-agent counts only while that sub-agent runs, since it ends with it; a shell from the main agent counts while the session is open. When the main agent has no task list, its card still appears while it has shells running. Works in VS Code and JetBrains, including sessions started in the terminal.

### Fixed
- **Refresh now rereads the usage limits.** It used to keep the last reading for up to 60 seconds when the file watcher missed a change.
- **A brief file lock no longer hides the exact data.** When an antivirus or another program held a file of the data bridge for a moment, the panel treated it as invalid until the next write, and could show the bridge as off.
- **The read time of the usage limits carries the date when it is not from today:** "read on 10/04 at 03:05".
- **An error drawing part of the panel no longer blanks it.** The panel shows a message with a Refresh button instead, and the session picker stays.
- **The Enable/Disable button of the data bridge tells screen readers the bridge's current state,** and the install confirmation names the real folder of the mod.

### Fixed
- **Big sessions no longer slow the panel down.** The panel now reads only what each transcript gained since the last refresh, instead of reading every transcript again. In a session with 409 sub-agents (about 480 MB on disk), a refresh went from about 15 seconds to under half a second, and the first read got faster too. In VS Code this work runs in the same process as the Claude Code extension, so the editor feels it less.
- **Transcripts above 512 MB no longer leave the panel empty.** They are now read in pieces, so the size limit of a JavaScript string no longer applies.

## [0.28.0] - 2026-12-21

### Added
- **Each running sub-agent shows its last activity.** A line under the agent's header says "last activity 3m ago" after a minute without writing to its transcript, and turns into a warning, "no activity for 12m", after 10 minutes: a background agent that hangs no longer looks like it is still working. An agent paused until its own shell or Monitor finishes says "waiting on its background work" instead, without the warning. The same line shows on a running Workflow node. The main agent is left out, since waiting for you is its normal state.
- **Hovering a task shows when it was created, started and finished.** Times from another day carry the date. Tasks created with `TaskCreate` also show their description when it says more than the title.

## [0.27.0] - 2026-12-21

### Added
- **A new theme, NewLook, modeled on Claude Code's new look.** Lines and fills come from your editor's text color, cards sit slightly raised with 12px corners, badges are neutral with 6px corners, and the task in progress keeps its color on the stripe and the text instead of a tinted row. Claude's orange marks only the active agent. Pick it with `Claude Todos: Choose Theme` in VS Code or the Theme… button in JetBrains.

### Fixed
- **High contrast themes are now readable in the panel.** In VS Code's high contrast themes, borders use the editor's contrast color, tinted fills (the task in progress, badges, timing cards, empty bars) become outlines, hover shows a dashed outline like VS Code's own lists, focus is a 2px outline, and no text is faded. Agents from history get a dashed border instead of being dimmed.

## [0.26.1] - 2026-12-21

### Fixed
- **A resumed Workflow run no longer shows as finished while it runs.** Claude Code 2.1.345 can resume a failed run in the same folder, and it keeps the failed run's end file until the new attempt ends. The panel read that file as the end, so the run node and its new agents showed as finished. Now writes to the run after that file mean the run is running again, whether you resumed it from `/workflows` or Claude did.

## [0.26.0] - 2026-12-20

### Added
- **Workflow runs now show up in the agent tree.** Each run of a Claude Code `Workflow` becomes a node named after the workflow, with the current phase and how many of its agents have finished. Its agents sit inside it with a phase badge, their task list, timing and tokens, and their tokens count in the session table and in the 7-day summary. Clicking one of their tasks opens that agent's transcript.

### Changed
- **A model the panel doesn't recognize now counts as a 1M window, like Claude Code does.** Before, unknown names (gateways, ARNs) counted against 200K until usage went past it. `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` keeps 200K, and `CLAUDE_CODE_MAX_CONTEXT_TOKENS` sets the window of an unrecognized `claude-*` id.

## [0.25.0] - 2026-12-05

### Changed
- **The context meter now warns before Claude Code compacts.** On 1M models Claude Code can compact near 400K, so the meter counted against the full window and was still green at about 37% when compaction hit. Once the panel has proof of the compaction point (your auto-compact settings, a compaction in this session, or the last one seen on the same model), it counts against that point and marks it with "~" when it comes from a compaction. The full window stays in the tooltip.

### Fixed
- **The panel now finds your sessions when Claude Code keeps its data outside `~/.claude`.** It reads `CLAUDE_CONFIG_DIR` from the Claude Code extension's environment variables or from the environment, and the session hook writes to the same folder.
- **Workspaces opened at the root of a network share (`\\server\share`) show their sessions again.** Claude Code stores them under the path with a trailing backslash, and the panel now looks there too.

## [0.24.0] - 2026-11-06

### Added
- **You are now offered the task list as soon as you install.** VS Code asks when the window opens and JetBrains when a project opens, even if you never open the panel, and turns the Claude Code task tools on once you confirm. While they are off, a slim banner in the panel says so and offers the same button.

### Changed
- **The store descriptions and the READMEs now lead with the task list.** The task list is what the panel is for; the agent tree, tokens and cache come with it.

### Fixed
- **The "task tools are off" hint now shows in sessions that launched sub-agents.** Before, it disappeared as soon as a sub-agent ran, leaving an empty task list with no explanation.

## [0.23.1] - 2026-11-05

### Fixed
- **Keyboard focus on card headers is now visible.** In every theme, the card clipped the outline around the header, so you couldn't tell where you were.
- **The panel now fully respects reduced motion.** Opening a card and scrolling to it no longer animate, and VS Code's `workbench.reduceMotion` setting now counts, not just the system one.
- **In the Mission Control theme, the task bar stays readable with long lists.** With 30 or more tasks, its segments disappeared. Above 16 tasks it's now a continuous bar.
- **In the Mission Control theme, the agent strip is gone when no agent is alive.** It used to leave an empty line.
- **In the Panel theme, editor themes that clear the focus border no longer lose the focus outline.** The pin icon and the border of hovered buttons came back too.
- **The website demo no longer ignores a theme picked before the panel loads.** The picker and the panel could show different themes.

## [0.23.0] - 2026-11-05

### Added
- **Mission Control theme.** Dense, with gauges up top and agents as rows with status lights: click a row to open that agent's card.
- **Theme picker in the website demo.** Try all five themes on the page, without installing anything.

### Changed
- **In the Panel theme, an agent that isn't running no longer has a bright ring.** Bright blue now only means running.
- **Clicking a ring moves keyboard focus to that agent's card**, so you can keep going from there.

### Fixed
- **"1 ativa" and "1 activa".** Portuguese and Spanish showed the plural for a single active task.
- **The task spinner now respects the reduced motion setting.** It kept spinning for people who asked for less motion.
- **The website demo no longer shows tasks running for hundreds of hours.**
- **In the Panel theme, editor themes that clear the focus border no longer lose the hover color and the active agent's stripe.**
- **Screen readers now announce task status in the Terminal theme.**
- **Traditional Chinese now uses the same word for "agent" everywhere** in the rings strip and the README.

## [0.22.0] - 2026-11-03

### Added
- **Two new panel themes.** **Panel** uses your editor's blue by role, solid for usage and bright for what's running now, and adds a strip of agent rings, with an icon for each agent type: click a ring to open that agent's card. **Terminal** is monospace, with text status and ASCII bars, in amber phosphor (dark) or continuous form paper (light).

### Fixed
- **Pending questions in the Paper theme now use the theme's font.** They were falling back to the browser's default font.
- **Sessions in a Claude Code worktree now show up in the window opened at the repo root.** A session running in `.claude/worktrees/<name>`, or one that moved there midway, was missing from the panel and the session picker. A session that is still running in a worktree can now be picked automatically, like any other live session; pin a session to keep the panel on it.
- **Agent cards no longer cut off their counters in a narrow sidebar.** In every theme, the token count and the `3/3` task count could disappear past the card's edge. They now wrap to the next line.

## [0.21.0] - 2026-11-03

### Added
- **Panel themes.** Pick a look with `Claude Todos: Choose Theme` (live preview, Esc reverts) or the `claudeTodos.theme` setting; in JetBrains, use the new Theme… button on the tool window title. This release ships **Classic** (the current look, still the default, unchanged) and **Paper** (calm and spaced, a single accent color, in light and dark). High contrast always uses Classic.

## [0.20.4] - 2026-11-02

### Fixed
- **A sub-agent waiting on its own background work no longer shows as completed.** When a background sub-agent stops to wait for its own shell or Monitor, Claude Code sends a `completed` notification saying it "is waiting on its own background work", and the agent resumes later. The panel took that as the end of the agent. It now keeps the agent running while it waits, and marks it completed after 30 minutes of silence, because some of these agents never resume. An agent that resumes after that runs again.

## [0.20.3] - 2026-11-02

### Changed
- **The data bridge mod is now called `todos-panel-bridge`.** Claude Code's plugin validator reserves names starting with `claude-`, so the old `claude-todos-bridge` no longer passes. If you already enabled exact data, the extension switches your `CLAUDE_CODE_PLUGIN_DIRS` entry the next time it starts, with no new prompt. Your other entries, your data and the activation date stay as they were. Sessions already open keep the old mod until they close.

## [0.20.2] - 2026-11-02

### Fixed
- **Tasks deleted with `TaskUpdate` now leave the panel.** A `status: "deleted"` update was ignored as an unknown status, so the task stayed on its last status and could look like it was still running while `TaskList` was already empty. The panel now removes it, matching what Claude Code reports ([#31](https://github.com/carlosdealmeida/claude-todos-vscode/issues/31)).

### Security
- Updated the development and website dependencies flagged by Dependabot (Vite, Vitest, Astro, undici, MSAL, minimatch). None of them ships inside the extension.

## [0.20.1] - 2026-11-01

### Fixed
- **The main agent's tokens and context no longer vanish when only sub-agents have task lists.** The snapshot synthesized the main agent for the usage calculation only when no agent had a list at all, so a session whose only lists belonged to sub-agents never counted the main agent's tokens, cache or context. It now always includes the main agent there; the visible agent list is unchanged.

## [0.20.0] - 2026-10-19

### Added
- **Exact data from Claude Code (experimental).** An optional Claude Code mod (`claude-todos-bridge`, built on the early-access Mods API) records, per session, the exact context window, the 5-hour and 7-day usage limits, and when each sub-agent and each main turn ends. The panel uses this data when it exists and keeps its own estimates otherwise:
  - the context bar uses the window Claude Code reports instead of guessing it from the model name, so 200k windows on Pro and Team plans show right;
  - a new **Usage limits** block shows the 5-hour and 7-day percentages with their reset times;
  - sub-agents end exactly when Claude Code says so;
  - the idle notification fires as soon as the turn ends instead of after 45 s of silence.

  Turn it on from the footer of the usage block or with `Claude Todos: Enable exact data from Claude Code (experimental)`, in VS Code and JetBrains. After a confirmation, it copies the mod to `~/.claude/.vscode-todos-bridge/mod/` and adds that folder to `env.CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`. Roadmap item 25; spec `docs/specs/2026-10-06-ponte-de-dados-mod-design.md`.

### Fixed
- **Sub-agents no longer vanish from the tree on Claude Code 2.1.300+.** Since 2.1.300 the transcript also stores each API request, with copies of the conversation messages (`api-request-blob` records, written after the messages they copy). The panel read those copies as real messages: the copied result of an `Agent` call carries no dispatch data, so the panel took the sub-agent as rejected and dropped it from the tree. Measured on two local sessions: 6 of 7 sub-agents missing in one, 6 of 49 in the other. The copies also hid the stale-list hint (the copied `TodoWrite` has no timestamp) and, with the task tools on, moved a task's "open in transcript" target onto the copy. The panel now reads only user and assistant records, and skips `api-request*` lines before parsing them, which also spares the JSON work on records that can reach hundreds of KB each in auto mode (upstream [#102452](https://github.com/anthropics/claude-code/issues/102452)). Roadmap R7.
- **Background sub-agents no longer show as finished while they run.** When the `Agent` tool runs in the background, Claude Code answers the call right away (`status: "async_launched"`), and the panel took that answer as the end of the agent: the node moved to the history group and the stale-list hint never showed. Sub-agents now follow their lifecycle in the parent transcript — launch, resume via `SendMessage`, and the `<task-notification>` that ends each run, whether it arrives between turns or in the middle of one — and count as running only while the Claude Code process that launched or resumed them is alive: a session resumed in a new process doesn't bring back agents that died with the old one, and the panel redraws as soon as a Claude Code process exits, so orphaned agents don't stay "running" (upstream [#94872](https://github.com/anthropics/claude-code/issues/94872)). Measured on 30 days of local transcripts: 103 of 473 dispatches ran in the background, still working a median of 7.5 minutes after the panel had marked them done. Roadmap R6; spec `docs/specs/2026-10-05-subagents-background-e-janela-fable-design.md`.
- **No "idle" notification while sub-agents are still working.** A running sub-agent now counts as session activity, so the toast waits until the background work and the main agent's wrap-up are both over — the same problem Claude Code fixed in its own `idle_prompt` hook in 2.1.288 (upstream [#93672](https://github.com/anthropics/claude-code/issues/93672)). Roadmap R6.
- **Fable's context window is 1M.** The transcript records the model id without a `[1m]` suffix (`claude-fable-5-1`), so the panel measured Fable sessions against 200k until they passed it: 150k of context showed as 75% (yellow) instead of 15%. Fable now gets the same 1M window as Opus and Sonnet; on Pro and Team plans without usage credits, where Fable runs on 200k, the bar under-reports, as it already does for Opus and Sonnet there. Roadmap item 2.
- **Haiku 5.5's context window is 1M.** Claude Code 2.1.293 made `claude-haiku-5-5` the default Haiku, with a 1M window, but the panel only knew Haiku 4.5 and measured it against 200k: 81k of context showed as 40% instead of 8%. Haiku 5 and newer now get 1M; Haiku 4.5 stays on 200k. Roadmap item 2.

## [0.19.0] - 2026-09-07

### Added
- **Smart empty state when Claude Code has the task tools off.** On Claude Code 2.1.233+ with a newer model (Opus 4.8, Opus 5, Sonnet 5, Fable, Mythos…) and no `CLAUDE_CODE_ENABLE_TODO_TOOLS` flag in any settings source, the panel now says so instead of "waiting for tasks" and offers an **Enable task tools** button that writes `env.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1"` to `~/.claude/settings.json` after a confirmation dialog — in VS Code and JetBrains. Also available as the command `Claude Todos: Enable Claude Code task tools`. Roadmap R2, step 1; spec `docs/specs/2026-09-05-task-tools-off-empty-state-design.md`.
- **Walkthrough step to turn the task tools back on.** The "Get started" guide gains a step between the hook and the first session that explains the Claude Code 2.1.233 change and runs `Claude Todos: Enable Claude Code task tools` (same confirmation dialog as the panel button). Roadmap R2, step 2.

### Changed
- **An invalid `settings.json` is never overwritten.** Both the hook installer and the new task-tools action now fail with a clear error when `~/.claude/settings.json` exists but is not valid JSON; previously the hook installer replaced such a file with just the hooks.

### Fixed
- **Session activity no longer follows metadata appends.** Claude Code's clients append timestamp-less records (`bridge-session`, `mode`, `last-prompt`, `ai-title`…) to old transcripts long after the conversation ended, moving the file mtime; the panel used that mtime as "last activity", so old sessions could jump to the top of the picker (and be auto-selected when no session is live), be counted in the 7-day dashboard, and re-arm the idle notification. Activity now comes from the timestamp of the last conversation message, read from the file tail and memoized (upstream [#87900](https://github.com/anthropics/claude-code/issues/87900)).

## [0.18.0] - 2026-09-05

### Added
- **Pending questions in the panel.** A strip at the top of the panel now lists what the session is waiting on — an `AskUserQuestion` call or an `ExitPlanMode` plan awaiting approval — each entry a short chip plus the question text; clicking one jumps to that line in the transcript. Unlike the 0.15.0 toast, it shows up regardless of window focus and isn't gated by the `claudeTodos.notifications` setting, and it disappears on its own once the pending call resolves. A single `AskUserQuestion` call can carry up to 4 questions; all of them show. Roadmap item 22-ext, from issue [#79078](https://github.com/anthropics/claude-code/issues/79078) (a sidebar listing the open questions of a conversation). Spec: `docs/specs/2026-07-27-perguntas-pendentes-no-painel-design.md`.
- **Live sessions and real names in the picker.** The session picker now marks with "● live" the sessions whose Claude Code process is still running, and Auto mode prefers a live session over the most-recently-written one — fixing the case where closing the session that just ran left the panel stuck on a dead one. Session names set via `/session-name` are now shown, cached separately so they survive the session ending; a name the CLI derived on its own (`nameSource: 'derived'`) is ignored in favor of the semantic title the panel already used. Liveness comes from `~/.claude/sessions/{pid}.json`, one file per running process. Roadmap item 5, slices (a) and (c), from issues [#28147](https://github.com/anthropics/claude-code/issues/28147) (activity indicators in the picker) and [#23275](https://github.com/anthropics/claude-code/issues/23275) (naming sessions). Spec: `docs/specs/2026-07-27-sessoes-vivas-e-nomes-design.md`.

### Changed
- **READMEs explain the Claude Code 2.1.233 task-tools change.** Since Claude Code 2.1.233 (2026-08-14) the task-list tools (`TodoWrite`, `TaskCreate`/`TaskUpdate`/`TaskList`/`TaskGet`) are off by default on Opus 4.8, Sonnet 5, Fable 5, Mythos 5 and newer, so the task list in the panel stays empty unless `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` is set. All five READMEs now carry a callout at the top, a subsection under Install with the `~/.claude/settings.json` `env` snippet that turns the tools back on, and matching notes under Requirements and Known limitations, linking the upstream CHANGELOG entry and the canonical issues [#80015](https://github.com/anthropics/claude-code/issues/80015) and [#86929](https://github.com/anthropics/claude-code/issues/86929). The JetBrains plugin description (`plugin.xml`) carries the same one-line pointer, since the JetBrains Marketplace page does not show the README. Roadmap R2.

### Fixed
- **Token totals were roughly doubled — they now reflect real usage.** Claude Code writes one
  transcript record per content block, repeating the request's final `usage` on each record
  (and sometimes leaving only early snapshots, see
  [#84223](https://github.com/anthropics/claude-code/issues/84223)); the parser summed every
  line, so the session table, the per-agent breakdown and the 7-day dashboard showed ~2× the
  real token counts (measured 1.97× across 40 local transcripts). Usage is now deduplicated
  per request, keeping the final record. **Numbers will visibly drop after updating — the old
  ones were inflated, no data was lost.** Cache-efficiency percentages were unaffected (both
  sides of the ratio were equally inflated).
- **Context indicator no longer doubles on server-side advisor turns.** Turns that consult
  the `advisor` roll up all sampling iterations into the top-level `usage` (~2× the real
  context, [#81620](https://github.com/anthropics/claude-code/issues/81620) /
  [#84738](https://github.com/anthropics/claude-code/issues/84738)); the context indicator
  now reads the last `type:"message"` iteration instead. The main transcript is also read
  once per refresh instead of twice (tokens and context come from the same pass).

## [0.17.0] - 2026-07-27

### Added
- **Simplified and Traditional Chinese (`zh-cn` / `zh-tw`).** The panel, notifications,
  extension metadata and READMEs are now available in Chinese, for both the VS Code
  extension and the JetBrains plugin — same message catalogs, same `package.nls.*` /
  native-toast coverage as the other locales. Locale resolution now also considers
  the script and region subtags: `zh-TW`, `zh-HK` and `zh-MO` resolve to Traditional;
  `zh-CN`, `zh-SG` and `zh` without a region resolve to Simplified. Forceable via the
  `claudeTodos.language` setting.
- The Chinese translations were generated by AI and are awaiting native-speaker
  review — the terminology glossary lives at `docs/i18n/glossary-zh.md`.

## [0.16.0] - 2026-07-22

### Added
- **JetBrains plugin (beta).** The panel now runs inside IntelliJ-platform IDEs (IntelliJ IDEA, PyCharm, WebStorm, Rider, … 2024.2+): the same live agent tree, per-task timings, model badges, tokens/context/cache and 7-day dashboard, rendered via JCEF and fed by a Node sidecar sharing the exact same parser as the VS Code extension. Native integrations with parity: toasts (idle / all-complete / awaiting-your-answer) with the same gates, click-a-task opens the transcript at the line, native session picker, and hook installation that is idempotent with the VS Code extension (same script, same path — installing from one IDE is a no-op in the other). Requires Node.js on PATH (which Claude Code users already have). Distributed as `claude-todos-jetbrains-X.Y.Z.zip` attached to GitHub Releases; JetBrains Marketplace listing pending initial review. Validated end-to-end in a real IDE (theme following, live sessions, sub-agent cards, 1M-window sessions).
- **Shared core.** Internally, the orchestration layer was extracted into a host-agnostic `SessionCore` + JSON-lines sidecar consumed by both IDEs — zero behavior change for the VS Code extension, one parser serving every host. Protocol gained optional request correlation ids.

### Fixed
- Session matching now normalizes path separators (hosts that report forward-slash paths on Windows — like the IntelliJ `basePath` — matched no sessions).
- JetBrains: panel renders during project indexing (DumbAware); session picker no longer repeats the short id for untitled sessions.

## [0.15.0] - 2026-07-17

### Added
- **Model badge per agent.** Each agent header now shows the model it is currently running (e.g. `opus-4-8`) — always on the main agent, and on sub-agents only when their model differs from the main's, so the exception is what stands out. The badge reflects the model of the agent's most recent transcript message, so silent model changes and automatic fallbacks become visible immediately; a tooltip lists every model the agent used. Reuses the token data the panel already parses (no extra I/O). Roadmap item 20, from issues [#28986](https://github.com/anthropics/claude-code/issues/28986), [#76018](https://github.com/anthropics/claude-code/issues/76018), [#77367](https://github.com/anthropics/claude-code/issues/77367) and [#76607](https://github.com/anthropics/claude-code/issues/76607) (the native panel shows the wrong model for sub-agents). Spec: `docs/specs/2026-07-17-model-badge-design.md`.
- **"Awaiting your answer" notification.** When the agent asks a question (`AskUserQuestion`) or presents a plan for approval (`ExitPlanMode`) and the window is unfocused, a toast fires immediately ("waiting for your answer" / "plan awaiting approval") instead of waiting for the idle timer — the wait has an explicit signal in the transcript, so the notification is instant and specific. The pending state is detected from the main transcript (a wait tool call without its matching result — an answer, a rejection, or the harness timeout all clear it), suppresses the generic idle toast while open, and rearms once resolved. Opt-in via the existing `claudeTodos.notifications` setting; localized in en/pt-br/es. Roadmap item 22, from issues [#57230](https://github.com/anthropics/claude-code/issues/57230), [#26581](https://github.com/anthropics/claude-code/issues/26581) and [#8985](https://github.com/anthropics/claude-code/issues/8985) (the native `Notification` hook doesn't fire in the VS Code extension). Spec: `docs/specs/2026-07-17-awaiting-input-notification-design.md`.

## [0.14.0] - 2026-07-16

### Added
- **Stale-list hint.** When the main agent stops updating its task list for 5+ minutes while sub-agents are still running, a subtle note under the main agent's header says how long the list has been static ("list not updated for 17m"), with a tooltip explaining that actual progress may be in the sub-agent cards below. The panel stays a faithful mirror of the transcript — nothing is hidden or "corrected". Powered by a new `todosUpdatedAt` field extracted from the transcript (timestamp of the last `TodoWrite` snapshot, or the newest `TaskCreate`/`TaskUpdate` event); old transcripts without timestamps simply never show the hint. Roadmap item 19, born from a real session where an orchestrator created 8 tasks and delegated everything without ever updating the list.
- **Getting-started walkthrough.** A native VS Code walkthrough ("Get started with Claude Todos") guides new users through the five steps that matter: install the session hook, start a Claude Code session, open the panel (`Ctrl+Alt+T`), choose the session (`Ctrl+Alt+S`) and explore the agent tree + usage dashboard. Command steps complete automatically when the command runs. Localized in en/pt-br/es.

### Changed
- **README repositioned around agent observability.** All three READMEs (pt/en/es) now lead with what the extension actually shows — live agent tree, per-task timings, tokens/context/cache, 7-day dashboard, notifications, clickable tasks — instead of only the todo list. Install section organized per editor (VS Code → Marketplace; Cursor/Windsurf/VSCodium → Open VSX; `.vsix` fallback), dynamic version badges for both marketplaces, and the commands/settings tables are finally complete. Marketplace listing updated accordingly (description + new keywords: observability, monitoring, token usage, dashboard, multi-agent).

## [0.13.0] - 2026-07-16

### Added
- **Multi-root workspace support.** The panel now follows the most recently active session across **all** workspace folders instead of only the first one — sessions started in any folder of a multi-root workspace show up automatically. A new `claudeTodos.activeFolder` setting (folder name or absolute path; empty = automatic) pins the panel to one folder; an invalid value safely falls back to automatic. The session picker disambiguates entries with the folder's basename when more than one folder is in play, and both task-click-to-transcript and the 7-day usage block resolve the folder from the displayed session. Addresses [#12808](https://github.com/anthropics/claude-code/issues/12808), [#58044](https://github.com/anthropics/claude-code/issues/58044), [#36949](https://github.com/anthropics/claude-code/issues/36949) and [#18814](https://github.com/anthropics/claude-code/issues/18814). Spec: `docs/specs/2026-07-15-multi-root-design.md`.
- **"Choose Session" command and keyboard shortcut.** The session picker — previously reachable only through the panel button — is now a real command (`Claude Todos: Choose Session`) available from the Command Palette and bound to `Ctrl+Alt+S` (`Cmd+Alt+S` on macOS).
- **7-day usage by agent type.** The "Last 7 days · this project" block gained a toggle that regroups the aggregate by agent type (Main, Explore, general-purpose, …) instead of by model, sorted by total tokens. Sub-agent types come from the `agent-*.meta.json` files; sub-agents without one land in a generic "Sub-agent" bucket. Completes the weekly half of [#59412](https://github.com/anthropics/claude-code/issues/59412) (the per-session half shipped in 0.9.0).

### Changed
- The session bridge file is now pruned on activation: records older than 30 days are dropped (sessions themselves were never affected — the picker already ignored entries without a transcript). Pruning skips the write entirely when there is nothing to remove.

### Added
- **Clickable tasks → jump to the transcript.** Clicking a task in the panel opens the agent's `.jsonl` transcript in the editor with the line of the task's last status change selected — for the main agent and for sub-agents (each opens its own transcript). Works with both task schemas (`TodoWrite` snapshots and `TaskCreate`/`TaskUpdate` streams). Tasks whose origin can't be determined (e.g., very old transcripts without timestamps) simply stay non-clickable. Addresses the request in [anthropics/claude-code#61543](https://github.com/anthropics/claude-code/issues/61543). A readable transcript viewer building on this same infrastructure is planned separately.

## [0.11.0] - 2026-07-14

### Added
- **Project usage block ("Last 7 days · this project").** A collapsed-by-default section below the session token table aggregates usage across every workspace session active in the last 7 days: session count, tokens per model, and the aggregated cache-reuse bar with the usual traffic light. Aggregation is lazy — it only runs when you expand the block — and memoized per transcript file, so re-opening it is near-instant (real-world measurement: 1.5s cold → ~18ms warm). The session snapshot protocol is untouched; the block uses its own request/response message pair. Localized in en/pt-br/es. Spec: `docs/specs/2026-07-14-project-usage-dashboard-design.md`.

### Fixed
- Synthetic API-error entries (`<synthetic>` model, zero usage) no longer show up as a garbage row in the token tables, and no longer zero the context badge when a session ends on an API error. This also fixes the latent issue on the per-session table.

## [0.10.0] - 2026-07-14

### Added
- **Session notifications.** A native VS Code toast fires when the tracked session goes idle after sustained activity (the agent stopped and is waiting for you — covers both "finished" and "stuck on a question") or when the main agent completes all its tasks. Anti-noise rules: at least 60s of continuous activity before "idle" applies, 45s of silence to fire, one notification per activity cycle, and the completion toast only fires on the transition. Toasts only appear while the VS Code window is unfocused; the detection itself always runs. Buttons: **Open panel** and **Don't notify** (turns the feature off globally). Controlled by the new `claudeTodos.notifications` setting (default on), localized in en/pt-br/es. Detection is a pure, fully unit-tested state machine fed by the existing file watcher plus a 10s silence timer that only runs while a notification is still possible (zero cost at rest). Spec: `docs/specs/2026-07-14-session-notifications-design.md`.

## [0.9.0] - 2026-07-13

### Added
- **Live agent tree ("mission control").** The panel now renders the session as an expandable tree — main agent → sub-agents → nested agents — instead of a flat list. Each node shows a colored agent-type badge (Explore green, Plan yellow, general-purpose blue, others neutral) and the agent's total token count (input + output + cache). Layout uses VS Code-style indentation rails; collapsing a node hides its whole subtree; the main agent and running sub-agents start expanded. Strings localized in en/pt-br/es. Spec: `docs/specs/2026-07-11-agent-tree-design.md`.
- Sub-agent matching now uses the exact `toolUseId` from the `agent-*.meta.json` files Claude Code writes next to each sub-agent transcript, instead of the exact-prompt heuristic. Old sessions without meta files fall back to the previous prompt matching, per file. Nested agents (`spawnDepth ≥ 2`), previously discarded by design, are now parented to whichever agent dispatched them.

### Fixed
- Nested agents whose dispatch already had a `tool_result` were misclassified as rejected and dropped: sub-agent transcripts never carry the `toolUseResult` enrichment (verified 0/32 in real data), so a present result there now means completed.
- In the legacy prompt-matching fallback, a rejected invocation could consume the prompt match of a live retry with an identical prompt, hiding the real agent from the panel.

## [0.8.2] - 2026-07-10

### Fixed
- Sub-agents dispatched without a `name` (only the required `description`) are shown in the panel again. Recent Claude Code versions stopped setting the optional `name` on `Agent` tool dispatches, so the panel silently dropped every sub-agent; the parser now falls back to `description` as the display label. The fix (`76f937f`) had landed on `master` right after 0.8.1 shipped — this release finally packages it.

## [0.8.1] - 2026-06-23

### Security
- Bumped the transitive `undici` dependency to 7.28.0, clearing 6 Dependabot advisories (2 high, 2 moderate, 2 low). `undici` is a build/dev-only dependency and is never bundled into the published extension, so end users were not exposed; this is preventive hygiene.

### Changed
- Added a `.gitattributes` enforcing LF line endings, preventing accidental CRLF commits from Windows working trees. No change to the published artifact.

## [0.8.0] - 2026-06-23

### Added
- Internationalization (i18n) of the whole extension UI in **English** (base/fallback), **Portuguese (Brazil)** and **Spanish**. By default the UI follows VS Code's display language; a new `claudeTodos.language` setting allows forcing a specific language (`auto` | `en` | `pt-br` | `es`). Coverage spans all three surfaces: the webview panel (labels, empty states, error messages, time units, cache legend, status `aria-label`s), the extension runtime (notifications, session quick pick, hook prompts) and the manifest (command titles and setting descriptions via `package.nls*.json`). Changing the language updates the panel live, without reloading the window.

### Changed
- The panel UI, previously a mix of English and Portuguese strings, is now fully and consistently localized through a single typed message catalog with automatic fallback to English.

### Note
- Command titles shown in the Command Palette follow VS Code's display language only; the `claudeTodos.language` override does not affect them (a VS Code limitation: `package.nls.*` is resolved by the host at startup, before the extension's settings are available).

## [0.7.1] - 2026-06-23

### Changed
- Marketplace discoverability: added the `AI` and `Visualization` categories (previously only `Other`) and broadened the keywords (`task tracking`, `agent`, `subagent`) so the extension surfaces under the relevant Marketplace filters and searches.

### Added
- Animated GIF at the top of the READMEs (pt/en/es) showing the panel updating live — the main agent and its sub-agents with tasks advancing `pending → in_progress → completed`, including per-task timings.

## [0.7.0] - 2026-06-16

### Added
- Task execution time in the panel. Each `completed` task shows how long it took, and the `in_progress` task shows a live stopwatch (`⏱`, ticking every second). The agent header shows the real total elapsed time plus a countdown estimate of the time remaining — always labelled as an estimate. Times are derived from transcript timestamps; because Claude Code records no sub-progress, there is no per-task percentage (it would be a misleading guess). Timing resets on each new activation of a task, so rounds that reuse the same description don't leak time into each other.

### Changed
- Panel visual refresh, theme-aware. SVG icons replace the emoji, statuses are color-coded, the active item is highlighted and pulses, the elapsed/remaining times are shown as metric cards, and overall hierarchy and spacing are tightened. Everything is driven by `--vscode-*` variables (so it adapts to dark/light/high-contrast) and respects `prefers-reduced-motion`. No new dependency.

## [0.6.0] - 2026-06-05

### Added
- The usage block (token table + context indicator + cache efficiency) now shows as soon as a session has any activity, even before the agent calls `TodoWrite`. Previously the panel fell back to the empty state until the first todo appeared. When there are no todos yet, the agent list is replaced by a light **"Sessão ativa — aguardando tasks"** note while the usage block stays visible. This decouples "has a session" from "has a todo": `snapshotService.build()` synthesizes the main agent from the transcript to feed the usage parser, and the panel no longer gates on a non-empty agent list.

## [0.5.0] - 2026-06-05

### Added
- Cache-efficiency indicator in the Tokens panel: a `{pct}% reaproveitado` badge plus a thin stacked bar (cache read / cache creation / new input) with a legend, showing how much of the session's input came from the prompt cache. The reuse rate is aggregated across the whole session (main agent + sub-agents) and color-coded as a traffic light (green ≥75%, amber 50–75%, red <50%). It coexists with the context indicator; the token table is unchanged.

### Fixed
- Context window detection. Models that support a 1M window but whose id omits the `[1m]` suffix (e.g. `claude-opus-4-8`, `claude-sonnet-4-6`) were treated as 200k, so a large session showed a false `100% / 200k`. Detection now recognizes the opus/sonnet generation-4+ family and also elevates to 1M whenever the observed context already exceeds 200k. The exact window size is not available in the transcript or hooks, so this remains a heuristic.

## [0.4.0] - 2026-06-04

### Added
- Context usage indicator in the Tokens panel: a `{pct}% ctx` badge plus a thin progress bar showing the current context size against the model's window (200k, or 1M when the model advertises it). The color is a traffic light — green below 60%, amber 60–85%, red at 85% and above — so an approaching auto-compact is visible at a glance. The size is read from the last message's `usage` in the main transcript (input + cache; output excluded); sub-agents are not counted, since each has its own context.

### Fixed
- Hook robustness on Windows. The session-start hook now reads stdin with a 2-second timeout, so it can no longer hang indefinitely if the parent process never closes the stream. Writes to `~/.claude/settings.json` and the bridge `sessions.json` are now atomic (temp file + rename), preventing corruption from a crash or concurrent write mid-write.

## [0.3.0] - 2026-06-02

### Added
- Token usage table at the top of the panel. One row per model used in the session (Input / Output / Cache columns) with a **Total** row, and a toggle to switch to a per-agent breakdown. It counts the whole session — the main agent plus every sub-agent — by reading `message.usage` from the transcripts. Tokens only; no cost estimate.
- `UsageParser` reads token usage per agent file and aggregates by model. Sidechain entries are ignored in the main transcript so sub-agent turns (counted from their own `agent-*.jsonl`) are never double-counted.

## [0.2.1] - 2026-05-23

### Fixed
- Parser now supports the new `TaskCreate` / `TaskUpdate` tool schema used by Claude Code when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is enabled. The legacy `TodoWrite` snapshot format is still recognized; whichever schema produced the most recent event is used.
- Hook script is now copied to a stable path under `~/.claude/.vscode-todos-bridge/hook.js` instead of being registered from the versioned extension directory. Extension updates no longer leave orphan hook commands pointing at deleted folders.
- Stale hooks from older versions (e.g. `carlosjunior1992.claude-todos-0.1.0/...`) are swept from `~/.claude/settings.json` on activation. User hooks for unrelated tools are preserved.

## [0.2.0] - 2026-05-22

### Added
- Sub-agents are now rendered in the panel alongside the main agent, each with its own todo list and a `running` badge while active.
- Session picker (QuickPick) to choose which Claude Code session the panel follows; the pinned choice is persisted per workspace.
- Session title header and a divider separating the active session from history.
- README available in Portuguese (primary), English and Spanish.

### Changed
- Build toolchain updated: Vite 7, Vitest 3, esbuild 0.25 and `@sveltejs/vite-plugin-svelte` 6. Clears all `npm audit` advisories — these were dev-only dependencies and were never bundled into the published `.vsix`.

### Fixed
- Parser: encode dots in `cwd` as hyphens to match Claude Code's project-directory encoding.
- Parser: dedupe sub-agents by `agentId` to avoid a webview crash.
- Security: the webview CSP nonce now uses `crypto.randomBytes` instead of `Math.random()`.
- Security: `sessionId` is validated against a safe character set before being used to build filesystem paths, preventing path traversal.

## [0.1.0] - 2026-05-21

Initial release.

### Added
- Activity Bar view showing the current Claude Code session's `TodoWrite` state, scoped to the workspace open in the VSCode window.
- Editor-area panel (`Ctrl+Alt+T` / `Cmd+Alt+T`) with the same view.
- SessionStart + UserPromptSubmit hooks installed automatically (with prompt) in `~/.claude/settings.json`. UserPromptSubmit captures sessions that were already running when the extension was installed — they appear on the next message.
- File watcher on `~/.claude/projects` (recursive when supported) and the bridge file, with 150 ms debounce.
- Reads the latest main-thread `TodoWrite` event from `~/.claude/projects/{cwd-encoded}/{sessionId}.jsonl`.
- Skips ghost bridge entries with no transcript on disk.
- Case-insensitive `cwd` matching on Windows.

### Known limitations
- Sub-agent (`isSidechain`) todos are not yet rendered.
- No support for multi-root workspaces — only the first workspace folder is used.
