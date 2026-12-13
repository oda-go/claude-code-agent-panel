# Painel dos agentes

Painel ao vivo do trabalho dos agentes do Claude Code no time: quem está usando, em qual repositório, o que cada agente está fazendo agora e quais tarefas estão em andamento. O mesmo registro vira as métricas de uso de IA: pedidos, skills, subagentes, falhas, tempo por pedido e tokens.

![Ao vivo](docs/ao-vivo.png)

## Como funciona

```
Claude Code (cada dev)                 Coletor (um servidor do time)          Navegador
┌──────────────────────┐   POST /events   ┌──────────────────────────┐   SSE    ┌────────────┐
│ hooks/send.mjs       │ ───────────────▶ │ server/ (Node + SQLite)  │ ───────▶ │ public/    │
│ async, só metadados  │                  │ /api/state  /api/metrics │          │ mapa,      │
│ fila local se offline│                  │                          │          │ tarefas,   │
└──────────────────────┘                  └──────────────────────────┘          │ métricas   │
                                                                                └────────────┘
```

- **Hooks** (`hooks/send.mjs`): rodam em segundo plano (`async: true`) nos eventos de sessão, pedido, ferramenta, subagente, tarefa, notificação e fim de turno. Nunca atrasam o agente. Se o coletor estiver fora do ar, o evento fica em `~/.claude-agent-panel/spool.jsonl` e é reenviado na próxima vez.
- **Coletor** (`server/`): Node 22 puro, sem dependências, com o SQLite nativo do Node. Guarda os eventos e mantém o estado de cada sessão e subagente.
- **Painel** (`public/`): uma página só, que atualiza ao vivo.
  - **Mapa:** cada repositório é uma sala, cada sessão é uma mesa, e os subagentes aparecem ao lado.
  - **Kanban:** mostra as sessões por estado e o progresso da lista de tarefas do agente.
  - **Atividade:** feed com o que aconteceu por último.
  - **Métricas:** resumo do período escolhido.

## Privacidade e LGPD

Por padrão (modo `metadata`), **nenhum conteúdo sai da máquina do dev**: nem prompt, nem código, nem resposta do agente, nem saída de comando. O hook envia apenas:

| Evento | O que vai para o coletor |
|---|---|
| Pedido | Só o tamanho do texto (número de caracteres) |
| Leitura ou edição de arquivo | Caminho relativo ao repositório |
| Comando no terminal | Só o comando principal, como `npm test` ou `git commit` |
| Skill ou subagente | Nome, mais a descrição curta da tarefa do subagente |
| Lista de tarefas do agente | Título de cada item e o estado |
| Fim de turno | Tokens por modelo, lidos do transcript local |

Também vão o e-mail do git (ou `PANEL_USER`), o nome do repositório e a branch.

O modo `full` (`--capture full`) inclui trechos curtos do prompt e da resposta. Só ligue com o aval do time e do jurídico.

## Começar em 2 minutos (demonstração local)

```bash
PANEL_TOKEN=demo npm start                         # coletor + painel em http://localhost:4317
PANEL_TOKEN=demo npm run simulate -- --history 14  # 14 dias de histórico de exemplo
PANEL_TOKEN=demo npm run simulate -- --live        # sessões acontecendo agora
```

## Colocar no ar para o time

1. **Suba o coletor** num servidor que o time alcance:

   ```bash
   cp .env.example .env    # defina PANEL_TOKEN (e PANEL_VIEW_TOKEN para proteger o painel)
   docker compose up -d
   ```

2. **Instale os hooks em cada máquina** (Node 22.13+). Clone este repositório num lugar fixo e rode:

   ```bash
   node scripts/install-hooks.mjs --url https://painel.suaempresa --token SEU_TOKEN
   ```

   Isso grava os hooks em `~/.claude/settings.json`, sem apagar outros hooks e deixando uma cópia `.bak`. Também grava a URL e o token em `~/.claude-agent-panel/config.json`. Para valer só num repositório, use `--scope project --project /caminho/do/repo`. Para remover, use `--uninstall`.

3. Abra uma sessão nova do Claude Code e acompanhe em `https://painel.suaempresa/?key=PANEL_VIEW_TOKEN`.

## Configuração

| Variável | Onde | Padrão | Para quê |
|---|---|---|---|
| `PANEL_TOKEN` | coletor e hooks | vazio | Token que os hooks enviam. Defina sempre em produção. |
| `PANEL_VIEW_TOKEN` | coletor | vazio | Chave para abrir o painel (`?key=`) |
| `PANEL_PORT` | coletor | 4317 | Porta HTTP |
| `PANEL_DB` | coletor | `data/panel.db` | Arquivo do banco |
| `PANEL_TZ` | coletor | America/Sao_Paulo | Fuso usado para "hoje" e os dias |
| `PANEL_RETENTION_DAYS` | coletor | 90 | Dias de eventos guardados |
| `PANEL_PRICING` | coletor | vazio | JSON de preços por modelo para estimar custo. Veja `pricing.example.json` |
| `PANEL_URL` | hooks | `http://localhost:4317` | Endereço do coletor |
| `PANEL_USER` | hooks | e-mail do git | Nome de quem está usando |
| `PANEL_CAPTURE` | hooks | `metadata` | `metadata` ou `full` |

## Métricas

![Métricas](docs/metricas.png)

| Métrica | De onde vem |
|---|---|
| Pedidos, sessões e pessoas por dia | `UserPromptSubmit`, `SessionStart` |
| Tempo e ferramentas por pedido (mediana) | Do pedido até o `Stop` |
| Skills e subagentes mais usados | Ferramenta `Skill` e `SubagentStart` |
| Falhas por ferramenta e tempo médio | `PostToolUseFailure` e `duration_ms` |
| Pedidos de permissão | `Notification` do tipo `permission_prompt` |
| Tokens e custo por modelo | `message.usage` do transcript, lido localmente no `Stop` |

Os dados também estão disponíveis em JSON: `GET /api/state` (ao vivo) e `GET /api/metrics?days=14`.

## Desenvolvimento

```bash
npm test      # testes (node:test)
npm run dev   # coletor reiniciando a cada mudança
```

Estrutura:
- `hooks/`: hook do Claude Code
- `lib/`: redução a metadados, leitura de tokens, rótulos
- `server/`: coletor e banco
- `public/`: painel
- `scripts/`: instalador e simulador
- `test/`: testes
