"""Varredura de issues do anthropics/claude-code relevantes à extensão Claude Todos.

Uso:
    python sweep_issues.py               # varredura completa (histórico inteiro)
    python sweep_issues.py 2026-07-25    # incremental: só issues criadas depois da data

Requer o `gh` CLI autenticado (`gh auth status`): o search autenticado permite 30 req/min,
contra 10/min anônimo. Cada query pega os top-N por reações (abertas E fechadas).
Saída: `sweep_results.json` + tabela no stdout, deduplicada contra o que já está no ROADMAP.

Limites de método (aprendidos na varredura 2026-09-05):
  - cada consulta traz só os top-40 por reações; em janela incremental maior que ~2 semanas
    a cauda se perde — rodar em duas janelas (ex.: `>2026-08-10` e `>2026-08-20`) e unir.
  - `todo in:title` NÃO casa `TodoWrite` (tokenização do GitHub); por isso existem as
    consultas explícitas por nome de ferramenta abaixo.
  - a lista KNOWN não acusa mudança de ESTADO: issues já comentadas podem ser fechadas pela
    Anthropic sem aparecer aqui — conferir à mão as que têm comentário nosso.
  - com ~4 semanas de intervalo, três janelas (varredura 2026-10-04: 995 candidatos na união).
  - o script não substitui ler o CHANGELOG inteiro desde a última versão vista: na varredura
    2026-10-04 os dois achados maiores (task tools em lista de permissão na 2.1.268, agent map
    na 2.1.269) só apareceram lá.
  - nem substitui abrir no disco todo tipo de record novo: na varredura 2026-10-19 o achado
    maior (R7, cópias de mensagens em `api-request-blob` que o parser lia como conversa) não
    estava em issue nenhuma, só numa linha genérica do CHANGELOG da 2.1.300.
  - o `NOISE` não pega o redesign do desktop 2.37337.1 (10-14): dezenas de issues de sidebar,
    grupos e rotinas no topo do ranking. Triar à mão; não vale filtrar (o mesmo cluster trouxe
    o sumiço do indicador de contexto, que é validação do item 2).
  - mudança de texto em notificação pode ser mudança de significado: a varredura 2026-10-19 viu o
    "waiting on its own background work" e descartou porque o prefixo ainda casava; a 2026-11-02
    mediu que esses agentes voltam a trabalhar (R6, achado 3). Medir o que acontece depois.
  - resultado limpo só vale com controle: "0 agentes presos" (2026-11-02) só contou depois de o
    mesmo teste, sem as notificações, acusar 1.240. E contar record por mtime, não por versão:
    record sem `version` no início do arquivo cai no balde errado.
  - mudança "só do lado deles" pode mudar o nosso número: a varredura 2026-12-04 só achou o medidor
    verde a 37% na hora da compactação (auto-compact perto de 400K, 2.1.334) cruzando o
    `compactMetadata` com o que o painel mostrava. Separar antes as compactações ociosas
    (`precomputed: true`), que escondem o padrão. E listar as subpastas das sessões: o layout dos
    agentes de Workflow (`subagents/workflows/wf_*/`) não estava em issue nenhuma nossa.
  - com ~5 semanas de intervalo, quatro janelas (varredura 2026-12-04: 1.008 candidatos na união).
  - o volume subiu: 2,5 semanas já pediram quatro janelas, e mesmo assim 14 consultas passaram
    de 40 resultados em alguma janela (varredura 2026-12-21; 817 candidatos na união). Na
    próxima, janelas de ~4 dias, ou dividir as consultas largas (`label vscode`, `subagent`,
    `session`, `context`) por label de área.
  - linha do CHANGELOG sobre recurso que já lemos pede teste, não leitura: a retomada de Workflow
    (2.1.345) só virou bug nosso quando rodou de verdade (`claude -p` com `resumeFromRunId`) e o
    `wf_<id>.json` foi lido a cada segundo durante a rodada nova.

Nota de método: desde o lançamento do Fable 5 (jul/2026) o repositório é dominado por um
cluster de billing ("usage credits required") com as maiores contagens de reação do período e
zero relação com a extensão. O filtro NOISE abaixo remove esse cluster antes do ranqueamento —
sem ele, o que interessa fica enterrado.
"""
import io
import json
import re
import subprocess
import sys
import time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

REPO = "anthropics/claude-code"

# Issues já conhecidas/tratadas no ROADMAP.md (validação, entregues, descartadas)
KNOWN = {
    # varredura inicial
    59195, 57019, 8723, 31243, 48741,           # validação de mercado
    61543, 58159, 516, 44779, 59900,            # itens 1-4
    28147, 24435, 23275,                        # item 5
    59412,                                      # item 6
    10366, 49095,                               # itens 7-8
    58044, 36949, 12808, 18814,                 # item 9
    60914, 64472, 58688, 35600,                 # i18n (item 12)
    34457, 59622, 59072,                        # R1
    56415, 46465, 11008, 47045, 64430,          # descartadas
    # varredura 2026-07-16
    18456, 73963, 24537, 22625, 54355,          # validação
    57230, 26581, 29928, 8985, 58243,           # validação (notificações, ordenação)
    2112,                                       # item 5 (session naming)
    28986, 76018, 77367, 76607, 62199,          # item 20
    75863, 67895, 74950, 66955, 67293,          # item 23
    74219, 33310,                               # item 23
    78147, 76218,                               # item 21
    24122, 24189, 24384, 24316, 33932,          # item 17 / descartadas
    # varredura 2026-07-25
    78327, 78324, 78555,                        # validação: l10n (item 12)
    79881, 80110, 79362,                        # validação: hook Notification (itens 14/22)
    79155, 81039, 78745, 78747,                 # validação: contexto (item 2)
    78595, 78960, 79281, 78692,                 # validação: diversos
    79078,                                      # item 22 (extensão: pergunta no painel)
    78867, 81198, 79109,                        # item 20 (reforço)
    80871, 80315, 78454,                        # item 21 (reforço)
    80099, 79571, 78466,                        # item 5 (reforço)
    79006, 79016, 78646, 79250, 79178,          # item 23 (reforço)
    78338, 78782,                               # item 23 (reforço)
    80210, 80015, 80401, 80129, 80160,          # R2
    80215, 80487, 79695, 79836, 80151,          # R2
    79298, 78821, 78578, 79122, 80434,          # R3
    80662, 80459, 80136, 78550, 78843, 78940,   # R3
    78449, 79042, 78825,                        # R4
    # varredura 2026-08-10
    83289, 83512, 82215, 83181, 84705,          # validação: statusline/usage por agente
    82766, 84028, 81801, 84368, 82603,          # validação: modelo/usage/pin/nome derivado
    84223, 81620, 84738, 81702, 83419,          # R5 (contabilidade de tokens)
    82084, 83019, 84279, 81946,                 # R3 (retenção 30 dias)
    83730, 85209, 83164, 83826,                 # R3 (índice perdido, dados intactos)
    83577, 84669, 81788, 84006, 82764,          # itens 14/22 (hook Notification)
    85534, 83848, 84981, 82617, 83627,          # item 23 (reforço)
    85129, 81270, 85161,                        # item 23 (reforço)
    82141, 82581, 85160,                        # item 21 (fontes de sessão)
    82641, 84040, 84540, 84556,                 # item 8 (grouping)
    81549,                                      # item 1 (viewer: timestamps)
    # varredura 2026-09-05 (duas janelas: >08-10 e >08-20)
    86929, 88649, 86668, 86269, 92178, 80305,   # R2 materializado (2.1.233)
    90731, 90709, 88346, 88129, 89049,          # R2 / item 21 (task store, registry)
    87081, 90708, 91075, 91232, 88211, 90018,   # validação: escopo por cwd, contexto no desktop
    86834, 87605, 89133, 90246,                 # item 20 (7º-10º casos de modelo errado)
    87053, 86082, 88503, 91996, 88830,          # itens 14/22 (foco, needs-input, hooks)
    88621, 88622, 90256,                        # item 23 (reforço)
    87716, 88510,                               # itens 6a / 3 (statusline)
    88199, 88224, 87840, 85726, 86259, 90030,   # itens 4/5/7/8 (pins, ordenação, deep link, cwd)
    87900, 89871, 85892, 90002, 88274, 87303,   # R3 (riscos nossos: mtime, stubs, metadados) + R5
    87748, 85743, 86730, 87423, 87710,          # R3 (retenção / índice perdido)
    91017, 91433, 89740,                        # R3 (índice perdido, inclusive na extensão VS Code)
    # varredura 2026-10-04 (três janelas: >09-04, >09-14 e >09-24)
    93036, 95227, 98118, 96382, 95379, 94620,   # validação: contexto, Task*, aninhamento, sessões vivas
    97634, 97588, 97473, 95823, 94575, 93324,   # item 20 (11º-16º casos de modelo errado)
    97258, 97819, 93812, 92950, 99018,          # validação: contabilidade, custo por agente, janela
    94435, 92475, 99208, 93299, 95642,          # validação: desktop/TUI, JetBrains e i18n oficiais
    93672, 98373, 94872, 95601, 97271,          # R6 (sub-agents em background)
    97978, 97763, 98696,                        # R5 (fork duplica requestId, piso de subcontagem)
    97229, 99088, 97230,                        # R4 (transcripts de 2 GiB, re-parse)
    98642, 96013, 96018, 99068, 97237,          # R3 (a fonte some ou muda de lugar)
    97665, 96950, 98564, 97316, 94808,          # R3 (escrita incompleta, stubs)
    94253, 95252, 94700, 97894, 98056, 98761, 96135,  # R3 (índice perdido)
    93675, 97903, 98095,                        # R2 / item 21 (chave de settings, task store)
    98114, 94611, 95622,                        # item 23 (agent map oficial)
    99045, 99401, 99423,                        # item 25 (Mods não desenham no VS Code)
    # varredura 2026-10-19 (duas janelas: >10-03 e >10-11)
    102094, 102151, 102288, 102305, 102279,     # validação: desktop 2.37337.1 tirou o contexto
    102254, 102356, 102615, 102204, 102176,     # idem
    102103, 102362, 102623, 102133, 100090, 99678,  # idem + agentes sem tokens/tempo
    101314, 101254, 102310, 99654, 100325,      # validação: synthetic, chat inundado, ação, picker
    100796, 102655, 100082, 103041,             # item 20 (17º-20º casos)
    103096, 99620, 102950, 103297, 102609,      # validação: estado de background errado
    102690, 101614,                             # idem
    102876, 101253, 103038, 102526,             # validação: plano/lista visível (TUI/desktop)
    100502,                                     # item 2 (janela depende do plano)
    102568, 101801, 99936,                      # item 21 (task store)
    102594, 102981, 102999,                     # item 25 (banda AbovePrompt no VS Code)
    100918, 101387, 101378, 101920,             # item 25 (pedidos de API de mods)
    99556, 102468, 100186, 100207, 99434,       # R2 (usuários descobrindo)
    103323, 102106, 99938, 99817, 100000,       # R3 (a fonte some)
    102633, 102251, 103158, 102614, 103351,     # R3 (worktree, índice, pasta movida)
    102452, 102559, 101901,                     # R4 (api-request 5x, SDK quadrático, OOM)
    102267, 100830, 100381, 100154,             # R5 (cópias entre arquivos, piso de output)
    102778, 102262, 102960, 102966,             # R6 (formatos de entrega da notificação)
    101637,                                     # descartada (fechada: endpoint de terceiro)
    # varredura 2026-11-02 (duas janelas: >10-18 e >10-26)
    103906, 105141, 104879, 105691,             # validação: extensão VS Code (árvore, pins, multi-root)
    106025, 105831, 105265, 104042, 105375,     # validação: tokens por agente, contabilidade
    104691, 106383,                             # item 20 (21º e 22º casos)
    104885, 105734, 106178, 106255, 106432,     # validação: lista persistente (desktop/TUI), update_plan
    104475, 103885, 106717, 106356,             # validação: contexto no desktop, sessões esperando
    106253, 106621,                             # validação: i18n da extensão oficial
    103856,                                     # 2.1.304 (sub-agents numa linha): pedido de reverter
    106292, 103475, 106402, 105738,             # item 2 (compactação ociosa, janela)
    103626, 104216, 103962, 105937,             # item 25 (sec-default, $.session.id)
    103959, 103989, 105874, 106320, 106291,     # item 25 (arestas de desenho)
    105934, 105919, 106198, 106737, 103593, 103771,  # item 25 (API de mods)
    104312,                                     # R1 (console piscando nos hooks)
    104123, 106326, 105500, 105450, 106663,     # R3 (a fonte some ou bifurca)
    105666, 105697, 105894,                     # R3 (dois escritores, conversa fora do arquivo)
    106728, 105484, 103567,                     # R4
    104358, 105981, 106219,                     # R5 (requests fora do transcript)
    105928, 104968, 104789, 106396,             # R6 (achado 3 e notificações)
    103849, 103357, 105207, 106295, 104665,     # R6 (superfícies oficiais erram o estado)
    # varredura 2026-12-04 (quatro janelas: >11-01, >11-09, >11-17, >11-25)
    109446, 113097, 112852, 110310,             # validação: per-agent no TUI, painel de passos, Workflow
    113740, 110679, 113140,                     # validação: lista de sessões oficial não atualiza
    112270, 110495, 110988, 109843, 108366, 109497, 111446, 108748,  # item 20 (23º a 30º casos)
    107010, 109809, 111205, 106750, 112257,     # itens 13 e 22 (última atividade, permissões)
    112866, 112724, 112188, 112794, 112862,     # lista: datas, descrição, "Task #N"
    113638, 114063, 109439, 112855, 110675, 108640,  # item 2 (auto-compact ~400K, janela)
    108319, 112032, 107829, 113236,             # validação: linha malformada, uso por sessão
    113274, 113641, 111026, 109303, 110962,     # item 25 (API de mods)
    113552, 112092, 108274,                     # R2 (Code Mode, Task* em sub-agent)
    114125, 113567, 113215, 109897, 113102, 111673, 111939, 106974,  # R3 (a fonte some, copia, vaza)
    112690, 112381,                             # R3/item 5 (UNC, CLAUDE_CONFIG_DIR)
    111197, 112011, 111709,                     # R4 (transcripts de GB)
    112874, 106863,                             # R5 (requests fora do transcript)
    111840, 111391, 110924, 108877, 112767, 112440,  # R6
    # varredura 2026-12-21 (quatro janelas: >12-03, >12-07, >12-12, >12-16)
    118165, 116327,                             # candidatas a comentário: rate_limits, tokens via gateway
    117467, 116970, 117146, 116640, 118461, 118558, 117468, 118102,  # item 2 (painel de contexto do desktop)
    114224,                                     # item 2 (statusline depois de /compact + --resume)
    116083, 115413, 117433,                     # item 13 (/workflows, árvore aninhada na TUI)
    115074, 117444, 118522,                     # itens 5 e 14 (sessão rodando)
    117394, 118618, 117476, 114345, 118256,     # R6 (sub-agent some, trava, shells, mensagens do main)
    115667, 118502,                             # item 25 (SubagentStart sem prompt, Stop com id trocado)
    118830,                                     # R4 (512 MiB)
    117992, 116531, 116529, 118615, 118776, 114196,  # R3 (gravação falha, transcripts apagados)
    118924, 116365, 116094, 117707,             # R2 (lista atrasada, auto-expand, Code Mode)
    118855,                                     # item 12 (espanhol)
}

# (rótulo, query) — todas com repo: e is:issue implícitos
QUERIES = [
    ("label vscode",        'label:platform:vscode'),
    ("label agent-view",    'label:area:agent-view'),
    ("label cost",          'label:area:cost'),
    ("label statusline",    'label:area:statusline'),
    ("label ide",           'label:area:ide'),
    ("todo (título)",       'todo in:title'),
    ("task list (título)",  '"task list" in:title'),
    ("task panel (título)", 'task panel in:title'),
    ("subagent (título)",   'subagent in:title'),
    ("sub-agent (título)",  '"sub-agent" in:title'),
    ("agent teams",         '"agent teams"'),
    ("teammate",            'teammate in:title'),
    ("token usage",         '"token usage" in:title'),
    ("context (título)",    'context in:title'),
    ("session (título)",    'session in:title'),
    ("transcript (título)", 'transcript in:title'),
    ("notification",        'notification in:title'),
    ("sidebar (título)",    'sidebar in:title'),
    ("dashboard (título)",  'dashboard in:title'),
    ("workflow (título)",   'workflow in:title'),
    ("background task",     '"background task" in:title'),
    ("observability",       'observability'),
    ("usage (título)",      'usage in:title'),
    ("agent tree",          '"agent tree" OR "mission control"'),
    ("jetbrains",           'jetbrains OR intellij in:title'),
    ("panel (título)",      'panel in:title'),
    ("modelo no vscode",    'model in:title label:platform:vscode'),
    ("extension (vscode)",  'extension in:title label:platform:vscode'),
    ("TodoWrite",           'TodoWrite'),
    ("Task* tools",         'TaskCreate OR TaskList OR TaskUpdate'),
    ("todo tools / store",  '"todo tools" OR ENABLE_TODO_TOOLS OR "task store"'),
]

# Cluster de billing do lançamento do Fable 5: alto volume, zero relação com a extensão.
NOISE = re.compile(r"usage credits|credits required|weekly (quota|allowance)|max plan|"
                   r"billed|billing|quota drain|usage limit|5-hour", re.I)

# Núcleo de escopo: o que a extensão pode ler do transcript ou exibir no painel.
CORE = re.compile(
    r"todowrite|taskcreate|taskupdate|tasklist|/todos|todo tool|"
    r"task (list|panel|view|store|id)|"
    r"transcript|\.jsonl|session file|session index|"
    r"subagent.*(model|notif|liveness|tree|view)|(model|notif|liveness).*subagent|"
    r"agent (tree|view|teams|hierarchy)|teammate|"
    r"notification hook|notify|toast|"
    r"sidebar|panel|dashboard|observab|"
    r"context (window|usage|percent)|token (usage|count)|"
    r"jetbrains|intellij|l10n|localiz|i18n|"
    r"background (task|agent|shell)|liveness|"
    r"session (name|picker|list|switch|resume|index)",
    re.I)

PER_PAGE = 40
SLEEP = 2.2  # autenticado: 30 req/min


def fetch(query, since):
    date_filter = f" created:>{since}" if since else ""
    q = f"repo:{REPO} is:issue{date_filter} {query}"
    out = subprocess.run(
        ["gh", "api", "-X", "GET", "search/issues",
         "-f", f"q={q}", "-f", "sort=reactions", "-f", "order=desc",
         "-f", f"per_page={PER_PAGE}"],
        capture_output=True, text=True, encoding="utf-8",
    )
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip()[:300])
    return json.loads(out.stdout)


def main():
    since = sys.argv[1] if len(sys.argv) > 1 else None
    print(f"Varredura de {REPO}" + (f" (created:>{since})" if since else " (histórico completo)"))

    seen, sources, totals = {}, {}, {}
    for i, (label, query) in enumerate(QUERIES):
        for attempt in range(3):
            try:
                data = fetch(query, since)
                break
            except Exception as e:
                print(f"  ! {label}: {e} (tentativa {attempt + 1})", file=sys.stderr)
                time.sleep(20)
        else:
            totals[label] = -1
            continue
        totals[label] = data.get("total_count", 0)
        for it in data.get("items", []):
            n = it["number"]
            sources.setdefault(n, []).append(label)
            if n not in seen:
                seen[n] = {
                    "number": n,
                    "title": it["title"],
                    "state": it["state"],
                    "state_reason": it.get("state_reason"),
                    "labels": [lbl["name"] for lbl in it.get("labels", [])],
                    "reactions": it.get("reactions", {}).get("total_count", 0),
                    "comments": it.get("comments", 0),
                    "created": it["created_at"][:10],
                    "body": (it.get("body") or "")[:600],
                }
        print(f"[{i + 1}/{len(QUERIES)}] {label}: total={totals[label]}, únicos={len(seen)}")
        if i < len(QUERIES) - 1:
            time.sleep(SLEEP)

    fresh = [v for k, v in seen.items() if k not in KNOWN]
    core = [it for it in fresh
            if CORE.search(it["title"] + " " + it["body"]) and not NOISE.search(it["title"])]
    core.sort(key=lambda x: (-x["reactions"], -x["comments"], x["number"]))

    with open("sweep_results.json", "w", encoding="utf-8") as f:
        json.dump({"totals_por_query": totals, "total_unicos": len(seen),
                   "ja_conhecidos": sorted(k for k in seen if k in KNOWN),
                   "candidatos": fresh, "no_nucleo": core,
                   "fontes": {str(k): v for k, v in sources.items() if k not in KNOWN}},
                  f, ensure_ascii=False, indent=2)

    print(f"\n== {len(fresh)} candidatos novos; {len(core)} no núcleo de escopo ==")
    for it in core[:80]:
        sr = f"/{it['state_reason']}" if it["state_reason"] else ""
        labs = ",".join(it["labels"][:4])
        print(f"#{it['number']:>6} [{it['state']}{sr}] r={it['reactions']:<3} "
              f"c={it['comments']:<3} ({it['created']}) {it['title'][:95]}  [{labs}]")


if __name__ == "__main__":
    main()
