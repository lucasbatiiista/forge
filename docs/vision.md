# Forge — Visão Geral

> Status: rascunho v1 — construído via entrevista
> Vocabulário: ver [`GLOSSARY.md`](../GLOSSARY.md)
> Última atualização: 2026-11-07

## 1. Problema

Desenvolver com agentes hoje tende a dois extremos:

- **One-shot / vibe coding:** a cada feature o dev conversa com o chat, pede, corrige, pede de novo. Não há estrutura, rastreabilidade nem verificação objetiva. O resultado depende da sessão.
- **Pipelines documentais (BMAD, Spec Kit, Kiro):** imitam o organograma humano (PM → arquiteto → scrum → dev) e geram camadas de prosa em sequência linear (waterfall). Cada transformação feita por LLM perde ou inventa informação, e a realidade só aparece no fim.

## 2. Proposta

**Forge** é uma ferramenta de desenvolvimento de software agêntico que substitui o one-shot por um **loop estruturado em torno de uma intenção viva**, com profundidade adaptada à incerteza e ao risco de cada pedido.

O Forge também é um **gestor do harness do dev**: skills, plugins, hooks e MCPs, globais e por projeto, em vários agentes, ligados às etapas do fluxo que os usam.

O Forge **não chama LLMs diretamente**. Ele orquestra os agentes que o dev já assina (Claude Code, Codex, Antigravity CLI), sem API keys.

## 3. Princípios

1. **Desenhar para os limites do agente, não para o organograma humano.** Os limites reais são contexto, verificação e deriva. Os papéis são definidos pela função, não por cargo.
2. **Spec executável acima de prosa.** Os critérios de aceite são testes reais. A prosa só registra a intenção e o porquê, em uma página.
3. **Mostrar antes de especificar.** Quando há incerteza, um protótipo descartável vem antes da spec.
4. **Profundidade adaptativa.** O processo escala com incerteza × risco. Um bugfix não precisa de PRD.
5. **Decomposição just-in-time.** Planeja-se a **próxima fronteira** de fatias (as que já têm os pré-requisitos prontos, em paralelo quando são independentes), executa-se e replaneja-se. O backlog é só um esboço.
6. **Feito ≠ resolvido.** O ciclo fecha com uma avaliação contra a intenção, não com "tarefas concluídas".
7. **Documentos são memória e contrato, não etapas.**
8. **Determinístico antes de LLM.** Tudo que pode ser verificado por máquina (testes, tipos, lint) é, e o LLM julga só o resto.

## 4. O loop

```
        ┌──────────────── Intenção (1 página, viva) ◄──────────────┐
        ▼                                                          │
  Próxima fronteira  ──► Spec executável ──► Execução ──► Avaliação ┘
  (o menor passo que       (slice.md +                     (vs. intenção,
   reduz a maior            testes que falham)              com o humano)
   incerteza)
```

A pergunta de cada ciclo é: **qual é o menor passo que reduz a maior incerteza agora?**

### 4.1 Mecanismos por limite

| Limite | Mecanismo |
|---|---|
| **Contexto** | Cada fatia recebe um *context pack* (trecho da intenção + spec da fatia + mapa do código relevante + restrições). O executor começa limpo a cada fatia. |
| **Contexto (vocabulário)** | Um `GLOSSARY.md` do projeto entra em todo context pack, para que todos os papéis usem os mesmos termos. |
| **Verificação** | Nenhuma fatia começa sem testes que falham. O verifier é separado do executor. Os gates objetivos vêm antes do gate humano. **Os testes da spec ficam travados:** o daemon guarda o hash dos arquivos de teste escritos pelo specifier, e o verifier rejeita qualquer diff do executor que os altere, a menos que o specifier reabra a spec. Sem isso, o executor poderia "passar" enfraquecendo os testes. |
| **Deriva** | A intenção fica fixada e só muda por alteração explícita aprovada. A avaliação compara o resultado com a intenção. Decisões ficam registradas (log da unidade de trabalho + ADRs do projeto, §4.3). |

### 4.2 Papéis (funcionais)

| Papel | Função | Modo |
|---|---|---|
| Triager | Sugere a trilha com justificativa | Interativo |
| Interviewer | Extrai a intenção e as restrições | Interativo |
| Prototyper | Gera um protótipo descartável | Headless |
| Planner | Define a próxima fronteira de fatias | Headless |
| Specifier | Escreve `slice.md` + testes que falham | Headless |
| Executor | Implementa a fatia no worktree | Headless |
| Verifier | Roda os gates objetivos e julga o que não é verificável por máquina | Headless |
| Evaluator | Conduz a avaliação com o dev contra a intenção | Interativo |
| Curator | Gerencia o harness | Daemon (sem LLM) |

### 4.3 Protocolo de entrevista (Interviewer)

Baseado nas skills [`grilling`](https://github.com/mattpocock/skills/tree/main/skills/productivity/grilling) e [`domain-modeling`](https://github.com/mattpocock/skills/tree/main/skills/engineering/domain-modeling) de Matt Pocock, adaptadas ao loop:

- **Árvore de decisões + fronteira.** Cada decisão abre as decisões que dependem dela. A cada rodada, o interviewer pergunta toda a **fronteira** (as decisões cujos pré-requisitos já estão resolvidos), numeradas e com resposta recomendada, redigidas de modo que "sim" aceite a recomendação.
- **Fatos são do agente, decisões são do dev.** O que pode ser descoberto no código ou no ambiente o agente descobre sozinho, sem perguntar.
- **A árvore é estado do Forge.** No Forge, a árvore fica salva em `.forge/` (diferente da skill original, em que ela vive só na conversa). Isso permite retomar em outra sessão ou agente, mostrar as perguntas abertas na UI e responder por qualquer superfície.
- **Limitada pela trilha.** O grilling original vai até esvaziar a fronteira. No Forge, Patch quase não tem entrevista, Feature cobre só as decisões que bloqueiam a intenção e Discovery vai mais fundo.
- **Saída obrigatória:** a entrevista termina em `intent.md` aprovado (gate), não só em "entendimento compartilhado".
- **Glossário vivo:** termos resolvidos entram em `GLOSSARY.md` na hora, e o interviewer confronta o dev quando um termo conflita com o glossário ou com o código.
- **ADRs com critério:** só quando a decisão é difícil de reverter, surpreendente sem contexto **e** resultado de um trade-off real. Ficam em `docs/adr/`, no nível do projeto, separados do log da unidade de trabalho.

## 5. Trilhas

Na entrada, o Forge **sugere** a trilha com justificativa e o dev **confirma** ou troca.

| Trilha | Quando | Fluxo | Gates humanos |
|---|---|---|---|
| **Patch** | Bug ou ajuste pequeno | Teste que falha → execução → verificação | Avaliação |
| **Feature** | Domínio conhecido | Entrevista curta → intenção → fatias | Intenção + avaliação |
| **Discovery** | Alta incerteza | Entrevista → protótipo → reação → intenção → fatias | Reação ao protótipo + intenção + avaliação |

- A trilha pode **escalar no meio do caminho** (patch → feature → discovery) sem recomeçar.
- Os gates objetivos (testes, tipos, lint) são sempre automáticos e bloqueiam o avanço.

## 6. Modelo de execução sem API key

O Forge é máquina de estados mais verificação mais harness. Todo trabalho cognitivo é delegado a agentes via assinatura, de dois modos.

### 6.1 Modo interativo: o agente dirige, o Forge guarda o estado

Triagem, entrevista, reação a protótipo e avaliação acontecem **na sessão de chat normal** do agente. O Forge entra nela como:

- **Servidor MCP do Forge:** `forge_status`, `forge_get_context_pack`, `forge_save_intent`, `forge_advance`, `forge_request_gate` etc. O daemon valida todas as transições.
- **Skills/comandos do Forge:** `/forge:start`, `/forge:interview`, `/forge:evaluate` etc., instalados pelo próprio Forge via gestão de harness.

### 6.2 Modo headless: o Forge dirige, o agente executa

| Agente | Headless |
|---|---|
| Claude Code | `claude -p` com `--output-format stream-json` |
| Codex | `codex exec` |
| Antigravity CLI | `agy -p` com `--output-format stream-json` |

O adaptador de cada agente normaliza invocação, streaming de eventos, permissões e retomada de sessão.

### 6.3 Consequências

- **Consciente de cota:** o daemon controla o paralelismo e, no futuro, mostra o consumo e distribui etapas entre agentes.
- **Termos de uso:** ver §6.5. Resumo: o Claude Code está ok para uso pessoal, o Antigravity tem risco alto no modo headless orquestrado e o Codex ainda não foi verificado.

### 6.4 Spike: Claude Code headless via assinatura (2026-11-07)

Executado neste ambiente (WSL, Claude Code 2.1.319, sem `ANTHROPIC_API_KEY`):

```
claude -p "responda apenas: ok" --output-format stream-json --verbose
```

- Evento `system/init` com `apiKeySource: "none"`: autenticação pela assinatura.
- O init expõe `session_id`, `model`, `permissionMode`, a lista de `tools` e os MCPs ativos. Isso é útil para o **inventário de harness**, porque mostra o que está realmente carregado na sessão.
- Os eventos `assistant`, `rate_limit_event` e `result` (`subtype: success`, `result: "ok"`, `total_cost_usd`) vêm como JSON por linha e são fáceis de parsear. O `rate_limit_event` ajuda no controle de cota.
- **Conclusão:** o modo headless sem API key funciona para o Claude Code.

### 6.4.1 Spike: Antigravity CLI (`agy`) headless (2026-11-07)

O Antigravity CLI substitui o Gemini CLI. Executado com `agy` 1.5.3 (`~/.local/bin/agy`), sem variáveis `GEMINI_*`/`GOOGLE_*`:

```
agy -p "responda apenas: ok" --output-format stream-json
```

- Funciona pela conta Google, sem API key. Status `SUCCESS` em cerca de 9 s.
- O schema dos eventos **é diferente do Claude Code**: `event: init` (com `conversation_id`, `tools`, `permission_mode`), depois `step_update` (com `text_delta` e `usage` em tokens) e `result`. O adaptador precisa normalizar isso.
- Flags relevantes para o adaptador: `--mode` (accept-edits | auto | plan), `--sandbox`, `--settings` (JSON por sessão, útil para provisionamento por chamada), `--conversation` (retomada), `--json-schema` (saída estruturada), `--input-format stream-json` (vários turnos por stdin), `--add-dir`.
- `agy mcp` e `agy plugin` gerenciam MCPs e plugins, o que serve de base para o harness desse agente.
- **`agy acp`** sobe um servidor do **Agent Client Protocol** (stdio). O ACP é um protocolo aberto para clientes conduzirem agentes, e é candidato a camada comum de adaptadores (avaliar se Claude Code e Codex também têm suporte).
- `agy models` lista modelos Gemini e também Claude, servidos pela conta Google.

### 6.5 Termos de uso (pesquisa em 2026-11-07, não é parecer jurídico)

| Agente | Situação para o Forge | Fonte |
|---|---|---|
| **Claude Code** | **Ok para uso pessoal.** A página oficial diz que OAuth de assinatura é para "ordinary use of Claude Code" e que não impede "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". É proibido: modificar o binário, extrair, guardar ou intermediar tokens, usar o OAuth no Agent SDK ou em outro produto, e revender uso. Os limites anunciados assumem "ordinary, individual usage", então o **paralelismo total (D28) precisa de teto conservador**. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (lido direto) |
| **Antigravity (`agy`)** | **Risco alto para o modo headless orquestrado.** Segundo relatos no fórum oficial (não li o FAQ diretamente), o FAQ foi atualizado em out/2026: em planos de consumidor, não há forma suportada de "invoke, wrap, or orchestrate" o `agy` a partir de um agente de terceiros, com risco de suspensão automática. Rodar `agy -p` de scripts próprios é visto como ok, e o Forge fica numa zona cinzenta. | [Fórum Google AI](https://discuss.ai.google.dev/t/headless-agy-runs-launched-by-a-script-from-another-ai-coding-tool-within-the-additional-terms/185494), [FAQ via fórum](https://discuss.ai.google.dev/t/is-invoking-the-official-agy-cli-in-headless-mode-from-a-local-ai-coding-assistant-allowed-on-an-individual-google-ai-account/185992) |
| **Codex** | **Não verificado.** O `codex exec` funciona com o login do ChatGPT, mas os exemplos oficiais de CI usam API key, e fontes secundárias dizem que o plano é para uso interativo. Ler os Terms of Use da OpenAI antes de implementar o adaptador. | [Codex com plano ChatGPT](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), [Codex CLI](https://github.com/openai/codex) |

**Consequências para o desenho:**

- **O modo interativo é o caminho seguro em todos os provedores:** o dev abre o agente e o agente chama o MCP do Forge. Quem é "orquestrado" é o Forge, não o agente.
- **Headless por provedor:** o adaptador declara se o headless via assinatura é permitido. Para Antigravity (e talvez Codex), o headless só roda com **API key do dev** ou fica desativado; sem isso, o agente fica restrito ao modo interativo.
- **Nome:** o Forge pode dizer que "roda Claude Code", mas não pode usar os nomes ou logos da Anthropic, OpenAI ou Google no próprio nome ou na marca.
- Reavaliar tudo isto antes da abertura pública (D39).

## 7. Gestão de harness

| Capacidade | Descrição |
|---|---|
| **Inventário** | Skills, plugins, hooks e MCPs ativos, globais e por projeto, por agente |
| **Diagnóstico** | Duplicatas, conflitos, itens instalados e não usados |
| **Biblioteca local** | Fonte única do dev (ex.: `~/.forge/library`), sincronizada para cada agente e projeto, no estilo do skillshare |
| **Bundle do Forge** | Skills e o servidor MCP de que o loop precisa, distribuídos com o Forge |
| **Provisionamento por fluxo** | Cada papel declara seus requisitos, e o Forge verifica e ativa o que falta antes da etapa. **Headless:** provisionado por chamada (`--mcp-config`, settings, skills). **Interativo:** agentes carregam MCPs, skills e plugins no início da sessão, então não dá para injetar no meio da conversa. O Forge pré-provisiona o que as etapas interativas precisam e, se faltar algo, pede para reiniciar a sessão |
| **Multi-agente** | Traduz cada item para o formato de cada agente (Claude Code, Codex, Antigravity etc.) |

## 8. Arquitetura

```
   ┌─────────┐   ┌──────────┐   ┌───────────────┐   ┌────────────┐
   │   CLI   │   │  UI web  │   │ painel herdr  │   │ app nativo │
   └────┬────┘   └────┬─────┘   └──────┬────────┘   └─────┬──────┘
        └─────────────┴──── HTTP/WS ───┴──────────────────┘
                              │
                 ┌────────────▼─────────────┐
                 │   forged (daemon, Bun)   │
                 │  loop · triagem · gates  │◄── MCP ── agente em sessão
                 │  harness · worktrees     │           interativa
                 └──┬──────────────┬────────┘
                    │              │
            .forge/ (repo)   adaptadores headless
                             (Claude Code → Codex → Antigravity)
```

- **Core:** daemon local `forged` em TypeScript (Bun), com API HTTP/WebSocket. A CLI sobe o daemon sob demanda.
- **Superfícies:** clientes finos. Tudo pode ser visto **e controlado** de qualquer superfície.
- **herdr:** só superfície. É um mod/painel com a etapa atual do loop e o harness ativo, sem uso do herdr-core como runtime.
- **Isolamento:** git worktree + branch por fatia, com merge após a avaliação.

## 9. Estado em `.forge/` (proposta)

```
GLOSSARY.md                # vocabulário do domínio (lazy)
docs/adr/                  # decisões de projeto (lazy, com critério)
.forge/
  config.yaml              # gates por trilha, agentes, comandos de verificação
  harness.yaml             # requisitos de harness do projeto
  work/
    <id>-<slug>/           # uma unidade de trabalho (um pedido)
      intent.md            # intenção viva (1 página) — gate humano
      track.yaml           # trilha atual + histórico de escalonamentos
      interview.yaml       # árvore de decisões, fronteira, respostas
      log.md               # log de decisões da unidade de trabalho
      prototype/           # (discovery) notas e reação ao protótipo
      slices/
        01-<slug>/
          slice.md         # objetivo, escopo, critérios Given/When/Then
          context.md       # context pack gerado
          spec-lock.json   # hashes dos testes da spec
          verify.json      # resultado dos gates objetivos
          evaluation.md    # avaliação contra a intenção
```

**Posse do estado vs. worktrees.** Como cada fatia roda num worktree com branch própria, uma cópia de `.forge/` em cada branch ficaria desatualizada e geraria conflito no merge. Regras:

- **Só o daemon escreve `.forge/`**, e sempre no checkout principal. Agentes alteram o estado só via MCP.
- Specifier e executor escrevem **código e testes do projeto** no worktree da fatia, nunca `.forge/`. O verifier rejeita diffs de fatia que toquem `.forge/`.
- O context pack é entregue ao executor fora do worktree (via MCP/prompt), não como arquivo na branch.
- Os testes da spec vivem no código do projeto. O `slice.md` os referencia e o `spec-lock.json` guarda os hashes.

## 10. Decisões tomadas

| # | Decisão | Escolha |
|---|---|---|
| D1 | Superfícies | CLI, UI, app nativo e mod para o herdr |
| D2 | Agentes | Multi-agente |
| D3 | Estado | `.forge/` no repo como fonte da verdade; sync com tracker no futuro |
| D4 | Doc de visão | `docs/vision.md` neste repo |
| D5 | MVP: superfícies | Core + CLI + UI |
| D6 | Triagem | Sugere + dev confirma |
| D7 | Escopo do harness | Inventário + diagnóstico + instalar/sincronizar + provisionar por fluxo |
| D8 | Mod herdr | Painel com etapa do loop e harness ativo (skills, hooks, plugins, MCPs) |
| D9 | Relação com o herdr | Independente, só superfície |
| D10 | Core | Daemon local + API HTTP/WS |
| D11 | Stack | TypeScript (Bun) |
| D12 | Usuário inicial | Dev solo (o autor primeiro) |
| D13 | LLM | Sem API key; agentes via assinatura (§6) |
| D14 | 1º adaptador | Claude Code |
| D15 | Gates humanos | Intenção + avaliação (+ reação ao protótipo em discovery) |
| D16 | Isolamento | Git worktree por fatia |
| D17 | UI do MVP | Estado do loop (com gates) + harness |
| D18 | Trilhas no MVP | Patch, Feature e Discovery |
| D19 | Spec | `slice.md` + testes reais que falham, escritos antes da execução |
| D20 | Tracker | Nenhum no MVP. Depois: GitHub Issues, GitLab Issues, Jira |
| D21 | Fontes do harness | Bundle do Forge (skills do loop) + biblioteca local do dev (estilo skillshare) |
| D22 | Protocolo de entrevista | Grilling (árvore + fronteira + recomendação) + domain-modeling (glossário + ADRs), adaptados: árvore persistida, limitada pela trilha, saída em `intent.md` (§4.3) |
| D23 | Posse do estado | Só o daemon escreve `.forge/`, no checkout principal; worktrees só recebem código e testes (§9) |
| D24 | Integridade da spec | Testes da spec travados por hash; o executor não pode alterá-los (§4.1) |
| D25 | Protótipo no MVP | O prototyper sobe o protótipo e o Forge entrega a URL/comando. O dev abre no browser e a reação é registrada no chat. A avaliação visual na UI vem depois |
| D26 | Controle pelas superfícies | No MVP, UI e CLI **veem tudo e aprovam ou rejeitam gates**. Entrevista e avaliação são conduzidas só no chat do agente |
| D27 | Integração | **PR por fatia.** Exige criar PRs já no MVP, via `gh`/`glab` CLI, sem sync de issues. O sync de tracker (D20) continua fora |
| D28 | Paralelismo | **Total:** o planner propõe a fronteira de fatias independentes, que rodam em worktrees paralelos (§11.1) |
| D29 | Gate de avaliação | **A aprovação do PR é o gate.** Aprovar ou mergear libera; "request changes" devolve a fatia ao executor com os comentários |
| D30 | `intent.md` | Seções fixas: Problema, Resultado esperado, Critérios de sucesso (verificáveis), Fora de escopo, Restrições e Perguntas abertas. Máximo de uma página |
| D31 | Mapa do código | O planner declara os arquivos/módulos previstos de cada fatia (o que também detecta conflitos entre fatias paralelas), e o executor explora a partir daí. Sem índice no MVP |
| D32 | Skills de entrevista | Skills próprias do Forge (interview, glossary) inspiradas em grilling/domain-modeling, integradas ao MCP e ao estado, com crédito às originais |
| D33 | Avaliação final | Quando a fronteira esvazia, o Evaluator conduz no chat uma checagem item a item dos critérios de sucesso do `intent.md`. Se algo falta, ele gera novas fatias; se tudo foi atendido, a unidade de trabalho fecha |
| D34 | Permissões headless | Allowlist por projeto em `.forge/config.yaml`: edição de arquivos só no worktree, mais os comandos listados (testes, build, lint, pacotes). Qualquer outro comando falha e é reportado. Sem bypass total |
| D35 | Falha de fatia | O executor tenta de novo com o feedback do verifier até N vezes (padrão 3). Depois, a fatia vira gate humano: reabrir a spec, dividir a fatia ou escalar a trilha |
| D36 | Mudança de intenção | O planner classifica cada fatia em execução ou com PR aberto como intacta, a ajustar ou obsoleta. O dev confirma, e o PR das obsoletas é fechado |
| D37 | Onboarding | `forge init`: detecta stack e comandos, gera `.forge/config.yaml`, faz o inventário do harness e propõe um `GLOSSARY.md` inicial a partir do código para revisão. ADRs só quando surgirem |
| D38 | Nomes | Forge, daemon `forged`, CLI `forge`. Comandos espelham o glossário: `forge init`, `forge start`, `forge status`, `forge harness` |
| D39 | Distribuição | Privado agora; abertura e licença depois que o MVP se provar. Os termos de uso headless precisam estar resolvidos antes de abrir |
| D40 | Dogfooding | Construir à mão só o loop mínimo (Fase 0) e desenvolver o resto do Forge pelo próprio Forge (§11.2) |

## 11. MVP

**Dentro:**
- Daemon `forged` + CLI + UI web (estado do loop, aprovação de gates, harness)
- As três trilhas, com triagem sugerida
- Adaptador Claude Code: modo interativo (MCP + skills) e headless (`claude -p`)
- Worktree por fatia, fatias paralelas, PR por fatia (`gh`/`glab`), gates objetivos configuráveis
- Protótipo de Discovery entregue por URL
- Harness: inventário, diagnóstico, biblioteca local, bundle do Forge e provisionamento para o Claude Code
- `forge init` com bootstrap leve, avaliação final da unidade de trabalho, retentativas e reavaliação de impacto quando a intenção muda

**Fora (próximas versões):**
- Adaptadores Codex e Antigravity (headless só onde os termos permitirem, §6.5)
- Mod herdr e app nativo
- Avaliação visual na UI e painel de cota
- Sync com GitHub, GitLab e Jira
- Uso por times

### 11.1 Fatias paralelas + PR por fatia: consequências

- **Fronteira de fatias:** o planner usa a mesma lógica do grilling. Ele planeja só as fatias cujas dependências já foram mergeadas, e as independentes rodam em paralelo.
- **Base de cada fatia:** fatias independentes partem da mesma base. Uma fatia que depende de outra só entra na fronteira depois que o PR da dependência é mergeado, o que evita stacked PRs no MVP.
- **Conflitos:** fatias paralelas podem tocar os mesmos arquivos. O planner declara os arquivos/módulos previstos de cada fatia e evita colocar fatias sobrepostas na mesma fronteira. Se houver conflito no PR, a fatia volta para o executor com rebase.
- **Cota:** o daemon limita a concorrência (configurável), porque o paralelismo total consome a assinatura mais rápido.
- **Gate de avaliação por fatia = revisão do PR (D29).** O Forge observa o PR: aprovar ou mergear libera o gate, e "request changes" devolve a fatia ao executor com os comentários.

### 11.2 Fase 0: loop mínimo construído à mão (dogfooding)

O suficiente para o Forge começar a desenvolver a si mesmo:

- `forged` com o estado em `.forge/` e a API mínima
- CLI: `forge init`, `forge start`, `forge status`, aprovação de gates
- Servidor MCP + skill de interview para o modo interativo (Claude Code)
- Trilhas **Patch e Feature** em headless: specifier → executor → verifier, com trava da spec
- Worktree por fatia + PR via `gh`; gate de avaliação lido do PR
- Fatias sequenciais (o paralelismo vem depois, já pelo próprio Forge)

Todo o resto do MVP (UI, Discovery, paralelismo, harness completo) é construído **como unidades de trabalho do Forge**, em `~/projects/forge`.

## 12. Lacunas em aberto

Decisões de produto: nenhuma em aberto no momento (D1–D40).

Fatos a levantar (cabem ao agente, não ao dev):

- [x] Termos de uso: Claude Code ok para uso pessoal; Antigravity arriscado em headless orquestrado; Codex pendente (§6.5)
- [x] Spike headless com Antigravity (`agy`) (§6.4.1)
- [ ] Ler os Terms of Use da OpenAI e o FAQ oficial do Antigravity diretamente
- [ ] Spike headless com Codex (CLI não instalada)
- [ ] Avaliar o ACP (Agent Client Protocol) como camada comum de adaptadores
- [ ] Instalar Bun (não instalado) antes da Fase 0
- [ ] Criar o repo privado no GitHub e fazer o push (o auto mode bloqueou: o dev precisa aprovar)
