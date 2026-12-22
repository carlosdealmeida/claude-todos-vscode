// Shells em background (ROADMAP item 23, 0.30). Módulo PURO (sem fs): recebe as
// linhas de UM transcript e devolve os shells lançados ali que ainda não
// terminaram. Formatos medidos no disco em 2026-12-22
// (spec docs/specs/2026-12-22-shells-em-background-e-ponte-design.md):
// - lançamento: tool_use Bash com input.run_in_background, e o tool_result dele
//   com o id (toolUseResult.backgroundTaskId no principal; só o texto nos sub-agents);
// - fim: <task-notification> com o mesmo <task-id> E um <status>, no mesmo
//   transcript (sem <status> é evento do Monitor), ou o TaskStop do shell.
// Quem decide se um shell sem fim ainda roda é quem o lançou (o TodosParser).

import { lazyParse } from './lazyParse';

export interface ShellLaunch {
  id: string;
  label: string;
  startedAt: number; // epoch ms do tool_result; 0 sem timestamp
  outputPath?: string;
}

export const SHELL_LABEL_MAX = 60;

const MARKERS = ['run_in_background', 'Command running in background', '<task-notification>', 'Successfully stopped task'];
const ID_TEXT = /Command running in background with ID: ([\w-]+)/;
const OUTPUT_TEXT = /Output is being written to: (.+?\.output)/;
const NOTIFICATION = '<task-notification>';
const TASK_ID = /<task-id>([^<]+)<\/task-id>/;
const STATUS = /<status>[^<]+<\/status>/;
const STOPPED = 'Successfully stopped task';

interface RawEntry {
  type?: unknown;
  isSidechain?: unknown;
  timestamp?: unknown;
  toolUseResult?: unknown;
  attachment?: unknown;
  message?: { content?: unknown };
}

type Block = { type?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown; content?: unknown };

// A descrição do Bash; sem ela, a primeira linha não vazia do comando, cortada.
export function shellLabel(input: { description?: unknown; command?: unknown }): string {
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const raw = description !== ''
    ? description
    : typeof input.command === 'string'
      ? input.command.split('\n').map(l => l.trim()).find(l => l !== '') ?? ''
      : '';
  return raw.length > SHELL_LABEL_MAX ? `${raw.slice(0, SHELL_LABEL_MAX - 1)}…` : raw;
}

function epochOf(ts: unknown): number {
  if (typeof ts !== 'string') return 0;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : 0;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(b => (b !== null && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string'
      ? (b as { text: string }).text
      : ''))
    .join('\n');
}

// O id do shell de um texto que É uma notificação de fim; null para evento do
// Monitor, para outro texto e para um que só cite uma notificação no meio.
function endedId(text: string): string | null {
  if (!text.startsWith(NOTIFICATION) || !STATUS.test(text)) return null;
  return TASK_ID.exec(text)?.[1] ?? null;
}

// O task_id de um resultado de TaskStop bem-sucedido: estruturado ou texto JSON.
function stoppedId(structured: unknown, text: string): string | null {
  let payload: unknown = structured;
  if ((payload === undefined || payload === null) && text.trimStart().startsWith('{') && text.includes(STOPPED)) {
    try { payload = JSON.parse(text); } catch { return null; }
  }
  if (payload === null || typeof payload !== 'object') return null;
  const { message, task_id: taskId } = payload as { message?: unknown; task_id?: unknown };
  return typeof taskId === 'string' && typeof message === 'string' && message.startsWith(STOPPED) ? taskId : null;
}

export function collectBackgroundShells(lines: string[], skipSidechain: boolean): ShellLaunch[] {
  const fold = new ShellsFold(skipSidechain);
  for (const l of lines) fold.feed(l, lazyParse(l));
  return fold.result();
}

// Acumulador linha a linha (R4): o transcript é lido só no que cresce, e a
// cauda sem '\n' entra numa cópia.
export class ShellsFold {
  // tool_use de Bash em background ainda sem tool_result: id do tool_use -> rótulo.
  private readonly pending: Map<string, string>;
  // Lançados e sem fim, na ordem de lançamento.
  private readonly open: Map<string, ShellLaunch>;

  constructor(private readonly skipSidechain: boolean, from?: ShellsFold) {
    this.pending = new Map(from?.pending);
    this.open = new Map(from?.open);
  }

  clone(): ShellsFold {
    return new ShellsFold(this.skipSidechain, this);
  }

  result(): ShellLaunch[] {
    return [...this.open.values()];
  }

  feed(line: string, parse: () => object | undefined): void {
    if (!line || !MARKERS.some(m => line.includes(m))) return;
    const entry = parse() as RawEntry | undefined;
    if (!entry || (this.skipSidechain && entry.isSidechain === true)) return;
    const content = entry.message?.content;

    if (entry.type === 'attachment') {
      const attachment = entry.attachment as { type?: unknown; prompt?: unknown } | null | undefined;
      if (attachment?.type === 'queued_command' && typeof attachment.prompt === 'string') {
        const id = endedId(attachment.prompt);
        if (id !== null) this.open.delete(id);
      }
      return;
    }

    if (entry.type === 'assistant' && Array.isArray(content)) {
      for (const block of content as Block[]) {
        if (block?.type !== 'tool_use' || block.name !== 'Bash' || typeof block.id !== 'string') continue;
        const input = block.input as { run_in_background?: unknown; description?: unknown; command?: unknown } | undefined;
        if (input?.run_in_background === true) this.pending.set(block.id, shellLabel(input));
      }
      return;
    }

    if (entry.type !== 'user') return;
    if (typeof content === 'string') {
      const id = endedId(content);
      if (id !== null) this.open.delete(id);
      return;
    }
    if (!Array.isArray(content)) return;

    const result = entry.toolUseResult as { backgroundTaskId?: unknown; backgroundOutputPath?: unknown } | null | undefined;
    for (const block of content as Block[]) {
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const text = textOf(block.content);
      const label = this.pending.get(block.tool_use_id);
      if (label !== undefined) {
        this.pending.delete(block.tool_use_id);
        const structuredId = typeof result?.backgroundTaskId === 'string' ? result.backgroundTaskId : undefined;
        const id = structuredId ?? ID_TEXT.exec(text)?.[1];
        if (id === undefined) continue;
        const outputPath = typeof result?.backgroundOutputPath === 'string'
          ? result.backgroundOutputPath
          : OUTPUT_TEXT.exec(text)?.[1];
        this.open.set(id, {
          id, label, startedAt: epochOf(entry.timestamp),
          ...(outputPath !== undefined ? { outputPath } : {}),
        });
        continue;
      }
      const stopped = stoppedId(entry.toolUseResult, text);
      if (stopped !== null) this.open.delete(stopped);
    }
  }
}
