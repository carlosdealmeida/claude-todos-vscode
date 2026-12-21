// O JSON.parse de uma linha de transcript, feito no máximo uma vez e só se alguém
// pedir: vários acumuladores olham a mesma linha (R4). undefined se ela não é um
// objeto JSON. Módulo puro, sem fs.
export function lazyParse(line: string): () => object | undefined {
  let done = false;
  let value: object | undefined;
  return () => {
    if (!done) {
      done = true;
      try {
        const parsed: unknown = JSON.parse(line);
        value = parsed !== null && typeof parsed === 'object' ? parsed : undefined;
      } catch { /* linha que não é JSON: ninguém a lê */ }
    }
    return value;
  };
}
