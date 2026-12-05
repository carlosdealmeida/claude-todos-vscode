import * as fs from 'fs';
import * as path from 'path';
import { atomicWriteFileSync } from './atomicWrite';
import type { LimitCompaction } from '../types';

export interface RememberedPoint {
  preTokens: number;
  version: string;
  at: string;
}

interface DroppedEntry {
  droppedAt: string;
}

type Entry = RememberedPoint | DroppedEntry;
type FileShape = Record<string, Entry>;

function isPoint(e: unknown): e is RememberedPoint {
  if (!e || typeof e !== 'object') return false;
  const p = e as Record<string, unknown>;
  // preTokens zero, negativo ou não finito não é ponto: a entrada vale como sem memória.
  return typeof p.preTokens === 'number' && Number.isFinite(p.preTokens) && p.preTokens > 0
    && typeof p.at === 'string' && typeof p.version === 'string';
}

function isDropped(e: unknown): e is DroppedEntry {
  return !!e && typeof e === 'object' && typeof (e as Record<string, unknown>).droppedAt === 'string';
}

// Hora da entrada como número; sem hora válida vale -Infinity (qualquer
// compactação datada passa a valer mais).
function entryTime(e: Entry | undefined): number {
  if (!e) return -Infinity;
  const t = Date.parse(isPoint(e) ? e.at : isDropped(e) ? e.droppedAt : '');
  return Number.isNaN(t) ? -Infinity : t;
}

// Memória do ponto de compactação por modelo. Várias janelas do IDE dividem o
// arquivo e cada uma observa a pasta; por isso só grava quando o conteúdo muda
// de verdade (at estritamente maior), e o arquivo converge em uma rodada.
export class CompactionPointsStore {
  constructor(private readonly filePath: string) {}

  // Lê a cada chamada (o arquivo é pequeno). Ausente ou corrompido vale {}.
  private read(): FileShape {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as FileShape;
    } catch { /* ausente ou corrompido */ }
    return {};
  }

  private write(data: FileShape): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    atomicWriteFileSync(this.filePath, JSON.stringify(data, null, 2));
  }

  get(model: string): RememberedPoint | undefined {
    const e = this.read()[model];
    return isPoint(e) ? e : undefined;
  }

  record(model: string, c: LimitCompaction): boolean {
    const t = Date.parse(c.at);
    if (Number.isNaN(t)) return false; // sem hora não há como ordenar
    const data = this.read();
    if (!(t > entryTime(data[model]))) return false;
    data[model] = { preTokens: c.preTokens, version: c.version ?? '', at: c.at };
    this.write(data);
    return true;
  }

  // `atIso` é a hora da observação que venceu o ponto (a última atividade da sessão).
  // Observação sem hora, ou não posterior ao ponto vivo, não apaga: o ponto pode ter
  // sido aprendido por outra sessão depois do que esta viu.
  drop(model: string, atIso: string): boolean {
    const t = Date.parse(atIso);
    if (Number.isNaN(t)) return false;
    const data = this.read();
    const entry = data[model];
    if (!isPoint(entry)) return false;
    if (t <= Date.parse(entry.at)) return false;
    data[model] = { droppedAt: atIso };
    this.write(data);
    return true;
  }
}
