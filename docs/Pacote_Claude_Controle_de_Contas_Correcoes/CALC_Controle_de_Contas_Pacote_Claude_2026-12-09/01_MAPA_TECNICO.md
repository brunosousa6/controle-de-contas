# Mapa do código e hipoteses a verificar

Fonte: `main` pública `c5501682...` consultada em 09/12/2026. As observacoes abaixo sao inferencias da leitura estatica, NÃO bugs reproduzidos em runtime. Use testes para confirmar, inclusive os casos que já funcionam.

| Arquivo / trecho | Comportamento observado | Investigacao especifica |
|---|---|---|
| `app/mercadopago.js` `parseMercadoPago`, por volta das linhas 144-155 | Soma pagamentos e créditos do PDF para validar o total, mas um `continue` em pagamentos evita criar um movimento individual em `parsed.rows`; créditos viram `estorno`. | Registrar proveniencia dos pagamentos sem contaminar compras nem duplar banco/cartão. Preservar verificação rigorosa de totais. |
| `app/importer.js` `importPdfText`/`pdfNeedsRead` | PDF aceito e memorizado por tamanho, mtime e leitor; revisoes no parser podem não reprocessar importacoes antigas. | Versionar parser/reprocessamento idempotente, sem duplicar nem sobrescrever correcoes manuais. |
| `app/lib.js` `parseOFX` | Classifica pagamento positivo por regex em `MEMO`; UID usa conta, data, valor, memo e ocorrencia, não apenas FITID. | Testar variantes de descricao, sinais, compra/estorno com FITID repetido e identidade de operação entre arquivos. Não presumir que o código usa FITID como única chave. |
| `app/lib.js` `parseNubankCSV` | CSV negativo e `pagamento`; compra positiva e `despesa`. | Unificar semantica com OFX, evitando inversao de sinal. |
| `app/reconcile.js` `matchPayments`/`applyReconcile` | Faz casamento exato ou com tolerancia e baixa compromisso como pago integralmente; não representa multiplas baixas parciais da mesma fatura. | Separar sugestao de casamento, pagamentos aplicados e quitacao completa; não autoquitar diferencas não zero sem critério seguro. |
| `app/db.js` | Esquema atual v5; `cash_marks` e `auto_marks` usam `key` único por evento. | Modelo atual e insuficiente para 2+ pagamentos por compromisso; avaliar nova tabela/colunas via migração idempotente e reversível. |
| `app/cashflow.js` `collect` | Cria evento de fatura pelo total de compras/estornos e abate créditos; estados do fluxo usam `paid` booleano. | Projetar so o SALDO RESTANTE, considerando pagamento parcial, âncora de conta e vencimento, sem descontar a mesma saida duas vezes. |
| `app/queries.js` `summary` e `byCard` | Expone `total` da fatura e `paid` booleano. | Acrescentar campos para consumo bruto, pagamentos aplicados, créditos, devido e status parcial/quitada com compatibilidade. |
| `app/credits.js` | Transporta saldo credor de fatura fechada do MESMO cartão, sem virar dinheiro em conta. | Preservar esta regra e garantir que pagamento antecipado não vira crédito duplicado. |
| `app/invoicegap.js` | Compara saldo oficial a pagar com despesas menos estornos e so alerta se oficial > linhas por mais de R$ 1. | Não e correto afirmar que todo pagamento antecipado gera alerta falso: um pagamento costuma reduzir o oficial e produzir gap negativo (silencioso). Ajustar diagnosticos para comparar grandezas equivalentes e identificar causas verificaveis. |
| `app/importer.js` `importBank` | Extrato bancario âncora saldo e concilia; associa conta primaria ou a única ativa; não registra movimentos como cartão. | Evitar associar extrato a conta errada e não mexer em saldo de outra conta; usar confirmacao se ambiguidade. |
| `app/public/js/pages/cards.js`/`saldo.js`/`imports.js` | Telas existentes para cartões, fluxo e importacoes. | Alterar o minimo necessario para evidenciar saldo residual e sugestoes de revisão. |

## Contratos/documentos preexistentes
- `docs/api-v2.md`: data da compra vs mês de vencimento da fatura; cartões, assinaturas, emprestimos, limites e endpoints existentes.
- `app/test/reconcile.test.js`, `app/test/invoice-gap.test.js`, `app/test/revisão-crédito.test.js`, `app/test/revisão-baixas.test.js`, `app/test/lib.test.js`, `app/test/bank-statement.test.js`: exemplos e regressao existente.
- `app/test/helpers.js`, `app/test/revisão-helpers.js`: factories sintéticas, `:memory:`/temporarios e relogio fixo. Reutilize-as.
- `app/package.json`: script `npm test` inclui `test/local/*.test.js`, embora `app/test/local/` não exista no checkout público. Verifique a compatibilidade do runner antes de considerar a suite executavel sem dados privados.
- `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`: plano histórico de evolucao integral; NÃO repetir toda a estrutura, manter foco nos P0 deste pacote.

## Correcoes de interpretação importantes
1. O código já diferencia pagamento e estorno nos importadores OFX/CSV. O trabalho e fechar a lacuna entre registro de pagamento, conciliação entre fontes e saldo de fatura, não inventar a classificacao do zero.
2. `invoicegap.js` não altera diretamente os totais de fatura: gera aviso e influencia estimativa. Teste impacto antes de refatorar.
3. `credits.js` usa saldo credor informado no extrato de cartão, o que NÃO e a mesma coisa que pagamento parcial registrado no banco.
4. Os testes privados reais não estao no repositório (ignorado por `.gitignore`). Nunca publicalos.
