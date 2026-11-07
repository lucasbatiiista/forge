# Forge

Ferramenta de desenvolvimento de software agêntico que conduz cada pedido do dev por um loop estruturado em torno de uma intenção viva, e que gerencia o harness dos agentes usados nesse loop.

## Trabalho

**Unidade de trabalho**:
Um pedido do dev acompanhado pelo Forge do início ao fim, com uma intenção, uma trilha e um conjunto de fatias.
_Evitar_: pedido, ticket, épico, feature

**Intenção**:
O documento de uma página (`intent.md`) que define o problema, o resultado esperado e os critérios de sucesso de uma unidade de trabalho. É a referência contra a qual tudo é avaliado e só muda por alteração aprovada.
_Evitar_: PRD, requisitos, briefing

**Trilha**:
O nível de processo aplicado a uma unidade de trabalho, escolhido pela incerteza e pelo risco: Patch, Feature ou Discovery.
_Evitar_: modo, fluxo, tipo de pedido

**Patch**:
Trilha para correções e ajustes pequenos, de baixa incerteza, cuja spec é um único teste que falha.
_Evitar_: hotfix, bugfix (como nome de trilha)

**Feature**:
Trilha para trabalho novo em domínio conhecido, com entrevista curta antes da intenção. Usar só como nome da trilha. Para "funcionalidade do produto", dizer **funcionalidade**.
_Evitar_: usar "feature" no sentido genérico

**Discovery**:
Trilha para trabalho de alta incerteza, em que um protótipo vem antes da intenção.
_Evitar_: spike, exploração (como nome de trilha)

**Triagem**:
A sugestão justificada de trilha feita pelo Forge na entrada de uma unidade de trabalho, que o dev confirma ou troca.
_Evitar_: classificação

**Escalonamento**:
A troca de uma unidade de trabalho para uma trilha mais profunda no meio do caminho, sem recomeçar.
_Evitar_: upgrade, mudança de trilha

**Ciclo**:
Uma volta do loop: planejar a fronteira de fatias, especificar, executar, verificar e avaliar.
_Evitar_: sprint, iteração

**Fatia**:
A menor unidade executável do trabalho: tem spec própria, roda num worktree próprio e vira um PR.
_Evitar_: issue, tarefa, story, incremento, slice (em texto em português)

**Fronteira**:
O conjunto de itens cujos pré-requisitos já estão resolvidos e que podem ser tratados agora. Vale para fatias (as que podem rodar em paralelo) e para decisões da entrevista (as perguntas da rodada).
_Evitar_: backlog, fila, próximos passos

**Protótipo**:
Um artefato descartável, feito na trilha Discovery, que serve para gerar a reação do dev antes da intenção. Nunca é mergeado.
_Evitar_: POC, MVP, rascunho

## Especificação e verificação

**Spec**:
A definição executável de uma fatia: o `slice.md` (objetivo, escopo, critérios Given/When/Then) mais os testes que falham escritos antes da execução. Os testes são a spec de fato.
_Evitar_: SDD, design doc, especificação técnica

**Trava da spec**:
O registro dos hashes dos testes da spec (`spec-lock.json`), que impede o executor de alterá-los.
_Evitar_: freeze, congelamento

**Context pack**:
O pacote entregue ao executor de uma fatia: o trecho relevante da intenção, a spec, o glossário, os arquivos previstos e as restrições.
_Evitar_: prompt, contexto (sozinho), briefing

**Gate**:
Um ponto do loop que bloqueia o avanço até ser liberado.
_Evitar_: checkpoint, aprovação (sozinho)

**Gate objetivo**:
Um gate liberado por máquina: testes, tipos, lint e trava da spec.
_Evitar_: CI, checks

**Gate humano**:
Um gate liberado pelo dev: aprovação da intenção, reação ao protótipo e avaliação. A avaliação de uma fatia é liberada pela aprovação do PR.
_Evitar_: review (sozinho), sign-off

**Verificação**:
A checagem de uma fatia contra a sua spec, feita pelo verifier: gates objetivos mais o julgamento do que a máquina não verifica.
_Evitar_: validação, QA, teste (no sentido de etapa)

**Avaliação**:
O julgamento humano de um resultado contra a intenção. Responde "isso resolve o problema?", não "isso cumpre a spec?".
_Evitar_: validação, aceite, review

**Avaliação final**:
A avaliação da unidade de trabalho inteira contra os critérios de sucesso da intenção, feita quando a fronteira esvazia. Só ela fecha uma unidade de trabalho.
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
Uma função do loop, como Triager, Interviewer, Prototyper, Planner, Specifier, Executor, Verifier, Evaluator ou Curator. É uma função, não um processo nem um produto: o mesmo agente pode cumprir vários papéis.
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
O processo local (`forged`) que detém o estado, aplica o loop e é o único a escrever `.forge/`.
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
Os itens de harness distribuídos com o Forge e exigidos pelo loop, como as skills de interview e glossary e o servidor MCP do Forge.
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
