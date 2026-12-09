# Plano de implementacao em gates curtos

Escopo obrigatório: confiabilidade de faturamento/importação e transparencia no frontend. Não migrar de stack; não reescrever frontend; não executar fases futuras do plano histórico.

## G0 - Isolamento, baseline e testes públicos [bloqueia as alteracoes]
1. `git status`/HEAD; preserve trabalho existente; crie/reuse branch `fix/faturas-pagamentos` a partir do estado apropriado.
2. Verifique Node >=24 para `node:sqlite`; `pdftotext` apenas quando testar PDF; execute suite pública em banco temporario. Se `npm test` exigir `test/local/` ausente, ajuste scripts para `test:public` sempre funcional e `test:local` opcional sem comprometer seguranca; documente.
3. Teste de migração para v5/v6 em copia sintética, `PRAGMA integrity_check` e `foreign_key_check`. Nenhum dado real.
4. Registre somente baseline e possiveis falhas, sem stdout com dados financeiros pessoais.
**Gate:** suite pública executada e falhas preexistentes reconhecidas; ambiente isolado.

## G1 - Modelo de pagamento vinculado a fatura [maior prioridade]
Implementar registro monetario explicito para cada pagamento/adiantamento, com vinculo a `(card_id, invoice_month)` OU estado `nao_alocado/precisa_revisao`. Campos conceituais: `id`, `card_id`, `invoice_month`, `amount_cents` positivo, `date`, `source_type`, `source_ref`, `external_identity?`, `status`, `created_at`, `reversed_at?`, `note?`. Não usar valor decimal como identificador.
- Escolher modelo DB pequeno, auditavel, idempotente; criar migração de schema (possível v6), indices/chave de idempotencia, backup de aplicação e compatibilidade v5. Não quebrar `cash_marks`: marcacao legada integral continua interpretada, mas não conte o mesmo pagamento duas vezes.
- Suportar 1 pagamento integral, N pagamentos parciais, pagamento antecipado, estorno/refund separado, pagamento sem fatura correspondente e ajustes manuais reversiveis.
- Regra contabil: `residual = max(0, obrigacao_bruta_antes_dos_pagamentos - pagamentos_aplicados)`. Se o emissor trouxe `saldo_oficial_liquido` que JÁ inclui certos pagamentos, use esse saldo como ponto de partida e deduza SOMENTE pagamentos posteriores a data da posicao. Nunca subtraia pagamentos embutidos no total oficial uma segunda vez. Crédito credor so com evidencia; não inferir crédito de cartão so pelo debito bancario excedente.
- Valor nominal da compra e valor de caixa sao visoes diferentes; pagamento NÃO e gasto novo nem receita, e reverte/baixa uma obrigação existente.
**Gate:** testes G1 e migração idempotente passam sem mudar despesas originais.

## G2 - Normalizacao/identidade dos importadores [prioridade alta]
- Expor eventos canonicos `compra`, `pagamento`, `estorno`, `encargo`, `ajuste` com `source_ref`, origem, sinais normalizados e identidade deduplicavel com critério conservador.
- PDF Mercado Pago: preservar `consumos`, `anterior`, `encargos`, `pagamentos`, `créditos`, `total`, e captura individual dos pagamentos; pagamentos anteriores podem referir-se a outra fatura, NÃO atribuir automaticamente ao mês atual sem evidencia. Validação contabilidade em centavos antes de gravar.
- OFX cartão (BB/Nubank): pagamento positivo detectado sem confundir crédito/estorno; `TRNTYPE=PAYMENT` isolado NÃO define tipo. CSV Nubank: pagamento negativo vira o mesmo dominio canonico. Não unir duas compras legitimas iguais.
- Regra de pareamento entre fontes: IDs de origem confiaveis primeiro; cartão+valor+data+descricao apenas sugerem, e ambiguidades pedem revisão. Não usar `FITID` sozinho como deduplicador.
- Versao do parser deve permitir reprocessar PDFs anteriores sem alteracao do arquivo; duplicatas, categorias editadas, ignoradas, parcelas e baixa manual devem sobreviver.
- Conta bancaria: não associar extrato a conta errada se ha varias; usar revisão em ambiguidade.
**Gate:** mesmos arquivos em qualquer ordem não alteram totais ou criam pagamentos repetidos.

## G3 - Fluxo/Resumo e conciliação [prioridade alta]
- `reconcile.js`: diferenciar `matched_exact`, `suggested`, `partial`, `ambiguous`, `fully_paid`, `reversed`. Pagamento parcial nunca fecha fatura. Mais de um pagamento pode compor 1 fatura. Valores com diferença/tolerancia devem ser sugeridos ou explicitamente tratados, não dados como igualdade exata silenciosa.
- `cashflow.js`: para faturas com adiantamento, projetar apenas saldo residual no vencimento; preservar datas de pagamento e ancoras de saldos. Pagamentos anteriores a âncora já estao refletidos no saldo informado, entao NÃO descontar de novo.
- `queries.js`, `credits.js` e API: alinhar campos em `summary`, `/api/cards`, `/api/cashflow` e detalhes da fatura. `gasto` original não muda quando fatura e quitada.
- Respeitar cancelamento/manual override e lapides (`auto_marks.undone`); reimportacao não restaura baixa desfeita.
**Gate:** cenarios de parcial/integral/estorno/crédito reproduzidos e iguais em todas as telas.

## G4 - Diagnostico de divergencias [prioridade media/alta]
- Em `invoicegap.js`, verificar composição do total oficial: saldo anterior + compras + taxas - pagamentos - créditos - estornos (conforme fonte); separar `divergencia explicada`, `não explicada`, `dados insuficientes` e `linhas faltantes` SOMENTE quando comprovado.
- Preservar total do PDF como referência; `saldo a pagar` não pode ser comparado a `consumos` bruto sem reconciliar pagamentos. Para OFX sem composição confiavel, manter aviso de baixa confianca, não criar despesa ficticia de ajuste.
- Na tela de importação mostrar origem, itens, valor oficial, valor conciliado e causa quando não fechar; nunca publicar conteudo privado em logs.
**Gate:** importador recusa fatura PDF aritmeticamente inconsistente e explica sem gravar dados errados.

## G5 - Tela essencial e entrega [prioridade media]
- Na tela Cartões, explicitar `compras/consumos`, `créditos e estornos`, `pagamentos/adiantamentos`, `saldo restante`, `status` (aberta, fechada, parcial, quitada, crédito a conferir). Rotular fonte real vs calculado/estimado.
- Dar opção de revisar pagamento sugerido, confirmar alocacao a fatura, desfazer sem apagar original e consultar histórico. Não criar um novo dashboard completo.
- Adicionar testes de API, UI basica e smoke test em servidor local/porta alternativa. Documentar campos novos e compatibilidade em `docs/api-v2.md`.
- Atualizar `docs/EVOLUCAO_STATUS.md` com dados anonimos; commits pequenos; relatório final curto.
**Gate:** demonstracao local com fixture sintética: fatura 1000, pagamento 300 antes do vencimento, restante 700, importação repetida sem duplicar, valor original de gasto preservado.

## Fora do escopo
Nova IA de categorizacao, front-end totalmente novo, assistente de financas, patrimonio, nuvem, mobile, comparativo de investimentos, OCR pesado e integracoes bancarias online. Podem virar backlog posterior, não bloquear este pacote.
