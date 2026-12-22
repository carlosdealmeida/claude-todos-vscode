import { describe, it, expect } from 'vitest';
import { formatCompact, shortModel, modelBadge, contextLevel, cacheLevel, formatDuration, summarizeTiming, completedTaskDurations, agentTotalTokens, agentTypeTone, listStaleness, pendingSummary, limitLabelKey, formatResetTime, bridgeTextKey, statusGlyph, ringDash, agentIcon, usageHeadline, todoSegments, activeBadgeKey, contextCountLabel, contextTitle, workflowProgress, runTokens, agentQuiet, formatMinutes, todoTooltip, shellsSummary, shellsTooltip, formatReadAt, formatAgo } from '../../src/webview/format';
import type { AgentTodos, Todo, TodoStatus, AgentUsage, PendingQuestion, ContextUsage, BackgroundShell } from '../../src/types';
import { createT } from '../../src/i18n/t';

describe('contextCountLabel / contextTitle', () => {
  const base: ContextUsage = { tokens: 300000, limit: 368203, window: 1000000, basis: 'session' };
  const params = { point: '368,2k', window: '1M' };

  it('marca com ~ o ponto vindo de compactação (session e remembered)', () => {
    expect(contextCountLabel(base)).toBe('300k/~368,2k');
    expect(contextCountLabel({ ...base, basis: 'remembered' })).toBe('300k/~368,2k');
  });
  it('config e sem base mostram o limite sem ~', () => {
    expect(contextCountLabel({ ...base, limit: 400000, basis: 'config' })).toBe('300k/400k');
    expect(contextCountLabel({ tokens: 300000, limit: 1000000 })).toBe('300k/1M');
  });
  it('o tooltip nomeia a origem do ponto e a janela', () => {
    expect(contextTitle(base)).toEqual({ key: 'usage.ctxPointSession', params });
    expect(contextTitle({ ...base, basis: 'remembered' })).toEqual({ key: 'usage.ctxPointRemembered', params });
    expect(contextTitle({ ...base, limit: 400000, basis: 'config' })).toEqual({
      key: 'usage.ctxPointConfig',
      params: { point: '400k', window: '1M' },
    });
  });
  it('sem base: título da janela exata só com source mod', () => {
    expect(contextTitle({ tokens: 1, limit: 1000000, source: 'mod' })).toEqual({ key: 'usage.ctxExactTitle' });
    expect(contextTitle({ tokens: 1, limit: 1000000 })).toBeUndefined();
  });
});

describe('activeBadgeKey', () => {
  it.each([
    ['pt-br', 1, '1 ativa'], ['pt-br', 2, '2 ativas'],
    ['es', 1, '1 activa'], ['es', 3, '3 activas'],
    ['en', 1, '1 active'], ['en', 2, '2 active'],
  ] as const)('%s, %d -> %s', (locale, count, text) => {
    expect(createT(locale)(activeBadgeKey(count), { count })).toBe(text);
  });
});

describe('usageHeadline', () => {
  it('contexto, dois maiores modelos e cache', () => {
    const h = usageHeadline({
      byModel: [
        { model: 'claude-sonnet-4-5', input: 10, output: 5, cache: 0 },
        { model: 'claude-opus-4-7', input: 100, output: 50, cache: 10 },
        { model: 'claude-haiku-4-5', input: 1, output: 1, cache: 0 },
      ],
      byAgent: [],
      context: { tokens: 142_000, limit: 200_000 },
      cache: { input: 15, read: 85, creation: 0 },
    });
    expect(h.ctxPct).toBeCloseTo(0.71);
    expect(h.models.map((m) => m.model)).toEqual(['claude-opus-4-7', 'claude-sonnet-4-5']);
    expect(h.models[0].total).toBe(160);
    expect(h.cacheRate).toBeCloseTo(0.85);
  });
  it('sem contexto e sem cache', () => {
    const h = usageHeadline({ byModel: [], byAgent: [] });
    expect(h.ctxPct).toBeNull();
    expect(h.cacheRate).toBeNull();
  });
});

describe('todoSegments', () => {
  it('um segmento por tarefa, na ordem', () => {
    expect(todoSegments([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }] as never))
      .toEqual(['done', 'run', 'pend']);
  });
});

describe('ringDash', () => {
  const C = 2 * Math.PI * 18;
  it('proporcional ao concluido', () => { expect(ringDash(1, 4, C)).toBeCloseTo(C / 4, 3); });
  it('zero tarefas ou zero concluidas mostra um traco minimo visivel', () => {
    expect(ringDash(0, 3, C)).toBe(4);
    expect(ringDash(0, 0, C)).toBe(4);
  });
  it('nunca passa do circulo', () => { expect(ringDash(5, 4, C)).toBeCloseTo(C, 3); });
});

describe('statusGlyph', () => {
  it.each([['completed', '[x]'], ['in_progress', '[~]'], ['pending', '[ ]']] as const)('%s -> %s', (s, g) => {
    expect(statusGlyph(s)).toBe(g);
  });
});

function todo(status: TodoStatus, startedAt?: number, completedAt?: number): Todo {
  const t: Todo = { content: status, activeForm: status, status };
  if (startedAt !== undefined) t.startedAt = startedAt;
  if (completedAt !== undefined) t.completedAt = completedAt;
  return t;
}

describe('formatCompact', () => {
  it('formats values below 1000 as-is', () => {
    expect(formatCompact(0)).toBe('0');
    expect(formatCompact(433)).toBe('433');
    expect(formatCompact(999)).toBe('999');
  });
  it('formats thousands with a comma decimal and k suffix', () => {
    expect(formatCompact(1000)).toBe('1k');
    expect(formatCompact(7361)).toBe('7,4k');
    expect(formatCompact(24580)).toBe('24,6k');
  });
  it('formats millions with M suffix', () => {
    expect(formatCompact(1_500_000)).toBe('1,5M');
    expect(formatCompact(2_000_000)).toBe('2M');
  });
  it('clamps negative/non-finite to 0', () => {
    expect(formatCompact(-5)).toBe('0');
    expect(formatCompact(NaN)).toBe('0');
  });
});

describe('formatDuration', () => {
  it('clamps zero, negative and non-finite to 0s', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(-5)).toBe('0s');
    expect(formatDuration(NaN)).toBe('0s');
  });
  it('shows 0s for sub-second durations', () => {
    expect(formatDuration(500)).toBe('0s');
  });
  it('shows whole seconds below a minute', () => {
    expect(formatDuration(45_000)).toBe('45s');
  });
  it('shows minutes and seconds below an hour', () => {
    expect(formatDuration(90_000)).toBe('1m 30s');
    expect(formatDuration(134_000)).toBe('2m 14s');
  });
  it('shows hours and minutes from an hour up', () => {
    expect(formatDuration(3_600_000)).toBe('1h 0m');
    expect(formatDuration(3_900_000)).toBe('1h 5m');
  });
});

describe('completedTaskDurations', () => {
  it('uses the observed span when startedAt is present', () => {
    expect(completedTaskDurations([todo('completed', 0, 60_000)])).toEqual([60_000]);
  });

  it('infers the start from the previous task completion when startedAt is missing', () => {
    const todos = [todo('completed', 0, 60_000), todo('completed', undefined, 90_000)];
    expect(completedTaskDurations(todos)).toEqual([60_000, 30_000]);
  });

  it('yields zero for tasks completed in the same batch', () => {
    const todos = [
      todo('completed', 0, 60_000),
      todo('completed', undefined, 60_000),
      todo('completed', undefined, 60_000),
    ];
    expect(completedTaskDurations(todos)).toEqual([60_000, 0, 0]);
  });

  it('returns undefined for tasks that are not completed', () => {
    const todos = [todo('pending'), todo('in_progress', 0), todo('completed', 0, 60_000)];
    expect(completedTaskDurations(todos)).toEqual([undefined, undefined, 60_000]);
  });

  it('yields zero for a first task that lacks a start', () => {
    expect(completedTaskDurations([todo('completed', undefined, 50_000)])).toEqual([0]);
  });
});

describe('summarizeTiming', () => {
  it('counts inferred durations in elapsed but not in the estimate average', () => {
    const todos = [todo('completed', 0, 60_000), todo('completed', undefined, 90_000), todo('pending')];
    const r = summarizeTiming(todos, 999_999);
    expect(r.elapsedMs).toBe(90_000);   // 60_000 observado + 30_000 inferido
    expect(r.estimateMs).toBe(60_000);  // média só do observado (60_000) × 1 pendente
  });

  it('sums completed task durations into elapsedMs', () => {
    const r = summarizeTiming([todo('completed', 0, 60_000)], 999_999);
    expect(r.elapsedMs).toBe(60_000);
  });

  it('includes the live elapsed of an in_progress task', () => {
    const r = summarizeTiming(
      [todo('completed', 0, 60_000), todo('in_progress', 100_000)],
      130_000,
    );
    expect(r.elapsedMs).toBe(90_000); // 60_000 + (130_000 - 100_000)
  });

  it('has no estimate without a measurable completed task', () => {
    const r = summarizeTiming([todo('in_progress', 0)], 30_000);
    expect(r.hasEstimate).toBe(false);
    expect(r.estimateMs).toBe(0);
    expect(r.elapsedMs).toBe(30_000);
  });

  it('estimates remaining as average completed duration times remaining count', () => {
    const r = summarizeTiming(
      [todo('completed', 0, 40_000), todo('completed', 40_000, 120_000), todo('pending'), todo('pending')],
      999_999,
    );
    expect(r.hasEstimate).toBe(true);
    expect(r.estimateMs).toBe(120_000); // avg (40_000+80_000)/2 = 60_000 * 2 restantes
    expect(r.elapsedMs).toBe(120_000);
  });

  it('counts the remaining estimate down as the in_progress task runs', () => {
    // avg concluída = 60s; pendente contribui 60s; a ativa contribui max(0, 60s - decorrido dela)
    const todos = [todo('completed', 0, 60_000), todo('in_progress', 1_000_000), todo('pending')];
    const early = summarizeTiming(todos, 1_020_000); // 20s na ativa → 40_000 + 60_000
    const later = summarizeTiming(todos, 1_050_000); // 50s na ativa → 10_000 + 60_000
    expect(early.estimateMs).toBe(100_000);
    expect(later.estimateMs).toBe(70_000);
    expect(later.estimateMs).toBeLessThan(early.estimateMs);
  });

  it('floors the active task share at zero when it exceeds the average', () => {
    const todos = [todo('completed', 0, 60_000), todo('in_progress', 1_000_000), todo('pending')];
    const over = summarizeTiming(todos, 1_200_000); // 200s na ativa (>60s) → 0 + 60_000 pendente
    expect(over.estimateMs).toBe(60_000);
  });

  it('clamps out-of-order timestamps to zero', () => {
    const r = summarizeTiming([todo('completed', 100_000, 50_000)], 999_999);
    expect(r.elapsedMs).toBe(0);
  });

  it('ignores tasks without startedAt in elapsed and estimate base', () => {
    const r = summarizeTiming(
      [todo('completed', undefined, 60_000), todo('in_progress', 0)],
      30_000,
    );
    expect(r.elapsedMs).toBe(30_000); // só a in_progress conta
    expect(r.hasEstimate).toBe(false); // nenhuma completed mensurável
  });
});

describe('shortModel', () => {
  it('strips the claude- prefix', () => {
    expect(shortModel('claude-opus-4-8')).toBe('opus-4-8');
  });
  it('strips a legacy date suffix', () => {
    expect(shortModel('claude-3-5-sonnet-20241022')).toBe('3-5-sonnet');
  });
  it('strips the date but keeps the [1m] suffix', () => {
    expect(shortModel('claude-sonnet-4-5-20250929[1m]')).toBe('sonnet-4-5[1m]');
  });
  it('passes through an already-short id', () => {
    expect(shortModel('opus-4-8')).toBe('opus-4-8');
  });
});

describe('modelBadge', () => {
  it('main: shows whenever a model exists', () => {
    expect(modelBadge('claude-opus-4-8', undefined, true)).toBe('opus-4-8');
  });
  it('main: null without a model', () => {
    expect(modelBadge(undefined, undefined, true)).toBeNull();
  });
  it('sub-agent: hidden when equal to the main model', () => {
    expect(modelBadge('claude-opus-4-8', 'claude-opus-4-8', false)).toBeNull();
  });
  it('sub-agent: shown when it differs from the main model', () => {
    expect(modelBadge('claude-sonnet-4-5', 'claude-opus-4-8', false)).toBe('sonnet-4-5');
  });
  it('sub-agent: shown when the main has no reference model', () => {
    expect(modelBadge('claude-sonnet-4-5', undefined, false)).toBe('sonnet-4-5');
  });
  it('sub-agent: null without a model', () => {
    expect(modelBadge(undefined, 'claude-opus-4-8', false)).toBeNull();
  });
});

describe('contextLevel', () => {
  it('is ok below 60%', () => {
    expect(contextLevel(0)).toBe('ok');
    expect(contextLevel(0.59)).toBe('ok');
  });
  it('is warn from 60% up to (but not including) 85%', () => {
    expect(contextLevel(0.60)).toBe('warn');
    expect(contextLevel(0.84)).toBe('warn');
  });
  it('is danger at 85% and above', () => {
    expect(contextLevel(0.85)).toBe('danger');
    expect(contextLevel(1)).toBe('danger');
  });
  it('treats values above 1 as danger', () => {
    expect(contextLevel(1.5)).toBe('danger');
  });
});

describe('cacheLevel', () => {
  it('is good at 75% and above', () => {
    expect(cacheLevel(1)).toBe('good');
    expect(cacheLevel(0.75)).toBe('good');
  });
  it('is mid from 50% up to (but not including) 75%', () => {
    expect(cacheLevel(0.74)).toBe('mid');
    expect(cacheLevel(0.50)).toBe('mid');
  });
  it('is low below 50%', () => {
    expect(cacheLevel(0.49)).toBe('low');
    expect(cacheLevel(0)).toBe('low');
  });
});

describe('agentTotalTokens', () => {
  const byAgent: AgentUsage[] = [
    {
      agentId: 'a1', name: 'sub', isMain: false,
      models: [
        { model: 'claude-opus-4-8', input: 100, output: 50, cache: 1000 },
        { model: 'claude-haiku-4-5', input: 10, output: 5, cache: 0 },
      ],
    },
    { agentId: 'vazio', name: 'v', isMain: false, models: [] },
  ];

  it('sums input + output + cache across models', () => {
    expect(agentTotalTokens(byAgent, 'a1')).toBe(1165);
  });

  it('returns null for an agent without usage or unknown agent', () => {
    expect(agentTotalTokens(byAgent, 'vazio')).toBeNull();
    expect(agentTotalTokens(byAgent, 'nope')).toBeNull();
    expect(agentTotalTokens(undefined, 'a1')).toBeNull();
  });

  it('sums a single-model agent', () => {
    const one: AgentUsage[] = [{ agentId: 'x', name: 'x', isMain: false, models: [{ model: 'claude-haiku-4-5', input: 7, output: 3, cache: 90 }] }];
    expect(agentTotalTokens(one, 'x')).toBe(100);
  });
});

describe('agentIcon', () => {
  it.each([
    ['Explore', 'search'], ['Plan', 'list'], ['general-purpose', 'bolt'], ['revisor-custom', 'person'],
  ] as const)('%s -> %s', (agentType, icon) => {
    expect(agentIcon({ isMain: false, agentType })).toBe(icon);
  });
  it('o Main tem icone proprio, mesmo com tipo', () => {
    expect(agentIcon({ isMain: true })).toBe('star');
    expect(agentIcon({ isMain: true, agentType: 'Plan' })).toBe('star');
  });
  it('sub-agent sem tipo conhecido cai no neutro, como o badge', () => {
    expect(agentIcon({ isMain: false })).toBe('person');
  });
});

describe('agentTypeTone', () => {
  it('maps known types to their tone, case-insensitive', () => {
    expect(agentTypeTone('Explore')).toBe('explore');
    expect(agentTypeTone('Plan')).toBe('plan');
    expect(agentTypeTone('general-purpose')).toBe('general');
  });

  it('falls back to neutral for custom types', () => {
    expect(agentTypeTone('claude-code-guide')).toBe('neutral');
    expect(agentTypeTone('statusline-setup')).toBe('neutral');
  });

  it('maps empty string to neutral', () => {
    expect(agentTypeTone('')).toBe('neutral');
  });
});

describe('listStaleness', () => {
  const NOW = Date.parse('2026-07-16T12:00:00.000Z');
  const base = {
    isMain: true,
    todosUpdatedAt: NOW - 17 * 60_000,
    todos: [todo('completed'), todo('in_progress')],
  };

  it('returns the age when every condition holds', () => {
    expect(listStaleness(base, true, NOW)).toBe(17 * 60_000);
  });

  it('returns null below the 5-minute threshold', () => {
    expect(listStaleness({ ...base, todosUpdatedAt: NOW - 4 * 60_000 }, true, NOW)).toBeNull();
  });

  it('returns null without a running sub-agent', () => {
    expect(listStaleness(base, false, NOW)).toBeNull();
  });

  it('returns null for non-main agents', () => {
    expect(listStaleness({ ...base, isMain: false }, true, NOW)).toBeNull();
  });

  it('returns null without todosUpdatedAt', () => {
    expect(listStaleness({ ...base, todosUpdatedAt: undefined }, true, NOW)).toBeNull();
  });

  it('returns null when the list is empty or fully completed', () => {
    expect(listStaleness({ ...base, todos: [] }, true, NOW)).toBeNull();
    expect(listStaleness({ ...base, todos: [todo('completed')] }, true, NOW)).toBeNull();
  });
});

describe('pendingSummary', () => {
  const t = (k: string, p?: Record<string, string | number>) =>
    p ? `${k}:${JSON.stringify(p)}` : k;

  it('devolve null quando nao ha pendencia', () => {
    expect(pendingSummary([], t)).toBeNull();
  });

  it('usa o titulo de perguntas com a contagem', () => {
    const out = pendingSummary([
      { kind: 'question', header: 'A', text: 'P1', line: 1 },
      { kind: 'question', text: 'P2', line: 1 },
    ], t)!;
    expect(out.title).toBe('app.pendingQuestions:{"n":2}');
    expect(out.items).toEqual([
      { chip: 'A', text: 'P1', line: 1 },
      { text: 'P2', line: 1 },
    ]);
  });

  it('uma unica pergunta usa o titulo no singular, nao a forma contada', () => {
    const out = pendingSummary([{ kind: 'question', header: 'A', text: 'P1', line: 1 }], t)!;
    expect(out.title).toBe('app.pendingQuestionTitle');
    expect(out.items).toEqual([{ chip: 'A', text: 'P1', line: 1 }]);
  });

  it('plano unico usa titulo e chip proprios', () => {
    const out = pendingSummary([{ kind: 'plan', text: '## Plano', line: 7 }], t)!;
    expect(out.title).toBe('app.pendingPlanTitle');
    expect(out.items).toEqual([{ chip: 'app.pendingPlanChip', text: '## Plano', line: 7 }]);
  });
});

describe('limitLabelKey', () => {
  it('maps the known kinds and leaves the others raw', () => {
    expect(limitLabelKey('five_hour')).toBe('usage.limit.fiveHour');
    expect(limitLabelKey('seven_day')).toBe('usage.limit.sevenDay');
    expect(limitLabelKey('spend_limit')).toBe('usage.limit.spend');
    expect(limitLabelKey('seven_day_opus')).toBeNull();
  });
});

describe('formatResetTime', () => {
  const NOW = Date.parse('2026-10-05T14:05:00Z');
  it('shows only the time on the same day', () => {
    expect(formatResetTime('2026-10-05T20:40:00.000Z', NOW, 'pt-br', 'UTC')).toBe('20:40');
  });
  it('puts the date first on another day, in the panel language', () => {
    expect(formatResetTime('2026-10-12T12:00:00.000Z', NOW, 'pt-br', 'UTC')).toBe('12/10 12:00');
    expect(formatResetTime('2026-10-12T12:00:00.000Z', NOW, 'en', 'UTC')).toBe('10/12 12:00');
  });
  it('returns an empty string for an invalid date', () => {
    expect(formatResetTime('nope', NOW, 'en', 'UTC')).toBe('');
  });
  it('accepts an epoch number and returns an empty string out of the Date range', () => {
    expect(formatResetTime(Date.parse('2026-10-05T20:40:00.000Z'), NOW, 'pt-br', 'UTC')).toBe('20:40');
    expect(formatResetTime(8.64e15 + 1, NOW, 'en', 'UTC')).toBe('');
    expect(formatResetTime(1e20, NOW, 'en', 'UTC')).toBe('');
  });
});

describe('bridgeTextKey', () => {
  it('has a text for every state', () => {
    expect(bridgeTextKey('off')).toBe('usage.bridge.off');
    expect(bridgeTextKey('active')).toBe('usage.bridge.active');
    expect(bridgeTextKey('next-session')).toBe('usage.bridge.nextSession');
    expect(bridgeTextKey('silent')).toBe('usage.bridge.silent');
  });
});

describe('Workflow: tom, icone, progresso e tokens da run', () => {
  it('tom e icone do no da run', () => {
    expect(agentTypeTone('workflow')).toBe('workflow');
    expect(agentIcon({ isMain: false, agentType: 'workflow' })).toBe('flow');
  });

  const run = (workflow?: AgentTodos['workflow']) => ({ workflow }) as AgentTodos;
  it('workflowProgress com fase', () => {
    expect(workflowProgress(run({ phase: 'Escrever', done: 1, total: 2 }))).toEqual({
      key: 'agent.workflowProgress', params: { phase: 'Escrever', done: 1, total: 2 },
    });
  });
  it('workflowProgress sem fase', () => {
    expect(workflowProgress(run({ done: 0, total: 3 }))).toEqual({
      key: 'agent.workflowProgressNoPhase', params: { phase: undefined, done: 0, total: 3 },
    });
  });
  it('workflowProgress e null sem workflow', () => {
    expect(workflowProgress(run())).toBeNull();
  });

  const usage = (agentId: string, n: number): AgentUsage => ({ agentId, name: agentId, isMain: false, models: [{ model: 'claude-haiku-5-5', input: n, output: 0, cache: 0 }] });
  it('runTokens soma os filhos com uso', () => {
    expect(runTokens([usage('a', 100), usage('b', 50), usage('z', 9)], ['a', 'b'])).toBe(150);
    expect(runTokens([usage('a', 100)], ['a', 'b'])).toBe(100);
  });
  it('runTokens e null sem uso dos filhos', () => {
    expect(runTokens([usage('z', 9)], ['a', 'b'])).toBeNull();
    expect(runTokens(undefined, ['a'])).toBeNull();
    expect(runTokens([usage('a', 1)], [])).toBeNull();
  });
});

describe('formatMinutes', () => {
  it('shows whole minutes, then hours and minutes, without seconds', () => {
    expect(formatMinutes(60_000)).toBe('1m');
    expect(formatMinutes(12 * 60_000 + 59_000)).toBe('12m');
    expect(formatMinutes(65 * 60_000)).toBe('1h 5m');
  });
});

describe('agentQuiet', () => {
  const NOW = Date.parse('2026-12-21T15:00:00Z');
  const min = (m: number) => NOW - m * 60_000;
  const sub = (o: Partial<AgentTodos> = {}) =>
    ({ isMain: false, status: 'running' as const, updatedAt: min(0), ...o });

  it('says nothing in the first minute of silence', () => {
    expect(agentQuiet(sub({ updatedAt: NOW - 59_000 }), NOW)).toBeNull();
  });

  it('is quiet from 1 to 10 minutes', () => {
    expect(agentQuiet(sub({ updatedAt: min(1) }), NOW)).toEqual({ kind: 'quiet', ms: 60_000 });
    expect(agentQuiet(sub({ updatedAt: min(9.9) }), NOW)?.kind).toBe('quiet');
  });

  it('is silent from 10 minutes on', () => {
    expect(agentQuiet(sub({ updatedAt: min(10) }), NOW)).toEqual({ kind: 'silent', ms: 600_000 });
  });

  it('a waiting agent is never an alert, and counts from the warning', () => {
    expect(agentQuiet(sub({ updatedAt: min(40), waitingSince: min(25) }), NOW)).toEqual({ kind: 'waiting', ms: 25 * 60_000 });
    expect(agentQuiet(sub({ updatedAt: min(5), waitingSince: min(5) }), NOW)?.kind).toBe('waiting');
    expect(agentQuiet(sub({ updatedAt: min(0.5), waitingSince: min(0.5) }), NOW)).toBeNull();
  });

  it('leaves out the main agent, finished agents and agents without a write time', () => {
    expect(agentQuiet(sub({ isMain: true, updatedAt: min(30) }), NOW)).toBeNull();
    expect(agentQuiet(sub({ status: 'completed', updatedAt: min(30) }), NOW)).toBeNull();
    expect(agentQuiet(sub({ status: undefined, updatedAt: min(30) }), NOW)).toBeNull();
    expect(agentQuiet(sub({ updatedAt: 0 }), NOW)).toBeNull();
  });

  it('a write time in the future says nothing', () => {
    expect(agentQuiet(sub({ updatedAt: NOW + 3_600_000 }), NOW)).toBeNull();
  });
});

describe('todoTooltip', () => {
  const NOW = Date.parse('2026-12-21T15:00:00Z');
  const at = (hhmm: string) => Date.parse(`2026-12-21T${hhmm}:00Z`);
  const t = createT('pt-br');
  const tip = (todo: Partial<Todo>, clickable = true) =>
    todoTooltip({ content: 'x', activeForm: 'X', status: 'pending', ...todo } as Todo, { now: NOW, locale: 'pt-br', t, clickable, timeZone: 'UTC' });

  it('lists the times the task has, then the open hint', () => {
    expect(tip({ status: 'completed', createdAt: at('14:02'), startedAt: at('14:05'), completedAt: at('14:20') }))
      .toBe('Criada 14:02 · Começou 14:05 · Concluída 14:20\nAbrir no transcript');
  });

  it('shows only the times that fit the current status', () => {
    expect(tip({ status: 'in_progress', createdAt: at('14:02'), startedAt: at('14:05'), completedAt: at('14:20') }))
      .toBe('Criada 14:02 · Começou 14:05\nAbrir no transcript');
    expect(tip({ status: 'pending', createdAt: at('14:02'), startedAt: at('14:05') }))
      .toBe('Criada 14:02\nAbrir no transcript');
  });

  it('puts the date in front of a time from another day', () => {
    expect(tip({ createdAt: Date.parse('2026-12-20T09:00:00Z') })).toBe('Criada 20/12 09:00\nAbrir no transcript');
  });

  it('adds the description on its own line', () => {
    expect(tip({ createdAt: at('14:02'), description: 'Reproduzir com a conta de teste' }))
      .toBe('Criada 14:02\nReproduzir com a conta de teste\nAbrir no transcript');
  });

  it('without a source line there is no open hint, and without anything it is empty', () => {
    expect(tip({ createdAt: at('14:02') }, false)).toBe('Criada 14:02');
    expect(tip({}, false)).toBe('');
    expect(tip({})).toBe('Abrir no transcript');
  });
});

describe('formatAgo', () => {
  it('reads "<1m" under a minute and formatMinutes from there', () => {
    expect(formatAgo(0)).toBe('<1m');
    expect(formatAgo(59_000)).toBe('<1m');
    expect(formatAgo(60_000)).toBe('1m');
    expect(formatAgo(-5_000)).toBe('<1m');
    expect(formatAgo(90 * 60_000)).toBe('1h 30m');
  });
});

describe('background shells line (0.30)', () => {
  const NOW = Date.parse('2026-12-22T12:00:00Z');
  const min = (m: number) => NOW - m * 60_000;
  const shell = (over: Partial<BackgroundShell>): BackgroundShell => ({ id: 'b1', label: 'Roda o build', startedAt: min(12), ...over });
  const t = createT('pt-br');

  it('no shells, no line', () => {
    expect(shellsSummary(undefined, NOW, t)).toBeNull();
    expect(shellsSummary([], NOW, t)).toBeNull();
  });

  it('one shell, and many with the oldest', () => {
    expect(shellsSummary([shell({})], NOW, t)).toBe('1 shell em background · há 12m');
    expect(shellsSummary([shell({ startedAt: min(4) }), shell({ id: 'b2', startedAt: min(30) })], NOW, t))
      .toBe('2 shells em background · o mais antigo há 30m');
  });

  it('a shell without launch time does not count as the oldest; all without it reads "<1m"', () => {
    expect(shellsSummary([shell({ startedAt: 0 }), shell({ id: 'b2', startedAt: min(3) })], NOW, t))
      .toBe('2 shells em background · o mais antigo há 3m');
    expect(shellsSummary([shell({ startedAt: 0 })], NOW, t)).toBe('1 shell em background · há <1m');
  });

  it('the tooltip has one line per shell, with the output time when known, then the hint', () => {
    const tip = shellsTooltip([
      shell({ outputAt: NOW - 20_000 }),
      shell({ id: 'b2', label: 'Espera o CI', startedAt: min(4), outputAt: min(4) }),
      shell({ id: 'b3', label: '', startedAt: 0 }),
    ], NOW, t);
    expect(tip.split('\n')).toEqual([
      'Roda o build · há 12m · saída há <1m',
      'Espera o CI · há 4m · saída há 4m',
      'b3',
      t('agent.shells.hint'),
    ]);
  });
});

describe('formatReadAt', () => {
  const NOW = Date.parse('2026-10-05T14:05:00Z');
  it('today: only the time; another day: date and time apart', () => {
    expect(formatReadAt('2026-10-05T03:05:00Z', NOW, 'pt-br', 'UTC')).toEqual({ key: 'usage.limitsReadAt', params: { time: '03:05' } });
    expect(formatReadAt('2026-10-04T03:05:00Z', NOW, 'pt-br', 'UTC')).toEqual({ key: 'usage.limitsReadAtDay', params: { date: '04/10', time: '03:05' } });
    expect(createT('pt-br')('usage.limitsReadAtDay', { date: '04/10', time: '03:05' })).toBe('lido em 04/10 às 03:05');
  });
  it('an invalid date gives null', () => {
    expect(formatReadAt('nope', NOW, 'en', 'UTC')).toBeNull();
  });
});
