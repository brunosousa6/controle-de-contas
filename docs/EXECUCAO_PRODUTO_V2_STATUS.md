# Execução do produto V2: status

Pacote: `docs/Pacote_Claude_Controle_de_Contas_Evolucao_Completa_V2/Controle_de_Contas_Pacote_Claude_V2_2026-12-10/` (só instruções, sem dados pessoais).
Branch: `feat/controle-contas-produto-v2`, criada a partir de `main` @ `14fcbc0` (o mesmo SHA de referência do pacote).
O status geral continua em `docs/EVOLUCAO_STATUS.md`. Este arquivo nunca contém valores financeiros reais.

## Retomada (ler só isto)

- Último gate: G1 CONCLUÍDO COM RESSALVA (231 aprovados + 1 pendente `todo`; não 232 aprovados). NÃO homologado com dados reais
- Tarefa ativa: T23, T30/T31 e T11 (fontes) concluídos; T24, T25 e T11/mesclar concluídos; T26 feito; próximo: e2e com movimentos sintéticos (tabela, correção, desfazer, Mesclar), depois G4
- Evidência geral: `npm run test:public` 292 aprovados + 1 todo, 0 falhas; privacy-check ok
- Decisões do usuário (11/12/2026): (1) pagamento com duas fontes continua válido enquanto houver uma evidência independente; separar "desvincular evidência" de "desfazer pagamento" (com confirmação e prévia); fontes divergentes vão para revisão; pagamento desfeito não volta por reimportação. (2) push da branch autorizado (sem merge, sem force). (3) `playwright-core` com o Chrome instalado autorizado; QA visual antecipado para o G3 (1440/1920/360/390, claro/escuro)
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
| G1 | T12 compatibilidade de fontes (CSV/OFX, sinais, duplicatas legítimas, parcelas, decisão manual) | PASSOU | defeito reproduzido e corrigido: mesma fatura em CSV e OFX projetava parcelas futuras em dobro; `test/g1-fontes.test.js` 8 pass + 1 todo (limite: par idêntico do mesmo dia partido entre reexportações) | 2ee5e90 |
| G1 | T13 roteiro de homologação e comparador | PASSOU | `npm run homologar` (copiar/retrato/comparar, só leitura no retrato); `test/homologar.test.js` 6/6 em bancos sintéticos; `docs/HOMOLOGACAO_BASE_REAL.md`. Execução na base real: PENDENTE (autorização) | G1/T13 |
| G2 | T20 contrato do ledger bancário | PASSOU | `docs/G2_LEDGER_BANCARIO.md` | b26ef9a |
| G2 | T21–T22 ledger-sombra de movimentos | PASSOU | `test/g2-movimentos.test.js` 12/12: MB01, MB02 (2 ordens), MB03, MB04, MB12, MB13, decisão manual, fontes, reprocessamento idempotente; paridade `homologar comparar` sem `--permitir` = 0 diferenças em `_cents`; rollback ensaiado (retrato idêntico). Públicos 250 + 1 todo | 88d9460 |
| G3 | T31 menu em 4 grupos | PASSOU | `test/g3-navegacao.test.js` 7/7; QA Playwright em 74985ad/2c165b2 | f1f5c54 |
| G1 | T11 (revisão) fontes do pagamento: desvincular x desfazer | PASSOU | decisão do dono de 11/12/2026 | 89a3a80 |
| G2 | T23 classificação dos movimentos bancários (sem alterar totais) | PASSOU | commit de implementação | 08b1e95 |
| G3 | T30 mobile sem rolagem horizontal, alvos de toque >= 24px | PASSOU | e2e 0 falhas | 2c165b2 |
| G2 | T24 cobertura | PASSOU | `test/g2-cobertura.test.js` 6/6 | 1888438 |
| G2 | T25 API de movimentos | PASSOU | `test/g2-movimentos-api.test.js` 7/7 | 1888438 |
| G1 | T11 mesclar | PASSOU | `test/t11-mesclar.test.js` 3/3 | 1888438 |
| G2 | T26 UI de movimentos bancários + Mesclar em Cartões | PASSOU (ressalva) | rota `#/movimentos` no grupo Movimentações; `test/g2-movimentos-ui.test.js` 7/7; e2e 120/120 páginas e 56/56 navegação; públicos 299 + 1 todo. Ressalva: e2e só com instância sem movimentos (tabela, correção, desfazer e Mesclar não exercitados no navegador) | ver commit G2/T26 |
| G0 | T03 capturas das 14 páginas (1440x900 e 390x844) | PARCIAL | Desktop: 14/14 rotas capturadas na instância sintética via Claude in Chrome (viewport real 1536x791 por causa da escala do Windows; capturas só locais, fora do Git). Console: 0 erros do app (só de extensão do navegador). Rede: 72 chamadas `/api` em 14 navegações; `summary`, `cards`, `cashflow` e `insights` são recarregados a cada troca de página (13–16 vezes; pior caso ~1,7 s). Mobile 390x844: BLOQUEADO no Chrome (a janela maximizada não redimensiona); fica para o Playwright do G6 (T60) | — |

## Ressalva do G1: teste pendente `F-fontes 3a-limite`

- Onde: `app/test/g1-fontes.test.js:80` (marcado `todo`, não conta como aprovado).
- Limitação: o `uid` de cada compra no OFX do cartão é igual entre arquivos do mesmo cartão e a linha guarda só o último arquivo (`tx.file`). Se o arquivo A tem duas compras idênticas no mesmo dia e uma reexportação B traz só uma delas, a deduplicação entre arquivos compara 1 contra 1 e marca uma das duas como duplicata. Resultado: uma compra legítima fica ignorada (consumo a menor).
- Criticidade: média no impacto (subestima gasto, mas a linha continua visível como "ignorada: duplicata" e é reversível na tela), baixa na probabilidade (reexportação por data não costuma partir um par idêntico do mesmo dia).
- Condição de encerramento: guardar as fontes por linha de cartão (mesmo modelo de `bank_movement_sources` do G2: identidade por linha, contagem = máximo entre arquivos) e fazer o teste passar sem `todo`. Previsto para depois do G2/T21, reaproveitando o mesmo desenho.

## Achados do G0

- `loadAll` recarrega resumo/cartões/fluxo/insights em toda navegação (confirma o diagnóstico 01, item 5). Medir de novo no T62.
- `npm run dev:sintetico` deixa a pasta temporária para trás se o processo for morto à força (o Ctrl+C limpa).

## Pendências herdadas

- Pacote de faturas (V1): homologação com cópia da base real NÃO executada; precisa de autorização.
- Três testes locais em `test/local/reconcile.test.js` esperam baixa automática com 2 ou mais contas; pela regra 3.2 o extrato vai para a revisão. A decisão é do usuário; esses testes não foram editados.
