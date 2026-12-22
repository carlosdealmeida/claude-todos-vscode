import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveClaudeDir as resolveClaudeDirFrom } from './services/claudeDir';
import { HookInstaller, DEFAULT_HOOK_EVENTS } from './services/hookInstaller';
import { TodosViewProvider } from './providers/todosViewProvider';
import { TodosPanelProvider } from './providers/todosPanelProvider';
import type { WebviewMessage } from './types';
import { createT } from './i18n/t';
import { resolveLocale } from './localeResolver';
import { pickWorkspaceCwds } from './services/workspaceFolders';
import { SessionCore } from './core/sessionCore';
import type { NotificationKind } from './services/sessionNotifier';
import { sessionPickDescription } from './services/sessionPicker';
import { UI_THEME_IDS, THEME_I18N, type UiThemeId } from './themes';
import { readUiTheme } from './themeSetting';
import { acceptTheme } from './themePick';
import { runActivationPrompts, type HookPromptOutcome } from './activationPrompts';
import { shouldOfferTaskTools } from './services/taskToolsGate';

const HOOK_EVENTS = DEFAULT_HOOK_EVENTS;
// Retenção dos registros do bridge. Sessões saem do picker quando o transcript
// some; isto só remove o lixo acumulado no sessions.json (cap de 200 do hook).
const BRIDGE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

// Matches commands pointing at the *versioned* extension directory used in
// 0.1.x / 0.2.0 (e.g. `.../carlosjunior1992.claude-todos-0.1.0/...`). These
// become orphans on every extension update — we sweep them on activation and
// migrate to a stable, install-independent path under ~/.claude.
const LEGACY_HOOK_PATTERN = /carlosjunior1992\.claude-todos-\d+\.\d+\.\d+[\\/]dist[\\/]hooks/;

interface SessionPickItem extends vscode.QuickPickItem {
  sessionId: string | null;
}

function relativeTime(ms: number, t: ReturnType<typeof createT>): string {
  const min = Math.floor((Date.now() - ms) / 60000);
  if (min < 1) return t('time.now');
  if (min < 60) return t('time.minutesAgo', { n: min });
  const hours = Math.floor(min / 60);
  if (hours < 24) return t('time.hoursAgo', { n: hours });
  return t('time.daysAgo', { n: Math.floor(hours / 24) });
}

export function activate(context: vscode.ExtensionContext): void {
  const claudeDir = resolveClaudeDir();
  const settingsPath = path.join(claudeDir, 'settings.json');
  const hookScriptPath = ensureStableHookScript(context, claudeDir);
  const hookCommand = `node "${hookScriptPath}"`;

  const hookInstaller = new HookInstaller(settingsPath);
  // Leitura estrita: settings.json inválido lança. A ativação não pode morrer por
  // isso — o usuário vê o erro real ao tentar instalar o hook ou ativar as task tools.
  let removedLegacy = 0;
  try {
    removedLegacy = hookInstaller.cleanupLegacyHooks(HOOK_EVENTS, LEGACY_HOOK_PATTERN, hookCommand);
  } catch { /* settings.json inválido: pula a limpeza */ }
  if (removedLegacy > 0) {
    // The user had previously consented to hooks for an older versioned path
    // (now deleted by VSCode's update). Re-install transparently at the stable
    // path so the prompt does not fire again on every update.
    try { hookInstaller.installAll(HOOK_EVENTS, hookCommand); } catch { /* swallow */ }
  }

  const workspaceCwds = (): string[] => pickWorkspaceCwds(
    (vscode.workspace.workspaceFolders ?? []).map(f => ({ name: f.name, fsPath: f.uri.fsPath })),
    vscode.workspace.getConfiguration('claudeTodos').get<string>('activeFolder', ''),
  );
  const core = new SessionCore({ claudeDir, workspaceCwds });
  core.pruneBridge(BRIDGE_MAX_AGE_MS);
  // Ponte de dados (item 25): regrava os arquivos do mod instalado que mudaram
  // nesta versão da extensão. Nunca lança.
  core.refreshBridgeMod();
  core.setPinnedSession(context.workspaceState.get<string | null>('pinnedSessionId', null));
  let notifyTimer: NodeJS.Timeout | null = null;

  let viewProvider!: TodosViewProvider;
  let panelProvider!: TodosPanelProvider;

  const stopNotifyTimer = (): void => {
    if (notifyTimer) { clearInterval(notifyTimer); notifyTimer = null; }
  };

  const startNotifyTimer = (): void => {
    if (!notifyTimer) notifyTimer = setInterval(() => observeSession(), 10_000);
  };

  // Gate de exibição (setting + foco) na hora do disparo — a detecção roda
  // sempre, para o estado do notifier não depender do foco da janela.
  const maybeToast = (kinds: NotificationKind[], title: string, awaiting: 'question' | 'plan' | null = null): void => {
    if (kinds.length === 0) return;
    const enabled = vscode.workspace.getConfiguration('claudeTodos').get<boolean>('notifications', true);
    if (!enabled || vscode.window.state.focused) return;
    const t = createT(resolveLocale());
    // Vários no mesmo observe: exibe um só, do mais conclusivo ao mais genérico.
    const message = kinds.includes('allComplete')
      ? t('notify.allComplete', { title })
      : kinds.includes('awaitingInput')
        ? t(awaiting === 'plan' ? 'notify.awaitingPlan' : 'notify.awaitingQuestion', { title })
        : t('notify.idle', { title });
    void vscode.window.showInformationMessage(message, t('notify.openPanel'), t('notify.disable'))
      .then(choice => {
        if (choice === t('notify.openPanel')) {
          void vscode.commands.executeCommand('claudeTodos.openPanel');
        } else if (choice === t('notify.disable')) {
          void vscode.workspace.getConfiguration('claudeTodos')
            .update('notifications', false, vscode.ConfigurationTarget.Global);
        }
      });
  };

  // Alimenta o notifier com a sessão exibida (a mesma que o snapshot escolhe).
  // Chamada em cada onChange do watcher e em cada tick do timer; o timer só
  // fica armado enquanto um disparo de idle ainda é possível (shouldPoll).
  const observeSession = (): void => {
    const { kinds, awaitingInput, title } = core.observeForNotifications();
    if (title === null) { stopNotifyTimer(); return; }
    maybeToast(kinds, title, awaitingInput);
    if (core.shouldPollNotifications()) startNotifyTimer(); else stopNotifyTimer();
  };

  const showSessionPicker = async (): Promise<void> => {
    const t = createT(resolveLocale());
    const sessions = core.listSessions();
    // Em multi-root, o basename da pasta desambigua sessões de pastas distintas.
    const multiRoot = workspaceCwds().length > 1;
    const items: SessionPickItem[] = [
      { label: t('picker.auto'), description: t('picker.autoDesc'), sessionId: null },
      ...sessions.map(s => ({
        label: s.title,
        description: sessionPickDescription(s, multiRoot, relativeTime(s.updatedAt, t), t),
        sessionId: s.sessionId,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: t('picker.placeholder'),
    });
    if (!picked) return;
    core.setPinnedSession(picked.sessionId);
    await context.workspaceState.update('pinnedSessionId', picked.sessionId);
    viewProvider.pushSnapshot();
    panelProvider.pushSnapshot();
    observeSession();
  };

  // R2: grava env.CLAUDE_CODE_ENABLE_TODO_TOOLS="1" no settings.json do usuário,
  // sempre atrás de confirmação modal (o Cancelar é o botão implícito do diálogo).
  // Usado pelo botão do estado vazio e pelo comando da paleta.
  const enableTaskTools = async (): Promise<void> => {
    const t = createT(resolveLocale());
    const choice = await vscode.window.showInformationMessage(
      t('taskTools.confirm', { path: settingsPath }),
      { modal: true },
      t('taskTools.enable'),
    );
    if (choice !== t('taskTools.enable')) return;
    try {
      const result = core.enableTaskTools();
      vscode.window.showInformationMessage(
        result.changed ? t('taskTools.enabled') : t('taskTools.alreadyEnabled', { path: result.path }),
      );
    } catch (err) {
      vscode.window.showErrorMessage(t('taskTools.failed', { path: settingsPath, error: String(err) }));
    }
    viewProvider.pushSnapshot();
    panelProvider.pushSnapshot();
  };

  // Ponte de dados (item 25): ativa ou desativa o mod do Claude Code que grava a
  // janela exata, os limites de uso e o fim de cada agente. Sempre atrás de
  // confirmação modal; usado pelo rodapé do bloco de uso e pela paleta.
  const setBridgeMod = async (enable: boolean): Promise<void> => {
    const t = createT(resolveLocale());
    const action = enable ? t('bridgeMod.enable') : t('bridgeMod.disable');
    const choice = await vscode.window.showInformationMessage(
      t(enable ? 'bridgeMod.confirmInstall' : 'bridgeMod.confirmUninstall', { path: settingsPath }),
      { modal: true },
      action,
    );
    if (choice !== action) return;
    try {
      if (enable) core.installBridgeMod(); else core.uninstallBridgeMod();
      vscode.window.showInformationMessage(t(enable ? 'bridgeMod.installed' : 'bridgeMod.uninstalled'));
    } catch (err) {
      vscode.window.showErrorMessage(t('bridgeMod.failed', { path: settingsPath, error: String(err) }));
    }
    viewProvider.pushSnapshot();
    panelProvider.pushSnapshot();
  };

  const handleMessage = (msg: WebviewMessage): void => {
    if (msg.type === 'openPanel') {
      vscode.commands.executeCommand('claudeTodos.openPanel');
    } else if (msg.type === 'refresh') {
      core.refresh();
      viewProvider.pushSnapshot();
      panelProvider.pushSnapshot();
    } else if (msg.type === 'projectUsage') {
      // Segue a pasta da sessão exibida — painel e dashboard sempre na mesma pasta.
      const usage = core.getProjectUsage();
      viewProvider.pushProjectUsage(usage);
      panelProvider.pushProjectUsage(usage);
    } else if (msg.type === 'openTodoSource') {
      const target = core.resolveTodoSource(msg.sessionId, msg.agentId, msg.line);
      void openTodoSource(target);
    } else if (msg.type === 'enableTaskTools') {
      void enableTaskTools();
    } else if (msg.type === 'installBridgeMod') {
      void setBridgeMod(true);
    } else if (msg.type === 'uninstallBridgeMod') {
      void setBridgeMod(false);
    } else if (msg.type === 'pickSession') {
      void showSessionPicker();
    }
  };

  viewProvider = new TodosViewProvider(context.extensionUri, () => core.buildSnapshot(), handleMessage);
  panelProvider = new TodosPanelProvider(context.extensionUri, () => core.buildSnapshot(), handleMessage);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(TodosViewProvider.viewType, viewProvider),
  );

  context.subscriptions.push({ dispose: () => core.dispose() });
  context.subscriptions.push(core.onChange(() => {
    viewProvider.pushSnapshot();
    panelProvider.pushSnapshot();
    observeSession();
  }));

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      viewProvider.pushSnapshot();
      panelProvider.pushSnapshot();
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('claudeTodos.language')) {
        viewProvider.pushLocale();
        panelProvider.pushLocale();
      }
      if (e.affectsConfiguration('claudeTodos.theme')) {
        viewProvider.pushAppearance();
        panelProvider.pushAppearance();
      }
      if (e.affectsConfiguration('claudeTodos.activeFolder')) {
        viewProvider.pushSnapshot();
        panelProvider.pushSnapshot();
        observeSession();
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeTodos.openPanel', () => panelProvider.open()),
    vscode.commands.registerCommand('claudeTodos.refresh', () => {
      core.refresh();
      viewProvider.pushSnapshot();
      panelProvider.pushSnapshot();
    }),
    vscode.commands.registerCommand('claudeTodos.installHook', async () => {
      await promptInstallHook(hookInstaller, hookCommand);
    }),
    vscode.commands.registerCommand('claudeTodos.pickSession', () => {
      void showSessionPicker();
    }),
    vscode.commands.registerCommand('claudeTodos.enableTaskTools', () => {
      void enableTaskTools();
    }),
    vscode.commands.registerCommand('claudeTodos.installBridgeMod', () => {
      void setBridgeMod(true);
    }),
    vscode.commands.registerCommand('claudeTodos.uninstallBridgeMod', () => {
      void setBridgeMod(false);
    }),
    vscode.commands.registerCommand('claudeTodos.pickTheme', () =>
      pickTheme((theme) => {
        viewProvider.pushAppearance(theme);
        panelProvider.pushAppearance(theme);
      }),
    ),
  );

  const promptTaskTools = async (afterHook: boolean): Promise<void> => {
    const t = createT(resolveLocale());
    const choice = await vscode.window.showInformationMessage(
      t(afterHook ? 'taskTools.promptAfterHook' : 'taskTools.promptMessage'),
      t('taskTools.enable'),
      t('hook.notNow'),
      t('hook.dontAskAgain'),
    );
    if (choice === t('taskTools.enable')) {
      await enableTaskTools();
    } else if (choice === t('hook.dontAskAgain')) {
      await context.globalState.update('taskToolsPromptDismissed', true);
    }
  };
  void runActivationPrompts({
    promptHook: () => maybePromptInstallHook(context, hookInstaller, hookCommand),
    confirmHookInstalled: () => {
      vscode.window.showInformationMessage(createT(resolveLocale())('hook.installedAuto'));
    },
    shouldOfferTaskTools: () => shouldOfferTaskTools(
      core.taskToolsFlagState(),
      context.globalState.get<boolean>('taskToolsPromptDismissed') === true,
    ),
    promptTaskTools,
  });
  context.subscriptions.push({ dispose: stopNotifyTimer });
  observeSession();
}

// Abre o transcript do agente no editor, com a linha da mensagem selecionada.
// A resolução do alvo (agent principal vs sub-agent, validação do id, cwd da
// sessão via bridge) já aconteceu no core; aqui só resta abrir o editor.
async function openTodoSource(target: { filePath: string; line: number } | null): Promise<void> {
  if (!target) {
    const t = createT(resolveLocale());
    void vscode.window.showWarningMessage(t('todo.sourceMissing'));
    return;
  }
  const pos = new vscode.Position(target.line, 0);
  await vscode.window.showTextDocument(vscode.Uri.file(target.filePath), {
    selection: new vscode.Range(pos, pos),
    preview: true,
  });
}

async function pickTheme(push: (theme: UiThemeId) => void): Promise<void> {
  const t = createT(resolveLocale());
  const cfg = vscode.workspace.getConfiguration('claudeTodos');
  const saved = readUiTheme();
  type Item = vscode.QuickPickItem & { id: UiThemeId };
  const qp = vscode.window.createQuickPick<Item>();
  qp.placeholder = t('theme.pick.placeholder');
  qp.title = t('theme.hcNote');
  qp.items = UI_THEME_IDS.map((id) => ({
    id,
    label: t(THEME_I18N[id].name),
    description: id === saved ? t('theme.current') : undefined,
    detail: t(THEME_I18N[id].desc),
  }));
  qp.activeItems = qp.items.filter((i) => i.id === saved);
  let accepted = false;
  // Previa ao vivo: so o painel muda; a setting so e gravada no accept.
  qp.onDidChangeActive(([item]) => { if (item) push(item.id); });
  qp.onDidAccept(async () => {
    accepted = true;
    const selected = qp.selectedItems[0]?.id;
    qp.hide();
    await acceptTheme({
      selected,
      saved,
      write: (id) => cfg.update('theme', id, vscode.ConfigurationTarget.Global),
      read: readUiTheme,
      push,
      onError: (err) => { void vscode.window.showErrorMessage(t('theme.saveFailed', { error: String(err) })); },
    });
  });
  qp.onDidHide(() => {
    if (!accepted) push(saved);
    qp.dispose();
  });
  qp.show();
}

export function deactivate(): void {}

function resolveClaudeDir(): string {
  return resolveClaudeDirFrom({
    override: vscode.workspace.getConfiguration('claudeTodos').get<string>('claudeDir'),
    claudeCodeEnv: vscode.workspace.getConfiguration('claudeCode').get('environmentVariables'),
    env: process.env,
    home: os.homedir(),
  });
}

// Copies the bundled hook script to a stable location under ~/.claude so that
// VSCode extension updates (which delete the previous versioned directory) do
// not invalidate the hook command registered in settings.json. Returns the
// stable path to register.
function ensureStableHookScript(context: vscode.ExtensionContext, claudeDir: string): string {
  const sourcePath = vscode.Uri.joinPath(context.extensionUri, 'dist', 'hooks', 'sessionStart.js').fsPath;
  const targetDir = path.join(claudeDir, '.vscode-todos-bridge');
  const targetPath = path.join(targetDir, 'hook.js');
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
  } catch {
    // If the copy fails (permissions, etc.), fall back to the source path —
    // the hook will still work for the current install, only future updates
    // would leave orphans. The cleanup sweep mitigates that.
    return sourcePath;
  }
  return targetPath;
}

async function maybePromptInstallHook(
  context: vscode.ExtensionContext,
  installer: HookInstaller,
  command: string,
): Promise<HookPromptOutcome> {
  const autoPrompt = vscode.workspace.getConfiguration('claudeTodos').get<boolean>('autoInstallHook', true);
  if (!autoPrompt) return 'not-needed';
  try {
    if (installer.areAllInstalled(HOOK_EVENTS, command)) return 'not-needed';
  } catch {
    return 'not-needed'; // settings.json inválido: não dá para saber; o comando manual mostra o erro
  }
  if (context.globalState.get<boolean>('hookPromptDismissed')) return 'not-needed';

  const t = createT(resolveLocale());
  const choice = await vscode.window.showInformationMessage(
    t('hook.promptMessage'),
    t('hook.install'),
    t('hook.notNow'),
    t('hook.dontAskAgain'),
  );

  if (choice === t('hook.install')) {
    try {
      installer.installAll(HOOK_EVENTS, command);
      return 'installed';
    } catch (err) {
      vscode.window.showErrorMessage(t('hook.installFailed', { error: String(err) }));
      return 'install-failed';
    }
  }
  if (choice === t('hook.dontAskAgain')) {
    await context.globalState.update('hookPromptDismissed', true);
    return 'dismissed';
  }
  return 'not-now'; // "Agora não" ou notificação fechada no X
}

async function promptInstallHook(
  installer: HookInstaller,
  command: string,
): Promise<void> {
  const t = createT(resolveLocale());
  try {
    installer.installAll(HOOK_EVENTS, command);
    vscode.window.showInformationMessage(t('hook.installedManual'));
  } catch (err) {
    vscode.window.showErrorMessage(t('hook.installFailed', { error: String(err) }));
  }
}
