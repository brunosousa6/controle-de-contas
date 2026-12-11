# 10 — Briefs curtos prontos para agentes

**Uso:** Claude gestor copia APENAS um briefing e acrescenta HEAD, trechos de código relevantes e critérios do gate. Não enviar o pacote inteiro nem dados financeiros pessoais. Não delegar dois briefs que editem os mesmos arquivos simultaneamente.

## Brief A — revisão do núcleo financeiro e inconsistência de alertas (G1/T10)

```text
Objetivo: checar se invoicegap.compute()/diagnose() e a UI de avisos tratam corretamente saldo oficial de fatura quando já houve adiantamento. Primeiro reproduzir com fixture sintética de fatura R$ 1000 e pagamento R$ 300.
Escopo de leitura: app/invoicegap.js, app/invoicepay.js, app/queries.js, testes relacionados. Edição preferida: invoicegap.js + novos testes somente.
Contrato: bruto permanece 1000; restante 700; não criar alerta falso nem ajuste automático; não esconder diferença não explicada.
TDD: teste que detecta a discrepância (se houver) -> correção mínima -> suíte de pagamentos, invoice-gap e integrações.
Privacidade: sem banco real, sem logs pessoais, sem push.
Entregue: diff, testes e risco residual em até 20 linhas.
```

## Brief B — backend de movimentação bancária (G2/T20–T22)

```text
Objetivo: estender importação BANKACCTFROM para registrar movimentações bancárias reais em banco sintético, sem apagar a lógica de saldo e conciliação.
Escopo: app/db.js, app/importer.js, app/lib.js, app/origins.js e módulo novo se necessário. O Claude deve reservar esses arquivos para este agente.
Contrato: centavos assinados, data, conta vinculada, tipo, origem pseudonimizada, status; schema aditivo idempotente, rollback em cópia. Ambiguidade não grava, duplicata entre arquivos não soma, duas operações legítimas iguais permanecem.
Testes obrigatórios: MB01–MB04, MB12–MB15; TDD; regressão dos antigos importadores.
Não faça: mexer no banco pessoal, enviar extrato remoto, reescrever todos os parsers ou alterar tela global.
Retorno: escolhas de schema, testes, conflitos, commits locais sugeridos em até 20 linhas.
```

## Brief C — consumo x caixa, conciliação de faturas e transferências (G2/T23–T25)

```text
Objetivo: conectar movimento bancário a pagamento de fatura, transferência entre contas próprias, receita e despesa Pix/débito, sem duplicidade.
Pré-condição: schema/módulo de movimentos da tarefa B já integrado e testado.
Escopo: domínio de movimentos + app/invoicepay.js, reconcile.js, recon.js, cashflow.js, queries.js, API de movimentos. Arquivos reservados só a este agente.
Contrato: MB05–MB11 e MB16; compra cartão = consumo; pagamento = caixa; transferência própria neutra; saldo-âncora só afetado após sua data; ambiguidades exigem confirmação; IDs de origem e reversão persistentes.
Teste: integração API + fechamento de saldo por conta. Não inventar entradas para fazer conciliar. Não alterar dados reais.
Retorno: fórmulas, arquivos, testes, risco e evidências; max 25 linhas.
```

## Brief D — remodelar Visão Geral e cartão com restante (G3/T32–T33)

```text
Objetivo: simplificar a home e tornar visível o saldo RESTANTE das faturas, sem confundir gasto bruto com pagamento.
Escopo: app/public/js/pages/overview.js, pages/cards.js, js/cardparts.js, style.css. Não alterar backend sem escalar ao Claude.
Contrato de UI: home mostra saldo/data, faturas restantes, próximos 7 dias e capacidade de gasto ou indisponível; detalhes antigos acessíveis. Card de 1000 com adiantamento 300 mostra bruto=1000 e 'restam pagar 700', com status parcial, vencimento e link para origem.
Exigir: screenshots Playwright com fixture sintética em 1440x900 e 390x844, tema claro/escuro; teclado e `prefers-reduced-motion`.
Não faça: mudar fórmula para adaptar ao layout; não publicar screenshot real.
Saída: capturas locais sintéticas, testes, diff e riscos em 20 linhas.
```

## Brief E — navegação e experiência por página (G3/T30–T36)

```text
Objetivo: organizar a navegação atual em 4 grupos mantendo 14 rotas, hash, filtros, botão voltar e drill; depois revisar uma tela por vez por acessibilidade e densidade.
Escopo do primeiro ticket: app/public/app.js, app/public/index.html, app/public/style.css, app/public/js/detail.js APENAS para bug de rota confirmado. Se UI em andamento, aguardar reservar CSS/app.js.
Critérios: todas as rotas existentes, navegação mobile 360/390, foco de teclado, modais, tema claro/escuro; não reiniciar app real.
Após primeiro ticket, abrir sub-tickets independentes: Saldo/Conciliação, Parcelas/Assinaturas, Categorias/Receitas, Empréstimos/Previsões.
Teste: Playwright smoke + navegação; evitar mudar todos os módulos num só commit.
```

## Brief F — prévia de importação e revisão (G4/T40–T41)

```text
Objetivo: implementar fluxo sem efeitos colaterais 'Selecionar -> Conferir -> Confirmar -> Relatório' para arquivos OFX/CSV/PDF, reaproveitando importadores.
Pré-condição: contratos de ledger G2 validados.
Escopo: app/importer.js, app/server.js, app/public/js/pages/imports.js, módulo de staging se necessário e testes. Reservar os arquivos.
Critérios: prévia indica conta/cartão, período, novos/duplicados/pendentes, total e divergência; confirmação atômica; falha parcial exibida; upload repetido não duplica; desfazer não apaga uma referência compartilhada.
Não faça: tratar qualquer PDF como válido sem total conferido, nem afirmar sucesso se houve erros; não ler extratos reais.
Testes: IM01–IM10 em fixtures sintéticas.
```

## Brief G — paginação e revisão de categorias (G4/T42–T43)

```text
Objetivo: substituir LIMIT 2000 por paginação estável com contagem, filtros e ordem reproduzível; adicionar prévia de categorização em massa.
Escopo: app/queries.js, app/server.js, app/public/js/pages/tx.js, app/categories.js e testes. Somente após backend/ledger estabilizado, com arquivos reservados.
Critérios: 2500 movimentos distribuídos em páginas; filtros por conta/tipo/competência/estado; ids stable; 'Aplicar similares' desmarcado por padrão; antes da mudança em massa mostrar quantos lançamentos seriam afetados.
Não fazer: mudar categoria manual sem decisão expressa; nunca truncar histórico no servidor.
Teste: UX11, UX12, endpoint, SQL e reversão.
```

## Brief H — Playwright, acessibilidade e inicialização (G6/T60–T64)

```text
Objetivo: testes E2E realmente executados em browser com base sintética e login real do app, sem acessar localhost:3000; verificar 14 rotas, screenshot desktop/mobile, interações e teclado.
Escopo inicial: novos testes E2E, helpers de teste e package.json, sem alterar backend financeiro. Depois em ticket separado melhorar iniciar.bat/iniciar-oculto.vbs e README.
Critérios: logs resumidos, CI configurado com navegador apropriado; não afirmar 100% se teste pulou; cenários UX01–UX15 aplicáveis; axe local.
Validação: nunca ler Dados Base, não anexar dados pessoais a screenshots. Retorno curto com commands e contagem de pass/fail/skip.
```

## Padrão de revisão do Claude principal

Após cada agente: (1) confirmar arquivos tocados, (2) inspecionar `git diff` e testes sem confiar no resumo, (3) comparar os invariantes de `03`, (4) testar independentemente a tarefa, (5) `privacy-check`, (6) commit local, (7) registrar checkpoint e começar a próxima tarefa independente.

Se Codex não estiver acessível, não mentir sobre delegação: escolher fallback econômico, registrar e continuar. Se artefato visual não pôde ser capturado, marcar a tarefa bloqueada para QA real em vez de inventar aprovação.