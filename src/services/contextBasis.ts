import type { ContextBasis, LimitCompaction } from '../types';
import type { RememberedPoint } from './compactionPoints';
import { versionAtLeast } from './taskToolsGate';

export type { ContextBasis } from '../types';

/** Primeira versão do Claude Code em que o ponto de compactação passou a valer. */
export const COMPACT_POINT_SINCE = '2.1.334';
/** Tolerância: acima de preTokens × fator o ponto já está vencido. */
export const STALE_FACTOR = 1.1;

/** A compactação da sessão serve ao modelo atual (modelo, versão própria e não vencida). */
export function usableSessionCompaction(
  c: LimitCompaction | undefined,
  model: string,
  tokens: number,
): c is LimitCompaction {
  return !!c
    && c.model === model
    && versionAtLeast(c.version, COMPACT_POINT_SINCE)
    && tokens <= c.preTokens * STALE_FACTOR;
}

export interface ContextBasisInput {
  tokens: number;
  model: string;
  version?: string;
  window: number;
  configPoint?: number;
  session?: LimitCompaction;
  remembered?: RememberedPoint;
}

export interface ContextBasisResult {
  limit: number;
  basis?: ContextBasis;
  staleModelPoint: boolean;
}

/** Escolhe o divisor do medidor: config > sessão > memória > janela cheia. */
export function resolveContextBasis(i: ContextBasisInput): ContextBasisResult {
  if (i.configPoint !== undefined) {
    return { limit: i.configPoint, basis: 'config', staleModelPoint: false };
  }
  const s = i.session;
  // Ponto da sessão do mesmo modelo e versão válida (a idade é decidida adiante).
  const sessaoDoModelo = !!s && s.model === i.model && versionAtLeast(s.version, COMPACT_POINT_SINCE);
  if (usableSessionCompaction(s, i.model, i.tokens)) {
    return { limit: s.preTokens, basis: 'session', staleModelPoint: false };
  }
  // Sessão do modelo, porém vencida: não cai na memória.
  if (sessaoDoModelo) {
    return { limit: i.window, staleModelPoint: true };
  }
  const r = i.remembered;
  if (r && versionAtLeast(i.version, COMPACT_POINT_SINCE)) {
    if (i.tokens <= r.preTokens * STALE_FACTOR) {
      return { limit: r.preTokens, basis: 'remembered', staleModelPoint: false };
    }
    return { limit: i.window, staleModelPoint: true };
  }
  return { limit: i.window, staleModelPoint: false };
}
