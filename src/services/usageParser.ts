import { transcriptPath, agentFileResolver } from './transcriptPaths';
import { isApiRequestLine } from './transcriptRecords';
import { IncrementalFiles, forEachLine } from './transcriptReader';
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

export interface FileUsage {
  models: ModelUsage[];
  cache: CacheStats;
  lastModel?: string;
  lastVersion?: string;
  context?: ContextUsage;
  limitCompaction?: LimitCompaction;
}

// Uso de um transcript, alimentado linha a linha (R4: o UsageParser continua de
// onde parou quando o arquivo cresce). O transcript grava um record por content
// block, replicando o usage final do request em cada um (e às vezes só
// snapshots, quando o backfill falha — #84223) — por isso a agregação elege um
// VENCEDOR por requestId em vez de somar linhas: final (stop_reason/iterations)
// > snapshot de maior output. No transcript principal, entradas isSidechain são
// puladas (os turnos de sub-agents vêm dos próprios agent-*.jsonl).
export class UsageAccumulator {
  private winners = new Map<string, { model: string; usage: RawUsage; final: boolean }>();
  private lineKey = 0;
  private lastModel: string | undefined;
  private lastVersion: string | undefined;
  private lastUsage: RawUsage | undefined;
  private limitCompaction: LimitCompaction | undefined;
  // O resultado só muda quando entra linha nova.
  private cached: FileUsage | undefined;

  constructor(private readonly skipSidechain: boolean) {}

  add(line: string): void {
    if (!line || isApiRequestLine(line)) return;
    let entry: TranscriptEntry;
    try { entry = JSON.parse(line) as TranscriptEntry; } catch { return; }
    if (this.skipSidechain && entry.isSidechain) return;
    this.cached = undefined;
    // Compactação automática por limite: não tem message.usage, então é tratada
    // antes do return de quem não tem. Idle (precomputed) e manual não contam.
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      const meta = entry.compactMetadata;
      if (meta && meta.trigger === 'auto' && meta.precomputed !== true
          && typeof meta.preTokens === 'number' && Number.isFinite(meta.preTokens) && meta.preTokens > 0
          && this.lastModel !== undefined) {
        const version = typeof entry.version === 'string' ? entry.version : this.lastVersion;
        this.limitCompaction = {
          model: this.lastModel,
          preTokens: meta.preTokens,
          at: typeof entry.timestamp === 'string' ? entry.timestamp : '',
          ...(version !== undefined ? { version } : {}),
        };
      }
      return;
    }
    const msg = entry.message;
    if (!msg || !msg.usage || typeof msg.model !== 'string') return;
    // Entradas sintéticas de erro de API não são uso real do modelo.
    if (msg.model === '<synthetic>') return;
    this.lastModel = msg.model;
    if (typeof entry.version === 'string') this.lastVersion = entry.version;
    this.lastUsage = msg.usage;
    const u = msg.usage;
    const key = typeof entry.requestId === 'string' ? entry.requestId
      : typeof msg.id === 'string' ? `msg:${msg.id}`
      : `line:${this.lineKey++}`;
    const final = msg.stop_reason != null || Array.isArray(u.iterations);
    const prev = this.winners.get(key);
    const replace = !prev
      || final
      || (!prev.final && num(u.output_tokens) >= num(prev.usage.output_tokens));
    if (replace) this.winners.set(key, { model: msg.model, usage: u, final });
  }

  // Cópia para somar a cauda (linha ainda sem '\n') sem tocar no estado guardado.
  clone(): UsageAccumulator {
    const copy = new UsageAccumulator(this.skipSidechain);
    copy.winners = new Map(this.winners);
    copy.lineKey = this.lineKey;
    copy.lastModel = this.lastModel;
    copy.lastVersion = this.lastVersion;
    copy.lastUsage = this.lastUsage;
    copy.limitCompaction = this.limitCompaction;
    return copy;
  }

  result(): FileUsage {
    if (this.cached) return this.cached;
    const byModel = new Map<string, ModelUsage>();
    const cache: CacheStats = { input: 0, read: 0, creation: 0 };
    for (const { model, usage } of this.winners.values()) {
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
    if (this.lastUsage !== undefined && this.lastModel !== undefined) {
      const tokens = contextTokens(this.lastUsage);
      context = { tokens, limit: contextLimitFor(this.lastModel, tokens) };
    }
    this.cached = {
      models: [...byModel.values()], cache,
      lastModel: this.lastModel, lastVersion: this.lastVersion, context, limitCompaction: this.limitCompaction,
    };
    return this.cached;
  }
}

// Lê um transcript inteiro (em blocos, sem o teto de string do V8 e sem guardar
// as linhas) e devolve o uso por modelo + o breakdown de cache. Usada pelo
// agregado do projeto, que memoriza por arquivo. Erro de leitura: sem uso.
export function readFileUsage(filePath: string, skipSidechain: boolean): FileUsage {
  const acc = new UsageAccumulator(skipSidechain);
  if (!forEachLine(filePath, line => acc.add(line))) return new UsageAccumulator(skipSidechain).result();
  return acc.result();
}

const NO_USAGE: FileUsage = { models: [], cache: { input: 0, read: 0, creation: 0 } };

export class UsageParser {
  // R4: a soma de cada transcript continua de onde parou; quem não mudou não é
  // relido. Principal e sub-agents diferem só no isSidechain.
  private readonly mainFiles = new IncrementalFiles<UsageAccumulator>({
    create: () => new UsageAccumulator(true),
    feed: (acc, line) => acc.add(line),
  });
  private readonly agentFiles = new IncrementalFiles<UsageAccumulator>({
    create: () => new UsageAccumulator(false),
    feed: (acc, line) => acc.add(line),
  });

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
    const used = new Set<string>();
    let agentFile: ((agentId: string) => string | null) | undefined;
    for (const agent of agents) {
      const filePath = agent.isMain
        ? transcriptPath(this.claudeDir, sessionId, cwd)
        : (agentFile ??= agentFileResolver(this.claudeDir, sessionId, cwd))(agent.agentId);
      if (!filePath) continue;

      used.add(filePath);
      const { models, cache, lastModel, lastVersion, context: fileContext, limitCompaction } = this.fileUsage(filePath, agent.isMain);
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

    // Guarda só os arquivos desta sessão: os de outra sessão seriam relidos de
    // qualquer jeito se ela voltar a ser a escolhida.
    this.mainFiles.retain(p => used.has(p));
    this.agentFiles.retain(p => used.has(p));

    const cacheTotal = sessionCache.input + sessionCache.read + sessionCache.creation;
    const cache = cacheTotal > 0 ? sessionCache : undefined;

    return {
      usage: { byModel: this.aggregate(byAgent), byAgent, context, cache },
      ...(mainCompaction !== undefined ? { mainCompaction } : {}),
    };
  }

  // Uso de um arquivo, com a cauda (linha ainda sem '\n') somada numa cópia.
  private fileUsage(filePath: string, isMain: boolean): FileUsage {
    const view = (isMain ? this.mainFiles : this.agentFiles).read(filePath);
    if (!view) return NO_USAGE;
    if (view.tail === '') return view.state.result();
    const withTail = view.state.clone();
    withTail.add(view.tail);
    return withTail.result();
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
