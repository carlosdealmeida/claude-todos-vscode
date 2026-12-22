import * as fs from 'fs';
import * as path from 'path';
import type { AgentTodos, AwaitingInput, BackgroundShell, PendingQuestion, Todo, TodoStatus } from '../types';
import { transcriptPath as resolveTranscriptPath, subAgentsDir as resolveSubAgentsDir } from './transcriptPaths';
import { readSubAgentMeta, type SubAgentMeta } from './subAgentMeta';
import { TranscriptActivity } from './transcriptActivity';
import { LifecycleFold, mergeLifecycles, WAITING_SILENCE_MS, type LifecycleEntry } from './agentLifecycle';
import { IncrementalFiles } from './transcriptReader';
import { lazyParse } from './lazyParse';
import { ShellsFold, type ShellLaunch } from './backgroundShells';
import {
  WorkflowDispatchFold,
  listWorkflowAgentFiles,
  listWorkflowRunIds,
  readWorkflowJournal,
  readWorkflowRunFile,
  workflowNameFromScript,
  type WorkflowDispatch,
} from './workflowRuns';

const VALID_STATUSES: TodoStatus[] = ['pending', 'in_progress', 'completed'];

// Numa run que termina normalmente, a pasta dela ainda recebe escrita até ~80 ms
// depois do run file (medido nas 3 runs do disco). Uma retomada depende de
// alguém pedir, então começa bem depois disso.
const RESUME_AFTER_RUN_FILE_MS = 5_000;

function parseEpoch(ts: string | undefined): number | undefined {
  if (!ts) return undefined;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : undefined;
}

// A descrição do TaskCreate entra no tooltip da task: corte para não virar um
// tooltip de tela inteira.
const DESCRIPTION_MAX = 300;

// Um agente que volta a gravar depois do aviso de espera acordou. A folga cobre a
// última escrita dele, que pode cair logo depois do aviso no transcript do main.
const WOKE_AFTER_WAIT_MS = 60_000;

type TodoExtras = Partial<Pick<Todo, 'startedAt' | 'completedAt' | 'sourceLine' | 'createdAt' | 'description'>>;

// Monta um Todo omitindo campos opcionais indefinidos, para não inflar o
// snapshot nem quebrar comparações que só esperam os 3 campos obrigatórios.
function makeTodo(content: string, activeForm: string, status: TodoStatus, extras: TodoExtras = {}): Todo {
  const todo: Todo = { content, activeForm, status };
  if (extras.startedAt !== undefined) todo.startedAt = extras.startedAt;
  if (extras.completedAt !== undefined) todo.completedAt = extras.completedAt;
  if (extras.sourceLine !== undefined) todo.sourceLine = extras.sourceLine;
  if (extras.createdAt !== undefined) todo.createdAt = extras.createdAt;
  if (extras.description !== undefined) todo.description = extras.description;
  return todo;
}

// Descrição do TaskCreate que vale mostrar: aparada, diferente do subject e
// cortada em DESCRIPTION_MAX caracteres (com reticências).
function taskDescription(raw: unknown, subject: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (text === '' || text === subject.trim()) return undefined;
  return text.length > DESCRIPTION_MAX ? `${text.slice(0, DESCRIPTION_MAX - 1)}…` : text;
}

interface ContentBlock {
  type?: string;
  name?: string;
  id?: string;
  tool_use_id?: string;
  content?: unknown;
  input?: {
    todos?: unknown;
    name?: unknown;
    description?: unknown;
    prompt?: unknown;
    subject?: unknown;
    activeForm?: unknown;
    taskId?: unknown;
    status?: unknown;
    questions?: unknown;
    plan?: unknown;
  };
}

interface TranscriptEntry {
  type?: string;
  isSidechain?: boolean;
  timestamp?: string;
  toolUseResult?: {
    agentId?: unknown;
    agent_id?: unknown;
    task?: { id?: unknown };
  };
  message?: {
    role?: string;
    content?: ContentBlock[] | string;
  };
}

// R7: desde a 2.1.300 o transcript também grava records api-request-blob com
// CÓPIAS das mensagens (tool_use, tool_result, TodoWrite…), sem timestamp nem
// toolUseResult. Só user/assistant são conversa; uma linha sem `type` (formato
// mínimo) também conta.
function isConversationEntry(entry: TranscriptEntry): boolean {
  return entry.type === undefined || entry.type === 'user' || entry.type === 'assistant';
}

interface Dispatch {
  label?: string;   // input.name ?? input.description da invocação
  prompt?: string;
  result: 'none' | 'completed' | 'rejected';
}

// Um transcript de agente lido no passe 1 do listSubAgents. `runId` só nos
// agentes de uma run do Workflow (subagents/workflows/<runId>/).
interface FileInfo {
  agentId: string;
  runId?: string;
  prompt: string | null;
  todos: Todo[];
  todosUpdatedAt?: number;
  updatedAt: number;
  meta: SubAgentMeta | null;
  dispatches: Map<string, Dispatch>;
  workflowDispatches: Map<string, WorkflowDispatch>;
  lifecycle: Map<string, LifecycleEntry>;
  shells: ShellLaunch[];
}

// Disparo de Workflow com o dono do transcript onde ele está (sessionId ou agentId).
interface OwnedWorkflowDispatch {
  ownerAgentId: string;
  dispatch: WorkflowDispatch;
  ordinal: number;
}

// tool_use que espera o usuário -> tipo da espera.
const WAIT_TOOLS: Record<string, AwaitingInput> = {
  AskUserQuestion: 'question',
  ExitPlanMode: 'plan',
};

// Última espera por input do usuário ainda sem resposta: um tool_use de
// AskUserQuestion/ExitPlanMode cujo tool_result não chegou (resposta, rejeição
// e o timeout do harness geram tool_result — a pendência limpa sozinha).
// Map preserva ordem de inserção → o último valor é o pendente mais recente.
export function detectAwaitingInput(lines: string[], skipSidechain: boolean): AwaitingInput | null {
  const pending = new Map<string, AwaitingInput>();
  for (const line of lines) {
    if (!line) continue;
    let entry: TranscriptEntry;
    try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
    if (skipSidechain && entry.isSidechain) continue;
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.name === 'string'
          && block.name in WAIT_TOOLS && typeof block.id === 'string') {
        pending.set(block.id, WAIT_TOOLS[block.name]);
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        pending.delete(block.tool_use_id);
      }
    }
  }
  let last: AwaitingInput | null = null;
  for (const v of pending.values()) last = v;
  return last;
}

// Conteudo da espera pendente, para exibir no painel (a irma detectAwaitingInput
// devolve so o tipo, que e o que o notifier compara por identidade).
// So o ULTIMO tool_use ainda aberto vira lista: medido em 320 chamadas reais,
// nunca ha duas chamadas concorrentes abertas — o que ha sao chamadas com ate
// 4 perguntas (15% dos casos).
export function detectPendingQuestions(lines: string[], skipSidechain: boolean): PendingQuestion[] {
  const pending = new Map<string, PendingQuestion[]>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    let entry: TranscriptEntry;
    try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
    if (skipSidechain && entry.isSidechain) continue;
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.id === 'string') {
        const items = pendingItemsFor(block, i);
        if (items.length > 0) pending.set(block.id, items);
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        pending.delete(block.tool_use_id);
      }
    }
  }
  let last: PendingQuestion[] = [];
  for (const v of pending.values()) last = v;
  return last;
}

function pendingItemsFor(block: ContentBlock, line: number): PendingQuestion[] {
  if (block.name === 'AskUserQuestion') {
    const raw = block.input?.questions;
    if (!Array.isArray(raw)) return [];
    const out: PendingQuestion[] = [];
    for (const q of raw) {
      if (!q || typeof q !== 'object') continue;
      const { question, header } = q as { question?: unknown; header?: unknown };
      if (typeof question !== 'string' || question === '') continue;
      out.push({
        kind: 'question',
        ...(typeof header === 'string' && header !== '' ? { header } : {}),
        text: question,
        line,
      });
    }
    return out;
  }
  if (block.name === 'ExitPlanMode') {
    const plan = block.input?.plan;
    if (typeof plan !== 'string') return [];
    const first = plan.split('\n').map(l => l.trim()).find(l => l !== '');
    return first ? [{ kind: 'plan', text: first, line }] : [];
  }
  return [];
}

type Parse = () => object | undefined;

function isValidTodo(item: unknown): item is Todo {
  if (!item || typeof item !== 'object') return false;
  const t = item as Record<string, unknown>;
  return typeof t.content === 'string'
    && typeof t.activeForm === 'string'
    && typeof t.status === 'string'
    && VALID_STATUSES.includes(t.status as TodoStatus);
}

function resolveCreatedTaskId(entry: TranscriptEntry, block: ContentBlock): string | null {
  const fromResult = entry.toolUseResult?.task?.id;
  if (typeof fromResult === 'string') return fromResult;
  if (typeof block.content === 'string') {
    const match = block.content.match(/Task #(\d+)/);
    if (match) return match[1];
  }
  return null;
}

// R4: cada leitura de um transcript é um acumulador alimentado linha a linha, só
// com o que o arquivo cresceu desde a última atualização. A cauda (linha ainda
// sem '\n') entra numa cópia (clone), nunca no estado guardado. O resultado é o
// mesmo da varredura do arquivo inteiro.

// As esperas pendentes do main, para o awaitingInput e o pendingQuestions ao
// mesmo tempo. Mantém DOIS acumuladores (não deriva um do outro): um
// AskUserQuestion malformado conta como pendência pro awaitingInput mas produz
// zero itens pro pendingQuestions — a semântica de detectAwaitingInput e
// detectPendingQuestions, que esta leitura preserva.
class WaitsFold {
  private readonly awaiting: Map<string, AwaitingInput>;
  private readonly questions: Map<string, PendingQuestion[]>;

  constructor(private readonly skipSidechain: boolean, from?: WaitsFold) {
    this.awaiting = new Map(from?.awaiting);
    this.questions = new Map(from?.questions);
  }

  clone(): WaitsFold {
    return new WaitsFold(this.skipSidechain, this);
  }

  feed(i: number, parse: Parse): void {
    const entry = parse() as TranscriptEntry | undefined;
    if (!entry) return;
    if (this.skipSidechain && entry.isSidechain) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.id === 'string') {
        if (typeof block.name === 'string' && block.name in WAIT_TOOLS) {
          this.awaiting.set(block.id, WAIT_TOOLS[block.name]);
        }
        const items = pendingItemsFor(block, i);
        if (items.length > 0) this.questions.set(block.id, items);
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        this.awaiting.delete(block.tool_use_id);
        this.questions.delete(block.tool_use_id);
      }
    }
  }

  result(): { awaitingInput: AwaitingInput | null; pendingQuestions: PendingQuestion[] } {
    let awaitingInput: AwaitingInput | null = null;
    for (const v of this.awaiting.values()) awaitingInput = v;
    let pendingQuestions: PendingQuestion[] = [];
    for (const v of this.questions.values()) pendingQuestions = v;
    return { awaitingInput, pendingQuestions };
  }
}

// Os disparos do tool Agent: toolUseId -> {label, prompt, result}. `result`
// reflete o tool_result correspondente: 'none' = ainda rodando; 'completed' =
// terminou (para disparos em background o tool_result chega na hora — quem
// decide o fim é o ciclo de vida, ver listSubAgents); 'rejected' = recusado pelo
// usuário ou morto por erro. `enriched` indica se o transcript recebe o
// enriquecimento `toolUseResult` (só o transcript principal recebe —
// transcripts de sub-agents nunca têm esse campo, verificado nos dados reais):
// quando `enriched`, um tool_result sem `toolUseResult.agentId` NEM
// `toolUseResult.agent_id` é rejeição; quando não, presença de tool_result já
// basta para 'completed'. O CLI emite `agentId` para sub-agents comuns e
// `agent_id` (snake_case) para teammates nomeados despachados em background —
// os dois formatos coexistem num mesmo ecossistema (visto em transcripts
// reais), e aceitar só um faz o sub-agent correspondente sumir da árvore
// silenciosamente.
class DispatchFold {
  private readonly out = new Map<string, Dispatch>();

  constructor(private readonly enriched: boolean, from?: DispatchFold) {
    if (from) for (const [id, d] of from.out) this.out.set(id, { ...d });
  }

  clone(): DispatchFold {
    return new DispatchFold(this.enriched, this);
  }

  result(): Map<string, Dispatch> {
    return this.out;
  }

  feed(parse: Parse): void {
    const entry = parse() as TranscriptEntry | undefined;
    if (!entry || !isConversationEntry(entry)) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && block.name === 'Agent' && typeof block.id === 'string') {
        const name = block.input?.name;
        const description = block.input?.description;
        const label = typeof name === 'string' ? name
          : typeof description === 'string' ? description
          : undefined;
        const prompt = block.input?.prompt;
        this.out.set(block.id, {
          label,
          prompt: typeof prompt === 'string' ? prompt : undefined,
          result: 'none',
        });
      }
      if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const d = this.out.get(block.tool_use_id);
        if (d) {
          if (this.enriched) {
            const result = entry.toolUseResult;
            const dispatchedId = typeof result?.agentId === 'string' ? result.agentId
              : typeof result?.agent_id === 'string' ? result.agent_id
              : null;
            d.result = dispatchedId !== null ? 'completed' : 'rejected';
          } else {
            // Transcripts de sub-agents não recebem o enriquecimento
            // toolUseResult; um tool_result presente = o aninhado terminou.
            d.result = 'completed';
          }
        }
      }
    }
  }
}

type TaskState = { content: string; activeForm: string; status: TodoStatus } & TodoExtras;
interface PendingCreate {
  content: string; activeForm: string; createLine: number; createdAt?: number; description?: string;
}

// A lista atual, no esquema que produziu o evento mais recente do transcript.
// Dois esquemas:
//   - legado `TodoWrite`: um evento com o snapshot inteiro.
//   - novo `TaskCreate` / `TaskUpdate` (com `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`):
//     um stream de eventos — TaskCreate adiciona uma task, TaskUpdate muda uma por id.
// `listToolUsed`: o transcript chamou alguma ferramenta de lista (mesmo sem
// snapshot válido).
class TodosFold {
  // Esquema da última linha que chamou uma ferramenta de lista: o do primeiro
  // bloco de lista dela.
  private schema: 'TodoWrite' | 'Task' | null = null;
  // O último snapshot do TodoWrite: o último bloco dele, com `todos` em array,
  // da última linha de conversa que tem um.
  private snapshot: { raw: unknown[]; updatedAt?: number } | null = null;

  // Os snapshots do TodoWrite em ordem cronológica registram, por `content`:
  // timings (primeiro in_progress/completed do streak — ver regras de reset no
  // feedTimings) e a linha da ÚLTIMA transição de status (`sourceLine`), para o
  // clique "abrir no transcript". Casa por `content` por ser estável a
  // reordenações da lista entre snapshots. `createdAt` é o primeiro snapshot em
  // que a task aparece; se ela some e volta, conta a volta.
  private readonly timings = new Map<string, TodoExtras>();
  // Fora de `timings`, que é zerado a cada novo streak de status.
  private readonly created: Map<string, number>;
  // Último status observado por content — detecta TRANSIÇÕES. 'absent' =
  // sumiu do snapshot; uma reaparição conta como transição (novo streak).
  private readonly prevStatus: Map<string, TodoStatus | 'absent'>;

  // O stream do TaskCreate/TaskUpdate.
  private readonly tasks = new Map<string, TaskState>();
  private readonly order: string[];
  // tool_use_id do TaskCreate esperando o tool_result, que revela o id dado.
  private readonly pendingCreates: Map<string, PendingCreate>;
  // Maior timestamp entre os eventos válidos do stream (TaskCreate/TaskUpdate).
  private lastEventTs: number | undefined;

  constructor(private readonly skipSidechain: boolean, from?: TodosFold) {
    this.created = new Map(from?.created);
    this.prevStatus = new Map(from?.prevStatus);
    this.order = from ? [...from.order] : [];
    this.pendingCreates = new Map(from?.pendingCreates);
    if (!from) return;
    this.schema = from.schema;
    this.snapshot = from.snapshot;
    this.lastEventTs = from.lastEventTs;
    for (const [k, v] of from.timings) this.timings.set(k, { ...v });
    for (const [k, v] of from.tasks) this.tasks.set(k, { ...v });
  }

  clone(): TodosFold {
    return new TodosFold(this.skipSidechain, this);
  }

  feed(line: string, i: number, parse: Parse): void {
    const hasTodoWrite = line.indexOf('"name":"TodoWrite"') >= 0;
    if (hasTodoWrite || line.indexOf('"name":"TaskCreate"') >= 0 || line.indexOf('"name":"TaskUpdate"') >= 0) {
      this.feedSchema(parse);
    }
    if (hasTodoWrite) {
      this.feedSnapshot(parse);
      this.feedTimings(i, parse);
    }
    this.feedTaskStream(i, parse);
  }

  result(): { parsed: { todos: Todo[]; updatedAt?: number } | null; listToolUsed: boolean } {
    if (this.schema === 'TodoWrite') {
      if (!this.snapshot) return { parsed: null, listToolUsed: true };
      const timings = new Map(this.timings);
      for (const [content, at] of this.created) timings.set(content, { ...timings.get(content), createdAt: at });
      const todos = this.snapshot.raw.filter(isValidTodo).map(t => {
        const timing = timings.get(t.content);
        // Cópia: o snapshot guardado serve à próxima atualização.
        return timing ? makeTodo(t.content, t.activeForm, t.status, timing) : { ...t };
      });
      return { parsed: { todos, updatedAt: this.snapshot.updatedAt }, listToolUsed: true };
    }
    if (this.schema === 'Task') {
      return {
        parsed: {
          todos: this.order.map(id => {
            const { content, activeForm, status, ...extras } = this.tasks.get(id)!;
            return makeTodo(content, activeForm, status, extras);
          }),
          updatedAt: this.lastEventTs,
        },
        listToolUsed: true,
      };
    }
    return { parsed: null, listToolUsed: false };
  }

  private entryOf(parse: Parse): TranscriptEntry | undefined {
    const entry = parse() as TranscriptEntry | undefined;
    if (!entry || (this.skipSidechain && entry.isSidechain)) return undefined;
    return entry;
  }

  private feedSchema(parse: Parse): void {
    const content = this.entryOf(parse)?.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type !== 'tool_use') continue;
      if (block.name === 'TodoWrite') { this.schema = 'TodoWrite'; return; }
      if (block.name === 'TaskCreate' || block.name === 'TaskUpdate') { this.schema = 'Task'; return; }
    }
  }

  private feedSnapshot(parse: Parse): void {
    const entry = this.entryOf(parse);
    if (!entry || !isConversationEntry(entry)) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    for (let j = content.length - 1; j >= 0; j--) {
      const block = content[j];
      const raw = block?.type === 'tool_use' && block.name === 'TodoWrite' ? block.input?.todos : undefined;
      if (Array.isArray(raw)) {
        this.snapshot = { raw, updatedAt: parseEpoch(entry.timestamp) };
        return;
      }
    }
  }

  private feedTimings(i: number, parse: Parse): void {
    const entry = this.entryOf(parse);
    if (!entry) return;
    const ts = parseEpoch(entry.timestamp);
    if (ts === undefined) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    const { timings, created, prevStatus } = this;
    for (const block of content) {
      if (block?.type !== 'tool_use' || block.name !== 'TodoWrite') continue;
      const raw = block.input?.todos;
      if (!Array.isArray(raw)) continue;
      const seen = new Set<string>();
      for (const item of raw) {
        if (!isValidTodo(item)) continue;
        seen.add(item.content);
        const prev = prevStatus.get(item.content);
        if (prev === undefined || prev === 'absent') created.set(item.content, ts);
        const changed = prev !== item.status; // task nova/reaparecida também conta
        if (item.status === 'in_progress') {
          // Entrou agora em in_progress → novo streak (zera timing anterior).
          if (prev !== 'in_progress') timings.set(item.content, { startedAt: ts, sourceLine: i });
        } else if (item.status === 'completed') {
          const rec = timings.get(item.content) ?? {};
          if (rec.completedAt === undefined) rec.completedAt = ts;
          if (changed) rec.sourceLine = i;
          timings.set(item.content, rec);
        } else {
          // pending = ainda não começou nesta rodada (zera timings); guarda a
          // linha em que ENTROU em pending, mantendo-a enquanto repetir.
          const kept = changed ? i : timings.get(item.content)?.sourceLine;
          timings.set(item.content, kept !== undefined ? { sourceLine: kept } : {});
        }
        prevStatus.set(item.content, item.status);
      }
      // Tasks que sumiram deste snapshot: reaparição futura = novo streak.
      for (const key of prevStatus.keys()) {
        if (!seen.has(key)) prevStatus.set(key, 'absent');
      }
    }
  }

  private feedTaskStream(i: number, parse: Parse): void {
    const entry = this.entryOf(parse);
    if (!entry || !isConversationEntry(entry)) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    const { tasks, order, pendingCreates } = this;
    const noteEvent = (): void => {
      const ts = parseEpoch(entry.timestamp);
      if (ts !== undefined && (this.lastEventTs === undefined || ts > this.lastEventTs)) this.lastEventTs = ts;
    };

    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.id === 'string') {
        if (block.name === 'TaskCreate') {
          const subject = block.input?.subject;
          const activeForm = block.input?.activeForm;
          if (typeof subject === 'string') {
            pendingCreates.set(block.id, {
              content: subject,
              activeForm: typeof activeForm === 'string' ? activeForm : subject,
              createLine: i,
              createdAt: parseEpoch(entry.timestamp),
              description: taskDescription(block.input?.description, subject),
            });
            noteEvent();
          }
        } else if (block.name === 'TaskUpdate') {
          const taskId = block.input?.taskId;
          const status = block.input?.status;
          if (typeof taskId === 'string' && status === 'deleted') {
            // `deleted` remove a tarefa de vez: o TaskList também para de listá-la.
            noteEvent();
            if (tasks.delete(taskId)) order.splice(order.indexOf(taskId), 1);
          } else if (typeof taskId === 'string' && typeof status === 'string'
              && VALID_STATUSES.includes(status as TodoStatus)) {
            noteEvent();
            const t = tasks.get(taskId);
            if (t) {
              t.status = status as TodoStatus;
              t.sourceLine = i;
              const ts = parseEpoch(entry.timestamp);
              if (ts !== undefined) {
                if (status === 'in_progress' && t.startedAt === undefined) t.startedAt = ts;
                if (status === 'completed' && t.completedAt === undefined) t.completedAt = ts;
              }
            }
          }
        }
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const pending = pendingCreates.get(block.tool_use_id);
        if (!pending) continue;
        const taskId = resolveCreatedTaskId(entry, block);
        if (taskId && !tasks.has(taskId)) {
          tasks.set(taskId, {
            content: pending.content,
            activeForm: pending.activeForm,
            status: 'pending',
            sourceLine: pending.createLine,
            createdAt: pending.createdAt,
            description: pending.description,
          });
          order.push(taskId);
        }
        pendingCreates.delete(block.tool_use_id);
      }
    }
  }
}

// Tudo o que o painel tira de UM transcript, numa leitura só: cada linha passa
// pelo JSON.parse no máximo uma vez. O principal (`main`) pula o isSidechain,
// tem o toolUseResult enriquecido e as esperas; o de um sub-agent tem o prompt.
// Linhas api-request* chegam como '' (todo leitor pula linha vazia), mas contam
// no índice: ele é o sourceLine do clique "abrir no transcript".
class TranscriptScan {
  private lines = 0;
  // Primeiro user message com content string — é o prompt do sub-agent.
  private firstPrompt: string | null = null;
  readonly todos: TodosFold;
  readonly dispatches: DispatchFold;
  readonly workflowDispatches: WorkflowDispatchFold;
  readonly lifecycle: LifecycleFold;
  readonly shells: ShellsFold;
  readonly waits: WaitsFold | null;

  constructor(private readonly main: boolean, from?: TranscriptScan) {
    this.todos = from ? from.todos.clone() : new TodosFold(main);
    this.dispatches = from ? from.dispatches.clone() : new DispatchFold(main);
    this.workflowDispatches = from ? from.workflowDispatches.clone() : new WorkflowDispatchFold();
    this.lifecycle = from ? from.lifecycle.clone() : new LifecycleFold();
    this.shells = from ? from.shells.clone() : new ShellsFold(main);
    this.waits = from ? from.waits?.clone() ?? null : main ? new WaitsFold(true) : null;
    if (from) {
      this.lines = from.lines;
      this.firstPrompt = from.firstPrompt;
    }
  }

  get prompt(): string | null {
    return this.firstPrompt;
  }

  feed(line: string): void {
    const i = this.lines++;
    if (!line) return;
    const parse = lazyParse(line);
    this.todos.feed(line, i, parse);
    this.dispatches.feed(parse);
    this.workflowDispatches.feed(line, parse);
    this.lifecycle.feed(line, parse);
    this.shells.feed(line, parse);
    this.waits?.feed(i, parse);
    if (!this.main && this.firstPrompt === null) {
      const entry = parse() as TranscriptEntry | undefined;
      const content = entry?.message?.content;
      if (entry?.type === 'user' && typeof content === 'string') this.firstPrompt = content;
    }
  }

  // O que o IncrementalFiles guardou, com a cauda somada numa cópia.
  static of(view: { state: TranscriptScan; tail: string } | null, main: boolean): TranscriptScan {
    if (!view) return new TranscriptScan(main);
    if (view.tail === '') return view.state;
    const withTail = new TranscriptScan(main, view.state);
    withTail.feed(view.tail);
    return withTail;
  }
}

// Os shells sem fim de um agente que roda, sem os lançados antes do processo
// atual da sessão (`since`), com a hora da última gravação no arquivo de saída.
function runningShells(launches: ShellLaunch[], since: number | undefined): BackgroundShell[] {
  const out: BackgroundShell[] = [];
  for (const launch of launches) {
    if (since !== undefined && launch.startedAt < since) continue;
    const shell: BackgroundShell = { id: launch.id, label: launch.label, startedAt: launch.startedAt };
    if (launch.outputPath !== undefined) {
      try { shell.outputAt = fs.statSync(launch.outputPath).mtimeMs; } catch { /* arquivo ainda não existe ou já foi limpo */ }
    }
    out.push(shell);
  }
  return out;
}

// R4: quantas sessões guardam as linhas do principal e o FileInfo dos sub-agents.
// A aberta e a anterior bastam para ir e voltar no picker sem reler tudo.
const SESSIONS_KEPT = 2;

// Título de uma linha `ai-title`, ou null.
function aiTitleOf(line: string): string | null {
  if (!line || line.indexOf('"type":"ai-title"') < 0) return null;
  try {
    const entry = JSON.parse(line) as { type?: string; aiTitle?: unknown };
    return entry.type === 'ai-title' && typeof entry.aiTitle === 'string' ? entry.aiTitle : null;
  } catch {
    return null;
  }
}

interface InfoMemo {
  sessionId: string;
  size: number;
  mtimeMs: number;
  info: FileInfo;
  listToolUsed: boolean;
}

export class TodosParser {
  private readonly activity = new TranscriptActivity();
  // R4: a leitura do transcript principal e a de cada sub-agent, alimentadas só
  // com o que o arquivo cresceu.
  private readonly mainFiles = new IncrementalFiles<TranscriptScan>({
    create: () => new TranscriptScan(true),
    feed: (scan, line) => scan.feed(line),
  });
  private readonly subFiles = new IncrementalFiles<TranscriptScan>({
    create: () => new TranscriptScan(false),
    feed: (scan, line) => scan.feed(line),
  });
  // R4: o FileInfo de cada sub-agent, por (tamanho, mtime): quem não mudou nem é aberto.
  private readonly infoMemo = new Map<string, InfoMemo>();
  // Sessões mais recentes primeiro, com o caminho do principal de cada uma.
  private readonly recentSessions: { sessionId: string; mainPath: string }[] = [];
  // R4: o picker pede o título de toda sessão candidata a cada atualização; guarda
  // só o último ai-title e onde a leitura parou.
  private readonly titles = new IncrementalFiles<{ title: string | null }>({
    create: () => ({ title: null }),
    feed: (state, line) => {
      const title = aiTitleOf(line);
      if (title !== null) state.title = title;
    },
  });

  constructor(private readonly claudeDir: string) {}

  listForSession(sessionId: string, cwd: string): AgentTodos[] {
    return this.listSessionDetail(sessionId, cwd).agents;
  }

  // `alive`: a sessão tem processo do Claude Code vivo (registro em
  // ~/.claude/sessions). Sem a opção, nenhum sub-agent assíncrono conta como
  // rodando — o comportamento de antes do R6. `aliveSince`: início desse
  // processo (epoch ms); um lançamento ou retomada anterior a ele é de um
  // processo que já morreu (sessão retomada). Ausente = sem limite.
  // `extraLifecycle`: eventos de ciclo de vida de fora do transcript (a ponte de
  // dados, item 25), juntados pelo evento mais recente de cada agente.
  listSessionDetail(sessionId: string, cwd: string, opts: {
    alive?: boolean;
    aliveSince?: number;
    extraLifecycle?: Map<string, LifecycleEntry>;
  } = {}): {
    agents: AgentTodos[];
    awaitingInput: AwaitingInput | null;
    pendingQuestions: PendingQuestion[];
    // Algum agente da sessão (main ou sub-agent, casado ou não) chamou
    // TodoWrite/TaskCreate/TaskUpdate.
    listToolUsed: boolean;
  } {
    const transcriptPath = this.transcriptPath(sessionId, cwd);
    if (!transcriptPath) return { agents: [], awaitingInput: null, pendingQuestions: [], listToolUsed: false };

    this.touchSession(sessionId, transcriptPath);
    const scan = TranscriptScan.of(this.mainFiles.read(transcriptPath), true);
    const agents: AgentTodos[] = [];

    const { parsed: main, listToolUsed: mainUsed } = scan.todos.result();
    // Shells do principal: rodam enquanto o processo da sessão vive (e só os que
    // ele lançou). Com shells rodando, o card do principal aparece mesmo sem
    // lista, para a linha deles ter onde ficar.
    const mainShells = opts.alive === true ? runningShells(scan.shells.result(), opts.aliveSince) : [];
    if (main || mainShells.length > 0) {
      const stat = fs.statSync(transcriptPath);
      agents.push({
        sessionId,
        agentId: sessionId,
        name: 'Main agent',
        isMain: true,
        todos: main?.todos ?? [],
        updatedAt: stat.mtimeMs,
        ...(main?.updatedAt !== undefined ? { todosUpdatedAt: main.updatedAt } : {}),
        ...(mainShells.length > 0 ? { shells: mainShells } : {}),
      });
    }

    const subs = this.listSubAgents(sessionId, cwd, scan, opts.alive === true, opts.aliveSince, opts.extraLifecycle);
    agents.push(...subs.agents);
    const waits = scan.waits!.result();
    return {
      agents,
      awaitingInput: waits.awaitingInput,
      pendingQuestions: waits.pendingQuestions,
      listToolUsed: mainUsed || subs.listToolUsed,
    };
  }

  // Última atividade de CONVERSA (timestamp da última mensagem user/assistant),
  // não o mtime: metadados anexados depois pelos clientes oficiais empurram o
  // mtime sem conversa nova (#87900). Cai para o mtime só sem mensagem datada.
  transcriptActivityAt(sessionId: string, cwd: string): number | null {
    const transcriptPath = this.transcriptPath(sessionId, cwd);
    if (!transcriptPath) return null;
    return this.activity.activityAt(transcriptPath);
  }

  transcriptMtime(sessionId: string, cwd: string): number | null {
    const transcriptPath = this.transcriptPath(sessionId, cwd);
    if (!transcriptPath) return null;
    try {
      return fs.statSync(transcriptPath).mtimeMs;
    } catch {
      return null;
    }
  }

  // O último ai-title do transcript. A cauda (linha sem '\n') é a última linha.
  readSessionTitle(sessionId: string, cwd: string): string | null {
    const transcriptPath = this.transcriptPath(sessionId, cwd);
    if (!transcriptPath) return null;
    const view = this.titles.read(transcriptPath);
    if (!view) return null;
    return aiTitleOf(view.tail) ?? view.state.title;
  }

  // Põe a sessão na frente das recentes e esquece o que as outras guardavam.
  private touchSession(sessionId: string, mainPath: string): void {
    const at = this.recentSessions.findIndex(s => s.sessionId === sessionId);
    if (at >= 0) this.recentSessions.splice(at, 1);
    this.recentSessions.unshift({ sessionId, mainPath });
    while (this.recentSessions.length > SESSIONS_KEPT) {
      const gone = this.recentSessions.pop()!;
      this.mainFiles.delete(gone.mainPath);
      for (const [key, memo] of this.infoMemo) {
        if (memo.sessionId === gone.sessionId) this.forgetSubAgent(key);
      }
    }
  }

  private listSubAgents(
    sessionId: string,
    cwd: string,
    main: TranscriptScan,
    sessionAlive: boolean,
    aliveSince: number | undefined,
    extraLifecycle: Map<string, LifecycleEntry> | undefined,
  ): { agents: AgentTodos[]; listToolUsed: boolean } {
    const none = { agents: [], listToolUsed: false };
    const dir = this.subAgentsDir(sessionId, cwd);
    if (!dir) return none;

    // Os transcripts de subagents/ e os das runs do Workflow
    // (subagents/workflows/<runId>/). Um agentId visto nos dois lugares vira um
    // só, o de subagents/ (que tem o toolUseId no meta).
    const sources: { agentId: string; filePath: string; runId?: string }[] = [];
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('agent-') && f.endsWith('.jsonl')) {
          sources.push({ agentId: f.slice('agent-'.length, -'.jsonl'.length), filePath: path.join(dir, f) });
        }
      }
    } catch {
      return none;
    }
    const sourceIds = new Set(sources.map(s => s.agentId));
    for (const wf of listWorkflowAgentFiles(dir)) {
      if (sourceIds.has(wf.agentId)) continue;
      sourceIds.add(wf.agentId);
      sources.push(wf);
    }
    const runIds = listWorkflowRunIds(dir);
    if (sources.length === 0 && runIds.length === 0) return none;

    // Pass 1 — lê cada arquivo uma única vez: prompt, todos, meta e os
    // dispatches de Agent e de Workflow feitos DENTRO daquele transcript (para aninhados).
    // R4: quem não mudou (mesmo tamanho e mtime) vem do memo, sem reler.
    const infos: FileInfo[] = [];
    let listToolUsed = false;
    const seenPaths = new Set<string>();
    for (const source of sources) {
      seenPaths.add(source.filePath);
      const memo = this.subAgentInfo(sessionId, source);
      if (memo.listToolUsed) listToolUsed = true;
      infos.push(memo.info);
    }
    for (const [key, memo] of this.infoMemo) {
      if (memo.sessionId === sessionId && !seenPaths.has(key)) this.forgetSubAgent(key);
    }

    // Índice global: toolUseId -> dono do transcript onde a invocação vive.
    // Main primeiro (dono = sessionId); first-wins em colisão (defensivo —
    // ids de tool_use são únicos por construção). O ordinal preserva a ordem
    // de invocação para desempate estável na ordenação final. Os disparos de
    // Workflow (runId -> dono) dividem o mesmo contador.
    const index = new Map<string, { ownerAgentId: string; dispatch: Dispatch; ordinal: number }>();
    const workflowIndex = new Map<string, OwnedWorkflowDispatch>();
    let ord = 0;
    const addWorkflowDispatches = (owner: string, found: Map<string, WorkflowDispatch>): void => {
      for (const [runId, d] of found) {
        if (!workflowIndex.has(runId)) workflowIndex.set(runId, { ownerAgentId: owner, dispatch: d, ordinal: ord++ });
      }
    };
    for (const [id, d] of main.dispatches.result()) {
      if (!index.has(id)) index.set(id, { ownerAgentId: sessionId, dispatch: d, ordinal: ord++ });
    }
    addWorkflowDispatches(sessionId, main.workflowDispatches.result());
    for (const info of infos) {
      for (const [id, d] of info.dispatches) {
        if (!index.has(id)) index.set(id, { ownerAgentId: info.agentId, dispatch: d, ordinal: ord++ });
      }
      addWorkflowDispatches(info.agentId, info.workflowDispatches);
    }

    // R6: ciclo de vida dos sub-agents assíncronos (lançamento, retomada e
    // <task-notification>), juntando o transcript principal e os de cada
    // sub-agent — um neto é lançado no transcript do pai. O tool_result de um
    // disparo em background chega na hora, então não serve de fim; o ciclo de
    // vida decide, e só com a sessão viva (sem processo, nada roda) — e só o que
    // o processo vivo lançou ou retomou (evento a partir de aliveSince).
    const lifecycle = mergeLifecycles([
      main.lifecycle.result(),
      ...infos.map(i => i.lifecycle),
      ...(extraLifecycle ? [extraLifecycle] : []),
    ]);
    const statusOf = (agentId: string, dispatch: Dispatch): 'running' | 'completed' => {
      if (dispatch.result === 'none') return 'running';
      const lc = lifecycle.get(agentId);
      if (!sessionAlive || !lc || lc.state === 'stopped') return 'completed';
      if (aliveSince !== undefined && lc.at < aliveSince) return 'completed';
      if (lc.state === 'running') return 'running';
      // Em espera: roda até o silêncio do agente passar do limite. Ele acorda sem
      // novo evento de ciclo de vida, então o transcript dele renova o prazo.
      const updatedAt = infos.find(i => i.agentId === agentId)?.updatedAt ?? 0;
      return Date.now() - Math.max(lc.at, updatedAt) < WAITING_SILENCE_MS ? 'running' : 'completed';
    };
    // Rodando e ainda em espera: o aviso foi o último evento e o agente não
    // voltou a gravar depois dele.
    const setStatus = (agent: AgentTodos, dispatch: Dispatch, updatedAt: number): void => {
      agent.status = statusOf(agent.agentId, dispatch);
      const lc = lifecycle.get(agent.agentId);
      if (agent.status === 'running' && lc?.state === 'waiting' && updatedAt <= lc.at + WOKE_AFTER_WAIT_MS) {
        agent.waitingSince = lc.at;
      }
    };

    // Pass 2 — casa cada arquivo: meta.toolUseId (exato) ou prompt (legado).
    const pending: { agent: AgentTodos; ordinal: number }[] = [];
    const seen = new Set<string>();
    const usedPromptIds = new Set<string>();

    for (const info of infos) {
      if (seen.has(info.agentId)) continue;
      // Os agentes de Workflow não têm disparo de Agent: a montagem da run cuida deles.
      if (info.runId !== undefined) continue;

      if (info.meta?.toolUseId) {
        const entry = index.get(info.meta.toolUseId);
        if (entry?.dispatch.result === 'rejected') continue;
        const agent: AgentTodos = {
          sessionId,
          agentId: info.agentId,
          name: entry?.dispatch.label ?? info.meta.description ?? info.agentId,
          isMain: false,
          todos: info.todos,
          updatedAt: info.updatedAt,
          ...(info.todosUpdatedAt !== undefined ? { todosUpdatedAt: info.todosUpdatedAt } : {}),
        };
        if (entry) {
          setStatus(agent, entry.dispatch, info.updatedAt);
          agent.parentAgentId = entry.ownerAgentId;
        }
        if (info.meta.agentType !== undefined) agent.agentType = info.meta.agentType;
        if (info.meta.spawnDepth !== undefined) agent.depth = info.meta.spawnDepth;
        seen.add(info.agentId);
        pending.push({ agent, ordinal: entry ? entry.ordinal : Number.MAX_SAFE_INTEGER });
        continue;
      }

      // Legado: casa por prompt exato com uma invocação do MAIN não consumida.
      if (info.prompt === null) continue;
      let matched: { id: string; entry: { ownerAgentId: string; dispatch: Dispatch; ordinal: number } } | null = null;
      for (const [id, entry] of index) {
        if (entry.ownerAgentId !== sessionId || usedPromptIds.has(id)) continue;
        if (entry.dispatch.result === 'rejected') continue;
        if (entry.dispatch.label !== undefined && entry.dispatch.prompt === info.prompt) {
          matched = { id, entry };
          break;
        }
      }
      if (matched === null) continue;
      usedPromptIds.add(matched.id);
      seen.add(info.agentId);
      const legacy: AgentTodos = {
        sessionId,
        agentId: info.agentId,
        name: matched.entry.dispatch.label!,
        isMain: false,
        todos: info.todos,
        updatedAt: info.updatedAt,
        ...(info.todosUpdatedAt !== undefined ? { todosUpdatedAt: info.todosUpdatedAt } : {}),
      };
      setStatus(legacy, matched.entry.dispatch, info.updatedAt);
      pending.push({ agent: legacy, ordinal: matched.entry.ordinal });
    }

    // O nó de cada run entra na ordenação junto com os sub-agents; os agentes
    // da run vão depois da lista, na ordem dela (o buildTree preserva a ordem
    // entre irmãos).
    const runs = this.workflowRuns({
      sessionId, subagentsDir: dir, runIds, infos, workflowIndex, lifecycle, sessionAlive, aliveSince,
    });
    for (const run of runs.values()) pending.push({ agent: run.node, ordinal: run.ordinal });

    pending.sort((a, b) => {
      const ga = this.subAgentGroup(a.agent, runs.get(a.agent.agentId)?.agents);
      const gb = this.subAgentGroup(b.agent, runs.get(b.agent.agentId)?.agents);
      if (ga !== gb) return ga - gb;
      if (a.agent.updatedAt !== b.agent.updatedAt) return b.agent.updatedAt - a.agent.updatedAt;
      return a.ordinal - b.ordinal;
    });
    const agents = pending.map(p => p.agent);
    for (const a of pending) {
      const run = runs.get(a.agent.agentId);
      if (run?.node === a.agent) agents.push(...run.agents);
    }
    // Shells de um sub-agent rodam só enquanto ele roda: 16% dos lançados por
    // sub-agents nunca recebem notificação de fim (morrem com ele, #83627).
    if (sessionAlive) {
      const byId = new Map(infos.map(i => [i.agentId, i]));
      for (const agent of agents) {
        if (agent.status !== 'running') continue;
        const launches = byId.get(agent.agentId)?.shells;
        if (!launches || launches.length === 0) continue;
        const shells = runningShells(launches, aliveSince);
        if (shells.length > 0) agent.shells = shells;
      }
    }
    return { agents, listToolUsed };
  }

  // Um nó sintético por pasta de run do Workflow que tenha ao menos um agente
  // ou um `started` no journal, com os agentes da run (só os que têm
  // transcript). Chave: runId, que é também o agentId do nó.
  private workflowRuns(ctx: {
    sessionId: string;
    subagentsDir: string;
    runIds: string[];
    infos: FileInfo[];
    workflowIndex: Map<string, OwnedWorkflowDispatch>;
    lifecycle: Map<string, LifecycleEntry>;
    sessionAlive: boolean;
    aliveSince: number | undefined;
  }): Map<string, { node: AgentTodos; ordinal: number; agents: AgentTodos[] }> {
    const out = new Map<string, { node: AgentTodos; ordinal: number; agents: AgentTodos[] }>();
    const sessionDir = path.dirname(ctx.subagentsDir);
    for (const runId of ctx.runIds) {
      const journal = readWorkflowJournal(path.join(ctx.subagentsDir, 'workflows', runId));
      const members = ctx.infos.filter(i => i.runId === runId);
      if (members.length === 0 && journal.started.length === 0) continue;

      const runFile = readWorkflowRunFile(sessionDir, runId);
      const owned = ctx.workflowIndex.get(runId);
      const dispatch = owned?.dispatch;
      const updatedAt = Math.max(journal.mtimeMs, ...members.map(m => m.updatedAt));
      // O disparo é sempre em background: o tool_result imediato não é fim. Sem
      // fim no disco nem notificação, a run só roda com a sessão viva, lançada
      // pelo processo vivo e sem passar do silêncio do agente em espera. Sem
      // disparo achado, o journal decide: a run do processo vivo grava o
      // `launched` ao começar, então tem mtime a partir do aliveSince.
      //
      // Retomada (2.1.345): a run volta na mesma pasta e no mesmo journal, e o
      // run file da rodada que falhou fica no disco até a rodada nova acabar.
      // Escrita na pasta da run bem depois do run file é retomada: o run file e
      // a notificação anterior à última escrita deixam de ser fim, e a escrita
      // nova vale como lançamento (o `p` do /workflows não grava disparo).
      const resumed = runFile !== null && updatedAt > runFile.mtimeMs + RESUME_AFTER_RUN_FILE_MS;
      const stop = dispatch?.taskId !== undefined ? ctx.lifecycle.get(dispatch.taskId) : undefined;
      const stopped = stop?.state === 'stopped' && (!resumed || stop.at >= updatedAt);
      const launchedAt = resumed || dispatch === undefined ? updatedAt : dispatch.at;
      const completed = (runFile !== null && !resumed)
        || stopped
        || !ctx.sessionAlive
        || (ctx.aliveSince !== undefined && launchedAt < ctx.aliveSince)
        || Date.now() - updatedAt > WAITING_SILENCE_MS;

      const lastStarted = journal.started.length > 0 ? journal.started[journal.started.length - 1] : undefined;
      const phase = runFile?.lastPhase ?? lastStarted?.phase;
      // Só conta quem a run conhece (um `started` ou um arquivo): um `result`
      // de agentId desconhecido não pode dar "1/0".
      const known = new Set<string>([...journal.started.map(s => s.agentId), ...members.map(m => m.agentId)]);
      const node: AgentTodos = {
        sessionId: ctx.sessionId,
        agentId: runId,
        name: dispatch?.workflowName ?? runFile?.workflowName ?? workflowNameFromScript(sessionDir, runId) ?? runId,
        isMain: false,
        status: completed ? 'completed' : 'running',
        todos: [],
        updatedAt,
        agentType: 'workflow',
        workflow: {
          ...(phase !== undefined ? { phase } : {}),
          done: [...journal.finished].filter(id => known.has(id)).length,
          total: known.size,
        },
      };
      if (owned) node.parentAgentId = owned.ownerAgentId;

      // Ordem do journal (a de lançamento); quem só tem arquivo vai no fim, por agentId.
      const startedAt = new Map(journal.started.map((s, i) => [s.agentId, { ...s, i }]));
      const rank = (id: string) => startedAt.get(id)?.i ?? Number.MAX_SAFE_INTEGER;
      members.sort((a, b) => rank(a.agentId) - rank(b.agentId)
        || (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0));
      const agents = members.map((info): AgentTodos => {
        const started = startedAt.get(info.agentId);
        const agent: AgentTodos = {
          sessionId: ctx.sessionId,
          agentId: info.agentId,
          name: started?.label ?? info.meta?.description ?? info.agentId,
          isMain: false,
          status: completed || journal.finished.has(info.agentId) ? 'completed' : 'running',
          todos: info.todos,
          updatedAt: info.updatedAt,
          ...(info.todosUpdatedAt !== undefined ? { todosUpdatedAt: info.todosUpdatedAt } : {}),
          parentAgentId: runId,
        };
        if (info.meta?.agentType !== undefined) agent.agentType = info.meta.agentType;
        if (info.meta?.spawnDepth !== undefined) agent.depth = info.meta.spawnDepth;
        const agentPhase = info.meta?.workflowPhase ?? started?.phase;
        if (agentPhase !== undefined) agent.workflowPhase = agentPhase;
        return agent;
      });
      out.set(runId, { node, ordinal: owned ? owned.ordinal : Number.MAX_SAFE_INTEGER, agents });
    }
    return out;
  }

  // O FileInfo de um sub-agent, do memo quando o arquivo não mudou. O meta.json
  // ausente é procurado de novo: ele pode nascer depois do transcript.
  private subAgentInfo(sessionId: string, source: { agentId: string; filePath: string; runId?: string }): InfoMemo {
    let stat: fs.Stats | null = null;
    try { stat = fs.statSync(source.filePath); } catch { /* lido como vazio, sem memo */ }
    const hit = this.infoMemo.get(source.filePath);
    if (stat && hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs && hit.info.runId === source.runId) {
      if (hit.info.meta === null) hit.info.meta = readSubAgentMeta(source.filePath);
      return hit;
    }
    if (!stat) this.subFiles.delete(source.filePath);
    const scan = stat ? TranscriptScan.of(this.subFiles.read(source.filePath), false) : new TranscriptScan(false);
    const { parsed, listToolUsed } = scan.todos.result();
    const memo: InfoMemo = {
      sessionId,
      size: stat?.size ?? -1,
      mtimeMs: stat?.mtimeMs ?? -1,
      listToolUsed,
      info: {
        agentId: source.agentId,
        ...(source.runId !== undefined ? { runId: source.runId } : {}),
        prompt: scan.prompt,
        todos: parsed?.todos ?? [],
        todosUpdatedAt: parsed?.updatedAt,
        updatedAt: stat?.mtimeMs ?? 0,
        meta: readSubAgentMeta(source.filePath),
        dispatches: scan.dispatches.result(),
        workflowDispatches: scan.workflowDispatches.result(),
        lifecycle: scan.lifecycle.result(),
        shells: scan.shells.result(),
      },
    };
    if (stat) this.infoMemo.set(source.filePath, memo);
    return memo;
  }

  private forgetSubAgent(filePath: string): void {
    this.infoMemo.delete(filePath);
    this.subFiles.delete(filePath);
  }

  // `runAgents`: os agentes de uma run; o nó dela não tem lista própria, mas
  // conta como "com lista" quando algum agente tem.
  private subAgentGroup(agent: AgentTodos, runAgents?: AgentTodos[]): number {
    if (agent.status === 'running') return 0;
    if (agent.todos.length > 0 || runAgents?.some(a => a.todos.length > 0)) return 1;
    return 2;
  }

  private transcriptPath(sessionId: string, cwd: string): string | null {
    return resolveTranscriptPath(this.claudeDir, sessionId, cwd);
  }

  private subAgentsDir(sessionId: string, cwd: string): string | null {
    return resolveSubAgentsDir(this.claudeDir, sessionId, cwd);
  }

}
