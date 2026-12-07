import * as fs from 'fs';

export interface SubAgentMeta {
  toolUseId?: string; // ausente nos agentes de Workflow
  agentType?: string;
  description?: string;
  spawnDepth?: number;
  workflowPhase?: string;
}

// Lê o agent-<id>.meta.json gravado pelo Claude Code ao lado do transcript do
// sub-agent. Retorna null quando o arquivo não existe ou não é um objeto JSON.
// Sem toolUseId o chamador cai no matching heurístico por prompt.
export function readSubAgentMeta(jsonlPath: string): SubAgentMeta | null {
  if (!jsonlPath.endsWith('.jsonl')) return null;
  const metaPath = jsonlPath.replace(/\.jsonl$/, '.meta.json');
  let raw: string;
  try {
    raw = fs.readFileSync(metaPath, 'utf-8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const m = parsed as Record<string, unknown>;
  const out: SubAgentMeta = {};
  if (typeof m.toolUseId === 'string' && m.toolUseId.length > 0) out.toolUseId = m.toolUseId;
  if (typeof m.workflowPhase === 'string') out.workflowPhase = m.workflowPhase;
  if (typeof m.agentType === 'string') out.agentType = m.agentType;
  if (typeof m.description === 'string') out.description = m.description;
  if (typeof m.spawnDepth === 'number') out.spawnDepth = m.spawnDepth;
  return out;
}
