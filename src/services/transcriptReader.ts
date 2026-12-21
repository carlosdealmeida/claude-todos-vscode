import * as fs from 'fs';

// R4: leitura de transcript em blocos, sem montar o arquivo inteiro numa string.
// Acima de ~512 MB a string não existe (limite do V8), e numa sessão com centenas
// de sub-agents reler tudo a cada atualização custava ~18 s (medido em 2026-12-21).
//
// Contrato: as linhas são as mesmas do readFileSync(…).split('\n'), com as linhas
// api-request trocadas por '' (sem decodificar: no modo auto elas têm centenas de
// KB). O índice de cada linha não muda, porque é o sourceLine do clique.

export const CHUNK_BYTES = 8 * 1024 * 1024;

// Mesmo prefixo do isApiRequestLine (transcriptRecords.ts), em bytes: é ASCII.
const API_REQUEST = Buffer.from('{"type":"api-request');
const NEWLINE = 0x0a;

function startsWithApiRequest(buf: Buffer, start: number, end: number): boolean {
  return end - start >= API_REQUEST.length
    && buf.compare(API_REQUEST, 0, API_REQUEST.length, start, start + API_REQUEST.length) === 0;
}

// Lê [from, size) e entrega cada linha terminada em '\n'. Devolve `end`, o offset
// logo depois do último '\n' (onde começa a cauda), e a cauda sem '\n'. Uma linha
// que atravessa blocos é juntada nos bytes, então um caractere multibyte cortado
// no meio é decodificado inteiro.
export function readLinesFrom(
  fd: number,
  from: number,
  size: number,
  onLine: (line: string) => void,
  chunkBytes = CHUNK_BYTES,
): { end: number; tail: string } {
  let end = from;
  if (size <= from) return { end, tail: '' };
  const buf = Buffer.allocUnsafe(Math.max(1, Math.min(chunkBytes, size - from)));
  // Pedaços de uma linha que começou num bloco anterior.
  let pending: Buffer[] = [];
  let pendingLen = 0;
  // A linha pendente já tem bytes bastantes para saber se é api-request.
  let decided = false;
  let skipping = false;

  const decidePending = (): void => {
    if (decided || pendingLen < API_REQUEST.length) return;
    decided = true;
    const head = Buffer.concat(pending, pendingLen);
    skipping = startsWithApiRequest(head, 0, head.length);
    if (skipping) { pending = []; pendingLen = 0; }
  };
  const takePending = (): string => {
    const line = skipping ? '' : Buffer.concat(pending, pendingLen).toString('utf8');
    pending = [];
    pendingLen = 0;
    decided = false;
    skipping = false;
    return line;
  };

  let pos = from;
  while (pos < size) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
    if (n <= 0) break;
    const chunk = buf.subarray(0, n);
    let i = 0;
    while (i < n) {
      const nl = chunk.indexOf(NEWLINE, i);
      const stop = nl === -1 ? n : nl;
      if (pendingLen === 0 && !skipping && nl !== -1) {
        // Linha inteira dentro do bloco: decodifica direto, sem cópia.
        onLine(startsWithApiRequest(chunk, i, stop) ? '' : chunk.toString('utf8', i, stop));
      } else {
        if (!skipping) {
          // O buffer é reusado no próximo bloco: o pedaço precisa de cópia.
          pending.push(Buffer.from(chunk.subarray(i, stop)));
          pendingLen += stop - i;
          decidePending();
        }
        if (nl !== -1) onLine(takePending());
      }
      if (nl === -1) break;
      i = nl + 1;
      end = pos + i;
    }
    pos += n;
  }
  return { end, tail: takePending() };
}

// Cada linha do arquivo, como o split('\n'), sem guardar nenhuma; false se não
// deu para ler até o fim.
export function forEachLine(filePath: string, onLine: (line: string) => void, chunkBytes = CHUNK_BYTES): boolean {
  let fd: number;
  try { fd = fs.openSync(filePath, 'r'); } catch { return false; }
  try {
    const { tail } = readLinesFrom(fd, 0, fs.fstatSync(fd).size, onLine, chunkBytes);
    onLine(tail);
    return true;
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

// O arquivo inteiro em linhas, como o split('\n'); [] se não dá para ler.
export function readAllLines(filePath: string, chunkBytes = CHUNK_BYTES): string[] {
  const lines: string[] = [];
  return forEachLine(filePath, line => lines.push(line), chunkBytes) ? lines : [];
}

// Bytes do começo e de antes do offset que, se mudarem, dizem que o arquivo foi
// reescrito em vez de crescer.
const FINGERPRINT_BYTES = 64;
const NO_BYTES = Buffer.alloc(0);

function readAt(fd: number, position: number, length: number): Buffer {
  if (length <= 0) return NO_BYTES;
  const out = Buffer.alloc(length);
  const n = fs.readSync(fd, out, 0, length, position);
  return n === length ? out : out.subarray(0, n);
}

interface Entry<S> {
  size: number;
  mtimeMs: number;
  end: number;
  tail: string;
  head: Buffer;
  edge: Buffer;
  state: S;
}

// Estado por arquivo, alimentado linha a linha e só com o que é novo. Mesmo
// tamanho e mtime: devolve o guardado sem abrir o arquivo. Cresceu sem mudar o
// começo nem os bytes antes do offset: lê só dali em diante. Encolheu ou foi
// reescrito: recomeça do zero. A cauda (linha sem '\n') nunca entra no estado:
// quem precisa dela olha `tail`.
export class IncrementalFiles<S> {
  private readonly entries = new Map<string, Entry<S>>();

  constructor(private readonly opts: {
    create: () => S;
    feed: (state: S, line: string) => void;
    chunkBytes?: number;
  }) {}

  read(filePath: string): { state: S; tail: string; changed: boolean } | null {
    let stat: fs.Stats;
    try { stat = fs.statSync(filePath); } catch { this.entries.delete(filePath); return null; }
    const hit = this.entries.get(filePath);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
      return { state: hit.state, tail: hit.tail, changed: false };
    }
    let fd: number;
    try { fd = fs.openSync(filePath, 'r'); } catch { this.entries.delete(filePath); return null; }
    try {
      const size = fs.fstatSync(fd).size;
      const entry: Entry<S> = hit && size >= hit.end && this.sameBytes(fd, hit)
        ? hit
        : { size: 0, mtimeMs: 0, end: 0, tail: '', head: NO_BYTES, edge: NO_BYTES, state: this.opts.create() };
      const { end, tail } = readLinesFrom(
        fd, entry.end, size, line => this.opts.feed(entry.state, line), this.opts.chunkBytes ?? CHUNK_BYTES,
      );
      const fp = Math.min(FINGERPRINT_BYTES, end);
      Object.assign(entry, {
        size, mtimeMs: stat.mtimeMs, end, tail, head: readAt(fd, 0, fp), edge: readAt(fd, end - fp, fp),
      });
      this.entries.set(filePath, entry);
      return { state: entry.state, tail, changed: true };
    } catch {
      this.entries.delete(filePath);
      return null;
    } finally {
      fs.closeSync(fd);
    }
  }

  delete(filePath: string): void {
    this.entries.delete(filePath);
  }

  retain(keep: (filePath: string) => boolean): void {
    for (const key of [...this.entries.keys()]) {
      if (!keep(key)) this.entries.delete(key);
    }
  }

  private sameBytes(fd: number, hit: Entry<S>): boolean {
    return readAt(fd, 0, hit.head.length).equals(hit.head)
      && readAt(fd, hit.end - hit.edge.length, hit.edge.length).equals(hit.edge);
  }
}
