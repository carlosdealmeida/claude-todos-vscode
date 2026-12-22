import type { Locale } from './i18n/locale';
import type { UiThemeId } from './themes';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export type AwaitingInput = 'question' | 'plan';

export interface PendingQuestion {
  kind: 'question' | 'plan';
  header?: string;  // chip curto; ausente em planos e quando o tool_use nao traz
  text: string;     // texto da pergunta, ou 1a linha nao vazia do plano
  line: number;     // linha (0-based) do tool_use no transcript do main
}

export interface Todo {
  content: string;
  status: TodoStatus;
  activeForm: string;
  startedAt?: number;    // epoch ms — 1ª vez observada in_progress
  completedAt?: number;  // epoch ms — 1ª vez observada completed
  sourceLine?: number;   // linha (0-based) no transcript DO AGENTE onde a task
                         // atingiu o status atual; ausente se não determinável
  createdAt?: number;    // epoch ms — TodoWrite: 1º snapshot em que a task aparece
                         // (a volta depois de sumir recomeça); TaskCreate: a chamada
  description?: string;  // só do TaskCreate, quando diz mais que o subject
}

export interface AgentTodos {
  sessionId: string;
  agentId: string;
  name: string;
  isMain: boolean;
  status?: 'running' | 'completed';
  todos: Todo[];
  updatedAt: number;
  agentType?: string;      // do meta.json (ex.: "general-purpose", "Explore")
  parentAgentId?: string;  // agentId do agente que disparou este; ausente = filho do main
  depth?: number;          // spawnDepth do meta.json (1 = disparado pelo main)
  todosUpdatedAt?: number; // epoch ms do último evento que mutou a lista (TodoWrite/
                           // TaskCreate/TaskUpdate); ausente se as linhas não têm timestamp
  // Só no nó sintético de uma run do Workflow (agentId = runId): fase atual e
  // agentes terminados / lançados.
  workflow?: { phase?: string; done: number; total: number };
  workflowPhase?: string;  // só nos agentes de uma run do Workflow: a fase deles
  // Sub-agent rodando que parou esperando o próprio shell ou Monitor: epoch ms do
  // aviso. Ausente quando ele voltou a gravar depois do aviso.
  waitingSince?: number;
  // Shells em background que este agente lançou e que ainda rodam, na ordem de
  // lançamento. Ausente quando não há nenhum.
  shells?: BackgroundShell[];
}

export interface BackgroundShell {
  id: string;
  label: string;      // descrição do Bash, ou a 1ª linha do comando
  startedAt: number;  // epoch ms do lançamento; 0 se o transcript não tem a hora
  outputAt?: number;  // epoch ms da última gravação no arquivo de saída do shell
}

export interface ModelUsage {
  model: string;   // ex.: "claude-opus-4-8"
  input: number;   // soma de input_tokens
  output: number;  // soma de output_tokens
  cache: number;   // cache_creation_input_tokens + cache_read_input_tokens
}

export interface AgentUsage {
  agentId: string;
  name: string;        // "Main agent" ou nome do sub-agent
  isMain: boolean;
  models: ModelUsage[];
  currentModel?: string;  // modelo da ÚLTIMA entrada com usage do transcript
  currentVersion?: string; // versão do Claude Code que gravou essa mesma entrada (record.version)
}

/** De onde veio o número que o medidor de contexto usa como divisor. */
export type ContextBasis = 'config' | 'session' | 'remembered';

export interface ContextUsage {
  tokens: number;  // input + cache da última mensagem do transcript principal
  limit: number;   // divisor do medidor: a base (ponto de compactação) ou, sem base, 200_000 | 1_000_000 (estimado) ou a janela exata da ponte
  window?: number; // janela cheia do modelo; só aparece junto com `basis`
  basis?: ContextBasis; // de onde veio `limit` quando é um ponto de compactação
  source?: 'mod';  // presente quando a janela veio da ponte de dados (item 25)
}

// Última compactação automática por limite lida de um transcript (record
// `compact_boundary`). `at` é o timestamp do record ('' se ausente).
export interface LimitCompaction {
  model: string;
  preTokens: number;
  at: string;
  version?: string;
}

export interface CacheStats {
  input: number;     // entrada não-cacheada (Σ input_tokens)
  read: number;      // Σ cache_read_input_tokens
  creation: number;  // Σ cache_creation_input_tokens
}

// Ponte de dados (ROADMAP item 25): limites de uso da CONTA, não da sessão,
// da leitura mais recente que o mod gravou.
export interface RateLimit {
  kind: string;          // five_hour | seven_day | spend_limit | outro
  percentUsed: number;
  resetsAt: string;      // ISO 8601
}

export interface RateLimitsReading {
  readAt: number;        // epoch ms da leitura (usage.at do arquivo)
  limits: RateLimit[];
}

export interface SessionUsage {
  byModel: ModelUsage[];  // totais da sessão agrupados por modelo
  byAgent: AgentUsage[];  // quebra por agente
  context?: ContextUsage;
  cache?: CacheStats;
  rateLimits?: RateLimitsReading;  // ponte de dados (item 25): limites da conta
}

// Estado do rodapé da ponte de dados (item 25): mod não instalado, sessão com
// arquivo, sessão que deveria ter arquivo e não tem, ou demais casos.
export type BridgeStatus = 'off' | 'active' | 'next-session' | 'silent';

export interface AgentTypeUsage {
  agentType: string;  // "main" | agentType do meta.json | "subagent" (meta ausente)
  input: number;
  output: number;
  cache: number;
}

export interface ProjectUsage {
  sessions: number;              // sessões com atividade (mtime) na janela
  byModel: ModelUsage[];         // totais agregados por modelo
  byAgentType: AgentTypeUsage[]; // totais por tipo de agente, maiores primeiro
  cache?: CacheStats;            // agregado read/creation/input; undefined se zero
}

export interface SessionSnapshot {
  sessionId: string;
  cwd: string;
  title: string;
  pinned: boolean;
  agents: AgentTodos[];
  usage?: SessionUsage;
  awaitingInput?: AwaitingInput;
  pendingQuestions?: PendingQuestion[];
  // R2: true quando o Claude Code (>= 2.1.233) está com TodoWrite/TaskCreate
  // desligados para o modelo da sessão, a flag não foi ligada em nenhuma fonte e
  // nenhum agente da sessão chamou TodoWrite/TaskCreate/TaskUpdate.
  taskToolsOff?: true;
  // Ponte de dados (item 25): presente quando o host injeta a ponte.
  bridge?: BridgeStatus;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: number;
  alive?: boolean;  // presente só quando há registro vivo em ~/.claude/sessions
}

export interface BridgeRecord {
  cwd: string;
  sessionId: string;
  terminalPid: number | null;
  startedAt: number;
}

export type ExtensionMessage =
  | { type: 'snapshot'; snapshot: SessionSnapshot | null }
  | { type: 'appearance'; theme: UiThemeId }
  | { type: 'locale'; locale: Locale }
  | { type: 'error'; message: string }
  | { type: 'projectUsage'; usage: ProjectUsage | null };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'openPanel' }
  | { type: 'pickSession' }
  | { type: 'enableTaskTools' }
  | { type: 'installBridgeMod' }
  | { type: 'uninstallBridgeMod' }
  | { type: 'projectUsage' }
  | { type: 'openTodoSource'; sessionId: string; agentId: string; line: number };
