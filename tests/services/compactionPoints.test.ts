import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CompactionPointsStore } from '../../src/services/compactionPoints';
import type { LimitCompaction } from '../../src/types';

const MODEL = 'claude-opus-4-8';

function comp(at: string, preTokens: number, version?: string): LimitCompaction {
  return { model: MODEL, preTokens, at, version };
}

describe('CompactionPointsStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compaction-points-'));
    file = path.join(dir, 'sub', 'points.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('record num arquivo inexistente cria o arquivo e o get devolve o ponto', () => {
    const store = new CompactionPointsStore(file);
    expect(store.get(MODEL)).toBeUndefined();
    expect(store.record(MODEL, comp('2026-12-05T01:00:00Z', 368203, '2.1.0'))).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect(store.get(MODEL)).toEqual({ preTokens: 368203, version: '2.1.0', at: '2026-12-05T01:00:00Z' });
  });

  it('guarda version vazia quando a compactação não traz version', () => {
    const store = new CompactionPointsStore(file);
    store.record(MODEL, comp('2026-12-05T01:00:00Z', 100));
    expect(store.get(MODEL)?.version).toBe('');
  });

  it('record com at igual ou mais velho devolve false e não toca o arquivo', () => {
    const store = new CompactionPointsStore(file);
    store.record(MODEL, comp('2026-12-05T01:00:00Z', 100));
    const content = fs.readFileSync(file, 'utf8');
    const mtime = fs.statSync(file).mtimeMs;
    expect(store.record(MODEL, comp('2026-12-05T01:00:00Z', 200))).toBe(false);
    expect(store.record(MODEL, comp('2026-12-04T01:00:00Z', 300))).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
  });

  it('drop e depois record: at anterior ao droppedAt é false, posterior é true', () => {
    const store = new CompactionPointsStore(file);
    store.record(MODEL, comp('2026-12-05T01:00:00Z', 100));
    expect(store.drop(MODEL, '2026-12-05T03:00:00Z')).toBe(true);
    expect(store.get(MODEL)).toBeUndefined();
    expect(store.record(MODEL, comp('2026-12-05T02:00:00Z', 200))).toBe(false);
    expect(store.get(MODEL)).toBeUndefined();
    expect(store.record(MODEL, comp('2026-12-05T04:00:00Z', 300))).toBe(true);
    expect(store.get(MODEL)?.preTokens).toBe(300);
  });

  it('drop sem entrada viva devolve false e não grava', () => {
    const store = new CompactionPointsStore(file);
    expect(store.drop(MODEL, '2026-12-05T03:00:00Z')).toBe(false);
    expect(fs.existsSync(file)).toBe(false);

    store.record(MODEL, comp('2026-12-05T01:00:00Z', 100));
    store.drop(MODEL, '2026-12-05T03:00:00Z');
    const content = fs.readFileSync(file, 'utf8');
    const mtime = fs.statSync(file).mtimeMs;
    expect(store.drop(MODEL, '2026-12-05T05:00:00Z')).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
  });

  it('drop com hora igual ou anterior ao at do ponto vivo devolve false e não grava', () => {
    const store = new CompactionPointsStore(file);
    store.record(MODEL, comp('2026-12-05T02:00:00Z', 100));
    const content = fs.readFileSync(file, 'utf8');
    const mtime = fs.statSync(file).mtimeMs;
    expect(store.drop(MODEL, '2026-12-05T01:00:00Z')).toBe(false);
    expect(store.drop(MODEL, '2026-12-05T02:00:00.000Z')).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
    expect(store.get(MODEL)?.preTokens).toBe(100);
  });

  it('drop com hora inválida devolve false e não grava', () => {
    const store = new CompactionPointsStore(file);
    store.record(MODEL, comp('2026-12-05T02:00:00Z', 100));
    const content = fs.readFileSync(file, 'utf8');
    expect(store.drop(MODEL, 'não é hora')).toBe(false);
    expect(store.drop(MODEL, '')).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
    expect(store.get(MODEL)?.preTokens).toBe(100);
  });

  it('entrada com preTokens zero, negativo ou não finito não é memória', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const preTokens of [0, -5, null, 'x']) {
      fs.writeFileSync(file, JSON.stringify({ [MODEL]: { preTokens, version: '2.1.335', at: '2026-12-05T01:00:00Z' } }));
      expect(new CompactionPointsStore(file).get(MODEL)).toBeUndefined();
    }
    // JSON não tem Infinity; o valor enorme vira Infinity no parse.
    fs.writeFileSync(file, `{"${MODEL}":{"preTokens":1e999,"version":"2.1.335","at":"2026-12-05T01:00:00Z"}}`);
    expect(new CompactionPointsStore(file).get(MODEL)).toBeUndefined();
  });

  it('arquivo corrompido: get devolve undefined e o record seguinte grava arquivo válido', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ não é json');
    const store = new CompactionPointsStore(file);
    expect(store.get(MODEL)).toBeUndefined();
    expect(store.record(MODEL, comp('2026-12-05T01:00:00Z', 100))).toBe(true);
    expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
    expect(store.get(MODEL)?.preTokens).toBe(100);
  });

  it('record com at vazio devolve false', () => {
    const store = new CompactionPointsStore(file);
    expect(store.record(MODEL, comp('', 100))).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('convergência: duas instâncias no mesmo arquivo gravam exatamente duas vezes', () => {
    const A = new CompactionPointsStore(file);
    const B = new CompactionPointsStore(file);
    const cA = comp('2026-12-05T01:00:00Z', 368203);
    const cB = comp('2026-12-05T02:00:00Z', 391613);
    expect(A.record(MODEL, cA)).toBe(true);
    expect(B.record(MODEL, cB)).toBe(true);
    expect(A.record(MODEL, cA)).toBe(false);
    expect(B.record(MODEL, cB)).toBe(false);
    expect(A.get(MODEL)?.preTokens).toBe(391613);
    expect(B.get(MODEL)?.preTokens).toBe(391613);
  });
});
