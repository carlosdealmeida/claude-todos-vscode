import * as path from 'path';

// Sem import de 'vscode': o hook da sessão é empacotado sozinho e usa este módulo.

export interface ClaudeDirSource {
  override?: string;
  claudeCodeEnv?: unknown;
  env: Record<string, string | undefined>;
  home: string;
}

function nonEmpty(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

// Lê CLAUDE_CONFIG_DIR de `claudeCode.environmentVariables` (lista de { name, value }).
function fromClaudeCodeEnv(list: unknown): string | undefined {
  if (!Array.isArray(list)) return undefined;
  for (const item of list) {
    if (item && typeof item === 'object' && (item as { name?: unknown }).name === 'CLAUDE_CONFIG_DIR') {
      const v = nonEmpty((item as { value?: unknown }).value);
      if (v) return v;
    }
  }
  return undefined;
}

// Ordem: claudeTodos.claudeDir, CLAUDE_CONFIG_DIR do Claude Code, CLAUDE_CONFIG_DIR do ambiente, ~/.claude.
// O valor é devolvido como veio (espaços e separador final preservados).
export function resolveClaudeDir(src: ClaudeDirSource): string {
  return (
    nonEmpty(src.override) ??
    fromClaudeCodeEnv(src.claudeCodeEnv) ??
    nonEmpty(src.env.CLAUDE_CONFIG_DIR) ??
    path.join(src.home, '.claude')
  );
}
