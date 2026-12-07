import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SnapshotService } from '../../src/services/snapshotService';
import { CompactionPointsStore } from '../../src/services/compactionPoints';
import type { PendingQuestion, RateLimitsReading } from '../../src/types';
import type { LiveSession } from '../../src/services/liveSessions';
import type { BridgeFile } from '../../src/bridgeMod/state';

const usageStub = {
  usageForSession: () => ({ byModel: [], byAgent: [] }),
};

function makeParser(opts: {
  mtimes: Record<string, number | null>;
  titles?: Record<string, string | null>;
  awaitingInput?: 'question' | 'plan' | null;
  pendingQuestions?: PendingQuestion[];
}) {
  const agentsFor = (sessionId: string) => [
    { sessionId, agentId: sessionId, name: 'Main agent', isMain: true, todos: [], updatedAt: 0 },
  ];
  return {
    transcriptMtime: (sessionId: string, _cwd: string) => opts.mtimes[sessionId] ?? null,
    transcriptActivityAt: (sessionId: string, _cwd: string) => opts.mtimes[sessionId] ?? null,
    readSessionTitle: (sessionId: string, _cwd: string) => opts.titles?.[sessionId] ?? null,
    listForSession: (sessionId: string) => agentsFor(sessionId),
    listSessionDetail: (sessionId: string) => ({
      agents: agentsFor(sessionId),
      awaitingInput: opts.awaitingInput ?? null,
      pendingQuestions: opts.pendingQuestions ?? [],
      listToolUsed: true,
    }),
  };
}

// Parser sem agentes com tasks (sessão que ainda não chamou TodoWrite/TaskCreate).
function makeParserNoAgents(mtimes: Record<string, number | null>) {
  return {
    transcriptMtime: (sessionId: string, _cwd: string) => mtimes[sessionId] ?? null,
    transcriptActivityAt: (sessionId: string, _cwd: string) => mtimes[sessionId] ?? null,
    readSessionTitle: (_sessionId: string, _cwd: string) => null,
    listForSession: (_sessionId: string) => [],
    listSessionDetail: (_sessionId: string) => ({ agents: [], awaitingInput: null, pendingQuestions: [], listToolUsed: false }),
  };
}

const newModelUsage = {
  usageForSession: () => ({
    byModel: [],
    byAgent: [{ agentId: 'a', name: 'Main agent', isMain: true, models: [], currentModel: 'claude-fable-5-1', currentVersion: '2.1.261' }],
  }),
};
const resolverA = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };

describe('SnapshotService', () => {
  // O transcript muda de pasta quando a sessão entra num worktree, e o registro
  // antigo da raiz continua no bridge apontando para o lugar de onde ele saiu.
  describe('sessão com mais de um registro', () => {
    const records = [
      { cwd: '/p/.claude/worktrees/x', sessionId: 's', terminalPid: null, startedAt: 2 },
      { cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 },
    ];
    const parserAt = (transcriptCwd: string) => ({
      ...makeParser({ mtimes: {} }),
      transcriptActivityAt: (_sessionId: string, cwd: string) => (cwd === transcriptCwd ? 1000 : null),
    });

    it('usa o registro cujo transcript existe, mesmo que não seja o primeiro', () => {
      const svc = new SnapshotService({ resolveCandidates: () => records } as any, parserAt('/p') as any, usageStub as any);
      expect(svc.listSessions().map(s => s.cwd)).toEqual(['/p']);
    });

    it('não repete a sessão quando dois registros acham o transcript', () => {
      const parser = { ...makeParser({ mtimes: {} }), transcriptActivityAt: () => 1000 };
      const svc = new SnapshotService({ resolveCandidates: () => records } as any, parser as any, usageStub as any);
      expect(svc.listSessions().map(s => s.cwd)).toEqual(['/p/.claude/worktrees/x']);
    });
  });

  it('returns null when no session has a transcript', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { a: null } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.build()).toBeNull();
  });

  it('picks the session with the most recent transcript mtime', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'old', terminalPid: null, startedAt: 9 },
        { cwd: '/p', sessionId: 'new', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { old: 1000, new: 5000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    const snap = svc.build()!;
    expect(snap.sessionId).toBe('new');
    expect(snap.pinned).toBe(false);
  });

  it('honors a pinned session that still has a transcript', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'new', terminalPid: null, startedAt: 1 },
        { cwd: '/p', sessionId: 'pinnedone', terminalPid: null, startedAt: 2 },
      ],
    };
    const parser = makeParser({ mtimes: { new: 5000, pinnedone: 1000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    svc.setPinnedSession('pinnedone');
    const snap = svc.build()!;
    expect(snap.sessionId).toBe('pinnedone');
    expect(snap.pinned).toBe(true);
  });

  it('falls back to auto when the pinned session has no transcript', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'new', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { new: 5000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    svc.setPinnedSession('gone');
    const snap = svc.build()!;
    expect(snap.sessionId).toBe('new');
    expect(snap.pinned).toBe(false);
  });

  it('uses the ai-title, with a fallback when absent', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'wxyz5678aaaa', terminalPid: null, startedAt: 2 },
        { cwd: '/p', sessionId: 'abcd1234efgh', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({
      mtimes: { wxyz5678aaaa: 5000, abcd1234efgh: 4000 },
      titles: { wxyz5678aaaa: 'Minha sessão' },
    });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    const sessions = svc.listSessions();
    expect(sessions[0].title).toBe('Minha sessão');
    expect(sessions[1].title).toBe('Session · abcd1234');
  });

  it('listSessions is sorted by mtime descending', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'mid', terminalPid: null, startedAt: 1 },
        { cwd: '/p', sessionId: 'newest', terminalPid: null, startedAt: 1 },
        { cwd: '/p', sessionId: 'oldest', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { mid: 2000, newest: 3000, oldest: 1000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.listSessions().map(s => s.sessionId)).toEqual(['newest', 'mid', 'oldest']);
  });

  it('computes usage even when there are no todos, synthesizing the main agent', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'sess', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = {
      transcriptMtime: () => 1000,
      transcriptActivityAt: () => 1000,
      readSessionTitle: () => null,
      listForSession: () => [], // no TodoWrite yet → no agents
      listSessionDetail: () => ({ agents: [], awaitingInput: null, pendingQuestions: [], listToolUsed: false }),
    };
    let receivedAgents: any[] | undefined;
    const usage = {
      usageForSession: (_s: string, _c: string, agents: any[]) => {
        receivedAgents = agents;
        return { byModel: [{ model: 'claude-opus-4-8', input: 1, output: 2, cache: 3 }], byAgent: [] };
      },
    };
    const svc = new SnapshotService(resolver as any, parser as any, usage as any);
    const snap = svc.build()!;

    // visible agents stay empty (UI shows the "awaiting tasks" state)
    expect(snap.agents).toEqual([]);
    // but usage still computed, from a synthesized main agent
    expect(snap.usage?.byModel[0].model).toBe('claude-opus-4-8');
    expect(receivedAgents).toEqual([
      expect.objectContaining({ agentId: 'sess', isMain: true }),
    ]);
  });

  it('includes the main agent in usage when only sub-agents are listed', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'sess', terminalPid: null, startedAt: 1 }] };
    const sub = { sessionId: 'sess', agentId: 'a1', name: 'Explore', isMain: false, todos: [], updatedAt: 1 };
    const parser = {
      transcriptMtime: () => 1000,
      transcriptActivityAt: () => 1000,
      readSessionTitle: () => null,
      listForSession: () => [sub],
      listSessionDetail: () => ({ agents: [sub], awaitingInput: null, pendingQuestions: [], listToolUsed: false }),
    };
    let received: any[] | undefined;
    const usage = {
      usageForSession: (_s: string, _c: string, agents: any[]) => { received = agents; return { byModel: [], byAgent: [] }; },
    };
    new SnapshotService(resolver as any, parser as any, usage as any).build();
    expect(received!.map(a => [a.agentId, a.isMain])).toEqual([['sess', true], ['a1', false]]);
  });

  it('activeCwd returns the cwd of the session that would be displayed', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/work/api', sessionId: 'api-1', terminalPid: null, startedAt: 1 },
        { cwd: '/work/web', sessionId: 'web-1', terminalPid: null, startedAt: 2 },
      ],
    };
    const parser = makeParser({ mtimes: { 'api-1': 1000, 'web-1': 5000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.activeCwd()).toBe('/work/web');
  });

  it('activeCwd honors the pinned session', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/work/api', sessionId: 'api-1', terminalPid: null, startedAt: 1 },
        { cwd: '/work/web', sessionId: 'web-1', terminalPid: null, startedAt: 2 },
      ],
    };
    const parser = makeParser({ mtimes: { 'api-1': 1000, 'web-1': 5000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    svc.setPinnedSession('api-1');
    expect(svc.activeCwd()).toBe('/work/api');
  });

  it('activeCwd returns null when there is no session', () => {
    const resolver = { resolveCandidates: () => [] };
    const parser = makeParser({ mtimes: {} });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.activeCwd()).toBeNull();
  });

  it('attaches usage from the usageParser', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { a: 1000 } });
    const usage = {
      usageForSession: () => ({
        byModel: [{ model: 'claude-opus-4-8', input: 1, output: 2, cache: 3 }],
        byAgent: [],
      }),
    };
    const svc = new SnapshotService(resolver as any, parser as any, usage as any);
    const snap = svc.build()!;
    expect(snap.usage?.byModel[0].model).toBe('claude-opus-4-8');
  });

  it('exposes awaitingInput on the snapshot when the parser reports a pending wait', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { a: 1000 }, awaitingInput: 'question' });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.build()!.awaitingInput).toBe('question');
  });

  it('omits awaitingInput when there is no pending wait', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 },
      ],
    };
    const parser = makeParser({ mtimes: { a: 1000 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect('awaitingInput' in svc.build()!).toBe(false);
  });

  it('propaga pendingQuestions quando ha pendencia', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({
      mtimes: { a: 10 },
      pendingQuestions: [{ kind: 'question', header: 'H', text: 'Q', line: 3 }],
    });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.build()?.pendingQuestions).toEqual([
      { kind: 'question', header: 'H', text: 'Q', line: 3 },
    ]);
  });

  it('omite pendingQuestions quando a lista e vazia', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { a: 10 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.build()).not.toHaveProperty('pendingQuestions');
  });

  const liveMap = (ids: Record<string, { name?: string; nameSource?: string }>) => () =>
    new Map(Object.entries(ids).map(([sessionId, extra]) => [
      sessionId, { pid: 1, sessionId, cwd: '/p', ...extra },
    ]));

  const namesStub = () => {
    const store: Record<string, string> = {};
    return {
      get: (id: string) => store[id],
      entries: () => ({ ...store }),
      remember: (id: string, name: string) => { store[id] = name; },
      prune: () => {},
    };
  };

  it('marca alive nas sessoes do registro vivo', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'viva', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'morta', terminalPid: null, startedAt: 1 },
    ] };
    const parser = makeParser({ mtimes: { viva: 5, morta: 9 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ viva: {} }), namesStub() as any);
    const sessions = svc.listSessions();
    expect(sessions.find(s => s.sessionId === 'viva')?.alive).toBe(true);
    expect(sessions.find(s => s.sessionId === 'morta')?.alive).toBeUndefined();
  });

  it('listSessions mantem a ordem por mtime, sem promover vivas', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'viva', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'morta', terminalPid: null, startedAt: 1 },
    ] };
    const parser = makeParser({ mtimes: { viva: 5, morta: 9 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ viva: {} }), namesStub() as any);
    expect(svc.listSessions().map(s => s.sessionId)).toEqual(['morta', 'viva']);
  });

  it('Auto prefere a sessao viva mesmo com mtime menor', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'viva', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'morta', terminalPid: null, startedAt: 1 },
    ] };
    const parser = makeParser({ mtimes: { viva: 5, morta: 9 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ viva: {} }), namesStub() as any);
    expect(svc.build()?.sessionId).toBe('viva');
  });

  it('entre duas vivas, vence o maior mtime', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'b', terminalPid: null, startedAt: 1 },
    ] };
    const parser = makeParser({ mtimes: { a: 5, b: 9 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ a: {}, b: {} }), namesStub() as any);
    expect(svc.build()?.sessionId).toBe('b');
  });

  it('pin vence a preferencia por sessao viva', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'viva', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'fixada', terminalPid: null, startedAt: 1 },
    ] };
    const parser = makeParser({ mtimes: { viva: 5, fixada: 1 } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ viva: {} }), namesStub() as any);
    svc.setPinnedSession('fixada');
    expect(svc.build()?.sessionId).toBe('fixada');
  });

  it('nome do usuario vence o aiTitle e e memorizado', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const names = namesStub();
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ s: { name: 'meu-nome', nameSource: 'user' } }), names as any);
    expect(svc.listSessions()[0].title).toBe('meu-nome');
    expect(names.get('s')).toBe('meu-nome');
  });

  it('nameSource derived e ignorado em favor do aiTitle', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ s: { name: 'proj-1c', nameSource: 'derived' } }), namesStub() as any);
    expect(svc.listSessions()[0].title).toBe('titulo derivado');
  });

  it('nome em cache sobrevive ao fim da sessao', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const names = namesStub();
    names.remember('s', 'nome-salvo');
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, () => new Map(), names as any);
    expect(svc.listSessions()[0].title).toBe('nome-salvo');
  });

  it('nome do usuario vivo vence um nome em cache diferente', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const names = namesStub();
    names.remember('s', 'nome-antigo-em-cache');
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ s: { name: 'nome-vivo', nameSource: 'user' } }), names as any);
    expect(svc.listSessions()[0].title).toBe('nome-vivo');
  });

  it('usa o now injetado no construtor pro updatedAt gravado por remember (item 10)', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const remember = vi.fn();
    const names = { get: () => undefined, entries: () => ({}), remember, prune: () => {} };
    const svc = new SnapshotService(
      resolver as any, parser as any, usageStub as any,
      liveMap({ s: { name: 'nome-vivo', nameSource: 'user' } }), names as any,
      () => 424242,
    );
    svc.build();
    expect(remember).toHaveBeenCalledWith('s', 'nome-vivo', 424242);
  });

  it('sem now injetado, resolveTitle cai no relogio real (default)', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 } });
    const remember = vi.fn();
    const names = { get: () => undefined, entries: () => ({}), remember, prune: () => {} };
    const before = Date.now();
    const svc = new SnapshotService(
      resolver as any, parser as any, usageStub as any,
      liveMap({ s: { name: 'nome-vivo', nameSource: 'user' } }), names as any,
    );
    svc.build();
    const after = Date.now();
    const recordedNow = remember.mock.calls[0][2] as number;
    expect(recordedNow).toBeGreaterThanOrEqual(before);
    expect(recordedNow).toBeLessThanOrEqual(after);
  });

  it('sem registro vivo nem cache, o comportamento atual e preservado', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 's', terminalPid: null, startedAt: 1 }] };
    const parser = makeParser({ mtimes: { s: 5 }, titles: { s: 'titulo derivado' } });
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.listSessions()[0].title).toBe('titulo derivado');
    expect(svc.build()?.sessionId).toBe('s');
  });

  it('orders and picks sessions by conversation activity, not by file mtime (#87900)', () => {
    const resolver = {
      resolveCandidates: () => [
        { cwd: '/p', sessionId: 'bumped', terminalPid: null, startedAt: 1 },
        { cwd: '/p', sessionId: 'recent', terminalPid: null, startedAt: 2 },
      ],
    };
    const parser = {
      ...makeParser({ mtimes: { bumped: 9_000, recent: 5_000 } }),
      // metadado anexado depois empurrou o mtime de 'bumped'; a conversa e antiga
      transcriptActivityAt: (sessionId: string) => (sessionId === 'bumped' ? 1_000 : 5_000),
    };
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any);
    expect(svc.listSessions().map(s => s.sessionId)).toEqual(['recent', 'bumped']);
    expect(svc.listSessions()[0].updatedAt).toBe(5_000);
    expect(svc.build()!.sessionId).toBe('recent');
  });

  it('marks taskToolsOff when there are no task agents, the harness is >= 2.1.233, the model is new and the flag is absent', () => {
    const svc = new SnapshotService(
      resolverA as any, makeParserNoAgents({ a: 100 }) as any, newModelUsage as any,
      () => new Map(), undefined, () => 0, { read: () => 'absent' as const },
    );
    expect(svc.build()?.taskToolsOff).toBe(true);
  });

  it('does not mark taskToolsOff when the flag is on or explicitly off', () => {
    for (const state of ['on', 'off'] as const) {
      const svc = new SnapshotService(
        resolverA as any, makeParserNoAgents({ a: 100 }) as any, newModelUsage as any,
        () => new Map(), undefined, () => 0, { read: () => state },
      );
      expect(svc.build()?.taskToolsOff).toBeUndefined();
    }
  });

  it('marks taskToolsOff with sub-agents that never called a list tool', () => {
    const sub = { sessionId: 'a', agentId: 'x', name: 'x', isMain: false, todos: [], updatedAt: 0 };
    const parser = { ...makeParserNoAgents({ a: 100 }),
      listSessionDetail: () => ({ agents: [sub], awaitingInput: null, pendingQuestions: [], listToolUsed: false }) };
    const svc = new SnapshotService(resolverA as any, parser as any, newModelUsage as any,
      () => new Map(), undefined, () => 0, { read: () => 'absent' as const });
    expect(svc.build()?.taskToolsOff).toBe(true);
  });

  it('does not mark taskToolsOff once any agent called a list tool', () => {
    const svc = new SnapshotService(
      resolverA as any, makeParser({ mtimes: { a: 100 } }) as any, newModelUsage as any,
      () => new Map(), undefined, () => 0, { read: () => 'absent' as const },
    );
    expect(svc.build()?.taskToolsOff).toBeUndefined();
  });

  it('does not mark taskToolsOff without a flag reader (hosts that do not inject one)', () => {
    const svc = new SnapshotService(resolverA as any, makeParserNoAgents({ a: 100 }) as any, newModelUsage as any);
    expect(svc.build()?.taskToolsOff).toBeUndefined();
  });

  it('passes the liveness of the chosen session to the parser (R6)', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
    const received: unknown[] = [];
    const parser = {
      ...makeParser({ mtimes: { a: 10 } }),
      listSessionDetail: (_sessionId: string, _cwd: string, opts?: unknown) => {
        received.push(opts);
        return { agents: [], awaitingInput: null, pendingQuestions: [] };
      },
    };
    new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ a: {} }), namesStub() as any).build();
    new SnapshotService(resolver as any, parser as any, usageStub as any).build();
    expect(received).toEqual([{ alive: true }, { alive: false }]);
  });

  // Review Focus 5
  it('a pinned session that is no longer alive is read with alive: false', () => {
    const resolver = { resolveCandidates: () => [
      { cwd: '/p', sessionId: 'viva', terminalPid: null, startedAt: 1 },
      { cwd: '/p', sessionId: 'fixada', terminalPid: null, startedAt: 1 },
    ] };
    const received: unknown[] = [];
    const parser = {
      ...makeParser({ mtimes: { viva: 5, fixada: 1 } }),
      listSessionDetail: (_sessionId: string, _cwd: string, opts?: unknown) => {
        received.push(opts);
        return { agents: [], awaitingInput: null, pendingQuestions: [] };
      },
    };
    const svc = new SnapshotService(resolver as any, parser as any, usageStub as any, liveMap({ viva: {} }), namesStub() as any);
    svc.setPinnedSession('fixada');
    expect(svc.build()?.sessionId).toBe('fixada');
    expect(received).toEqual([{ alive: false }]);
  });

  // Revisão final, Critical 1: o início do processo vivo delimita o que ainda pode rodar.
  it('passes the start of the live process as aliveSince', () => {
    const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
    const received: unknown[] = [];
    const parser = {
      ...makeParser({ mtimes: { a: 10 } }),
      listSessionDetail: (_sessionId: string, _cwd: string, opts?: unknown) => {
        received.push(opts);
        return { agents: [], awaitingInput: null, pendingQuestions: [] };
      },
    };
    const live = () => new Map([['a', { pid: 1, sessionId: 'a', cwd: '/p', startedAt: 1_791_152_675_816 }]]);
    new SnapshotService(resolver as any, parser as any, usageStub as any, live, namesStub() as any).build();
    expect(received).toEqual([{ alive: true, aliveSince: 1_791_152_675_816 }]);
  });
});

describe('SnapshotService with the data bridge (item 25)', () => {
  const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
  const NOW = Date.parse('2026-10-05T18:00:00.000Z');
  const usageWithContext = {
    usageForSession: () => ({ byModel: [], byAgent: [], context: { tokens: 150_000, limit: 200_000 } }),
  };
  const bridgeFile = (over: Partial<BridgeFile> = {}): BridgeFile => ({
    schema: 1, sessionId: 'a', engineVersion: '2.1.289', writtenAt: NOW, agents: {},
    usage: { at: NOW - 60_000, context: { tokens: 150_000, window: 1_000_000, percent: 15 }, rateLimits: [] },
    ...over,
  });
  const bridgeOf = (opts: {
    file?: BridgeFile;
    reading?: RateLimitsReading;
    status?: { installed: boolean; installedAt?: number };
  }) => ({
    forSession: (id: string) => (opts.file && opts.file.sessionId === id ? opts.file : undefined),
    latestRateLimits: () => opts.reading,
    status: () => opts.status ?? { installed: true, installedAt: NOW - 3_600_000 },
  });
  const make = (
    bridge: ReturnType<typeof bridgeOf> | undefined,
    live: Map<string, LiveSession> = new Map(),
    usage: object = usageWithContext,
    parser: object = makeParser({ mtimes: { a: 10 } }),
  ) => new SnapshotService(resolver as any, parser as any, usage as any, () => live, undefined, () => NOW, undefined, bridge);

  it('replaces the estimated window with the exact one and marks the source', () => {
    expect(make(bridgeOf({ file: bridgeFile() })).build()?.usage?.context)
      .toEqual({ tokens: 150_000, limit: 1_000_000, source: 'mod' });
  });

  it('keeps the estimate when the bridge has no window for the session, or without a bridge', () => {
    expect(make(bridgeOf({ file: bridgeFile({ usage: undefined }) })).build()?.usage?.context)
      .toEqual({ tokens: 150_000, limit: 200_000 });
    expect(make(undefined).build()?.usage?.context).toEqual({ tokens: 150_000, limit: 200_000 });
  });

  it('does not invent a context the parser does not have', () => {
    const noContext = { usageForSession: () => ({ byModel: [], byAgent: [] }) };
    expect(make(bridgeOf({ file: bridgeFile() }), new Map(), noContext).build()?.usage?.context).toBeUndefined();
  });

  it('shows the most recent rate limits and hides the windows that already reset', () => {
    const reading: RateLimitsReading = { readAt: NOW - 120_000, limits: [
      { kind: 'five_hour', percentUsed: 32, resetsAt: '2026-10-05T20:40:00.000Z' },
      { kind: 'seven_day', percentUsed: 9, resetsAt: '2026-10-05T17:00:00.000Z' },
    ] };
    expect(make(bridgeOf({ file: bridgeFile(), reading })).build()?.usage?.rateLimits).toEqual({
      readAt: NOW - 120_000, limits: [{ kind: 'five_hour', percentUsed: 32, resetsAt: '2026-10-05T20:40:00.000Z' }],
    });
  });

  it('omits rate limits when every window already reset, or when the mod is not installed', () => {
    const stale: RateLimitsReading = { readAt: NOW - 86_400_000, limits: [
      { kind: 'five_hour', percentUsed: 80, resetsAt: '2026-10-04T20:40:00.000Z' },
    ] };
    expect(make(bridgeOf({ file: bridgeFile(), reading: stale })).build()?.usage?.rateLimits).toBeUndefined();
    const fresh: RateLimitsReading = { readAt: NOW, limits: [
      { kind: 'five_hour', percentUsed: 5, resetsAt: '2026-10-05T20:40:00.000Z' },
    ] };
    expect(make(bridgeOf({ file: bridgeFile(), reading: fresh, status: { installed: false } })).build()?.usage?.rateLimits)
      .toBeUndefined();
  });

  // Review Focus 4
  it('feeds the agents of a 2.1.289 file to the parser as extra lifecycle', () => {
    const received: Array<{ extraLifecycle?: unknown }> = [];
    const parser = {
      ...makeParser({ mtimes: { a: 10 } }),
      listSessionDetail: (_s: string, _c: string, opts?: { extraLifecycle?: unknown }) => {
        received.push(opts ?? {});
        return { agents: [], awaitingInput: null, pendingQuestions: [] };
      },
    };
    const file = bridgeFile({ agents: { ag1: { state: 'stopped', at: NOW - 5_000 } } });
    make(bridgeOf({ file }), new Map(), usageWithContext, parser).build();
    expect(received[0].extraLifecycle).toEqual(new Map([['ag1', { state: 'stopped', at: NOW - 5_000 }]]));
    received.length = 0;
    const older = make(bridgeOf({ file: { ...file, engineVersion: '2.1.286' } }), new Map(), usageWithContext, parser).build();
    expect(received[0].extraLifecycle).toBeUndefined();
    expect(older?.usage?.context).toEqual({ tokens: 150_000, limit: 1_000_000, source: 'mod' });
  });

  describe('bridge status', () => {
    const installed = { installed: true, installedAt: NOW - 3_600_000 };
    const liveA = (startedAt: number) =>
      new Map<string, LiveSession>([['a', { pid: 1, sessionId: 'a', cwd: '/p', startedAt }]]);

    it('off when the mod is not installed', () => {
      expect(make(bridgeOf({ status: { installed: false } })).build()?.bridge).toBe('off');
    });

    it('active when the session has a file', () => {
      expect(make(bridgeOf({ file: bridgeFile() })).build()?.bridge).toBe('active');
    });

    it('silent when a live session started after the install has no file after a minute', () => {
      expect(make(bridgeOf({ status: installed }), liveA(NOW - 120_000)).build()?.bridge).toBe('silent');
    });

    it('next-session for a session started before the install, too recent, or not alive', () => {
      expect(make(bridgeOf({ status: installed }), liveA(NOW - 7_200_000)).build()?.bridge).toBe('next-session');
      expect(make(bridgeOf({ status: installed }), liveA(NOW - 30_000)).build()?.bridge).toBe('next-session');
      expect(make(bridgeOf({ status: installed })).build()?.bridge).toBe('next-session');
    });

    it('absent when the host injects no bridge', () => {
      expect(make(undefined).build()?.bridge).toBeUndefined();
    });
  });
});

describe('SnapshotService com o ponto de compactação', () => {
  const resolver = { resolveCandidates: () => [{ cwd: '/p', sessionId: 'a', terminalPid: null, startedAt: 1 }] };
  const NOW = Date.parse('2026-12-05T12:00:00.000Z');
  const MODEL = 'claude-opus-4-8';
  const session = { model: MODEL, preTokens: 368_203, at: '2026-12-04T10:00:00.000Z', version: '2.1.335' };
  const usageOf = (tokens: number, mainCompaction?: object, limit = 1_000_000) => ({
    usageWithCompaction: () => ({
      usage: {
        byModel: [],
        byAgent: [{ agentId: 'a', name: 'Main agent', isMain: true, models: [], currentModel: MODEL, currentVersion: '2.1.335' }],
        context: { tokens, limit },
      },
      ...(mainCompaction ? { mainCompaction } : {}),
    }),
  });
  const bridgeWith = (window?: number) => ({
    forSession: () => (window === undefined ? undefined : {
      schema: 1, sessionId: 'a', engineVersion: '2.1.289', writtenAt: NOW, agents: {},
      usage: { at: NOW, context: { tokens: 300_000, window, percent: 30 }, rateLimits: [] },
    }),
    latestRateLimits: () => undefined,
    status: () => ({ installed: true, installedAt: NOW - 3_600_000 }),
  });
  // Última atividade de conversa da sessão: diferente de NOW de propósito.
  const ACTIVITY = Date.parse('2026-12-05T11:00:00.000Z');
  const fakes = (over: { config?: number; remembered?: object; off?: boolean } = {}) => ({
    config: {
      read: vi.fn(() => over.config), autoCompactOff: vi.fn(() => over.off ?? false),
      modelWindowOptions: vi.fn(() => ({ disable1M: false })),
    },
    points: {
      get: vi.fn(() => over.remembered as any),
      record: vi.fn(() => true),
      drop: vi.fn(() => true),
    },
  });
  const make = (usage: object, compaction: object, bridge?: object, activity = ACTIVITY) =>
    new SnapshotService(resolver as any, makeParser({ mtimes: { a: activity } }) as any, usage as any,
      () => new Map(), undefined, () => NOW, undefined, bridge as any, compaction as any);

  it('usa a compactação da sessão como base e grava na memória', () => {
    const f = fakes();
    expect(make(usageOf(300_000, session), f).build()?.usage?.context)
      .toEqual({ tokens: 300_000, limit: 368_203, window: 1_000_000, basis: 'session' });
    expect(f.points.record).toHaveBeenCalledTimes(1);
    expect(f.points.record).toHaveBeenCalledWith(MODEL, session);
  });

  it('com a ponte, a janela exata vai para window e limit continua a base', () => {
    const f = fakes();
    expect(make(usageOf(300_000, session), f, bridgeWith(1_000_000)).build()?.usage?.context)
      .toEqual({ tokens: 300_000, limit: 368_203, window: 1_000_000, basis: 'session', source: 'mod' });
  });

  it('sem compactação na sessão, usa o ponto lembrado', () => {
    const f = fakes({ remembered: { preTokens: 391_613, version: '2.1.335', at: 'x' } });
    expect(make(usageOf(300_000), f).build()?.usage?.context)
      .toEqual({ tokens: 300_000, limit: 391_613, window: 1_000_000, basis: 'remembered' });
    expect(f.points.record).not.toHaveBeenCalled();
  });

  it('esquece o ponto lembrado quando o contexto passa de 110% dele', () => {
    const f = fakes({ remembered: { preTokens: 391_613, version: '2.1.335', at: 'x' } });
    expect(make(usageOf(500_000), f).build()?.usage?.context)
      .toEqual({ tokens: 500_000, limit: 1_000_000 });
    // A hora do esquecimento é a última atividade da sessão, não o relógio.
    expect(f.points.drop).toHaveBeenCalledWith(MODEL, new Date(ACTIVITY).toISOString());
  });

  it('sessão com atividade anterior ao ponto lembrado não apaga a memória', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-points-'));
    try {
      const points = new CompactionPointsStore(path.join(dir, 'points.json'));
      points.record(MODEL, { model: MODEL, preTokens: 391_613, at: '2026-12-05T10:00:00.000Z', version: '2.1.335' });
      const config = { read: () => undefined, autoCompactOff: () => false, modelWindowOptions: () => ({ disable1M: false }) };
      // Atividade às 09h, antes do ponto das 10h: o contexto alto é de antes dele.
      make(usageOf(500_000), { config, points }, undefined, Date.parse('2026-12-05T09:00:00.000Z')).build();
      expect(points.get(MODEL)?.preTokens).toBe(391_613);
      // Atividade às 11h, depois do ponto: esquece.
      make(usageOf(500_000), { config, points }, undefined, ACTIVITY).build();
      expect(points.get(MODEL)).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a configuração recebe a janela da ponte (não a estimada) e a versão da sessão', () => {
    const f = fakes({ config: 150_000 });
    expect(make(usageOf(100_000, undefined, 200_000), f, bridgeWith(1_000_000)).build()?.usage?.context)
      .toEqual({ tokens: 100_000, limit: 150_000, window: 1_000_000, basis: 'config', source: 'mod' });
    expect(f.config.read).toHaveBeenCalledWith('/p', MODEL, 1_000_000, '2.1.335');
  });

  it('auto-compact desligado: sem base, sem gravar e sem esquecer', () => {
    const f = fakes({ off: true, config: 400_000, remembered: { preTokens: 391_613, version: '2.1.335', at: 'x' } });
    expect(make(usageOf(500_000, session), f).build()?.usage?.context)
      .toEqual({ tokens: 500_000, limit: 1_000_000 });
    expect(f.config.autoCompactOff).toHaveBeenCalledWith('/p');
    expect(f.points.record).not.toHaveBeenCalled();
    expect(f.points.drop).not.toHaveBeenCalled();
    const g = fakes({ off: true });
    expect(make(usageOf(300_000, session), g).build()?.usage?.context)
      .toEqual({ tokens: 300_000, limit: 1_000_000 });
    expect(g.points.record).not.toHaveBeenCalled();
  });

  it('a configuração vence, mas a memória aprende a compactação válida da sessão', () => {
    const f = fakes({ config: 400_000 });
    expect(make(usageOf(300_000, session), f).build()?.usage?.context)
      .toEqual({ tokens: 300_000, limit: 400_000, window: 1_000_000, basis: 'config' });
    expect(f.points.record).toHaveBeenCalledWith(MODEL, session);
  });

  describe('modelo desconhecido', () => {
    const NOVA = 'claude-nova-9';
    // O limite inicial do stub é o contrário do esperado em cada teste: só a
    // refação da janela (withModelWindow) leva ao valor certo.
    const usageOf1 = (model: string, limit: number) => ({
      usageWithCompaction: () => ({
        usage: {
          byModel: [],
          byAgent: [{ agentId: 'a', name: 'Main agent', isMain: true, models: [], currentModel: model, currentVersion: '2.1.335' }],
          context: { tokens: 150_000, limit },
        },
      }),
    });
    const novaUsage = usageOf1(NOVA, 200_000);
    const withOpts = (opts: object) => ({
      ...fakes(),
      config: { read: vi.fn(() => undefined), autoCompactOff: vi.fn(() => false), modelWindowOptions: vi.fn(() => opts) },
    });

    it('sem configuração a janela é 1M', () => {
      const c = withOpts({ disable1M: false });
      expect(make(novaUsage, { ...fakes(), config: c.config }).build()?.usage?.context?.limit).toBe(1_000_000);
      expect(c.config.modelWindowOptions).toHaveBeenCalledWith('/p');
    });

    it('com disable1M a janela é 200K (modelo que já seria 1M)', () => {
      const c = withOpts({ disable1M: true });
      expect(make(usageOf1('claude-opus-4-8', 1_000_000), { ...fakes(), config: c.config }).build()?.usage?.context?.limit)
        .toBe(200_000);
      expect(c.config.modelWindowOptions).toHaveBeenCalledWith('/p');
    });

    it('com maxContextTokens a janela de um claude- desconhecido é esse valor', () => {
      const c = withOpts({ disable1M: false, maxContextTokens: 400_000 });
      expect(make(usageOf1(NOVA, 1_000_000), { ...fakes(), config: c.config }).build()?.usage?.context?.limit)
        .toBe(400_000);
    });
  });

  it('sem o parâmetro compaction, usa usageForSession e nada muda', () => {
    const usage = { usageForSession: () => ({ byModel: [], byAgent: [], context: { tokens: 1, limit: 200_000 } }) };
    const svc = new SnapshotService(resolver as any, makeParser({ mtimes: { a: 10 } }) as any, usage as any);
    expect(svc.build()?.usage?.context).toEqual({ tokens: 1, limit: 200_000 });
  });
});
