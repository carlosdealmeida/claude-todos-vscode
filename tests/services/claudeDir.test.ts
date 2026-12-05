import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { resolveClaudeDir } from '../../src/services/claudeDir';

describe('resolveClaudeDir', () => {
  const home = '/home/u';
  it('prefers claudeTodos.claudeDir', () =>
    expect(resolveClaudeDir({ override: '/x', claudeCodeEnv: [{ name: 'CLAUDE_CONFIG_DIR', value: '/y' }], env: { CLAUDE_CONFIG_DIR: '/z' }, home })).toBe('/x'));
  it('then CLAUDE_CONFIG_DIR from claudeCode.environmentVariables', () =>
    expect(resolveClaudeDir({ override: '  ', claudeCodeEnv: [{ name: 'OTHER', value: '/o' }, { name: 'CLAUDE_CONFIG_DIR', value: '/y' }], env: { CLAUDE_CONFIG_DIR: '/z' }, home })).toBe('/y'));
  it('then the process env', () =>
    expect(resolveClaudeDir({ claudeCodeEnv: [], env: { CLAUDE_CONFIG_DIR: '/z' }, home })).toBe('/z'));
  it('falls back to ~/.claude', () =>
    expect(resolveClaudeDir({ env: {}, home })).toBe(path.join(home, '.claude')));
  it('ignores a malformed claudeCode.environmentVariables', () => {
    for (const bad of [null, 'x', {}, [null], [{ name: 'CLAUDE_CONFIG_DIR' }], [{ name: 'CLAUDE_CONFIG_DIR', value: 3 }], [{ name: 'CLAUDE_CONFIG_DIR', value: '' }]])
      expect(resolveClaudeDir({ claudeCodeEnv: bad, env: {}, home })).toBe(path.join(home, '.claude'));
  });
  it('keeps the value as given (spaces, trailing separator)', () =>
    expect(resolveClaudeDir({ env: { CLAUDE_CONFIG_DIR: 'C:\\My Data\\claude\\' }, home })).toBe('C:\\My Data\\claude\\'));
});
