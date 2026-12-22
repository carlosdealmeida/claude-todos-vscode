import { describe, it, expect, vi } from 'vitest';
import { createDispatcher, type CoreEvent } from '../../src/core/dispatcher';

function fakeCore(over: Partial<Record<string, any>> = {}) {
  return {
    pruneBridge: vi.fn(), setPinnedSession: vi.fn(), dispose: vi.fn(), refreshBridgeMod: vi.fn(), refresh: vi.fn(),
    buildSnapshot: () => ({ sessionId: 's', cwd: '/p', title: 'T', pinned: false, agents: [] }),
    listSessions: () => [{ sessionId: 's', cwd: '/p', title: 'T', updatedAt: 1 }],
    activeCwd: () => '/p',
    getProjectUsage: () => ({ sessions: 1, byModel: [], byAgentType: [] }),
    resolveTodoSource: (_s: string, a: string) => a === 's' ? { filePath: '/p/s.jsonl', line: 2 } : null,
    onChange: (_l: () => void) => ({ dispose: vi.fn() }),
    observeForNotifications: () => ({ kinds: [], awaitingInput: null, title: 'T' }),
    hookStatus: (_p: string) => false,
    installHook: (_p: string) => {},
    enableTaskTools: () => ({ changed: true, path: '/c/settings.json' }),
    shouldPollNotifications: () => false,
    ...over,
  } as any;
}

function run(cmds: any[], core = fakeCore()) {
  const events: CoreEvent[] = [];
  const dispatch = createDispatcher((e) => events.push(e), () => core);
  for (const c of cmds) dispatch(c);
  return events;
}

describe('createDispatcher', () => {
  it('errors when a command arrives before init', () => {
    expect(run([{ cmd: 'getSnapshot' }])).toEqual([{ ev: 'error', message: 'not initialized' }]);
  });

  // No JetBrains o Atualizar é um getSnapshot: ele descarta o memo dos limites (item 25).
  it('getSnapshot refreshes the core before building', () => {
    const order: string[] = [];
    const core = fakeCore({
      refresh: () => order.push('refresh'),
      buildSnapshot: () => { order.push('build'); return null; },
    });
    run([{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }, { cmd: 'getSnapshot' }], core);
    expect(order).toEqual(['refresh', 'build']);
  });

  it('getSnapshot emits the snapshot after init', () => {
    const events = run([{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }, { cmd: 'getSnapshot' }]);
    expect(events).toEqual([{ ev: 'snapshot', snapshot: { sessionId: 's', cwd: '/p', title: 'T', pinned: false, agents: [] } }]);
  });

  it('resolveTodoSource emits todoSource (or null filePath when unresolved)', () => {
    const base = [{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }];
    expect(run([...base, { cmd: 'resolveTodoSource', sessionId: 's', agentId: 's', line: 2 }]).at(-1))
      .toEqual({ ev: 'todoSource', filePath: '/p/s.jsonl', line: 2 });
    expect(run([...base, { cmd: 'resolveTodoSource', sessionId: 's', agentId: 'x', line: 0 }]).at(-1))
      .toEqual({ ev: 'todoSource', filePath: null });
  });

  it('listSessions and getProjectUsage emit their events', () => {
    const base = [{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }];
    expect(run([...base, { cmd: 'listSessions' }]).at(-1)).toEqual({ ev: 'sessions', sessions: [{ sessionId: 's', cwd: '/p', title: 'T', updatedAt: 1 }] });
    expect(run([...base, { cmd: 'getProjectUsage' }]).at(-1)).toEqual({ ev: 'projectUsage', usage: { sessions: 1, byModel: [], byAgentType: [] } });
  });

  it('watch:true wires onChange to emit snapshots', () => {
    let fire: (() => void) | null = null;
    const core = fakeCore({ onChange: (l: () => void) => { fire = l; return { dispose: vi.fn() }; } });
    const events: CoreEvent[] = [];
    const dispatch = createDispatcher((e) => events.push(e), () => core);
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/p'] });
    dispatch({ cmd: 'watch', on: true });
    fire!();
    expect(events.at(-1)).toEqual({ ev: 'snapshot', snapshot: { sessionId: 's', cwd: '/p', title: 'T', pinned: false, agents: [] } });
  });

  it('unknown command emits an error', () => {
    const events = run([{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }, { cmd: 'nope' } as any]);
    expect(events.at(-1)).toEqual({ ev: 'error', message: 'unknown command: nope' });
  });

  it('watch:true twice does not stack duplicate listeners', () => {
    let registrations = 0;
    let fire: (() => void) | null = null;
    const core = fakeCore({ onChange: (l: () => void) => { registrations++; fire = l; return { dispose: vi.fn() }; } });
    const events: CoreEvent[] = [];
    const dispatch = createDispatcher((e) => events.push(e), () => core);
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/p'] });
    dispatch({ cmd: 'watch', on: true });
    dispatch({ cmd: 'watch', on: true });
    expect(registrations).toBe(1);
    fire!();
    expect(events.filter(e => e.ev === 'snapshot')).toHaveLength(1);
  });

  it('watch:false disposes the subscription and re-watch works', () => {
    const dispose = vi.fn();
    let fire: (() => void) | null = null;
    const core = fakeCore({ onChange: (l: () => void) => { fire = l; return { dispose }; } });
    const events: CoreEvent[] = [];
    const dispatch = createDispatcher((e) => events.push(e), () => core);
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/p'] });
    dispatch({ cmd: 'watch', on: true });
    dispatch({ cmd: 'watch', on: false });
    expect(dispose).toHaveBeenCalledTimes(1);
    dispatch({ cmd: 'watch', on: true }); // re-watch após desligar volta a funcionar
    fire!();
    expect(events.filter(e => e.ev === 'snapshot')).toHaveLength(1);
  });

  // Item 7 do review final: pruneBridge() so era chamado em extension.ts
  // (VS Code) — quem usa so o sidecar JetBrains nunca podava o bridge nem o
  // cache de nomes. O init do dispatcher e o unico ponto comum aos dois
  // hosts, entao a poda precisa acontecer aqui, com a mesma janela de 30 dias.
  it('init poda o bridge/cache de nomes (paridade com o activate() do VS Code)', () => {
    const pruneBridge = vi.fn();
    const core = fakeCore({ pruneBridge });
    const dispatch = createDispatcher(() => {}, () => core);
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/p'] });
    expect(pruneBridge).toHaveBeenCalledTimes(1);
    expect(pruneBridge).toHaveBeenCalledWith(30 * 24 * 3600 * 1000);
  });

  it('re-init disposes the previous core and its watch subscription', () => {
    const coreDispose = vi.fn();
    const subDispose = vi.fn();
    const core1 = fakeCore({ dispose: coreDispose, onChange: () => ({ dispose: subDispose }) });
    const core2 = fakeCore();
    const cores = [core1, core2];
    const dispatch = createDispatcher(() => {}, () => cores.shift()!);
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/p'] });
    dispatch({ cmd: 'watch', on: true });
    dispatch({ cmd: 'init', claudeDir: '/c', cwds: ['/q'] });
    expect(subDispose).toHaveBeenCalledTimes(1);
    expect(coreDispose).toHaveBeenCalledTimes(1);
  });

  it('init refreshes the installed bridge mod (item 25)', () => {
    const core = fakeCore();
    run([{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }], core);
    expect(core.refreshBridgeMod).toHaveBeenCalledOnce();
  });

  it('installBridgeMod and uninstallBridgeMod answer with bridgeModChanged (item 25)', () => {
    const core = fakeCore({
      installBridgeMod: () => ({ changed: true, path: '/c/settings.json' }),
      uninstallBridgeMod: () => ({ changed: false, path: '/c/settings.json' }),
    });
    const base = [{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }];
    expect(run([...base, { cmd: 'installBridgeMod', id: 'b1' }], core).at(-1))
      .toEqual({ ev: 'bridgeModChanged', installed: true, changed: true, path: '/c/settings.json', id: 'b1' });
    expect(run([...base, { cmd: 'uninstallBridgeMod', id: 'b2' }], core).at(-1))
      .toEqual({ ev: 'bridgeModChanged', installed: false, changed: false, path: '/c/settings.json', id: 'b2' });
  });

  it('a settings.json error during the bridge install becomes an error event with the id (item 25)', () => {
    const core = fakeCore({ installBridgeMod: () => { throw new Error('settings.json is not valid JSON'); } });
    expect(run([{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }, { cmd: 'installBridgeMod', id: 'b3' }], core).at(-1))
      .toEqual({ ev: 'error', message: 'Error: settings.json is not valid JSON', id: 'b3' });
  });
});

describe('correlation id', () => {
  const init = { cmd: 'init', claudeDir: '/c', cwds: ['/p'] };

  it('echoes the id on the direct response', () => {
    const events = run([init, { cmd: 'getSnapshot', id: 'r1' }]);
    expect(events.at(-1)).toMatchObject({ ev: 'snapshot', id: 'r1' });
  });

  it('omits the id when the command has none (retrocompat)', () => {
    const events = run([init, { cmd: 'getSnapshot' }]);
    expect(events.at(-1)).not.toHaveProperty('id');
  });

  it('watch pushes never carry an id', () => {
    let fire: (() => void) | null = null;
    const core = fakeCore({ onChange: (l: () => void) => { fire = l; return { dispose: vi.fn() }; } });
    const events: CoreEvent[] = [];
    const dispatch = createDispatcher((e) => events.push(e), () => core);
    dispatch(init as any);
    dispatch({ cmd: 'watch', on: true, id: 'w1' } as any);
    fire!();
    expect(events.at(-1)).toMatchObject({ ev: 'snapshot' });
    expect(events.at(-1)).not.toHaveProperty('id');
  });

  it('echoes the id on error events too', () => {
    expect(run([{ cmd: 'getSnapshot', id: 'e1' }]).at(-1))
      .toEqual({ ev: 'error', message: 'not initialized', id: 'e1' });
    expect(run([init, { cmd: 'nope', id: 'e2' } as any]).at(-1))
      .toEqual({ ev: 'error', message: 'unknown command: nope', id: 'e2' });
  });

  it('echoes the id on sessions, projectUsage and todoSource', () => {
    expect(run([init, { cmd: 'listSessions', id: 'a' }]).at(-1)).toMatchObject({ ev: 'sessions', id: 'a' });
    expect(run([init, { cmd: 'getProjectUsage', id: 'b' }]).at(-1)).toMatchObject({ ev: 'projectUsage', id: 'b' });
    expect(run([init, { cmd: 'resolveTodoSource', sessionId: 's', agentId: 's', line: 2, id: 'c' }]).at(-1))
      .toMatchObject({ ev: 'todoSource', id: 'c' });
  });
});

describe('observe / hookStatus / installHook', () => {
  const init = { cmd: 'init', claudeDir: '/c', cwds: ['/p'] };

  it('observe always answers, echoing the id, with empty kinds too', () => {
    expect(run([init, { cmd: 'observe', id: 'o1' }]).at(-1))
      .toEqual({ ev: 'notification', kinds: [], awaitingInput: null, title: 'T', id: 'o1' });
  });

  it('observe passes kinds and awaitingInput through', () => {
    const core = fakeCore({ observeForNotifications: () => ({ kinds: ['awaitingInput'], awaitingInput: 'plan', title: 'S' }) });
    expect(run([init, { cmd: 'observe' }], core).at(-1))
      .toEqual({ ev: 'notification', kinds: ['awaitingInput'], awaitingInput: 'plan', title: 'S' });
  });

  it('hookStatus answers installed with id', () => {
    const core = fakeCore({ hookStatus: () => true });
    expect(run([init, { cmd: 'hookStatus', hookScriptPath: '/h.js', id: 'h1' }], core).at(-1))
      .toEqual({ ev: 'hookStatus', installed: true, id: 'h1' });
  });

  it('installHook answers hookInstalled, and errors (with id) when the core throws', () => {
    expect(run([init, { cmd: 'installHook', hookScriptPath: '/h.js', id: 'i1' }]).at(-1))
      .toEqual({ ev: 'hookInstalled', id: 'i1' });
    const bad = fakeCore({ installHook: () => { throw new Error('boom'); } });
    expect(run([init, { cmd: 'installHook', hookScriptPath: '/h.js', id: 'i2' }], bad).at(-1))
      .toEqual({ ev: 'error', message: 'Error: boom', id: 'i2' });
  });

  it('enableTaskTools echoes the result with the id, and maps a throw to error', () => {
    const base = [{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }];
    expect(run([...base, { cmd: 'enableTaskTools', id: 'tt-1' }]).at(-1))
      .toEqual({ ev: 'taskToolsEnabled', changed: true, path: '/c/settings.json', id: 'tt-1' });
    const broken = fakeCore({ enableTaskTools: () => { throw new Error('bad json'); } });
    expect(run([...base, { cmd: 'enableTaskTools', id: 'tt-2' }], broken).at(-1))
      .toEqual({ ev: 'error', message: 'Error: bad json', id: 'tt-2' });
  });

  it('hookStatus maps a throw (invalid settings.json) to error instead of crashing the sidecar', () => {
    const broken = fakeCore({ hookStatus: () => { throw new Error('bad json'); } });
    const events = run(
      [{ cmd: 'init', claudeDir: '/c', cwds: ['/p'] }, { cmd: 'hookStatus', hookScriptPath: '/h.js', id: 'hs-1' }],
      broken,
    );
    expect(events.at(-1)).toEqual({ ev: 'error', message: 'Error: bad json', id: 'hs-1' });
  });
});
