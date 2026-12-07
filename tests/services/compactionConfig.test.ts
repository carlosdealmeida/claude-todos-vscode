import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CompactionConfigReader, parseTokenCount } from '../../src/services/compactionConfig';

const WIN = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const PCT = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';
const MODEL = 'claude-opus-5-5';
const MODEL_WINDOW = 1_000_000;
const VERSION = '2.1.337';

describe('parseTokenCount', () => {
  it('aceita números e strings com sufixo', () => {
    expect(parseTokenCount('200k')).toBe(200000);
    expect(parseTokenCount('400K')).toBe(400000);
    expect(parseTokenCount('1M')).toBe(1000000);
    expect(parseTokenCount('1.5m')).toBe(1500000);
    expect(parseTokenCount('400000')).toBe(400000);
    expect(parseTokenCount(400000)).toBe(400000);
  });
  it('rejeita o resto', () => {
    expect(parseTokenCount('abc')).toBeUndefined();
    expect(parseTokenCount(-1)).toBeUndefined();
    expect(parseTokenCount(0)).toBeUndefined();
    expect(parseTokenCount(null)).toBeUndefined();
    expect(parseTokenCount(NaN)).toBeUndefined();
    expect(parseTokenCount('auto')).toBeUndefined();
  });
});

describe('CompactionConfigReader', () => {
  let dir: string;
  let userSettings: string;
  let claudeJson: string;
  let project: string;

  const write = (p: string, v: unknown) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v));
  };
  const projSettings = () => path.join(project, '.claude', 'settings.json');
  const projLocal = () => path.join(project, '.claude', 'settings.local.json');
  const reader = (env: Record<string, string | undefined> = {}) =>
    new CompactionConfigReader(userSettings, claudeJson, env);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compactcfg-'));
    userSettings = path.join(dir, 'user', 'settings.json');
    claudeJson = path.join(dir, '.claude.json');
    project = path.join(dir, 'proj');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sem nenhuma fonte devolve undefined', () => {
    expect(reader().read(project, MODEL, MODEL_WINDOW)).toBeUndefined();
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
  });

  it('lê a janela do env do settings do usuário', () => {
    write(userSettings, { env: { [WIN]: '400k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(400000);
  });

  it('precedência: local do projeto > projeto > usuário > ambiente do processo', () => {
    const r = reader({ [WIN]: '450k' });
    expect(r.read(project, MODEL, MODEL_WINDOW)).toBe(450000);
    write(userSettings, { env: { [WIN]: '400k' } });
    expect(r.read(project, MODEL, MODEL_WINDOW)).toBe(400000);
    write(projSettings(), { env: { [WIN]: '350k' } });
    expect(r.read(project, MODEL, MODEL_WINDOW)).toBe(350000);
    write(projLocal(), { env: { [WIN]: '300k' } });
    expect(r.read(project, MODEL, MODEL_WINDOW)).toBe(300000);
  });

  it('percentual sem janela usa a janela do modelo; com janela, a janela configurada', () => {
    write(userSettings, { env: { [PCT]: '50' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(500000);
    write(userSettings, { env: { [PCT]: '50', [WIN]: '400k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(200000);
  });

  it('percentual fora de 1 a 100 é ignorado', () => {
    for (const bad of ['0', '101', '-5', 'x']) {
      write(userSettings, { env: { [PCT]: bad } });
      expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
    }
    write(userSettings, { env: { [PCT]: '150', [WIN]: '400k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(400000);
  });

  it('janela e percentual vêm de camadas diferentes', () => {
    write(userSettings, { env: { [WIN]: '400k' } });
    write(projSettings(), { env: { [PCT]: '25' } });
    expect(reader().read(project, MODEL, MODEL_WINDOW)).toBe(100000);
  });

  it('autoCompactWindow no topo do settings', () => {
    write(userSettings, { autoCompactWindow: 300000 });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(300000);
  });

  it('modelSettings por modelo substitui o topo no mesmo arquivo; casa sem caixa, [1m] e data', () => {
    write(userSettings, {
      autoCompactWindow: 300000,
      modelSettings: { 'Claude-Opus-5-5': { autoCompactWindow: '500k' } },
    });
    expect(reader().read(null, 'claude-opus-5-5[1m]', MODEL_WINDOW)).toBe(500000);
    expect(reader().read(null, 'claude-opus-5-5-20261001', MODEL_WINDOW)).toBe(500000);
    // outro modelo cai no topo
    expect(reader().read(null, 'claude-sonnet-5', MODEL_WINDOW)).toBe(300000);
  });

  it('"auto" no modelo sem cache não define janela', () => {
    write(userSettings, { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBeUndefined();
  });

  it('"auto" no modelo bloqueia o topo do mesmo arquivo, mas não o env', () => {
    write(userSettings, {
      autoCompactWindow: 300000,
      modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } },
    });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBeUndefined();
    write(userSettings, {
      autoCompactWindow: 300000,
      env: { [WIN]: '350k' },
      modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } },
    });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBe(350000);
  });

  it('"auto" numa camada alta vai ao cache e não deixa valer o autoCompactWindow das camadas abaixo', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    write(userSettings, { autoCompactWindow: 300000 });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBeUndefined();
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(400000);
  });

  it('"auto" não bloqueia o env de nenhuma camada nem o do processo', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    expect(reader({ [WIN]: '450k' }).read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(450000);
    write(userSettings, { env: { [WIN]: '500k' } });
    expect(reader({ [WIN]: '450k' }).read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(500000);
  });

  it('"auto" no topo funciona como o "auto" por modelo', () => {
    write(projSettings(), { autoCompactWindow: 'auto' });
    write(userSettings, { autoCompactWindow: 300000 });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBeUndefined();
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(400000);
  });

  it('"auto" com percentual e sem cache usa a janela do modelo', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    write(userSettings, { autoCompactWindow: 300000, env: { [PCT]: '50' } });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(500000);
  });

  it('o env do settings do usuário vence o modelSettings do projeto', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 300000 } } });
    write(userSettings, { env: { [WIN]: '500k' } });
    expect(reader().read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(500000);
  });

  it('a janela configurada não passa da janela do modelo', () => {
    write(userSettings, { env: { [WIN]: '1M' } });
    expect(reader().read(null, MODEL, 200_000, VERSION)).toBe(200000);
    write(userSettings, { autoCompactWindow: 1_000_000 });
    expect(reader().read(null, MODEL, 200_000, VERSION)).toBe(200000);
    write(userSettings, { env: { [WIN]: '1M', [PCT]: '50' } });
    expect(reader().read(null, MODEL, 200_000, VERSION)).toBe(100000);
  });

  it('janela do env abaixo de 100000 sobe para 100000', () => {
    write(userSettings, { env: { [WIN]: '50k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBe(100000);
    expect(reader({ [WIN]: '50000' }).read(project, MODEL, MODEL_WINDOW, VERSION)).toBe(100000);
  });

  it('modelSettings abaixo de 100000 não é reconhecido', () => {
    write(userSettings, { modelSettings: { [MODEL]: { autoCompactWindow: 50000 } } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
  });

  it('autoCompactWindow como objeto por modelo (fallback)', () => {
    write(userSettings, { autoCompactWindow: { 'claude-opus-5-5': 350000 } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(350000);
  });

  it('autoCompactWindowsCache do .claude.json só vale sem settings', () => {
    write(claudeJson, { autoCompactWindowsCache: { 'claude-opus-5-5': 400000 } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBe(400000);
    expect(reader().read(null, 'claude-opus-5-5[1m]', MODEL_WINDOW, VERSION)).toBe(400000);
    write(userSettings, { env: { [WIN]: '300k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBe(300000);
  });

  it('o cache só vale para sessão a partir da 2.1.334', () => {
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, '2.1.334')).toBe(400000);
    expect(reader().read(null, MODEL, MODEL_WINDOW, '2.1.333')).toBeUndefined();
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    expect(reader().read(project, MODEL, MODEL_WINDOW, '2.1.333')).toBeUndefined();
  });

  it('percentual combina com a janela do cache', () => {
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    write(userSettings, { env: { [PCT]: '50' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW, VERSION)).toBe(200000);
  });

  it('JSON inválido no settings do projeto é ignorado', () => {
    write(userSettings, { env: { [WIN]: '400k' } });
    write(projSettings(), '{ não é json');
    expect(reader().read(project, MODEL, MODEL_WINDOW)).toBe(400000);
  });

  it('memo por mtime: alterar o arquivo muda a leitura seguinte', () => {
    const r = reader();
    write(userSettings, { env: { [WIN]: '400k' } });
    expect(r.read(null, MODEL, MODEL_WINDOW)).toBe(400000);
    write(userSettings, { env: { [WIN]: '300k' } });
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(userSettings, future, future);
    expect(r.read(null, MODEL, MODEL_WINDOW)).toBe(300000);
    r.invalidate();
    expect(r.read(null, MODEL, MODEL_WINDOW)).toBe(300000);
  });

  describe('modelWindowOptions', () => {
    it('sem nada devolve só disable1M false', () => {
      expect(reader().modelWindowOptions(project)).toEqual({ disable1M: false });
      expect(reader().modelWindowOptions(null)).toEqual({ disable1M: false });
    });

    it('CLAUDE_CODE_DISABLE_1M_CONTEXT no env do settings do projeto liga disable1M', () => {
      write(projSettings(), { env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' } });
      expect(reader().modelWindowOptions(project)).toEqual({ disable1M: true });
    });

    it('CLAUDE_CODE_MAX_CONTEXT_TOKENS no processo vira número', () => {
      expect(reader({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: '600k' }).modelWindowOptions(null))
        .toEqual({ disable1M: false, maxContextTokens: 600_000 });
    });

    it('a camada mais específica vence o processo', () => {
      write(projLocal(), { env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '300000', CLAUDE_CODE_DISABLE_1M_CONTEXT: '0' } });
      expect(reader({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: '600k', CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }).modelWindowOptions(project))
        .toEqual({ disable1M: false, maxContextTokens: 300_000 });
    });
  });

  describe('autoCompactOff', () => {
    it('sem nenhuma fonte é false', () => {
      expect(reader().autoCompactOff(project)).toBe(false);
      expect(reader().autoCompactOff(null)).toBe(false);
    });

    it('DISABLE_AUTO_COMPACT ou DISABLE_COMPACT verdadeiro no env de qualquer camada ou do processo', () => {
      for (const name of ['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT']) {
        expect(reader({ [name]: '1' }).autoCompactOff(null)).toBe(true);
        expect(reader({ [name]: 'TRUE' }).autoCompactOff(null)).toBe(true);
        // O Claude Code também aceita yes e on (mesmo teste de verdadeiro das outras variáveis).
        expect(reader({ [name]: 'yes' }).autoCompactOff(null)).toBe(true);
        expect(reader({ [name]: 'On' }).autoCompactOff(null)).toBe(true);
        write(projLocal(), { env: { [name]: 'true' } });
        expect(reader().autoCompactOff(project)).toBe(true);
        fs.rmSync(projLocal());
        write(projSettings(), { env: { [name]: '1' } });
        expect(reader().autoCompactOff(project)).toBe(true);
        fs.rmSync(projSettings());
        write(userSettings, { env: { [name]: ' True ' } });
        expect(reader().autoCompactOff(null)).toBe(true);
        fs.rmSync(userSettings);
      }
    });

    it('valores falsos ou estranhos não desligam', () => {
      for (const v of ['0', 'false', '', 'talvez']) {
        expect(reader({ DISABLE_AUTO_COMPACT: v, DISABLE_COMPACT: v }).autoCompactOff(null)).toBe(false);
        write(userSettings, { env: { DISABLE_AUTO_COMPACT: v } });
        expect(reader().autoCompactOff(null)).toBe(false);
      }
    });

    it('autoCompactEnabled false em qualquer settings ou no .claude.json', () => {
      write(projLocal(), { autoCompactEnabled: false });
      expect(reader().autoCompactOff(project)).toBe(true);
      expect(reader().autoCompactOff(null)).toBe(false);
      fs.rmSync(projLocal());
      write(projSettings(), { autoCompactEnabled: false });
      expect(reader().autoCompactOff(project)).toBe(true);
      fs.rmSync(projSettings());
      write(userSettings, { autoCompactEnabled: false });
      expect(reader().autoCompactOff(null)).toBe(true);
      write(userSettings, { autoCompactEnabled: true });
      expect(reader().autoCompactOff(null)).toBe(false);
      write(claudeJson, { autoCompactEnabled: false });
      expect(reader().autoCompactOff(null)).toBe(true);
    });
  });
});
