# Forge — Visão Geral

> Status: rascunho v2 — construído via entrevista
> Vocabulário: ver [`GLOSSARY.md`](../GLOSSARY.md)
> Última atualização: 2026-11-07

## 1. Problema

Desenvolver com agentes hoje tende a dois extremos:

- **One-shot / vibe coding:** a cada funcionalidade o dev conversa com o chat, pede, corrige, pede de novo. Não há estrutura, rastreabilidade nem verificação objetiva. O resultado chega "quase certo" (66% dos devs citam essa frustração, segundo a pesquisa do Stack Overflow).
- **Pipelines documentais lineares (BMAD, Spec Kit, Kiro):** geram camadas de documentos em sequência rígida. Cada transformação feita por LLM pode perder ou inventar informação, e os documentos desatualizam assim que a execução encontra a realidade.

O Forge mantém o que os documentos têm de valioso (humanos conseguem ler, revisar e validar antes de executar) e corrige o que dá errado: documentos **vivos**, **rastreáveis** entre si e com **profundidade proporcional** à incerteza e ao risco do pedido.

## 2. Proposta

**Forge** é uma ferramenta de desenvolvimento de software agêntico que substitui o one-shot por um **fluxo estruturado**: entrevista → pesquisa → PRD → Spec → fatias pequenas executadas e verificadas → avaliação. O fluxo tem **gates humanos onde errar ainda é barato** e se repete em loop quando a realidade diverge do planejado.

O Forge também é um **gestor do harness do dev**: skills, plugins, hooks e MCPs, globais e por projeto, em vários agentes, ligados às etapas do fluxo que os usam.

O Forge **não chama LLMs diretamente**. Ele orquestra os agentes que o dev já assina (Claude Code, Codex, Antigravity CLI), sem API keys.

## 3. Princípios

1. **Quanto antes um erro é descoberto, mais barato.** Os gates humanos ficam onde corrigir custa pouco: produto no PRD, abordagem técnica na Spec, antes de gastar execução.
2. **Documentos para humanos, testes para máquinas.** PRD e Spec são documentos legíveis e revisáveis por pessoas. Os critérios de aceite viram testes reais que a máquina verifica.
3. **Documentos vivos e rastreáveis.** Requisitos (`R*`) e critérios (`C*`) do PRD são referenciados pela Spec, pelas fatias e pelos testes. Quando a execução revela divergência, o documento é atualizado e reaprovado, nunca ignorado.
4. **Profundidade adaptativa.** O processo escala com incerteza × risco. Um bugfix não precisa de PRD.
5. **Fatos externos, não memória do modelo.** Documentação de APIs, versões de bibliotecas e schemas são pesquisados e citados, não adivinhados.
6. **Mostrar antes de especificar.** Quando há alta incerteza, um protótipo descartável vem antes do PRD.
7. **Fatias pequenas.** Cada fatia cabe numa revisão humana (≈ 500 linhas de lógica no máximo).
8. **Desenhar para os limites do agente.** Os limites reais são contexto, verificação e deriva. Os papéis são definidos pela função.
9. **Determinístico antes de LLM.** Tudo que pode ser verificado por máquina (testes, tipos, lint, CI, tamanho, cobertura de rastreabilidade) é, e o LLM julga só o resto.
10. **Feito ≠ resolvido.** A unidade de trabalho só fecha com uma avaliação final contra o PRD.

## 4. O fluxo

```
 Triagem ─► Entrevista ─► Pesquisa ─► [Protótipo] ─► PRD ─► Spec ─┐
                                        (discovery)   ▲gate   ▲gate │
                                                       │       │    ▼
                            divergência atualiza ──────┴───────┤  Fronteira de fatias
                            e reaprova o documento             │    │ (paralelas, ≤ 500 linhas)
                                                               │    ▼
                                                               │  Testes que falham (travados)
                                                               │    ▼
                                                               │  Execução ─► Verificação
                                                               │    ▼          (local + CI)
                                                               └── PR ▲gate ─► próxima fronteira
                                                                    │
                                                    fronteira vazia ▼
                                                    Avaliação final vs. PRD ▲gate
```

### 4.1 Mecanismos por limite

| Limite | Mecanismo |
|---|---|
| **Contexto** | Cada fatia recebe um *context pack*: trechos do PRD e da Spec referenciados pela fatia, fatos do `research.md`, `GLOSSARY.md`, arquivos previstos e restrições. O executor começa limpo a cada fatia. |
| **Verificação** | Nenhuma fatia começa sem testes que falham. Os testes ficam **travados por hash**: o verifier rejeita qualquer diff do executor que os altere. O verifier é separado do executor. Gates objetivos: testes, tipos, lint, CI do PR, tamanho da fatia e trava dos testes. |
| **Deriva** | PRD e Spec só mudam por alteração explícita e reaprovada. A **rastreabilidade** (`R*`/`C*` → seções da Spec → fatias → testes) permite ao daemon checar a cobertura: todo critério precisa estar coberto por alguma fatia e algum teste. Decisões ficam no log da unidade e, quando cabe, em ADRs. |

### 4.2 Papéis (funcionais)

| Papel | Função | Modo |
|---|---|---|
| Triager | Sugere a trilha com justificativa | Interativo |
| Interviewer | Conduz a entrevista (árvore de decisões) e redige o PRD | Interativo |
| Researcher | Levanta fatos internos (código, schema) e externos (docs, versões) com fontes em `research.md` | Headless |
| Prototyper | Gera um protótipo descartável (Discovery) | Headless |
| Specifier | Escreve a Spec a partir do PRD + pesquisa | Headless |
| Planner | Define a fronteira de fatias a partir da Spec e escreve cada `slice.md` | Headless |
| Test author | Escreve os testes que falham de cada fatia (depois travados) | Headless |
| Executor | Implementa a fatia no worktree | Headless |
| Verifier | Roda os gates objetivos e julga o que não é verificável por máquina | Headless |
| Evaluator | Conduz a avaliação final com o dev contra o PRD | Interativo |
| Curator | Gerencia o harness | Daemon (sem LLM) |

### 4.3 Protocolo de entrevista (Interviewer)

Baseado nas skills [`grilling`](https://github.com/mattpocock/skills/tree/main/skills/productivity/grilling) e [`domain-modeling`](https://github.com/mattpocock/skills/tree/main/skills/engineering/domain-modeling) de Matt Pocock, adaptadas:

- **Árvore de decisões + fronteira.** A cada rodada, o interviewer pergunta todas as decisões cujos pré-requisitos já estão resolvidos, numeradas e com resposta recomendada, redigidas de modo que "sim" aceite a recomendação.
- **Fatos são do agente, decisões são do dev.** Fatos que exigem levantamento são delegados ao Researcher, sem bloquear as perguntas que não dependem deles.
- **A árvore é estado do Forge** (`interview.yaml`): retomável em outra sessão ou agente e visível em qualquer superfície.
- **Limitada pela trilha.** Patch quase não tem entrevista; Feature cobre o que bloqueia o PRD; Discovery vai mais fundo.
- **Saída:** o PRD, redigido pelo Interviewer, submetido ao gate.
- **Glossário vivo** (`GLOSSARY.md`) e **ADRs com critério** (difícil de reverter, surpreendente sem contexto **e** fruto de um trade-off real).

### 4.4 Documentos

**PRD (`prd.md`)**: o quê e por quê, revisado pelo dev como dono do produto.

1. Contexto e problema
2. Usuários e perspectiva: quem usa e como a funcionalidade se comporta e se apresenta para essa pessoa
3. Objetivos e métricas de sucesso
4. Requisitos (`R1…`), cada um com critérios de aceite verificáveis (`C1…`)
5. Fora de escopo
6. Restrições
7. Riscos e perguntas abertas

**Spec (`spec.md`)**: o como, revisado por um humano técnico antes de qualquer execução.

1. Visão geral da abordagem
2. Fatos relevantes da pesquisa (com referência ao `research.md`)
3. Componentes afetados: onde no código e quais limites a mudança não cruza
4. Modelo de dados e contratos (schemas, APIs, eventos)
5. Dependências e bibliotecas, com versões
6. Estratégia de testes: o mapa `C*` → testes
7. Plano de fatias: esboço com dependências, arquivos previstos e tamanho estimado
8. Alternativas consideradas, riscos e candidatos a ADR

**Tamanho por trilha:** em Feature, os dois são enxutos (o PRD cabe em 1–2 páginas); em Discovery, mais completos. Patch não tem nenhum dos dois.

**Fatia (`slice.md`)**: objetivo, escopo, referências (`R*`, `C*`, seções da Spec), arquivos previstos e critérios Given/When/Then. Ela não tem gate próprio: está coberta pela Spec aprovada e pela revisão do PR.

## 5. Trilhas

Na entrada, o Forge **sugere** a trilha com justificativa e o dev **confirma** ou troca.

| Trilha | Quando | Fluxo | Gates humanos |
|---|---|---|---|
| **Patch** | Bug ou ajuste pequeno | Teste que falha → execução → verificação → PR | PR |
| **Feature** | Domínio conhecido | Entrevista curta → pesquisa → PRD → Spec → fatias → avaliação final | PRD, Spec, PR de cada fatia, avaliação final |
| **Discovery** | Alta incerteza | Entrevista → pesquisa → protótipo → reação → PRD → Spec → fatias → avaliação final | Reação ao protótipo, PRD, Spec, PRs, avaliação final |

- A trilha pode **escalar no meio do caminho** (patch → feature → discovery) sem recomeçar.
- Os gates objetivos são sempre automáticos e bloqueiam o avanço.

## 6. Modelo de execução sem API key

O Forge é máquina de estados mais verificação mais harness. Todo trabalho cognitivo é delegado a agentes via assinatura, de dois modos.

### 6.1 Modo interativo: o agente dirige, o Forge guarda o estado

Triagem, entrevista (e redação do PRD), reação ao protótipo e avaliação final acontecem **na sessão de chat normal** do agente. O Forge entra nela como:

- **Servidor MCP do Forge:** `forge_status`, `forge_get_context_pack`, `forge_save_prd`, `forge_advance`, `forge_request_gate` etc. O daemon valida todas as transições.
- **Skills/comandos do Forge:** `/forge:start`, `/forge:interview`, `/forge:evaluate` etc., instalados pelo próprio Forge via gestão de harness.

### 6.2 Modo headless: o Forge dirige, o agente executa

| Agente | Headless |
|---|---|
| Claude Code | `claude -p` com `--output-format stream-json` |
| Codex | `codex exec` |
| Antigravity CLI | `agy -p` com `--output-format stream-json` |

O adaptador de cada agente normaliza invocação, streaming de eventos, permissões e retomada de sessão.

### 6.3 Consequências

- **Consciente de cota:** o daemon controla a concorrência (padrão 2–3 fatias simultâneas) e, no futuro, mostra o consumo e distribui etapas entre agentes.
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
| **Claude Code** | **Ok para uso pessoal.** A página oficial diz que OAuth de assinatura é para "ordinary use of Claude Code" e que não impede "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". É proibido: modificar o binário, extrair, guardar ou intermediar tokens, usar o OAuth no Agent SDK ou em outro produto, e revender uso. Os limites anunciados assumem "ordinary, individual usage", daí a **concorrência padrão conservadora (2–3)**. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (lido direto) |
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
| **Bundle do Forge** | Skills e o servidor MCP de que o fluxo precisa, distribuídos com o Forge |
| **Provisionamento por fluxo** | Cada papel declara seus requisitos (ex.: o Researcher pede MCPs de documentação; o Verifier, o runner de testes), e o Forge verifica e ativa o que falta antes da etapa. **Headless:** provisionado por chamada (`--mcp-config`, settings, skills). **Interativo:** agentes carregam MCPs, skills e plugins no início da sessão, então não dá para injetar no meio da conversa. O Forge pré-provisiona o que as etapas interativas precisam e, se faltar algo, pede para reiniciar a sessão |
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
                 │  fluxo · triagem · gates │◄── MCP ── agente em sessão
                 │  harness · worktrees     │           interativa
                 └──┬──────────────┬────────┘
                    │              │
            .forge/ (repo)   adaptadores headless
                             (Claude Code → Codex → Antigravity)
```

- **Core:** daemon local `forged` em TypeScript (Bun), com API HTTP/WebSocket. A CLI sobe o daemon sob demanda.
- **Superfícies:** clientes finos. Todas exibem o estado e liberam gates. A revisão de PRD e Spec acontece lendo o documento renderizado na UI, ou no editor a partir da CLI, e aprovando ou rejeitando com comentário.
- **herdr:** só superfície. É um mod/painel com a etapa atual do fluxo e o harness ativo, sem uso do herdr-core como runtime.
- **Isolamento:** git worktree + branch por fatia, com PR por fatia.

## 9. Estado em `.forge/` (proposta)

```
GLOSSARY.md                # vocabulário do domínio (lazy)
docs/adr/                  # decisões de projeto (lazy, com critério)
.forge/
  config.yaml              # gates por trilha, agentes, comandos, allowlist, limites
  harness.yaml             # requisitos de harness do projeto
  work/
    <id>-<slug>/           # uma unidade de trabalho
      track.yaml           # trilha atual + histórico de escalonamentos
      interview.yaml       # árvore de decisões, fronteira, respostas
      research.md          # fatos internos e externos, com fontes
      prototype/           # (discovery) notas e reação ao protótipo
      prd.md               # PRD — gate humano (produto), versionado
      spec.md              # Spec — gate humano (técnico), versionada
      trace.json           # rastreabilidade R*/C* → Spec → fatias → testes
      log.md               # log de decisões da unidade
      evaluation.md        # avaliação final vs. PRD
      slices/
        01-<slug>/
          slice.md         # objetivo, escopo, referências, Given/When/Then
          context.md       # context pack gerado
          tests-lock.json  # hashes dos testes da fatia
          verify.json      # resultado dos gates objetivos
```

**Posse do estado vs. worktrees:**

- **Só o daemon escreve `.forge/`**, e sempre no checkout principal. Agentes alteram o estado só via MCP.
- Test author e executor escrevem **código e testes do projeto** no worktree da fatia, nunca `.forge/`. O verifier rejeita diffs de fatia que toquem `.forge/`.
- O context pack é entregue ao executor fora do worktree (via MCP/prompt), não como arquivo na branch.
- PRD e Spec são versionados: cada reaprovação gera uma nova versão, e o `log.md` registra o motivo.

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
| D8 | Mod herdr | Painel com etapa do fluxo e harness ativo (skills, hooks, plugins, MCPs) |
| D9 | Relação com o herdr | Independente, só superfície |
| D10 | Core | Daemon local + API HTTP/WS |
| D11 | Stack | TypeScript (Bun) |
| D12 | Usuário inicial | Dev solo (o autor primeiro) |
| D13 | LLM | Sem API key; agentes via assinatura (§6) |
| D14 | 1º adaptador | Claude Code (único com headless via assinatura claramente permitido, §6.5) |
| D15 | Gates humanos | ~~Intenção + avaliação~~ → substituída por **D41** |
| D16 | Isolamento | Git worktree por fatia |
| D17 | UI do MVP | Estado do fluxo (com gates e leitura de PRD/Spec) + harness |
| D18 | Trilhas no MVP | Patch, Feature e Discovery |
| D19 | Spec da fatia | `slice.md` + testes reais que falham, escritos antes da execução (agora derivados da Spec, D41) |
| D20 | Tracker | Nenhum no MVP. Depois: GitHub Issues, GitLab Issues, Jira |
| D21 | Fontes do harness | Bundle do Forge + biblioteca local do dev (estilo skillshare) |
| D22 | Protocolo de entrevista | Grilling + domain-modeling adaptados (§4.3); saída é o PRD |
| D23 | Posse do estado | Só o daemon escreve `.forge/`, no checkout principal (§9) |
| D24 | Integridade dos testes | Testes da fatia travados por hash; o executor não pode alterá-los |
| D25 | Protótipo no MVP | Entregue por URL; reação registrada no chat |
| D26 | Controle pelas superfícies | UI e CLI veem tudo, leem PRD/Spec e aprovam ou rejeitam gates. Entrevista e avaliação final ocorrem no chat do agente |
| D27 | Integração | PR por fatia via `gh`/`glab`, sem sync de issues |
| D28 | Paralelismo | Fronteira de fatias independentes em worktrees paralelos; concorrência padrão em **D48** |
| D29 | Gate de PR | Aprovar ou mergear o PR libera; "request changes" devolve a fatia ao executor |
| D30 | `intent.md` | ~~Seções fixas da intenção~~ → substituída por **D43** (PRD) |
| D31 | Mapa do código | O planner declara os arquivos previstos de cada fatia; o executor explora a partir daí |
| D32 | Skills de entrevista | Skills próprias do Forge inspiradas em grilling/domain-modeling, com crédito |
| D33 | Avaliação final | Quando a fronteira esvazia, o Evaluator confere no chat cada critério `C*` do PRD; o que falta vira novas fatias |
| D34 | Permissões headless | Allowlist por projeto; edição só no worktree; sem bypass total |
| D35 | Falha de fatia | Até N tentativas (padrão 3), depois gate humano: reabrir a Spec, dividir a fatia ou escalar a trilha |
| D36 | Mudança de documento | Mudança aprovada no PRD ou na Spec faz o planner classificar as fatias em andamento como intactas, a ajustar ou obsoletas; o dev confirma |
| D37 | Onboarding | `forge init` com bootstrap leve (config, harness, glossário inicial proposto) |
| D38 | Nomes | Forge, `forged`, `forge` |
| D39 | Distribuição | Privado agora; abrir depois do MVP e com os termos resolvidos |
| D40 | Dogfooding | Fase 0 feita à mão; o resto pelo próprio Forge (§11.2) |
| D41 | Documentos humanos | **PRD (gate de produto) e Spec (gate técnico) legíveis por humanos, aprovados antes de qualquer execução**, em Feature e Discovery. Patch não tem nenhum dos dois |
| D42 | Pesquisa | Papel Researcher (headless) gera `research.md` com fatos internos e externos e fontes; entra no context pack. Pulado no Patch, extenso no Discovery |
| D43 | Formato do PRD | §4.4, incluindo a perspectiva do usuário e requisitos/critérios com IDs `R*`/`C*` |
| D44 | Formato da Spec | §4.4, incluindo onde no código, contratos, versões, mapa `C*` → testes e plano de fatias |
| D45 | Rastreabilidade | `trace.json` liga `R*`/`C*` → Spec → fatias → testes; cobertura incompleta é gate objetivo, tanto antes da aprovação da Spec quanto na avaliação final |
| D46 | Tamanho de fatia | ≈ 500 linhas de lógica no máximo (sem testes, docs e config), configurável; vale como instrução ao planner e como gate objetivo no diff |
| D47 | CI como gate | O status dos checks do PR é um gate objetivo da fatia, além dos gates locais |
| D48 | Concorrência | Padrão de 2–3 fatias simultâneas, configurável |

## 11. MVP

**Dentro:**
- Daemon `forged` + CLI + UI web (estado do fluxo, leitura e aprovação de PRD/Spec, gates, harness)
- As três trilhas, com triagem sugerida
- Entrevista → pesquisa → PRD → Spec → fatias → avaliação final, com rastreabilidade
- Adaptador Claude Code: modo interativo (MCP + skills) e headless (`claude -p`)
- Worktree por fatia, fatias paralelas (2–3), PR por fatia, gates objetivos (testes, tipos, lint, CI, tamanho, trava dos testes, cobertura)
- Protótipo de Discovery entregue por URL
- Harness: inventário, diagnóstico, biblioteca local, bundle e provisionamento para o Claude Code
- `forge init`, retentativas e reavaliação de impacto quando um documento muda

**Fora (próximas versões):**
- Adaptadores Codex e Antigravity (headless só onde os termos permitirem, §6.5)
- Mod herdr e app nativo
- Avaliação visual na UI, comentários inline em PRD/Spec e painel de cota
- Sync com GitHub, GitLab e Jira
- Uso por times (revisores diferentes para PRD e Spec)

### 11.1 Fatias paralelas + PR por fatia

- **Fronteira de fatias:** o planner deriva da Spec as fatias cujas dependências já foram mergeadas, e as independentes rodam em paralelo (até o limite de concorrência).
- **Base de cada fatia:** fatias independentes partem da mesma base. Uma fatia dependente só entra na fronteira depois do merge da dependência, o que evita stacked PRs.
- **Conflitos:** o planner não coloca na mesma fronteira fatias com arquivos previstos sobrepostos. Se houver conflito no PR, a fatia volta para o executor com rebase.
- **Divergência:** se a execução revela que a Spec está errada (ex.: a tabela prevista não serve), a fatia para, a Spec é revisada e reaprovada (D36), e só então a fronteira continua.

### 11.2 Fase 0: fluxo mínimo construído à mão (dogfooding)

O suficiente para o Forge começar a desenvolver a si mesmo:

- `forged` com o estado em `.forge/` e a API mínima
- CLI: `forge init`, `forge start`, `forge status`, aprovação de gates (PRD/Spec abertos no editor)
- Servidor MCP + skill de interview que redige o PRD (Claude Code)
- Trilhas **Patch e Feature**: Specifier → Planner → Test author → Executor → Verifier em headless, com trava dos testes e gate de tamanho
- Worktree por fatia + PR via `gh`; gate lido do PR
- Fatias sequenciais; sem Researcher (os fatos entram pela entrevista)

Todo o resto do MVP (UI, Researcher, Discovery, paralelismo, rastreabilidade automática, harness completo) é construído **como unidades de trabalho do Forge**, em `~/projects/forge`.

## 12. Lacunas em aberto

Decisões de produto: nenhuma em aberto no momento (D1–D48).

Fatos a levantar (cabem ao agente, não ao dev):

- [x] Termos de uso: Claude Code ok para uso pessoal; Antigravity arriscado em headless orquestrado; Codex pendente (§6.5)
- [x] Spike headless com Antigravity (`agy`) (§6.4.1)
- [ ] Ler os Terms of Use da OpenAI e o FAQ oficial do Antigravity diretamente
- [ ] Spike headless com Codex (CLI não instalada)
- [ ] Avaliar o ACP (Agent Client Protocol) como camada comum de adaptadores
- [ ] Instalar Bun (não instalado) antes da Fase 0
- [ ] Criar o repo privado no GitHub e fazer o push (o auto mode bloqueou: o dev precisa aprovar)

## Referências

- Augusto Galego, [O Workflow Correto para Desenvolver Software com IA](https://www.youtube.com/watch?v=LmUsdFWuaGg): 7 fases (ideia, pesquisa, protótipo, spec/PRD, tickets ≤ 500 linhas, execução paralela, QA/TDD). Fonte de D41–D48.
- Matt Pocock, skills [`grilling`](https://github.com/mattpocock/skills/tree/main/skills/productivity/grilling) e [`domain-modeling`](https://github.com/mattpocock/skills/tree/main/skills/engineering/domain-modeling). Fonte de D22 e D32.
