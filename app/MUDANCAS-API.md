# Mudanças de API e comportamento (app-dev6, 03/12/2026)

Texto para levar a `docs/api-v2.md` (esse arquivo fica fora de `app-dev6` e não foi alterado aqui).

## GET /api/summary
- `flow[]` ganhou: `saldoInicial`, `saldoFinal`, `saldoMinimo`, `saldoParcial` (mês da âncora), `saldoNota`, `conhecido{}` e `comPrevisao{}` (mesmos campos de saldo por modo), `previsao`, `previsaoCartao`, `previsaoConta`, `saldoComPrevisao`, `saldoInicialComPrevisao`, `saldoFinalComPrevisao`, `creditoCartao`.
  `null` significa "sem dado" (nunca vira zero): sem saldo informado = "informe o saldo"; sem receita = resultado não calculado.
- `saldo` do fluxo continua sendo o **resultado do mês** (receitas − saídas). O saldo em conta é `saldoFinal`.
- `faturas` agora filtra pelo mês pedido (antes devolvia todas as importações com saldo, de qualquer mês).
- `credits` e, em `byCard[]`, `credit`/`creditUsed`; `total` do cartão é líquido do crédito abatido.

## GET /api/transactions
- Filtro `inst_key=<contrato>`: devolve o contrato inteiro direto no servidor (sem o corte de 2000 linhas de "todos os meses").

## GET /api/cards
- Cada cartão traz `credit` (`available`, `origin`, `balanceDate`, `note`) quando a última fatura fechada tem saldo credor ainda não consumido. O sinal do OFX é preservado: `BALAMT` negativo = deve; positivo = crédito.

## Importação de PDF (fatura do cartão Mercado Pago)
- `.pdf` entra na pasta de entrada e em `POST /api/upload` (assinatura `%PDF-`, até 8 MB). Leitura por `pdftotext -layout` (poppler); caminho em `PDFTOTEXT`, padrão `pdftotext` no PATH. Sem dependência npm.
- Só vale o layout do Mercado Pago. Recusa quando a conta não fecha: soma das compras = "Consumos"; fatura anterior + consumos + encargos − pagamentos/créditos = total; parcelas do mesmo contrato com valores compatíveis. Texto embaralhado (jan/26) = recusado, sem OCR.
- Tabela nova `file_notes(file, mtime, size, status, reason, info, at)`: `importado | ignorado | recusado | sem-leitor`. PDF ignorado/recusado não é relido nem repete aviso a cada sincronização; `sem-leitor` tenta de novo.
- `GET /api/imports`: `notes[]` (com `suggestions[]`: limite e final do cartão lidos do PDF, **só sugeridos**, nunca gravados) . `warnings[]` (em `GET /api/imports` e `POST /api/sync`) ganhou `pdf_recusado` / `pdf_sem_leitor`. Itens de `results[]` de PDF (`POST /api/sync`, `POST /api/upload`) trazem `status` e `reason`.
- Vencimento = "Vencimento: dd/mm/aaaa"; ano da compra inferido pelo vencimento (e por n/total nas parceladas). "Crédito concedido" vira `kind='estorno'` (abate a fatura).
- PIX no crédito parcelado do titular (`MP*` + nome do titular no PDF): regra editável criada no banco (`rules`, `user=1`, idempotente, não sobrescreve), categoria e modalidade `Pix no crédito`. Nenhum nome fixo no código.

## Parcelas por contrato (installments.js)
- Contrato = cartão + loja + total de parcelas + compra. Data de compra **exata** quando as duas são confiáveis (OFX, PDF, manual); ±3 dias só quando uma é derivada (CSV do Nubank). Mesmo n/total no mesmo arquivo = contratos distintos. Descrição genérica "MERCADO LIVRE" (manual) consolida com "MERCADOLIVRE*LOJA".

## Estornos sem loja
- "Crédito concedido" do PDF (sem estabelecimento) casa com a compra por valor exato (a mais recente) ou pela soma de um contrato parcelado inteiro (`rule: contrato`); nunca pela regra "recentes". Sem correspondência fica `sem-compra`.

## Leitor de PDF
- O app usa `PDFTOTEXT` se definido; senão escolhe o poppler entre os `pdftotext` do PATH (mesmo com xpdf antes) e, sem poppler, o primeiro que responde; só o poppler foi validado (o xpdf desalinha linhas e a conferência recusa a fatura). Recusa é relida quando o leitor muda (guardado em `file_notes.info.reader`).

## /api/forecasts*
- Rotas existentes de previsões; nova página `#/previsoes` as usa (criar/editar/pausar/excluir, sugestões com "Ativar" e valor editável). `POST /api/forecasts/suggestions/accept` sem `start` usa o mês atual (fatura fechada do mês nunca soma, ver `state: fatura-fechada`). Em assinaturas, a confirmação de sugestão começa no mês atual e rola para o seguinte se a fatura do cartão já fechou.
- Desempenho: o casamento de estornos e a marca (`brandOf`) são memorizados; `/api/summary` com histórico, PDFs, âncora, salário e 5 previsões: cold 71 ms, p50 113 ms, máx 154 ms (antes 1.067 ms, medido com o mesmo cenário: o casamento de estornos era O(créditos × compras) recalculando a marca de cada compra para cada crédito, e a marca compilava uma regex por chamada; isso se repetia a cada ocorrência de previsão).

## Se mantiver o padrão: linha central, Pix no crédito e fatura incompleta (dev8)
- A linha central do saldo estimado é a **mediana (p50) do gasto acumulado** dos mesmos cenários da faixa p25–p75: `P75-saldo <= central <= P25-saldo` sempre (`padrao.faixa.centroForaDaFaixa` fica `[]`, mantido por compatibilidade; `flow[].padraoCentroFora` sempre `false`). `gastosPadrao`/`padrao` de cada mês = diferença entre medianas acumuladas consecutivas, repartida por cartão e por à vista/parcelas (proporção da média dos cenários, fechando em centavos); `band.byMonth[m].mid === median`.
- Pix no crédito (modalidade "Pix no crédito", MP*NOME, "Pix no Crédito - Fulano" do Nubank), à vista ou parcelado, **entra** no padrão. Seguem fora: "PIX - NOME" e "JUROS/IOF SAQUE PIX" do Ourocard (modalidade "PIX / saque no crédito"), limite convertido, anuidade, estornos, assinaturas.
- `invoicegap.js`: fatura FECHADA cujo total oficial (`imports.balance`, BALAMT do OFX / "Total a pagar" do PDF) passa da soma das linhas (despesas − estornos do cartão no mês, sem pagamentos) em mais de R$ 1,00 gera o aviso `fatura_incompleta` (`card_id`, `card`, `month`, `file`, `lines`, `official`, `diff`, `message`) em `warnings` de `GET /api/imports` e `POST /api/sync`. Linhas acima do oficial (parcelas futuras que o OFX lista) não geram aviso. A diferença entra no à vista "não detalhado" do mês na estimativa (`/api/forecasts/pattern`: `cards[].avista.undetailed`); nenhum total de fatura, fluxo ou gasto muda.
