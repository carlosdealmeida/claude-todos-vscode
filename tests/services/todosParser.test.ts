import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TodosParser, detectAwaitingInput, detectPendingQuestions } from '../../src/services/todosParser';
import type { LifecycleEntry } from '../../src/services/agentLifecycle';
import { encodeCwdToProjectDir } from '../../src/services/projectDir';

describe('TodosParser', () => {
  let claudeDir: string;
  let parser: TodosParser;
  const CWD = '/home/user/proj';

  beforeEach(() => {
    claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-test-'));
    parser = new TodosParser(claudeDir);
  });

  afterEach(() => {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  });

  function writeTranscript(sessionId: string, cwd: string, lines: object[]): string {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n'));
    return file;
  }

  function todoWriteEntry(todos: object[], opts: { isSidechain?: boolean; timestamp?: string } = {}): object {
    return {
      isSidechain: opts.isSidechain ?? false,
      ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
      message: {
        content: [
          { type: 'tool_use', name: 'TodoWrite', input: { todos } },
        ],
      },
    };
  }

  function agentToolUse(toolUseId: string, name: string, prompt: string): object {
    return {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Agent', id: toolUseId, input: { name, prompt } },
        ],
      },
    };
  }

  // Real-world Agent dispatch: only `description` is set (the optional `name`
  // param is usually omitted). This is the common shape produced by the Agent
  // tool; `name` only appears when the caller explicitly sets it.
  function agentToolUseDesc(toolUseId: string, description: string, prompt: string): object {
    return {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Agent', id: toolUseId, input: { description, subagent_type: 'general-purpose', prompt } },
        ],
      },
    };
  }

  function agentResult(toolUseId: string, agentId: string): object {
    return {
      type: 'user',
      toolUseResult: { agentId, status: 'completed' },
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: 'done' },
        ],
      },
    };
  }

  // Background teammates nomeados emitem `agent_id` (snake_case) em vez de
  // `agentId` (camelCase) — formato real observado em transcripts com teams.
  function agentResultSnakeCase(toolUseId: string, agentId: string): object {
    return {
      type: 'user',
      toolUseResult: { agent_id: agentId, status: 'completed' },
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: 'done' },
        ],
      },
    };
  }

  // tool_result com toolUseResult presente mas sem agentId/agent_id — deve
  // continuar contando como rejeitado (não é o mesmo caso de ausência total
  // de toolUseResult, coberto por agentRejection).
  function agentResultNoId(toolUseId: string): object {
    return {
      type: 'user',
      toolUseResult: { status: 'completed' },
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: 'done' },
        ],
      },
    };
  }

  function agentRejection(toolUseId: string): object {
    return {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: 'The user rejected this tool use.' },
        ],
      },
    };
  }

  // R7: desde a 2.1.300 o transcript grava, depois das mensagens reais, cópias
  // delas em records api-request-blob (forma medida no disco: type, sessionId,
  // hash de 64 hex e message {role, content}; sem timestamp, isSidechain, uuid
  // nem toolUseResult).
  function apiRequestBlob(role: 'user' | 'assistant', content: object[]): object {
    return {
      type: 'api-request-blob',
      sessionId: 's1',
      hash: 'b'.repeat(64),
      message: { role, content },
    };
  }

  function writeSubAgent(
    sessionId: string,
    cwd: string,
    agentId: string,
    prompt: string,
    todos: object[] | null,
    mtimeMs?: number,
  ): void {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd), sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const lines: object[] = [
      { type: 'user', isSidechain: true, agentId, message: { role: 'user', content: prompt } },
    ];
    if (todos) {
      lines.push({
        isSidechain: true,
        agentId,
        message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }] },
      });
    }
    const filePath = path.join(dir, `agent-${agentId}.jsonl`);
    fs.writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n'));
    if (mtimeMs !== undefined) {
      fs.utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
    }
  }

  function writeSubAgentMeta(sessionId: string, cwd: string, agentId: string, meta: object): void {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd), sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `agent-${agentId}.meta.json`), JSON.stringify(meta));
  }

  // Sub-agent cujo transcript também DISPARA outro agente (para testes de aninhamento).
  function writeSubAgentWithDispatch(
    sessionId: string, cwd: string, agentId: string, prompt: string,
    dispatch: { toolUseId: string; description: string; childPrompt: string; completedAgentId?: string },
  ): void {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd), sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const lines: object[] = [
      { type: 'user', isSidechain: true, agentId, message: { role: 'user', content: prompt } },
      {
        type: 'assistant', isSidechain: true, agentId,
        message: { content: [{ type: 'tool_use', name: 'Agent', id: dispatch.toolUseId, input: { description: dispatch.description, prompt: dispatch.childPrompt } }] },
      },
    ];
    if (dispatch.completedAgentId) {
      lines.push({
        type: 'user', isSidechain: true, agentId,
        message: { content: [{ type: 'tool_result', tool_use_id: dispatch.toolUseId, content: 'done' }] },
      });
    }
    fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n'));
  }

  function taskCreateToolUse(
    toolUseId: string, subject: string, activeForm: string,
    opts: { isSidechain?: boolean; timestamp?: string; description?: string } = {},
  ): object {
    return {
      isSidechain: opts.isSidechain ?? false,
      ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
      message: {
        content: [
          { type: 'tool_use', name: 'TaskCreate', id: toolUseId, input: { subject, description: opts.description ?? subject, activeForm } },
        ],
      },
    };
  }

  function taskCreateResult(toolUseId: string, taskId: string, subject: string, opts: { isSidechain?: boolean } = {}): object {
    return {
      isSidechain: opts.isSidechain ?? false,
      type: 'user',
      toolUseResult: { task: { id: taskId, subject } },
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: `Task #${taskId} created successfully: ${subject}` },
        ],
      },
    };
  }

  function taskUpdateToolUse(toolUseId: string, taskId: string, status: string, opts: { isSidechain?: boolean; timestamp?: string } = {}): object {
    return {
      isSidechain: opts.isSidechain ?? false,
      ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
      message: {
        content: [
          { type: 'tool_use', name: 'TaskUpdate', id: toolUseId, input: { taskId, status } },
        ],
      },
    };
  }

  it('returns empty when no transcript file exists', () => {
    expect(parser.listForSession('nope', CWD)).toEqual([]);
    expect(parser.listSessionDetail('nope', CWD)).toEqual({
      agents: [], awaitingInput: null, pendingQuestions: [], listToolUsed: false,
    });
  });

  it('listToolUsed is false when no agent ever called a list tool', () => {
    writeTranscript('s1', CWD, [{ type: 'user', message: { content: 'oi' } }]);
    writeSubAgent('s1', CWD, 'a1', 'faz algo', null);
    expect(parser.listSessionDetail('s1', CWD).listToolUsed).toBe(false);
  });

  it('listToolUsed is true when only a sub-agent called TodoWrite, even with an empty list', () => {
    writeTranscript('s1', CWD, [{ type: 'user', message: { content: 'oi' } }]);
    writeSubAgent('s1', CWD, 'a1', 'faz algo', []);
    expect(parser.listSessionDetail('s1', CWD).listToolUsed).toBe(true);
  });

  it('listToolUsed is true when the main used the Task schema', () => {
    writeTranscript('s1', CWD, [taskCreateToolUse('tc1', 'Fazer', 'Fazendo')]);
    expect(parser.listSessionDetail('s1', CWD).listToolUsed).toBe(true);
  });

  it('listToolUsed ignores TodoWrite on main sidechain lines', () => {
    writeTranscript('s1', CWD, [todoWriteEntry([], { isSidechain: true })]);
    expect(parser.listSessionDetail('s1', CWD).listToolUsed).toBe(false);
  });

  it('returns the last TodoWrite event from main thread', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'old', activeForm: 'Old', status: 'pending' }]),
      todoWriteEntry([
        { content: 'new1', activeForm: 'New 1', status: 'completed' },
        { content: 'new2', activeForm: 'New 2', status: 'in_progress' },
      ]),
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(1);
    expect(agents[0].isMain).toBe(true);
    expect(agents[0].todos).toHaveLength(2);
    expect(agents[0].todos[0].content).toBe('new1');
  });

  it('exposes todosUpdatedAt from the last TodoWrite snapshot line', () => {
    writeTranscript('s-ts', CWD, [
      todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-07-16T10:00:00.000Z' }),
      todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-07-16T10:07:00.000Z' }),
    ]);
    const agents = parser.listForSession('s-ts', CWD);
    expect(agents[0].todosUpdatedAt).toBe(Date.parse('2026-07-16T10:07:00.000Z'));
  });

  it('leaves todosUpdatedAt undefined when TodoWrite lines have no timestamp', () => {
    writeTranscript('s-nots', CWD, [
      todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }]),
    ]);
    expect(parser.listForSession('s-nots', CWD)[0].todosUpdatedAt).toBeUndefined();
  });

  it('exposes todosUpdatedAt as the newest Task-schema event timestamp', () => {
    writeTranscript('s-task', CWD, [
      taskCreateToolUse('t1', 'task one', 'Doing one'),
      taskCreateResult('t1', '1', 'task one'),
      taskUpdateToolUse('t2', '1', 'in_progress', { timestamp: '2026-07-16T11:00:00.000Z' }),
      taskUpdateToolUse('t3', '1', 'completed', { timestamp: '2026-07-16T11:20:00.000Z' }),
    ]);
    const agents = parser.listForSession('s-task', CWD);
    expect(agents[0].todosUpdatedAt).toBe(Date.parse('2026-07-16T11:20:00.000Z'));
  });

  it('labels the main agent', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'task', activeForm: 'Task', status: 'pending' }]),
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents[0].name).toBe('Main agent');
    expect(agents[0].isMain).toBe(true);
  });

  it('ignores TodoWrite events from sidechains', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'pending' }]),
      todoWriteEntry([{ content: 'subagent', activeForm: 'Sub', status: 'pending' }], { isSidechain: true }),
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(1);
    expect(agents[0].todos[0].content).toBe('main');
  });

  it('returns empty when transcript has no TodoWrite events', () => {
    writeTranscript('s1', CWD, [
      { message: { content: [{ type: 'text', text: 'hello' }] } },
    ]);
    expect(parser.listForSession('s1', CWD)).toEqual([]);
  });

  it('skips invalid todos within an event', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([
        { content: 'ok', activeForm: 'Ok', status: 'pending' },
        { content: 'missing-status' },
        null,
        { content: 'bad-status', activeForm: 'x', status: 'invalid' },
      ] as any),
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents[0].todos).toHaveLength(1);
    expect(agents[0].todos[0].content).toBe('ok');
  });

  it('skips malformed JSONL lines', () => {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 's1.jsonl'),
      'this is not json\n' +
      JSON.stringify(todoWriteEntry([{ content: 'ok', activeForm: 'Ok', status: 'pending' }])),
    );
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(1);
    expect(agents[0].todos[0].content).toBe('ok');
  });

  it('falls back to lowercase cwd dir on win32-style path', () => {
    const upperCwd = 'C:\\@work\\proj';
    const lowerCwd = 'c:\\@work\\proj';
    // Write under lowercase encoded dir
    writeTranscript('s1', lowerCwd, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'pending' }]),
    ]);
    // Parser called with uppercase variant — should still find it on win32
    if (process.platform === 'win32') {
      const agents = parser.listForSession('s1', upperCwd);
      expect(agents).toHaveLength(1);
    }
  });

  it('includes a completed sub-agent with its todos', () => {
    const prompt = 'Audit the build config';
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main task', activeForm: 'Main task', status: 'in_progress' }]),
      agentToolUse('tool-1', 'audit-build', prompt),
      agentResult('tool-1', 'aaa111'),
    ]);
    writeSubAgent('s1', CWD, 'aaa111', prompt, [
      { content: 'sub task', activeForm: 'Sub task', status: 'completed' },
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(2);
    expect(agents[0].isMain).toBe(true);
    expect(agents[1].isMain).toBe(false);
    expect(agents[1].name).toBe('audit-build');
    expect(agents[1].agentId).toBe('aaa111');
    expect(agents[1].status).toBe('completed');
    expect(agents[1].todos).toHaveLength(1);
    expect(agents[1].todos[0].content).toBe('sub task');
  });

  it('includes a sub-agent dispatched with only a description (no name)', () => {
    const prompt = 'Map the legacy architecture';
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main task', activeForm: 'Main task', status: 'in_progress' }]),
      agentToolUseDesc('tool-1', 'Mapear arquitetura e backend', prompt),
      agentResult('tool-1', 'aaa111'),
    ]);
    writeSubAgent('s1', CWD, 'aaa111', prompt, [
      { content: 'sub task', activeForm: 'Sub task', status: 'in_progress' },
    ]);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(2);
    expect(agents[1].isMain).toBe(false);
    expect(agents[1].name).toBe('Mapear arquitetura e backend');
    expect(agents[1].agentId).toBe('aaa111');
  });

  it('marks a sub-agent with no result as running', () => {
    const prompt = 'Audit security';
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      agentToolUse('tool-1', 'audit-sec', prompt),
    ]);
    writeSubAgent('s1', CWD, 'bbb222', prompt, null);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(2);
    expect(agents[1].status).toBe('running');
    expect(agents[1].todos).toEqual([]);
  });

  it('returns sub-agents in main-transcript invocation order', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'm', activeForm: 'M', status: 'in_progress' }]),
      agentToolUse('t1', 'first', 'prompt one'),
      agentResult('t1', 'a1'),
      agentToolUse('t2', 'second', 'prompt two'),
      agentResult('t2', 'a2'),
    ]);
    writeSubAgent('s1', CWD, 'a2', 'prompt two', null);
    writeSubAgent('s1', CWD, 'a1', 'prompt one', null);
    const agents = parser.listForSession('s1', CWD);
    expect(agents.map(a => a.name)).toEqual(['Main agent', 'first', 'second']);
  });

  it('excludes a rejected sub-agent invocation', () => {
    const prompt = 'Rejected task';
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      agentToolUse('tool-1', 'audit-x', prompt),
      agentRejection('tool-1'),
    ]);
    writeSubAgent('s1', CWD, 'ccc333', prompt, null);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(1);
    expect(agents[0].isMain).toBe(true);
  });

  it('legacy: a rejected invocation does not consume the prompt match of a live retry', () => {
    const prompt = 'Retry with same prompt';
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      agentToolUse('t-rej', 'retry-agent', prompt),
      agentRejection('t-rej'),
      agentToolUse('t-ok', 'retry-agent', prompt),
      agentResult('t-ok', 'live001'),
    ]);
    writeSubAgent('s1', CWD, 'live001', prompt, null);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(2);
    expect(agents[1].agentId).toBe('live001');
    expect(agents[1].status).toBe('completed');
  });

  it('excludes a sub-agent file with no matching invocation', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
    ]);
    writeSubAgent('s1', CWD, 'ddd444', 'Orphan prompt', null);
    const agents = parser.listForSession('s1', CWD);
    expect(agents).toHaveLength(1);
  });

  describe('dispatch matching: agentId (camelCase) vs agent_id (snake_case)', () => {
    it('accepts toolUseResult.agentId (camelCase) as a completed dispatch', () => {
      const prompt = 'Explorar A';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('tool-1', 'explorador-a', prompt),
        agentResult('tool-1', 'explorador-a@session-3bc32f6e'),
      ]);
      writeSubAgent('s1', CWD, 'explorador-a@session-3bc32f6e', prompt, null);
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(2);
      expect(agents[1].agentId).toBe('explorador-a@session-3bc32f6e');
      expect(agents[1].status).toBe('completed');
    });

    it('accepts toolUseResult.agent_id (snake_case) as a completed dispatch', () => {
      const prompt = 'Explorar A';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('tool-1', 'explorador-a', prompt),
        agentResultSnakeCase('tool-1', 'explorador-a@session-3bc32f6e'),
      ]);
      writeSubAgent('s1', CWD, 'explorador-a@session-3bc32f6e', prompt, null);
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(2);
      expect(agents[1].agentId).toBe('explorador-a@session-3bc32f6e');
      expect(agents[1].status).toBe('completed');
    });

    it('still rejects a dispatch with neither agentId nor agent_id', () => {
      const prompt = 'Explorar A';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('tool-1', 'explorador-a', prompt),
        agentResultNoId('tool-1'),
      ]);
      writeSubAgent('s1', CWD, 'explorador-a@session-3bc32f6e', prompt, null);
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(1);
      expect(agents[0].isMain).toBe(true);
    });
  });

  describe('records api-request* (R7)', () => {
    it('keeps a completed sub-agent whose dispatch and result were copied into blobs', () => {
      const prompt = 'Audit the build config';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUse('tool-1', 'audit-build', prompt),
        agentResult('tool-1', 'aaa111'),
        apiRequestBlob('assistant', [
          { type: 'tool_use', name: 'Agent', id: 'tool-1', input: { name: 'audit-build', prompt } },
        ]),
        apiRequestBlob('user', [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'done' },
        ]),
      ]);
      writeSubAgent('s1', CWD, 'aaa111', prompt, null);
      const agents = parser.listForSession('s1', CWD);
      expect(agents.map(a => a.agentId)).toEqual(['s1', 'aaa111']);
      expect(agents[1].status).toBe('completed');
    });

    it('takes todosUpdatedAt from the real TodoWrite, not from its blob copy', () => {
      const todos = [{ content: 'a', activeForm: 'A', status: 'in_progress' }];
      writeTranscript('s1', CWD, [
        { type: 'assistant', ...todoWriteEntry(todos, { timestamp: '2026-10-19T10:07:00.000Z' }) },
        apiRequestBlob('assistant', [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }]),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todosUpdatedAt).toBe(Date.parse('2026-10-19T10:07:00.000Z'));
    });

    it('keeps sourceLine on the real TaskUpdate when a blob copies it afterwards', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('c1', 'Build', 'Building'),
        taskCreateResult('c1', '1', 'Build'),
        { type: 'assistant', ...taskUpdateToolUse('u1', '1', 'in_progress', { timestamp: '2026-10-19T10:00:00.000Z' }) },
        apiRequestBlob('assistant', [{ type: 'tool_use', name: 'TaskUpdate', id: 'u1', input: { taskId: '1', status: 'in_progress' } }]),
        apiRequestBlob('user', [{ type: 'tool_result', tool_use_id: 'u1', content: 'Updated task #1 status' }]),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.status).toBe('in_progress');
      expect(todo.sourceLine).toBe(2);
    });

    // Os records de um request vêm antes das mensagens seguintes: pular essas
    // linhas não pode deslocar o índice que o sourceLine guarda.
    it('counts api-request lines when locating a later TaskUpdate', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('c1', 'Build', 'Building'),
        taskCreateResult('c1', '1', 'Build'),
        { type: 'api-request', sessionId: 's1', id: 'r1', timestamp: '2026-10-19T10:00:00.000Z', params: { model: 'claude-opus-5-5' } },
        apiRequestBlob('user', [{ type: 'tool_result', tool_use_id: 'c1', content: 'Task #1 created successfully: Build' }]),
        { type: 'assistant', ...taskUpdateToolUse('u1', '1', 'in_progress', { timestamp: '2026-10-19T10:01:00.000Z' }) },
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBe(4);
    });
  });

  it('sorts sub-agents: running, then with todos, then empty; recent first', () => {
    const todo = [{ content: 'x', activeForm: 'X', status: 'pending' }];
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      agentToolUse('t-empty-old', 'empty-old', 'p empty old'),
      agentResult('t-empty-old', 'a-empty-old'),
      agentToolUse('t-empty-new', 'empty-new', 'p empty new'),
      agentResult('t-empty-new', 'a-empty-new'),
      agentToolUse('t-todos', 'has-todos', 'p todos'),
      agentResult('t-todos', 'a-todos'),
      agentToolUse('t-running', 'is-running', 'p running'),
    ]);
    writeSubAgent('s1', CWD, 'a-empty-old', 'p empty old', null, 1000);
    writeSubAgent('s1', CWD, 'a-empty-new', 'p empty new', null, 2000);
    writeSubAgent('s1', CWD, 'a-todos', 'p todos', todo, 1500);
    writeSubAgent('s1', CWD, 'a-running', 'p running', null, 1200);

    const agents = parser.listForSession('s1', CWD);
    expect(agents.map(a => a.name)).toEqual([
      'Main agent', 'is-running', 'has-todos', 'empty-new', 'empty-old',
    ]);
  });

  it('returns the transcript mtime, or null when absent', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'pending' }]),
    ]);
    expect(typeof parser.transcriptMtime('s1', CWD)).toBe('number');
    expect(parser.transcriptMtime('nope', CWD)).toBeNull();
  });

  it('reads the latest ai-title from the transcript', () => {
    writeTranscript('s1', CWD, [
      { type: 'ai-title', aiTitle: 'Primeiro título', sessionId: 's1' },
      todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'pending' }]),
      { type: 'ai-title', aiTitle: 'Título atual', sessionId: 's1' },
    ]);
    expect(parser.readSessionTitle('s1', CWD)).toBe('Título atual');
  });

  it('returns null when the transcript has no ai-title', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'pending' }]),
    ]);
    expect(parser.readSessionTitle('s1', CWD)).toBeNull();
  });

  describe('TodoWrite timing', () => {
    it('captures startedAt and completedAt across the snapshot sequence', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'task a', activeForm: 'Doing a', status: 'in_progress' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([{ content: 'task a', activeForm: 'Doing a', status: 'completed' }], { timestamp: '2026-06-12T10:01:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
      expect(todo.completedAt).toBe(Date.parse('2026-06-12T10:01:00.000Z'));
    });

    it('keeps the first in_progress timestamp (first-write-wins) across snapshots', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-06-12T10:05:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
    });

    it('matches tasks by content even when the list is reordered', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([
          { content: 'first', activeForm: 'First', status: 'in_progress' },
          { content: 'second', activeForm: 'Second', status: 'pending' },
        ], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([
          { content: 'second', activeForm: 'Second', status: 'in_progress' },
          { content: 'first', activeForm: 'First', status: 'completed' },
        ], { timestamp: '2026-06-12T10:02:00.000Z' }),
      ]);
      const todos = parser.listForSession('s1', CWD)[0].todos;
      const first = todos.find(t => t.content === 'first')!;
      const second = todos.find(t => t.content === 'second')!;
      expect(first.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
      expect(first.completedAt).toBe(Date.parse('2026-06-12T10:02:00.000Z'));
      expect(second.startedAt).toBe(Date.parse('2026-06-12T10:02:00.000Z'));
    });

    it('records only completedAt when a task skips in_progress', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'completed' }], { timestamp: '2026-06-12T10:03:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBeUndefined();
      expect(todo.completedAt).toBe(Date.parse('2026-06-12T10:03:00.000Z'));
    });

    it('leaves timing undefined when snapshots have no timestamp', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }]),
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'completed' }]),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBeUndefined();
      expect(todo.completedAt).toBeUndefined();
    });

    it('resets timing to the current round when the same content is reused (no leak)', () => {
      writeTranscript('s1', CWD, [
        // rodada 1: mesma content, in_progress -> completed
        todoWriteEntry([{ content: 'task X', activeForm: 'X', status: 'in_progress' }], { timestamp: '2026-06-12T21:08:53.000Z' }),
        todoWriteEntry([{ content: 'task X', activeForm: 'X', status: 'completed' }], { timestamp: '2026-06-12T21:09:04.000Z' }),
        // rodada 2: reaberta como pending (fronteira), depois in_progress -> completed ~14min depois
        todoWriteEntry([{ content: 'task X', activeForm: 'X', status: 'pending' }], { timestamp: '2026-06-12T21:22:40.000Z' }),
        todoWriteEntry([{ content: 'task X', activeForm: 'X', status: 'in_progress' }], { timestamp: '2026-06-12T21:22:48.000Z' }),
        todoWriteEntry([{ content: 'task X', activeForm: 'X', status: 'completed' }], { timestamp: '2026-06-12T21:22:59.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      // deve refletir a 2ª rodada, não vazar o tempo antigo (21:08:53)
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T21:22:48.000Z'));
      expect(todo.completedAt).toBe(Date.parse('2026-06-12T21:22:59.000Z'));
    });

    it('resets timing when a completed task reopens in_progress with NO pending step', () => {
      writeTranscript('s1', CWD, [
        // rodada 1: in_progress -> completed
        todoWriteEntry([{ content: 'task Y', activeForm: 'Y', status: 'in_progress' }], { timestamp: '2026-06-12T21:43:28.000Z' }),
        todoWriteEntry([{ content: 'task Y', activeForm: 'Y', status: 'completed' }], { timestamp: '2026-06-12T21:43:37.000Z' }),
        // rodada 2: reabre DIRETO em in_progress (completed -> in_progress, sem pending)
        todoWriteEntry([{ content: 'task Y', activeForm: 'Y', status: 'in_progress' }], { timestamp: '2026-06-12T21:48:49.000Z' }),
        todoWriteEntry([{ content: 'task Y', activeForm: 'Y', status: 'completed' }], { timestamp: '2026-06-12T21:48:59.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T21:48:49.000Z'));
      expect(todo.completedAt).toBe(Date.parse('2026-06-12T21:48:59.000Z'));
    });

    it('resets timing when a reused content reappears in_progress after being absent', () => {
      writeTranscript('s1', CWD, [
        // rodada 1: a task aparece in_progress e fica (sem concluir), depois some da lista
        todoWriteEntry([{ content: 'task Z', activeForm: 'Z', status: 'in_progress' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([{ content: 'outra coisa', activeForm: 'O', status: 'in_progress' }], { timestamp: '2026-06-12T10:01:00.000Z' }),
        // rodada 2: a mesma content reaparece in_progress 10 min depois
        todoWriteEntry([{ content: 'task Z', activeForm: 'Z', status: 'in_progress' }], { timestamp: '2026-06-12T10:10:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos.find(t => t.content === 'task Z')!;
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:10:00.000Z'));
    });

    it('createdAt is the first snapshot where the task appears, kept across status changes', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([
          { content: 'a', activeForm: 'A', status: 'in_progress' },
          { content: 'b', activeForm: 'B', status: 'pending' },
        ], { timestamp: '2026-06-12T10:03:00.000Z' }),
        todoWriteEntry([
          { content: 'a', activeForm: 'A', status: 'completed' },
          { content: 'b', activeForm: 'B', status: 'pending' },
        ], { timestamp: '2026-06-12T10:07:00.000Z' }),
      ]);
      const todos = parser.listForSession('s1', CWD)[0].todos;
      expect(todos.find(t => t.content === 'a')!.createdAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
      expect(todos.find(t => t.content === 'b')!.createdAt).toBe(Date.parse('2026-06-12T10:03:00.000Z'));
    });

    it('createdAt restarts when a task leaves the list and comes back', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:00:00.000Z' }),
        todoWriteEntry([{ content: 'b', activeForm: 'B', status: 'pending' }], { timestamp: '2026-06-12T10:01:00.000Z' }),
        todoWriteEntry([
          { content: 'b', activeForm: 'B', status: 'pending' },
          { content: 'a', activeForm: 'A', status: 'pending' },
        ], { timestamp: '2026-06-12T10:05:00.000Z' }),
      ]);
      const a = parser.listForSession('s1', CWD)[0].todos.find(t => t.content === 'a')!;
      expect(a.createdAt).toBe(Date.parse('2026-06-12T10:05:00.000Z'));
    });

    it('has no createdAt when the snapshots have no timestamp', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }]),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0]).toEqual({ content: 'a', activeForm: 'A', status: 'pending' });
    });
  });

  describe('sourceLine (todos clicáveis)', () => {
    it('points to the line of the LAST status transition (TodoWrite)', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:00:00.000Z' }),     // linha 0
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-06-12T10:01:00.000Z' }), // linha 1
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'completed' }], { timestamp: '2026-06-12T10:02:00.000Z' }),   // linha 2
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBe(2);
    });

    it('keeps the transition line when later snapshots repeat the status', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-06-12T10:00:00.000Z' }), // linha 0 (transição)
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }], { timestamp: '2026-06-12T10:05:00.000Z' }), // linha 1 (repete)
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBe(0);
    });

    it('reused content in a new round points to the new round', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'in_progress' }], { timestamp: '2026-06-12T10:00:00.000Z' }), // linha 0
        todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'completed' }], { timestamp: '2026-06-12T10:01:00.000Z' }),   // linha 1
        todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'in_progress' }], { timestamp: '2026-06-12T10:10:00.000Z' }), // linha 2 (reabre)
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBe(2);
    });

    it('is undefined when snapshots have no timestamp', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }]),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBeUndefined();
    });

    it('pending task keeps the line where it entered the list (TodoWrite)', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:00:00.000Z' }), // linha 0 (nova)
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-06-12T10:01:00.000Z' }), // linha 1 (repete)
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].sourceLine).toBe(0);
    });
  });

  describe('TaskCreate/TaskUpdate schema (AGENT_TEAMS)', () => {
    it('reconstructs todos from a stream of TaskCreate calls (all pending)', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'first task', 'Doing first'),
        taskCreateResult('tu-1', '1', 'first task'),
        taskCreateToolUse('tu-2', 'second task', 'Doing second'),
        taskCreateResult('tu-2', '2', 'second task'),
        taskCreateToolUse('tu-3', 'third task', 'Doing third'),
        taskCreateResult('tu-3', '3', 'third task'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(1);
      expect(agents[0].todos).toEqual([
        { content: 'first task', activeForm: 'Doing first', status: 'pending', sourceLine: 0 },
        { content: 'second task', activeForm: 'Doing second', status: 'pending', sourceLine: 2 },
        { content: 'third task', activeForm: 'Doing third', status: 'pending', sourceLine: 4 },
      ]);
    });

    it('applies TaskUpdate status changes by taskId', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskCreateToolUse('tu-2', 'b', 'B'),
        taskCreateResult('tu-2', '2', 'b'),
        taskUpdateToolUse('tu-3', '1', 'in_progress'),
        taskUpdateToolUse('tu-4', '1', 'completed'),
        taskUpdateToolUse('tu-5', '2', 'in_progress'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos).toEqual([
        { content: 'a', activeForm: 'A', status: 'completed', sourceLine: 5 },
        { content: 'b', activeForm: 'B', status: 'in_progress', sourceLine: 6 },
      ]);
    });

    it('falls back to parsing Task #N from the result content when toolUseResult is absent', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'only task', 'Only'),
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tu-1', content: 'Task #7 created successfully: only task' },
            ],
          },
        },
        taskUpdateToolUse('tu-2', '7', 'completed'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos).toEqual([
        { content: 'only task', activeForm: 'Only', status: 'completed', sourceLine: 2 },
      ]);
    });

    it('ignores TaskUpdate referring to an unknown taskId', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '99', 'completed'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos).toEqual([
        { content: 'a', activeForm: 'A', status: 'pending', sourceLine: 0 },
      ]);
    });

    it('ignores TaskUpdate with invalid status', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'whatever'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos[0].status).toBe('pending');
    });

    it('drops a task deleted via TaskUpdate and keeps the others in order', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskCreateToolUse('tu-2', 'b', 'B'),
        taskCreateResult('tu-2', '2', 'b'),
        taskCreateToolUse('tu-3', 'c', 'C'),
        taskCreateResult('tu-3', '3', 'c'),
        taskUpdateToolUse('tu-4', '2', 'in_progress'),
        taskUpdateToolUse('tu-5', '2', 'deleted'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos.map(t => t.content)).toEqual(['a', 'c']);
    });

    it('leaves the list empty when every task was deleted', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress'),
        taskUpdateToolUse('tu-3', '1', 'deleted'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].isMain).toBe(true);
      expect(agents[0].todos).toEqual([]);
    });

    it('does not bring a deleted task back on a later TaskUpdate', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'deleted'),
        taskUpdateToolUse('tu-3', '1', 'in_progress'),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos).toEqual([]);
    });

    it('lists a task once when its id is created again after being deleted', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'old', 'Old'),
        taskCreateResult('tu-1', '1', 'old'),
        taskCreateToolUse('tu-2', 'b', 'B'),
        taskCreateResult('tu-2', '2', 'b'),
        taskUpdateToolUse('tu-3', '1', 'deleted'),
        taskCreateToolUse('tu-4', 'new', 'New'),
        taskCreateResult('tu-4', '1', 'new'),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos.map(t => t.content)).toEqual(['b', 'new']);
    });

    it('counts the deletion as the latest event of the stream', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress', { timestamp: '2026-06-12T10:00:00.000Z' }),
        taskUpdateToolUse('tu-3', '1', 'deleted', { timestamp: '2026-06-12T10:02:30.000Z' }),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todosUpdatedAt).toBe(Date.parse('2026-06-12T10:02:30.000Z'));
    });

    it('treats Task* on the main thread (non-sidechain) as the main agent list', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'main task', 'Doing main', { isSidechain: false }),
        taskCreateResult('tu-1', '1', 'main task'),
        taskCreateToolUse('tu-2', 'sub task', 'Doing sub', { isSidechain: true }),
        taskCreateResult('tu-2', '2', 'sub task', { isSidechain: true }),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(1);
      expect(agents[0].isMain).toBe(true);
      expect(agents[0].todos).toEqual([
        { content: 'main task', activeForm: 'Doing main', status: 'pending', sourceLine: 0 },
      ]);
    });

    it('uses the most recent schema when both TodoWrite and TaskCreate exist', () => {
      // TodoWrite first (older), then TaskCreate (newer) — TaskCreate wins.
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'legacy', activeForm: 'Legacy', status: 'in_progress' }]),
        taskCreateToolUse('tu-1', 'new schema', 'New'),
        taskCreateResult('tu-1', '1', 'new schema'),
      ]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents[0].todos).toEqual([
        { content: 'new schema', activeForm: 'New', status: 'pending', sourceLine: 1 },
      ]);
    });

    it('records startedAt and completedAt from TaskUpdate timestamps', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress', { timestamp: '2026-06-12T10:00:00.000Z' }),
        taskUpdateToolUse('tu-3', '1', 'completed', { timestamp: '2026-06-12T10:02:30.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
      expect(todo.completedAt).toBe(Date.parse('2026-06-12T10:02:30.000Z'));
    });

    it('keeps the first timestamp for each status transition (first-write-wins)', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress', { timestamp: '2026-06-12T10:00:00.000Z' }),
        taskUpdateToolUse('tu-3', '1', 'in_progress', { timestamp: '2026-06-12T10:05:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
    });

    it('createdAt is the timestamp of the TaskCreate call', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A', { timestamp: '2026-06-12T09:58:00.000Z' }),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress', { timestamp: '2026-06-12T10:00:00.000Z' }),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.createdAt).toBe(Date.parse('2026-06-12T09:58:00.000Z'));
      expect(todo.startedAt).toBe(Date.parse('2026-06-12T10:00:00.000Z'));
    });

    it('keeps the TaskCreate description when it says more than the subject', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'Corrigir o login', 'Corrigindo o login', { description: '  O token expira antes do refresh; reproduzir com a conta de teste.  ' }),
        taskCreateResult('tu-1', '1', 'Corrigir o login'),
      ]);
      expect(parser.listForSession('s1', CWD)[0].todos[0].description)
        .toBe('O token expira antes do refresh; reproduzir com a conta de teste.');
    });

    it('drops a description that only repeats the subject, or is empty', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskCreateToolUse('tu-2', 'b', 'B', { description: '   ' }),
        taskCreateResult('tu-2', '2', 'b'),
      ]);
      const todos = parser.listForSession('s1', CWD)[0].todos;
      expect(todos[0].description).toBeUndefined();
      expect(todos[1].description).toBeUndefined();
    });

    it('cuts a long description at 300 characters', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A', { description: 'x'.repeat(500) }),
        taskCreateResult('tu-1', '1', 'a'),
      ]);
      const description = parser.listForSession('s1', CWD)[0].todos[0].description!;
      expect(description).toHaveLength(300);
      expect(description.endsWith('…')).toBe(true);
    });

    it('leaves timing undefined when TaskUpdate entries have no timestamp', () => {
      writeTranscript('s1', CWD, [
        taskCreateToolUse('tu-1', 'a', 'A'),
        taskCreateResult('tu-1', '1', 'a'),
        taskUpdateToolUse('tu-2', '1', 'in_progress'),
        taskUpdateToolUse('tu-3', '1', 'completed'),
      ]);
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.startedAt).toBeUndefined();
      expect(todo.completedAt).toBeUndefined();
    });

    it('renders sub-agent task lists in the new schema', () => {
      const prompt = 'Explore something';
      writeTranscript('s1', CWD, [
        taskCreateToolUse('main-1', 'Aguardando subagent', 'Aguardando'),
        taskCreateResult('main-1', '1', 'Aguardando subagent'),
        agentToolUse('agent-tu-1', 'subagent-x', prompt),
        agentResult('agent-tu-1', 'agg111'),
      ]);
      // Sub-agent file using new schema
      const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'agent-agg111.jsonl'), [
        JSON.stringify({ type: 'user', isSidechain: true, agentId: 'agg111', message: { role: 'user', content: prompt } }),
        JSON.stringify(taskCreateToolUse('sub-tu-1', 'sub item', 'Doing sub item', { isSidechain: true })),
        JSON.stringify(taskCreateResult('sub-tu-1', '1', 'sub item', { isSidechain: true })),
        JSON.stringify(taskUpdateToolUse('sub-tu-2', '1', 'in_progress', { isSidechain: true })),
      ].join('\n'));
      const agents = parser.listForSession('s1', CWD);
      const subAgent = agents.find(a => a.name === 'subagent-x');
      expect(subAgent).toBeDefined();
      expect(subAgent!.todos).toEqual([
        { content: 'sub item', activeForm: 'Doing sub item', status: 'in_progress', sourceLine: 3 },
      ]);
    });
  });

  describe('meta.json matching (toolUseId)', () => {
    it('matches by toolUseId even when the file prompt differs from the invocation prompt', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_A', 'Investigar parser', 'PROMPT DA INVOCAÇÃO'),
        agentResult('toolu_A', 'aaa111'),
      ]);
      // O prompt gravado no arquivo é DIFERENTE do da invocação — o matching
      // por prompt falharia; o toolUseId do meta.json resolve.
      writeSubAgent('s1', CWD, 'aaa111', 'prompt reescrito pelo harness', [
        { content: 'sub', activeForm: 'Sub', status: 'pending' },
      ]);
      writeSubAgentMeta('s1', CWD, 'aaa111', {
        agentType: 'general-purpose', description: 'Investigar parser',
        toolUseId: 'toolu_A', spawnDepth: 1,
      });
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(2);
      expect(agents[1].agentId).toBe('aaa111');
      expect(agents[1].name).toBe('Investigar parser');
      expect(agents[1].status).toBe('completed');
    });

    it('propagates agentType, depth and parentAgentId from the meta', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_B', 'Explorar código', 'p1'),
      ]);
      writeSubAgent('s1', CWD, 'bbb222', 'p1', null);
      writeSubAgentMeta('s1', CWD, 'bbb222', {
        agentType: 'Explore', description: 'Explorar código',
        toolUseId: 'toolu_B', spawnDepth: 1,
      });
      const sub = parser.listForSession('s1', CWD)[1];
      expect(sub.agentType).toBe('Explore');
      expect(sub.depth).toBe(1);
      expect(sub.parentAgentId).toBe('s1');
      expect(sub.status).toBe('running');
    });

    it('falls back to prompt matching when the meta.json is corrupted', () => {
      const prompt = 'Auditar build';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUse('toolu_C', 'audit-build', prompt),
        agentResult('toolu_C', 'ccc333'),
      ]);
      writeSubAgent('s1', CWD, 'ccc333', prompt, null);
      const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
      fs.writeFileSync(path.join(dir, 'agent-ccc333.meta.json'), '{broken');
      const agents = parser.listForSession('s1', CWD);
      expect(agents).toHaveLength(2);
      expect(agents[1].name).toBe('audit-build');
      expect(agents[1].agentType).toBeUndefined();
    });

    it('excludes a meta-matched agent whose invocation was rejected', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_D', 'Rejeitado', 'p'),
        agentRejection('toolu_D'),
      ]);
      writeSubAgent('s1', CWD, 'ddd444', 'p', null);
      writeSubAgentMeta('s1', CWD, 'ddd444', { toolUseId: 'toolu_D', spawnDepth: 1 });
      expect(parser.listForSession('s1', CWD)).toHaveLength(1);
    });

    it('does not attach tree fields to legacy (prompt-matched) agents', () => {
      const prompt = 'Sessão antiga';
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUse('toolu_E', 'legacy', prompt),
        agentResult('toolu_E', 'eee555'),
      ]);
      writeSubAgent('s1', CWD, 'eee555', prompt, null);
      const sub = parser.listForSession('s1', CWD)[1];
      expect(sub.agentType).toBeUndefined();
      expect(sub.parentAgentId).toBeUndefined();
      expect(sub.depth).toBeUndefined();
    });

    it('parents a depth-2 agent to the sub-agent that dispatched it', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_P', 'Pai', 'p-pai'),
      ]);
      writeSubAgentWithDispatch('s1', CWD, 'pai111', 'p-pai',
        { toolUseId: 'toolu_F', description: 'Filho aninhado', childPrompt: 'p-filho' });
      writeSubAgentMeta('s1', CWD, 'pai111', { agentType: 'general-purpose', toolUseId: 'toolu_P', spawnDepth: 1 });
      writeSubAgent('s1', CWD, 'filho22', 'p-filho', null);
      writeSubAgentMeta('s1', CWD, 'filho22', { agentType: 'Explore', description: 'Filho aninhado', toolUseId: 'toolu_F', spawnDepth: 2 });

      const agents = parser.listForSession('s1', CWD);
      const filho = agents.find(a => a.agentId === 'filho22')!;
      expect(filho).toBeDefined();
      expect(filho.parentAgentId).toBe('pai111');
      expect(filho.name).toBe('Filho aninhado');
      expect(filho.depth).toBe(2);
      expect(filho.status).toBe('running');  // sem tool_result no transcript do pai
    });

    it('marks a depth-2 agent completed from the tool_result in the parent transcript', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_P', 'Pai', 'p-pai'),
      ]);
      writeSubAgentWithDispatch('s1', CWD, 'pai111', 'p-pai',
        { toolUseId: 'toolu_F', description: 'Filho', childPrompt: 'p-filho', completedAgentId: 'filho22' });
      writeSubAgentMeta('s1', CWD, 'pai111', { toolUseId: 'toolu_P', spawnDepth: 1 });
      writeSubAgent('s1', CWD, 'filho22', 'p-filho', null);
      writeSubAgentMeta('s1', CWD, 'filho22', { toolUseId: 'toolu_F', spawnDepth: 2 });

      const filho = parser.listForSession('s1', CWD).find(a => a.agentId === 'filho22')!;
      expect(filho.status).toBe('completed');
    });

    it('includes an orphan meta agent (toolUseId not found anywhere) without parent or status', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      ]);
      writeSubAgent('s1', CWD, 'orfao1', 'p-x', [
        { content: 'trabalho', activeForm: 'Trabalhando', status: 'completed' },
      ]);
      writeSubAgentMeta('s1', CWD, 'orfao1', { agentType: 'general-purpose', description: 'Sessão compactada', toolUseId: 'toolu_GONE', spawnDepth: 1 });

      const agents = parser.listForSession('s1', CWD);
      const orfao = agents.find(a => a.agentId === 'orfao1')!;
      expect(orfao).toBeDefined();
      expect(orfao.name).toBe('Sessão compactada');
      expect(orfao.parentAgentId).toBeUndefined();
      expect(orfao.status).toBeUndefined();
      expect(orfao.todos).toHaveLength(1);
    });
  });

  it('listSessionDetail devolve as perguntas pendentes do main', () => {
    writeTranscript('s1', CWD, [
      { isSidechain: false, message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 't1', input: { questions: [{ question: 'Q', header: 'H' }] } }] } },
    ]);
    expect(parser.listSessionDetail('s1', CWD).pendingQuestions).toEqual([
      { kind: 'question', header: 'H', text: 'Q', line: 0 },
    ]);
  });

  it('does not emit duplicate sub-agent agentIds when prompts collide', () => {
    writeTranscript('s1', CWD, [
      todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
      agentToolUse('t1', 'dup', 'same prompt'),
      agentResult('t1', 'aaa'),
      agentToolUse('t2', 'dup', 'same prompt'),
      agentResult('t2', 'bbb'),
    ]);
    writeSubAgent('s1', CWD, 'aaa', 'same prompt', null);
    writeSubAgent('s1', CWD, 'bbb', 'same prompt', null);
    const agents = parser.listForSession('s1', CWD);
    const ids = agents.map(a => a.agentId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  describe('background sub-agents (R6)', () => {
    const T = (min: number) => new Date(Date.parse('2026-10-01T10:00:00Z') + min * 60_000).toISOString();

    // Formatos reais (Claude Code 2.1.28x), medidos no disco em 2026-10-04.
    function asyncLaunchResult(toolUseId: string, agentId: string, timestamp: string): object {
      return {
        type: 'user', timestamp,
        toolUseResult: { isAsync: true, status: 'async_launched', agentId, description: 'bg', resolvedModel: 'claude-sonnet-5' },
        message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text',
          text: `Async agent launched successfully.\nagentId: ${agentId} (internal ID - do not mention to user.)` }] }] },
      };
    }

    function taskNotification(agentId: string, toolUseId: string, timestamp: string, status = 'completed'): object {
      return {
        type: 'user', timestamp,
        message: { role: 'user', content: `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "bg" finished</summary>\n</task-notification>` },
      };
    }

    function sendMessageToolUse(toolUseId: string, to: string): object {
      return { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SendMessage', id: toolUseId, input: { to, message: 'mais uma rodada' } }] } };
    }

    function resumeResult(toolUseId: string, agentId: string, timestamp: string): object {
      const payload = { success: true, message: `Resuming agent ${agentId.slice(0, 7)}`, resumedAgentId: agentId };
      return {
        type: 'user', timestamp, toolUseResult: payload,
        message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: JSON.stringify(payload) }] }] },
      };
    }

    function writeSubAgentLines(agentId: string, lines: object[]): void {
      const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n'));
    }

    function writeBackgroundSession(extra: object[] = []): void {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_BG', 'Revisar em background', 'p-bg'),
        asyncLaunchResult('toolu_BG', 'bg0001', T(0)),
        ...extra,
      ]);
      writeSubAgent('s1', CWD, 'bg0001', 'p-bg', null);
      writeSubAgentMeta('s1', CWD, 'bg0001', { agentType: 'general-purpose', description: 'Revisar em background', toolUseId: 'toolu_BG', spawnDepth: 1 });
    }

    const agentOf = (agentId: string, alive?: boolean) =>
      parser.listSessionDetail('s1', CWD, alive === undefined ? undefined : { alive }).agents.find(a => a.agentId === agentId)!;

    it('live session: an async agent without a notification is running', () => {
      writeBackgroundSession();
      expect(agentOf('bg0001', true).status).toBe('running');
    });

    it('live session: an async agent with a completion notification is completed', () => {
      writeBackgroundSession([taskNotification('bg0001', 'toolu_BG', T(8))]);
      expect(agentOf('bg0001', true).status).toBe('completed');
    });

    it('dead session, or no liveness info: an async agent without a notification is completed', () => {
      writeBackgroundSession();
      expect(agentOf('bg0001', false).status).toBe('completed');
      expect(agentOf('bg0001').status).toBe('completed');
      expect(parser.listForSession('s1', CWD).find(a => a.agentId === 'bg0001')!.status).toBe('completed');
    });

    it('a resume by SendMessage after the notification makes it running; a new notification stops it', () => {
      const resumed = [
        taskNotification('bg0001', 'toolu_BG', T(8)),
        sendMessageToolUse('toolu_SM', 'bg0001'),
        resumeResult('toolu_SM', 'bg0001', T(20)),
      ];
      writeBackgroundSession(resumed);
      expect(agentOf('bg0001', true).status).toBe('running');
      writeBackgroundSession([...resumed, taskNotification('bg0001', 'toolu_SM', T(31))]);
      expect(agentOf('bg0001', true).status).toBe('completed');
    });

    it('foreground without a tool_result stays running even when the session is not alive', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_FG', 'Em foreground', 'p-fg'),
      ]);
      writeSubAgent('s1', CWD, 'fg0001', 'p-fg', null);
      writeSubAgentMeta('s1', CWD, 'fg0001', { toolUseId: 'toolu_FG', spawnDepth: 1 });
      expect(agentOf('fg0001', false).status).toBe('running');
    });

    it('a finished foreground agent resumed by SendMessage is running while the session lives', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_FG', 'Em foreground', 'p-fg'),
        agentResult('toolu_FG', 'fg0001'),
        sendMessageToolUse('toolu_SM', 'fg0001'),
        resumeResult('toolu_SM', 'fg0001', T(5)),
      ]);
      writeSubAgent('s1', CWD, 'fg0001', 'p-fg', null);
      writeSubAgentMeta('s1', CWD, 'fg0001', { toolUseId: 'toolu_FG', spawnDepth: 1 });
      expect(agentOf('fg0001', true).status).toBe('running');
      expect(agentOf('fg0001', false).status).toBe('completed');
    });

    // Revisão final, Critical 1: sessão retomada = mesmo sessionId, processo novo.
    // O que o processo anterior lançou morreu com ele.
    const liveSince = (agentId: string, aliveSince: number) =>
      parser.listSessionDetail('s1', CWD, { alive: true, aliveSince }).agents.find(a => a.agentId === agentId)!.status;

    it('a resumed session (new process) does not resurrect agents launched by the previous process', () => {
      writeBackgroundSession();                                   // lançado em T(0)
      expect(liveSince('bg0001', Date.parse(T(10)))).toBe('completed'); // processo atual começou depois
      expect(liveSince('bg0001', Date.parse(T(-5)))).toBe('running');   // processo atual já vivia no lançamento
    });

    it('a resume by SendMessage in the current process makes an old agent running again', () => {
      writeBackgroundSession([
        taskNotification('bg0001', 'toolu_BG', T(8)),
        sendMessageToolUse('toolu_SM', 'bg0001'),
        resumeResult('toolu_SM', 'bg0001', T(20)),
      ]);
      expect(liveSince('bg0001', Date.parse(T(15)))).toBe('running');
    });

    // R6, achado 3: o agente que parou esperando o próprio shell acorda depois. Dos
    // 58 despertares medidos em 2026-11-02, 54 vieram em até 30 min; 9 agentes nunca
    // acordaram, e sem limite ficariam "rodando" até a sessão acabar.
    describe('agent waiting on its own background work', () => {
      const waitingNotification = (timestamp: string): object => ({
        type: 'user', timestamp,
        message: { role: 'user', content: '<task-notification>\n<task-id>bg0001</task-id>\n<tool-use-id>toolu_BG</tool-use-id>\n<status>completed</status>\n<summary>Agent "bg" is waiting on its own background work</summary>\n<note>This agent stopped with background work of its own still running.</note>\n<result>interim</result>\n</task-notification>' },
      });

      // Sessão com o aviso em T(8), o transcript do agente parado em `lastActivityMin`
      // e o relógio em `nowMin`.
      function setup(lastActivityMin: number, nowMin: number, extra: object[] = []): void {
        writeBackgroundSession([waitingNotification(T(8)), ...extra]);
        const file = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents', 'agent-bg0001.jsonl');
        const mtime = new Date(Date.parse(T(lastActivityMin)));
        fs.utimesSync(file, mtime, mtime);
        vi.setSystemTime(Date.parse(T(nowMin)));
      }

      beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
      afterEach(() => { vi.useRealTimers(); });

      it('is running right after the warning', () => {
        setup(8, 10);
        expect(agentOf('bg0001', true).status).toBe('running');
      });

      it('is still running 29 min after the warning', () => {
        setup(8, 37);
        expect(agentOf('bg0001', true).status).toBe('running');
      });

      it('is completed after 31 min of silence, so it does not run forever', () => {
        setup(8, 39);
        expect(agentOf('bg0001', true).status).toBe('completed');
      });

      it('the silence counts from the last activity of the agent, not from the warning', () => {
        setup(100, 120);
        expect(agentOf('bg0001', true).status).toBe('running');
      });

      it('a warning delivered long after the agent went quiet starts the count at the warning', () => {
        setup(-25, 10);
        expect(agentOf('bg0001', true).status).toBe('running');
      });

      it('an agent past the limit that wakes up runs again', () => {
        setup(8, 100);
        expect(agentOf('bg0001', true).status).toBe('completed');
        const file = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents', 'agent-bg0001.jsonl');
        const woke = new Date(Date.parse(T(99)));
        fs.utimesSync(file, woke, woke);
        expect(agentOf('bg0001', true).status).toBe('running');
      });

      it('is completed when the final notification arrives', () => {
        setup(8, 10, [taskNotification('bg0001', 'toolu_BG', T(9))]);
        expect(agentOf('bg0001', true).status).toBe('completed');
      });

      it('is completed in a dead session', () => {
        setup(8, 10);
        expect(agentOf('bg0001', false).status).toBe('completed');
      });

      it('a warning from a previous process does not count in a resumed session', () => {
        setup(8, 10);
        expect(parser.listSessionDetail('s1', CWD, { alive: true, aliveSince: Date.parse(T(9)) }).agents
          .find(a => a.agentId === 'bg0001')!.status).toBe('completed');
      });

      it('the bridge stop written with the warning does not complete the agent', () => {
        setup(8, 10);
        const bridgeStop = new Map<string, LifecycleEntry>([['bg0001', { state: 'stopped', at: Date.parse(T(8)) + 1800 }]]);
        expect(parser.listSessionDetail('s1', CWD, { alive: true, extraLifecycle: bridgeStop }).agents
          .find(a => a.agentId === 'bg0001')!.status).toBe('running');
      });

      it('exactly 30 min of silence ends the wait', () => {
        setup(8, 38);
        expect(agentOf('bg0001', true).status).toBe('completed');
      });

      it('a waiting agent carries the time of the warning', () => {
        setup(8, 20);
        expect(agentOf('bg0001', true).waitingSince).toBe(Date.parse(T(8)));
      });

      it('an agent that wrote after the warning is no longer waiting', () => {
        setup(12, 20);
        const agent = agentOf('bg0001', true);
        expect(agent.status).toBe('running');
        expect(agent.waitingSince).toBeUndefined();
      });

      it('a completed agent is not waiting', () => {
        setup(8, 10, [taskNotification('bg0001', 'toolu_BG', T(9))]);
        expect(agentOf('bg0001', true).waitingSince).toBeUndefined();
      });
    });

    it('a running agent without a warning is not waiting', () => {
      writeBackgroundSession();
      expect(agentOf('bg0001', true).waitingSince).toBeUndefined();
    });

    // Ponte de dados (item 25): os agentes do arquivo do mod entram no mergeLifecycles.
    const withBridge = (agentId: string, extra: Map<string, LifecycleEntry>) =>
      parser.listSessionDetail('s1', CWD, { alive: true, extraLifecycle: extra }).agents.find(a => a.agentId === agentId)!.status;

    it('a stop recorded by the bridge after the launch completes the agent', () => {
      writeBackgroundSession();   // lançado em T(0), sem notificação no transcript
      expect(withBridge('bg0001', new Map<string, LifecycleEntry>([['bg0001', { state: 'stopped', at: Date.parse(T(3)) }]])))
        .toBe('completed');
    });

    it('a resume in the transcript after the bridge stop keeps the agent running', () => {
      writeBackgroundSession([
        taskNotification('bg0001', 'toolu_BG', T(8)),
        sendMessageToolUse('toolu_SM', 'bg0001'),
        resumeResult('toolu_SM', 'bg0001', T(20)),
      ]);
      expect(withBridge('bg0001', new Map<string, LifecycleEntry>([['bg0001', { state: 'stopped', at: Date.parse(T(8)) }]])))
        .toBe('running');
    });

    function writeParentLaunchingGrandchild(extraInParent: object[] = []): void {
      writeSubAgentLines('pai0001', [
        { type: 'user', isSidechain: true, agentId: 'pai0001', message: { role: 'user', content: 'p-pai' } },
        { type: 'assistant', isSidechain: true, agentId: 'pai0001',
          message: { content: [{ type: 'tool_use', name: 'Agent', id: 'toolu_N', input: { description: 'Neto', prompt: 'p-neto', run_in_background: true } }] } },
        // transcript de sub-agent: sem toolUseResult, só o texto
        { type: 'user', isSidechain: true, agentId: 'pai0001', timestamp: T(1),
          message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_N', content: [{ type: 'text',
            text: 'Async agent launched successfully.\nagentId: neto0001 (internal ID - do not mention to user.)' }] }] } },
        ...extraInParent,
      ]);
      writeSubAgentMeta('s1', CWD, 'pai0001', { toolUseId: 'toolu_P', spawnDepth: 1 });
      writeSubAgent('s1', CWD, 'neto0001', 'p-neto', null);
      writeSubAgentMeta('s1', CWD, 'neto0001', { description: 'Neto', toolUseId: 'toolu_N', spawnDepth: 2 });
    }

    it('nested: a grandchild launched in background by a sub-agent is running while the session lives', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_P', 'Pai', 'p-pai'),
      ]);
      writeParentLaunchingGrandchild();
      expect(agentOf('neto0001', true).status).toBe('running');
      expect(agentOf('neto0001', true).parentAgentId).toBe('pai0001');
      expect(agentOf('neto0001', false).status).toBe('completed');
    });

    // Review Focus 4
    it('a resume recorded in the main for a grandchild stopped in its parent transcript wins by timestamp', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUseDesc('toolu_P', 'Pai', 'p-pai'),
        sendMessageToolUse('toolu_SM', 'neto0001'),
        resumeResult('toolu_SM', 'neto0001', T(10)),
      ]);
      writeParentLaunchingGrandchild([
        { type: 'user', isSidechain: true, agentId: 'pai0001', timestamp: T(5),
          message: { role: 'user', content: '<task-notification>\n<task-id>neto0001</task-id>\n<tool-use-id>toolu_N</tool-use-id>\n<status>completed</status>\n</task-notification>' } },
      ]);
      expect(agentOf('neto0001', true).status).toBe('running');
    });

    it('legacy prompt matching (no meta.json) also follows the lifecycle', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        agentToolUse('toolu_L', 'legacy-bg', 'p-legacy'),
        asyncLaunchResult('toolu_L', 'lg0001', T(0)),
      ]);
      writeSubAgent('s1', CWD, 'lg0001', 'p-legacy', null);
      expect(agentOf('lg0001', true).status).toBe('running');
      expect(agentOf('lg0001', false).status).toBe('completed');
    });

    // 0.30, item 23: formatos medidos no disco em 2026-12-22 (Claude Code 2.1.35x).
    describe('background shells', () => {
      const bashBg = (toolUseId: string, description: string, sidechain = false): object => ({
        type: 'assistant', ...(sidechain ? { isSidechain: true } : {}),
        message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'npm run x', description, run_in_background: true } }] },
      });
      const shellText = (id: string, out: string) =>
        `Command running in background with ID: ${id}. Output is being written to: ${out}. You will be notified when it completes.`;
      const shellStarted = (toolUseId: string, id: string, timestamp: string, out = path.join(claudeDir, 'tasks', `${id}.output`)): object => ({
        type: 'user', timestamp,
        toolUseResult: { stdout: '', stderr: '', backgroundTaskId: id, backgroundOutputPath: out },
        message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: shellText(id, out) }] },
      });
      const shellStartedTextOnly = (toolUseId: string, id: string, timestamp: string): object => ({
        type: 'user', isSidechain: true, timestamp,
        message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: shellText(id, path.join(claudeDir, 'tasks', `${id}.output`)) }] },
      });
      const shellEnded = (id: string, timestamp: string): object => ({
        type: 'user', timestamp,
        message: { content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>` },
      });
      const detail = (opts: { alive?: boolean; aliveSince?: number }) => parser.listSessionDetail('s1', CWD, opts).agents;

      it('a main shell runs while the session lives, with the time of its last output', () => {
        const out = path.join(claudeDir, 'tasks', 'bmain01.output');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, 'linha\n');
        const outputAt = fs.statSync(out).mtimeMs;
        writeTranscript('s1', CWD, [
          todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
          bashBg('toolu_SH', 'Roda o build'),
          shellStarted('toolu_SH', 'bmain01', T(0), out),
        ]);
        const main = detail({ alive: true }).find(a => a.isMain)!;
        expect(main.shells).toEqual([{ id: 'bmain01', label: 'Roda o build', startedAt: Date.parse(T(0)), outputAt }]);
        expect(detail({ alive: false }).find(a => a.isMain)!.shells).toBeUndefined();
        expect(detail({}).find(a => a.isMain)!.shells).toBeUndefined();
      });

      it('a finished main shell is gone; one launched before the current process does not count', () => {
        writeTranscript('s1', CWD, [
          todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
          bashBg('toolu_A', 'Antigo'), shellStarted('toolu_A', 'bold01', T(0)),
          bashBg('toolu_B', 'Terminou'), shellStarted('toolu_B', 'bdone01', T(1)), shellEnded('bdone01', T(2)),
          bashBg('toolu_C', 'Novo'), shellStarted('toolu_C', 'bnew01', T(10)),
        ]);
        const main = detail({ alive: true, aliveSince: Date.parse(T(5)) }).find(a => a.isMain)!;
        expect(main.shells?.map(s => s.id)).toEqual(['bnew01']);
        // Sem arquivo de saída, sem outputAt.
        expect(main.shells?.[0].outputAt).toBeUndefined();
      });

      it('a main without a list still gets a card while it has shells running', () => {
        writeTranscript('s1', CWD, [bashBg('toolu_SH', 'Servidor de dev'), shellStarted('toolu_SH', 'bdev01', T(0))]);
        const agents = detail({ alive: true });
        expect(agents).toHaveLength(1);
        expect(agents[0]).toMatchObject({ isMain: true, todos: [], shells: [{ id: 'bdev01', label: 'Servidor de dev' }] });
        expect(detail({ alive: false })).toEqual([]);
      });

      it('a sub-agent shell runs only while the sub-agent runs (#83627)', () => {
        const subLines = [
          { type: 'user', isSidechain: true, message: { role: 'user', content: 'p-bg' } },
          bashBg('toolu_SUB', 'Build do plugin', true),
          shellStartedTextOnly('toolu_SUB', 'bsub01', T(1)),
        ];
        writeBackgroundSession();
        writeSubAgentLines('bg0001', subLines);
        expect(agentOf('bg0001', true).shells?.map(s => [s.id, s.label])).toEqual([['bsub01', 'Build do plugin']]);
        // O sub-agent terminou sem a notificação do shell: o shell morreu com ele.
        writeBackgroundSession([taskNotification('bg0001', 'toolu_BG', T(8))]);
        writeSubAgentLines('bg0001', subLines);
        const done = agentOf('bg0001', true);
        expect(done.status).toBe('completed');
        expect(done.shells).toBeUndefined();
      });
    });
  });

  // Formatos medidos no disco em 2026-12-06 (CLI 2.1.330 a 2.1.33x), spec
  // docs/superpowers/specs/2026-12-06-agentes-de-workflow-e-modelo-desconhecido-design.md.
  describe('Workflow runs', () => {
    const RUN = 'wf_721693ca-83e';
    const TASK = 'wmxu3poty';
    const FAROL = 'aff583c71949ce23e';
    const TREM = '0b1c2d3e4f5a6b7c8'; // ordena antes de FAROL: a ordem tem de vir do journal
    const LAUNCH_TS = '2026-12-06T10:00:00Z';

    interface WorkflowAgentFixture { agentId: string; meta?: object; lines?: object[] }

    // Grava a run nos formatos medidos: agentes (transcript + meta) e journal em
    // subagents/workflows/<runId>/; o arquivo do fim e o script em <sessão>/workflows/.
    // Linhas do journal em string entram cruas (para linha quebrada).
    function writeWorkflowRun(
      sessionId: string,
      cwd: string,
      runId: string,
      opts: { agents: WorkflowAgentFixture[]; journal?: (object | string)[]; runFile?: object; scriptName?: string },
    ): string {
      const sessionDir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(cwd), sessionId);
      const runDir = path.join(sessionDir, 'subagents', 'workflows', runId);
      fs.mkdirSync(runDir, { recursive: true });
      for (const a of opts.agents) {
        const lines = a.lines ?? [
          { type: 'user', isSidechain: true, agentId: a.agentId, message: { role: 'user', content: `p-${a.agentId}` } },
        ];
        fs.writeFileSync(path.join(runDir, `agent-${a.agentId}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n'));
        if (a.meta) fs.writeFileSync(path.join(runDir, `agent-${a.agentId}.meta.json`), JSON.stringify(a.meta));
      }
      if (opts.journal) {
        fs.writeFileSync(path.join(runDir, 'journal.jsonl'),
          opts.journal.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
      }
      if (opts.runFile) {
        fs.mkdirSync(path.join(sessionDir, 'workflows'), { recursive: true });
        fs.writeFileSync(path.join(sessionDir, 'workflows', `${runId}.json`), JSON.stringify(opts.runFile));
      }
      if (opts.scriptName) {
        const scripts = path.join(sessionDir, 'workflows', 'scripts');
        fs.mkdirSync(scripts, { recursive: true });
        fs.writeFileSync(path.join(scripts, `${opts.scriptName}-${runId}.js`), 'export default async () => {}');
      }
      return runDir;
    }

    const workflowMeta = (description: string, workflowPhase = 'Escrever'): object => ({
      agentType: 'workflow-subagent', isBuiltIn: true, description, workflowPhase,
      spawnDepth: 1, model: 'claude-haiku-5-5', inWorkflowRun: true,
    });
    const started = (agentId: string, label: string, phase = 'Escrever'): object =>
      ({ type: 'started', key: `v2:${label}`, agentId, label, phase });
    const resultLine = (agentId: string): object =>
      ({ type: 'result', key: `v2:${agentId}`, agentId, result: 'texto longo do retorno do agente '.repeat(20) });

    const workflowToolUse = (toolUseId: string): object => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Workflow', input: { script: 'export default async () => {}' } }] },
    });
    const workflowLaunched = (toolUseId: string, timestamp = LAUNCH_TS): object => ({
      type: 'user', timestamp,
      toolUseResult: { status: 'async_launched', taskId: TASK, taskType: 'local_workflow', workflowName: 'recon-duas-fases', runId: RUN },
      message: { content: [{ tool_use_id: toolUseId, type: 'tool_result', content: `Workflow launched in background. Task ID: ${TASK}` }] },
    });
    const workflowRefused = (toolUseId: string): object => ({
      type: 'user', timestamp: LAUNCH_TS,
      toolUseResult: 'Error: Review dynamic workflow before running',
      message: { content: [{ tool_use_id: toolUseId, type: 'tool_result', is_error: true, content: 'Error: Review dynamic workflow before running' }] },
    });
    const workflowNotification = (timestamp: string): object => ({
      type: 'user', timestamp,
      message: { role: 'user', content: `<task-notification>\n<task-id>${TASK}</task-id>\n<tool-use-id>toolu_W1</tool-use-id>\n<status>completed</status>\n<summary>Workflow "recon-duas-fases" finished</summary>\n</task-notification>` },
    });
    const RUN_FILE = {
      runId: RUN, taskId: TASK, workflowName: 'recon-duas-fases', status: 'completed',
      phases: [{ title: 'Escrever' }, { title: 'Resumir' }],
    };

    function writeMain(extra: object[] = []): void {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'main', activeForm: 'Main', status: 'in_progress' }]),
        ...extra,
      ]);
    }

    // Disparo no main e a run no meio: farol e trem começaram, trem já terminou.
    function writeRunningRun(opts: { mainExtra?: object[]; launchTs?: string; runFile?: object } = {}): string {
      writeMain([workflowToolUse('toolu_W1'), workflowLaunched('toolu_W1', opts.launchTs), ...(opts.mainExtra ?? [])]);
      return writeWorkflowRun('s1', CWD, RUN, {
        agents: [
          { agentId: FAROL, meta: workflowMeta('farol') },
          { agentId: TREM, meta: workflowMeta('trem') },
        ],
        journal: [{ type: 'launched' }, started(FAROL, 'farol'), started(TREM, 'trem'), resultLine(TREM)],
        ...(opts.runFile ? { runFile: opts.runFile } : {}),
      });
    }

    const list = (opts: { alive?: boolean; aliveSince?: number } = { alive: true }) =>
      parser.listSessionDetail('s1', CWD, opts).agents;
    const byId = (agents: ReturnType<typeof list>, id: string) => agents.find(a => a.agentId === id);

    it('shows a running run with its agents under the main', () => {
      writeRunningRun();
      const agents = list();
      const node = byId(agents, RUN)!;
      expect(node).toBeDefined();
      expect(node.name).toBe('recon-duas-fases');
      expect(node.agentType).toBe('workflow');
      expect(node.isMain).toBe(false);
      expect(node.todos).toEqual([]);
      expect(node.parentAgentId).toBe('s1');
      expect(node.status).toBe('running');
      expect(node.workflow).toEqual({ phase: 'Escrever', done: 1, total: 2 });

      const farol = byId(agents, FAROL)!;
      const trem = byId(agents, TREM)!;
      expect(farol.status).toBe('running');
      expect(trem.status).toBe('completed');
      for (const a of [farol, trem]) {
        expect(a.parentAgentId).toBe(RUN);
        expect(a.workflowPhase).toBe('Escrever');
        expect(a.agentType).toBe('workflow-subagent');
        expect(a.depth).toBe(1);
      }
      expect(farol.name).toBe('farol');
      expect(trem.name).toBe('trem');
      expect(agents.indexOf(farol)).toBeLessThan(agents.indexOf(trem));
      expect(agents.indexOf(node)).toBeLessThan(agents.indexOf(farol));
    });

    it('marks the run completed when the run file exists', () => {
      writeRunningRun({ runFile: RUN_FILE });
      const agents = list();
      const node = byId(agents, RUN)!;
      expect(node.status).toBe('completed');
      expect(node.workflow?.phase).toBe('Resumir');
      expect(byId(agents, FAROL)!.status).toBe('completed');
    });

    it('marks the run completed on the task notification', () => {
      writeRunningRun({ mainExtra: [workflowNotification('2026-12-06T10:05:00Z')] });
      const agents = list();
      expect(byId(agents, RUN)!.status).toBe('completed');
      expect(byId(agents, FAROL)!.status).toBe('completed');
    });

    // Review Focus 1
    it('dead session: run and agents completed', () => {
      writeRunningRun();
      const agents = list({ alive: false });
      expect(byId(agents, RUN)!.status).toBe('completed');
      expect(byId(agents, FAROL)!.status).toBe('completed');
      expect(byId(agents, TREM)!.status).toBe('completed');
    });

    // Review Focus 4
    it('run launched before aliveSince is completed', () => {
      writeRunningRun({ launchTs: '2026-12-06T10:00:00Z' });
      const before = list({ alive: true, aliveSince: Date.parse('2026-12-06T11:00:00Z') });
      expect(byId(before, RUN)!.status).toBe('completed');
      expect(byId(before, FAROL)!.status).toBe('completed');
      const after = list({ alive: true, aliveSince: Date.parse('2026-12-06T09:00:00Z') });
      expect(byId(after, RUN)!.status).toBe('running');
    });

    // Review Focus 3
    it('orphan run folder hangs under main with the script name', () => {
      writeMain();
      writeWorkflowRun('s1', CWD, RUN, {
        agents: [{ agentId: FAROL, meta: workflowMeta('farol') }],
        journal: [{ type: 'launched' }, started(FAROL, 'farol')],
        scriptName: 'recon-duas-fases',
      });
      const node = byId(list(), RUN)!;
      expect(node.name).toBe('recon-duas-fases');
      expect(node.parentAgentId).toBeUndefined();
    });

    // Run órfã de um processo anterior: a do processo vivo grava o `launched` no
    // journal ao começar, então tem mtime >= aliveSince.
    it('orphan run older than aliveSince is completed', () => {
      writeMain();
      const runDir = writeWorkflowRun('s1', CWD, RUN, {
        agents: [{ agentId: FAROL, meta: workflowMeta('farol') }],
        journal: [{ type: 'launched' }, started(FAROL, 'farol')],
      });
      const now = Date.now();
      const aliveSince = now - 10 * 60_000;
      expect(byId(list({ alive: true, aliveSince }), RUN)!.status).toBe('running');
      const t = new Date(now - 20 * 60_000); // antes do aliveSince, mas sem passar do silêncio
      for (const f of fs.readdirSync(runDir)) fs.utimesSync(path.join(runDir, f), t, t);
      const agents = list({ alive: true, aliveSince });
      expect(byId(agents, RUN)!.status).toBe('completed');
      expect(byId(agents, FAROL)!.status).toBe('completed');
    });

    it('a run launched by a sub-agent hangs under it (text-only tool_result)', () => {
      writeMain([agentToolUseDesc('toolu_P', 'Pai', 'p-pai')]);
      const subDir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
      const lines = [
        { type: 'user', isSidechain: true, agentId: 'pai0001', message: { role: 'user', content: 'p-pai' } },
        { type: 'assistant', isSidechain: true, agentId: 'pai0001', ...workflowToolUse('toolu_W1') },
        // transcript de sub-agent: sem toolUseResult, só o texto
        { type: 'user', isSidechain: true, agentId: 'pai0001', timestamp: LAUNCH_TS,
          message: { content: [{ tool_use_id: 'toolu_W1', type: 'tool_result', content: [{ type: 'text',
            text: `Workflow launched in background. Task ID: ${TASK}\nTranscript dir: ${path.join(subDir, 'workflows', RUN)}\n` }] }] } },
      ];
      writeWorkflowRun('s1', CWD, RUN, {
        agents: [{ agentId: FAROL, meta: workflowMeta('farol') }],
        journal: [{ type: 'launched' }, started(FAROL, 'farol')],
      });
      fs.writeFileSync(path.join(subDir, 'agent-pai0001.jsonl'), lines.map(l => JSON.stringify(l)).join('\n'));
      writeSubAgentMeta('s1', CWD, 'pai0001', { description: 'Pai', toolUseId: 'toolu_P', spawnDepth: 1 });

      const node = byId(list(), RUN)!;
      expect(node.parentAgentId).toBe('pai0001');
      // a regra do aliveSince passa a valer pelo disparo
      expect(byId(list({ alive: true, aliveSince: Date.parse('2026-12-06T11:00:00Z') }), RUN)!.status).toBe('completed');
    });

    // Review Focus 2
    it('tolerates a missing journal and a broken line', () => {
      writeMain();
      writeWorkflowRun('s1', CWD, RUN, { agents: [{ agentId: FAROL, meta: workflowMeta('farol') }] });
      const noJournal = list();
      expect(byId(noJournal, FAROL)!.name).toBe('farol');
      expect(byId(noJournal, RUN)!.workflow).toEqual({ done: 0, total: 1 });

      const other = 'wf_0000aaaa-111';
      writeWorkflowRun('s1', CWD, other, {
        agents: [{ agentId: 'c0ffee0000000001' }], // sem meta: nome e fase vêm do journal
        journal: [{ type: 'launched' }, '{oops', started('c0ffee0000000001', 'sem-meta', 'Resumir')],
      });
      let agents: ReturnType<typeof list> = [];
      expect(() => { agents = list(); }).not.toThrow();
      const semMeta = byId(agents, 'c0ffee0000000001')!;
      expect(semMeta.name).toBe('sem-meta');
      expect(semMeta.workflowPhase).toBe('Resumir');
      expect(semMeta.parentAgentId).toBe(other);
      expect(byId(agents, other)!.name).toBe(other);
    });

    it('same agentId in subagents and workflow folder appears once', () => {
      writeMain([agentToolUseDesc('toolu_A', 'Investigar', 'p-a'), agentResult('toolu_A', FAROL)]);
      writeSubAgent('s1', CWD, FAROL, 'p-a', null);
      writeSubAgentMeta('s1', CWD, FAROL, { agentType: 'general-purpose', description: 'Investigar', toolUseId: 'toolu_A', spawnDepth: 1 });
      writeWorkflowRun('s1', CWD, RUN, {
        agents: [{ agentId: FAROL, meta: workflowMeta('farol') }],
        journal: [started(FAROL, 'farol')],
      });
      const agents = list();
      const copies = agents.filter(a => a.agentId === FAROL);
      expect(copies).toHaveLength(1);
      expect(copies[0].parentAgentId).toBe('s1');
      expect(copies[0].name).toBe('Investigar');
    });

    it('refused Workflow dispatch adds nothing', () => {
      writeMain([workflowToolUse('toolu_W1'), workflowRefused('toolu_W1')]);
      fs.mkdirSync(path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents'), { recursive: true });
      const agents = list();
      expect(agents.map(a => a.agentId)).toEqual(['s1']);
    });

    it('a run folder needs an agent file or a started line', () => {
      writeMain();
      writeWorkflowRun('s1', CWD, RUN, { agents: [], journal: [{ type: 'launched' }] });
      expect(list().map(a => a.agentId)).toEqual(['s1']);

      writeWorkflowRun('s1', CWD, RUN, { agents: [], journal: [{ type: 'launched' }, started(FAROL, 'farol')] });
      const agents = list();
      expect(agents.map(a => a.agentId)).toEqual(['s1', RUN]);
      expect(byId(agents, RUN)!.workflow).toEqual({ phase: 'Escrever', done: 0, total: 1 });
    });

    it('an Agent dispatched by a workflow agent hangs under it', () => {
      writeMain([workflowToolUse('toolu_W1'), workflowLaunched('toolu_W1')]);
      writeWorkflowRun('s1', CWD, RUN, {
        agents: [{
          agentId: FAROL, meta: workflowMeta('farol'),
          lines: [
            { type: 'user', isSidechain: true, agentId: FAROL, message: { role: 'user', content: 'p-farol' } },
            { type: 'assistant', isSidechain: true, agentId: FAROL,
              message: { content: [{ type: 'tool_use', name: 'Agent', id: 'toolu_N', input: { description: 'Neto', prompt: 'p-neto' } }] } },
          ],
        }],
        journal: [started(FAROL, 'farol')],
      });
      writeSubAgent('s1', CWD, 'neto0001', 'p-neto', null);
      writeSubAgentMeta('s1', CWD, 'neto0001', { description: 'Neto', toolUseId: 'toolu_N', spawnDepth: 2 });
      const neto = byId(list(), 'neto0001')!;
      expect(neto.parentAgentId).toBe(FAROL);
      expect(neto.status).toBe('running');
    });

    it('a result for an unknown agentId does not make done exceed total', () => {
      writeMain();
      writeWorkflowRun('s1', CWD, RUN, {
        agents: [],
        journal: [{ type: 'launched' }, '{oops', started(FAROL, 'farol'), resultLine('ffffffffffffffff0')],
      });
      const wf = byId(list(), RUN)!.workflow!;
      expect(wf.done).toBeLessThanOrEqual(wf.total);
      expect(wf).toEqual({ phase: 'Escrever', done: 0, total: 1 });
    });

    it('a finished run whose agent has todos sorts with the sub-agents that have a list', () => {
      writeMain([agentToolUseDesc('toolu_A', 'Sem lista', 'p-a'), agentResult('toolu_A', 'sl000001')]);
      writeSubAgent('s1', CWD, 'sl000001', 'p-a', null);
      writeSubAgentMeta('s1', CWD, 'sl000001', { description: 'Sem lista', toolUseId: 'toolu_A', spawnDepth: 1 });
      const runDir = writeWorkflowRun('s1', CWD, RUN, {
        agents: [{
          agentId: FAROL, meta: workflowMeta('farol'),
          lines: [
            { type: 'user', isSidechain: true, agentId: FAROL, message: { role: 'user', content: 'p-farol' } },
            todoWriteEntry([{ content: 'x', activeForm: 'X', status: 'completed' }], { isSidechain: true }),
          ],
        }],
        journal: [started(FAROL, 'farol'), resultLine(FAROL)],
        runFile: RUN_FILE,
      });
      // A run é mais velha que o sub-agent sem lista: só o grupo a põe na frente.
      const old = new Date(Date.now() - 3_600_000);
      for (const f of fs.readdirSync(runDir)) fs.utimesSync(path.join(runDir, f), old, old);
      const agents = list({ alive: false });
      expect(byId(agents, FAROL)!.todos).toHaveLength(1);
      expect(byId(agents, RUN)!.status).toBe('completed');
      expect(agents.indexOf(byId(agents, RUN)!)).toBeLessThan(agents.indexOf(byId(agents, 'sl000001')!));
    });

    describe('silence', () => {
      beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
      afterEach(() => { vi.useRealTimers(); });

      it('silent run past 30 min is completed', () => {
        const now = Date.parse('2026-12-06T12:00:00Z');
        vi.setSystemTime(now);
        const runDir = writeRunningRun({ launchTs: '2026-12-06T11:00:00Z' });
        // O nó olha o maior mtime entre o journal e os agentes da run.
        const quietFor = (min: number): void => {
          const t = new Date(now - min * 60_000);
          for (const f of fs.readdirSync(runDir)) fs.utimesSync(path.join(runDir, f), t, t);
        };
        quietFor(20);
        expect(byId(list(), RUN)!.status).toBe('running');
        expect(byId(list(), RUN)!.updatedAt).toBe(now - 20 * 60_000);
        quietFor(31);
        const agents = list();
        expect(byId(agents, RUN)!.status).toBe('completed');
        expect(byId(agents, FAROL)!.status).toBe('completed');
      });
    });

    // Retomada (2.1.345): a mesma pasta e o mesmo journal; o wf_<id>.json da
    // rodada que falhou fica no disco com status failed até a rodada nova acabar.
    describe('resumed run', () => {
      const NOW = Date.parse('2026-12-06T12:00:00Z');
      const TASK2 = 'wkrmlprqr';
      const at = (iso: string): Date => new Date(Date.parse(iso));
      beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
      afterEach(() => { vi.useRealTimers(); });

      const failedNotification = (taskId: string, timestamp: string): object => ({
        type: 'user', timestamp,
        message: { role: 'user', content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>failed</status>\n<summary>Workflow "recon-duas-fases" failed</summary>\n</task-notification>` },
      });
      const resumeLaunched = (toolUseId: string, timestamp: string): object => ({
        type: 'user', timestamp,
        toolUseResult: { status: 'async_launched', taskId: TASK2, taskType: 'local_workflow', workflowName: 'recon-duas-fases', runId: RUN },
        message: { content: [{ tool_use_id: toolUseId, type: 'tool_result', content: `Workflow launched in background. Task ID: ${TASK2}` }] },
      });

      // Rodada 1: farol termina e a run falha às 11:02 (run file + notificação
      // failed). Rodada 2: trem começa; a pasta da run é gravada em `activity`.
      function writeResumed(opts: {
        runFileAt: string; activity: string; mainExtra?: object[]; runFileStatus?: string;
      }): void {
        writeMain([
          workflowToolUse('toolu_W1'), workflowLaunched('toolu_W1', '2026-12-06T11:00:00Z'),
          failedNotification(TASK, '2026-12-06T11:02:01Z'),
          ...(opts.mainExtra ?? []),
        ]);
        const runDir = writeWorkflowRun('s1', CWD, RUN, {
          agents: [
            { agentId: FAROL, meta: workflowMeta('farol') },
            { agentId: TREM, meta: workflowMeta('trem', 'Resumir') },
          ],
          journal: [{ type: 'launched' }, started(FAROL, 'farol'), resultLine(FAROL), started(TREM, 'trem', 'Resumir')],
          runFile: { ...RUN_FILE, status: opts.runFileStatus ?? 'failed' },
        });
        const runFile = path.join(path.dirname(path.dirname(path.dirname(runDir))), 'workflows', `${RUN}.json`);
        fs.utimesSync(runFile, at(opts.runFileAt), at(opts.runFileAt));
        for (const f of fs.readdirSync(runDir)) fs.utimesSync(path.join(runDir, f), at(opts.activity), at(opts.activity));
      }

      it('is running while the resume writes after the failed run file (TUI resume, no new dispatch)', () => {
        writeResumed({ runFileAt: '2026-12-06T11:02:00Z', activity: '2026-12-06T11:59:00Z' });
        const agents = list();
        expect(byId(agents, RUN)!.status).toBe('running');
        expect(byId(agents, TREM)!.status).toBe('running');
        expect(byId(agents, FAROL)!.status).toBe('completed');
      });

      it('is running when resumed by a new Workflow call (new taskId)', () => {
        writeResumed({
          runFileAt: '2026-12-06T11:02:00Z', activity: '2026-12-06T11:59:00Z',
          mainExtra: [workflowToolUse('toolu_W2'), resumeLaunched('toolu_W2', '2026-12-06T11:58:00Z')],
        });
        const agents = list();
        expect(byId(agents, RUN)!.status).toBe('running');
        expect(byId(agents, TREM)!.status).toBe('running');
      });

      it('is running after a restart when the resume writes after aliveSince', () => {
        writeResumed({ runFileAt: '2026-12-06T11:02:00Z', activity: '2026-12-06T11:59:00Z' });
        const agents = list({ alive: true, aliveSince: Date.parse('2026-12-06T11:30:00Z') });
        expect(byId(agents, RUN)!.status).toBe('running');
      });

      it('is completed when the resume notification arrives after the last write', () => {
        writeResumed({
          runFileAt: '2026-12-06T11:02:00Z', activity: '2026-12-06T11:59:00Z',
          mainExtra: [
            workflowToolUse('toolu_W2'), resumeLaunched('toolu_W2', '2026-12-06T11:58:00Z'),
            failedNotification(TASK2, '2026-12-06T11:59:30Z'),
          ],
        });
        expect(byId(list(), RUN)!.status).toBe('completed');
      });

      it('is completed once the run file is rewritten at the end of the resume', () => {
        writeResumed({ runFileAt: '2026-12-06T11:59:01Z', activity: '2026-12-06T11:59:00Z', runFileStatus: 'completed' });
        const agents = list();
        expect(byId(agents, RUN)!.status).toBe('completed');
        expect(byId(agents, TREM)!.status).toBe('completed');
      });

      // Medido nas 3 runs do disco: a pasta da run recebe escrita até ~80 ms
      // depois do run file numa run que terminou normalmente.
      it('a write a few ms after the run file is the normal end, not a resume', () => {
        writeResumed({ runFileAt: '2026-12-06T11:59:00.000Z', activity: '2026-12-06T11:59:00.080Z', runFileStatus: 'completed' });
        expect(byId(list(), RUN)!.status).toBe('completed');
      });

      it('a resumed run in a dead session is completed', () => {
        writeResumed({ runFileAt: '2026-12-06T11:02:00Z', activity: '2026-12-06T11:59:00Z' });
        expect(byId(list({ alive: false }), RUN)!.status).toBe('completed');
      });
    });
  });

  // R4: o mesmo parser guarda as linhas do principal, o resultado de cada
  // sub-agent e o título; o que ele mostra tem que acompanhar o disco.
  describe('cache across refreshes (R4)', () => {
    const mainFile = () => path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1.jsonl');
    const bump = (file: string, sec: number) => {
      const t = new Date(Date.now() + sec * 1000);
      fs.utimesSync(file, t, t);
    };

    it('follows a main transcript that grows line by line', () => {
      writeTranscript('s1', CWD, [todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }], { timestamp: '2026-12-21T10:00:00.000Z' })]);
      expect(parser.listForSession('s1', CWD)[0].todos.map(t => t.status)).toEqual(['pending']);
      fs.appendFileSync(mainFile(), '\n' + JSON.stringify(todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'completed' }], { timestamp: '2026-12-21T10:01:00.000Z' })) + '\n');
      const todo = parser.listForSession('s1', CWD)[0].todos[0];
      expect(todo.status).toBe('completed');
      expect(todo.sourceLine).toBe(1);
    });

    it('follows a main transcript that is rewritten shorter', () => {
      writeTranscript('s1', CWD, [
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'pending' }]),
        todoWriteEntry([{ content: 'a', activeForm: 'A', status: 'in_progress' }]),
      ]);
      parser.listForSession('s1', CWD);
      writeTranscript('s1', CWD, [todoWriteEntry([{ content: 'b', activeForm: 'B', status: 'pending' }])]);
      expect(parser.listForSession('s1', CWD)[0].todos.map(t => t.content)).toEqual(['b']);
    });

    it('a sub-agent that changes is read again, one that does not keeps its result', () => {
      writeTranscript('s1', CWD, [
        agentToolUse('tu-1', 'um', 'p-1'), agentResult('tu-1', 'aaa111'),
        agentToolUse('tu-2', 'dois', 'p-2'), agentResult('tu-2', 'bbb222'),
      ]);
      writeSubAgent('s1', CWD, 'aaa111', 'p-1', [{ content: 'x', activeForm: 'X', status: 'pending' }]);
      writeSubAgent('s1', CWD, 'bbb222', 'p-2', [{ content: 'y', activeForm: 'Y', status: 'pending' }]);
      parser.listForSession('s1', CWD);
      writeSubAgent('s1', CWD, 'bbb222', 'p-2', [{ content: 'y', activeForm: 'Y', status: 'completed' }]);
      const agents = parser.listForSession('s1', CWD);
      expect(agents.find(a => a.agentId === 'aaa111')!.todos[0].status).toBe('pending');
      expect(agents.find(a => a.agentId === 'bbb222')!.todos[0].status).toBe('completed');
    });

    it('a sub-agent rewritten with the same size is read again once its mtime moves', () => {
      writeTranscript('s1', CWD, [agentToolUse('tu-1', 'um', 'p-1'), agentResult('tu-1', 'aaa111')]);
      writeSubAgent('s1', CWD, 'aaa111', 'p-1', [{ content: 'x', activeForm: 'X', status: 'pending' }]);
      parser.listForSession('s1', CWD);
      writeSubAgent('s1', CWD, 'aaa111', 'p-1', [{ content: 'z', activeForm: 'Z', status: 'pending' }]);
      bump(path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents', 'agent-aaa111.jsonl'), 5);
      expect(parser.listForSession('s1', CWD).find(a => a.agentId === 'aaa111')!.todos[0].content).toBe('z');
    });

    it('a meta.json that appears after the transcript is picked up', () => {
      writeTranscript('s1', CWD, [agentToolUseDesc('toolu_X', 'Revisar', 'p-x')]);
      writeSubAgent('s1', CWD, 'ccc333', 'p-x', [{ content: 'x', activeForm: 'X', status: 'pending' }]);
      parser.listForSession('s1', CWD);
      writeSubAgentMeta('s1', CWD, 'ccc333', { agentType: 'Explore', toolUseId: 'toolu_X', spawnDepth: 1 });
      expect(parser.listForSession('s1', CWD).find(a => a.agentId === 'ccc333')!.agentType).toBe('Explore');
    });

    it('a sub-agent file that disappears leaves the tree', () => {
      writeTranscript('s1', CWD, [agentToolUse('tu-1', 'um', 'p-1'), agentResult('tu-1', 'aaa111')]);
      writeSubAgent('s1', CWD, 'aaa111', 'p-1', [{ content: 'x', activeForm: 'X', status: 'pending' }]);
      expect(parser.listForSession('s1', CWD).some(a => a.agentId === 'aaa111')).toBe(true);
      fs.unlinkSync(path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents', 'agent-aaa111.jsonl'));
      expect(parser.listForSession('s1', CWD).some(a => a.agentId === 'aaa111')).toBe(false);
    });

    it('the title follows new ai-title lines, the last one winning, the tail included', () => {
      writeTranscript('s1', CWD, [{ type: 'ai-title', aiTitle: 'Primeiro', sessionId: 's1' }]);
      expect(parser.readSessionTitle('s1', CWD)).toBe('Primeiro');
      fs.appendFileSync(mainFile(), '\n' + JSON.stringify({ type: 'ai-title', aiTitle: 'Segundo', sessionId: 's1' }) + '\n');
      expect(parser.readSessionTitle('s1', CWD)).toBe('Segundo');
      fs.appendFileSync(mainFile(), JSON.stringify(todoWriteEntry([])) + '\n');
      expect(parser.readSessionTitle('s1', CWD)).toBe('Segundo');
    });

    it('a transcript written in pieces, cut mid-line, reads at every step like a fresh read', () => {
      const ts = (min: number) => `2026-12-21T10:${String(min).padStart(2, '0')}:00.000Z`;
      const main = [
        todoWriteEntry([{ content: 'ação', activeForm: 'Fazendo ação', status: 'pending' }], { timestamp: ts(0) }),
        todoWriteEntry([
          { content: 'ação', activeForm: 'Fazendo ação', status: 'in_progress' },
          { content: 'b', activeForm: 'B', status: 'pending' },
        ], { timestamp: ts(1) }),
        { type: 'assistant', timestamp: ts(2), message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Qual?', options: [{ label: 'sim' }] }] } }] } },
        { ...agentToolUse('tu-1', 'um', 'p-1'), timestamp: ts(3) },
        { type: 'user', timestamp: ts(4), toolUseResult: { agentId: 'aaa111', status: 'async_launched' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'Async agent launched' }] } },
        { type: 'user', timestamp: ts(5), message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'sim' }] } },
        todoWriteEntry([
          { content: 'ação', activeForm: 'Fazendo ação', status: 'completed' },
          { content: 'b', activeForm: 'B', status: 'in_progress' },
        ], { timestamp: ts(6) }),
        { type: 'user', timestamp: ts(7), message: { content: '<task-notification><task-id>aaa111</task-id><summary>Agent "um" completed</summary></task-notification>' } },
      ];
      const sub = [
        { type: 'user', timestamp: ts(3), message: { content: 'p-1' } },
        { type: 'assistant', timestamp: ts(4), message: { content: [{ type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'revisar é', activeForm: 'Revisando', description: 'tudo' } }] } },
        { type: 'user', timestamp: ts(4), message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'Task #1 created' }] } },
        { type: 'assistant', timestamp: ts(5), message: { content: [{ type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } }] } },
      ];
      const mainPath = writeTranscript('s1', CWD, []);
      const subDir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD), 's1', 'subagents');
      fs.mkdirSync(subDir, { recursive: true });
      const subPath = path.join(subDir, 'agent-aaa111.jsonl');
      fs.writeFileSync(subPath, '');
      const mainBytes = Buffer.from(main.map(l => JSON.stringify(l)).join('\n') + '\n');
      const subBytes = Buffer.from(sub.map(l => JSON.stringify(l)).join('\n') + '\n');

      const step = 41;
      const steps = Math.ceil(Math.max(mainBytes.length, subBytes.length) / step);
      for (let k = 0; k < steps; k++) {
        fs.appendFileSync(mainPath, mainBytes.subarray(k * step, (k + 1) * step));
        if (k % 2 === 0) fs.appendFileSync(subPath, subBytes.subarray((k / 2) * step * 2, (k / 2 + 1) * step * 2));
        const got = parser.listSessionDetail('s1', CWD, { alive: true });
        const fresh = new TodosParser(claudeDir).listSessionDetail('s1', CWD, { alive: true });
        expect(got, `passo ${k}`).toEqual(fresh);
      }
      const end = parser.listSessionDetail('s1', CWD, { alive: true });
      expect(end.agents[0].todos.map(t => [t.content, t.status])).toEqual([['ação', 'completed'], ['b', 'in_progress']]);
      expect(end.agents.find(a => a.agentId === 'aaa111')!.todos.map(t => [t.content, t.status])).toEqual([['revisar é', 'in_progress']]);
    });

    it('switching between more sessions than it keeps still reads each one right', () => {
      for (const id of ['s1', 's2', 's3']) {
        writeTranscript(id, CWD, [todoWriteEntry([{ content: id, activeForm: id, status: 'pending' }])]);
      }
      for (const id of ['s1', 's2', 's3', 's1', 's3', 's2']) {
        expect(parser.listForSession(id, CWD)[0].todos[0].content).toBe(id);
      }
    });
  });
});

describe('detectAwaitingInput', () => {
  const ask = (id: string) => JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }] },
  });
  const plan = (id: string) => JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'ExitPlanMode', input: {} }] },
  });
  const answer = (id: string) => JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });
  const sidechainAsk = (id: string) => JSON.stringify({
    type: 'assistant', isSidechain: true,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }] },
  });

  it('detects a pending question', () => {
    expect(detectAwaitingInput([ask('t1')], true)).toBe('question');
  });
  it('detects a pending plan approval', () => {
    expect(detectAwaitingInput([plan('t1')], true)).toBe('plan');
  });
  it('clears when the tool_result arrives (answer or harness timeout)', () => {
    expect(detectAwaitingInput([ask('t1'), answer('t1')], true)).toBeNull();
  });
  it('returns the most recent unresolved wait', () => {
    expect(detectAwaitingInput([ask('t1'), answer('t1'), plan('t2')], true)).toBe('plan');
    expect(detectAwaitingInput([plan('t1'), ask('t2'), answer('t1')], true)).toBe('question');
  });
  it('ignores sidechain questions when skipSidechain', () => {
    expect(detectAwaitingInput([sidechainAsk('t1')], true)).toBeNull();
  });
  it('null on a transcript without wait tools', () => {
    expect(detectAwaitingInput([JSON.stringify({ type: 'user', message: { role: 'user', content: 'oi' } })], true)).toBeNull();
  });
});

describe('listSessionDetail', () => {
  let claudeDir: string;
  const CWD = '/home/user/proj';
  const SID = 'sess-detail';
  beforeEach(() => { claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-')); });
  afterEach(() => { fs.rmSync(claudeDir, { recursive: true, force: true }); });

  function writeMain(lines: string[]): void {
    const dir = path.join(claudeDir, 'projects', encodeCwdToProjectDir(CWD));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${SID}.jsonl`), lines.join('\n'));
  }

  it('exposes awaitingInput from the main transcript alongside the agents', () => {
    writeMain([JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] },
    })]);
    const detail = new TodosParser(claudeDir).listSessionDetail(SID, CWD);
    expect(detail.awaitingInput).toBe('question');
    expect(Array.isArray(detail.agents)).toBe(true);
  });

  it('awaitingInput is null for a missing transcript', () => {
    expect(new TodosParser(claudeDir).listSessionDetail(SID, CWD).awaitingInput).toBeNull();
  });

  // Item Important 2 do review final: listSessionDetail passou a usar uma
  // unica varredura (hoje o WaitsFold, R4) em vez de chamar detectAwaitingInput e
  // detectPendingQuestions em passes separados. Este teste trava que a fusao
  // continua coerente com as duas funcoes originais (que seguem exportadas e
  // inalteradas) na mesma fixture.
  it('awaitingInput e pendingQuestions da varredura combinada batem com detectAwaitingInput/detectPendingQuestions isoladas', () => {
    const lines = [JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use', id: 'q1', name: 'AskUserQuestion',
          input: { questions: [{ question: 'Qual caminho?', header: 'Rota' }] },
        }],
      },
    })];
    writeMain(lines);
    const detail = new TodosParser(claudeDir).listSessionDetail(SID, CWD);
    expect(detail.awaitingInput).toBe(detectAwaitingInput(lines, true));
    expect(detail.pendingQuestions).toEqual(detectPendingQuestions(lines, true));
  });

  // As duas deteccoes legitimamente discordam num caso: AskUserQuestion sem
  // `questions` valido conta como pendencia pro awaitingInput mas nao produz
  // item nenhum pro pendingQuestions. A varredura unica precisa preservar essa
  // divergencia (dois acumuladores, nao um derivado do outro).
  it('AskUserQuestion malformado conta pro awaitingInput mas nao gera pendingQuestions', () => {
    writeMain([JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] },
    })]);
    const detail = new TodosParser(claudeDir).listSessionDetail(SID, CWD);
    expect(detail.awaitingInput).toBe('question');
    expect(detail.pendingQuestions).toEqual([]);
  });
});

describe('detectPendingQuestions', () => {
  const ask = (id: string, questions: object[]) => JSON.stringify({
    isSidechain: false,
    message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id, input: { questions } }] },
  });
  const plan = (id: string, text: string) => JSON.stringify({
    isSidechain: false,
    message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', id, input: { plan: text } }] },
  });
  const result = (id: string) => JSON.stringify({
    isSidechain: false,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });

  it('devolve uma entrada por pergunta, com header, texto e linha', () => {
    const lines = ['{}', ask('t1', [
      { question: 'Qual abordagem?', header: 'Abordagem' },
      { question: 'Qual layout?', header: 'Layout' },
    ])];
    expect(detectPendingQuestions(lines, true)).toEqual([
      { kind: 'question', header: 'Abordagem', text: 'Qual abordagem?', line: 1 },
      { kind: 'question', header: 'Layout', text: 'Qual layout?', line: 1 },
    ]);
  });

  it('suporta chamada com quatro perguntas', () => {
    const qs = [1, 2, 3, 4].map(n => ({ question: `P${n}`, header: `H${n}` }));
    expect(detectPendingQuestions([ask('t1', qs)], true)).toHaveLength(4);
  });

  it('ExitPlanMode vira item unico com a primeira linha nao vazia do plano', () => {
    expect(detectPendingQuestions([plan('t1', '\n\n## Plano\nDetalhe')], true)).toEqual([
      { kind: 'plan', text: '## Plano', line: 0 },
    ]);
  });

  it('pendencia resolvida por tool_result some da lista', () => {
    expect(detectPendingQuestions([ask('t1', [{ question: 'Q', header: 'H' }]), result('t1')], true)).toEqual([]);
  });

  it('com duas chamadas, so a ainda aberta e considerada', () => {
    const lines = [
      ask('t1', [{ question: 'Antiga', header: 'A' }]),
      result('t1'),
      ask('t2', [{ question: 'Atual', header: 'B' }]),
    ];
    expect(detectPendingQuestions(lines, true)).toEqual([
      { kind: 'question', header: 'B', text: 'Atual', line: 2 },
    ]);
  });

  it('ignora sidechain quando skipSidechain', () => {
    const side = JSON.stringify({
      isSidechain: true,
      message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 't1', input: { questions: [{ question: 'Q' }] } }] },
    });
    expect(detectPendingQuestions([side], true)).toEqual([]);
  });

  it('omite header quando ausente e ignora entradas malformadas', () => {
    const lines = [ask('t1', [{ question: 'Sem header' }, { header: 'so header' }, 'lixo'])];
    expect(detectPendingQuestions(lines, true)).toEqual([
      { kind: 'question', text: 'Sem header', line: 0 },
    ]);
  });

  it('transcript sem essas ferramentas devolve lista vazia', () => {
    expect(detectPendingQuestions(['{"message":{"content":[]}}', 'nao-json'], true)).toEqual([]);
  });

  it('plano so com linhas vazias e ignorado', () => {
    expect(detectPendingQuestions([plan('t1', '\n  \n')], true)).toEqual([]);
  });
});
