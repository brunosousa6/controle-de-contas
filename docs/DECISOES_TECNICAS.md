# Decisões técnicas

Registro curto das decisões que mudam comportamento financeiro. Nada aqui contém valores ou identificadores reais; os exemplos são inventados.

## Fase 1 — 3.2 Vínculo extrato ↔ conta

**Problema.** `importBank` usava a conta principal (ou a única conta) para gravar o saldo do OFX. Um extrato de outra conta sobrescrevia o saldo errado.

**Decisão.** A conta vem da *origem* do arquivo: `BANKID` + `BRANCHID` + `ACCTID` (OFX `BANKACCTFROM`), moeda `CURDEF` e `ORG`.

- Persistência: tabela `account_origins(account_id, bank_id, branch_id, acct_hash, acct_mask, org)`, única por `(bank_id, branch_id, acct_hash)`. O número da conta **nunca** é gravado: guarda-se HMAC-SHA256 com um sal local (`settings.origin_salt`, gerado na primeira vez, 128 bits) e uma máscara (`••••` + até 4 últimos caracteres). O hash entra na fila de revisão e nunca é devolvido pela API.
- Origem já vinculada → usa a conta vinculada (conta arquivada → revisão).
- Origem nova → vincula sozinha **somente** no caso da primeira importação: exatamente 1 conta ativa e **nenhuma** origem vinculada no banco. Qualquer outro caso (2+ contas, origem nova com outras já vinculadas, nenhuma conta) vai para `import_reviews`.
- Vai para a revisão, sem alterar saldo, importação, marcas ou lançamentos: identidade ausente (sem `ACCTID`), moeda diferente de BRL (moeda ausente é tratada como BRL), data de saldo futura (folga de 1 dia para fuso do carimbo; antes isso era "corrigido" para hoje), origem desconhecida/ambígua, conta arquivada, nenhuma conta cadastrada.
- Nunca há fallback para a conta principal (`primary_account_id` não participa mais da escolha).
- O arquivo na fila não é relido a cada sincronização (a fila guarda mtime/size). Vincular (conta existente ou nova) reprocessa todos os arquivos pendentes da mesma origem; o arquivo é relido da pasta de entrada pelo nome gravado no banco, nunca por caminho enviado pelo cliente. Arquivos com moeda/identidade/data inválidas só podem ser descartados.
- Histórico de saldos: `account_balances.source` (NULL = legado, `manual` = informado na tela, senão o nome do arquivo) e `prev_balance`. Política na mesma data: o extrato troca saldo legado ou de outro extrato (guardando o valor anterior em `prev_balance`), mas **nunca** um saldo `manual`; nesse caso o conflito vem em `balanceConflict` no resultado da importação. Extrato retroativo entra no histórico e não troca a âncora mais recente (a âncora é a data mais recente).

**Bancos já importados (atualização).** `imports` não guardava o `ACCTID`, então a origem só pode ser derivada relendo o arquivo. Na primeira sincronização depois da atualização, todo extrato de conta já importado sem `imports.origin_id` (`card_id` nulo, `source` começando em "Extrato", `.ofx`) é relido **uma vez**:

- exatamente 1 conta ativa e nenhuma origem vinculada → vincula sozinho; o saldo reaplicado é idêntico ao já existente (apenas ganha `source`);
- caso contrário → fila de revisão. Nada é alterado: o saldo antigo continua como estava, a linha em `imports` fica intacta e o usuário vincula pela tela. Não se tenta adivinhar.

**Migração.** Aditiva e idempotente (`CREATE TABLE IF NOT EXISTS` + colunas nulas em `ensureSchema`, que roda em toda partida). `user_version` continua 5, de propósito: nada é reescrito e os testes/bancos existentes não dependem da versão. Antes da primeira aplicação em um banco v5 real (tabela `account_origins` ausente) faz-se `VACUUM INTO contas.backup-v5.sqlite` (nunca sobrescreve).

## Fase 1 — 3.3 Conciliação com estados

Camada nova sobre o casador puro `matchPayments` (inalterado: casamento único, par de compromissos, antecipado, respeito a marcas e lápide). `analyze`/`applyReconcile` atribuem um estado a cada linha do extrato e persistem em `recon_items` (única por `row_uid`; o uid é derivado do conteúdo e da conta, então arquivo renomeado ou período sobreposto não duplica).

Estados: `confirmado` (aplicado), `sugerido`, `ambiguo`, `nao_conciliado`, `desfeito` e `ignorado` (decisão do usuário; extra aos cinco do plano).

**Regra de baixa automática (`judge`, determinística).** Só baixa quando todas valem:

1. valor dentro da tolerância do casador (1,00 ou 0,3% por evento; 3,00 ou 0,25% para par; receita 5,00 ou 2%), compromisso único e data na janela (−3 a +25 dias; receita ±5);
2. a linha é transferência/pagamento (nome ou memo com Pix, TED, DOC, transferência, pagamento, boleto, tributo, débito automático);
3. para fatura e parcela de empréstimo, o texto do extrato (sem datas/horas/palavras genéricas) não aponta para um terceiro: sem favorecido no texto → aceita; favorecido igual ao titular (`settings.holder_name`, aprendido do PDF do Mercado Pago ou informado na central; **desconhecido = não presume**, aceita nome truncado pelo banco) → aceita; favorecido que combina com nome/emissor/marca do cartão ou com nome/financeira do empréstimo → aceita; qualquer outro nome → `sugerido` ("valor igual não basta", V06). Conta conjunta e receita não passam pelo teste de terceiro (o destino da conjunta é outra pessoa por natureza; receita só exige valor/data/unicidade);
4. se o compromisso tem conta esperada **com saldo próprio** e o extrato é de outra conta → `sugerido`. Compromisso de conta sem saldo informado segue saindo pela conta que paga.

`sugerido` também: movimento que não é transferência/pagamento e pagamento **parcial** (V08): valor entre 20% (mín. R$ 10) e o valor do compromisso menos a tolerância, candidato único (fatura/parcela), favorecido não terceiro. Parcial nunca quita; o evento só é abatido (`collect`) quando o usuário confirma e a linha é anterior ou igual à âncora da conta (o saldo informado já reflete o pagamento). Entrada com "estorno/devolução" de valor igual a uma baixa automática recente vira `sugerido` (reabrir o compromisso); confirmar limpa a marca. `ambiguo`: mais de um compromisso/linha compatível. `nao_conciliado`: sem candidato, últimos 60 dias, sem juros/IOF/tarifas/aplicações/resgates. Linhas já explicadas por compromisso pago não viram pendência.

**Idempotência e desfazer (V03/V09).** Reimportar não regrava confirmado, desfeito, ignorado nem itens decididos; só `sugerido/ambiguo/nao_conciliado` são reavaliados. Desfazer qualquer baixa (central ou "Desfazer" no Saldo) usa `cashflow.mark`, que mantém a lápide em `auto_marks.undone` e agora vira o item para `desfeito`. Baixas automáticas anteriores à tabela entram como itens por backfill idempotente. Confirmar/Vincular na central passam por `cashflow.mark` e gravam origem em `auto_marks` (`by_user=1`).

**Erro na conciliação (V10).** O saldo é gravado e a conciliação roda depois; se falhar, `imports.recon_error` guarda a mensagem (até 200 caracteres, sem dados do arquivo), a Saldo e a central mostram "Conciliação pendente" e "Reprocessar" refaz só a conciliação, sem tocar no saldo.

**V11.** Compromisso de saída anterior à âncora e sem baixa fica em `cf.overdue` ("Vencidos, a confirmar" no Saldo) e **não** é descontado de novo: o saldo informado é a verdade sobre o que saiu. A única ação é "Já foi pago" (marca com a data de vencimento). Não há "ainda não paguei" para vencidos porque uma marca antiga reviveria o desconto quando chega um saldo mais novo.

**Pendências conhecidas.** O teste de terceiro depende de texto de memo; bancos com memo sem nome ficam sem evidência (aceitam como "sem favorecido"). Receita não valida o pagador.

## Fase 1 — 3.5 Backup, recuperação e segurança local

Procedimentos de uso em `docs/PRIVACIDADE_E_RECUPERACAO.md`; aqui só o porquê.

- **Restauração na partida, não a quente.** A tela só valida a cópia e grava um marcador (`<banco>.restore-pending.json`, com o hash da cópia). A troca acontece em `createApp`, *antes* de `openDb`: sem handle aberto (no Windows um SQLite aberto não é substituído), com `-wal`/`-shm` velhos removidos (um WAL antigo ao lado de arquivo novo seria reaplicado) e sem passar por cima de um banco em uso (`isInUse`: travamento exclusivo; outro processo com o banco aberto → não troca e mantém o agendamento). Ordem: validar → cópia de segurança do banco atual (`VACUUM INTO` verificado; se o banco estiver ilegível, guarda os arquivos brutos `-bruto`; sem cópia não há troca) → copiar a candidata ao lado, validar de novo → apagar `-wal`/`-shm` → renomear por cima. Qualquer falha antes do rename deixa o banco intacto. Rollback = restaurar a cópia `contas-pre-restore-*` pelo mesmo fluxo. `scripts/restore.js` faz o mesmo com o aplicativo fechado (banco corrompido).
- **Validação de cópia (`backup.checkFile`)**: cabeçalho SQLite, `integrity_check` em modo somente leitura (sempre fechado), `user_version` ≤ `SCHEMA_VERSION` (esquema futuro recusado; `migrate()` sozinho o aceitaria em silêncio), tabelas essenciais desde o v1 (`users`, `tx`, `settings`, `imports`; as tabelas novas entram na migração, então cópias antigas são aceitas e migradas na partida).
- **Estado do backup em arquivo (`backup-status.json` na pasta das cópias), não em `settings`**: uma restauração devolveria o banco no tempo e apagaria a última falha/resultado. O teste existente do backup automático passou a ignorar esse arquivo.
- **Nomes** `contas-manual-*`, `contas-pre-restore-*`, `contas-importado-*` ficam fora do padrão da rotação (`contas-auto-*`): só o automático é rotacionado (14).
- **Pasta de cópias em modo de teste** nunca é a real: sem `AUTO_BACKUP_DIR`, fica ao lado do banco temporário; banco em memória não tem pasta (rotas respondem 409).
- **Criptografia**: AES-256-GCM + scrypt (N=2^15, r=8, p=1, `maxmem` explícito), sal e IV aleatórios, cabeçalho como AAD, formato `.ccbk` v1 documentado; só `node:crypto`. Destino só local (sem UNC/URL/relativo), nunca sobrescreve, fora da pasta pública; senha de 10+ caracteres, nunca gravada; importação com limite de tentativas e parâmetros do arquivo limitados (evita DoS de memória).
- **Sessões**: já havia validade absoluta (30 dias) e revogação (sair, trocar senha). Acrescentado `sessions.last_seen` (coluna nula via `EXTRA_COLS`, `user_version` continua 5) e expiração por inatividade (padrão 7 dias, `SESSION_IDLE_MIN`; validade máxima `SESSION_MAX_DAYS`); `last_seen` só é regravado após 1 min; sessão sem `last_seen` conta como vista agora. A escolha de 7 dias equilibra uso pessoal diário e segurança; pode ser reduzida por variável de ambiente.
- **Já existiam e agora têm teste**: `Cache-Control: no-store` em `/api` (reforçado antes do despacho), bloqueio de login após 5 erros (429), limite de upload (413) e PDF só até 8 MB com `%PDF-`; `pdftotext` sem shell, com tempo limite e `maxBuffer`, lendo da pasta de entrada e escrevendo na saída padrão (não há temporários). Novo: recusa de `Content-Length` acima do limite antes de ler o corpo (413 com `Connection: close`).

## Fase 1 — 3.6 Fixtures e CI

- Fixtures sintéticas em `app/test/fixtures/` (OFX de cartão e de conta, com identidade ausente e moeda estrangeira; CSV estilo Nubank; texto de fatura Mercado Pago válida/divergente/não-fatura/ilegível). O parser do Mercado Pago é testado sobre o texto; um teste gera um PDF mínimo e passa pelo `pdftotext` real, sendo pulado com o motivo se o leitor não existir (o CI instala `poppler-utils`).
- `npm test` roda `scripts/run-tests.js`: `test/*.test.js` e, se existir, `test/local/*.test.js`; sem `test/local` (CI, clone limpo) não há falha por padrão sem correspondência. `npm run test:public` roda só a pública.
- `engines.node` = `>=24`: `node:sqlite` só é liberado sem flag a partir do 22.13, mas a única versão validada (local e CI) é a 24; baixar o mínimo exige uma matriz de CI.
- `npm run privacy-check` (CI e local): regras por caminho (banco, `.ofx/.csv/.pdf` fora de `app/test/fixtures`, `.env`, `seed.local.js`, `test/local`, `Dados Base`, `backups`, `.ccbk`, logs) e por conteúdo (chaves/tokens/JWT, credencial inicial preenchida, CPF com dígitos válidos). Usa `git ls-files --cached --others --exclude-standard`; imprime só regra e caminho. `.gitignore` ganhou `!.env.example` (o padrão `.env.*` o ignoraria) e `.gitattributes` mantém as fixtures byte a byte (`-text`).
