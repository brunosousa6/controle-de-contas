# Execução do produto V2: status

Pacote: `docs/Pacote_Claude_Controle_de_Contas_Evolucao_Completa_V2/Controle_de_Contas_Pacote_Claude_V2_2026-12-10/` (só instruções, sem dados pessoais).
Branch: `feat/controle-contas-produto-v2`, criada a partir de `main` @ `14fcbc0` (o mesmo SHA de referência do pacote).
O status geral continua em `docs/EVOLUCAO_STATUS.md`. Este arquivo nunca contém valores financeiros reais.

## Retomada (ler só isto)

- Último gate: G1 CONCLUÍDO COM RESSALVA (231 aprovados + 1 pendente `todo`; não 232 aprovados). NÃO homologado com dados reais
- Tarefa ativa: G2/T20 (modelo de movimentos bancários)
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
