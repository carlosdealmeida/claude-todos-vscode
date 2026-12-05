import * as fs from 'fs';
import * as path from 'path';

const WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const PCT_ENV = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';

// Número finito > 0, ou string "400000", "400k", "1M", "1.5m". O resto é undefined
// (inclusive "auto", que o /autocompact grava e não define um valor).
export function parseTokenCount(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(v);
  if (!m) return undefined;
  const mult = m[2] === '' ? 1 : m[2].toLowerCase() === 'k' ? 1e3 : 1e6;
  const n = Number(m[1]) * mult;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parsePct(v: unknown): number | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 1 && n <= 100 ? n : undefined;
}

// Casamento de modelo: sem caixa, sem o sufixo [1m] e sem a data final (-YYYYMMDD).
function normalizeModel(m: string): string {
  return m.trim().toLowerCase().replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
}

function pickByModel(map: unknown, model: string): unknown {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return undefined;
  const want = normalizeModel(model);
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (normalizeModel(k) === want) return v;
  }
  return undefined;
}

const MIN_WINDOW = 100000;

interface Layer {
  auto?: boolean;
  window?: number;
  pct?: number;
}

type Raw = Record<string, unknown> | null;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

// Janela de um settings.json para o modelo: o valor do modelo (modelSettings, ou o
// autoCompactWindow em forma de objeto por modelo) substitui o do topo no mesmo arquivo.
function layerOf(raw: Raw, model: string): Layer {
  if (!raw) return {};
  const env = asRecord(raw.env);
  const top = raw.autoCompactWindow;
  const pct = parsePct(env?.[PCT_ENV]);
  const msValue = asRecord(pickByModel(raw.modelSettings, model))?.autoCompactWindow;
  // "auto" no modelo é um "sem janela" explícito: o Claude Code usa o padrão dele, que
  // não conhecemos. Encerra a busca da janela (topo, env do arquivo e camadas abaixo).
  if (typeof msValue === 'string' && msValue.trim().toLowerCase() === 'auto') {
    return { auto: true, pct };
  }
  // Abaixo do mínimo do formato (100000) não é valor reconhecido: sem prova, ignora.
  const msWindow = parseTokenCount(msValue);
  const perModel = msWindow !== undefined && msWindow >= MIN_WINDOW ? msWindow : undefined;
  const window =
    perModel
    ?? parseTokenCount(asRecord(top) ? pickByModel(top, model) : undefined)
    ?? (asRecord(top) ? undefined : parseTokenCount(top))
    ?? parseTokenCount(env?.[WINDOW_ENV]);
  return { window, pct };
}

// Lê o ponto de compactação configurado pelo usuário. Precedência, do mais específico
// ao menos: settings.local do projeto, settings do projeto, settings do usuário, ambiente
// do processo; o autoCompactWindowsCache do .claude.json só entra como janela quando
// nenhuma camada definiu uma. Cada arquivo é memoizado por mtime; arquivo ausente ou
// inválido conta como vazio (leitura só de consulta, tolerante).
export class CompactionConfigReader {
  private readonly memo = new Map<string, { mtimeMs: number; raw: Raw }>();

  constructor(
    private readonly userSettingsPath: string,
    private readonly claudeJsonPath: string,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  read(cwd: string | null, model: string, modelWindow: number): number | undefined {
    const files: string[] = [];
    if (cwd) {
      files.push(
        path.join(cwd, '.claude', 'settings.local.json'),
        path.join(cwd, '.claude', 'settings.json'),
      );
    }
    files.push(this.userSettingsPath);

    const layers: Layer[] = files.map(f => layerOf(this.readFile(f), model));
    layers.push({
      window: parseTokenCount(this.env[WINDOW_ENV]),
      pct: parsePct(this.env[PCT_ENV]),
    });

    // A primeira camada com "auto" ou com janela decide; "auto" encerra a busca (sem
    // janela e sem cache). O percentual é buscado de forma independente.
    const decisive = layers.find(l => l.auto || l.window !== undefined);
    let window = decisive?.window;
    const pct = layers.find(l => l.pct !== undefined)?.pct;
    if (!decisive) {
      const cache = this.readFile(this.claudeJsonPath)?.autoCompactWindowsCache;
      window = parseTokenCount(pickByModel(cache, model));
    }

    if (pct !== undefined) return ((window ?? modelWindow) * pct) / 100;
    return window;
  }

  invalidate(): void {
    this.memo.clear();
  }

  private readFile(filePath: string): Raw {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      this.memo.delete(filePath);
      return null;
    }
    const hit = this.memo.get(filePath);
    if (hit && hit.mtimeMs === mtimeMs) return hit.raw;
    let raw: Raw = null;
    try {
      raw = asRecord(JSON.parse(fs.readFileSync(filePath, 'utf-8'))) ?? null;
    } catch {
      raw = null;
    }
    this.memo.set(filePath, { mtimeMs, raw });
    return raw;
  }
}
