import * as fs from 'fs';
import * as path from 'path';
import { COMPACT_POINT_SINCE } from './contextBasis';
import { versionAtLeast } from './taskToolsGate';

const WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const PCT_ENV = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';
const DISABLE_1M_ENV = 'CLAUDE_CODE_DISABLE_1M_CONTEXT';
const MAX_CONTEXT_ENV = 'CLAUDE_CODE_MAX_CONTEXT_TOKENS';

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

// Variáveis que desligam a compactação automática (DISABLE_COMPACT desliga também o /compact).
const OFF_ENVS = ['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT'];

// Mesmo teste de "verdadeiro" que o Claude Code usa nas variáveis de ambiente.
function isTruthy(v: unknown): boolean {
  if (v === true) return true;
  if (typeof v !== 'string') return false;
  return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
}

function isAuto(v: unknown): boolean {
  return typeof v === 'string' && v.trim().toLowerCase() === 'auto';
}

// Resultado do autoCompactWindow de um settings.json: "auto" (a janela que o Claude Code
// ajustou para o modelo, que mora no cache), um número, ou nada.
type Setting = 'auto' | number | undefined;

type Raw = Record<string, unknown> | null;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

// autoCompactWindow de um settings.json para o modelo: o valor do modelo (modelSettings,
// ou o autoCompactWindow em forma de objeto por modelo) substitui o do topo no mesmo arquivo.
function settingOf(raw: Raw, model: string): Setting {
  if (!raw) return undefined;
  const msValue = asRecord(pickByModel(raw.modelSettings, model))?.autoCompactWindow;
  if (isAuto(msValue)) return 'auto';
  // Abaixo do mínimo do formato (100000) não é valor reconhecido: sem prova, ignora.
  const msWindow = parseTokenCount(msValue);
  if (msWindow !== undefined && msWindow >= MIN_WINDOW) return msWindow;
  const top = raw.autoCompactWindow;
  const topValue = asRecord(top) ? pickByModel(top, model) : top;
  if (isAuto(topValue)) return 'auto';
  return parseTokenCount(topValue);
}

// Lê o ponto de compactação configurado pelo usuário, do jeito que o Claude Code resolve:
// 1. A variável CLAUDE_CODE_AUTO_COMPACT_WINDOW vence tudo (o Claude Code copia o env dos
//    settings para o processo). Procurada do mais específico ao menos: settings.local do
//    projeto, settings do projeto, settings do usuário, ambiente do processo. Abaixo de
//    100000 sobe para 100000, como o Claude Code faz.
// 2. Sem ela, o autoCompactWindow (o do modelo antes do topo), pela mesma ordem de camadas.
// 3. "auto" (no modelo ou no topo) é a janela ajustada para o modelo: vai ao
//    autoCompactWindowsCache do .claude.json, que também vale quando nenhuma camada
//    define janela. O cache só existe a partir da COMPACT_POINT_SINCE.
// A janela nunca passa da janela do modelo. O CLAUDE_AUTOCOMPACT_PCT_OVERRIDE é buscado à
// parte, na mesma ordem. Cada arquivo é memoizado por mtime; arquivo ausente ou inválido
// conta como vazio (leitura só de consulta, tolerante).
export class CompactionConfigReader {
  private readonly memo = new Map<string, { mtimeMs: number; raw: Raw }>();

  constructor(
    private readonly userSettingsPath: string,
    private readonly claudeJsonPath: string,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  read(cwd: string | null, model: string, modelWindow: number, version?: string): number | undefined {
    const raws = this.settingsFiles(cwd).map(f => this.readFile(f));
    // Env de cada settings, do mais específico ao menos, e por último o do processo.
    const envs: Array<Record<string, unknown> | undefined> = [...raws.map(r => asRecord(r?.env)), this.env];

    let window: number | undefined;
    const envWindow = envs.map(e => parseTokenCount(e?.[WINDOW_ENV])).find(w => w !== undefined);
    if (envWindow !== undefined) {
      window = Math.max(envWindow, MIN_WINDOW);
    } else {
      const setting = raws.map(r => settingOf(r, model)).find(s => s !== undefined);
      if (typeof setting === 'number') window = setting;
      else if (versionAtLeast(version, COMPACT_POINT_SINCE)) {
        // "auto" ou nenhuma janela: a janela ajustada que o Claude Code guardou para o modelo.
        const cache = this.readFile(this.claudeJsonPath)?.autoCompactWindowsCache;
        window = parseTokenCount(pickByModel(cache, model));
      }
    }
    // O Claude Code limita a janela à do modelo.
    if (window !== undefined) window = Math.min(window, modelWindow);

    const pct = envs.map(e => parsePct(e?.[PCT_ENV])).find(p => p !== undefined);
    if (pct !== undefined) return ((window ?? modelWindow) * pct) / 100;
    return window;
  }

  // Compactação automática desligada: DISABLE_AUTO_COMPACT ou DISABLE_COMPACT verdadeiro no
  // env de qualquer settings ou do processo, ou autoCompactEnabled false em qualquer settings
  // ou no .claude.json. Sem compactação automática não há ponto a mostrar nem a aprender.
  autoCompactOff(cwd: string | null): boolean {
    const raws = this.settingsFiles(cwd).map(f => this.readFile(f));
    const envs = [...raws.map(r => asRecord(r?.env)), this.env];
    if (envs.some(e => OFF_ENVS.some(name => isTruthy(e?.[name])))) return true;
    return [...raws, this.readFile(this.claudeJsonPath)].some(r => r?.autoCompactEnabled === false);
  }

  // Opções da janela do modelo (CLAUDE_CODE_DISABLE_1M_CONTEXT e CLAUDE_CODE_MAX_CONTEXT_TOKENS),
  // pela mesma ordem de camadas do read: a primeira que define a variável vence.
  modelWindowOptions(cwd: string | null): { disable1M: boolean; maxContextTokens?: number } {
    const envs = [...this.settingsFiles(cwd).map(f => asRecord(this.readFile(f)?.env)), this.env];
    const disableRaw = envs.map(e => e?.[DISABLE_1M_ENV]).find(v => v !== undefined);
    const maxContextTokens = envs.map(e => parseTokenCount(e?.[MAX_CONTEXT_ENV])).find(n => n !== undefined);
    return { disable1M: isTruthy(disableRaw), ...(maxContextTokens !== undefined ? { maxContextTokens } : {}) };
  }

  invalidate(): void {
    this.memo.clear();
  }

  // Settings do mais específico ao menos: local do projeto, projeto, usuário.
  private settingsFiles(cwd: string | null): string[] {
    const files: string[] = [];
    if (cwd) {
      files.push(
        path.join(cwd, '.claude', 'settings.local.json'),
        path.join(cwd, '.claude', 'settings.json'),
      );
    }
    files.push(this.userSettingsPath);
    return files;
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
