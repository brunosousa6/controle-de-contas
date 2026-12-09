# Testes de aceite - valores 100% SINTÉTICOS

Usar `node:test` e helpers existentes; adicionar testes pequenos (por exemplo `app/test/partial-payments.test.js`, `app/test/import-payment-integration.test.js`, `app/test/official-balance.test.js`). Criar bancos isolados. Nenhum valor desta matriz e valor real da base privada. Conferir comportamento no backend, no fluxo e no resumo, não apenas na interface.

| ID | Cenario (fixture sintética) | Esperado |
|---|---|---|
| T01 | Fatura do cartão A total exigivel R$ 1.000,00, vence 10/12; pagamento integral em 04/12. | Pagamento R$ 1.000,00, residual R$ 0,00, status quitada; gasto original R$ 1.000,00; fluxo não cobra novamente em 10/12. |
| T02 | Fatura R$ 1.000,00, pagamento antecipado R$ 300,00 em 04/12, saldo bancario informado 06/12. | Residual R$ 700,00 em 10/12; os R$ 300,00 já estao na âncora bancária e NÃO sao descontados de novo. |
| T03 | Fatura R$ 1.000,00; pagamentos R$ 300,00 e R$ 200,00 antes do vencimento. | Dois movimentos distintos; residual R$ 500,00; status parcialmente paga. |
| T04 | A mesma transferencia de R$ 300,00 aparece no banco e na fatura do cartão. | Uma única quitacao vinculada; duas referências de origem se confirmadas, ou item pendente de revisão se identidade incerta. |
| T05 | Pagamento R$ 1.200,00 para fatura de R$ 1.000,00. | Residual zero; excesso R$ 200,00 fica pendente/verificavel, so vira crédito de cartão com evidencia do emissor; nunca receita. |
| T06 | Estorno de compra de R$ 100,00, sem pagamento bancario. | Consumo corrigido pelo estorno; não vira quitacao bancaria nem salario. |
| T07 | Pagamento do cartão no OFX positivo; no CSV Nubank aparece como valor negativo. | Ambos viram classe canonica pagamento, não despesa ou receita, preservada a semantica de cada arquivo. |
| T08 | OFX possui `FITID` repetido para compra e estorno distintos. | Duas operações distintas preservadas; importação repetida idempotente. |
| T09 | Duas compras legitimas iguais (dia, loja, valor); 2 arquivos com os mesmos registros. | As duas compras permanecem; a segunda importação não multiplica o total. |
| T10 | Fatura aberta/parcial chega antes da fechada; depois recebe PDF/OFX fechado. | Fechada substitui provisorio correspondente; parcelas futuras e categorias manuais permanecem corretas. |
| T11 | PDF informa pagamento da fatura anterior, consumos novos e estorno. | Relacionar pagamento a obrigação correta (ou pedir revisão); não reduzir consumo novo duas vezes. |
| T12 | PDF valido já importado; muda versao do parser e se reimporta sem editar arquivo. | Reprocessar quando necessario; mesma contagem e saldos; preservar classificacoes editadas e histórico de pagamentos. |
| T13 | Total oficial difere de compras por pagamento, saldo anterior ou taxa. | Diagnostico explica composição quando houver dados; não inventa compras faltantes automaticamente. |
| T14 | Extrato BANKACCTFROM, duas contas ativas sem identificacao inequívoca. | Não atualizar conta errada; item para revisão de associacao. |
| T15 | Usuario desfez uma baixa automática. | Mesma importação não reaplica o item; acao auditavel. |
| T16 | Pagamento depois da data-âncora, antes do vencimento. | O fluxo apresenta saida na data do pagamento e somente residual no vencimento; nunca 2x. |
| T17 | Parcela de emprestimo e fatura do cartão sao compromissos distintos, com mesmo valor. | Não conciliados por erro quando ambiguidade; baixa manual preservada. |
| T18 | Fatura zerada/credora com saldo oficial positivo de R$ 150,00; cartão gasta R$ 100,00 no mês seguinte. | Não cria receita bancária; abate R$ 100,00 uma vez, deixa R$ 50,00 de crédito para fatura posterior. |
| T19 | Fatura com obrigação bruta R$ 1.000,00, pagamento de R$ 300,00 JÁ incluido no PDF oficial de saldo R$ 700,00. | Residual R$ 700,00 (NÃO R$ 400,00); pagamento anterior documentado não e abatido novamente do saldo oficial liquido. |

## Conferencias cruzadas por teste
1. `summary.byCard` / página Cartões, `/api/cashflow`, eventual detalhe da fatura, tabela de pagamento e relatório de importação devem concordar centavo a centavo.
2. `SELECT` antes/depois: nenhuma duplicata indevida, mesma contagem de compras originais, categorias manuais preservadas.
3. Reexecute importação de forma identica; repita na ordem reversa de PDFs/OFX/CSVs. Resultado financeiro invariavel.
4. `PRAGMA integrity_check` e `PRAGMA foreign_key_check` sem falhas. Migração repetida não modifica valores indevidamente.
5. Baseline de testes preexistentes continua passando; se alguma assertiva antiga incorporava bug, substitua com explicacao, não apague teste para 'ficar verde'.
6. Teste local de PDF apenas se leitor `pdftotext` estiver disponível; se não, informe que foi pulado, não aprovado.

## Homologacao opcional com Dados Base.zip (privado)
Não adicionar ZIP, extratos PDF/CSV/OFX reais, fotos, `.claude/settings.local.json`, chaves nem seeds ao Git. Extraia fora do repositório (ou no diretorio ignorado `Dados Base/`, sempre verifique `git status`). Nunca imprimir nomes, contas, movimentos e valores reais em logs públicos. Use sub-processo de teste LOCAL que so reporte PASSA/FALHA e divergencias numericas agregadas sem dados pessoais; nunca enviar arquivos para APIs/agentes remotos. Não execuar a homologacao na base viva. Se usar copia do banco real, fazer snapshot SQLite consistente e excluir da pasta de versionamento. A homologacao real e complementar, não substitui testes sintéticos.
