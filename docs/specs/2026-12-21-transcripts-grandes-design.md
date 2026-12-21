# Transcripts grandes: ler só o que mudou (0.29.0)

Aprovado pelo Carlos em 2026-12-21 ("pode seguir"). ROADMAP R4.

## Por quê

Medido nesta máquina em 2026-12-21, numa sessão real de 93 MB com 409 sub-agents (386 MB no disco):
cada atualização do painel levava ~18 s (árvore e lista 11 s, tokens 6,4 s, título 1 s), e a segunda
leitura custava o mesmo, porque nada era guardado. O painel atualiza a cada gravação no transcript
(150 ms de debounce) e, no VS Code, roda no processo da extensão oficial. Além disso, todos os
leitores montavam o arquivo inteiro numa string: acima de ~512 MB a string não existe e o painel
ficava vazio sem aviso (#118830 bate no mesmo teto).

## O que muda

1. **Leitor em blocos** (`src/services/transcriptReader.ts`): lê de um offset até o fim em blocos de
   8 MiB, quebra por `\n` nos bytes, entrega as linhas completas e a cauda sem `\n`. Linha que começa
   com `{"type":"api-request` vira `''` sem ser decodificada. O resultado é idêntico ao
   `readFileSync(…).split('\n')` com as linhas `api-request` trocadas por `''`, inclusive o índice
   de cada linha (é o `sourceLine` do clique).
2. **`IncrementalFiles<S>`**: guarda, por arquivo, o tamanho, o mtime, o offset do fim da última linha
   completa, a cauda e um estado `S` alimentado linha a linha. Mesmo tamanho e mtime: devolve o
   guardado sem abrir o arquivo. Cresceu e o começo do arquivo e os bytes antes do offset são os
   mesmos: lê só do offset em diante. Encolheu ou foi reescrito: relê do zero.
3. **Árvore e lista** (`TodosParser`): cada leitura do transcript (lista nos dois esquemas, disparos de
   Agent e de Workflow, ciclo de vida, perguntas pendentes, prompt do sub-agent) virou um acumulador
   alimentado linha a linha (`TranscriptScan`), com um `JSON.parse` por linha no máximo, dividido entre
   eles. O principal e cada sub-agent guardam o acumulador, não as linhas; a cauda sem `\n` entra numa
   cópia. O `FileInfo` de cada sub-agent fica memorizado por (tamanho, mtime). Só as 2 últimas sessões
   abertas ficam guardadas.
4. **Tokens** (`UsageParser`): a soma de cada arquivo (vencedor por `requestId`) continua de onde
   parou. Guarda só os arquivos da última chamada. O caminho de cada sub-agent sai de uma listagem
   da pasta por chamada, em vez de um `existsSync` por agente.
5. **Título** (`readSessionTitle`): incremental, guardando só o último `ai-title` e o offset, porque o
   picker lê o título de toda sessão candidata a cada atualização.
6. **Dashboard do projeto**: continua com o memo por arquivo; a leitura de um arquivo que mudou passa
   pelo leitor em blocos (sem o teto).

## Critério de pronto

- Na sessão de 409 agentes, uma atualização depois da primeira cai de ~18 s para menos de 1 s, medida
  com o mesmo script.
- O painel mostra exatamente o mesmo de hoje: a suíte inteira continua passando sem mudar
  expectativas, e testes novos cobrem crescimento, reescrita, encolhimento, cauda sem `\n`, linha
  cortada entre blocos (também com caractere multibyte no corte) e `api-request` atravessando blocos.

## Fora

- Aviso de "arquivo grande demais": sem o teto, não tem mais motivo.

## Resultado (medido em 2026-12-21)

Numa cópia da sessão de 409 agentes (477 MB), com o mesmo script, conferindo a saída contra a do master
a cada passo:

| Atualização | Master | Agora |
|---|---|---|
| Primeira (disco quente) | 14–17 s | 10–12 s |
| Nada mudou | 14–17 s (relê tudo) | 0,3 s |
| Principal cresceu uma linha | 14–17 s | 0,15 s |
| Um sub-agent cresceu | 14–17 s | 0,12 s |

Um transcript de 602 MiB, que no master deixava a lista e os tokens vazios, é lido em ~3 s com 40 MB de
heap; a segunda leitura leva 1 ms.
