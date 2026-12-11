# 05 — Importação, conciliação e qualidade dos dados

Este documento detalha **G2 e G4**, sem substituir os parsers existentes. A abordagem é evolutiva: normalizar documentos, preparar prévia, decidir vínculo, confirmar, persistir com idempotência, conciliar, validar e poder desfazer.

## Pipeline recomendado

```text
Arquivo local OFX / CSV / PDF
       |
[1 Detectar instituição, tipo de conta, formato e versão]
       |
[2 Parser existente ou adaptador por banco/produto]
       |
[3 Normalização pura (data, moeda, sinal, tipo, fingerprint, fonte)]
       |
[4 Resolução de conta/cartão + cobertura + dedupe cross-file]
       |
[5 PRÉVIA em banco temporário / read-only, sem efeitos na base]
       |
[6 Revisão do usuário quando ambíguo]
       |
[7 Confirmação atômica / lote rastreável em SQLite]
       |
[8 Regras financeiras + reconciliação + validação do total oficial]
       |
[9 Relatório: novos / correspondentes / ignorados / pendentes / erros]
```

- API de prévia só consulta estado atual e calcula mudanças potenciais, sem gravar movimentos nem a aceitação de regras. Se a prévia exigir persistência, usar tabela de rascunho com TTL sem alterar valores financeiros e limpar em transação.
- A confirmação identifica univocamente o hash do arquivo e a versão da prévia; se dados mudaram, exigir nova prévia. Garantir idempotência do POST.
- Ao desfazer um lote, remover ou desativar somente suas referências exclusivas; nunca apagar transação compartilhada com outro arquivo nem desfazer categoria manual ou quitação confirmada sem diálogo de impacto.
- O status por arquivo é independente: um erro no PDF 2 não deve silenciar sucesso do OFX 1 nem emitir toast de sucesso integral.

## O que preservar

- `lib.parseOFX`, `lib.parseNubankCSV` e `mercadopago.parseMercadoPago` e seus testes legados.
- `origins.js`: identidade de banco/agência/conta usando hash local, vínculo manual e fila de importação ambígua.
- `invoicepay.js`: pagamento de fatura com várias referências, quitação parcial e estorno de pagamento.
- `dedupe.js`: duplicidade entre arquivos de cartão já sinalizada como `ignored`, com reversibilidade.
- `reconcile.js`/`recon.js`: estados sugerido, confirmado, ambíguo, não conciliado, ignorado e desfeito.
- `invoicegap.js`: total oficial da fatura e diagnóstico de divergência, sujeito a teste de casos com antecipação.
- Metadados do arquivo, saldo oficial, data de posição e pasta de entrada nunca devem vazar em relatórios públicos.

## Adaptadores

1. Identificar se o arquivo é extrato **de cartão** (`CCACCTFROM`) ou **conta bancária** (`BANKACCTFROM`) pelo conteúdo, não apenas extensão/nome.
2. Em cartão, fonte e produto determinam semântica do sinal; `Pagamento recebido` é pagamento, independentemente de exportação OFX/CSV com sinal diferente. Em conta, valor assinado indica impacto no caixa, mas a classificação financeira exige tipo e evidências.
3. `FITID` não é PK universal. Manter fingerprint/contexto e cardinalidade para arquivos sobrepostos, incluindo transações iguais legítimas.
4. Entrada de conta sem identidade inequívoca ou saldo futuro: ir para revisão, sem aplicar saldo/baixa/movimento.
5. PDF Mercado Pago: comparar compras, créditos, saldo anterior, pagamentos e total oficial em **mesma perspectiva temporal**. Se fórmula não fechar, revisão sem ajuste inventado.
6. Contas em moeda diferente de BRL: preservar informação e pedir decisão; sem conversão implícita para reais por cotação suposta.
7. Respeitar `import_reviews` e a proteção de saldos manuais na mesma data (`account_balances.source='manual'`).

## Contrato da prévia UI (`#/importar`)

A página de importação deve ter 3 etapas claras:

**Selecionar:** arrastar/selecionar arquivos ou sincronizar pasta. Exibir tipos aceitos, banco detectado, produto e período; arquivos fora do suporte aparecem como `requer revisão`, não `importado`.

**Conferir:** tabela por arquivo:

| Coluna | Conteúdo |
|---|---|
| Arquivo / tipo | nome local abreviado, formato, banco, conta mascarada |
| Destino | conta ou cartão reconhecido; seleção manual quando necessário |
| Período | datas cobertas e data do saldo oficial |
| Novos | quantos movimentos serão gravados |
| Repetidos | quantos casaram com registros existentes |
| Pendentes | quantos precisam de classificação/vínculo |
| Saldo / total | valor informado pelo emissor vs cálculo, data e eventual divergência |
| Ação | `Importar`, `Revisar origem`, `Ignorar` |

**Concluir:** mostrar por lote e arquivo `importados`, `não alterados`, `excluídos?` (deve ser 0 sem autorização), `pendentes`, `recusados`, `avisos`; links para cartão, conta, conciliação e log local. Reimportação idempotente mostra `Nenhum registro novo` e informa por quê.

## Conciliação — confiança e reversibilidade

- Só aplicar automaticamente quando identidade, valor, data e conta/fatura formam correspondência forte e **única**. Empate = `ambíguo`.
- Classificação `Pagamento de fatura`: vincular ao mês correto, mesmo quando aparece no extrato de um mês posterior. Não baixar novamente ao encontrar a mesma referência no PDF de cartão.
- `Pix entre contas próprias`: parear pontas com contas conhecidas, datas compatíveis, sinais opostos e valor igual; se apenas uma ponta existe, não inventar contrapartida.
- `Crédito bancário`: não virar receita automaticamente se pode ser estorno, resgate, empréstimo ou transferência; quando ambíguo, revisão.
- Ações `confirmar`, `ignorar`, `vincular`, `desfazer` precisam de comprovante: qual linha, arquivo, tipo, conta, valor, data, efeito sobre fatura/caixa. Avisar quando desfazer uma referência é compartilhado por outra.
- Testar que uma linha vinculada não reaparece como sugestão após reprocessamento e que uma transação rejeitada manualmente não é conciliada de novo em reimportação.

## Categorização e aprendizado local

- Regras explícitas e determinísticas antes de qualquer IA. Mostrar a regra aplicada e permitir substituir.
- Confirmação de categorização em massa com prévia: `'Você alterará 24 lançamentos; 3 já têm categoria manual e serão preservados'` (quantidades calculadas, nunca hardcoded). Padrão: **desmarcado** aplicar similares.
- Sem OCR/IA externa para extratos pessoais. Se instalar OCR local no futuro, output fica pendente até confirmar somas e posições; logs sanitizados.
- Categoria e origem devem aparecer no detalhe do movimento, não apenas na listagem global.

## Migrações seguras

- Criar tabelas/colunas adicionais com migração idempotente, versão de schema monotônica quando aplicável, índice para `account_id`, datas, fingerprint, lote.
- `PRAGMA integrity_check` e checagem de órfãos antes e depois. Ensaiar `VACUUM INTO` e rollback em cópia.
- Nunca usar `CREATE TABLE IF NOT EXISTS` silencioso como único mecanismo de compatibilidade de versões se a migração adiciona contratos críticos; documentar teste em banco legado.
- Não apagar linhas reais órfãs sem revisão. Não recalcular saldos históricos pessoais em produção automaticamente.

## Dados e scripts de teste

- Fixtures **sintéticas** cobrindo OFX conta com `BANKACCTFROM`, OFX cartão `CCACCTFROM`, CSV Nubank e PDF Mercado Pago gerado com texto compatível.
- Importar `A.ofx` + `B.ofx` (períodos sobrepostos), em ordem AB, BA e em terceira importação repetida; comparar IDs lógicos e totais.
- Testar PDF/CSV/OFX contendo a mesma compra/pagamento; duas compras idênticas válidas; FITID duplicado para débito e crédito; reversão e renomeação.
- Avaliar cobertura do extrato: se tem começo e fim conhecidos, reconciliar saldo por período. Ausência de `DTSTART` ou movimentos completos não autoriza dizer `conciliado`.

**Gate de aceite:** importação reversível/idempotente, razão de diferença explicada ou pendente, arquivo original preservado, reconciliação com prova e nenhuma gravação de dados pessoais em versões públicas.