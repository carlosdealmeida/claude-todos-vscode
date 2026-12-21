import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readAllLines, IncrementalFiles } from '../../src/services/transcriptReader';
import { isApiRequestLine } from '../../src/services/transcriptRecords';

// O contrato: idêntico ao readFileSync(…).split('\n') com as linhas
// api-request trocadas por '' (o índice da linha é o sourceLine do clique).
const expected = (content: string) => content.split('\n').map(l => (isApiRequestLine(l) ? '' : l));

const API = '{"type":"api-request-blob","data":"' + 'x'.repeat(40) + '"}';
const SAMPLES: Record<string, string> = {
  'termina em \\n': '{"a":1}\n{"b":2}\n',
  'sem \\n no fim': '{"a":1}\n{"b":2}',
  'vazio': '',
  'só \\n': '\n',
  'linhas vazias no meio': '{"a":1}\n\n\n{"b":2}\n',
  'CRLF': '{"a":1}\r\n{"b":2}\r\n',
  'multibyte': '{"t":"ação çé 中文 🎉"}\n{"t":"última — fim"}\n',
  'api-request no meio': `{"a":1}\n${API}\n{"b":"ção"}\n`,
  'api-request como cauda': `{"a":1}\n${API}`,
  'api-request curta': '{"type":"api-request"}\n{"a":1}\n',
  'prefixo parcial não é api-request': '{"type":"api\n{"type":"api-requesX"}\n',
};

describe('readAllLines', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const write = (content: string) => {
    const file = path.join(dir, 't.jsonl');
    fs.writeFileSync(file, content);
    return file;
  };

  for (const [name, content] of Object.entries(SAMPLES)) {
    it(`matches split('\\n') for "${name}" with any block size`, () => {
      const file = write(content);
      for (const chunk of [1, 2, 3, 5, 7, 13, 64, 8 * 1024 * 1024]) {
        expect(readAllLines(file, chunk), `bloco de ${chunk} bytes`).toEqual(expected(content));
      }
    });
  }

  it('returns [] for a missing file', () => {
    expect(readAllLines(path.join(dir, 'nao-existe.jsonl'))).toEqual([]);
  });
});

describe('IncrementalFiles', () => {
  let dir: string;
  let file: string;
  let fed: string[];
  let files: IncrementalFiles<string[]>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incr-'));
    file = path.join(dir, 't.jsonl');
    fed = [];
    files = new IncrementalFiles<string[]>({
      create: () => [],
      feed: (state, line) => { state.push(line); fed.push(line); },
      chunkBytes: 4,
    });
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const view = () => {
    const v = files.read(file);
    return v === null ? null : [...v.state, v.tail];
  };
  // Muda o mtime: arquivos regravados no mesmo milissegundo teriam o mesmo.
  const touch = (msAhead: number) => {
    const t = new Date(Date.now() + msAhead);
    fs.utimesSync(file, t, t);
  };

  it('reads only the appended lines when the file grows', () => {
    fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
    expect(view()).toEqual(['{"a":1}', '{"b":2}', '']);
    fed = [];
    fs.appendFileSync(file, '{"c":3}\n');
    expect(view()).toEqual(['{"a":1}', '{"b":2}', '{"c":3}', '']);
    expect(fed).toEqual(['{"c":3}']);
  });

  it('feeds nothing when the file did not change', () => {
    fs.writeFileSync(file, '{"a":1}\n');
    view();
    fed = [];
    const v = files.read(file)!;
    expect(fed).toEqual([]);
    expect(v.changed).toBe(false);
  });

  it('keeps a line without \\n as the tail until it is complete', () => {
    fs.writeFileSync(file, '{"a":1}\n{"b":');
    expect(view()).toEqual(['{"a":1}', '{"b":']);
    expect(fed).toEqual(['{"a":1}']);
    fs.appendFileSync(file, '2}\n');
    expect(view()).toEqual(['{"a":1}', '{"b":2}', '']);
    expect(fed).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('matches a full read after many appends of every size', () => {
    let content = '';
    fs.writeFileSync(file, '');
    const pieces = ['{"a":', '1}\n', API.slice(0, 9), API.slice(9) + '\n', '{"t":"çã', 'o"}\n\n', '{"z":9}'];
    for (const p of pieces) {
      content += p;
      fs.appendFileSync(file, p);
      expect(view()).toEqual(expected(content));
    }
  });

  it('starts over when the file shrinks', () => {
    fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
    view();
    fs.writeFileSync(file, '{"z":9}\n');
    expect(view()).toEqual(['{"z":9}', '']);
  });

  it('starts over when the file is rewritten with the same size', () => {
    fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
    view();
    fs.writeFileSync(file, '{"x":1}\n{"y":2}\n');
    touch(5_000);
    expect(view()).toEqual(['{"x":1}', '{"y":2}', '']);
  });

  it('starts over when the start of a longer file changed', () => {
    fs.writeFileSync(file, '{"a":1}\n');
    view();
    fs.writeFileSync(file, '{"q":1}\n{"r":2}\n');
    expect(view()).toEqual(['{"q":1}', '{"r":2}', '']);
  });

  it('returns null and forgets the file when it disappears', () => {
    fs.writeFileSync(file, '{"a":1}\n');
    view();
    fs.unlinkSync(file);
    expect(files.read(file)).toBeNull();
    fs.writeFileSync(file, '{"b":2}\n');
    expect(view()).toEqual(['{"b":2}', '']);
  });

  it('retain keeps only the paths the predicate accepts', () => {
    const other = path.join(dir, 'o.jsonl');
    fs.writeFileSync(file, '{"a":1}\n');
    fs.writeFileSync(other, '{"b":1}\n');
    files.read(file);
    files.read(other);
    files.retain(p => p === file);
    fed = [];
    files.read(file);
    files.read(other);
    expect(fed).toEqual(['{"b":1}']);
  });
});
