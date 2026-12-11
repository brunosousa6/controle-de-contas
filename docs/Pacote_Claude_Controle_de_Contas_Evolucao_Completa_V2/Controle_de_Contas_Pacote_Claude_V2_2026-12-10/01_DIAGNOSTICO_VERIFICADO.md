# 01 — Diagnóstico verificado no repositório

**Fonte:** inspeção estática do GitHub `brunosousa6/controle-de-contas`, branch `main`, commit `14fcbc099fe97404a2dfda9ad0184444823b76a6` (09/12/2026). CI desse commit: 2 checks `test` com conclusão `success`, conforme GitHub Actions. Inspeção do código NÃO equivale a teste em navegador ou homologação com dados reais. Se HEAD mudou, conferir novamente.

## Arquitetura existente: NÃO REFAZER

- Node 24, `node:http`, `node:sqlite`, CSS e JavaScript ES modules, frontend em `app/public`.
- 14 páginas de navegação: `visao`, `saldo`, `alertas`, `cartoes`, `emprestimos`, `lancamentos`, `parcelas`, `assinaturas`, `previsoes`, `categorias`, `receitas`, `conciliacao`, `importar`, `conta` (`app/public/app.js`, array `PAGES`). Alguns documentos antigos ainda dizem 13 — atualizar a informação.
- Núcleo: `queries.js`, `cashflow.js`, `invoicepay.js`, `reconcile.js`, `recon.js`, `credits.js`, `money.js`, `limits.js`, `installments.js`, `forecasts.js`, `recurrences.js`.
- Importação: `lib.js` (OFX, CSV), `importer.js`, `mercadopago.js`, `dedupe.js`, `origins.js`, `invoicegap.js`.
- Backup e integridade: `backup.js`, `autobackup.js`, `integrity.js`, `moneymigration.js`, `app/scripts/privacy-check.js`.
- Testes existentes com Node test runner, fixtures sintéticas e `.github/workflows/ci.yml`. Testes reais locais ficam fora do Git.
- UI já possui tema escuro/claro, cards estilizados, gráficos SVG, navegação por drill-down com hash na URL, estados vazios, modais `<dialog>`, responsividade e suporte a reduced-motion. Preservar.

## Situação dos pagamentos

- `invoicepay.js`: pagamentos integrais, parciais e antecipados, registros com origem, `invoice_payment_refs` e estados aplicado/sugerido/não alocado/revertido; saldo residual em centavos.
- `app/test/pagamentos-fatura.test.js`, `pagamentos-api.test.js`, `mercadopago-pagamentos.test.js`, `ofx-pagamento-sinal.test.js` e `duplicata-arquivos.test.js` exercitam cenários de pagamento e duplicidade.
- `app/public/js/pages/cards.js` tem breakdown de compras/créditos/pagamentos/restante **no detalhe**, mas o card principal exibe `invoiceTotalText(m)` (obrigação/gasto) e nem sempre torna o **restante a pagar** a primeira informação visível. Não substituir valor bruto por líquido sem legenda; mostrar ambos corretamente.
- `invoicegap.js`: há `diagnose()` que considera pagamentos antecipados e `compute()` usado em avisos que compara total oficial com compras menos estornos; fazer testes integrados para confirmar interpretação consistente, especialmente quando o saldo oficial já descontou pagamentos.
- `docs/EVOLUCAO_STATUS.md` registra pacote de faturas implementado com testes sintéticos, **homologação com cópia de base real ainda pendente**. O documento também possui registros de sessões antigas; verificar o estado efetivo antes de reportar uma falha como atual.
- **Risco sem confirmação em execução:** reverter uma das fontes de um mesmo pagamento visto em duas fontes pode reverter o pagamento inteiro (limite conhecido documentado). Auditar UX, reversão por referência e ledger.

## Lacunas confirmadas na inspeção

1. **Extrato de conta corrente não é ledger completo**. Em `importer.js` a função `importBank` resolve conta, persiste saldo-âncora e alimenta conciliação, mas não cria movimentações categorizadas para Pix/débito/tarifas como primeira classe. O plano existente também identifica isso como Fase 2.
2. **Excesso de opções visíveis**: 14 rotas na navegação lateral sem agrupamento por frequência. `overview.js` inclui hero, quatro KPIs, cascata, teto, gráfico de 12 meses, categorias, comerciantes, cartões, parcelas, calendário de gastos e alertas. O recurso existe; a hierarquia de informação pode melhorar.
3. **Lançamentos limitados**: `queries.js` usa `LIMIT 2000` em `listTransactions`; a tela `tx.js` só sinaliza 2000+, sem paginação real. É uma limitação de consulta/UX, não prova de lançamento perdido no banco.
4. **Categorias em massa**: `tx.js` traz a checkbox `Aplicar a lançamentos parecidos` marcada por padrão. Mudar isso para decisão clara/reversível, com contagem e prévia de efeitos.
5. **Carregamento repetitivo**: `app/public/app.js` carrega resumo, cartões e saldo de caixa na função global `loadAll` durante a navegação. Medir antes de refatorar para carregamento por página e cache controlado.
6. **Configuração Windows**: `iniciar-oculto.vbs` usa caminho fixo `C:\Program Files\nodejs\node.exe`; `iniciar.bat` abre `localhost:3000` após atraso fixo. Melhorar detecção e status sem derrubar processo existente.
7. **Cobertura visual insuficiente**: `cards-pagamentos-ui.test.js` verifica padrões de strings no arquivo, não fluxo de navegador. Adicionar E2E com fixtures sintéticas.
8. **Documentação pública**: `app/package.json` tem metadados genéricos e não havia `README.md` raiz na árvore do HEAD inspecionado. Adicionar setup seguro.
9. **Qualidade de dados**: a UX ainda precisa comunicar, no primeiro nível, diferenças entre saldo informado, saldo projetado, gasto por competência, obrigação bruta e restante a pagar.

## Achados de UX por tela

| Rota | Comportamento no código | Evolução desejada |
|---|---|---|
| `visao` | muitos indicadores e gráficos | quadro decisório, ações e níveis de detalhe |
| `saldo` | projeção, saldo-âncora e agenda | clareza de conta pagadora, saldo desatualizado e risco de curto prazo |
| `cartoes` | status e breakdown no detalhe | saldo restante no cartão, comprovante da composição, crédito separado |
| `lancamentos` | busca/edição/categorização | paginação, filtros avançados, comparação e preview de regra |
| `conciliacao` | estados e ações por linha | fila por prioridade, opções compreensíveis e evidências antes de confirmar |
| `importar` | dropzone, sincronizar, tabelas e recusas | prévia de cada lote, duplicatas, decisões e audit trail |
| `parcelas` | contratos e inserção manual | visão do futuro comprometido, calendário e vínculos |
| `assinaturas` | recorrências e sugestões | aumentos, próxima cobrança e um clique para entender impacto |
| `previsoes` | estimativas e padrões | simulações com premissas e comparação clara |
| `categorias` | regras e união | orçamento por categoria, herança e histórico de alterações |
| `receitas` | renda e repasse para conjunta | distinguir transferência de receita, por data efetiva |
| `emprestimos` | taxas e calendário | comparativo saldo estimado x cotação real |
| `alertas` | gravidade | mostrar próximo passo, responsável (usuário) e origem |
| `conta` | acesso e cópias criptografadas | configuração separada, verificações de backup e portabilidade |

## Fonte primária do projeto

- https://github.com/brunosousa6/controle-de-contas
- `CLAUDE.md`: política de economia/skills/privacidade. Não apagar ou substituir.
- `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`: roadmap já existente, incluir referências cruzadas em vez de duplicar.
- `docs/api-v2.md`, `docs/ARQUITETURA.md`, `docs/EVOLUCAO_STATUS.md`, `docs/TESTES_E_VALIDACAO.md`.

**Classificação:** 'confirmado no código' ≠ 'defeito reproduzido'. Toda correção material deve nascer de um teste reproduzível antes da mudança.