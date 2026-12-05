import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CompactionConfigReader, parseTokenCount } from '../../src/services/compactionConfig';

const WIN = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const PCT = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';
const MODEL = 'claude-opus-5-5';
const MODEL_WINDOW = 1_000_000;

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

  it('"auto" no modelo não define janela', () => {
    write(userSettings, { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
  });

  it('"auto" no modelo bloqueia o topo e o env do mesmo arquivo', () => {
    write(userSettings, {
      autoCompactWindow: 300000,
      env: { [WIN]: '350k' },
      modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } },
    });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBeUndefined();
  });

  it('"auto" numa camada alta encerra a busca: camadas abaixo, ambiente e cache não valem', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    write(userSettings, { env: { [WIN]: '400k' } });
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    expect(reader({ [WIN]: '450k' }).read(project, MODEL, MODEL_WINDOW)).toBeUndefined();
  });

  it('"auto" com percentual usa a janela do modelo', () => {
    write(projSettings(), { modelSettings: { [MODEL]: { autoCompactWindow: 'auto' } } });
    write(userSettings, { env: { [WIN]: '400k', [PCT]: '50' } });
    expect(reader().read(project, MODEL, MODEL_WINDOW)).toBe(500000);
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
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(400000);
    expect(reader().read(null, 'claude-opus-5-5[1m]', MODEL_WINDOW)).toBe(400000);
    write(userSettings, { env: { [WIN]: '300k' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(300000);
  });

  it('percentual combina com a janela do cache', () => {
    write(claudeJson, { autoCompactWindowsCache: { [MODEL]: 400000 } });
    write(userSettings, { env: { [PCT]: '50' } });
    expect(reader().read(null, MODEL, MODEL_WINDOW)).toBe(200000);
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
});
