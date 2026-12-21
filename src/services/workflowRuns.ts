// Leitura do disco das runs do tool Workflow do Claude Code. Os agentes de uma
// run ficam em <sessão>/subagents/workflows/wf_<id>/ (agent-*.jsonl, meta e
// journal.jsonl); o resumo do fim da run em <sessão>/workflows/<runId>.json e o
// script em <sessão>/workflows/scripts/<nome>-<runId>.js. Leitura tolerante:
// arquivo ausente ou inválido nunca derruba o chamador. Formatos medidos no
// disco em 2026-12-06 (spec docs/superpowers/specs/2026-12-06-agentes-de-workflow-e-modelo-desconhecido-design.md).

import * as fs from 'fs';
import * as path from 'path';
import { SAFE_SESSION_ID } from './transcriptPaths';
import { lazyParse } from './lazyParse';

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
  mtimeMs: number;
}

export function readWorkflowRunFile(sessionDir: string, runId: string): WorkflowRunFile | null {
  if (!SAFE_SESSION_ID.test(runId)) return null;
  const file = path.join(sessionDir, 'workflows', `${runId}.json`);
  let parsed: unknown;
  let mtimeMs: number;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const m = parsed as Record<string, unknown>;
  const out: WorkflowRunFile = { mtimeMs };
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

// Texto do tool_result de um Workflow aceito. Só o transcript principal recebe o
// toolUseResult; nos de sub-agent o dado vem apenas neste texto.
const LAUNCH_TEXT = 'Workflow launched in background.';
const TEXT_TASK_ID = /Task ID: (\S+)/;
const TEXT_DIR = /^Transcript dir: (.+)$/m;

// Pré-filtro, como o MARKERS do agentLifecycle: só estas linhas passam pelo JSON.parse.
const MARKERS = ['"Workflow"', 'local_workflow', LAUNCH_TEXT];

type Launch = Omit<WorkflowDispatch, 'toolUseId' | 'at'>;

// O que o toolUseResult enriquecido diz do lançamento; null se não é um aceito.
function launchFromResult(result: object): Launch | null {
  const { status, runId, taskId, workflowName } = result as Record<string, unknown>;
  if (status !== 'async_launched' || typeof runId !== 'string') return null;
  const out: Launch = { runId };
  if (typeof taskId === 'string') out.taskId = taskId;
  if (typeof workflowName === 'string') out.workflowName = workflowName;
  return out;
}

// O mesmo, lido do texto do tool_result: taskId do "Task ID:" e runId da última
// parte do "Transcript dir:" (a pasta wf_* da run).
function launchFromText(block: { content?: unknown; is_error?: unknown }): Launch | null {
  if (block.is_error === true) return null;
  const c = block.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.map(x => (x !== null && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string'
      ? (x as { text: string }).text : '')).join('\n')
    : '';
  if (!text.trimStart().startsWith(LAUNCH_TEXT)) return null;
  const dir = TEXT_DIR.exec(text)?.[1].trim();
  const runId = dir?.split(/[\\/]/).filter(Boolean).pop();
  if (!runId || !runId.startsWith('wf_') || !SAFE_SESSION_ID.test(runId)) return null;
  const out: Launch = { runId };
  const taskId = TEXT_TASK_ID.exec(text)?.[1];
  if (taskId) out.taskId = taskId;
  return out;
}

export function collectWorkflowDispatches(lines: string[]): Map<string, WorkflowDispatch> {
  const fold = new WorkflowDispatchFold();
  for (const line of lines) fold.feed(line, lazyParse(line));
  return fold.result();
}

// O collectWorkflowDispatches linha a linha (R4), para ler só o que o transcript cresceu.
export class WorkflowDispatchFold {
  private readonly out: Map<string, WorkflowDispatch>;
  private readonly workflowUses: Set<string>;

  constructor(from?: WorkflowDispatchFold) {
    this.out = new Map(from?.out);
    this.workflowUses = new Set(from?.workflowUses);
  }

  clone(): WorkflowDispatchFold {
    return new WorkflowDispatchFold(this);
  }

  result(): Map<string, WorkflowDispatch> {
    return this.out;
  }

  feed(line: string, parse: () => object | undefined): void {
    if (!line || !MARKERS.some(m => line.includes(m))) return;
    const entry = parse() as { type?: unknown; timestamp?: unknown; toolUseResult?: unknown; message?: { content?: unknown } } | undefined;
    if (!entry) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;

    if (entry.type === 'assistant') {
      for (const b of content) {
        const block = b as { type?: unknown; id?: unknown; name?: unknown } | null;
        if (block && block.type === 'tool_use' && block.name === 'Workflow' && typeof block.id === 'string') {
          this.workflowUses.add(block.id);
        }
      }
      return;
    }
    if (entry.type !== 'user') return;
    const result = entry.toolUseResult;
    // Com o toolUseResult em objeto (transcript principal), só ele vale; sem ele, o texto.
    const enriched = result !== null && typeof result === 'object';
    const fromResult = enriched ? launchFromResult(result) : null;
    if (enriched && !fromResult) return;
    for (const b of content) {
      const block = b as { type?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown } | null;
      if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      if (!this.workflowUses.has(block.tool_use_id)) continue;
      const launch = fromResult ?? launchFromText(block);
      if (!launch) continue;
      const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : 0;
      this.out.set(launch.runId, { toolUseId: block.tool_use_id, ...launch, at: Number.isFinite(ms) ? ms : 0 });
      break;
    }
  }
}
