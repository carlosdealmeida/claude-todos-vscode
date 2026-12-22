import type { AgentTodos, Todo, TodoStatus, AgentUsage, PendingQuestion, BridgeStatus, SessionUsage, ContextUsage, BackgroundShell } from '../types';
import type { MessageKey } from '../i18n/messages';
import type { Locale } from '../i18n/locale';

// Compact token formatting for the panel: 7361 -> "7,4k", 24580 -> "24,6k".
// Uses a comma decimal separator to match pt-BR.
export function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  const units = [
    { v: 1_000_000, s: 'M' },
    { v: 1_000, s: 'k' },
  ];
  for (const u of units) {
    if (n >= u.v) {
      const rounded = Math.round((n / u.v) * 10) / 10;
      const str = rounded % 1 === 0 ? String(rounded) : rounded.toFixed(1).replace('.', ',');
      return str + u.s;
    }
  }
  return String(Math.round(n));
}

// Contagem do medidor de contexto: "300k/~368,2k". O "~" marca o ponto que veio
// de uma compactação observada (session/remembered); o da configuração é exato.
export function contextCountLabel(ctx: ContextUsage): string {
  const approx = ctx.basis === 'session' || ctx.basis === 'remembered' ? '~' : '';
  return `${formatCompact(ctx.tokens)}/${approx}${formatCompact(ctx.limit)}`;
}

// Tooltip do medidor: de onde veio o ponto de compactação (e a janela do modelo),
// ou o aviso de janela exata do mod quando não há base.
export function contextTitle(ctx: ContextUsage): { key: MessageKey; params?: Record<string, string> } | undefined {
  if (ctx.basis) {
    const key: MessageKey =
      ctx.basis === 'config' ? 'usage.ctxPointConfig'
      : ctx.basis === 'session' ? 'usage.ctxPointSession'
      : 'usage.ctxPointRemembered';
    return { key, params: { point: formatCompact(ctx.limit), window: formatCompact(ctx.window ?? ctx.limit) } };
  }
  return ctx.source === 'mod' ? { key: 'usage.ctxExactTitle' } : undefined;
}

// Duração compacta a partir de milissegundos: 45000 -> "45s", 134000 -> "2m 14s",
// 3900000 -> "1h 5m". Abaixo de 1s (ou inválido/negativo) -> "0s".
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '0s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m ${totalSec % 60}s`;
  const hours = Math.floor(totalMin / 60);
  return `${hours}h ${totalMin % 60}m`;
}

export interface TimingSummary {
  elapsedMs: number;     // tempo real decorrido conhecido (concluídas + parte ao vivo)
  estimateMs: number;    // estimativa do tempo restante (0 quando não estimável)
  hasEstimate: boolean;  // true só quando há base para estimar
}

interface CompletedDur {
  ms: number;
  observed: boolean;  // true = medido por um in_progress real; false = inferido
}

// Inferência sequencial das durações das tasks concluídas: usa o início observado
// quando existe; senão, assume que a task começou quando a anterior terminou
// (modelo de trabalho sequencial). Tasks concluídas em lote (mesmo instante) dão 0.
// Índice alinhado com `todos`; undefined para tasks não concluídas.
function sequentialCompleted(todos: Todo[]): (CompletedDur | undefined)[] {
  const out: (CompletedDur | undefined)[] = [];
  let cursor: number | undefined;
  for (const t of todos) {
    if (t.status === 'completed' && t.completedAt !== undefined) {
      if (t.startedAt !== undefined) {
        out.push({ ms: Math.max(0, t.completedAt - t.startedAt), observed: true });
      } else if (cursor !== undefined) {
        out.push({ ms: Math.max(0, t.completedAt - cursor), observed: false });
      } else {
        out.push({ ms: 0, observed: false });
      }
      cursor = t.completedAt;
    } else {
      out.push(undefined);
      if (t.status === 'in_progress' && t.startedAt !== undefined) cursor = t.startedAt;
    }
  }
  return out;
}

// Duração de cada task concluída (ms), com inferência sequencial. undefined para
// as não concluídas. Consumido pela UI para rotular cada item.
export function completedTaskDurations(todos: Todo[]): (number | undefined)[] {
  return sequentialCompleted(todos).map(d => d?.ms);
}

// Resume os tempos de uma lista de todos. `now` é injetado (não lido de Date.now)
// para manter a função pura e testável; o webview passa o relógio ao vivo.
export function summarizeTiming(todos: Todo[], now: number): TimingSummary {
  const seq = sequentialCompleted(todos);
  let elapsedMs = 0;
  let observedSum = 0;    // média da estimativa usa só durações realmente medidas
  let observedCount = 0;
  let unfinished = 0;

  todos.forEach((t, i) => {
    const d = seq[i];
    if (d) {
      elapsedMs += d.ms;
      if (d.observed) { observedSum += d.ms; observedCount++; }
    } else if (t.status === 'in_progress' && t.startedAt !== undefined) {
      elapsedMs += Math.max(0, now - t.startedAt);
    }
    if (t.status === 'pending' || t.status === 'in_progress') unfinished++;
  });

  // Estimativa em contagem regressiva: cada pendente custa a média; a task ativa
  // custa o que falta dela (média menos o que já rodou, sem ficar negativo), então
  // o total desce ao vivo conforme a ativa avança.
  const hasEstimate = observedCount >= 1 && unfinished >= 1;
  let estimateMs = 0;
  if (hasEstimate) {
    const avg = observedSum / observedCount;
    for (const t of todos) {
      if (t.status === 'pending') {
        estimateMs += avg;
      } else if (t.status === 'in_progress') {
        const elapsed = t.startedAt !== undefined ? Math.max(0, now - t.startedAt) : 0;
        estimateMs += Math.max(0, avg - elapsed);
      }
    }
  }
  return { elapsedMs, estimateMs, hasEstimate };
}

// "claude-opus-4-8" -> "opus-4-8"; sufixo de data legado cai, "[1m]" fica:
// "claude-sonnet-4-5-20250929[1m]" -> "sonnet-4-5[1m]".
export function shortModel(model: string): string {
  return model
    .replace(/^claude-/, '')
    .replace(/-20\d{6}(?=\[1m\]$|$)/, '');
}

// Texto do badge de modelo de um nó da árvore, ou null quando não exibir.
// Main: sempre que houver modelo. Sub-agent: só quando difere do main (a
// exceção é o que salta aos olhos); sem referência do main, mostra o que há.
export function modelBadge(
  current: string | undefined,
  mainModel: string | undefined,
  isMain: boolean,
): string | null {
  if (current === undefined) return null;
  if (!isMain && mainModel !== undefined && current === mainModel) return null;
  return shortModel(current);
}

export type ContextLevel = 'ok' | 'warn' | 'danger';

// Maps a context-fill ratio (0..1+) to a traffic-light level:
// ok < 0.60 <= warn < 0.85 <= danger.
export function contextLevel(pct: number): ContextLevel {
  if (pct >= 0.85) return 'danger';
  if (pct >= 0.60) return 'warn';
  return 'ok';
}

export type CacheLevel = 'good' | 'mid' | 'low';

// Maps a cache-reuse ratio (0..1) to a traffic-light level. Inverted vs
// contextLevel: more reuse is better. good >= 0.75 > mid >= 0.50 > low.
export function cacheLevel(rate: number): CacheLevel {
  if (rate >= 0.75) return 'good';
  if (rate >= 0.50) return 'mid';
  return 'low';
}

// Total de tokens de um agente (input + output + cache somados entre modelos),
// para o contador do nó na árvore. null quando o agente não tem usage.
export function agentTotalTokens(byAgent: AgentUsage[] | undefined, agentId: string): number | null {
  const agent = byAgent?.find(a => a.agentId === agentId);
  if (!agent || agent.models.length === 0) return null;
  let total = 0;
  for (const m of agent.models) total += m.input + m.output + m.cache;
  return total;
}

// Tokens de uma run do Workflow: soma dos filhos (a run em si nao tem usage).
// null quando nenhum filho tem uso.
export function runTokens(byAgent: AgentUsage[] | undefined, childIds: string[]): number | null {
  let total = 0;
  let any = false;
  for (const id of childIds) {
    const t = agentTotalTokens(byAgent, id);
    if (t !== null) { total += t; any = true; }
  }
  return any ? total : null;
}

// Linha de progresso do no da run ("Escrever · 1/2 agentes"); null fora do Workflow.
export function workflowProgress(agent: AgentTodos): {
  key: 'agent.workflowProgress' | 'agent.workflowProgressNoPhase';
  params: { phase?: string; done: number; total: number };
} | null {
  const w = agent.workflow;
  if (!w) return null;
  return {
    key: w.phase ? 'agent.workflowProgress' : 'agent.workflowProgressNoPhase',
    params: { phase: w.phase, done: w.done, total: w.total },
  };
}

export type AgentTypeTone = 'explore' | 'plan' | 'general' | 'workflow' | 'neutral';

// Tom visual do badge de tipo do agente: tipos conhecidos ganham cor própria,
// custom caem no neutro. Case-insensitive (o harness usa "Explore"/"Plan").
export function agentTypeTone(agentType: string): AgentTypeTone {
  const t = agentType.toLowerCase();
  if (t === 'explore') return 'explore';
  if (t === 'plan') return 'plan';
  if (t.startsWith('general')) return 'general';
  if (t === 'workflow') return 'workflow';
  return 'neutral';
}

export type AgentIconName = 'star' | 'search' | 'list' | 'bolt' | 'flow' | 'person';

// Icone do agente no centro do anel. Parte do mesmo tom do badge, para os dois
// nunca discordarem sobre o tipo; o Main tem icone proprio.
export function agentIcon(agent: { isMain?: boolean; agentType?: string }): AgentIconName {
  if (agent.isMain) return 'star';
  switch (agentTypeTone(agent.agentType ?? '')) {
    case 'explore': return 'search';
    case 'plan': return 'list';
    case 'general': return 'bolt';
    case 'workflow': return 'flow';
    case 'neutral': return 'person';
  }
}

export const STALE_LIST_THRESHOLD_MS = 5 * 60_000;

// Idade (ms) da lista do main quando ela está "defasada": o main não emite um
// evento de lista há ≥5min ENQUANTO algum sub-agent segue rodando — o progresso
// real pode estar nos cards dos sub-agents. Null quando qualquer condição falha
// (inclui lista vazia ou 100% concluída, que não enganam ninguém).
export function listStaleness(
  agent: { isMain: boolean; todos: Todo[]; todosUpdatedAt?: number },
  hasRunningSubAgent: boolean,
  now: number,
): number | null {
  if (!agent.isMain || agent.todosUpdatedAt === undefined) return null;
  if (agent.todos.length === 0) return null;
  if (!agent.todos.some(t => t.status !== 'completed')) return null;
  if (!hasRunningSubAgent) return null;
  const age = now - agent.todosUpdatedAt;
  return age >= STALE_LIST_THRESHOLD_MS ? age : null;
}

// Última atividade de um sub-agent rodando (ou do nó de Workflow). No primeiro
// minuto o ponto pulsando já basta; a partir de 10 min sem gravar nada vira
// alerta; esperando o próprio shell ou Monitor nunca é alerta.
export const QUIET_AFTER_MS = 60_000;
export const SILENT_AFTER_MS = 10 * 60_000;

export interface AgentQuiet {
  kind: 'quiet' | 'silent' | 'waiting';
  ms: number;
}

export function agentQuiet(
  agent: Pick<AgentTodos, 'isMain' | 'status' | 'updatedAt' | 'waitingSince'>,
  now: number,
): AgentQuiet | null {
  // O main parado esperando o usuário é o estado normal dele.
  if (agent.isMain || agent.status !== 'running' || !(agent.updatedAt > 0)) return null;
  if (agent.waitingSince !== undefined) {
    const ms = now - Math.max(agent.waitingSince, agent.updatedAt);
    return ms >= QUIET_AFTER_MS ? { kind: 'waiting', ms } : null;
  }
  const ms = now - agent.updatedAt;
  if (ms < QUIET_AFTER_MS) return null;
  return { kind: ms >= SILENT_AFTER_MS ? 'silent' : 'quiet', ms };
}

// Duração em minutos inteiros ("12m", "1h 5m"): a linha de atividade não pisca
// a cada segundo.
export function formatMinutes(ms: number): string {
  const totalMin = Math.floor(Math.max(0, ms) / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

// Tooltip da task: os horários que valem para o status atual, a descrição do
// TaskCreate e, por último, o "abrir no transcript" de quem é clicável.
export function todoTooltip(
  todo: Todo,
  opts: {
    now: number;
    locale: Locale;
    t: (key: MessageKey, params?: Record<string, string | number>) => string;
    clickable: boolean;
    timeZone?: string;
  },
): string {
  const time = (at: number) => formatResetTime(at, opts.now, opts.locale, opts.timeZone);
  const times: string[] = [];
  if (todo.createdAt !== undefined) times.push(opts.t('todo.createdAt', { time: time(todo.createdAt) }));
  if (todo.startedAt !== undefined && todo.status !== 'pending') {
    times.push(opts.t('todo.startedAt', { time: time(todo.startedAt) }));
  }
  if (todo.completedAt !== undefined && todo.status === 'completed') {
    times.push(opts.t('todo.completedAt', { time: time(todo.completedAt) }));
  }
  const lines = [times.join(' · '), todo.description ?? '', opts.clickable ? opts.t('todo.openSource') : ''];
  return lines.filter(l => l !== '').join('\n');
}

// Decide título e chips da faixa de perguntas pendentes. Fica aqui (e não no
// componente) porque o repo testa módulos puros do webview, não componentes.
export function pendingSummary(
  questions: PendingQuestion[],
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): { title: string; items: Array<{ chip?: string; text: string; line: number }> } | null {
  if (questions.length === 0) return null;
  const onlyPlan = questions.length === 1 && questions[0].kind === 'plan';
  // 85% das chamadas de AskUserQuestion trazem 1 so pergunta (medido em 320
  // chamadas reais) — a forma contada ("1 perguntas em aberto") erra a
  // concordancia no caso dominante. Singular dedicado so pra n===1, mesmo
  // mecanismo de caso especial que ja existia pro plano solitario; sem motor
  // de plural.
  const title = onlyPlan
    ? t('app.pendingPlanTitle')
    : questions.length === 1
      ? t('app.pendingQuestionTitle')
      : t('app.pendingQuestions', { n: questions.length });
  return {
    title,
    items: questions.map(q => {
      const chip = q.kind === 'plan' ? t('app.pendingPlanChip') : q.header;
      return { ...(chip ? { chip } : {}), text: q.text, line: q.line };
    }),
  };
}

// Ponte de dados (item 25): rótulo de cada limite de uso por kind. null para um
// kind que o painel não conhece; aí ele aparece como o engine o escreve.
export function limitLabelKey(kind: string): MessageKey | null {
  if (kind === 'five_hour') return 'usage.limit.fiveHour';
  if (kind === 'seven_day') return 'usage.limit.sevenDay';
  if (kind === 'spend_limit') return 'usage.limit.spend';
  return null;
}

const INTL_LOCALE: Record<Locale, string> = {
  en: 'en-US', 'pt-br': 'pt-BR', es: 'es', 'zh-cn': 'zh-CN', 'zh-tw': 'zh-TW',
};

// Hora de um instante no idioma do painel: só "HH:MM" quando cai no mesmo dia
// de `now`; com a data antes nos outros dias. `value` é um ISO 8601 ou um epoch
// em ms. String vazia quando não é uma data ou cai fora do intervalo de Date
// (±8,64e15 ms): um valor absurdo do arquivo da ponte não pode derrubar o
// painel. `timeZone` existe para os testes; o painel usa o fuso local.
export function formatResetTime(value: string | number, now: number, locale: Locale, timeZone?: string): string {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return '';
  const tag = INTL_LOCALE[locale] ?? 'en-US';
  const zone = timeZone !== undefined ? { timeZone } : {};
  const day = new Intl.DateTimeFormat(tag, { ...zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = new Intl.DateTimeFormat(tag, { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  if (day.format(at) === day.format(now)) return time;
  return `${new Intl.DateTimeFormat(tag, { ...zone, day: '2-digit', month: '2-digit' }).format(at)} ${time}`;
}

// "lido às 03:05" hoje; "lido em 04/10 às 03:05" em outro dia. null para data inválida.
export function formatReadAt(
  value: string | number, now: number, locale: Locale, timeZone?: string,
): { key: MessageKey; params: Record<string, string> } | null {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return null;
  const tag = INTL_LOCALE[locale] ?? 'en-US';
  const zone = timeZone !== undefined ? { timeZone } : {};
  const day = new Intl.DateTimeFormat(tag, { ...zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = new Intl.DateTimeFormat(tag, { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  if (day.format(at) === day.format(now)) return { key: 'usage.limitsReadAt', params: { time } };
  const date = new Intl.DateTimeFormat(tag, { ...zone, day: '2-digit', month: '2-digit' }).format(at);
  return { key: 'usage.limitsReadAtDay', params: { date, time } };
}

// Tempo decorrido em minutos, com "<1m" abaixo de um minuto.
export function formatAgo(ms: number): string {
  return ms < 60_000 ? '<1m' : formatMinutes(ms);
}

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

// Linha dos shells em background no card (0.30): quantos e há quanto tempo o
// mais antigo roda. Um shell sem hora de lançamento não conta para o "mais antigo".
export function shellsSummary(shells: BackgroundShell[] | undefined, now: number, t: Translate): string | null {
  if (!shells || shells.length === 0) return null;
  const starts = shells.map(s => s.startedAt).filter(at => at > 0);
  const oldest = starts.length > 0 ? now - Math.min(...starts) : 0;
  const d = formatAgo(oldest);
  return shells.length === 1
    ? t('agent.shells.one', { d })
    : t('agent.shells', { count: shells.length, d });
}

// Tooltip da linha: um shell por linha (rótulo, há quanto tempo roda, a última
// saída) e a explicação no fim.
export function shellsTooltip(shells: BackgroundShell[], now: number, t: Translate): string {
  const lines = shells.map(s => {
    const label = s.label !== '' ? s.label : s.id;
    const parts = [s.startedAt > 0 ? t('agent.shells.item', { label, d: formatAgo(now - s.startedAt) }) : label];
    if (s.outputAt !== undefined) parts.push(t('agent.shells.output', { d: formatAgo(now - s.outputAt) }));
    return parts.join(' · ');
  });
  return [...lines, t('agent.shells.hint')].join('\n');
}

// Texto do rodapé da ponte para cada estado.
export function bridgeTextKey(status: BridgeStatus): MessageKey {
  switch (status) {
    case 'off': return 'usage.bridge.off';
    case 'active': return 'usage.bridge.active';
    case 'next-session': return 'usage.bridge.nextSession';
    case 'silent': return 'usage.bridge.silent';
  }
}

// pt-BR e es flexionam: "1 ativa", "2 ativas".
export function activeBadgeKey(count: number): MessageKey {
  return count === 1 ? 'agent.activeBadge.one' : 'agent.activeBadge';
}

// Status em texto, para temas com glyphs: 'text'.
export function statusGlyph(status: TodoStatus): string {
  return status === 'completed' ? '[x]' : status === 'in_progress' ? '[~]' : '[ ]';
}

// Comprimento do arco do anel de progresso. Minimo de 4px: um agente sem nada
// concluido ainda precisa de um traco que mostre onde o anel comeca.
export function ringDash(done: number, total: number, circumference: number): number {
  if (total <= 0 || done <= 0) return 4;
  return Math.max(4, Math.min(1, done / total) * circumference);
}

export interface UsageHeadline {
  ctxPct: number | null;
  models: { model: string; total: number }[];
  cacheRate: number | null;
}

// Mesmas contas da UsageTable (ctxPct com teto 1, cacheRate = read / total).
export function usageHeadline(usage: SessionUsage): UsageHeadline {
  const ctx = usage.context;
  const c = usage.cache;
  const cacheTotal = c ? c.input + c.read + c.creation : 0;
  return {
    ctxPct: ctx ? Math.min(ctx.tokens / ctx.limit, 1) : null,
    models: usage.byModel
      .map((m) => ({ model: m.model, total: m.input + m.output + m.cache }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 2),
    cacheRate: c && cacheTotal > 0 ? c.read / cacheTotal : null,
  };
}

export function todoSegments(todos: Todo[]): ('done' | 'run' | 'pend')[] {
  return todos.map((t) => (t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'run' : 'pend'));
}
