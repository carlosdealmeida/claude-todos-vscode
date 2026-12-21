import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { transcriptPath, subAgentsDir, agentFilePath, agentFileResolver, cwdCandidates } from '../../src/services/transcriptPaths';
import { encodeCwdToProjectDir } from '../../src/services/projectDir';

describe('cwdCandidates', () => {
  it('adds the trailing-backslash form for a UNC share root', () => {
    const c = cwdCandidates('\\\\server\\share', 'win32');
    expect(c).toContain('\\\\server\\share\\');
    expect(c.map(encodeCwdToProjectDir)).toContain('--server-share-');
  });
  it('does not add a candidate for an ordinary path', () =>
    expect(cwdCandidates('C:\\proj', 'win32')).toEqual(['C:\\proj', 'c:\\proj']));
  it('has no duplicates when the root already ends with a backslash', () => {
    const c = cwdCandidates('\\\\server\\share\\', 'win32');
    expect(new Set(c).size).toBe(c.length);
  });
  it('returns only the cwd off Windows', () =>
    expect(cwdCandidates('/home/u/proj', 'linux')).toEqual(['/home/u/proj']));
});

describe('transcriptPaths', () => {
  let claudeDir: string;
  const CWD = '/home/user/proj';

  beforeEach(() => {
    claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-test-'));
  });
  afterEach(() => {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  });

  function makeTranscript(sessionId: string, cwd: string): string {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, '{}');
    return file;
  }

  it('returns null for an unsafe session id', () => {
    expect(transcriptPath(claudeDir, '../evil', CWD)).toBeNull();
    expect(subAgentsDir(claudeDir, '../evil', CWD)).toBeNull();
  });

  it('returns null when the transcript file is absent', () => {
    expect(transcriptPath(claudeDir, 'nope', CWD)).toBeNull();
  });

  it('finds an existing transcript file', () => {
    const file = makeTranscript('s1', CWD);
    expect(transcriptPath(claudeDir, 's1', CWD)).toBe(file);
  });

  it('resolves the subagents directory when it exists', () => {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    expect(subAgentsDir(claudeDir, 's1', CWD)).toBe(dir);
  });

  it('agentFilePath finds the agent in subagents/ first, then in a workflow run', () => {
    const sub = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
    const wf = path.join(sub, 'workflows', 'wf_a1');
    fs.mkdirSync(wf, { recursive: true });
    fs.writeFileSync(path.join(wf, 'agent-w1.jsonl'), '');
    fs.writeFileSync(path.join(wf, 'agent-both.jsonl'), '');
    fs.writeFileSync(path.join(sub, 'agent-both.jsonl'), '');
    fs.writeFileSync(path.join(sub, 'agent-top.jsonl'), '');
    expect(agentFilePath(claudeDir, 's1', CWD, 'top')).toBe(path.join(sub, 'agent-top.jsonl'));
    expect(agentFilePath(claudeDir, 's1', CWD, 'w1')).toBe(path.join(wf, 'agent-w1.jsonl'));
    expect(agentFilePath(claudeDir, 's1', CWD, 'both')).toBe(path.join(sub, 'agent-both.jsonl'));
    expect(agentFilePath(claudeDir, 's1', CWD, 'nada')).toBeNull();
    expect(agentFilePath(claudeDir, 's1', CWD, '../x')).toBeNull();
    expect(agentFilePath(claudeDir, '../s', CWD, 'top')).toBeNull();
  });

  it('agentFileResolver gives the same answers as agentFilePath', () => {
    const sub = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
    const wf1 = path.join(sub, 'workflows', 'wf_a1');
    const wf2 = path.join(sub, 'workflows', 'wf_b2');
    fs.mkdirSync(wf1, { recursive: true });
    fs.mkdirSync(wf2, { recursive: true });
    fs.writeFileSync(path.join(wf1, 'agent-w1.jsonl'), '');
    fs.writeFileSync(path.join(wf2, 'agent-w1.jsonl'), '');
    fs.writeFileSync(path.join(wf2, 'agent-w2.jsonl'), '');
    fs.writeFileSync(path.join(wf1, 'agent-both.jsonl'), '');
    fs.writeFileSync(path.join(sub, 'agent-both.jsonl'), '');
    fs.writeFileSync(path.join(sub, 'agent-top.jsonl'), '');
    const resolve = agentFileResolver(claudeDir, 's1', CWD);
    for (const id of ['top', 'w1', 'w2', 'both', 'nada', '../x']) {
      expect(resolve(id), id).toBe(agentFilePath(claudeDir, 's1', CWD, id));
    }
    expect(resolve('w2')).toBe(path.join(wf2, 'agent-w2.jsonl'));
    expect(agentFileResolver(claudeDir, '../s', CWD)('top')).toBeNull();
    expect(agentFileResolver(claudeDir, 'sem-pasta', CWD)('top')).toBeNull();
  });

  it('falls back to lowercase cwd dir on win32', () => {
    if (process.platform !== 'win32') return;
    makeTranscript('s1', 'c:\\@work\\proj');
    expect(transcriptPath(claudeDir, 's1', 'C:\\@work\\proj')).not.toBeNull();
  });
});
