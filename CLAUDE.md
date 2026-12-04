# CLAUDE.md — regras permanentes do projeto Controle de Contas

App local de finanças pessoais: Node 24 + `node:sqlite` + JS puro (`app/`), interface em pt-BR, escuta só em 127.0.0.1.
Direção do produto: `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`. Ele é executado em esteira, fase a fase.

## Memória do projeto (ler antes de agir; não duplicar)
| Papel | Arquivo |
|---|---|
| STATUS e TASKS (estado, tabela de tarefas, bloqueios, próximo passo) | `docs/EVOLUCAO_STATUS.md` |
| ARCHITECTURE | `docs/ARQUITETURA.md` + `docs/DECISOES_TECNICAS.md` |
| Testes, comandos e cobertura V01–V38 | `docs/TESTES_E_VALIDACAO.md` |
| Privacidade, backup e restauração | `docs/PRIVACIDADE_E_RECUPERACAO.md` |
| API | `docs/api-v2.md` |

## Regras inegociáveis (resumo do plano §1.1)
- Nunca versionar dados pessoais. Ficam fora do Git: `app/contas.sqlite*`, `Dados Base/`, `backups/`, `app/seed.local.js`, `app/test/local/`, `.env`, `graphify-out/`. Rode `npm run privacy-check` (em `app/`) antes de cada commit.
- Nunca alterar o banco real para fazer um teste passar. Use cópias com `VACUUM INTO` e bancos temporários. Agentes delegados não leem o banco real nem os arquivos locais.
- Dados sintéticos só em testes. Escreva os commits sem valores reais.
- Sem push forçado, reescrita de histórico ou mudança de visibilidade do GitHub sem autorização explícita. O push usa a conta `brunosousa6`, cujo token só vale para os comandos deste repositório. A conta ativa do `gh` é de outro projeto: não troque.
- Toda baixa ou decisão automática precisa de evidência de origem e de um jeito de desfazer.
- Para reiniciar o servidor real: encerre o processo `node server.js` e rode `iniciar-oculto.vbs`.

## Economia de tokens: o Claude principal é arquiteto e gestor
- O Claude principal planeja, delega, revisa, integra e valida. A implementação vai para agentes.
- Escolha o modelo mais barato que dê conta da tarefa e escale só com justificativa:
  - **Haiku**: buscas, leitura direcionada, documentação, mudanças simples e repetitivas.
  - **Sonnet**: funcionalidades, correções, refatoração e integrações.
  - **Opus**: arquitetura crítica e problemas em que os modelos mais baratos falharam.
- Cada agente recebe só o objetivo, o contexto mínimo, os arquivos relevantes, as restrições, os critérios de aceitação e as regras de privacidade acima.
- Agentes em paralelo só se não mexerem nos mesmos arquivos.
- Não releia o que já foi entendido. Prefira leituras parciais (offset/limit), buscas e grafo. Não despeje logs longos: redirecione para arquivo e use grep para `^ℹ (pass|fail)` e `^✖`.
- Durante o trabalho, rode testes direcionados. A suíte completa (`node --test --test-concurrency=1` em `app/`) roda nos marcos de entrega.
- Ao fim de cada etapa, faça um resumo compacto: atividades, agentes, modelo e esforço usados, skills usadas, testes, problemas e próximos passos. Não invente métricas de consumo.

## Ferramentas (verificadas em 04/12/2026)
| Ferramenta | Estado | Uso |
|---|---|---|
| RTK 1.2.0 | ativo (hook no terminal) | já reduz a saída dos comandos |
| context-mode | ativo | saídas grandes são indexadas; use buscas |
| Graphify (`graphifyy` 0.9.108, Python) | disponível (CLI) | `python -m graphify extract app --code-only` (só AST local, sem LLM) gera `app/graphify-out/graph.json`; consulte com `python -m graphify explain "<símbolo>" --graph app/graphify-out/graph.json` e `query`/`path`. Atualize com `python -m graphify update app` depois de mudanças grandes |
| Superpowers 7.0.2 | instalado neste projeto (`.claude/settings.json`) | skills de planejamento, TDD, debug e verificação; use no ciclo de cada tarefa |
| Caveman 5.1.0 | instalado neste projeto | modo de comunicação comprimida; hooks Node locais (sem rede); vale também para os subagentes |
| Skill graphify | instalada em `~/.claude/skills/graphify` | use **só** `--code-only`/`update` (AST local): o modo completo manda documentos para um LLM, o que este projeto proíbe para dados pessoais |
