import { describe, it, expect } from 'vitest';
import { resolveContextBasis, usableSessionCompaction } from '../../src/services/contextBasis';

const MODEL = 'claude-opus-5-5';
const base = { tokens: 300000, model: MODEL, version: '2.1.335', window: 1_000_000 };
const sess = (o: object = {}) => ({ model: MODEL, preTokens: 368203, version: '2.1.335', at: 'x', ...o });
const rem = (o: object = {}) => ({ preTokens: 368203, version: '2.1.335', at: 'x', ...o });

describe('resolveContextBasis', () => {
  it('sem prova usa a janela cheia', () => {
    expect(resolveContextBasis(base)).toEqual({ limit: 1_000_000, staleModelPoint: false });
  });
  it('config vence tudo', () => {
    const r = resolveContextBasis({
      ...base, configPoint: 400000, session: sess(), remembered: rem({ preTokens: 391613 }),
    });
    expect(r).toEqual({ limit: 400000, basis: 'config', staleModelPoint: false });
  });
  it('sessão', () => {
    expect(resolveContextBasis({ ...base, session: sess() }))
      .toEqual({ limit: 368203, basis: 'session', staleModelPoint: false });
  });
  it('sessão de outro modelo cai na memória', () => {
    const r = resolveContextBasis({
      ...base, session: sess({ model: 'claude-fable-5-2' }), remembered: rem({ preTokens: 391613 }),
    });
    expect(r).toEqual({ limit: 391613, basis: 'remembered', staleModelPoint: false });
  });
  it('sessão antes do corte é ignorada', () => {
    const r = resolveContextBasis({ ...base, session: sess({ version: '2.1.330', preTokens: 969000 }) });
    expect(r).toEqual({ limit: 1_000_000, staleModelPoint: false });
  });
  it('sessão vencida não usa a memória', () => {
    const r = resolveContextBasis({ ...base, tokens: 410000, session: sess(), remembered: rem() });
    expect(r).toEqual({ limit: 1_000_000, staleModelPoint: true });
  });
  it('sessão no limite ainda vale', () => {
    const r = resolveContextBasis({ ...base, tokens: 405000, session: sess() });
    expect(r).toEqual({ limit: 368203, basis: 'session', staleModelPoint: false });
  });
  it('memória', () => {
    const r = resolveContextBasis({ ...base, tokens: 200000, remembered: rem() });
    expect(r).toEqual({ limit: 368203, basis: 'remembered', staleModelPoint: false });
  });
  it('memória com versão antiga da sessão é ignorada', () => {
    const r = resolveContextBasis({ ...base, tokens: 200000, version: '2.1.333', remembered: rem() });
    expect(r).toEqual({ limit: 1_000_000, staleModelPoint: false });
  });
  it('memória vencida', () => {
    const r = resolveContextBasis({ ...base, tokens: 420000, remembered: rem() });
    expect(r).toEqual({ limit: 1_000_000, staleModelPoint: true });
  });
  it('sem versão da sessão a memória é ignorada', () => {
    const r = resolveContextBasis({ ...base, tokens: 200000, version: undefined, remembered: rem() });
    expect(r).toEqual({ limit: 1_000_000, staleModelPoint: false });
  });
});

describe('usableSessionCompaction', () => {
  it('valida modelo, versão e idade', () => {
    expect(usableSessionCompaction(sess(), MODEL, 300000)).toBe(true);
    expect(usableSessionCompaction(undefined, MODEL, 300000)).toBe(false);
    expect(usableSessionCompaction(sess(), 'outro', 300000)).toBe(false);
    expect(usableSessionCompaction(sess({ version: undefined }), MODEL, 300000)).toBe(false);
    expect(usableSessionCompaction(sess(), MODEL, 410000)).toBe(false);
  });
});
