import { describe, it, expect } from 'vitest';
import { collectBackgroundShells, ShellsFold, shellLabel, SHELL_LABEL_MAX } from '../../src/services/backgroundShells';
import { lazyParse } from '../../src/services/lazyParse';

const T = (min: number) => new Date(Date.parse('2026-12-22T10:00:00Z') + min * 60_000).toISOString();
const at = (min: number) => Date.parse(T(min));
const line = (o: object) => JSON.stringify(o);
const OUT = (id: string) => `C:\\Users\\u\\AppData\\Local\\Temp\\claude\\h\\sess\\tasks\\${id}.output`;

// Formatos reais (Claude Code 2.1.35x), medidos no disco em 2026-12-22.
const resultText = (id: string) =>
  `Command running in background with ID: ${id}. Output is being written to: ${OUT(id)}. You will be notified when it completes — do not poll that file or sleep while waiting.`;

function bash(toolUseId: string, input: Record<string, unknown>, min: number, sidechain = false): string {
  return line({
    type: 'assistant', timestamp: T(min), ...(sidechain ? { isSidechain: true } : {}),
    message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input }] },
  });
}

// Principal: o id vem estruturado no toolUseResult.
function started(toolUseId: string, id: string, min: number): string {
  return line({
    type: 'user', timestamp: T(min),
    toolUseResult: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id, backgroundOutputPath: OUT(id) },
    message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: resultText(id) }] },
  });
}

// Sub-agent: sem toolUseResult, só o texto.
function startedTextOnly(toolUseId: string, id: string, min: number, asBlocks = false): string {
  return line({
    type: 'user', isSidechain: true, timestamp: T(min),
    message: { content: [{ type: 'tool_result', tool_use_id: toolUseId,
      content: asBlocks ? [{ type: 'text', text: resultText(id) }] : resultText(id) }] },
  });
}

const notification = (id: string, status: string | null) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<output-file>${OUT(id)}</output-file>\n`
  + (status ? `<status>${status}</status>\n<summary>Background command "x" ${status}</summary>\n` : `<summary>Monitor event: "x"</summary>\n<event>linha</event>\n`)
  + '</task-notification>';

function ended(id: string, status: string | null, min: number): string {
  return line({ type: 'user', timestamp: T(min), message: { content: notification(id, status) } });
}

function endedMidTurn(id: string, status: string, min: number): string {
  return line({ type: 'attachment', timestamp: T(min), attachment: { type: 'queued_command', prompt: notification(id, status) } });
}

const stopPayload = (id: string) => ({ message: `Successfully stopped task: ${id} (npm run dev)`, task_id: id, task_type: 'local_bash', command: 'npm run dev' });

function stopped(id: string, min: number, textOnly = false): string {
  return line({
    type: 'user', timestamp: T(min), ...(textOnly ? {} : { toolUseResult: stopPayload(id) }),
    message: { content: [{ type: 'tool_result', tool_use_id: `toolu_stop_${id}`, content: JSON.stringify(stopPayload(id)) }] },
  });
}

describe('collectBackgroundShells', () => {
  it('a shell launched in the main transcript runs until its notification', () => {
    const launch = [
      bash('tu1', { command: 'npm run build', description: 'Roda o build', run_in_background: true }, 0),
      started('tu1', 'bbuild01', 0),
    ];
    expect(collectBackgroundShells(launch, true)).toEqual([
      { id: 'bbuild01', label: 'Roda o build', startedAt: at(0), outputPath: OUT('bbuild01') },
    ]);
    expect(collectBackgroundShells([...launch, ended('bbuild01', 'completed', 4)], true)).toEqual([]);
  });

  it('every end status counts: completed, failed, stopped, killed', () => {
    for (const status of ['completed', 'failed', 'stopped', 'killed']) {
      const lines = [bash('tu1', { command: 'x', run_in_background: true }, 0), started('tu1', 'b1', 0), ended('b1', status, 1)];
      expect(collectBackgroundShells(lines, true), status).toEqual([]);
    }
  });

  it('a Monitor event (notification without status) is not an end', () => {
    const lines = [bash('tu1', { command: 'x', run_in_background: true }, 0), started('tu1', 'b1', 0), ended('b1', null, 1)];
    expect(collectBackgroundShells(lines, true).map(s => s.id)).toEqual(['b1']);
  });

  it('a notification delivered mid-turn (queued_command) ends the shell', () => {
    const lines = [bash('tu1', { command: 'x', run_in_background: true }, 0), started('tu1', 'b1', 0), endedMidTurn('b1', 'completed', 1)];
    expect(collectBackgroundShells(lines, true)).toEqual([]);
  });

  it('TaskStop ends the shell, structured or as JSON text', () => {
    const base = [bash('tu1', { command: 'x', run_in_background: true }, 0), started('tu1', 'b1', 0)];
    expect(collectBackgroundShells([...base, stopped('b1', 1)], true)).toEqual([]);
    expect(collectBackgroundShells([...base, stopped('b1', 1, true)], true)).toEqual([]);
  });

  it('a sub-agent transcript has the id only in the text (string or blocks)', () => {
    for (const asBlocks of [false, true]) {
      const lines = [
        bash('tu1', { command: 'gradlew build', description: 'Build do plugin', run_in_background: true }, 0, true),
        startedTextOnly('tu1', 'bsub01', 1, asBlocks),
      ];
      expect(collectBackgroundShells(lines, false)).toEqual([
        { id: 'bsub01', label: 'Build do plugin', startedAt: at(1), outputPath: OUT('bsub01') },
      ]);
    }
  });

  it('the main transcript skips sidechain copies', () => {
    const lines = [
      bash('tu1', { command: 'x', run_in_background: true }, 0, true),
      startedTextOnly('tu1', 'b1', 0),
    ];
    expect(collectBackgroundShells(lines, true)).toEqual([]);
  });

  it('a foreground Bash, or one whose result has no id, is not a shell', () => {
    const lines = [
      bash('tu1', { command: 'ls' }, 0),
      line({ type: 'user', timestamp: T(0), message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command running in background with ID: bfake. (pasted)' }] } }),
      bash('tu2', { command: 'x', run_in_background: true }, 1),
      line({ type: 'user', timestamp: T(1), message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'Error: permission denied', is_error: true }] } }),
    ];
    expect(collectBackgroundShells(lines, true)).toEqual([]);
  });

  it('keeps launch order and only the ones still running', () => {
    const lines = [
      bash('tu1', { command: 'a', run_in_background: true }, 0), started('tu1', 'b1', 0),
      bash('tu2', { command: 'b', run_in_background: true }, 1), started('tu2', 'b2', 1),
      bash('tu3', { command: 'c', run_in_background: true }, 2), started('tu3', 'b3', 2),
      ended('b2', 'completed', 3),
    ];
    expect(collectBackgroundShells(lines, true).map(s => s.id)).toEqual(['b1', 'b3']);
  });

  it('a line without timestamp gives startedAt 0', () => {
    const lines = [
      bash('tu1', { command: 'x', run_in_background: true }, 0),
      line({ type: 'user', toolUseResult: { backgroundTaskId: 'b1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: resultText('b1') }] } }),
    ];
    expect(collectBackgroundShells(lines, true)[0].startedAt).toBe(0);
  });
});

describe('ShellsFold', () => {
  it('a clone fed with the tail leaves the original untouched', () => {
    const fold = new ShellsFold(true);
    for (const l of [bash('tu1', { command: 'x', run_in_background: true }, 0), started('tu1', 'b1', 0)]) fold.feed(l, lazyParse(l));
    const tail = ended('b1', 'completed', 1);
    const copy = fold.clone();
    copy.feed(tail, lazyParse(tail));
    expect(copy.result()).toEqual([]);
    expect(fold.result().map(s => s.id)).toEqual(['b1']);
  });

  it('a launch split across feeds (tool_use then result) still pairs', () => {
    const fold = new ShellsFold(true);
    const a = bash('tu1', { command: 'x', run_in_background: true }, 0);
    fold.feed(a, lazyParse(a));
    const copy = fold.clone();
    const b = started('tu1', 'b1', 0);
    copy.feed(b, lazyParse(b));
    expect(copy.result().map(s => s.id)).toEqual(['b1']);
  });
});

describe('shellLabel', () => {
  it('uses the description, else the first line of the command, cut', () => {
    expect(shellLabel({ description: '  Roda o build  ', command: 'npm run build' })).toBe('Roda o build');
    expect(shellLabel({ command: '\n  npm run dev\nsecond line' })).toBe('npm run dev');
    const long = 'x'.repeat(100);
    expect(shellLabel({ command: long })).toBe(`${'x'.repeat(SHELL_LABEL_MAX - 1)}…`);
    expect(shellLabel({})).toBe('');
  });
});
