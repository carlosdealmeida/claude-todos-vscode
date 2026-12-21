# Última atividade por agente e detalhe das tasks (0.28.0)

Aprovado pelo Carlos em 2026-12-21 ("só no mouse, 10 min está bom, pode seguir").

## Por quê

- Sub-agent em background que trava fica "rodando" para sempre no painel enquanto a sessão está viva
  (o ciclo de vida só o encerra por notificação). É o pedido mais repetido da varredura 2026-12-21:
  #117394, #118618, #114345, #117476, e a hora da última atividade por agente em #107010 e #109809.
- A lista é o coração do produto. #112866, #112724 e #112188 pedem quando cada task foi criada e
  alterada e a descrição da task.

## O que muda

### 1. Última atividade no card do agente

- Vale para sub-agents e para o nó de Workflow **rodando** (`status === 'running'`), fora do
  histórico. O main fica de fora: parado esperando o usuário é o estado normal dele.
- Silêncio = `agora − updatedAt` (o mtime do transcript do agente, que o parser já entrega).
- Menos de 1 min: nada (o ponto pulsando já diz que está ativo).
- De 1 a 10 min: linha discreta abaixo do cabeçalho, "última atividade há 3m".
- A partir de 10 min: a mesma linha em tom de alerta, "sem atividade há 12m", com tooltip
  explicando que o agente está marcado como rodando e não grava nada há mais de 10 minutos.
- Se o último evento do ciclo de vida é a espera pelo próprio trabalho em background
  (`is waiting on its own background work`), a linha diz "esperando o trabalho em background há
  Xm", sem alerta, em qualquer duração a partir de 1 min.
- Duração em minutos ("12m", "1h 5m"), sem segundos, para a linha não piscar a cada segundo.

### 2. Horários e descrição da task, só ao passar o mouse

- Tooltip da task: "Criada 14:02 · Começou 14:05 · Concluída 14:20" (só os horários que existem;
  com a data na frente quando não é hoje), a descrição numa linha abaixo quando houver, e o
  "Abrir no transcript" que já existe por último.
- `createdAt` novo no `Todo`:
  - `TodoWrite`: horário do primeiro snapshot em que a task aparece; se ela some e volta, conta
    a volta.
  - `TaskCreate`: horário do `tool_use` que a criou.
- `description` nova no `Todo`: só o `TaskCreate` tem. A extensão oficial do VS Code força o
  `TodoWrite` (`CLAUDE_CODE_ENABLE_TASKS=0`); nesta máquina são 0 transcripts com `TaskCreate`
  contra 87 com `TodoWrite`. Lida quando existe, cortada em 300 caracteres.

## Abordagens consideradas

- **Linha sempre visível embaixo de cada task** para os horários: recusada pelo Carlos, polui a
  lista. Ficou só no mouse.
- **Selo no cabeçalho** para a última atividade: o cabeçalho já tem tipo, modelo, tokens e contagem
  e quebra linha em painel estreito. A linha abaixo do cabeçalho segue o padrão da "lista sem
  atualização há X" (item 19).

## Fora

- A faixa de anéis/LEDs não muda.
- Nenhuma mudança no Kotlin: o JetBrains recebe o snapshot do mesmo núcleo TS e usa a mesma webview.
- As capturas do `npm run shots` não mudam (o `updatedAt` dos agentes do roteiro fica depois do
  instante congelado).
