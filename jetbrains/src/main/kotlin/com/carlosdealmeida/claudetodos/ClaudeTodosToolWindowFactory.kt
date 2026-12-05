package com.carlosdealmeida.claudetodos

import com.intellij.ide.ui.LafManagerListener
import com.intellij.notification.NotificationType
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.components.JBLabel
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.JBCefApp
import com.intellij.util.concurrency.AppExecutorUtil
import com.intellij.util.ui.JBUI
import java.util.Locale
import java.util.concurrent.atomic.AtomicReference
import javax.swing.JPanel
import javax.swing.SwingUtilities

private const val SIDECAR_DEAD_MSG = """{"type":"error","message":"sidecar terminated"}"""

// DumbAware: o painel não depende de índices do IDE (é uma webview lendo
// ~/.claude) — renderiza normalmente durante a indexação do projeto.
class ClaudeTodosToolWindowFactory : ToolWindowFactory, DumbAware {
    private val log = Logger.getInstance(ClaudeTodosToolWindowFactory::class.java)

    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val factory = ContentFactory.getInstance()

        if (!JBCefApp.isSupported()) {
            toolWindow.contentManager.addContent(
                factory.createContent(message("Este IDE não suporta JCEF — painel indisponível."), "", false),
            )
            return
        }
        val node = NodeLocator.find(com.intellij.util.EnvironmentUtil.getValue("PATH"))
        if (node == null) {
            toolWindow.contentManager.addContent(
                factory.createContent(
                    message("Node.js não encontrado no PATH. Instale em nodejs.org e reinicie o IDE."), "", false,
                ),
            )
            return
        }

        val panel = WebviewPanel(toolWindow.disposable)
        val sidecar = SidecarProcess(node, project)
        com.intellij.openapi.util.Disposer.register(toolWindow.disposable, sidecar)

        val locale = ideLocale()
        val bridge = NotificationBridge(project, locale, activatePanel = {
            SwingUtilities.invokeLater { toolWindow.activate(null) }
        })

        lateinit var router: MessageRouter
        val host = object : RouterHost {
            override fun openFile(path: String, line: Int) {
                SwingUtilities.invokeLater {
                    val vf = com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByPath(path)
                    if (vf == null) { bridge.warn("todo.sourceMissing"); return@invokeLater }
                    // navigate(true) abre o editor, põe o cursor na linha e pega o foco, como o
                    // openTextEditor, que é obsoleto na 2026.3 (issue #32).
                    com.intellij.openapi.fileEditor.OpenFileDescriptor(project, vf, line, 0).navigate(true)
                }
            }
            override fun pickSession(sessions: List<SessionItem>, onPick: (String?) -> Unit) {
                SwingUtilities.invokeLater {
                    val labels = mutableListOf(NotifyMessages.get(locale, "picker.auto"))
                    val ids = mutableListOf<String?>(null)
                    val now = System.currentTimeMillis()
                    for (s in sessions) {
                        // Título fallback ("Session · <id8>") já contém o shortId — não repetir.
                        val shortId = s.sessionId.take(8)
                        val idPart = if (s.title.contains(shortId)) "" else " · $shortId"
                        // Mesma regra da paridade VS Code: marca com "● " + rótulo localizado
                        // as sessões cujo processo do Claude Code ainda está vivo.
                        val aliveMarker = if (s.alive) "● ${NotifyMessages.get(locale, "picker.alive")} · " else ""
                        labels += "$aliveMarker${s.title}$idPart · ${relativeTime(now, s.updatedAt, locale)}"
                        ids += s.sessionId
                    }
                    com.intellij.openapi.ui.popup.JBPopupFactory.getInstance()
                        .createPopupChooserBuilder(labels)
                        .setTitle("Claude Todos")
                        .setItemChosenCallback { chosen -> onPick(ids[labels.indexOf(chosen)]) }
                        .createPopup()
                        .showCenteredInCurrentWindow(project)
                }
            }
            override fun onNotification(kinds: List<String>, awaitingInput: String?, title: String?) {
                SwingUtilities.invokeLater { bridge.toast(kinds, awaitingInput, title) }
            }
            override fun activatePanel() { SwingUtilities.invokeLater { toolWindow.activate(null) } }
            override fun warn(messageKey: String) { SwingUtilities.invokeLater { bridge.warn(messageKey) } }

            private val settingsPath = HookSetup.settingsPath()
            private fun withPath(args: Map<String, String>) =
                if (args["path"].isNullOrEmpty()) args + ("path" to settingsPath) else args

            override fun confirm(messageKey: String, okKey: String, onOk: () -> Unit) {
                SwingUtilities.invokeLater {
                    val answer = com.intellij.openapi.ui.Messages.showYesNoDialog(
                        project,
                        NotifyMessages.get(locale, messageKey, "path" to settingsPath),
                        "Claude Todos",
                        NotifyMessages.get(locale, okKey),
                        NotifyMessages.get(locale, "taskTools.cancel"),
                        com.intellij.openapi.ui.Messages.getQuestionIcon(),
                    )
                    if (answer == com.intellij.openapi.ui.Messages.YES) onOk()
                }
            }
            override fun info(messageKey: String, args: Map<String, String>) {
                SwingUtilities.invokeLater { bridge.notify(messageKey, withPath(args), NotificationType.INFORMATION) }
            }
            override fun error(messageKey: String, args: Map<String, String>) {
                SwingUtilities.invokeLater { bridge.notify(messageKey, withPath(args), NotificationType.ERROR) }
            }
        }
        router = MessageRouter(
            sendToSidecar = sidecar::send,
            sendToWebview = { json -> SwingUtilities.invokeLater { panel.post(json) } },
            locale = locale,
            host = host,
            theme = { ThemeChoice.load() },
        )

        val themeAction = object : com.intellij.openapi.project.DumbAwareAction(
            NotifyMessages.get(locale, "theme.action"), null, com.intellij.icons.AllIcons.Actions.Colors,
        ) {
            override fun actionPerformed(e: com.intellij.openapi.actionSystem.AnActionEvent) {
                val current = ThemeChoice.load()
                val labels = ThemeChoice.IDS.map { id ->
                    (if (id == current) "● " else "   ") + NotifyMessages.get(locale, "theme.$id")
                }
                com.intellij.openapi.ui.popup.JBPopupFactory.getInstance()
                    .createPopupChooserBuilder(labels)
                    .setItemChosenCallback { label -> ThemeChoice.save(ThemeChoice.IDS[labels.indexOf(label)]) }
                    .createPopup()
                    .showInBestPositionFor(e.dataContext)
            }
        }
        toolWindow.setTitleActions(listOf(themeAction))

        val observeTimer = javax.swing.Timer(10_000) { router.observe() }.apply { start() }
        com.intellij.openapi.util.Disposer.register(toolWindow.disposable) { observeTimer.stop() }

        // Conclusao do clique em Instalar (libera a fila de convites). Se o sidecar morrer antes
        // de responder, onDead libera, senao nenhum convite sairia mais nesta sessao.
        val pendingInstallFinish = AtomicReference<(() -> Unit)?>(null)

        panel.load(onMessage = router::onWebviewMessage)
        // Desvio autorizado (review da Task 6): start() pode lançar de forma síncrona se o
        // spawn do processo falhar (ex.: node removido do PATH entre o find() e o start()).
        // Cobrimos com o mesmo erro do onDead, em vez de deixar a exceção subir e quebrar
        // a criação do tool window.
        // start() faz IO síncrono (extração do bundle + spawn do processo) — despachado fora
        // da EDT para não travar a UI na criação do tool window.
        AppExecutorUtil.getAppExecutorService().execute {
            runCatching {
                sidecar.start(
                    onEvent = router::onSidecarEvent,
                    onDead = {
                        SwingUtilities.invokeLater {
                            panel.post(SIDECAR_DEAD_MSG)
                            pendingInstallFinish.getAndSet(null)?.invoke()
                        }
                    },
                )
            }.onFailure { e ->
                log.warn("claude-todos: falha ao iniciar sidecar", e)
                SwingUtilities.invokeLater {
                    panel.post(SIDECAR_DEAD_MSG)
                }
            }

            // runCatching próprio, separado do start(): uma falha aqui (cópia do hook
            // travada no Windows, ~/.claude read-only) não é uma falha do sidecar — não
            // deve postar SIDECAR_DEAD_MSG (o painel mostraria "sidecar terminated" falso
            // com o sidecar rodando normalmente). Só loga; o prompt de hook fica perdido
            // nessa sessão, aceitável.
            runCatching {
                val hookPath = HookSetup.ensureHookScript()
                router.requestHookStatus(hookPath) { installed ->
                    if (!installed) SwingUtilities.invokeLater {
                        project.service<ClaudeTodosPrompts>().queue.enqueue { done ->
                            bridge.promptHookInstall(onInstall = { finish ->
                                pendingInstallFinish.set(finish)
                                router.installHook(hookPath) { ok ->
                                    // Lido aqui, fora da EDT: a flag e a dispensa decidem se o
                                    // convite da flag vem em seguida e ocupa o lugar da confirmacao.
                                    val offer = ok && TaskToolsPrompt.offerNow(project)
                                    SwingUtilities.invokeLater {
                                        val release = pendingInstallFinish.getAndSet(null) ?: return@invokeLater
                                        try {
                                            if (project.isDisposed) return@invokeLater
                                            if (!ok) {
                                                bridge.hookInstallFailed("install failed")
                                                return@invokeLater
                                            }
                                            when (project.service<ClaudeTodosPrompts>().taskTools.onHookInstalled(offer)) {
                                                HookFollowUp.CONFIRM -> bridge.confirmHookInstalled()
                                                // Enfileira antes de liberar: e o proximo da fila.
                                                HookFollowUp.ENQUEUE_PROMPT -> TaskToolsPrompt.enqueue(project, bridge, locale)
                                                HookFollowUp.PROMPT_ALREADY_QUEUED -> Unit
                                            }
                                        } finally {
                                            release()
                                        }
                                    }
                                }
                            }, onDone = done)
                        }
                    }
                }
            }.onFailure { e ->
                log.warn("claude-todos: falha ao preparar hook", e)
            }
        }

        ApplicationManager.getApplication().messageBus.connect(toolWindow.disposable)
            .subscribe(LafManagerListener.TOPIC, LafManagerListener {
                SwingUtilities.invokeLater { panel.updateThemeVars() }
            })
        ApplicationManager.getApplication().messageBus.connect(toolWindow.disposable)
            .subscribe(ThemeChoiceListener.TOPIC, ThemeChoiceListener { id -> router.pushAppearance(id) })
        project.messageBus.connect(toolWindow.disposable)
            .subscribe(TaskToolsListener.TOPIC, TaskToolsListener { router.requestSnapshot() })

        toolWindow.contentManager.addContent(factory.createContent(panel.component, "", false))
    }

    private fun message(text: String): JPanel = JPanel().apply {
        add(JBLabel(text).apply { border = JBUI.Borders.empty(16) })
    }

    private fun ideLocale(): String = LocaleResolver.resolve(Locale.getDefault())
}
