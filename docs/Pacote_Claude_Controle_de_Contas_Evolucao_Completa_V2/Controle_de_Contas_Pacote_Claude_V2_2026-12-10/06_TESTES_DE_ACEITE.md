# 06 — Matriz de testes e homologação (unitário, integração, E2E, visual)

**Não contar teste pulado como aprovado. Não editar assert sem explicar a mudança do contrato. Não subir screenshots contendo dados reais.** Reaproveitar a suíte `app/test/*.test.js` antes de criar testes redundantes; os novos cenários complementam os V01–V38 do plano existente e T01–T19 das correções de faturas.

## Comandos de partida (rodar de `app/`, no ambiente disponível)

```sh
npm ci
npm run privacy-check
npm run test:public
# Rodar suites focadas:
node --test test/pagamentos-fatura.test.js
node --test test/pagamentos-api.test.js
node --test test/duplicata-arquivos.test.js
node --test test/reconcile-states.test.js
node --test test/invoice-gap.test.js
```

> Node >= 24; se o ambiente não satisfaz, registrar bloqueio. Em Windows, comandos `node --test` podem exigir ajuste de sintaxe da CLI, sem alterar cobertura. `npm test` pode incluir arquivos `test/local` pessoais: **não executar em ambiente remoto de agente**. Teste local real só em cópia isolada e com autorização.

## Novos cenários do ledger bancário: MB01–MB16

| ID | Cenário sintético | Resultado obrigatório |
|---|---|---|
| MB01 | OFX conta A 10 movimentos, depois mesmo arquivo | movimento 10; segunda importação 0 novos |
| MB02 | A.ofx dia 1–10 e B.ofx dia 6–15, invertendo ordem | mesmo saldo/movimentos, referências de ambos preservadas |
| MB03 | Dois Pix idênticos no mesmo dia e mesma conta, ambos reais | 2 movimentos e 2 identificadores, não deduplicar por engano |
| MB04 | Mesmo FITID em compra R$ 159,90 e estorno R$ 159,90 | duas linhas e consumo líquido 0 |
| MB05 | Cartão recebe PDF e OFX com a mesma compra | um consumo, referências de origem disponíveis |
| MB06 | Pagamento da fatura via conta e também no PDF/CSV/OFX cartão | um pagamento lógico, uma saída de caixa, zero nova despesa |
| MB07 | Adiantamento de 300 em fatura de 1000 | saldo restante 700; bruto 1000; eventos na data correta |
| MB08 | Adiantamento antes do saldo-âncora | pagamento consta no histórico, mas não é descontado outra vez da âncora |
| MB09 | Transferência A → B de 250 | A -250, B +250, total de receita/consumo zero |
| MB10 | Transferência A → B com tarifa 3 | consolidado -3, gasto somente tarifa 3 |
| MB11 | Entrada positiva ambígua: salário ou empréstimo ou resgate | revisão; não virar receita automaticamente |
| MB12 | Conta bancária não vinculada ao dono | fila de revisão; nenhum saldo/movimento efetivado |
| MB13 | Extrato com saldo futuro ou moeda não suportada | recusa/revisão, sem conversão inventada |
| MB14 | Reverter origem de pagamento compartilhado; reimportar | impacto explicado, decisão do usuário preservada, sem nova quitação |
| MB15 | Período fechado: saldo inicial 500 + 1000 - 100 - 300 | saldo final 1100; divergência zero |
| MB16 | Período incompleto e arquivo sem movimentos íntegros | cobertura parcial e alerta, sem ajuste fictício |

**Confronto cruzado:** para MB05–MB08, comparar `GET /api/summary`, `GET /api/cashflow`, rota de pagamentos, rota de movimentos e cards da UI. Mesma perspectiva/data precisa fechar em centavos.

## Cenários de integração de importação: IM01–IM10

- IM01: upload único, prévia contém contagens novas/duplicadas/pendentes corretas; confirmar persiste exatamente o planejado.
- IM02: repetir o arquivo, renomear e inverter a ordem com faturas fechadas/parciais; sem alteração extra.
- IM03: `Pagamento recebido` com sinal diferente entre Nubank OFX e CSV; nunca despesa de consumo.
- IM04: Ourocard OFX `CREDIT` com sinal negativo e texto `PGTO`; classifica pelo contexto correto.
- IM05: Mercado Pago PDF com saldo anterior, compras, créditos e pagamento do ciclo anterior; imputação temporal correta.
- IM06: total oficial não confere; recusar ou sinalizar pendência, sem lançamento corretivo inventado.
- IM07: dois arquivos no mesmo lote, um válido e outro inválido; relatório de **sucesso parcial** preciso, sem toast enganoso.
- IM08: desfazer lote não apaga transação sustentada por outra referência e conserva categoria manual.
- IM09: usuário recusou proposta; reprocessar não executa de novo a mesma proposta automaticamente.
- IM10: arquivo importado em formato desconhecido/CSV sem cabeçalho esperado; mapeamento/revisão, não heurística arriscada.

## Cenários de interface: UX01–UX15

| ID | Cenário | Verificação |
|---|---|---|
| UX01 | Login e sessão expirada | login funcional; sem requisição privada em tela pública |
| UX02 | Navegar pelas 14 rotas atuais após agrupamento | nenhuma rota quebrada; voltar e avançar preservados |
| UX03 | Selecionar mês e cartão, alternar rapidamente | resultados do último pedido prevalecem |
| UX04 | Abrir drill-down, navegar por detalhes, voltar | URL/foco/restauração coerentes |
| UX05 | Cartão 1000; adiantamento 300 | bruto=1000 e restante=700 nas posições corretas |
| UX06 | Cartão quitado, próxima fatura aberta | não chamar a fatura seguinte de quitada |
| UX07 | Conta principal com saldo negativo próximo | alerta e data, sem confundir resultado positivo do mês |
| UX08 | Sem saldo, renda ou histórico | indisponível + CTA, não R$ 0 inventado |
| UX09 | Importação com revisão de origem | quadro de prévia, confirmação, resultado e erro parciais |
| UX10 | Conciliação ambígua e correção manual | confirmação explícita e possibilidade de desfazer |
| UX11 | Categorização em massa | antes de confirmar, mostrar impactos; decisão manual preservada |
| UX12 | Busca paginada com 2500 movimentos | página 2 contém registros, totais reproduzíveis |
| UX13 | Tema claro/escuro e reduced-motion | legível, sem animação obrigatória |
| UX14 | Viewports 360, 390, 768, 1440, 1920 | sem overflow global, toque e teclado usáveis |
| UX15 | Orçamento/simulação (quando G5 concluído) | cenário vazio = baseline e simulação não altera a base |

## Playwright — estratégia de baixo custo

1. Usar **Playwright Test** local para E2E estável. Avaliar `@playwright/cli` apenas para exploração pontual do Claude: não transformar navegação manual em agente remoto que capture dados pessoais.
2. Criar um **harness sintético** que inicia app na porta aleatória disponível, com `DB_PATH` temporário, `INBOX_DIR` temporário, `TEST_USER`/`TEST_PASS` sintéticos e `TEST_TODAY` fixo; encerrar servidor e apagar apenas a pasta temporária **reconhecidamente criada pelo teste**.
3. Em teste E2E, dados sintéticos sem CPF/número real/cartão real; screenshots ficam em artefatos privados ou de fixture permitida; teste nunca usa serviço `localhost:3000` existente por acidente.
4. Testar de fato ações de usuário e respostas de backend, não apenas buscar strings no JavaScript.
5. Pode usar `@axe-core/playwright` para testes automatizados de acessibilidade; não tentar instalar plugins pagos ou MCP externo sem necessidade.
6. Rodar screenshots desktop/mobile, tema claro/escuro e estados selecionados; revisar diferenças manualmente antes de atualizar snapshots de referência.
7. Se navegador não estiver instalado, documentar como instalar de forma local e rodar depois. Nunca contar o teste indisponível como `pass`.

## Avaliação de performance

Registrar no baseline e depois, com **mesma base sintética e mesmas operações**:

| Medida | Operação | Método |
|---|---|---|
| tempo `/api/summary` | mês atual e 12 meses | mediana de 5 repetições locais |
| tempo `/api/cashflow` | 12 meses | mediana de 5 repetições |
| tempo `/api/transactions` | 2500 linhas e páginas | latência e `EXPLAIN QUERY PLAN` em ambiente de teste |
| rede na navegação | Visão geral → Cartões → Conciliação → Saldo | nº de requests e KB sob mesmo cenário |
| renderização | primeiro dashboard e trocas de mês | métricas Playwright/Performance API local, sem telemetria |

Se houver regressão material, investigar. Não inventar economia de tempo, número de testes ou performance. Melhorar uma tela não autoriza ignorar tempo de backend.

## Segurança e regressão

- Rodar `npm run privacy-check` antes de cada commit e no CI; certificar que `.env`, `.sqlite`, `.ofx`, `.csv`, `.pdf`, `Dados Base/`, `test/local`, arquivos de backup e screenshots reais não entraram no Git.
- Testar HTTP sem sessão, host/origin inválidos, nome de arquivo malicioso, payload ruim, limites de upload e erro de formato.
- Migração: criar banco legado sintético no esquema anterior, migrar duas vezes, manter totais e integridade; testar rollback em cópia.
- Não desabilitar testes que falham; separar falha anterior, regressão e teste local sem ambiente.

**Gate de qualidade:** sem P0 aberto, CI verde com fixtures sintéticas, E2E central coberto, 14 páginas navegadas, snapshots desktop/mobile revisados, banco real de produção não alterado, gaps honestamente listados.