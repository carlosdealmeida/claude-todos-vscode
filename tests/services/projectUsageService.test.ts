import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProjectUsageService } from '../../src/services/projectUsageService';
import { encodeCwdToProjectDir } from '../../src/services/projectDir';

describe('ProjectUsageService', () => {
  let claudeDir: string;
  let service: ProjectUsageService;
  const CWD = '/home/user/proj';
  const NOW = Date.now();
  const SINCE = NOW - 7 * 24 * 3600 * 1000;

  beforeEach(() => {
    claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-usage-test-'));
    service = new ProjectUsageService(claudeDir);
  });
  afterEach(() => {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  });

  function assistant(model: string, u: Partial<{ input: number; output: number; cacheCreate: number; cacheRead: number }>, sidechain = false): object {
    return {
      type: 'assistant',
      ...(sidechain ? { isSidechain: true } : {}),
      message: {
        model,
        role: 'assistant',
        usage: {
          input_tokens: u.input ?? 0,
          output_tokens: u.output ?? 0,
          cache_creation_input_tokens: u.cacheCreate ?? 0,
          cache_read_input_tokens: u.cacheRead ?? 0,
        },
      },
    };
  }

  function projDir(): string {
    return path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD));
  }

  function writeSession(sessionId: string, lines: object[], mtimeMs: number): string {
    fs.mkdirSync(projDir(), { recursive: true });
    const p = path.join(projDir(), `${sessionId}.jsonl`);
    fs.writeFileSync(p, lines.map(l => JSON.stringify(l)).join('\n'));
    fs.utimesSync(p, new Date(mtimeMs), new Date(mtimeMs));
    return p;
  }

  function writeSubAgent(sessionId: string, agentId: string, lines: object[]): void {
    const dir = path.join(projDir(), sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n'));
  }

  function writeSubAgentMeta(sessionId: string, agentId: string, agentType?: string): void {
    const dir = path.join(projDir(), sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const meta = { toolUseId: `toolu_${agentId}`, ...(agentType ? { agentType } : {}) };
    fs.writeFileSync(path.join(dir, `agent-${agentId}.meta.json`), JSON.stringify(meta));
  }

  it('returns zeroed usage when the project dir does not exist', () => {
    expect(service.usageForProject(CWD, SINCE)).toEqual({ sessions: 0, byModel: [], byAgentType: [] });
  });

  it('aggregates sessions inside the window and ignores older ones', () => {
    writeSession('recent', [assistant('claude-opus-4-8', { input: 100, output: 10 })], NOW - 1000);
    writeSession('old', [assistant('claude-opus-4-8', { input: 999, output: 99 })], SINCE - 24 * 3600 * 1000);
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.sessions).toBe(1);
    expect(usage.byModel).toEqual([{ model: 'claude-opus-4-8', input: 100, output: 10, cache: 0 }]);
  });

  it('sums sub-agent files of a qualifying session (sidechain rules)', () => {
    writeSession('s1', [
      assistant('claude-opus-4-8', { input: 100, output: 10 }),
      assistant('claude-haiku-4-5', { input: 555, output: 5 }, true), // sidechain no main: ignorada
    ], NOW - 1000);
    writeSubAgent('s1', 'a1', [assistant('claude-haiku-4-5', { input: 30, output: 3, cacheRead: 70 }, true)]);
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.sessions).toBe(1);
    expect(usage.byModel).toEqual([
      { model: 'claude-opus-4-8', input: 100, output: 10, cache: 0 },
      { model: 'claude-haiku-4-5', input: 30, output: 3, cache: 70 },
    ]);
    expect(usage.cache).toEqual({ input: 130, read: 70, creation: 0 });
  });

  it('soma os agentes de Workflow com o tipo do meta', () => {
    writeSession('s1', [assistant('claude-opus-4-8', { input: 100, output: 10 })], NOW - 1000);
    const runDir = path.join(projDir(), 's1', 'subagents', 'workflows', 'wf_a1');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'agent-aff1.jsonl'),
      JSON.stringify(assistant('claude-haiku-5-5', { input: 30, output: 3, cacheRead: 70 }, true)));
    fs.writeFileSync(path.join(runDir, 'agent-aff1.meta.json'),
      JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, description: 'farol', inWorkflowRun: true }));
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.byAgentType).toContainEqual({ agentType: 'workflow-subagent', input: 30, output: 3, cache: 70 });
    expect(usage.cache).toEqual({ input: 130, read: 70, creation: 0 });
  });

  it('o mesmo agente em subagents/ e na pasta da run conta uma vez', () => {
    writeSession('s1', [assistant('claude-opus-4-8', { input: 100, output: 10 })], NOW - 1000);
    const line = assistant('claude-haiku-5-5', { input: 30, output: 3, cacheRead: 70 }, true);
    writeSubAgent('s1', 'aff1', [line]);
    const runDir = path.join(projDir(), 's1', 'subagents', 'workflows', 'wf_a1');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'agent-aff1.jsonl'), JSON.stringify(line));
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.byModel).toContainEqual({ model: 'claude-haiku-5-5', input: 30, output: 3, cache: 70 });
    expect(usage.cache).toEqual({ input: 130, read: 70, creation: 0 });
  });

  it('a corrupted transcript contributes zero without breaking the aggregate', () => {
    fs.mkdirSync(projDir(), { recursive: true });
    const bad = path.join(projDir(), 'bad.jsonl');
    fs.writeFileSync(bad, 'not json at all\n{broken');
    fs.utimesSync(bad, new Date(NOW - 1000), new Date(NOW - 1000));
    writeSession('good', [assistant('claude-opus-4-8', { input: 10, output: 1 })], NOW - 1000);
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.sessions).toBe(2); // qualifica por mtime, mesmo sem usage
    expect(usage.byModel).toEqual([{ model: 'claude-opus-4-8', input: 10, output: 1, cache: 0 }]);
  });

  it('excludes a session whose conversation is outside the window even if metadata bumped its mtime (#87900)', () => {
    const old = NOW - 14 * 24 * 3600 * 1000;
    const stamp = (o: object, ts: number) => ({ ...o, timestamp: new Date(ts).toISOString() });
    writeSession('bumped', [
      stamp(assistant('claude-opus-4-8', { input: 100, output: 10 }), old),
      { type: 'bridge-session', sessionId: 'bumped', bridgeSessionId: 'cse_1' },
      { type: 'mode', mode: 'normal', sessionId: 'bumped' },
    ], NOW - 1000);
    writeSession('fresh', [stamp(assistant('claude-opus-4-8', { input: 5, output: 1 }), NOW - 2000)], NOW - 2000);
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.sessions).toBe(1);
    expect(usage.byModel).toEqual([{ model: 'claude-opus-4-8', input: 5, output: 1, cache: 0 }]);
  });

  it('memo: same (mtime, size) is NOT re-read; changed mtime is', () => {
    const p = writeSession('s1', [assistant('claude-opus-4-8', { input: 100, output: 10 })], NOW - 5000);
    expect(service.usageForProject(CWD, SINCE).byModel[0].input).toBe(100);

    // Conteúdo diferente com o MESMO tamanho em bytes e mesmo mtime → memo hit
    // (retorna o valor antigo, provando que não releu o arquivo).
    const original = fs.readFileSync(p, 'utf-8');
    const tweaked = original.replace('"input_tokens":100', '"input_tokens":900');
    expect(tweaked.length).toBe(original.length);
    fs.writeFileSync(p, tweaked);
    // Restaura pelo MESMO instante de entrada da criação: new Date(stat.mtimeMs)
    // truncaria a fração sub-ms do ext4 e quebraria a chave do memo no Linux.
    fs.utimesSync(p, new Date(NOW - 5000), new Date(NOW - 5000));
    expect(service.usageForProject(CWD, SINCE).byModel[0].input).toBe(100);

    // mtime novo → invalida e relê
    fs.utimesSync(p, new Date(NOW - 1000), new Date(NOW - 1000));
    expect(service.usageForProject(CWD, SINCE).byModel[0].input).toBe(900);
  });

  it('byAgentType groups main, typed sub-agents and untyped sub-agents', () => {
    writeSession('s1', [assistant('claude-opus-4-8', { input: 100, output: 10 })], NOW - 1000);
    writeSubAgent('s1', 'a1', [assistant('claude-haiku-4-5', { input: 30, output: 3, cacheRead: 70 })]);
    writeSubAgentMeta('s1', 'a1', 'Explore');
    writeSubAgent('s1', 'a2', [assistant('claude-haiku-4-5', { input: 5, output: 1 })]);
    // a2 sem meta.json → balde "subagent"
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.byAgentType).toEqual([
      { agentType: 'main', input: 100, output: 10, cache: 0 },
      { agentType: 'Explore', input: 30, output: 3, cache: 70 },
      { agentType: 'subagent', input: 5, output: 1, cache: 0 },
    ]);
  });

  it('byAgentType merges sub-agents of the same type across sessions', () => {
    writeSession('s1', [assistant('claude-opus-4-8', { input: 10, output: 1 })], NOW - 1000);
    writeSubAgent('s1', 'a1', [assistant('claude-haiku-4-5', { input: 30, output: 3 })]);
    writeSubAgentMeta('s1', 'a1', 'Explore');
    writeSession('s2', [assistant('claude-opus-4-8', { input: 20, output: 2 })], NOW - 2000);
    writeSubAgent('s2', 'b1', [assistant('claude-haiku-4-5', { input: 40, output: 4 })]);
    writeSubAgentMeta('s2', 'b1', 'Explore');
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.byAgentType).toEqual([
      { agentType: 'Explore', input: 70, output: 7, cache: 0 },
      { agentType: 'main', input: 30, output: 3, cache: 0 },
    ]);
  });

  it('repeated aggregation does not double-count (memo values are not mutated)', () => {
    writeSession('s1', [assistant('claude-opus-4-8', { input: 100, output: 10, cacheRead: 40 })], NOW - 1000);
    const first = service.usageForProject(CWD, SINCE);
    const second = service.usageForProject(CWD, SINCE);
    expect(second).toEqual(first);
    expect(second.byModel).toEqual([{ model: 'claude-opus-4-8', input: 100, output: 10, cache: 40 }]);
  });

  it('nao infla o agregado quando o transcript tem multiplos records por request', () => {
    const usageFinal = {
      input_tokens: 4, output_tokens: 428,
      cache_creation_input_tokens: 0, cache_read_input_tokens: 100,
    };
    const rec = {
      type: 'assistant',
      requestId: 'req_1',
      message: { model: 'claude-opus-4-8', role: 'assistant', stop_reason: 'end_turn', usage: usageFinal },
    };
    writeSession('multi', [rec, rec, rec], NOW - 1000);
    const usage = service.usageForProject(CWD, SINCE);
    expect(usage.byModel).toEqual([{ model: 'claude-opus-4-8', input: 4, output: 428, cache: 100 }]);
  });
});
