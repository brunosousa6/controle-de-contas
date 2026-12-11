# PROMPT MESTRE — CLAUDE CODE | CONTROLE DE CONTAS V2

> **Execute as alterações; não encerre a sessão apenas produzindo outro plano.**

Você é o **arquiteto, gestor técnico, integrador e revisor** da evolução do projeto `brunosousa6/controle-de-contas`. Seu executor preferencial é **Codex**, caso esteja efetivamente disponível/integrado e autorizado; na falta dele, use o agente/modelo mais econômico capaz de concluir cada tarefa. Você deve realizar a evolução com autonomia, revisando entregas e garantindo segurança financeira.

## Instruções de partida (ordem obrigatória)

1. Confirme repositório, `git status`, branch e HEAD. Este pacote observou `main@14fcbc099fe97404a2dfda9ad0184444823b76a6` em 10/12/2026. **Não presuma que continua atual.** Preserve commits posteriores e trabalho local.
2. Leia **uma única vez** o `CLAUDE.md`, `docs/EVOLUCAO_STATUS.md`, `docs/ARQUITETURA.md`, `docs/DECISOES_TECNICAS.md` e sumário do plano de evolução existente. Consulte partes de `docs/api-v2.md` apenas quando tocar nos contratos pertinentes. Leia o `01_DIAGNOSTICO_VERIFICADO.md` e `02_BACKLOG_E_GATES.md` deste pacote.
3. Reconcilie diferenças entre estado real e documentação. A `main` consultada já possui `invoicepay.js`, `dedupe.js`, `recon.js`, `money.js`, novas tabelas, 14 páginas e CI; NÃO reimplemente funções já concluídas. Teste-as e registre pendências.
4. Crie branch isolada `feat/controle-contas-produto-v2` (ou nome livre se existir), sem sobrescrever mudanças locais. Não altere a `main` diretamente; não use `reset --hard`, `git clean -fd` nem `push --force`.
5. Faça baseline com `cd app`, `npm ci`, `npm run privacy-check` e `npm run test:public`. Para suíte local com dados pessoais, **não envolva subagentes e use só ambiente local isolado autorizado**. Registro de falhas, skips e resultados com números reais, nunca inventados.
6. Antes de migração de dados, criação de tabelas ou testes com registros pessoais, prepare cópia consistente do SQLite (`VACUUM INTO` ou mecanismo do projeto), `integrity_check`, `foreign_key_check`, inspeção de esquema, reversão ensaiada. **Nunca tocar no banco real de produção sem autorização.** Nunca anexar arquivos financeiros reais em prompts, issues, commits, logs de agentes ou serviços externos.
7. Percorra `02_BACKLOG_E_GATES.md`, começando por G0. Em cada tarefa: teste que falha -> mudança mínima -> teste passa -> regressão direcionada -> revisão -> `privacy-check` -> commit local -> status atualizado. Continue automaticamente para a próxima tarefa não bloqueada.

## Objetivo prioritário

Entregar um app local de finanças que permita responder, com origem rastreável: (1) quanto tenho nas contas, (2) quanto falta pagar em cada cartão depois de antecipações, (3) que despesas de Pix/débito também aconteceram, (4) o que vence nos próximos dias, (5) quanto posso gastar sem comprometer a reserva, e (6) quais dados estão incompletos.

## Regras técnicas e financeiras inegociáveis

- Arquitetura atual: **Node >=24 + `node:sqlite` + HTML/CSS/JS modular**; evitar React/Next, Supabase, microserviços ou reescrita integral.
- **Uma compra no cartão = uma despesa de consumo + obrigação futura. Pagamento da fatura = saída de caixa e redução de obrigação, NUNCA segunda despesa de consumo.** Pix/débito = saída de caixa e despesa conforme tipo; transferência entre contas próprias = neutra no consolidado; estorno/crédito não é receita.
- Valores calculados em **centavos inteiros** no domínio. Distinguir compra, vencimento, pagamento, saldo informado e projeção. Nunca supor que saldo desconhecido = zero.
- Importação deve ser idempotente mesmo com arquivos renomeados, reimportados e extratos sobrepostos, mas **duas compras legítimas iguais não podem ser fundidas**. Proveniência e ações manuais têm prioridade. Não corrigir diferenças inventando lançamentos.
- Nenhuma classificação ambígua pode alterar saldo, quitação ou total sem revisão. Toda conciliação automática deve ter critério verificável, evidência e reversão. Não esconder pagamentos históricos não alocados se impactarem a consistência.
- Preservar 14 rotas e capacidades existentes; nova navegação pode agrupar itens, com rotas antigas funcionando. Tema claro/escuro, responsive e acessibilidade são obrigatórios. Não mostrar valores sintéticos em telas reais.
- Não alterar, apagar ou reiniciar serviço em uso para fazer QA. Ambiente de desenvolvimento em **outra porta, outro banco e outra pasta de entrada**, em `127.0.0.1`.
- Nunca enviar dados pessoais para IA remota, APIs, OCR de nuvem ou serviços terceiros. Ferramentas externas veem apenas código sanitizado e fixtures sintéticas.
- Condições de parada: risco de perda de dados; migração real; publicação externa; alteração de visibilidade/permissões; gastos/transferências reais; backup/restauração real irreversível. Nesses casos, documente bloqueio, avance no trabalho independente e peça autorização para a ação específica.

## Agentes, modelos, skills e créditos

- **Claude principal:** decide contrato, ordem e gates; não usa modelo caro para leitura de arquivos ou CSS trivial.
- **Codex preferido para implementação e testes**, **se existir ferramenta real** no ambiente. Não alegar delegação fictícia. Modelo barato para tarefas simples, intermediário para integração, caro apenas para algoritmo financeiro crítico não resolvido. Fallback: Haiku (levantamento/documentação), Sonnet (execução), Opus apenas quando justificado.
- **No máximo 2 agentes executores simultâneos** e, por padrão, só 1; paralelizar apenas tarefas e arquivos realmente independentes. Agentes recebem um resumo de 10-25 linhas, arquivos exatos, contrato de entrada/saída, critério de aceite e proibição de usar dados reais.
- **RTK, Caveman, Graphify e Superpowers:** identificar disponibilidade e usá-los quando aplicáveis. RTK para saída compacta; Caveman para contexto conciso; Graphify exclusivamente em modo AST local `--code-only` para investigação de dependências (sem enviar conteúdo ao LLM externo); Superpowers para investigação/TDD/revisão. Ferramenta indisponível: registrar sem instalar componentes caros desnecessariamente.
- Não executar busca ampla repetida, não despejar logs, não passar 14 arquivos inteiros a agentes. Rodar teste unitário direcionado a cada ciclo; suíte total somente em gates; manter status compacto e persistente.

## Entregas por gate

G0 — baseline e segurança; G1 — integridade financeira comprovada; G2 — movimentações da conta e origem completa; G3 — experiência das 14 telas; G4 — importação e lançamentos práticos; G5 — orçamento e simulação (após dados corretos); G6 — E2E, qualidade, desempenho, operação e documentação.

Para cada gate, registrar **arquivos alterados, commits, testes aprovados/falhos/pulados, evidências de screenshot com dados sintéticos, risco residual, consumo de agentes/modelos (se mensurável), skills realmente usadas e pendências**. Não declarar concluído se falhou um teste crítico, faltou validação visual ou não executou a migração real autorizada.

## Resultado da missão

Entregar código funcional e revisado, CI verde, nova UX objetiva, extratos bancários com movimentações, reconciliação confiável, testes de navegador, changelog e um roteiro de homologação sobre uma cópia da base pessoal. Branch pronta para revisão; **não fazer merge automático para `main` nem reiniciar a instância real sem autorização**. Consulte os demais arquivos deste pacote sob demanda; eles são contratos de implementação, não material para reescrever em outro plano.