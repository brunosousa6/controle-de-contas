# G2: ledger de movimentos bancários (contrato T20)

Status: aprovado pelo Claude principal em 11/12/2026. Implementação nas tarefas T21–T26 do pacote V2.
Este documento detalha `docs/DECISOES_TECNICAS.md` e o arquivo `03_REGRAS_FINANCEIRAS.md` do pacote; não os substitui.

## Decisão central: ledger-sombra

As linhas do extrato de conta corrente passam a ser guardadas como movimentos de primeira classe. Durante o G2 elas **não alimentam** `summary`, `cards` nem `cashflow`.
Motivo: o resumo já conta faturas de cartão, conta conjunta, empréstimos e receitas por outros caminhos. Somar Pix/débito direto contaria os quatro em dobro.
Um movimento só vira `consumo` depois de classificado como despesa sem vínculo, num passo posterior, explícito e testado.

**Prova de não vazamento (obrigatória em cada tarefa):** banco sintético, então `homologar copiar` → `retrato`, depois migração e reprocessamento de extratos, então `retrato` → `comparar` **sem** `--permitir`. Qualquer mudança em `_cents` das métricas atuais reprova a tarefa.

## Identidade

- Uma linha do extrato tem uma identidade só: o `uid` que `lib.js` já gera (`sha(conta|data|valor|memo)#ocorrência`). É a mesma chave de `recon_items.row_uid` e das referências do lado banco em `invoice_payment_refs`. Não criar uma segunda chave.
- A ocorrência é contada dentro de cada arquivo. Arquivos sobrepostos têm os mesmos `uid`. Dois Pix idênticos e legítimos no mesmo arquivo têm `#1` e `#2`. Portanto a quantidade real por chave é o **máximo entre arquivos, nunca a soma** (MB01, MB02, MB03).
- A identidade é por movimento, não por arquivo. Não reproduzir o `DELETE ... WHERE file=?` do `importBank`.

## Esquema (aditivo)

- `bank_movements`: `id`, `account_id`, `uid` (UNIQUE com `account_id`), `date`, `amount_cents` assinado, `currency` ('BRL'), `name`, `memo` sanitizado, `movement_type`, `category`, `cat_manual`, `status` (`ativo`, `revisao`, `ignorado`), `link_kind`/`link_ref` (preenchidos no T23), `first_seen_at`, `updated_at`.
- `bank_movement_sources`: `movement_id`, `file`, `position`, `import_at`; UNIQUE(`movement_id`, `file`). Desfazer ou apagar um arquivo remove só a referência dele; o movimento sai apenas quando não sobra nenhuma. Exceção (T21): movimento sem fonte mas com decisão manual (`cat_manual`, `ignorado` ou vínculo) é mantido, para a decisão nunca se perder.
- Decisão manual (`cat_manual`, `status` ignorado, vínculo confirmado) nunca é sobrescrita por reimportação.
- Migração: tabelas criadas por `ensure` aditivo, como em `invoicepay.ensure`. Antes da primeira criação, um backup `contas.backup-pre-movimentos.sqlite` (VACUUM INTO, nunca sobrescreve). Rollback ensaiado em cópia sintética: apagar as duas tabelas e o resto do banco fica idêntico (`comparar`).

## Escrita

- Só depois que a conta foi resolvida, dentro do mesmo `inTx` que grava o saldo. Os caminhos `toReview` (sem identidade, data futura, moeda estrangeira, origem não vinculada) gravam **zero** movimentos (MB12, MB13).
- Quando uma revisão é resolvida, o reprocessamento chama `importBank` de novo: os movimentos aparecem nesse momento, uma vez só.
- Não depende de `bb && date` (o extrato sem saldo também grava movimentos).
- Reprocessamento: o sync pula arquivos com mesmo mtime e tamanho, então extratos já importados não entram sozinhos. Criar um caminho idempotente "reprocessar extratos" (função + rota autenticada). Na base real ele só roda na homologação. Até lá a cobertura aparece como `sem_cobertura`, nunca como zero.

## Classificação (T23)

`movement_type`: `pix_saida`, `pix_entrada`, `debito`, `tarifa`, `juros`, `credito`, `transferencia_propria`, `pagamento_cartao`, `parcela_emprestimo`, `receita`, `outro`.
Regras genéricas, nunca nomes de pessoas ou estabelecimentos reais em código ou testes:
- Transferência para conta própria (inclusive a conjunta) é neutra no consolidado e contada uma vez só; a da conjunta já é compromisso fixo.
- Parcela de empréstimo liga a `loan_payments`; pagamento de cartão liga por `invoice_payment_refs`.
- Entrada liga a `incomes` ou vai para revisão (MB11). Nunca vira receita nova sozinha.
- MB14 testa o comportamento atual do T11 (desfazer reverte o pagamento lógico inteiro). A alternativa espera a decisão do dono.

## Cobertura e saldos (T24)

Verificação, não nova fonte do fluxo: entre âncoras consecutivas, `ancora_i + Σmovimentos(ancora_i, ancora_i+1] = ancora_i+1` com tolerância de 1 centavo. Fecha: `completa`. Não fecha: pendência visível com a diferença. Sem movimentos no período: `sem_cobertura`. A saída de `cashflow` não muda no G2.

## API e UI (T25–T26)

`GET /api/bank-movements?account=&from=&to=&type=&status=&page=` com paginação; `PATCH` só para categoria, status e vínculo, com desfazer. Identificadores de origem nunca vão para a resposta (só o `uid` pseudonimizado e o nome do arquivo). Na UI, movimentos ficam separados dos lançamentos do cartão, com filtro `caixa`/`consumo` explícito.
