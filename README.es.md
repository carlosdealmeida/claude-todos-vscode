# Claude Todos para VSCode y JetBrains

[Português](README.md) · [English](README.en.md) · **Español** · [简体中文](README.zh-cn.md) · [繁體中文](README.zh-tw.md)

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/CarlosJunior1992.claude-todos.svg?label=VS%20Code%20Marketplace&color=007ACC&style=flat)](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos)
[![Open VSX](https://img.shields.io/open-vsx/v/CarlosJunior1992/claude-todos?label=Open%20VSX&color=c160ef)](https://open-vsx.org/extension/CarlosJunior1992/claude-todos)
[![JetBrains Marketplace](https://img.shields.io/jetbrains/plugin/v/33074-claude-todos?label=JetBrains%20Marketplace&color=fe2857)](https://plugins.jetbrains.com/plugin/33074-claude-todos)
[![CI](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/carlosdealmeida/claude-todos-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**La lista de tareas de tus agentes Claude Code, en vivo** — con árbol de agentes, tiempos, tokens y caché, acotada al workspace abierto en la ventana actual de VSCode. Todo 100% local: dos ventanas en proyectos distintos nunca ven los datos de la otra.

![Panel Claude Todos: agente principal y sub-agentes con las tareas avanzando de pending → in_progress → completed en vivo, con tiempos por tarea](screenshots/claude-todos-demo.gif)

> ⚠️ **¿Usas Claude Code 2.1.233 o más reciente?** En los modelos nuevos, las herramientas de tareas (`TodoWrite`, `TaskCreate`) vienen **desactivadas por defecto** y la lista de este panel queda vacía hasta que las reactives — mira [Instalación](#instalación). La extensión ofrece activarlas con un clic al instalarse y muestra una franja en el panel mientras estén desactivadas.

## Qué obtienes

- **Tareas en tiempo real** — cada ítem transiciona `pending → in_progress → completed` conforme el agente trabaja; hacer clic en una tarea abre el transcript en la línea de su último cambio de estado. Si el orquestador deja de actualizar su lista mientras los subagentes siguen corriendo, el panel señala el desfase. Al pasar el mouse sobre una tarea aparece cuándo se creó, empezó y terminó.
- **Árbol de agentes en vivo ("mission control")** — main → subagentes → agentes anidados, con badge de tipo (Explore, Plan, general-purpose…), estado y tokens por agente. Cada subagente en ejecución muestra su última actividad, con una alerta tras 10 minutos sin escribir en su transcript. Cada agente muestra los shells que dejó corriendo en segundo plano, con la lista al pasar el mouse: cuánto tiempo lleva cada uno y cuándo escribió salida por última vez.
- **Tiempos por tarea** — duración de cada tarea completada, cronómetro en vivo de la tarea en curso y una estimación (etiquetada) del resto.
- **Tokens, contexto y caché** — tabla por modelo o por agente, indicador de la ventana de contexto con semáforo y eficiencia de caché (reutilizado × creado × nuevo).
- **Dashboard "Últimos 7 días"** — uso agregado del proyecto, por modelo y por tipo de agente.
- **Notificaciones** — un toast cuando la sesión queda inactiva esperándote, o cuando todas las tareas se completan (solo con la ventana sin foco).
- **Preguntas pendientes** — una franja en la parte superior del panel lista lo que la sesión está esperando (una pregunta del agente o un plan a la espera de aprobación), sin importar el foco de la ventana; hacer clic lleva a esa línea del transcript.
- **Sesiones en vivo y nombres reales** — el selector de sesión marca con "● en vivo" las sesiones cuyo proceso de Claude Code sigue en ejecución, y el modo automático prioriza una sesión en vivo; los nombres definidos con `/session-name` se muestran en lugar del título derivado.
- **UI en 5 idiomas** — en, pt-br, es, zh-cn y zh-tw; sigue el idioma de VS Code, con override por setting.

## Cómo funciona

![Panel Claude Todos actualizándose en vivo durante una sesión de Claude Code](screenshots/panel-live-during-smoke-test.png)

El panel **Claude Todos** (en la Barra de Actividad, a la izquierda) lee los transcripts que el propio Claude Code ya escribe en disco — sin proxy, sin API — y refleja todo en tiempo real conforme el agente trabaja. En cada actualización lee solo lo que creció cada transcript, así que las sesiones con cientos de sub-agents y los transcripts de más de 512 MB no pesan.

No importa **dónde** se esté ejecutando `claude`: puede ser el terminal integrado de VSCode, cualquier terminal externo (Windows Terminal, iTerm, gnome-terminal) o la CLI de Claude Code en otra ventana. Mientras el directorio de trabajo de la sesión coincida con el workspace abierto en VSCode, el panel lo refleja.

Las tareas vienen de las llamadas `TodoWrite` y `TaskCreate` que el agente escribe en el transcript. El árbol de agentes, los tokens, el contexto, las notificaciones y las preguntas pendientes vienen del resto del transcript y no dependen de ellas.

## Instalación

| Editor | Dónde |
|---|---|
| VS Code | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=CarlosJunior1992.claude-todos) |
| Cursor · Windsurf · VSCodium | [Open VSX](https://open-vsx.org/extension/CarlosJunior1992/claude-todos) |
| IntelliJ IDEA · PyCharm · WebStorm · Rider · … (2024.2+) | [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/33074-claude-todos) |
| Cualquiera (offline) | `.vsix` (VS Code) / `.zip` (JetBrains) — [GitHub Release](https://github.com/carlosdealmeida/claude-todos-vscode/releases) |

> **Plugin de JetBrains:** el mismo panel funciona dentro de los IDEs de JetBrains —
> mismo árbol de agentes, tiempos, tokens y panel de uso, con toasts nativos, clic en la
> tarea para abrir el transcript y selector de sesión. Requiere **Node.js en el PATH**
> (quien usa Claude Code ya lo tiene). El hook es compartido: instalarlo desde un IDE
> también cubre el otro.

1. Instala la extensión (tabla de arriba). La guía **"Empieza con Claude Todos"** aparece en la página *Welcome/Get Started* del editor y acompaña los pasos de abajo.
2. En el primer arranque, acepta el aviso para instalar los hooks en `~/.claude/settings.json` — la extensión agrega dos: `SessionStart` y `UserPromptSubmit`. Los hooks existentes se conservan.
3. Abre una carpeta y ejecuta `claude` en cualquier terminal. La vista **Claude Todos** (Barra de Actividad) se llena en cuanto la sesión tiene actividad.

**Las sesiones que ya estaban en ejecución** cuando instalaste los hooks se detectan en el siguiente mensaje que les envíes (para eso sirve `UserPromptSubmit`). Las sesiones nuevas se rastrean de inmediato.

### Reactiva las herramientas de tareas (Claude Code 2.1.233 o más reciente)

Desde la versión **2.1.233** (14/08/2026), Claude Code desactiva por defecto las herramientas de lista de tareas — `TodoWrite`, `TaskCreate`, `TaskUpdate`, `TaskList` y `TaskGet` — cuando el modelo es Opus 4.8, Sonnet 5, Fable 5, Mythos 5 o más nuevo. Es una decisión de Anthropic: está en el [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) y fue confirmada como intencional en [#86929](https://github.com/anthropics/claude-code/issues/86929); la issue que sigue el tema es [#80015](https://github.com/anthropics/claude-code/issues/80015). Sin esas herramientas el agente no registra tareas en el transcript y la lista de este panel queda vacía. El árbol de agentes, los tokens, el contexto, la caché, las notificaciones y las preguntas pendientes siguen funcionando.

Para reactivarlas, agrega la variable `CLAUDE_CODE_ENABLE_TODO_TOOLS` a `~/.claude/settings.json`. Si la clave `env` ya existe, agrega la línea dentro de ella:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"
  }
}
```

La clave `env` de `settings.json` se aplica a toda sesión de Claude Code, en cualquier modelo y superficie (terminal, extensión oficial de VS Code). Reinicia las sesiones abiertas: el conjunto de herramientas se define cuando la sesión empieza. Si Claude responde que "no tiene TaskCreate ni TodoWrite", este es el motivo. La extensión no cambia esta configuración por ti.

## Comandos

| Comando | Atajo predeterminado |
|---|---|
| Claude Todos: Open in Editor | `Ctrl+Alt+T` / `Cmd+Alt+T` |
| Claude Todos: Choose Session | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| Claude Todos: Refresh | — |
| Claude Todos: Install Session Hook | — |
| Claude Todos: Choose Theme | — |

## Configuración

| Ajuste | Predeterminado | Efecto |
|---|---|---|
| `claudeTodos.claudeDir` | `""` (detección automática vía `os.homedir()`) | Sobrescribe la ubicación de `~/.claude`. |
| `claudeTodos.autoInstallHook` | `true` | Muestra el aviso de primer arranque pidiendo instalar los hooks. |
| `claudeTodos.language` | `auto` | Idioma de la UI del panel (`auto` \| `en` \| `pt-br` \| `es` \| `zh-cn` \| `zh-tw`). |
| `claudeTodos.theme` | `classic` | Tema del panel (`classic` \| `papel` \| `painel` \| `terminal` \| `mission` \| `newlook`). En alto contraste siempre usa Clásico. |
| `claudeTodos.notifications` | `true` | Toast cuando la sesión queda inactiva o completa todas las tareas (ventana sin foco). |
| `claudeTodos.activeFolder` | `""` | Multi-root: carpeta del workspace a seguir; vacío = seguir la sesión más activa. |

### Temas

El panel tiene seis temas, cada uno en claro y oscuro, según tu editor:

- **Clásico** (predeterminado): sigue el tema del editor, como siempre.
- **Papel**: tranquilo y espaciado, con un solo color de acento.
- **Panel**: el azul de tu editor por función, sólido para el consumo y vivo para lo que se está ejecutando, con una franja de anillos de agentes. Al hacer clic en un anillo se abre la tarjeta del agente.
- **Terminal**: monoespaciado, con estado en texto y barras ASCII.
- **Mission Control**: denso, con indicadores arriba y agentes en filas con luces de estado.
- **NewLook**: como el nuevo aspecto de Claude Code, con líneas y fondos tomados del texto del editor, tarjetas ligeramente elevadas y etiquetas neutras.

En VS Code, ejecuta `Claude Todos: Choose Theme` para ver la vista previa en vivo (Esc cancela) o usa el ajuste `claudeTodos.theme`. En JetBrains, usa el botón Tema… en el título del panel. En alto contraste el panel siempre usa Clásico, con bordes en el color de contraste del editor, contornos en lugar de fondos de color y texto sin transparencia.

<img src="screenshots/theme-classic-dark.png" width="320" alt="Tema Clásico, oscuro"> <img src="screenshots/theme-classic-light.png" width="320" alt="Tema Clásico, claro">

<img src="screenshots/theme-papel-dark.png" width="320" alt="Panel con el tema Papel, oscuro"> <img src="screenshots/theme-papel-light.png" width="320" alt="Panel con el tema Papel, claro">

<img src="screenshots/theme-painel-dark.png" width="320" alt="Tema Panel, oscuro"> <img src="screenshots/theme-painel-light.png" width="320" alt="Tema Panel, claro">

<img src="screenshots/theme-terminal-dark.png" width="320" alt="Tema Terminal, oscuro"> <img src="screenshots/theme-terminal-light.png" width="320" alt="Tema Terminal, claro">

<img src="screenshots/theme-mission-dark.png" width="320" alt="Tema Mission Control, oscuro"> <img src="screenshots/theme-mission-light.png" width="320" alt="Tema Mission Control, claro">

<img src="screenshots/theme-newlook-dark.png" width="320" alt="Tema NewLook, oscuro"> <img src="screenshots/theme-newlook-light.png" width="320" alt="Tema NewLook, claro">

## Privacidad y flujo de datos

Esta extensión es **totalmente local**. No se envía nada a ningún servidor.

| Archivo | Cómo se accede | Por qué |
|---|---|---|
| `~/.claude/settings.json` | Lectura + escritura (solo con tu permiso) | Agrega dos comandos de hook en `hooks.SessionStart` y `hooks.UserPromptSubmit`; cuando haces clic en **Activar herramientas de tareas**, la clave `env.CLAUDE_CODE_ENABLE_TODO_TOOLS`; y, cuando activas los **Datos exactos**, la carpeta del mod en `env.CLAUDE_CODE_PLUGIN_DIRS`. Los demás hooks y ajustes se conservan; un archivo inválido nunca se sobrescribe. |
| `~/.claude/.vscode-todos-bridge/sessions.json` | Escrito por el script de hook incluido | Registra `{cwd, sessionId, terminalPid, startedAt}` para que la extensión sepa qué sesión de Claude pertenece a qué ventana de VSCode. Limitado a 200 entradas. |
| `~/.claude/.vscode-todos-bridge/mod/` | Escrito por la extensión (solo con tu permiso) | Copia del mod `todos-panel-bridge` de Claude Code y la fecha de activación. Se borra cuando desactivas los Datos exactos. |
| `~/.claude/.vscode-todos-bridge/live/<sessionId>.json` | Escrito por el mod, dentro de Claude Code | Por sesión: ventana de contexto, límites de uso de 5 h y 7 días, fin del último turno y el estado de cada subagente, en ejecución o terminado, con la hora de su último evento (tipo, descripción, modelo). Sin costo ni contenido de mensajes. Los archivos con más de 30 días se borran. |
| `~/.claude/projects/{cwd-encoded}/…` | Solo lectura | Transcripts de la sesión y de los subagentes (`.jsonl` + `.meta.json`) escritos por el propio Claude Code — la fuente de tareas, árbol, tiempos y tokens. |
| `~/.claude/todos/` | No se toca | Ubicación heredada de Claude Code 1.x. Se ignora. |

La extensión nunca modifica tus transcripts. Solo borra lo que ella misma creó: la copia del mod, cuando desactivas los Datos exactos, y los archivos del puente con más de 30 días.

## Requisitos

- VSCode 1.85 o más reciente
- Claude Code 2.x (cualquier versión que escriba transcripts en `~/.claude/projects/`). A partir de la **2.1.233**, con modelos nuevos, la lista de tareas exige `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` — mira [Instalación](#instalación).
- Node.js 20+ en el `PATH` (el script de hook es un pequeño programa Node)

## Compilar desde el código fuente

```bash
git clone <repo-url>
cd claude-todos-vscode
npm install
npm test         # vitest
npm run build    # esbuild para la extensión + hook, vite para el webview Svelte
npx vsce package # genera claude-todos-<versión>.vsix
```

Para ejecutar la extensión en un host de desarrollo: abre la carpeta en VSCode y pulsa F5 (usa `.vscode/launch.json`).

## Limitaciones conocidas

- El script de hook debe ser alcanzable desde la ruta guardada en `~/.claude/settings.json`. Si borras la extensión manualmente sin desinstalarla, esos comandos de hook quedan como no-ops — elimínalos a mano o reinstala y usa `Claude Todos: Install Session Hook` de nuevo.
- Si las herramientas de tareas de Claude Code están desactivadas (lo predeterminado desde la 2.1.233 en los modelos nuevos), la lista queda vacía y el panel muestra "Sesión activa — esperando tareas" aunque el agente esté trabajando. El resto del panel no depende de ellas. Cómo reactivarlas: [Instalación](#instalación).
- Los **Datos exactos** dependen de los Mods de Claude Code, en acceso anticipado. Si el pie del bloque de uso dice que el puente no respondió, los Mods pueden estar desactivados en tu cuenta, o un `CLAUDE_CODE_PLUGIN_DIRS` definido en el entorno puede prevalecer sobre el de `settings.json`; el panel sigue con sus estimaciones. Desinstalar la extensión no quita la carpeta del mod ni la entrada en `settings.json`: ejecuta antes `Claude Todos: Disable exact data from Claude Code` o quita ambas a mano.

## Contribuir

Consulta [CONTRIBUTING.es.md](CONTRIBUTING.es.md) para el checklist de smoke-test y el plan de pruebas manuales.

## Licencia

[MIT](LICENSE)
