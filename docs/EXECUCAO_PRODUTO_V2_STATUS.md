# Execução do produto V2: status

Pacote: `docs/Pacote_Claude_Controle_de_Contas_Evolucao_Completa_V2/Controle_de_Contas_Pacote_Claude_V2_2026-12-10/` (só instruções, sem dados pessoais).
Branch: `feat/controle-contas-produto-v2`, criada a partir de `main` @ `14fcbc0` (o mesmo SHA de referência do pacote).
O status geral continua em `docs/EVOLUCAO_STATUS.md`. Este arquivo nunca contém valores financeiros reais.

## Retomada (ler só isto)

- Último gate: G0 (em execução)
- Tarefa ativa: G0/T03 (capturas) e G1/T12–T13
- Decisão pendente do usuário: o desfazer pela fonte dupla mantém o pagamento enquanto houver outra fonte? (hoje reverte o pagamento inteiro)
- Próximo bloqueio conhecido: homologação com cópia da base real (precisa de autorização do dono)

## Ferramentas

| Ferramenta | Estado |
|---|---|
| Codex | indisponível nesta sessão (não há ferramenta); nenhuma delegação para Codex foi feita |
| Agentes Claude | disponíveis; Haiku/Sonnet conforme o `CLAUDE.md` |
| RTK, context-mode, Caveman, Superpowers | ativos |
| Graphify | só `--code-only` (AST local) |

## Tabela de execução

| Gate | Tarefa | Status | Evidência | Commit |
|---|---|---|---|---|
| G0 | T00 HEAD, estado local e leitura dos contratos | PASSOU | `main` @ `14fcbc0` igual ao `origin/main`; árvore limpa; pacote V2 versionado depois do `privacy-check` ok | G0/T00 |
| G0 | T01 baseline | PASSOU | `npm ci` ok; `privacy-check` ok; `npm run test:public`: 206 testes, 206 passaram, 0 falharam, 0 pulados | — |
| G0 | T02 ambiente paralelo sintético | PASSOU | `npm run dev:sintetico` (porta 3100, banco/entrada/backups temporários, `SEED_LOCAL`=exemplo; recusa porta 3000 e `app/contas.sqlite`); `test/dev-sintetico.test.js` 4/4 | G0/T02 |
| G1 | T10–T11 invariantes de fatura e reversão de fonte dupla | PASSOU | `diagnose` sem diferença falsa com saldo oficial bruto (reproduzido); F01/F02/F03/F07, T11-a/b em `test/g1-invariantes.test.js` 7/7; públicos 213/213 | 82ae680 |
| G0 | T03 capturas das 14 páginas (1440x900 e 390x844) | PENDENTE | | |

## Pendências herdadas

- Pacote de faturas (V1): homologação com cópia da base real NÃO executada; precisa de autorização.
- Três testes locais em `test/local/reconcile.test.js` esperam baixa automática com 2 ou mais contas; pela regra 3.2 o extrato vai para a revisão. A decisão é do usuário; esses testes não foram editados.
