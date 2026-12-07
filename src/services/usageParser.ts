import * as fs from 'fs';
import { transcriptPath, agentFilePath } from './transcriptPaths';
import { isApiRequestLine } from './transcriptRecords';
import type { AgentUsage, CacheStats, ContextUsage, LimitCompaction, ModelUsage, SessionUsage } from '../types';

const DEFAULT_CONTEXT_LIMIT = 200_000;
const ONE_MILLION = 1_000_000;

// opus/sonnet generation 4–19 (e.g. opus-4-8, sonnet-4-6), haiku generation
// 5–19 (claude-haiku-5-5, 1M since 2.1.293; Haiku 4.5 stays on 200k) and every
// Fable (claude-fable-5, claude-fable-5-1): the CHANGELOG lists Fable among the
// 1M models (2.1.285, 2.1.287) and the transcript records it without a [1m]
// suffix. The `(?!\d)` stops the date-suffixed legacy id
// "claude-3-5-sonnet-20241022" from matching (its "sonnet-20" is neither
// [4-9] nor 1\d).
const ONE_M_FAMILY = /(?:opus|sonnet)-(?:[4-9]|1\d)(?!\d)|haiku-(?:[5-9]|1\d)(?!\d)|fable/i;

function supportsOneMillion(model: string): boolean {
  return /1m/i.test(model) || ONE_M_FAMILY.test(model);
}

// Ids que o Claude Code conhece como 200K: claude-3*, claude-2*, claude-instant e haiku 1–4.
const KNOWN_200K = /claude-(?:3|2|instant)|haiku-[1-4](?!\d)/i;

export interface ModelWindowOptions {
  disable1M?: boolean;
  maxContextTokens?: number;
}

// The context window for a model, as Claude Code (2.1.323+) resolves it. In order:
// 1. CLAUDE_CODE_DISABLE_1M_CONTEXT (opts.disable1M) keeps 200K.
// 2. Known 200K ids (claude-3/2/instant, haiku 1-4) are 200K.
// 3. The 1M families (opus/sonnet gen 4+, haiku gen 5+, Fable, explicit 1m suffix) are 1M.
// 4. Any other (unknown) id is 1M, except a `claude-*` id when CLAUDE_CODE_MAX_CONTEXT_TOKENS
//    (opts.maxContextTokens, since 2.1.325) sets its window.
// 5. Finally, an observed context above the base elevates to 1M (proof of a larger window).
export function contextLimitFor(model: string, observedTokens = 0, opts: ModelWindowOptions = {}): number {
  let base: number;
  if (opts.disable1M) base = DEFAULT_CONTEXT_LIMIT;
  else if (KNOWN_200K.test(model)) base = DEFAULT_CONTEXT_LIMIT;
  else if (supportsOneMillion(model)) base = ONE_MILLION;
  else if (opts.maxContextTokens !== undefined && /^claude-/i.test(model)) base = opts.maxContextTokens;
  else base = ONE_MILLION;
  return observedTokens > base ? ONE_MILLION : base;
}

interface AgentRef {
  agentId: string;
  name: string;
  isMain: boolean;
}

interface RawUsage {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  iterations?: unknown;
}

interface TranscriptEntry {
  type?: string;
  isSidechain?: boolean;
  requestId?: unknown;
  version?: unknown;
  subtype?: unknown;
  timestamp?: unknown;
  compactMetadata?: { trigger?: unknown; preTokens?: unknown; precomputed?: unknown };
  message?: {
    id?: unknown;
    model?: unknown;
    stop_reason?: unknown;
    usage?: RawUsage;
  };
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// O usage top-level de um record com advisor server-side soma as iterations
// (~2x o contexto real — #81620/#84738); o tamanho real do contexto é o da
// última iteration de mensagem, não a soma.
function contextTokens(u: RawUsage): number {
  if (Array.isArray(u.iterations)) {
    for (let i = u.iterations.length - 1; i >= 0; i--) {
      const it = u.iterations[i] as Record<string, unknown> | null;
      if (it && typeof it === 'object' && it['type'] === 'message') {
        return num(it['input_tokens']) + num(it['cache_read_input_tokens']) + num(it['cache_creation_input_tokens']);
      }
    }
  }
  return num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
}

// Lê um transcript em uma passada e devolve o uso por modelo + o breakdown de
// cache do arquivo. O transcript grava um record por content block, replicando
// o usage final do request em cada um (e às vezes só snapshots, quando o
// backfill falha — #84223) — por isso a agregação elege um VENCEDOR por
// requestId em vez de somar linhas: final (stop_reason/iterations) > snapshot
// de maior output. No transcript principal, entradas isSidechain são puladas
// (os turnos de sub-agents vêm dos próprios agent-*.jsonl). Compartilhada entre
// o uso por sessão (UsageParser) e o agregado do projeto (ProjectUsageService).
export function readFileUsage(filePath: string, skipSidechain: boolean): { models: ModelUsage[]; cache: CacheStats; lastModel?: string; lastVersion?: string; context?: ContextUsage; limitCompaction?: LimitCompaction } {
  let lines: string[];
  try {
    lines = fs.readFileSync(filePath, 'utf-8').split('\n');
  } catch {
    return { models: [], cache: { input: 0, read: 0, creation: 0 } };
  }

  interface Winner { model: string; usage: RawUsage; final: boolean }
  const winners = new Map<string, Winner>();
  let lineKey = 0;
  let lastModel: string | undefined;
  let lastVersion: string | undefined;
  let lastUsage: RawUsage | undefined;
  let limitCompaction: LimitCompaction | undefined;
  for (const line of lines) {
    if (!line || isApiRequestLine(line)) continue;
    let entry: TranscriptEntry;
    try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
    if (skipSidechain && entry.isSidechain) continue;
    // Compactação automática por limite: não tem message.usage, então é tratada
    // antes do continue de quem não tem. Idle (precomputed) e manual não contam.
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      const meta = entry.compactMetadata;
      if (meta && meta.trigger === 'auto' && meta.precomputed !== true
          && typeof meta.preTokens === 'number' && Number.isFinite(meta.preTokens) && meta.preTokens > 0
          && lastModel !== undefined) {
        const version = typeof entry.version === 'string' ? entry.version : lastVersion;
        limitCompaction = {
          model: lastModel,
          preTokens: meta.preTokens,
          at: typeof entry.timestamp === 'string' ? entry.timestamp : '',
          ...(version !== undefined ? { version } : {}),
        };
      }
      continue;
    }
    const msg = entry.message;
    if (!msg || !msg.usage || typeof msg.model !== 'string') continue;
    // Entradas sintéticas de erro de API não são uso real do modelo.
    if (msg.model === '<synthetic>') continue;
    lastModel = msg.model;
    if (typeof entry.version === 'string') lastVersion = entry.version;
    lastUsage = msg.usage;
    const u = msg.usage;
    const key = typeof entry.requestId === 'string' ? entry.requestId
      : typeof msg.id === 'string' ? `msg:${msg.id}`
      : `line:${lineKey++}`;
    const final = msg.stop_reason != null || Array.isArray(u.iterations);
    const prev = winners.get(key);
    const replace = !prev
      || final
      || (!prev.final && num(u.output_tokens) >= num(prev.usage.output_tokens));
    if (replace) winners.set(key, { model: msg.model, usage: u, final });
  }

  const byModel = new Map<string, ModelUsage>();
  const cache: CacheStats = { input: 0, read: 0, creation: 0 };
  for (const { model, usage } of winners.values()) {
    const input = num(usage.input_tokens);
    const read = num(usage.cache_read_input_tokens);
    const creation = num(usage.cache_creation_input_tokens);
    const acc = byModel.get(model) ?? { model, input: 0, output: 0, cache: 0 };
    acc.input += input;
    acc.output += num(usage.output_tokens);
    acc.cache += creation + read;
    byModel.set(model, acc);
    cache.input += input;
    cache.read += read;
    cache.creation += creation;
  }
  let context: ContextUsage | undefined;
  if (lastUsage !== undefined && lastModel !== undefined) {
    const tokens = contextTokens(lastUsage);
    context = { tokens, limit: contextLimitFor(lastModel, tokens) };
  }
  return { models: [...byModel.values()], cache, lastModel, lastVersion, context, limitCompaction };
}

export class UsageParser {
  constructor(private readonly claudeDir: string) {}

  // Computes token usage for the given set of agents (already resolved by the
  // todos parser). `byAgent` keeps the input order; `byModel` aggregates across
  // all agents. Agents whose transcript file is missing OR has no usage entries
  // are skipped.
  usageForSession(sessionId: string, cwd: string, agents: AgentRef[]): SessionUsage {
    return this.usageWithCompaction(sessionId, cwd, agents).usage;
  }

  // Igual ao usageForSession, mas devolve também a última compactação por
  // limite do transcript PRINCIPAL (a de sub-agents é ignorada).
  usageWithCompaction(sessionId: string, cwd: string, agents: AgentRef[]): { usage: SessionUsage; mainCompaction?: LimitCompaction } {
    const byAgent: AgentUsage[] = [];
    const sessionCache: CacheStats = { input: 0, read: 0, creation: 0 };

    let context: ContextUsage | undefined;
    let mainCompaction: LimitCompaction | undefined;
    for (const agent of agents) {
      const filePath = agent.isMain
        ? transcriptPath(this.claudeDir, sessionId, cwd)
        : agentFilePath(this.claudeDir, sessionId, cwd, agent.agentId);
      if (!filePath) continue;

      const { models, cache, lastModel, lastVersion, context: fileContext, limitCompaction } = readFileUsage(filePath, agent.isMain);
      if (agent.isMain) { context = fileContext; mainCompaction = limitCompaction; }
      if (models.length === 0) continue;

      byAgent.push({
        agentId: agent.agentId,
        name: agent.name,
        isMain: agent.isMain,
        models,
        ...(lastModel !== undefined ? { currentModel: lastModel } : {}),
        ...(lastVersion !== undefined ? { currentVersion: lastVersion } : {}),
      });
      sessionCache.input += cache.input;
      sessionCache.read += cache.read;
      sessionCache.creation += cache.creation;
    }

    const cacheTotal = sessionCache.input + sessionCache.read + sessionCache.creation;
    const cache = cacheTotal > 0 ? sessionCache : undefined;

    return {
      usage: { byModel: this.aggregate(byAgent), byAgent, context, cache },
      ...(mainCompaction !== undefined ? { mainCompaction } : {}),
    };
  }

  // Aggregates per-agent models into session-wide totals per model, in
  // first-seen order (main agent first).
  private aggregate(byAgent: AgentUsage[]): ModelUsage[] {
    const byModel = new Map<string, ModelUsage>();
    for (const agent of byAgent) {
      for (const m of agent.models) {
        const acc = byModel.get(m.model) ?? { model: m.model, input: 0, output: 0, cache: 0 };
        acc.input += m.input;
        acc.output += m.output;
        acc.cache += m.cache;
        byModel.set(m.model, acc);
      }
    }
    return [...byModel.values()];
  }
}
