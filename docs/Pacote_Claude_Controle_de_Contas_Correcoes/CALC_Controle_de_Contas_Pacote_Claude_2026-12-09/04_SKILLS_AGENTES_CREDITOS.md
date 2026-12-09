# Politica obrigatoria de economia de créditos e uso de skills

## Objetivo
Minimizar consumo de contexto, agentes e retrabalho SEM reduzir integridade financeira, cobertura de testes ou qualidade do código. A função do agente principal (Claude Code) e planejar a tarefa curta, delegar quando vantajoso, revisar diff e decidir proxima tarefa. Codex e executor preferencial SE disponível, sem inventar conexoes.

## Skill -> momento -> limite de custo
- **Superpowers**: usar fluxo de diagnostico e TDD/planejamento enxuto por gate. Não criar 20 planos concorrentes; guardar 1 plano de trabalho e atualizar checkboxes.
- **RTK (Rust Token Killer)**: utilizar quando já instalado para resumir saidas extensas de git, testes e buscas; conferir exit status e capturar erro completo apenas no modulo em falha. Não passar comandos destrutivos sem avaliacao.
- **Graphify**: usar no maximo uma vez no inicio ou quando dependencia não estiver clara para mapear `lib -> importer -> reconcile -> cashflow/queries -> UI`. Reutilizar mapa; não gerar grafos a cada ajuste.
- **Caveman**: usar para compactacao/contexto de exploracao, se presente e adequado. Nunca aplicar compressores a código fonte de produção nem a evidencias que precisem ser integrais.
- Skill ausente? Registrar 'indisponivel' em uma linha e continuar com ferramenta nativa. Não instalar pacotes so por cumprir checklist. Confirmar como a ferramenta realmente e usada no ambiente; não inventar CLI.

## Agentes e modelos
- Por padrão 0 ou 1 executor (preferir Codex mais barato adequado); maximo 2 simultaneos SE arquivos e testes forem independentes.
- **Baixo esforco/custo**: buscar referência de função, adicionar 1 teste sintético, atualizar docs, revisar labels e interface simples.
- **Medio**: implementar importadores, endpoints, testes de integracao ou uma funcionalidade de tela completa.
- **Alto somente pontual**: definir invariantes contabeis, politica de matching ambiguo, migração de esquema e revisão de dinheiro. Depois voltar ao modelo barato.
- Se Codex não estiver disponível no Claude Code, use o agente/modelo de menor custo que consiga cumprir a tarefa; NÃO escalar automaticamente para Opus/alto esforco em atividades mecanicas.
- Delegar so quando escopo tem arquivo(s), inputs e saida objetiva. Exemplo: 'Em `app/test/partial-payments.test.js`, adicione T01-T03 usando helpers existentes; não modifique produção; reporte teste e motivo de falha'.
- Evite 2 agentes escrevendo em `app/cashflow.js`/`app/reconcile.js` simultaneamente. Um agente testa e outro documenta em arquivos diferentes, ou execute sequencialmente.
- Subagentes trabalham SOMENTE com código público e fixtures sintéticas. Dados reais ficam em processo local privado, nunca em prompt de agente.

## Regras praticas para tokens
1. Abra arquivos pontuais com ranges e buscas (`rg`, `sed`, ferramentas já disponiveis); não leia todo `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md` a cada gate.
2. Antes de tarefa de agente: contexto maximo = objetivo, 2-4 paths, invariantes, casos TXX, restricao de privacidade e formato de resposta.
3. Ao terminar: resumo de ate 8 linhas, arquivos alterados, comando de teste e resultado, riscos. Sem colar diffs completos no chat principal.
4. Commit pequeno por gate com mensagem especifica; rode teste focado primeiro, suite pública ao fim do gate. Não executar suite longa repetidamente após alteracao de comentario.
5. Reutilize helpers de `app/test` e funcoes do dominio; não crie frameworks, loaders ou dependencias so para testes.
6. Mantenha um registro curto `docs/EVOLUCAO_STATUS.md` e um item de bloqueio se necessario; não criar relatórios gigantes por agente.
7. Não gerar screenshots, graficos ou video em cada commit; conferir visual so no gate G5.
8. Nada de navegacao web ou pesquisa de bibliotecas ate provar que o Node.js/SQLite/JavaScript local e insuficiente.
9. Não tocar em assuntos fora do escopo. Teste que falha preexistente: documentar com reproduzibilidade e corrigir se bloquear o escopo.

## Mini-prompts de agentes baratos

**Agente teste (baixo):** 'Voce executa exclusivamente testes sintéticos T02, T03, T04 de `03_TESTES_DE_ACEITE.md`; priorize helpers existentes; não toque em código de produção; informe arquivos e resultado; não leia dados reais.'

**Agente backend (medio):** 'Implemente apenas a parte aprovada do gate G2 em `app/mercadopago.js`/`app/importer.js`, com testes direcionados. Preserve parser atual e conferencias em centavos. Não refatore outras areas nem acesse dados reais. Retorne resumo curto.'

**Agente QA (baixo):** 'Revise somente o diff corrente e os invariantes de pagamentos, sem reescrever. Procure pagamento duplicado, saldo descontado duas vezes, tratamento de valores negativos e possível vazamento em logs. Responda em ate 8 linhas com evidencia por arquivo.'
