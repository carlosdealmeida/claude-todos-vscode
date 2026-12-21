// Harness de screenshots: monta a webview REAL com uma bridge de fixture.
// Parametros pela URL: ?mode=dark|light|hc&theme=<id>&case=<caso>
// A bridge responde ao `ready` com locale, appearance (quando o host ja
// suporta) e o snapshot do caso.
import script from '../../site/src/demo/scripts/smoke-test.json';
// Mesma ordem do site (LandingLayout.astro): app.css antes de theme.css.
import '../../src/webview/app.css';
import '../../site/src/demo/theme.css';
import type { WebviewBridge } from '../../src/webview/bridge';
import type { ExtensionMessage } from '../../src/types';
import { LEAK_SENTINEL, caseSnapshot, manyTasksSnapshot, narrowSnapshot, noLiveSnapshot, type ShotCase, type ShotScript } from './cases';

const params = new URLSearchParams(location.search);
const rawMode = params.get('mode');
const mode = rawMode === 'light' || rawMode === 'hc' ? rawMode : 'dark';
const theme = params.get('theme') ?? 'classic';
const shotCase = (params.get('case') ?? 'live') as ShotCase;
const shot = script as unknown as ShotScript;
// Casos só das checagens de comportamento, fora das imagens. Switch com chamadas
// diretas, e não tabela: o caso vem da URL, e chamar o que uma tabela devolve para
// ele é o que o CodeQL aponta (js/unvalidated-dynamic-method-call). Num objeto,
// `?case=constructor` chama o que vem do protótipo; num Map, o get devolve undefined.
function checkOnlySnapshot(c: string, s: ShotScript) {
  switch (c) {
    case 'narrow':
      return narrowSnapshot(s);
    case 'many':
      return manyTasksSnapshot(s);
    case 'nolive':
      return noLiveSnapshot(s);
    default:
      return undefined;
  }
}

// Simula os dois sinais de modo: a classe que o VS Code poe no body e o
// data-theme que o theme.css do site usa para trocar as --vscode-*.
// hc: o tema Dark High Contrast do VS Code, por cima das variaveis do escuro.
document.documentElement.dataset.theme = mode === 'light' ? 'light' : 'dark';
document.body.classList.add(mode === 'light' ? 'vscode-light' : mode === 'hc' ? 'vscode-high-contrast' : 'vscode-dark');
if (mode === 'hc') {
  const hc = document.createElement('style');
  hc.textContent = `:root[data-theme] {
    --vscode-foreground: #ffffff; --vscode-descriptionForeground: #ffffffb3;
    --vscode-contrastBorder: #6fc3df; --vscode-contrastActiveBorder: #f38518;
    --vscode-focusBorder: #f38518; --vscode-panel-border: #6fc3df;
    --vscode-list-hoverBackground: transparent; --vscode-sideBarSectionHeader-background: transparent;
    --vscode-textBlockQuote-background: transparent; --vscode-textLink-foreground: #21a6ff;
    --vscode-button-background: #000000; --vscode-button-foreground: #ffffff;
    --vscode-button-hoverBackground: #000000; --vscode-button-border: #6fc3df;
    --vscode-badge-background: #000000; --vscode-badge-foreground: #ffffff;
    --vscode-errorForeground: #f48771; --vscode-charts-blue: #3794ff; --vscode-charts-green: #89d185;
    --vscode-charts-yellow: #ffd700; --vscode-charts-orange: #f38518; --vscode-charts-red: #f48771;
    --vscode-progressBar-background: #3794ff; --vscode-testing-iconPassed: #89d185;
  }
  html, body { background: #000000; }`;
  document.head.append(hc);
}

// O VS Code injeta uma camada de CSS em toda webview (pre/index.html). Aqui ela
// vai com uma cor-sentinela, que o run.mts procura: fora do Classico, o tema nao
// pode deixar passar a cor do editor. No Classico ela nao entra, porque la a cor
// do editor e o comportamento certo.
if (theme !== 'classic') {
  const layer = document.createElement('style');
  layer.textContent = `@layer vscode-default {
    html { scrollbar-color: ${LEAK_SENTINEL} ${LEAK_SENTINEL}; }
    code { color: ${LEAK_SENTINEL}; }
  }`;
  document.head.prepend(layer);
}

let handler: ((m: ExtensionMessage) => void) | null = null;
const send = (m: ExtensionMessage) => handler?.(m);
const bridge: WebviewBridge = {
  onMessage(h) { handler = h; },
  post(msg) {
    if (msg.type === 'projectUsage') {
      send({ type: 'projectUsage', usage: shot.projectUsage });
      return;
    }
    if (msg.type !== 'ready') return;
    send({ type: 'locale', locale: 'pt-br' });
    send({ type: 'appearance', theme: theme as never });
    if (shotCase === 'error') send({ type: 'error', message: 'sidecar terminated' });
    else send({ type: 'snapshot', snapshot: checkOnlySnapshot(shotCase, shot) ?? caseSnapshot(shotCase, shot) });
  },
};
(window as unknown as { __claudeTodosDemo: WebviewBridge }).__claudeTodosDemo = bridge;

await import('../../src/webview/main');
document.body.dataset.ready = '1';
