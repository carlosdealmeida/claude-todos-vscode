# 0.30: shells em background no card e pendências da ponte

Aprovado em 2026-12-22 ("linha no card com a lista no mouse, pode seguir").

## Por quê

- **Shells (ROADMAP item 23, reduzido).** A varredura de 2026-12-21 trouxe quatro issues de trabalho
  em background invisível ou travado em silêncio (#117394, #118618, #117476, #114345, este pedindo
  sinal de vida). A 0.28 mostra "esperando o trabalho em background há X" no sub-agent, mas não diz
  o quê nem se está vivo. No JetBrains e nas sessões de terminal não há nada parecido.
- **Pendências da ponte (item 25).** Sobras da revisão de 2026-10-06 que o usuário percebe.

## Medido no disco (2026-12-22, 250 sessões)

- Lançamento: `tool_use` `Bash` com `input.run_in_background: true`; `description` em 91% (357 de 394).
- O `tool_result` traz o id: no principal em `toolUseResult.backgroundTaskId` (e
  `backgroundOutputPath`); nos sub-agents só no texto, `Command running in background with ID: <id>.
  Output is being written to: <caminho>.output.` (707 de 707 com o texto).
- Fim: `<task-notification>` com o mesmo `<task-id>` e `<status>` (`completed`, `failed`,
  `stopped`, `killed`), no MESMO transcript que lançou (main→main 213, sub→mesmo sub 410, nunca
  cruzado). Entre turnos é mensagem do usuário em string; no meio do turno, attachment
  `queued_command` (`prompt`). Notificação SEM `<status>` é evento do Monitor e não é fim.
- `TaskStop` de shell: `tool_result` com `task_id`, `task_type: local_bash` e "Successfully stopped
  task" (em `toolUseResult` no principal, como texto JSON no sub-agent).
- **Sem notificação nunca:** 8 de 221 no principal e 76 de 486 (16%) nos sub-agents — o shell morre
  com o sub-agent (#83627). Duração até o fim: mediana 3,5 min, p90 15 min, p99 41 min, máx 56 h.

## Decisões

1. **Onde:** uma linha no card de quem lançou, com a lista no tooltip (escolha do usuário, a opção
   A). `⧗ 2 shells em background · há 12 min` (o mais antigo); o tooltip tem uma linha por shell:
   `<descrição> · há 12 min · saída há 20 s`.
2. **Só os que rodam.** Fim, falha e parada somem da linha; o painel não vira lista de histórico.
3. **Regra de vida:** sem notificação de fim e sem `TaskStop`, o shell roda só enquanto quem o
   lançou roda — o principal com o processo da sessão vivo e lançado a partir do início dele
   (`aliveSince`); o sub-agent com status `running`. Sem prazo de silêncio: um servidor de dev em
   background roda por horas de propósito.
4. **Sinal de vida:** a hora de modificação do arquivo de saída (o caminho vem do próprio
   transcript), lida só para os shells que rodam. Sem o arquivo, o tooltip não fala de saída.
5. **Principal sem lista:** com shells rodando, o card do principal aparece com a lista vazia, para
   a linha ter onde ficar (decisão minha: sem isso a linha não aparece justo nas sessões sem lista,
   que são a maioria depois do R2).
6. **Rótulo:** `description`; sem ela, a primeira linha do comando, cortada em 60 caracteres.
7. **Fora:** Monitors (outro formato e outro ciclo), histórico de shells, saída do comando, botão de
   parar.

## Pendências da ponte que entram

- Atualizar descarta o memo dos limites (`BridgeLiveReader.invalidate()` no caminho do refresh).
- Erro de leitura passageiro em `live/` (`EBUSY`/`EPERM`) não fica em cache como arquivo inválido;
  só o parse ruim fica.
- `BridgeModInstaller.status()` não guarda "não instalado" quando a leitura do `settings.json` falhou
  por outro motivo que não `SettingsParseError`.
- `<svelte:boundary>` no `App`: um erro de render mostra um aviso no lugar do conteúdo, não derruba o
  painel.
- "lido em 06/10 às 03:05" quando a leitura não é de hoje (5 idiomas).
- Botão Ativar/Desativar com `aria-describedby` apontando o estado da ponte.
- `.vscodeignore` com `dist/mod/**` e `dist/bridge-smoke/**`; `RELEASING.md` valida o mod antes do
  `npm version`; o diálogo de instalação (VS Code e JetBrains) com a pasta real
  `mod/todos-panel-bridge/` (a entrada antiga do CHANGELOG fica como histórico); a linha de `live/`
  nos READMEs sem "início e fim" (o arquivo guarda o estado e a hora do último evento de cada agente).

Fora: os casos de teste sem cobertura da lista do item 25 e as demais sobras (fila do mod, versões
de IDE diferentes regravando o mod).
