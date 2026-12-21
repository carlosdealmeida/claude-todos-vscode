import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { UI_THEME_IDS } from '../../src/themes';

const THEMES = path.join(__dirname, '..', '..', 'src', 'webview', 'themes');
const read = (f: string) => fs.readFileSync(path.join(THEMES, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function block(css: string, selector: string): Record<string, string> {
  const esc = selector.replace(/[[\]().*+?^$|\\]/g, '\\$&');
  const body = new RegExp(`${esc}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  if (!body) throw new Error(`bloco ${selector} nao encontrado`);
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

describe('index.css', () => {
  const index = read('index.css');
  it('importa o arquivo de cada tema registrado (o Classico e o tokens.css)', () => {
    for (const id of UI_THEME_IDS) {
      expect(index, id).toContain(`@import './${id === 'classic' ? 'tokens' : id}.css';`);
    }
  });
  it('o alto contraste vem por ultimo, para valer sobre qualquer tema', () => {
    const imports = [...index.matchAll(/@import '([^']+)'/g)].map((m) => m[1]);
    expect(imports[imports.length - 1]).toBe('./contrast.css');
  });
});

describe('alto contraste', () => {
  const t = block(read('contrast.css'), ':root[data-ct-mode="hc"]');
  it('bordas na cor de contraste do tema do editor', () => {
    expect(t['ct-border']).toMatch(/^var\(--vscode-contrastBorder\b/);
  });
  it('nada de fundo tingido: hover, trilho, cabecalho e codigo transparentes', () => {
    for (const k of ['ct-hover', 'ct-track', 'ct-header-bg', 'ct-code-bg']) expect(t[k], k).toBe('transparent');
  });
  it('nenhuma regra de alto contraste baixa a opacidade do texto', () => {
    const opacities = [...read('contrast.css').matchAll(/opacity\s*:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    expect(opacities.length).toBeGreaterThan(0);
    expect(opacities.every((o) => o === 1)).toBe(true);
  });
});

describe('newlook', () => {
  const css = read('newlook.css');
  const t = block(css, ':root[data-ct-theme="newlook"]');
  it('linhas e fundos saem do texto do editor (color-mix com transparente)', () => {
    for (const [k, pct] of [['ct-nl-hairline', 11], ['ct-nl-hairline-strong', 19], ['ct-nl-fill', 8], ['ct-nl-fill-hover', 14]] as const) {
      expect(t[k], k).toBe(`color-mix(in srgb, var(--ct-nl-fg) ${pct}%, transparent)`);
    }
    expect(t['ct-nl-fg']).toBe('var(--vscode-foreground)');
  });
  it('a unica cor fixa e o laranja da marca no agente ativo', () => {
    const fixed = Object.entries(t).filter(([, v]) => /#[0-9a-f]{3,8}\b/i.test(v));
    expect(fixed).toEqual([['ct-agent-active', '#d97757']]);
  });
  it('nao usa cor relativa (oklab/oklch from), que o JCEF antigo nao entende', () => {
    expect(css).not.toMatch(/ok(lab|lch)\(\s*from/);
  });
});
