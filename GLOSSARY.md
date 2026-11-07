# Forge

Ferramenta de desenvolvimento de software agêntico que conduz cada pedido do dev por um fluxo estruturado (entrevista, pesquisa, PRD, Spec, fatias verificadas, avaliação) com gates humanos onde errar ainda é barato, e que gerencia o harness dos agentes usados nesse fluxo.

## Trabalho

**Unidade de trabalho**:
Um pedido do dev acompanhado pelo Forge do início ao fim, com uma trilha, seus documentos (PRD e Spec, quando a trilha pede) e um conjunto de fatias.
_Evitar_: pedido, ticket, épico, feature


**Trilha**:
O nível de processo aplicado a uma unidade de trabalho, escolhido pela incerteza e pelo risco: Patch, Feature ou Discovery.
_Evitar_: modo, fluxo, tipo de pedido

**Patch**:
Trilha para correções e ajustes pequenos, de baixa incerteza, cuja spec é um único teste que falha.
_Evitar_: hotfix, bugfix (como nome de trilha)

**Feature**:
Trilha para trabalho novo em domínio conhecido, com entrevista curta, pesquisa, PRD e Spec. Usar só como nome da trilha. Para "funcionalidade do produto", dizer **funcionalidade**.
_Evitar_: usar "feature" no sentido genérico

**Discovery**:
Trilha para trabalho de alta incerteza, em que um protótipo vem antes do PRD.
_Evitar_: spike, exploração (como nome de trilha)

**Triagem**:
A sugestão justificada de trilha feita pelo Forge na entrada de uma unidade de trabalho, que o dev confirma ou troca.
_Evitar_: classificação

**Escalonamento**:
A troca de uma unidade de trabalho para uma trilha mais profunda no meio do caminho, sem recomeçar.
_Evitar_: upgrade, mudança de trilha

**Ciclo**:
Uma volta de execução: planejar a fronteira de fatias, escrever os testes, executar, verificar e revisar os PRs. Uma divergência pode reabrir o PRD ou a Spec.
_Evitar_: sprint, iteração

**Fatia**:
A menor unidade executável do trabalho, derivada da Spec: tem `slice.md` e testes próprios, roda num worktree próprio, vira um PR e tem no máximo ≈ 500 linhas de lógica.
_Evitar_: issue, tarefa, story, incremento, slice (em texto em português)

**Fronteira**:
O conjunto de itens cujos pré-requisitos já estão resolvidos e que podem ser tratados agora. Vale para fatias (as que podem rodar em paralelo) e para decisões da entrevista (as perguntas da rodada).
_Evitar_: backlog, fila, próximos passos

**Protótipo**:
Um artefato descartável, feito na trilha Discovery, que serve para gerar a reação do dev antes do PRD. Nunca é mergeado.
_Evitar_: POC, MVP, rascunho

## Documentos, especificação e verificação

**Pesquisa**:
O levantamento de fatos internos (código, schema) e externos (documentação, versões de bibliotecas), feito pelo Researcher e registrado com fontes em `research.md`.
_Evitar_: investigação, discovery (que é nome de trilha)

**PRD**:
O documento de produto (`prd.md`), legível por humanos, que define o problema, os usuários e sua perspectiva, objetivos, requisitos (`R*`) com critérios de aceite (`C*`), fora de escopo e restrições. É revisado pelo dev como dono do produto e só muda por alteração reaprovada.
_Evitar_: intenção, briefing, requisitos (sozinho)

**Spec**:
O documento técnico (`spec.md`), legível por humanos, que define como o PRD será implementado: abordagem, onde no código, contratos, dependências com versões, estratégia de testes e plano de fatias. É revisada por um humano técnico antes de qualquer execução.
_Evitar_: SDD, design doc, plano técnico

**Requisito** / **Critério**:
Um item numerado do PRD (`R1…`) e cada condição verificável que o aceita (`C1…`). São os IDs que a rastreabilidade segue.
_Evitar_: user story, AC (sozinho)

**Rastreabilidade**:
A ligação registrada (`trace.json`) entre critérios do PRD, seções da Spec, fatias e testes. Critério sem cobertura bloqueia a aprovação da Spec e a avaliação final.
_Evitar_: matriz, mapeamento

**Testes da fatia**:
Os testes que falham escritos pelo Test author antes da execução de uma fatia. São a forma executável dos critérios que a fatia cobre.
_Evitar_: spec da fatia, testes de aceite (sozinho)

**Trava dos testes**:
O registro dos hashes dos testes da fatia (`tests-lock.json`), que impede o executor de alterá-los.
_Evitar_: trava da spec, freeze, congelamento

**Context pack**:
O pacote entregue ao executor de uma fatia: os trechos do PRD e da Spec referenciados pela fatia, os fatos da pesquisa, o glossário, os arquivos previstos e as restrições.
_Evitar_: prompt, contexto (sozinho), briefing

**Gate**:
Um ponto do fluxo que bloqueia o avanço até ser liberado.
_Evitar_: checkpoint, aprovação (sozinho)

**Gate objetivo**:
Um gate liberado por máquina: testes, tipos, lint, CI do PR, tamanho da fatia, trava dos testes e cobertura da rastreabilidade.
_Evitar_: CI, checks

**Gate humano**:
Um gate liberado por uma pessoa: reação ao protótipo, aprovação do PRD, aprovação da Spec, aprovação do PR de cada fatia e avaliação final.
_Evitar_: review (sozinho), sign-off

**Verificação**:
A checagem de uma fatia contra os seus testes e a Spec, feita pelo verifier: gates objetivos mais o julgamento do que a máquina não verifica.
_Evitar_: validação, QA, teste (no sentido de etapa)

**Avaliação**:
O julgamento humano de um resultado contra o PRD. Responde "isso resolve o problema?", não "isso cumpre a Spec?".
_Evitar_: validação, aceite, review

**Avaliação final**:
A avaliação da unidade de trabalho inteira contra os critérios (`C*`) do PRD, feita quando a fronteira esvazia. Só ela fecha uma unidade de trabalho.
_Evitar_: encerramento, aceite final, retrospectiva

**Tentativa**:
Uma execução de uma fatia pelo executor. Depois de N tentativas sem passar na verificação, a fatia vira gate humano.
_Evitar_: retry

**Árvore de decisões**:
O mapa persistido (`interview.yaml`) das decisões de uma unidade de trabalho e das dependências entre elas, percorrido pela entrevista em rodadas.
_Evitar_: questionário, lista de perguntas

**Rodada**:
Um conjunto de perguntas da entrevista: toda a fronteira de decisões, numerada e com resposta recomendada. Usar só no contexto da entrevista.
_Evitar_: usar "rodada" para ciclo ou tentativa

## Papéis e execução

**Papel**:
Uma função do fluxo, como Triager, Interviewer, Researcher, Prototyper, Specifier, Planner, Test author, Executor, Verifier, Evaluator ou Curator. É uma função, não um processo nem um produto: o mesmo agente pode cumprir vários papéis.
_Evitar_: agente (para papel), persona, cargo

**Agente**:
Uma ferramenta de IA de terceiros que executa papéis, acessada pela assinatura do dev: Claude Code, Codex, Antigravity CLI (`agy`).
_Evitar_: modelo, LLM, bot, IA

**Adaptador**:
O componente do Forge que traduz invocação, eventos, permissões e harness de um agente específico.
_Evitar_: driver, plugin, integração

**Modo interativo**:
Uma etapa conduzida no chat normal de um agente com o dev, em que o Forge participa via MCP e skills. Usado para triagem, entrevista, reação ao protótipo e avaliação.
_Evitar_: modo chat, modo manual

**Modo headless**:
Uma etapa em que o Forge dispara um agente sem conversa (ex.: `claude -p`) e coleta o resultado. Usado para prototyper, planner, specifier, executor e verifier.
_Evitar_: modo batch, modo automático, background

**Cota**:
O limite de uso da assinatura de um agente, que restringe quantas fatias podem rodar em paralelo.
_Evitar_: rate limit (sozinho), créditos, tokens

## Plataforma

**Daemon**:
O processo local (`forged`) que detém o estado, aplica o fluxo e é o único a escrever `.forge/`.
_Evitar_: servidor, backend, core (sozinho)

**Superfície**:
Um cliente do daemon pelo qual o dev vê o estado e libera gates: CLI, UI, painel do herdr e app nativo.
_Evitar_: frontend, interface, cliente (sozinho)

**Estado**:
Tudo que o Forge registra sobre unidades de trabalho, guardado em `.forge/`.
_Evitar_: banco, dados, contexto

**Log da unidade**:
O registro (`log.md`) das decisões tomadas dentro de uma unidade de trabalho. Não substitui um ADR.
_Evitar_: decisions, histórico

**ADR**:
Um registro de decisão do projeto (`docs/adr/`), criado apenas quando a decisão é difícil de reverter, surpreendente sem contexto e fruto de um trade-off real.
_Evitar_: RFC, decisão (sozinho)

## Harness

**Harness**:
O conjunto de itens de harness que um agente carrega numa sessão.
_Evitar_: setup, ambiente, config

**Item de harness**:
Um elemento instalável que altera o comportamento de um agente: skill, plugin, hook ou servidor MCP.
_Evitar_: extensão, add-on, ferramenta

**Escopo**:
Onde um item de harness está ativo: **global** (todos os projetos do dev) ou **projeto** (um repositório).
_Evitar_: nível, contexto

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

**Diagnóstico**:
A análise do inventário que aponta duplicatas, conflitos e itens não usados.
_Evitar_: lint, auditoria, health check
