import * as fs from 'fs';
import * as path from 'path';
import { encodeCwdToProjectDir } from './projectDir';

// Session ids are used to build filesystem paths. Restrict them to a safe
// character set so a crafted id (e.g. containing `..` or path separators)
// cannot traverse outside the Claude projects directory.
export const SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;

export function cwdCandidates(cwd: string, platform: NodeJS.Platform = process.platform): string[] {
  // Claude Code stores a share root (`\\server\share`) under the path with a
  // trailing backslash; path.win32.resolve adds it, and the Set below drops it
  // when the input already has it.
  const candidates = platform === 'win32'
    ? [cwd, cwd.toLowerCase(), cwd.charAt(0).toUpperCase() + cwd.slice(1).toLowerCase(), path.win32.resolve(cwd)]
    : [cwd];
  return [...new Set(candidates)];
}

export function transcriptPath(claudeDir: string, sessionId: string, cwd: string): string | null {
  if (!SAFE_SESSION_ID.test(sessionId)) return null;
  for (const candidate of cwdCandidates(cwd)) {
    const p = path.join(claudeDir, 'projects', encodeCwdToProjectDir(candidate), `${sessionId}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Transcript de um agente: direto em subagents/ ou, nos agentes de Workflow, em
// subagents/workflows/<runId>/.
export function agentFilePath(claudeDir: string, sessionId: string, cwd: string, agentId: string): string | null {
  if (!SAFE_SESSION_ID.test(agentId)) return null;
  const dir = subAgentsDir(claudeDir, sessionId, cwd);
  if (!dir) return null;
  const name = `agent-${agentId}.jsonl`;
  const direct = path.join(dir, name);
  if (fs.existsSync(direct)) return direct;
  const root = path.join(dir, 'workflows');
  let runs: fs.Dirent[];
  try {
    runs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const run of runs) {
    if (!run.isDirectory()) continue;
    const p = path.join(root, run.name, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function subAgentsDir(claudeDir: string, sessionId: string, cwd: string): string | null {
  if (!SAFE_SESSION_ID.test(sessionId)) return null;
  for (const candidate of cwdCandidates(cwd)) {
    const d = path.join(claudeDir, 'projects', encodeCwdToProjectDir(candidate), sessionId, 'subagents');
    if (fs.existsSync(d)) return d;
  }
  return null;
}
