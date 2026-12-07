import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readSubAgentMeta } from '../../src/services/subAgentMeta';

describe('readSubAgentMeta', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-test-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(name: string, content: string): string {
    const p = path.join(dir, name);
    fs.writeFileSync(p, content);
    return p;
  }

  it('reads a complete meta.json next to the transcript', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    write('agent-abc123.meta.json', JSON.stringify({
      agentType: 'general-purpose',
      description: 'Implementar Task 1',
      toolUseId: 'toolu_01XYZ',
      spawnDepth: 1,
    }));
    expect(readSubAgentMeta(jsonl)).toEqual({
      agentType: 'general-purpose',
      description: 'Implementar Task 1',
      toolUseId: 'toolu_01XYZ',
      spawnDepth: 1,
    });
  });

  it('returns null when the meta file does not exist', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    expect(readSubAgentMeta(jsonl)).toBeNull();
  });

  it('returns null when the meta file is not valid JSON', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    write('agent-abc123.meta.json', '{not json');
    expect(readSubAgentMeta(jsonl)).toBeNull();
  });

  it('returns the meta without toolUseId when it is missing or not a string', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    write('agent-abc123.meta.json', JSON.stringify({ agentType: 'Explore', spawnDepth: 2, toolUseId: 7 }));
    expect(readSubAgentMeta(jsonl)).toEqual({ agentType: 'Explore', spawnDepth: 2 });
  });

  it('reads the meta of a Workflow agent, which has no toolUseId', () => {
    const jsonl = write('agent-aff.jsonl', '');
    write('agent-aff.meta.json', JSON.stringify({
      agentType: 'workflow-subagent', isBuiltIn: true, description: 'farol',
      workflowPhase: 'Escrever', spawnDepth: 1, model: 'claude-haiku-5-5', inWorkflowRun: true,
    }));
    const meta = readSubAgentMeta(jsonl);
    expect(meta).toEqual({
      agentType: 'workflow-subagent', description: 'farol', workflowPhase: 'Escrever', spawnDepth: 1,
    });
    expect(meta).not.toHaveProperty('toolUseId');
  });

  it('returns null for JSON that is not an object', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    write('agent-abc123.meta.json', '"texto"');
    expect(readSubAgentMeta(jsonl)).toBeNull();
  });

  it('omits optional fields with wrong types instead of failing', () => {
    const jsonl = write('agent-abc123.jsonl', '');
    write('agent-abc123.meta.json', JSON.stringify({
      toolUseId: 'toolu_01A',
      agentType: 42,
      spawnDepth: 'two',
    }));
    expect(readSubAgentMeta(jsonl)).toEqual({ toolUseId: 'toolu_01A' });
  });
});
