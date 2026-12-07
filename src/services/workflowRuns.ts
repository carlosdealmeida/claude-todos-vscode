// Leitura do disco das runs do tool Workflow do Claude Code. Os agentes de uma
// run ficam em <sessão>/subagents/workflows/wf_<id>/ (agent-*.jsonl, meta e
// journal.jsonl); o resumo do fim da run em <sessão>/workflows/<runId>.json e o
// script em <sessão>/workflows/scripts/<nome>-<runId>.js. Leitura tolerante:
// arquivo ausente ou inválido nunca derruba o chamador. Formatos medidos no
// disco em 2026-12-06 (spec docs/superpowers/specs/2026-12-06-agentes-de-workflow-e-modelo-desconhecido-design.md).

import * as fs from 'fs';
import * as path from 'path';
import { SAFE_SESSION_ID } from './transcriptPaths';

export interface WorkflowAgentFile {
  agentId: string;
  runId: string;
  filePath: string;
}

const AGENT_FILE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;

function safeDirents(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function listWorkflowAgentFiles(subagentsDir: string): WorkflowAgentFile[] {
  const out: WorkflowAgentFile[] = [];
  const root = path.join(subagentsDir, 'workflows');
  for (const run of safeDirents(root)) {
    if (!run.isDirectory() || !SAFE_SESSION_ID.test(run.name)) continue;
    const runDir = path.join(root, run.name);
    for (const file of safeDirents(runDir)) {
      if (!file.isFile()) continue;
      const m = AGENT_FILE.exec(file.name);
      if (m) out.push({ agentId: m[1], runId: run.name, filePath: path.join(runDir, file.name) });
    }
  }
  return out;
}

// Pastas de run em subagents/workflows/ (nome seguro), tenham ou não agentes:
// uma run recém-lançada pode ter só o journal.
export function listWorkflowRunIds(subagentsDir: string): string[] {
  return safeDirents(path.join(subagentsDir, 'workflows'))
    .filter(d => d.isDirectory() && SAFE_SESSION_ID.test(d.name))
    .map(d => d.name);
}

export interface WorkflowJournal {
  started: { agentId: string; label?: string; phase?: string }[];
  finished: Set<string>;
  mtimeMs: number;
}

// O campo `result` das linhas do journal traz o retorno inteiro do agente: é
// lido linha a linha e nunca guardado.
export function readWorkflowJournal(runDir: string): WorkflowJournal {
  const out: WorkflowJournal = { started: [], finished: new Set(), mtimeMs: 0 };
  const file = path.join(runDir, 'journal.jsonl');
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
    out.mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return out;
  }
  const seen = new Set<string>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed === null || typeof parsed !== 'object') continue;
      rec = parsed as Record<string, unknown>;
    } catch { continue; }
    const id = rec.agentId;
    if (typeof id !== 'string' || !SAFE_SESSION_ID.test(id)) continue;
    if (rec.type === 'started') {
      if (seen.has(id)) continue;
      seen.add(id);
      const s: WorkflowJournal['started'][number] = { agentId: id };
      if (typeof rec.label === 'string') s.label = rec.label;
      if (typeof rec.phase === 'string') s.phase = rec.phase;
      out.started.push(s);
    } else if (rec.type === 'result') {
      out.finished.add(id);
    }
  }
  return out;
}

export interface WorkflowRunFile {
  workflowName?: string;
  status?: string;
  lastPhase?: string;
}

export function readWorkflowRunFile(sessionDir: string, runId: string): WorkflowRunFile | null {
  if (!SAFE_SESSION_ID.test(runId)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(sessionDir, 'workflows', `${runId}.json`), 'utf-8'));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const m = parsed as Record<string, unknown>;
  const out: WorkflowRunFile = {};
  if (typeof m.workflowName === 'string') out.workflowName = m.workflowName;
  if (typeof m.status === 'string') out.status = m.status;
  if (Array.isArray(m.phases) && m.phases.length > 0) {
    const last = m.phases[m.phases.length - 1] as { title?: unknown } | null;
    if (last && typeof last.title === 'string') out.lastPhase = last.title;
  }
  return out;
}

// O script da run é <nome>-<runId>.js; o nome do workflow é o trecho antes do runId.
export function workflowNameFromScript(sessionDir: string, runId: string): string | undefined {
  if (!SAFE_SESSION_ID.test(runId)) return undefined;
  const suffix = `-${runId}.js`;
  for (const f of safeDirents(path.join(sessionDir, 'workflows', 'scripts'))) {
    if (f.isFile() && f.name.endsWith(suffix) && f.name.length > suffix.length) {
      return f.name.slice(0, -suffix.length);
    }
  }
  return undefined;
}

export interface WorkflowDispatch {
  toolUseId: string;
  runId: string;
  taskId?: string;
  workflowName?: string;
  at: number; // epoch ms do record do resultado; 0 sem timestamp
}

// Pré-filtro, como o MARKERS do agentLifecycle: só estas linhas passam pelo JSON.parse.
const MARKERS = ['"Workflow"', 'local_workflow'];

export function collectWorkflowDispatches(lines: string[]): Map<string, WorkflowDispatch> {
  const out = new Map<string, WorkflowDispatch>();
  const workflowUses = new Set<string>();
  for (const line of lines) {
    if (!line || !MARKERS.some(m => line.includes(m))) continue;
    let entry: { type?: unknown; timestamp?: unknown; toolUseResult?: unknown; message?: { content?: unknown } };
    try { entry = JSON.parse(line) as typeof entry; } catch { continue; }
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;

    if (entry.type === 'assistant') {
      for (const b of content) {
        const block = b as { type?: unknown; id?: unknown; name?: unknown } | null;
        if (block && block.type === 'tool_use' && block.name === 'Workflow' && typeof block.id === 'string') {
          workflowUses.add(block.id);
        }
      }
      continue;
    }
    if (entry.type !== 'user') continue;
    const result = entry.toolUseResult;
    if (result === null || typeof result !== 'object') continue;
    const { status, runId, taskId, workflowName } = result as Record<string, unknown>;
    if (status !== 'async_launched' || typeof runId !== 'string') continue;
    for (const b of content) {
      const block = b as { type?: unknown; tool_use_id?: unknown } | null;
      if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      if (!workflowUses.has(block.tool_use_id)) continue;
      const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : 0;
      const d: WorkflowDispatch = { toolUseId: block.tool_use_id, runId, at: Number.isFinite(ms) ? ms : 0 };
      if (typeof taskId === 'string') d.taskId = taskId;
      if (typeof workflowName === 'string') d.workflowName = workflowName;
      out.set(runId, d);
      break;
    }
  }
  return out;
}
