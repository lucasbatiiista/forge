# Forge

Ferramenta de desenvolvimento de software agêntico que conduz cada pedido do dev por um fluxo estruturado (árvore de decisões, PRD, Spec, fatias verificadas e revisadas, avaliação, retro) com gates humanos onde errar ainda é barato, e que gerencia e melhora o harness dos agentes usados nesse fluxo.

## Trabalho

**Unidade de trabalho**:
Um pedido do dev acompanhado pelo Forge do início ao fim, com uma trilha, seus documentos (quando a trilha pede) e um conjunto de fatias.
_Evitar_: pedido, ticket, épico, feature

**Trilha**:
O nível de processo aplicado a uma unidade de trabalho, escolhido pela incerteza e pelo risco: Patch, Task, Feature ou Discovery.
_Evitar_: modo, fluxo, tipo de pedido

**Patch**:
Trilha para correções e ajustes pequenos, de baixa incerteza, com uma fatia só. Para bugs, começa pelo diagnóstico de bug.
_Evitar_: hotfix, bugfix (como nome de trilha)

**Task**:
Trilha para trabalho pequeno e já decidido que cabe numa fatia: entrevista curta, mini-spec (`task.md`) com gate e uma fatia. Usar só como nome da trilha.
_Evitar_: usar "task" ou "tarefa" no sentido genérico; ação (que é tipo de nó)

**Feature**:
Trilha para trabalho em domínio conhecido com mais de uma fatia: árvore de decisões, PRD, Spec, fatias no branch da unidade e avaliação final. Usar só como nome da trilha. Para "funcionalidade do produto", dizer **funcionalidade**.
_Evitar_: usar "feature" no sentido genérico

**Discovery**:
Trilha para trabalho de alta incerteza, em que a árvore de decisões é extensa e inclui pesquisas e protótipos antes do PRD.
_Evitar_: spike, exploração (como nome de trilha)

**Triagem**:
A sugestão justificada de trilha feita pelo Forge na entrada de uma unidade de trabalho, que o dev confirma ou troca.
_Evitar_: classificação

**Escalonamento**:
A troca de uma unidade de trabalho para uma trilha mais profunda no meio do caminho, sem recomeçar.
_Evitar_: upgrade, mudança de trilha

**Ciclo**:
Uma volta de execução: planejar a fronteira de fatias, escrever os testes, executar, verificar, revisar e aprovar os PRs. Uma divergência pode reabrir o PRD ou a Spec.
_Evitar_: sprint, iteração

**Fatia**:
A menor unidade executável do trabalho, derivada da Spec: um tracer bullet vertical e demonstrável, com `slice.md` e testes de aceite próprios, num worktree próprio, que vira um PR e tem no máximo ≈ 500 linhas de lógica.
_Evitar_: issue, tarefa, story, incremento, slice (em texto em português)

**Tracer bullet**:
Uma fatia que atravessa todas as camadas (dados, API, UI, testes) por um caminho estreito, e por isso pode ser demonstrada sozinha. É o oposto da fatia horizontal (uma camada por vez).
_Evitar_: fatia por camada

**Fronteira**:
O conjunto de itens cujos pré-requisitos já estão resolvidos e que podem ser tratados agora. Vale para fatias (as que podem rodar em paralelo) e para nós da árvore de decisões.
_Evitar_: backlog, fila, próximos passos

**Branch da unidade**:
O branch `forge/<unidade>` que recebe os PRs das fatias de uma Feature ou Discovery. Só chega à `main` pelo PR final, depois da avaliação final.
_Evitar_: branch de feature, integration branch (em texto em português)

**Protótipo**:
Um artefato descartável para gerar reação antes de decidir: lógica (HTML que percorre cenários) ou UI (variações radicalmente diferentes). Fica num branch descartável e nunca é mergeado; só a decisão validada segue adiante.
_Evitar_: POC, MVP, rascunho

## Projetos e especialistas

**Projeto**:
Um conjunto de repositórios tratado como um produto (ex.: Softsuite: frontend, API .NET, API Java, CD e docs). Um repo pode participar de vários projetos.
_Evitar_: produto (sozinho), solução, sistema

**Workspace**:
A pasta local, não versionada, que materializa um projeto: contém o `.forge/` com o estado (local e individual do dev) e referencia os repos por caminho (subpastas ou externos).
_Evitar_: pasta do projeto, monorepo, área de trabalho

**Repo de docs**:
O repositório designado pela workspace (opcional) para receber, via PR, o conhecimento de projeto promovido: GLOSSARY-MAP e ADRs entre repos.
_Evitar_: wiki, repo central

**Especialista**:
Um perfil que cumpre os papéis que tocam código (Test author, Executor, Reviewer · Standards, Diagnostician) dentro de um escopo de repos, com harness, padrões e agente/modelo próprios da stack. Ex.: backend-dotnet, frontend, tester, devops, docs. O modelo fica na Biblioteca; o vínculo, na workspace.
_Evitar_: agente (que é a ferramenta), papel (que é a função), bot

**Arquiteto**:
O modo de Specifier e Planner com visão de todos os repos do projeto, que escreve a Spec e planeja fatias que atravessam repos.
_Evitar_: especialista de arquitetura, tech lead

**Parte**:
O pedaço de uma fatia que cabe a um repo, com especialista, worktree e PR próprios. Uma fatia multi-repo tem várias partes ligadas; o gate da fatia libera quando todas são aprovadas.
_Evitar_: subfatia, subtarefa

**Contrato**:
A interface entre partes de repos diferentes (endpoint, evento, schema), fixada na Spec antes da execução e alterada só de forma retrocompatível (expand–contract entre repos).
_Evitar_: integração (sozinho), API (sozinho)

**Ambiente de integração**:
Os serviços dos repos afetados rodando juntos a partir dos worktrees da fatia, subidos e derrubados pelo Verifier com o comando declarado na workspace, para os testes de aceite e2e.
_Evitar_: staging, ambiente de teste (sozinho)

## Árvore de decisões

**Árvore de decisões**:
O mapa persistido (`interview.yaml`) do destino, dos nós tipados e das dependências de uma unidade de trabalho, percorrido até o caminho para o PRD ficar claro.
_Evitar_: questionário, lista de perguntas, mapa

**Destino**:
O que a árvore de decisões precisa produzir (normalmente o PRD). É definido primeiro e fixa o escopo.
_Evitar_: objetivo (sozinho), meta

**Nó**:
Uma decisão ou investigação da árvore, de um destes tipos: entrevista, pesquisa, protótipo ou ação.
_Evitar_: ticket, pergunta (sozinho)

**Ação**:
Tipo de nó para trabalho manual que precisa acontecer antes de uma decisão (ex.: criar uma conta para avaliar uma API). Não decide nada; destrava uma decisão.
_Evitar_: task, tarefa

**Rodada**:
Um conjunto de perguntas da entrevista: todos os nós de entrevista da fronteira, numerados e com resposta recomendada. Usar só no contexto da entrevista.
_Evitar_: usar "rodada" para ciclo ou tentativa

**Ainda não especificado**:
O que se sabe que está no escopo, mas ainda não dá para perguntar com precisão. Vira nó quando a fronteira chega lá.
_Evitar_: backlog, TODO, a definir

**Fora de escopo**:
O que foi conscientemente excluído de uma unidade de trabalho. Nunca volta, a não ser que o destino mude.
_Evitar_: descartado, futuro

## Documentos

**Pesquisa**:
O levantamento de fatos internos (código, schema) e externos (documentação, versões), feito pelo Researcher a partir de fontes primárias e registrado com citações em `research.md`.
_Evitar_: investigação, discovery (que é nome de trilha)

**PRD**:
O documento de produto (`prd.md`), legível por humanos: problema, usuários e sua perspectiva, objetivos, requisitos (`R*`) com critérios (`C*`), fora de escopo, restrições e suposições. É revisado pelo dev como dono do produto e só muda por alteração reaprovada.
_Evitar_: intenção, briefing, requisitos (sozinho)

**Spec**:
O documento técnico (`spec.md`), legível por humanos: abordagem, módulos e interfaces, contratos, dependências com versões, seams de teste, mapa critério → teste e plano de fatias. É revisada por um humano técnico antes de qualquer execução.
_Evitar_: SDD, design doc, plano técnico

**Mini-spec**:
O documento único (`task.md`) da trilha Task: problema, comportamento esperado, critérios, seam, fora de escopo e suposições, em meia página.
_Evitar_: spec curta, ticket

**Requisito** / **Critério**:
Um item numerado do PRD (`R1…`) e cada condição que o aceita e que pode falhar (`C1…`). São os IDs que a rastreabilidade segue.
_Evitar_: user story, AC (sozinho)

**Suposição**:
Uma afirmação de um documento que não vem de uma decisão, de um fato pesquisado nem do código. Fica numa seção própria e precisa ser aprovada ou corrigida explicitamente.
_Evitar_: premissa, hipótese (que é do diagnóstico de bug)

**Rastreabilidade**:
A ligação registrada (`trace.json`) entre critérios, seções da Spec, seams, fatias e testes. Critério sem cobertura bloqueia a aprovação da Spec e a avaliação final.
_Evitar_: matriz, mapeamento

**Promoção**:
O passo, ao fechar a unidade, que move o conhecimento durável para `GLOSSARY.md`, ADRs e `CODING_STANDARDS.md`. Depois disso, PRD e Spec viram histórico.
_Evitar_: arquivamento, documentação final

**ADR**:
Um registro de decisão do projeto (`docs/adr/`), criado só quando a decisão é difícil de reverter, surpreendente sem contexto e fruto de um trade-off real.
_Evitar_: RFC, decisão (sozinho)

**Log da unidade**:
O registro (`log.md`) das decisões tomadas dentro de uma unidade de trabalho. Não substitui um ADR.
_Evitar_: decisions, histórico

## Testes e freios

**Seam**:
A interface pública onde o comportamento é observado e testado, sem olhar a implementação. Os seams são acordados na Spec; o ideal é um só, no nível mais alto possível.
_Evitar_: ponto de teste, camada de teste

**Testes de aceite**:
Os testes escritos pelo Test author antes da execução de uma fatia, nos seams acordados. São a forma executável dos critérios que a fatia cobre, precisam falhar no commit de partida e ficam travados.
_Evitar_: testes da fatia, spec da fatia

**Trava dos testes**:
O registro dos hashes dos testes de aceite e do commit em que estavam vermelhos (`tests-lock.json`), que impede o executor de alterá-los.
_Evitar_: trava da spec, freeze, congelamento

**Context pack**:
O que o executor de uma fatia recebe: ponteiros para PRD, Spec, pesquisa, glossário e commits anteriores, mais um briefing mínimo da fatia. São ponteiros, não cópias.
_Evitar_: prompt, contexto (sozinho), briefing

**Gate**:
Um ponto do fluxo que bloqueia o avanço até ser liberado. É só um estado: nenhuma execução fica esperando por ele.
_Evitar_: checkpoint, aprovação (sozinho)

**Gate objetivo**:
Um gate liberado por máquina: comando de reprodução, testes vermelhos na partida, testes, tipos, lint, CI do PR, tamanho da fatia, trava dos testes e cobertura da rastreabilidade.
_Evitar_: CI, checks

**Gate humano**:
Um gate liberado por uma pessoa: reação ao protótipo, aprovação do PRD, da Spec ou da mini-spec, aprovação do PR de cada fatia, avaliação final e PR final.
_Evitar_: review (sozinho), sign-off

**Verificação**:
A checagem determinística de uma fatia pelos gates objetivos, feita pelo Verifier no daemon, sem LLM. Responde "passa nos checks?".
_Evitar_: validação, QA, revisão

**Revisão**:
O julgamento de um diff por agentes independentes em dois eixos, Standards e Spec, com achados citados e sem veredito misturado. Feita por fatia e do conjunto. Responde "está bem construído?" e "é a coisa certa?".
_Evitar_: code review (sozinho), verificação, avaliação

**Avaliação**:
O julgamento humano de um resultado contra o PRD. Responde "isso resolve o problema?".
_Evitar_: validação, aceite, review

**Avaliação final**:
A avaliação da unidade de trabalho inteira contra os critérios (`C*`) do PRD, feita depois da revisão do conjunto. Só ela libera o PR final.
_Evitar_: encerramento, aceite final, retrospectiva

**Tentativa**:
Uma execução de uma fatia pelo executor. Depois de N tentativas sem passar na verificação ou na revisão, a fatia vira gate humano.
_Evitar_: retry

**Diagnóstico de bug**:
O início do Patch de bug: construir um comando de reprodução, minimizá-lo, levantar 3–5 hipóteses refutáveis e instrumentar, antes de corrigir (`diagnosis.md`).
_Evitar_: debug (sozinho), investigação

**Comando de reprodução**:
Um comando já executado que fica vermelho com o bug, é determinístico, rápido e roda sem humano. É o gate de entrada do Patch de bug.
_Evitar_: repro (sozinho), passo a passo

## Papéis e execução

**Papel**:
Uma função do fluxo: Triager, Interviewer, Researcher, Prototyper, Diagnostician, Specifier, Planner, Test author, Executor, Verifier, Reviewer (Standards e Spec), Evaluator, Retro ou Curator. É uma função, não um processo nem um produto: o mesmo agente pode cumprir vários papéis.
_Evitar_: agente (para papel), persona, cargo

**Agente**:
Uma ferramenta de IA de terceiros que executa papéis, acessada pela assinatura do dev: Claude Code, Codex, Antigravity CLI (`agy`).
_Evitar_: modelo, LLM, bot, IA

**Execução**:
Uma rodada de um papel headless, do disparo até o fim. Nunca espera humano: termina e registra o resultado no estado, e a ação humana posterior dispara a próxima execução. Faz claim do item antes de começar.
_Evitar_: sessão, job, run (em texto em português)

**Adaptador**:
O componente do Forge que traduz invocação, eventos, permissões e harness de um agente específico.
_Evitar_: driver, plugin, integração

**Modo interativo**:
Uma etapa conduzida no chat normal de um agente com o dev, em que o Forge participa via MCP e skills: triagem, entrevista, reação a protótipos e avaliação final.
_Evitar_: modo chat, modo manual

**Modo headless**:
Uma etapa em que o Forge dispara um agente sem conversa (ex.: `claude -p`) e coleta o resultado.
_Evitar_: modo batch, modo automático, background

**Cota**:
O limite de uso da assinatura de um agente, que restringe quantas execuções podem rodar em paralelo.
_Evitar_: rate limit (sozinho), créditos, tokens

**Telemetria**:
O registro por execução (`telemetry.jsonl`) de papel, tokens, duração, ferramentas, tentativas e resultado. Alimenta a retro e o controle de cota.
_Evitar_: logs, métricas (sozinho)

**Retro**:
A análise, ao fechar uma unidade que teve sinais, de onde os agentes travaram, que propõe melhorias do ambiente (checks, ponteiros, padrões, harness). Nada muda até o dev escolher.
_Evitar_: retrospectiva de time, post-mortem, lições aprendidas

## Plataforma

**Daemon**:
O processo local (`forged`), um por máquina e servindo várias workspaces, que detém o estado, aplica o fluxo, roda a verificação, é o único a criar execuções e o único a escrever `.forge/`.
_Evitar_: servidor, backend, core (sozinho)

**Superfície**:
Um cliente do daemon pelo qual o dev vê o estado e libera gates: CLI, UI, painel do herdr e app nativo.
_Evitar_: frontend, interface, cliente (sozinho)

**Estado**:
Tudo que o Forge registra sobre um projeto e suas unidades de trabalho, guardado no `.forge/` da workspace, local e individual.
_Evitar_: banco, dados, contexto

## Harness

**Harness**:
O conjunto de itens de harness que um agente carrega numa sessão.
_Evitar_: setup, ambiente, config

**Item de harness**:
Um elemento instalável que altera o comportamento de um agente: skill, plugin, hook ou servidor MCP.
_Evitar_: extensão, add-on, ferramenta

**Escopo de harness**:
Onde um item de harness está ativo: global (todos os projetos do dev) → workspace → repo → especialista. O mais específico prevalece.
_Evitar_: escopo (sozinho, que também é o escopo de um especialista), nível, contexto

**Biblioteca**:
A fonte única de itens de harness do dev, de onde o Forge sincroniza para cada agente e escopo.
_Evitar_: repositório, registry, catálogo

**Bundle**:
Os itens de harness distribuídos com o Forge e exigidos pelo fluxo, como as skills de interview e glossary e o servidor MCP do Forge.
_Evitar_: built-ins, core skills

**Requisito de harness**:
A declaração de quais itens de harness um papel ou projeto precisa para rodar.
_Evitar_: dependência, pré-requisito

**Provisionamento**:
Garantir que os requisitos de harness de uma etapa estejam ativos no agente antes dela rodar: por chamada no modo headless, e antes da sessão no modo interativo.
_Evitar_: instalação, setup

**Inventário**:
O retrato dos itens de harness ativos, por agente e escopo, incluindo o que a sessão realmente carregou.
_Evitar_: listagem, scan

**Diagnóstico de harness**:
A análise do inventário que aponta duplicatas, conflitos, itens não usados, colisões de nome e steering inchado ou sem efeito.
_Evitar_: diagnóstico (sozinho), lint, auditoria, health check

**Guardrail**:
Um check automático do repositório que roda sem depender do agente: hook de pre-commit ou job de CI com lint, tipos e testes. O `forge init` aponta como achado um repo sem guardrails.
_Evitar_: proteção, safety net
