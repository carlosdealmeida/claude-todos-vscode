import * as fs from 'fs';
import * as path from 'path';
import type { AgentTodos, AwaitingInput, PendingQuestion, Todo, TodoStatus } from '../types';
import { transcriptPath as resolveTranscriptPath, subAgentsDir as resolveSubAgentsDir } from './transcriptPaths';
import { readSubAgentMeta, type SubAgentMeta } from './subAgentMeta';
import { TranscriptActivity } from './transcriptActivity';
import { collectAgentLifecycle, mergeLifecycles, WAITING_SILENCE_MS, type LifecycleEntry } from './agentLifecycle';
import { isApiRequestLine } from './transcriptRecords';
import {
  collectWorkflowDispatches,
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

// Varredura unica que alimenta detectAwaitingInput e detectPendingQuestions ao
// mesmo tempo — listSessionDetail() rodava as duas em passes separadas sobre o
// MESMO mainLines (mais collectDispatches, ate 3 JSON.parse por linha), custo
// que se paga a cada 10s de polling e a cada evento do watcher. Mantem DOIS
// acumuladores (nao deriva um do outro): um AskUserQuestion malformado conta
// como pendencia pro awaitingInput mas produz zero itens pro pendingQuestions
// — semantica que detectAwaitingInput/detectPendingQuestions ja tinham
// separadamente e que esta funcao preserva.
function scanPendingWaits(
  lines: string[],
  skipSidechain: boolean,
): { awaitingInput: AwaitingInput | null; pendingQuestions: PendingQuestion[] } {
  const awaitingPending = new Map<string, AwaitingInput>();
  const questionsPending = new Map<string, PendingQuestion[]>();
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
        if (typeof block.name === 'string' && block.name in WAIT_TOOLS) {
          awaitingPending.set(block.id, WAIT_TOOLS[block.name]);
        }
        const items = pendingItemsFor(block, i);
        if (items.length > 0) questionsPending.set(block.id, items);
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        awaitingPending.delete(block.tool_use_id);
        questionsPending.delete(block.tool_use_id);
      }
    }
  }
  let awaitingInput: AwaitingInput | null = null;
  for (const v of awaitingPending.values()) awaitingInput = v;
  let pendingQuestions: PendingQuestion[] = [];
  for (const v of questionsPending.values()) pendingQuestions = v;
  return { awaitingInput, pendingQuestions };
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

export class TodosParser {
  private readonly activity = new TranscriptActivity();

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

    const mainLines = this.readLines(transcriptPath);
    const agents: AgentTodos[] = [];

    const { parsed: main, listToolUsed: mainUsed } = this.readLastTodosFromLines(mainLines, true);
    if (main) {
      const stat = fs.statSync(transcriptPath);
      agents.push({
        sessionId,
        agentId: sessionId,
        name: 'Main agent',
        isMain: true,
        todos: main.todos,
        updatedAt: stat.mtimeMs,
        ...(main.updatedAt !== undefined ? { todosUpdatedAt: main.updatedAt } : {}),
      });
    }

    const subs = this.listSubAgents(sessionId, cwd, mainLines, opts.alive === true, opts.aliveSince, opts.extraLifecycle);
    agents.push(...subs.agents);
    const waits = scanPendingWaits(mainLines, true);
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

  readSessionTitle(sessionId: string, cwd: string): string | null {
    const transcriptPath = this.transcriptPath(sessionId, cwd);
    if (!transcriptPath) return null;
    let lines: string[];
    try {
      lines = fs.readFileSync(transcriptPath, 'utf-8').split('\n');
    } catch {
      return null;
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || line.indexOf('"type":"ai-title"') < 0) continue;
      try {
        const entry = JSON.parse(line) as { type?: string; aiTitle?: unknown };
        if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') {
          return entry.aiTitle;
        }
      } catch { /* skip malformed line */ }
    }
    return null;
  }

  private listSubAgents(
    sessionId: string,
    cwd: string,
    mainLines: string[],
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
    const infos: FileInfo[] = [];
    let listToolUsed = false;
    for (const source of sources) {
      const lines = this.readLines(source.filePath);
      let updatedAt = 0;
      try { updatedAt = fs.statSync(source.filePath).mtimeMs; } catch { /* ignore */ }
      const { parsed, listToolUsed: used } = this.readLastTodosFromLines(lines, false);
      if (used) listToolUsed = true;
      infos.push({
        agentId: source.agentId,
        ...(source.runId !== undefined ? { runId: source.runId } : {}),
        prompt: this.firstUserPrompt(lines),
        todos: parsed?.todos ?? [],
        todosUpdatedAt: parsed?.updatedAt,
        updatedAt,
        meta: readSubAgentMeta(source.filePath),
        dispatches: this.collectDispatches(lines, false),
        workflowDispatches: collectWorkflowDispatches(lines),
        lifecycle: collectAgentLifecycle(lines),
      });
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
    for (const [id, d] of this.collectDispatches(mainLines, true)) {
      if (!index.has(id)) index.set(id, { ownerAgentId: sessionId, dispatch: d, ordinal: ord++ });
    }
    addWorkflowDispatches(sessionId, collectWorkflowDispatches(mainLines));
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
      collectAgentLifecycle(mainLines),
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

  // Varre um transcript e devolve os disparos do tool Agent: toolUseId ->
  // {label, prompt, result}. `result` reflete o tool_result correspondente:
  // 'none' = ainda rodando; 'completed' = terminou (para disparos em
  // background o tool_result chega na hora — quem decide o fim é o ciclo de
  // vida, ver listSubAgents); 'rejected' = recusado pelo usuário ou morto por
  // erro. `enriched` indica se o transcript recebe
  // o enriquecimento `toolUseResult` (só o transcript principal recebe —
  // transcripts de sub-agents nunca têm esse campo, verificado nos dados
  // reais): quando `enriched`, um tool_result sem `toolUseResult.agentId`
  // NEM `toolUseResult.agent_id` é rejeição; quando não, presença de
  // tool_result já basta para 'completed'. O CLI emite `agentId` para
  // sub-agents comuns e `agent_id` (snake_case) para teammates nomeados
  // despachados em background — os dois formatos coexistem num mesmo
  // ecossistema (visto em transcripts reais), e aceitar só um faz o
  // sub-agent correspondente sumir da árvore silenciosamente.
  private collectDispatches(lines: string[], enriched: boolean): Map<string, Dispatch> {
    const out = new Map<string, Dispatch>();
    for (const line of lines) {
      if (!line) continue;
      let entry: TranscriptEntry;
      try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
      if (!isConversationEntry(entry)) continue;
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type === 'tool_use' && block.name === 'Agent' && typeof block.id === 'string') {
          const name = block.input?.name;
          const description = block.input?.description;
          const label = typeof name === 'string' ? name
            : typeof description === 'string' ? description
            : undefined;
          const prompt = block.input?.prompt;
          out.set(block.id, {
            label,
            prompt: typeof prompt === 'string' ? prompt : undefined,
            result: 'none',
          });
        }
        if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          const d = out.get(block.tool_use_id);
          if (d) {
            if (enriched) {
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
    return out;
  }

  // Linhas api-request* viram '' (todo leitor pula linha vazia) em vez de sair
  // do array: o índice da linha é o sourceLine do clique "abrir no transcript".
  private readLines(filePath: string): string[] {
    try {
      return fs.readFileSync(filePath, 'utf-8').split('\n').map(l => (isApiRequestLine(l) ? '' : l));
    } catch {
      return [];
    }
  }

  // Primeiro user message com content string — é o prompt do sub-agent.
  private firstUserPrompt(lines: string[]): string | null {
    for (const line of lines) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line) as TranscriptEntry;
        if (entry.type === 'user') {
          const content = entry.message?.content;
          if (typeof content === 'string') return content;
        }
      } catch { /* skip malformed line */ }
    }
    return null;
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

  // Returns the current todo list using whichever schema produced the most
  // recent event in the transcript. Two schemas are supported:
  //   - legacy `TodoWrite`: a single event carrying the full snapshot.
  //   - new `TaskCreate` / `TaskUpdate` (enabled by `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`):
  //     an event stream — TaskCreate adds one task, TaskUpdate mutates a task by id.
  // `listToolUsed`: o transcript chamou alguma ferramenta de lista (mesmo
  // critério do detectSchema, mesmo sem snapshot válido).
  private readLastTodosFromLines(
    lines: string[],
    skipSidechain: boolean,
  ): { parsed: { todos: Todo[]; updatedAt?: number } | null; listToolUsed: boolean } {
    if (lines.length === 0) return { parsed: null, listToolUsed: false };
    const schema = this.detectSchema(lines, skipSidechain);
    return { parsed: this.readTodosForSchema(lines, skipSidechain, schema), listToolUsed: schema !== null };
  }

  private readTodosForSchema(
    lines: string[],
    skipSidechain: boolean,
    schema: 'TodoWrite' | 'Task' | null,
  ): { todos: Todo[]; updatedAt?: number } | null {
    if (schema === 'TodoWrite') {
      const snap = this.readLastTodoWriteSnapshot(lines, skipSidechain);
      if (!snap) return null;
      const timings = this.extractTodoWriteTimings(lines, skipSidechain);
      const todos = snap.todos.map(t => {
        const timing = timings.get(t.content);
        return timing ? makeTodo(t.content, t.activeForm, t.status, timing) : t;
      });
      return { todos, updatedAt: snap.updatedAt };
    }
    if (schema === 'Task') return this.readTaskStream(lines, skipSidechain);
    return null;
  }

  // Varre os snapshots do TodoWrite em ordem cronológica e registra, por
  // `content`: timings (primeiro in_progress/completed do streak — ver regras
  // de reset abaixo) e a linha da ÚLTIMA transição de status (`sourceLine`),
  // para o clique "abrir no transcript". Casa por `content` por ser estável a
  // reordenações da lista entre snapshots. `createdAt` é o primeiro snapshot em
  // que a task aparece; se ela some e volta, conta a volta.
  private extractTodoWriteTimings(
    lines: string[],
    skipSidechain: boolean,
  ): Map<string, TodoExtras> {
    const timings = new Map<string, TodoExtras>();
    // Fora de `timings`, que é zerado a cada novo streak de status.
    const created = new Map<string, number>();
    // Último status observado por content — detecta TRANSIÇÕES. 'absent' =
    // sumiu do snapshot; uma reaparição conta como transição (novo streak).
    const prevStatus = new Map<string, TodoStatus | 'absent'>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.indexOf('"name":"TodoWrite"') < 0) continue;
      let entry: TranscriptEntry;
      try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
      if (skipSidechain && entry.isSidechain) continue;
      const ts = parseEpoch(entry.timestamp);
      if (ts === undefined) continue;
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type !== 'tool_use' || block.name !== 'TodoWrite') continue;
        const raw = block.input?.todos;
        if (!Array.isArray(raw)) continue;
        const seen = new Set<string>();
        for (const item of raw) {
          if (!this.isValidTodo(item)) continue;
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
    for (const [content, at] of created) timings.set(content, { ...timings.get(content), createdAt: at });
    return timings;
  }

  private detectSchema(lines: string[], skipSidechain: boolean): 'TodoWrite' | 'Task' | null {
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line) continue;
      const hasTodoWrite = line.indexOf('"name":"TodoWrite"') >= 0;
      const hasTask = line.indexOf('"name":"TaskCreate"') >= 0 || line.indexOf('"name":"TaskUpdate"') >= 0;
      if (!hasTodoWrite && !hasTask) continue;
      try {
        const entry = JSON.parse(line) as TranscriptEntry;
        if (skipSidechain && entry.isSidechain) continue;
        const content = entry.message?.content;
        if (!Array.isArray(content)) continue;
        for (const block of content) {
          if (block?.type !== 'tool_use') continue;
          if (block.name === 'TodoWrite') return 'TodoWrite';
          if (block.name === 'TaskCreate' || block.name === 'TaskUpdate') return 'Task';
        }
      } catch { /* skip malformed */ }
    }
    return null;
  }

  private readLastTodoWriteSnapshot(
    lines: string[],
    skipSidechain: boolean,
  ): { todos: Todo[]; updatedAt?: number } | null {
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || line.indexOf('"name":"TodoWrite"') < 0) continue;
      try {
        const entry = JSON.parse(line) as TranscriptEntry;
        if (skipSidechain && entry.isSidechain) continue;
        if (!isConversationEntry(entry)) continue;
        const content = entry.message?.content;
        if (!Array.isArray(content)) continue;
        for (let j = content.length - 1; j >= 0; j--) {
          const block = content[j];
          if (block?.type === 'tool_use' && block.name === 'TodoWrite') {
            const raw = block.input?.todos;
            if (Array.isArray(raw)) {
              return { todos: raw.filter(this.isValidTodo), updatedAt: parseEpoch(entry.timestamp) };
            }
          }
        }
      } catch { /* skip malformed line */ }
    }
    return null;
  }

  private readTaskStream(
    lines: string[],
    skipSidechain: boolean,
  ): { todos: Todo[]; updatedAt?: number } {
    const tasks = new Map<string, { content: string; activeForm: string; status: TodoStatus } & TodoExtras>();
    const order: string[] = [];
    // tool_use_id of TaskCreate awaiting its tool_result, where the assigned id is revealed.
    const pendingCreates = new Map<string, {
      content: string; activeForm: string; createLine: number; createdAt?: number; description?: string;
    }>();
    // Maior timestamp entre os eventos válidos do stream (TaskCreate/TaskUpdate).
    let lastEventTs: number | undefined;
    const noteEvent = (entry: TranscriptEntry): void => {
      const ts = parseEpoch(entry.timestamp);
      if (ts !== undefined && (lastEventTs === undefined || ts > lastEventTs)) lastEventTs = ts;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      let entry: TranscriptEntry;
      try { entry = JSON.parse(line) as TranscriptEntry; } catch { continue; }
      if (skipSidechain && entry.isSidechain) continue;
      if (!isConversationEntry(entry)) continue;
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;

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
              noteEvent(entry);
            }
          } else if (block.name === 'TaskUpdate') {
            const taskId = block.input?.taskId;
            const status = block.input?.status;
            if (typeof taskId === 'string' && status === 'deleted') {
              // `deleted` remove a tarefa de vez: o TaskList também para de listá-la.
              noteEvent(entry);
              if (tasks.delete(taskId)) order.splice(order.indexOf(taskId), 1);
            } else if (typeof taskId === 'string' && typeof status === 'string'
                && VALID_STATUSES.includes(status as TodoStatus)) {
              noteEvent(entry);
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
          const taskId = this.resolveCreatedTaskId(entry, block);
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

    return {
      todos: order.map(id => {
        const { content, activeForm, status, ...extras } = tasks.get(id)!;
        return makeTodo(content, activeForm, status, extras);
      }),
      updatedAt: lastEventTs,
    };
  }

  private resolveCreatedTaskId(entry: TranscriptEntry, block: ContentBlock): string | null {
    const fromResult = entry.toolUseResult?.task?.id;
    if (typeof fromResult === 'string') return fromResult;
    if (typeof block.content === 'string') {
      const match = block.content.match(/Task #(\d+)/);
      if (match) return match[1];
    }
    return null;
  }

  private isValidTodo(item: unknown): item is Todo {
    if (!item || typeof item !== 'object') return false;
    const t = item as Record<string, unknown>;
    return typeof t.content === 'string'
      && typeof t.activeForm === 'string'
      && typeof t.status === 'string'
      && VALID_STATUSES.includes(t.status as TodoStatus);
  }
}
