# 02 — Backlog executável, dependências e gates

**Regra de priorização:** P0 integridade > P1 fluxo completo de dados > P1 praticidade diária > P2 novas funcionalidades analíticas. **Não criar quatro funcionalidades novas enquanto o ledger de conta corrente não fecha.** Trabalhar até a entrega do gate, em tarefas pequenas; usar `10_BRIEFS_DE_AGENTES.md` para delegação.

## Convenções

- **Status permitido:** `PENDENTE`, `EM_EXECUCAO`, `PASSOU`, `BLOQUEADO`, `NAO_APLICAVEL`. Passou exige evidência de teste, captura ou documentação; nunca apenas 'código escrito'.
- **Dado real:** só em cópia isolada e após autorização específica; nenhuma captura, log ou export com informação pessoal pode ir ao GitHub.
- **Commit:** por tarefa ou conjunto inseparável, nome `Gx/Tyy: descrição`. Revisão do Claude antes do commit. `privacy-check` antes de commit; `npm run test:public` em cada gate.
- **Arquivos em disputa:** reservar a posse de `db.js`, `importer.js`, `queries.js`, `cashflow.js`, `server.js`, `app.js` entre agentes; não permitir alterações paralelas nesses arquivos.
- **Checkpoint:** em `docs/EVOLUCAO_STATUS.md` (ou `docs/EXECUCAO_PRODUTO_V2_STATUS.md` com link do status original), registrar HEAD, tarefa, evidência, falhas, próximos passos.

## G0 — Inventário reproduzível, segurança e baseline (P0)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T00 | Confirmar HEAD e estado local, ler CLAUDE e contratos, mapear gates anteriores | Git, docs | Sem sobrescrever mudanças locais; status atualizado |
| T01 | Baseline de testes públicos, privacidade, API e banco sintético | `app/test`, CI | Comandos reproduzidos, contagens reais, skips separados |
| T02 | Ambiente paralelo com login sintético e porta distinta; backup/restauração em cópia | `.env.example`, helpers | Instância real intacta, arquivos privados não lidos por agentes |
| T03 | Capturar estado visual das 14 páginas e medir chamadas/latência em dados sintéticos | `app/public`, harness E2E | Capturas de 1440x900 e 390x844, console e rede registrados |

**Gate G0:** `git status` limpo na branch nova, testes baseline executados, privacidade verificada, teste visual real de navegador com base sintética e banco de produção não tocado. Se navegador indisponível, marco `BLOQUEADO`, continua apenas trabalho independente e não reivindica QA visual.

## G1 — Blindagem dos cálculos atuais (P0, antes de layout global)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T10 | Verificar invariantes de fatura, pagamento e saldo-âncora; corrigir divergência entre `invoicegap.compute`/`diagnose` se reproduzida | `invoicegap.js`, testes | Pagamentos antecipados não geram alerta falso nem são descontados 2x |
| T11 | Revisar referências cruzadas e desfazer pagamento do banco/PDF sem apagar indevidamente evidências do mesmo evento | `invoicepay.js`, `recon.js`, testes | Reverter origem adequada, histórico preservado, reimportar idempotente |
| T12 | Compatibilidade: duas fontes CSV/OFX, OFX sinal invertido, duplicata real x compra igual legítima, parcelas | `dedupe.js`, `lib.js`, testes | Fluxo e faturas coerentes independente da ordem de arquivos |
| T13 | Roteiro de homologação com cópia local real e rollback (sem executar automaticamente) | `docs`, script somente leitura opcional | Backup e comparador antes/depois demonstrados em base sintética |

**Gate G1:** testes sintéticos verdes, cenários T01–T19 legados conservados, no mínimo 2 testes novos para conflito de fontes/reversão; nenhuma quebra de `summary`, `cashflow`, `cards` ou API. **Homologação pessoal permanece PENDENTE se não foi autorizada.**

## G2 — Extrato bancário completo e modelo financeiro (P1, principal entrega funcional)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T20 | Formalizar entidades e mapeamento 'caixa x consumo x compromisso x projeção'; desenhar migração aditiva | `ARQUITETURA.md`, `DECISOES_TECNICAS.md`, `db.js` | Contratos aprovados pelo Claude, `user_version` e rollback ensaiados |
| T21 | Persistir transações de conta com identidade e fonte, data, sinal, tipo, status, categorização e vínculo de importação | `db.js`, novo `bankmovements.js` ou módulo equivalente | 2 arquivos sobrepostos = 1 movimento, 2 iguais legítimos preservados |
| T22 | Adaptar importador `BANKACCTFROM` e banco emissor por formato; aproveitar `origins.js` | `importer.js`, `lib.js`, adaptadores | Sem conta inequívoca: revisão sem gravar; moeda/data inválida rejeitadas |
| T23 | Classificar Pix, débito, tarifa, juros, crédito, transferência e pagamento de cartão sem dupla contagem | `reconcile.js`, `recon.js`, novo domínio | Compra cartão + pagamento = 1 consumo/1 caixa; transferência própria neutra |
| T24 | Reconciliar saldos e coberturas; não recontar movimentos anteriores à âncora nem inventar faltantes | `accounts.js`, `cashflow.js`, consultas | `saldo_inicial + entradas - saídas = saldo_final` quando cobertura completa; lacunas visíveis |
| T25 | Expor API por conta/período/tipo, idempotência, rastreabilidade e correção reversível | `server.js`, `queries.js`, docs | Testes de API autenticada, origem/filtros e atualização sem perda de histórico |
| T26 | Exibir movimentações bancárias na UI, separadas de lançamentos do cartão quando necessário | `saldo.js`, `tx.js`, módulos UI | Busca por conta/data/tipo; filtro 'caixa/consumo' explícito; drill até origem |

**Gate G2:** roda matriz `MB01–MB12` do arquivo de testes; fecha cenários com extratos sobrepostos, pagamentos, Pix, transferências, tarifa e estorno. Uso de dados sintéticos obrigatório. **Jamais importar todos os históricos pessoais no banco real antes da homologação.**

## G3 — Reestruturação visual e praticidade (P1, pode iniciar após G0 em arquivos distintos de G2)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T30 | Inventário visual + tokens de layout, tipografia, cor, densidade, estados e acessibilidade | `style.css`, tokens documentados | Consistência em tema claro/escuro, contraste e reduced motion |
| T31 | Organizar 14 páginas em até 4 grupos do menu, com pesquisa/atalhos se útil; manter rotas antigas | `public/app.js`, `index.html`, CSS | Todas as 14 rotas acessíveis por mouse, teclado e histórico |
| T32 | Visão geral focada em decisão (quatro indicadores, próximas ações, horizonte, detalhes sob demanda) | `overview.js`, `drill-model.js`, CSS | Saldo/última data, faturas restantes, 7 dias, 'posso gastar?' ou indisponível |
| T33 | Cartões: destacar bruto x já pago x restante, próximos vencimentos e excesso a conferir | `pages/cards.js`, `cardparts.js` | Adiantamento altera restante e não altera gasto bruto; status visível no card |
| T34 | Saldo: contas, posição, atualização, risco da conta pagadora e agenda acionável | `pages/saldo.js` | Projeção indica origem e incerteza; CTA curto e compreensão móvel |
| T35 | Alertas/Conciliação: triagem por ação prioritária, origem e justificativa | `pages/alerts.js`, `pages/conciliacao.js` | Confirmar, ignorar, vincular e desfazer permanecem corretos |
| T36 | Outras 9 telas: revisão de consistência, textos, formulários, vazios, erros e telas pequenas | módulos restantes | Sem perdas funcionais; capturas desktop/mobile comparáveis |

**Gate G3:** capturas por página e tema, verificações 360/390/768/1440 px, fluxo de teclado, nenhum overflow horizontal global, todos os valores com unidade e data. **Não converter a interface para outro framework.**

## G4 — Importação prática e lançamentos pesquisáveis (P1, depende G2 e G3)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T40 | Fluxo de prévia `analisar -> revisar -> confirmar -> importar`, por arquivo e por lote | importadores, `pages/imports.js`, API | Antes do commit: conta, período, nº de itens novos/duplicados/revisão e avisos |
| T41 | Lote auditável, falhas parciais, reprocessar, desfazer seguro preservando correções manuais | persistência e API | Reimportação e reversão não apagam origem de outra importação |
| T42 | Paginação e filtros SQL consistentes (período, conta, cartão, categoria, tipo, status) | `queries.js`, `server.js`, `pages/tx.js` | Página >2000 acessível; total e ordenação estáveis; export seguro se criado |
| T43 | Categorização em massa com prévia dos registros atingidos, confirmação e rollback | `categories.js`, UI | Checkbox não surpreende; regra não sobrescreve categoria manual |
| T44 | Painel de qualidade de dados: atualizado/pendente/ausente/estimado, com links para resolver | `overview.js`, `imports.js` | Sem cores únicas como significado; sem preencher ausentes com zero |

**Gate G4:** importar uma vez/repetir/renomear/desfazer tem resultados previsíveis; mensagens específicas, sem `toast('Envio concluído')` quando há falha que precisa de ação; nenhum arquivo é apagado.

## G5 — Planejamento financeiro acionável (P2; somente após G2 e G4)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T50 | Orçamento por categoria, mês e subcategoria, com regras de hierarquia | novas tabelas e UI | Sem dupla contagem pai/filho; realizado x comprometido x previsto |
| T51 | 'Quanto posso gastar?' com reserva mínima, janela temporal e risco diário | consultas/cashflow/UX | Para cada data, saldo pós-compra >= piso, ou retorna desconhecido |
| T52 | Simulador isolado de compras parceladas, redução de despesas e cancelamento de assinatura | módulo puro + UI | Cenário vazio = baseline; nenhum cenário grava no banco real |
| T53 | Acessos rápidos e relatórios de orçamento e cenário, sem IA obrigatória | dashboard | Valor, premissas, fonte e incerteza visíveis |

**Gate G5:** testes com cenário vazio, parcelamentos 12x, limite de cartão, mês de fechamento, reserva, data negativa e duplicidade. Nunca recomendar gasto como seguro se faltam dados materiais.

## G6 — Qualidade final, performance, documentação e operação (P1)

| ID | Entrega | Arquivos previstos | Critério verificável |
|---|---|---|---|
| T60 | Suíte E2E Playwright com banco sintético e screenshots | `app/test/e2e/` ou `e2e/` | Login, 14 rotas, filtros, pagamentos, importação, conciliação, navegação móvel |
| T61 | Acessibilidade automatizada + revisão manual de teclado/foco/leitura | E2E, CSS | Erros críticos conhecidos corrigidos ou registrados com justificativa |
| T62 | Medir API/renderização antes/depois, reduzir chamadas redundantes | `public/app.js`, cache, API | Tabela comparativa antes/depois sob fixture constante, sem piora material |
| T63 | Inicializador Windows portátil e diagnóstico de dependências | `.bat`, `.vbs`, README | Resolve `node` com `where`; abre site apenas quando porta/servidor respondeu |
| T64 | README de instalação, atualização, segurança, backup e recuperação | docs | Um usuário consegue inicializar instância sintética sem suporte |
| T65 | CI, teste de privacidade, regressão, relatórios e checklist final | `.github/workflows`, docs | Testes públicos aprovados, gaps descritos, branch pronta para revisão |

**Gate G6:** release candidate com testes, screenshot diff inspecionado, matriz financeira aprovada e relatório fiel. A homologação com o banco pessoal real é etapa distinta: preparar procedimento e executar somente após consentimento e com cópia isolada.

## Prioridade e paralelismo

- **Caminho crítico:** G0 → G1 → G2 → G4 → G5 → G6.
- **Linha visual:** G0 → G3; G3 pode avançar em paralelo a G2 com agente separado, sem conflito nos arquivos. G4 integra ambos.
- **Valor rápido sem risco:** G3/T31 (menu), G3/T33 (restante do cartão) e G4/T42 (paginação) podem ser antecipados **depois de G1** se não colidirem com arquivos financeiros. Registrar reordenação no STATUS.
- **Não começar G5 antes de caixa/consumo consistentes**. Simulador sem ledger completo pode gerar confiança indevida.

## Condição de retomada

No início de cada sessão, leia **somente** o cabeçalho de status, último gate, último commit, tarefa ativa e próximo bloqueio. Não recomeçar o inventário nem reabrir arquivos já avaliados sem mudança de SHA/contrato. Delegar com os briefs do arquivo 10 e conferir diffs, não relatórios narrativos extensos.