import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  listWorkflowAgentFiles,
  listWorkflowRunIds,
  readWorkflowJournal,
  readWorkflowRunFile,
  workflowNameFromScript,
  collectWorkflowDispatches,
} from '../../src/services/workflowRuns';

const A1 = 'aff583c71949ce23e';
const A2 = 'ac4aaaaaaaaaaaaaa';

describe('workflowRuns', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(rel: string, content: string): string {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
  }

  describe('listWorkflowAgentFiles', () => {
    it('finds agents per run and ignores unsafe folders and other files', () => {
      const sub = path.join(dir, 'subagents');
      write('subagents/workflows/wf_a1/agent-a11.jsonl', '');
      write('subagents/workflows/wf_a1/agent-a12.jsonl', '');
      write('subagents/workflows/wf_b2/agent-b21.jsonl', '');
      write('subagents/workflows/wf_x..y/agent-evil.jsonl', '');
      write('subagents/workflows/wf_a1/notes.txt', '');
      write('subagents/workflows/wf_a1/agent-a11.meta.json', '{}');
      const found = listWorkflowAgentFiles(sub)
        .map(f => `${f.runId}/${f.agentId}`).sort();
      expect(found).toEqual(['wf_a1/a11', 'wf_a1/a12', 'wf_b2/b21']);
      expect(listWorkflowAgentFiles(sub)[0].filePath).toMatch(/agent-.*\.jsonl$/);
    });

    it('returns an empty list when there is no workflows folder', () => {
      expect(listWorkflowAgentFiles(path.join(dir, 'nada'))).toEqual([]);
    });
  });

  describe('listWorkflowRunIds', () => {
    it('lists safe run folders, with or without agents', () => {
      const sub = path.join(dir, 'subagents');
      write('subagents/workflows/wf_a1/agent-a11.jsonl', '');
      write('subagents/workflows/wf_b2/journal.jsonl', '');
      write('subagents/workflows/wf_x..y/journal.jsonl', '');
      write('subagents/workflows/solto.txt', '');
      expect(listWorkflowRunIds(sub).sort()).toEqual(['wf_a1', 'wf_b2']);
      expect(listWorkflowRunIds(path.join(dir, 'nada'))).toEqual([]);
    });
  });

  describe('readWorkflowJournal', () => {
    const lines = [
      '{"type":"launched"}',
      `{"type":"started","key":"v2:1","agentId":"${A1}","label":"farol","phase":"Escrever"}`,
      '{oops',
      `{"type":"started","key":"v2:2","agentId":"${A2}"}`,
      `{"type":"started","key":"v2:2","agentId":"${A2}"}`,
      `{"type":"result","key":"v2:2","agentId":"${A2}","result":"texto longo"}`,
    ];

    it('lists started agents in order, collects finished ones and skips bad lines', () => {
      write('run/journal.jsonl', lines.join('\n') + '\n');
      const j = readWorkflowJournal(path.join(dir, 'run'));
      expect(j.started.map(s => s.agentId)).toEqual([A1, A2]);
      expect(j.started[0]).toEqual({ agentId: A1, label: 'farol', phase: 'Escrever' });
      expect([...j.finished]).toEqual([A2]);
      expect(j.mtimeMs).toBeGreaterThan(0);
      expect(JSON.stringify(j)).not.toContain('texto longo');
    });

    it('returns an empty journal when the file is missing', () => {
      const j = readWorkflowJournal(path.join(dir, 'ausente'));
      expect(j.started).toEqual([]);
      expect(j.finished.size).toBe(0);
      expect(j.mtimeMs).toBe(0);
    });
  });

  describe('readWorkflowRunFile', () => {
    it('reads name, status and the title of the last phase', () => {
      write('workflows/wf_721693ca-83e.json', JSON.stringify({
        runId: 'wf_721693ca-83e', taskId: 'wmxu3poty', workflowName: 'recon-duas-fases',
        status: 'completed', phases: [{ title: 'Escrever' }, { title: 'Resumir' }],
      }));
      const file = path.join(dir, 'workflows', 'wf_721693ca-83e.json');
      expect(readWorkflowRunFile(dir, 'wf_721693ca-83e')).toEqual({
        workflowName: 'recon-duas-fases', status: 'completed', lastPhase: 'Resumir',
        mtimeMs: fs.statSync(file).mtimeMs,
      });
    });

    it('returns null for missing, invalid or unsafe input', () => {
      write('workflows/wf_bad.json', '{nope');
      expect(readWorkflowRunFile(dir, 'wf_bad')).toBeNull();
      expect(readWorkflowRunFile(dir, 'wf_missing')).toBeNull();
      expect(readWorkflowRunFile(dir, '../x')).toBeNull();
    });
  });

  describe('workflowNameFromScript', () => {
    it('takes the part before -<runId>.js', () => {
      write('workflows/scripts/recon-duas-fases-wf_721693ca-83e.js', '');
      expect(workflowNameFromScript(dir, 'wf_721693ca-83e')).toBe('recon-duas-fases');
      expect(workflowNameFromScript(dir, 'wf_outra')).toBeUndefined();
    });
  });

  describe('collectWorkflowDispatches', () => {
    const ts = '2026-12-06T10:00:00.000Z';
    const use = (id: string, name: string) => JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name, input: { script: 'x' } }] },
    });
    const result = (id: string, toolUseResult: unknown, extra: object = {}) => JSON.stringify({
      type: 'user', timestamp: ts,
      message: { content: [{ tool_use_id: id, type: 'tool_result', content: 'Workflow launched', ...extra }] },
      toolUseResult,
    });

    it('accepts only async_launched results of a Workflow tool_use', () => {
      const map = collectWorkflowDispatches([
        use('toolu_W1', 'Workflow'),
        result('toolu_W1', {
          status: 'async_launched', taskId: 'wmxu3poty', taskType: 'local_workflow',
          workflowName: 'recon-duas-fases', runId: 'wf_721693ca-83e',
        }),
        use('toolu_W2', 'Workflow'),
        result('toolu_W2', 'Error: Review dynamic workflow before running', { is_error: true }),
        use('toolu_A1', 'Agent'),
        result('toolu_A1', { status: 'async_launched', agentId: 'abc', runId: 'wf_falso' }),
      ]);
      expect([...map.keys()]).toEqual(['wf_721693ca-83e']);
      expect(map.get('wf_721693ca-83e')).toEqual({
        toolUseId: 'toolu_W1', runId: 'wf_721693ca-83e', taskId: 'wmxu3poty',
        workflowName: 'recon-duas-fases', at: Date.parse(ts),
      });
    });

    it('ignores a result whose tool_use was not seen', () => {
      const map = collectWorkflowDispatches([
        result('toolu_Z', { status: 'async_launched', runId: 'wf_z' }),
      ]);
      expect(map.size).toBe(0);
    });

    // Transcripts de sub-agent não recebem o toolUseResult: o dado vem só no texto.
    describe('text-only tool_result (sub-agent transcript)', () => {
      const winText = 'Workflow launched in background. Task ID: wmxu3poty\n'
        + 'Transcript dir: C:\\Users\\u\\.claude\\projects\\p\\s1\\subagents\\workflows\\wf_721693ca-83e\n'
        + 'You will be notified when it completes.';
      const posixText = 'Workflow launched in background. Task ID: tk2\n'
        + 'Transcript dir: /home/u/.claude/projects/p/s1/subagents/workflows/wf_0000aaaa-111/\n';

      it('reads taskId and runId from the text, string or text blocks', () => {
        const map = collectWorkflowDispatches([
          use('toolu_W1', 'Workflow'),
          result('toolu_W1', undefined, { content: winText }),
          use('toolu_W2', 'Workflow'),
          result('toolu_W2', undefined, { content: [{ type: 'text', text: posixText }] }),
        ]);
        expect(map.get('wf_721693ca-83e')).toEqual({
          toolUseId: 'toolu_W1', runId: 'wf_721693ca-83e', taskId: 'wmxu3poty', at: Date.parse(ts),
        });
        expect(map.get('wf_0000aaaa-111')).toEqual({
          toolUseId: 'toolu_W2', runId: 'wf_0000aaaa-111', taskId: 'tk2', at: Date.parse(ts),
        });
      });

      it('ignores the text in an Agent result, an error, another text or an unsafe folder', () => {
        const map = collectWorkflowDispatches([
          use('toolu_A1', 'Agent'),
          result('toolu_A1', undefined, { content: winText }),
          use('toolu_W2', 'Workflow'),
          result('toolu_W2', undefined, { content: winText, is_error: true }),
          use('toolu_W3', 'Workflow'),
          result('toolu_W3', undefined, { content: `Nota: ${winText}` }),
          use('toolu_W4', 'Workflow'),
          result('toolu_W4', undefined, {
            content: 'Workflow launched in background. Task ID: t4\nTranscript dir: /x/subagents/workflows/outra-pasta',
          }),
        ]);
        expect(map.size).toBe(0);
      });
    });
  });
});
