# Forge — Visão Geral

> Status: rascunho v3 — construído via entrevista
> Vocabulário: ver [`GLOSSARY.md`](../GLOSSARY.md)
> Última atualização: 2026-11-07

## 1. Problema

Desenvolver com agentes hoje tende a dois extremos:

- **One-shot / vibe coding:** a cada funcionalidade o dev conversa com o chat, pede, corrige, pede de novo. Não há estrutura, rastreabilidade nem verificação objetiva. O resultado chega "quase certo" (66% dos devs citam essa frustração, segundo a pesquisa do Stack Overflow).
- **Pipelines documentais lineares (BMAD, Spec Kit, Kiro):** geram camadas de documentos em sequência rígida. Cada transformação feita por LLM pode perder ou inventar informação, e os documentos desatualizam assim que a execução encontra a realidade.

O Forge mantém o que os documentos têm de valioso (humanos conseguem ler, revisar e validar antes de executar) e corrige o que dá errado: documentos **vivos**, **rastreáveis**, **sem invenção** e com **profundidade proporcional** à incerteza e ao risco. Além disso, ele **aprende**: cada unidade de trabalho pode melhorar o ambiente da próxima.

## 2. Proposta

**Forge** é uma ferramenta de desenvolvimento de software agêntico que substitui o one-shot por um **fluxo estruturado**: entrevista → pesquisa → PRD → Spec → fatias verticais executadas, verificadas e revisadas → avaliação → retro. Os **gates humanos ficam onde errar ainda é barato**, e o fluxo volta atrás quando a realidade diverge do planejado.

O Forge também é um **gestor do harness do dev**: skills, plugins, hooks e MCPs, globais e por projeto, em vários agentes. Ele liga esses itens às etapas do fluxo que os usam e os **melhora a partir do que as execuções revelam**.

O Forge **não chama LLMs diretamente**. Ele orquestra os agentes que o dev já assina (Claude Code, Codex, Antigravity CLI), sem API keys.

O Forge trabalha com **projetos de vários repositórios** (ex.: o Softsuite, com frontend, API .NET, API Java, CD e docs), materializados numa **workspace** local. O código é feito por **especialistas** (backend-dotnet, frontend, tester…), cada um atuando no escopo que lhe cabe (§4.8).

## 3. Princípios

1. **Quanto antes um erro é descoberto, mais barato.** Gates humanos onde corrigir custa pouco: produto no PRD, abordagem técnica na Spec, antes de gastar execução.
2. **Documentos para humanos, testes para máquinas.** PRD e Spec são legíveis e revisáveis por pessoas. Os critérios de aceite viram testes reais.
3. **Documentos não inventam.** Toda afirmação vem de uma decisão da entrevista, de um fato da pesquisa ou do código. O que for inferido aparece como **Suposição**, para aprovação explícita.
4. **Documentos vivos e rastreáveis.** Requisitos (`R*`) e critérios (`C*`) ligam PRD → Spec → fatias → testes. Uma divergência atualiza o documento, que é reaprovado. Ao fechar a unidade, o conhecimento durável é **promovido** para glossário, ADRs e padrões, e a Spec vira histórico.
5. **Profundidade adaptativa.** O processo escala com incerteza × risco: Patch, Task, Feature, Discovery.
6. **Fatos externos, de fontes primárias.** Documentação oficial, código-fonte e specs, citados. Nunca a memória do modelo.
7. **Mostrar antes de especificar.** Com alta incerteza, um protótipo descartável vem antes do PRD.
8. **Fatias verticais e pequenas.** Cada fatia atravessa todas as camadas, pode ser demonstrada sozinha e cabe numa revisão (≈ 500 linhas de lógica).
9. **Três freios: verificação, revisão e avaliação.** A máquina verifica (determinístico), um agente revisa (dois eixos, independente de quem escreveu) e o humano avalia (contra o PRD). Nenhum acelerador entra sem esses freios.
10. **Determinístico antes de LLM.** Tudo que pode ser checado por máquina é. Um erro mecânico que se repete vira check, não regra em prosa.
11. **O ambiente aprende.** A retro transforma onde os agentes travaram em melhorias do ambiente: checks, ponteiros, padrões e harness.
12. **Feito ≠ resolvido.** A unidade só fecha com a avaliação final contra o PRD.
13. **Estado local, conhecimento compartilhado.** O estado do Forge é local e individual de cada dev, guardado na workspace. Nada do Forge entra nos repos; só artefatos reais (código, testes e, na promoção, glossário, ADRs e padrões) chegam aos repos, sempre via PR.
14. **Especialização por escopo.** Quem toca código é um especialista do repo e da stack em questão, com o harness e os padrões daquela stack. Quem pensa o todo (Spec, plano) enxerga todos os repos.

## 4. O fluxo (Feature / Discovery)

```
 Triagem ─► Árvore de decisões ─────────────► PRD ─► Spec ─┐
            (entrevista · pesquisa ·          ▲gate  ▲gate  │ (seams, plano de fatias)
             protótipo · ação)                 │      │     ▼
                                               │      │   Fronteira de fatias verticais
               divergência atualiza e reaprova ┴──────┤     │  (paralelas, branch da unidade)
                                                      │     ▼
                                                      │   Testes de aceite (vermelhos, travados)
                                                      │     ▼
                                                      │   Execução ─► Verificação ─► Revisão 2 eixos
                                                      │     ▼          (máquina)       (agente)
                                                      └── PR → forge/<unidade> ▲gate ─► próxima fronteira
                                                            │
                                            fronteira vazia ▼
                     Revisão do conjunto ─► Avaliação final vs. PRD ▲gate ─► PR final → main ▲gate
                                                            │
                                                            ▼
                                       Promoção (glossário/ADRs/padrões) · Retro (se houve sinais)
```

### 4.1 Mecanismos por limite

| Limite | Mecanismo |
|---|---|
| **Contexto** | O context pack é feito de **ponteiros** (PRD, Spec, `research.md`, glossário, commits anteriores) mais um briefing mínimo da fatia, não de cópias. O executor começa limpo a cada fatia. Os padrões de código ficam com o **revisor**, não com o executor, que já tem a maior pressão de contexto. |
| **Verificação** | Os testes de aceite são escritos antes, **confirmados vermelhos no commit de partida** e travados por hash. O Verifier (daemon, sem LLM) roda os gates objetivos: testes, tipos, lint, CI, tamanho, trava, cobertura e ausência de toques em `.forge/`. |
| **Revisão** | Dois revisores independentes, cada um com contexto limpo: **Standards** e **Spec** (§4.6). |
| **Deriva** | PRD e Spec só mudam por alteração reaprovada. A rastreabilidade (`trace.json`) permite checar a cobertura. Documentos sem invenção (Suposições marcadas). Decisões ficam no log da unidade e, quando cabe, em ADRs. |

### 4.2 Papéis (funcionais)

| Papel | Função | Modo |
|---|---|---|
| Triager | Sugere a trilha com justificativa | Interativo |
| Interviewer | Conduz a árvore de decisões e redige o PRD | Interativo |
| Researcher | Resolve nós de pesquisa com fontes primárias citadas em `research.md` | Headless |
| Prototyper | Resolve nós de protótipo: lógica (HTML com cenários) ou UI (variações) | Headless + reação humana |
| Diagnostician | Patch de bug: constrói o comando de reprodução e as hipóteses | Headless |
| Specifier | Escreve a Spec (ou a mini-spec da Task) | Headless |
| Planner | Deriva da Spec a fronteira de fatias verticais e escreve cada `slice.md` | Headless |
| Test author | Escreve os testes de aceite da fatia nos seams acordados | Headless |
| Executor | Implementa a fatia no worktree | Headless |
| Verifier | Roda os gates objetivos | Daemon (sem LLM) |
| Reviewer · Standards | O diff segue os padrões do repo e a lista base de smells? | Headless |
| Reviewer · Spec | O diff faz o que a fatia/Spec pede? Falta, sobra, errado? | Headless |
| Evaluator | Conduz a avaliação final com o dev contra o PRD | Interativo |
| Retro | Propõe melhorias do ambiente a partir da telemetria e da sessão | Headless + escolha humana |
| Curator | Gerencia o harness e aplica as melhorias de ambiente aprovadas | Daemon (sem LLM) |

**Papéis especializados:** Test author, Executor, Reviewer · Standards e Diagnostician são cumpridos pelo **especialista** do escopo da parte da fatia (§4.8). Specifier e Planner agem como **arquiteto**, com visão de todos os repos do projeto. Os demais papéis são genéricos.

**Checklist de desenho de cada papel** (da skill `software-factory`): o que o dispara? O que lê e escreve? O que dispara em seguida? Onde o humano volta a entrar? O que impede duas execuções de fazerem o mesmo trabalho?

### 4.3 Árvore de decisões (Interviewer)

Baseada nas skills `grilling`, `domain-modeling` e `wayfinder`, reimplementada:

- **Destino primeiro.** A árvore começa definindo o destino (o PRD a produzir), que fixa o escopo.
- **Nós tipados:**

  | Tipo | Quem resolve | Como |
  |---|---|---|
  | **Entrevista** | Dev (com você no loop) | Rodadas com toda a fronteira de decisões, numeradas e com resposta recomendada; "sim" aceita a recomendação |
  | **Pesquisa** | Researcher (headless) | Disparada em paralelo, sem bloquear as perguntas que não dependem dela |
  | **Protótipo** | Prototyper + reação do dev | Artefato barato para reagir |
  | **Ação** | Agente ou dev | Trabalho manual que destrava uma decisão (ex.: criar conta para avaliar uma API) |

- **Ainda não especificado:** o que se sabe que vem, mas ainda não dá para perguntar com precisão. Vira nó quando a fronteira chega lá. O teste é: dá para formular a pergunta com precisão agora?
- **Fora de escopo:** o que foi conscientemente excluído. Nunca volta, a não ser que o destino mude.
- **Fatos são do agente, decisões são do dev.**
- **Persistida** (`interview.yaml`), retomável e visível em qualquer superfície. A profundidade depende da trilha.
- **Glossário vivo** (`GLOSSARY.md`) e **ADRs com critério** (difícil de reverter, surpreendente sem contexto **e** fruto de um trade-off real).

### 4.4 Documentos

**Regra comum:** sem invenção. Cada item rastreia até uma decisão da árvore, um fato do `research.md` ou o código. O que for inferido aparece numa seção **Suposições**, que o revisor humano aprova ou corrige. Se um documento surpreende o revisor, a entrevista foi rasa.

**PRD (`prd.md`)**: o quê e por quê, revisado pelo dev como dono do produto.

1. Contexto e problema
2. Usuários e perspectiva: quem usa e como a funcionalidade se comporta e se apresenta
3. Objetivos e métricas de sucesso
4. Requisitos (`R1…`), cada um com critérios de aceite que **podem falhar** (`C1…`)
5. Fora de escopo
6. Restrições
7. Suposições, riscos e perguntas abertas

**Spec (`spec.md`)**: o como, revisado por um humano técnico antes de qualquer execução.

1. Visão geral da abordagem
2. Fatos relevantes da pesquisa (com referência)
3. Módulos e interfaces afetados (**sem caminhos de arquivo**, que desatualizam rápido) e os limites que a mudança não cruza
4. Modelo de dados e contratos (schemas, APIs, eventos)
5. Dependências e bibliotecas, com versões
6. **Seams de teste:** onde o comportamento será testado. Prefira seams existentes e o nível mais alto possível; o ideal é um só. Para cada um, o que ele pega e o que deixa passar
7. Mapa `C*` → seam → teste
8. Plano de fatias: esboço de fatias verticais com dependências; refatoração preparatória primeiro; expand–contract para refatorações amplas
9. Alternativas consideradas, riscos, Suposições e candidatos a ADR

Uma decisão que um protótipo codificou melhor que a prosa (máquina de estados, schema, formato de tipo) pode entrar como trecho de código, marcado como vindo do protótipo.

**Mini-spec (`task.md`, trilha Task):** problema, comportamento esperado, critérios `C*`, seam, Fora de escopo e Suposições, em meia página.

**Tamanho por trilha:** em Feature, PRD e Spec são enxutos. Em Discovery, mais completos.

### 4.5 Fatias

- **Tracer bullet:** cada fatia é um caminho estreito mas completo por todas as camadas. O teste é perguntar **"o que dá para demonstrar quando ela acabar?"**. Fatia sem resposta é horizontal e precisa ser refeita.
- **Refatoração preparatória primeiro:** "make the change easy, then make the easy change".
- **Refatoração ampla** (renomear ou mudar o tipo de algo usado em todo o código) segue **expand–contract**: expand → migrar em lotes, um por fatia → contract.
- **Tamanho:** ≈ 500 linhas de lógica (gate objetivo) e uma janela de contexto limpa. A telemetria de tokens sinaliza fatias grandes demais.
- **Não fatiar demais:** doze fatias para três linhas de mudança é falha. Na revisão da Spec, o dev pode juntar ou dividir fatias.
- **`slice.md`:** objetivo, o que demonstra, referências (`R*`, `C*`, seções da Spec), bloqueada por, partes por repo, arquivos previstos (efêmeros, para detectar conflito) e critérios Given/When/Then.
- **Fatia multi-repo:** uma fatia vertical pode atravessar repos (ex.: endpoint na API + tela no frontend). Ela é dividida em **partes**, uma por repo, cada parte com o especialista do escopo, worktree e PR próprios, ligados entre si. O **contrato** entre as partes (endpoint, evento, schema) é fixado na Spec antes da execução. A fatia só libera o gate quando todas as partes são aprovadas, e o teste de aceite pode ser cross-repo (e2e, §4.8).

### 4.6 Revisão em dois eixos

Inspirada na skill `code-review`, reimplementada:

- **Standards (está bem construído?):** cumprido pelo especialista do repo. Confronta o diff com os padrões do especialista e os padrões documentados do repo (`CODING_STANDARDS.md`, `CONTRIBUTING.md`) e com uma **lista base de smells** (12 do Fowler: Mysterious Name, Duplicated Code, Feature Envy, Data Clumps, Primitive Obsession, Repeated Switches, Shotgun Surgery, Divergent Change, Speculative Generality, Message Chains, Middle Man, Refused Bequest). O repo sempre prevalece. Smells são sempre questão de julgamento. Ignora o que o lint já cobre.
- **Spec (é a coisa certa?):** o que falta ou está parcial, o que sobra (scope creep) e o que foi implementado errado, confrontando com `slice.md`, Spec e PRD.
- **Independência:** cada eixo roda com contexto limpo, sem ver o outro nem a sessão do executor.
- **Achados citados:** cada achado cita uma regra do repo, um smell com o trecho do diff ou uma linha da spec. Achado sem citação é descartado.
- **Sem veredito misturado:** o relatório mostra os dois eixos separados e o pior problema de cada um.
- **Convergência:** um achado bloqueante devolve a fatia ao executor; não há loop "até ficar limpo". Vale o limite de tentativas (D35).
- **Dois níveis:** por fatia (diff pequeno) e **do conjunto**, no branch da unidade antes da avaliação final, para pegar interações entre fatias.
- Os achados chegam ao humano no PR, e o gate continua sendo a aprovação do PR.

### 4.7 Retro (o ambiente aprende)

Inspirada na skill `retro`, reimplementada sobre a telemetria do Forge:

- **Quando:** ao fechar uma unidade **que teve sinais**: retentativas, rejeições do revisor, fatias acima do orçamento de tokens, gates objetivos falhando de forma repetida, buscas longas. Uma unidade tranquila não gera retro.
- **Fonte:** a telemetria de todas as execuções da unidade (`telemetry.jsonl`) e os logs das sessões, o que permite ver padrões entre fatias, não só numa sessão.
- **Categorias e destino da melhoria:**

  | Sinal | Melhoria |
  |---|---|
  | Busca longa por arquivo ou fato | Ponteiro de navegação num arquivo que o agente já lê |
  | Erro que uma ferramenta pegaria | Check determinístico (lint, tipo, teste, hook, CI). Se o check existe mas não está ligado, ligá-lo |
  | Revisor deixou passar um julgamento | Regra em `CODING_STANDARDS.md` |
  | `CLAUDE.md`/`AGENTS.md` inchado | Mover para padrões ou checks; manter só ponteiros |
  | Chamada de ferramenta cara | Simplificar ou trocar a ferramenta (item de harness) |
  | Instrução sem efeito | Remover |
  | Faltou informação ao agente | Ampliar o acesso (logs, MCP somente leitura) |

- **Regra de ouro:** uma violação mecânica vira check, nunca prosa.
- **Cada candidato aponta um momento concreto** da telemetria ou da sessão. Conselho genérico é descartado.
- **Escolha humana:** a retro lista os candidatos por severidade, e nada muda até o dev escolher. O Curator aplica as escolhas como mudanças de harness ou como uma unidade Task.
- **Poda:** um check que dispara sempre sobre código bom é candidato a remoção.

### 4.8 Projetos, workspaces e especialistas

**Projeto e workspace.** Um **projeto** (ex.: Softsuite) é um conjunto de repos tratado como um produto. Ele é materializado numa **workspace**: uma pasta local, não versionada, com o `.forge/` do projeto.

```
~/work/softsuite/                 ← workspace (não versionada)
  .forge/                         ← estado do projeto (local e individual)
  soft-suite-frontend/            ← repo (frontend)
  soft-suite-api/                 ← repo (API .NET)
  soft-suite-cd/                  ← repo (CD)
  soft-suite-docs/                ← repo (docs; repo de docs designado)
~/work/legal-studio/legal-studio-core-api/   ← repo externo, referenciado por caminho
```

- **`workspace.yaml`** lista os repos: por padrão as subpastas, mas aceita caminhos externos. Assim, um repo compartilhado entre projetos (ex.: `legal-studio-core-api` no Softsuite e no Legal Studio) usa um único clone. Os worktrees das fatias ficam isolados por unidade.
- **Projeto de um repo só:** a workspace pode ser a pasta do próprio repo, com `.forge/` ignorado localmente por `.git/info/exclude`, sem entrar no git.
- **O próprio Forge** usa a forma explícita, mesmo com um repo só: workspace `~/projects/forge/` contendo o repo `~/projects/forge/forge/`.
- **Config por repo** (`.forge/repos/<repo>.yaml`, na workspace): tipo (frontend, api, cd, docs…), stack, comandos de teste, build e lint, allowlist e guardrails detectados. Gerada pelo `forge init` e editável.
- **Repo de docs designado** (opcional): destino da promoção do conhecimento de projeto (GLOSSARY-MAP, ADRs entre repos), via PR. O conhecimento de um repo só vai para o próprio repo (`GLOSSARY.md`, `docs/adr/`, `CODING_STANDARDS.md`). Sem repo de docs, o conhecimento de projeto fica só local.

**Especialistas.** Um especialista é um **perfil** com:

| Campo | Exemplo (backend-dotnet) |
|---|---|
| Escopo | `soft-suite-api` (repos e, opcionalmente, caminhos) |
| Papéis | Test author, Executor, Reviewer · Standards, Diagnostician |
| Harness | skills e MCPs da stack (.NET, EF Core, docs da Microsoft) |
| Padrões | padrões de código da stack, lidos pelo Reviewer · Standards |
| Agente/modelo | agente e modelo preferidos para essa stack |

- **Modelos na Biblioteca, vínculo na workspace:** os modelos (backend-dotnet, backend-java, frontend-react, tester-e2e, devops, docs) ficam na Biblioteca do harness e são reutilizáveis. A workspace vincula cada modelo aos seus repos e pode sobrescrever campos. O `forge init` sugere os vínculos pela stack detectada.
- **Roteamento:** cada parte de fatia vai para o especialista cujo escopo cobre o repo da parte. O **tester** cumpre o Test author nas fatias multi-repo (testes de aceite e2e). O **devops** e o **docs** atuam nos repos de CD e documentação.
- **CD e docs entram pela Spec:** a Spec lista os repos afetados, incluindo CD (novo serviço, variável de ambiente) e docs (documentação de usuário ou técnica), e o Planner cria partes para eles. Na revisão da Spec, a pergunta "e o deploy? e a doc?" faz parte do gate.

**Ambiente de integração.** Para testes e2e cross-repo, a workspace declara como **subir e derrubar** o ambiente a partir dos worktrees da fatia (ex.: docker compose, scripts por repo). O Verifier sobe o ambiente, roda os testes e o derruba. Sem esse comando, a fatia cross-repo tem só testes por repo, e a falta vira achado da retro.

**Merge entre repos.** A Spec declara as mudanças de contrato e a **ordem entre repos**. As mudanças são retrocompatíveis (expand–contract entre repos: a API passa a aceitar o novo e o antigo antes de o frontend mudar), então cada PR final pode entrar sozinho. O Forge abre os PRs finais na ordem declarada.

## 5. Trilhas

Na entrada, o Forge **sugere** a trilha com justificativa e o dev **confirma** ou troca.

| Trilha | Quando | Fluxo | Gates humanos |
|---|---|---|---|
| **Patch** | Bug ou ajuste pequeno | (bug) diagnóstico → teste de regressão vermelho → correção → verificação → revisão → PR | PR |
| **Task** | Pequeno e já decidido, cabe numa fatia | Entrevista curta → mini-spec → uma fatia → PR | Mini-spec, PR |
| **Feature** | Domínio conhecido, mais de uma fatia | Árvore → PRD → Spec → fatias → revisão do conjunto → avaliação final → PR final | PRD, Spec, PRs das fatias, avaliação final, PR final |
| **Discovery** | Alta incerteza | Árvore extensa (com pesquisa e protótipos) → PRD → Spec → … igual a Feature | Reações a protótipos + os mesmos de Feature |

- A trilha pode **escalar no meio do caminho** (Patch → Task → Feature → Discovery) sem recomeçar.
- Patch e Task têm uma fatia só: o PR (um por repo afetado) vai direto para a `main` de cada repo. Feature e Discovery usam o **branch da unidade** em cada repo afetado (§11.1).

### 5.1 Patch de bug: diagnóstico primeiro

Inspirado na skill `diagnosing-bugs`:

1. **Comando de reprodução** (gate objetivo de entrada): um comando já executado que fica **vermelho com esse bug**, é determinístico, rápido e roda sem humano. Sem ele, não se passa para hipóteses. Se não for possível construí-lo, o Forge para e pede acesso, artefato ou instrumentação.
2. **Minimizar** a reprodução até cada elemento ser indispensável.
3. **3–5 hipóteses refutáveis**, ranqueadas e mostradas ao dev sem bloquear o trabalho.
4. **Instrumentar** com logs marcados (`[DEBUG-xxxx]`), uma variável por vez.
5. **Teste de regressão** no seam correto, antes da correção e travado. Se não existir seam correto, isso é registrado como achado para a retro.
6. **Limpeza:** remover logs marcados e registrar no PR a hipótese que se confirmou.

## 6. Modelo de execução sem API key

O Forge é máquina de estados mais verificação mais harness. Todo trabalho cognitivo é delegado a agentes via assinatura.

**Execuções nunca esperam humano** (modelo da `software-factory`): cada etapa headless é uma **execução** que roda até terminar e registra o resultado no estado. Um gate humano é só um estado. A ação humana (aprovar um documento, aprovar um PR) dispara a próxima execução. Isso deixa o daemon retomável depois de um crash. Toda execução faz **claim** do item antes de começar, o que impede duas execuções de fazerem o mesmo trabalho.

### 6.1 Modo interativo: o agente dirige, o Forge guarda o estado

Triagem, entrevista (e redação do PRD), reação a protótipos e avaliação final acontecem **na sessão de chat normal** do agente. O Forge entra nela como:

- **Servidor MCP do Forge:** `forge_status`, `forge_get_context`, `forge_save_prd`, `forge_resolve_node`, `forge_advance`, `forge_request_gate` etc. O daemon valida todas as transições.
- **Skills/comandos do Forge:** `/forge:start`, `/forge:interview`, `/forge:evaluate`, `/forge:retro` etc., instalados pelo próprio Forge via gestão de harness.

### 6.2 Modo headless: o Forge dirige, o agente executa

| Agente | Headless |
|---|---|
| Claude Code | `claude -p` com `--output-format stream-json` |
| Codex | `codex exec` |
| Antigravity CLI | `agy -p` com `--output-format stream-json` |

O adaptador de cada agente normaliza invocação, streaming de eventos, permissões e retomada de sessão. Os agentes headless **não podem disparar subagentes** dos papéis do Forge: quem cria execuções é só o daemon, o que evita recursão.

### 6.3 Consequências

- **Consciente de cota:** concorrência padrão de 2–3 execuções simultâneas.
- **Telemetria:** cada execução registra tokens, duração, ferramentas usadas, tentativas e resultado em `telemetry.jsonl`, que alimenta a retro e o controle de cota.
- **Termos de uso:** ver §6.5.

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
| **Escopos** | Global (todos os projetos do dev) → workspace (o projeto) → repo → especialista. O nível mais específico prevalece |
| **Inventário** | Skills, plugins, hooks e MCPs ativos, por escopo e por agente, incluindo o que a sessão realmente carregou |
| **Diagnóstico de harness** | Duplicatas, conflitos, itens não usados, **colisões de nome** (ex.: uma skill `code-review` do projeto escondida pela nativa do agente) e **steering inchado** (tamanho de `CLAUDE.md`/`AGENTS.md`, instruções sem efeito) |
| **Biblioteca local** | Fonte única do dev (ex.: `~/.forge/library`), sincronizada para cada agente e projeto, no estilo do skillshare. Guarda também os **modelos de especialista** |
| **Bundle do Forge** | Skills e o servidor MCP de que o fluxo precisa, distribuídos com o Forge |
| **Provisionamento por fluxo** | Cada papel declara seus requisitos (ex.: o Researcher pede MCPs de documentação; o Verifier, o runner de testes), e o Forge verifica e ativa o que falta antes da etapa. **Headless:** por chamada (`--mcp-config`, settings, skills). **Interativo:** pré-provisionado antes da sessão; se faltar algo, o Forge pede para reiniciar a sessão |
| **Melhoria contínua** | As melhorias de ambiente escolhidas na retro (checks, ponteiros, padrões, troca de ferramentas) são aplicadas pelo Curator |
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
                 │ fluxo · gates · verifier │◄── MCP ── agente em sessão
                 │ harness · worktrees      │           interativa
                 │ telemetria               │
                 └──┬──────────────┬────────┘
                    │              │
       .forge/ (workspace)   adaptadores headless
                             (Claude Code → Codex → Antigravity)
```

- **Core:** daemon local `forged` em TypeScript (Bun), com API HTTP/WebSocket. A CLI sobe o daemon sob demanda.
- **Superfícies:** clientes finos. Todas exibem o estado e liberam gates. PRD e Spec são revisados lendo o documento renderizado na UI, ou no editor a partir da CLI.
- **herdr:** só superfície (painel com a etapa atual e o harness ativo).
- **Isolamento:** git worktree por parte de fatia (um por repo); PRs das partes para o branch da unidade de cada repo.
- **Um daemon por máquina**, servindo várias workspaces.

## 9. Estado na workspace (proposta)

```
<repo>/GLOSSARY.md         # vocabulário do domínio do repo (lazy, via promoção)
<repo>/CODING_STANDARDS.md # padrões de julgamento do repo (lazy, via promoção)
<repo>/docs/adr/           # decisões do repo (lazy, via promoção)
<repo-de-docs>/            # GLOSSARY-MAP e ADRs entre repos (via promoção)

<workspace>/.forge/        # local, não versionado
  workspace.yaml           # projeto, repos (subpastas ou caminhos), repo de docs, ambiente de integração
  config.yaml              # gates por trilha, limites, concorrência
  repos/
    <repo>.yaml            # tipo, stack, comandos, allowlist, guardrails
  specialists/
    <nome>.yaml            # vínculo a um modelo da Biblioteca + escopo + overrides
  harness.yaml             # requisitos de harness do projeto
  worktrees/               # worktrees das partes de fatia
  work/
    <id>-<slug>/           # uma unidade de trabalho
      track.yaml           # trilha + escalonamentos + branch da unidade
      interview.yaml       # árvore: destino, nós tipados, ainda não especificado, fora de escopo
      research.md          # fatos com fontes primárias
      prototype/           # notas, reações e ponteiro para o branch descartável
      diagnosis.md         # (patch de bug) comando de reprodução, hipóteses, achados
      prd.md | task.md     # PRD (ou mini-spec da Task) — gate, versionado
      spec.md              # Spec — gate técnico, versionada
      trace.json           # R*/C* → Spec → seams → fatias → testes
      log.md               # log de decisões da unidade
      telemetry.jsonl      # uma linha por execução: papel, tokens, duração, tentativas, resultado
      review-final.md      # revisão do conjunto (2 eixos)
      evaluation.md        # avaliação final vs. PRD
      retro.md             # candidatos da retro e escolhas do dev
      versions/            # versões anteriores de PRD e Spec (cada reaprovação)
      slices/
        01-<slug>/
          slice.md         # objetivo, demo, referências, bloqueada por, partes, Given/When/Then
          parts/
            <repo>/        # uma parte por repo afetado
              context.md       # ponteiros + briefing do especialista
              tests-lock.json  # hashes dos testes de aceite + commit vermelho
              verify.json      # gates objetivos
              review.md        # revisão em 2 eixos
          e2e/             # testes cross-repo (tester) + resultado no ambiente de integração
```

**Posse do estado:**

- **Só o daemon escreve `.forge/`.** Agentes alteram o estado só via MCP e leem os documentos por ponteiro (com acesso de leitura à workspace).
- Como `.forge/` fica fora dos repos, os worktrees nunca carregam estado do Forge. Os especialistas escrevem só código e testes no worktree da sua parte.
- PRD e Spec não são versionados por git: o daemon guarda cada versão reaprovada em `versions/`, e o `log.md` registra o motivo.

## 10. Decisões tomadas

| # | Decisão | Escolha |
|---|---|---|
| D1 | Superfícies | CLI, UI, app nativo e mod para o herdr |
| D2 | Agentes | Multi-agente |
| D3 | Estado | ~~`.forge/` no repo~~ → alterada por **D66**: estado local e individual na workspace; sync com tracker no futuro |
| D4 | Doc de visão | `docs/vision.md` neste repo |
| D5 | MVP: superfícies | Core + CLI + UI |
| D6 | Triagem | Sugere + dev confirma |
| D7 | Escopo do harness | Inventário + diagnóstico + instalar/sincronizar + provisionar por fluxo |
| D8 | Mod herdr | Painel com etapa do fluxo e harness ativo |
| D9 | Relação com o herdr | Independente, só superfície |
| D10 | Core | Daemon local + API HTTP/WS |
| D11 | Stack | TypeScript (Bun) |
| D12 | Usuário inicial | Dev solo (o autor primeiro) |
| D13 | LLM | Sem API key; agentes via assinatura (§6) |
| D14 | 1º adaptador | Claude Code (único com headless via assinatura claramente permitido, §6.5) |
| D15 | Gates humanos | ~~Intenção + avaliação~~ → substituída por **D41** |
| D16 | Isolamento | Git worktree por parte de fatia (um por repo afetado) |
| D17 | UI do MVP | Estado do fluxo (gates, leitura de PRD/Spec) + harness |
| D18 | Trilhas no MVP | Patch, Task, Feature e Discovery |
| D19 | Spec da fatia | `slice.md` + testes de aceite escritos antes da execução, derivados da Spec |
| D20 | Tracker | Nenhum no MVP. Depois: GitHub Issues, GitLab Issues, Jira |
| D21 | Fontes do harness | Bundle do Forge + biblioteca local do dev |
| D22 | Protocolo de entrevista | Árvore de decisões (§4.3); saída é o PRD |
| D23 | Posse do estado | Só o daemon escreve `.forge/`, que fica na workspace, fora dos repos (D66) |
| D24 | Integridade dos testes | **Mantida:** o Test author escreve os testes de aceite da fatia antes da execução, travados por hash. Risco reconhecido (a skill `tdd` aponta que testes em lote verificam comportamento imaginado); mitigações: testes só nos seams acordados, de comportamento via interface pública, sem testes tautológicos ou acoplados à implementação, e o eixo Spec da revisão |
| D25 | Protótipo no MVP | Entregue por URL/comando; reação registrada no chat |
| D26 | Controle pelas superfícies | UI e CLI veem tudo, leem PRD/Spec e liberam gates. Entrevista e avaliação final ocorrem no chat |
| D27 | Integração | ~~PR por fatia na main~~ → alterada por **D49** |
| D28 | Paralelismo | Fronteira de fatias independentes em worktrees paralelos (concorrência em D48) |
| D29 | Gate de PR | Aprovar ou mergear o PR libera; "request changes" devolve a fatia ao executor |
| D30 | `intent.md` | ~~Seções fixas da intenção~~ → substituída por **D43** (PRD) |
| D31 | Mapa do código | Arquivos previstos na `slice.md` (efêmeros); a Spec fala de módulos e interfaces |
| D32 | Skills próprias | Skills do Forge reimplementam ideias das skills de Matt Pocock (MIT), com crédito |
| D33 | Avaliação final | Depois da revisão do conjunto, o Evaluator confere no chat cada `C*` do PRD; o que falta vira novas fatias |
| D34 | Permissões headless | Allowlist por projeto; edição só no worktree; sem bypass total; sem subagentes recursivos |
| D35 | Falha de fatia | Até N tentativas (padrão 3), depois gate humano: reabrir a Spec, dividir a fatia ou escalar a trilha |
| D36 | Mudança de documento | Mudança aprovada no PRD ou na Spec faz o planner classificar as fatias em andamento como intactas, a ajustar ou obsoletas |
| D37 | Onboarding | `forge init` cria a workspace, detecta repos e stacks, gera a config por repo, sugere vínculos de especialistas, faz a **auditoria de guardrails** (D62) e propõe glossários iniciais |
| D38 | Nomes | Forge, `forged`, `forge` |
| D39 | Distribuição | Privado agora; abrir depois do MVP e com os termos resolvidos |
| D40 | Dogfooding | Fase 0 feita à mão; o resto pelo próprio Forge (§11.2) |
| D41 | Documentos humanos | PRD (gate de produto) e Spec (gate técnico), legíveis, aprovados antes de executar, em Feature e Discovery |
| D42 | Pesquisa | Researcher com fontes primárias citadas em `research.md` |
| D43 | Formato do PRD | §4.4 |
| D44 | Formato da Spec | §4.4, com seams e sem caminhos de arquivo |
| D45 | Rastreabilidade | `trace.json`; cobertura incompleta é gate objetivo na Spec e na avaliação final |
| D46 | Tamanho de fatia | ≈ 500 linhas de lógica, configurável; instrução ao planner e gate objetivo |
| D47 | CI como gate | Status dos checks do PR é gate objetivo |
| D48 | Concorrência | Padrão de 2–3 execuções simultâneas |
| D49 | Branch da unidade | Em Feature e Discovery, os PRs das fatias vão para `forge/<unidade>`. Depois da revisão do conjunto e da avaliação final, um PR final vai para a `main` (gate). Patch e Task (uma fatia) vão direto para a `main` |
| D50 | Trilha Task | Pequeno e já decidido, cabe numa fatia: entrevista curta → mini-spec (gate) → fatia → PR |
| D51 | Revisão em 2 eixos | Standards e Spec, independentes, com achados citados, sem veredito misturado, por fatia e do conjunto (§4.6). Os padrões ficam com o revisor |
| D52 | Retro | Ao fechar uma unidade com sinais; baseada na telemetria; mecânico vira check e julgamento vira padrão; o dev escolhe; o Curator aplica (§4.7) |
| D53 | Seams | Acordados na Spec (gate técnico); o ideal é um só, no nível mais alto |
| D54 | Fatias verticais | Tracer bullets demonstráveis; refatoração preparatória primeiro; expand–contract; evitar fatiar demais (§4.5) |
| D55 | Patch de bug | Diagnóstico primeiro: comando de reprodução como gate de entrada (§5.1) |
| D56 | Árvore tipada | Nós de entrevista, pesquisa, protótipo e ação; "Ainda não especificado" e "Fora de escopo"; Discovery é a árvore percorrida até o caminho ficar claro (§4.3) |
| D57 | Protótipo | Dois formatos (lógica em HTML com cenários; UI com variações radicalmente diferentes), descartável, sem persistência, um comando para rodar, guardado em branch descartável |
| D58 | Sem invenção | Documentos rastreiam até uma decisão, um fato ou o código; inferências ficam em Suposições, aprovadas explicitamente |
| D59 | Vermelho na partida | Os testes de aceite precisam falhar no commit de partida (gate objetivo) |
| D60 | Context pack | Ponteiros + briefing mínimo, não cópias |
| D61 | Telemetria | `telemetry.jsonl` por execução; tokens acima do orçamento sinalizam fatia grande demais |
| D62 | Guardrails | `forge init` aponta como achado um repo sem pre-commit e sem CI rodando lint, tipos e testes |
| D63 | Diagnóstico de harness | Inclui colisões de nome e steering inchado ou sem efeito |
| D64 | Promoção ao fechar | O conhecimento durável sobe para glossário, ADRs e padrões; a Spec vira histórico |
| D65 | Execuções | Nunca esperam humano; gates são estado; claim antes de começar; o daemon é o único que cria execuções |
| D66 | Projeto e workspace | Projeto = conjunto de repos; workspace = pasta local não versionada com o `.forge/` do projeto. O estado é local e individual. Projeto de um repo só: a workspace pode ser a pasta do repo, com `.forge/` em `.git/info/exclude` |
| D67 | Repos da workspace | `workspace.yaml` lista os repos por caminho (subpastas por padrão, externos permitidos); um repo pode estar em vários projetos com um único clone |
| D68 | Config por repo | Na workspace (`.forge/repos/<repo>.yaml`); nenhum arquivo do Forge entra nos repos |
| D69 | Especialista | Perfil com escopo, papéis, harness, padrões e agente/modelo. Modelos na Biblioteca, vínculo e overrides na workspace |
| D70 | Papéis especializados | Test author, Executor, Reviewer · Standards e Diagnostician usam o especialista do escopo; Specifier e Planner são o arquiteto com visão de todos os repos; os demais são genéricos |
| D71 | Fatia multi-repo | Fatia vertical pode atravessar repos, dividida em partes por repo, com contrato fixado na Spec, PRs ligados e gate quando todas as partes são aprovadas |
| D72 | Ambiente de integração | A workspace declara como subir e derrubar o ambiente e2e a partir dos worktrees; o Verifier o usa para os testes cross-repo |
| D73 | Merge entre repos | Mudanças retrocompatíveis (expand–contract entre repos) e ordem entre repos declarada na Spec; o Forge abre os PRs finais nessa ordem |
| D74 | CD e docs | Entram pela Spec quando afetados, com partes executadas pelos especialistas devops e docs |
| D75 | Promoção multi-repo | Conhecimento de um repo vai para o próprio repo; conhecimento de projeto vai para o repo de docs designado (opcional), sempre via PR |
| D76 | Escopos de harness | Global → workspace → repo → especialista; o mais específico prevalece |
| D77 | Multi-repo no tempo | O modelo de dados (projeto, workspace, repos, especialistas) existe desde a Fase 0; fatias cross-repo, e2e e merge ordenado entram no MVP |

## 11. MVP

**Dentro:**
- Daemon `forged` + CLI + UI web (estado do fluxo, leitura e aprovação de PRD/Spec, gates, harness)
- As quatro trilhas, com triagem sugerida; Patch com diagnóstico
- Árvore tipada → PRD → Spec (seams) → fatias verticais → revisão em 2 eixos → avaliação final → PR final, com rastreabilidade
- Adaptador Claude Code: modo interativo (MCP + skills) e headless (`claude -p`)
- Worktree por fatia, 2–3 em paralelo, branch da unidade, gates objetivos completos
- Protótipos nos dois formatos, entregues por URL/comando
- Telemetria + retro
- Harness: inventário, diagnóstico (com colisões e steering), biblioteca local, bundle, provisionamento e aplicação das melhorias da retro, para o Claude Code
- `forge init` com auditoria de guardrails, retentativas e reavaliação de impacto quando um documento muda
- Projetos multi-repo: workspace, config por repo, especialistas (modelos + vínculos), fatias com partes por repo, ambiente de integração para e2e e PRs finais em ordem

**Fora (próximas versões):**
- Adaptadores Codex e Antigravity (headless só onde os termos permitirem, §6.5)
- Mod herdr e app nativo
- Avaliação visual na UI, comentários inline em PRD/Spec e painel de cota
- Sync com GitHub, GitLab e Jira; gatilhos externos (ex.: error tracker abrindo Patch)
- Uso por times (revisores diferentes para PRD e Spec)

### 11.1 Fatias paralelas + branch da unidade

- **Fronteira de fatias:** o planner deriva da Spec as fatias cujas dependências já foram mergeadas no branch da unidade, e as independentes rodam em paralelo (até o limite de concorrência).
- **Base:** cada worktree parte da ponta do branch da unidade **no seu repo** e faz merge dela antes de abrir o PR. Numa fatia multi-repo, cada parte segue isso no próprio repo.
- **Conflitos:** o planner não coloca na mesma fronteira fatias com arquivos previstos sobrepostos. Se houver conflito, a fatia volta para o executor.
- **Divergência:** se a execução revela que a Spec está errada, a fatia para, a Spec é revisada e reaprovada (D36), e só então a fronteira continua.
- **Fechamento:** fronteira vazia → revisão do conjunto → avaliação final → PR final para a `main` → promoção → retro (se houve sinais).

### 11.2 Fase 0: fluxo mínimo construído à mão (dogfooding)

O suficiente para o Forge começar a desenvolver a si mesmo:

- `forged` com o estado na workspace, a API mínima e telemetria básica
- Modelo de dados completo (projeto → workspace → repos → especialistas), mesmo rodando só com o repo do forge e um especialista
- CLI: `forge init`, `forge start`, `forge status`, aprovação de gates (documentos abertos no editor)
- Servidor MCP + skill de interview (árvore só com nós de entrevista) que redige o PRD ou a mini-spec
- Trilhas **Patch e Task**, e Feature com fatias sequenciais: Specifier → Planner → Test author → Executor → Verifier → Reviewer (2 eixos), com trava, vermelho na partida e gate de tamanho
- Worktree por fatia + PR via `gh`; branch da unidade; gate lido do PR

Todo o resto do MVP (UI, Researcher, nós tipados, Discovery, protótipos, paralelismo, retro, harness completo) é construído **como unidades de trabalho do Forge**, em `~/projects/forge`.

## 12. Lacunas em aberto

Decisões de produto: nenhuma em aberto no momento (D1–D77).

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
- Matt Pocock, [mattpocock/skills](https://github.com/mattpocock/skills) (MIT) e os artigos do AI Hero ([to-spec](https://www.aihero.dev/skills-to-spec), [to-tickets](https://www.aihero.dev/skills-to-tickets), [implement](https://www.aihero.dev/skills-implement), [code-review](https://www.aihero.dev/skills-code-review), [retro](https://www.aihero.dev/skills-retro)). Ideias reimplementadas a partir de `grilling`, `domain-modeling`, `wayfinder`, `research`, `prototype`, `diagnosing-bugs`, `to-spec`, `to-tickets`, `tdd`, `implement-spec`, `code-review`, `retro` e `software-factory`. Fonte de D22, D32 e D49–D65.
