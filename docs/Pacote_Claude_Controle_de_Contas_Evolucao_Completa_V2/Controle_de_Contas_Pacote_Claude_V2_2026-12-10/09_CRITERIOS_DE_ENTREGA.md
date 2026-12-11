# 09 — Critérios de entrega, revisão e homologação

## Definição de PRONTO para cada tarefa

Uma tarefa só pode ficar `PASSOU` se:

- O código foi implementado na branch de trabalho e o diff corresponde ao escopo.
- O teste reproduziu falha anterior ou valida o novo contrato; executou sem falso positivo.
- Nenhuma API/tela existente foi quebrada; quando houver mudança de contrato, atualizar `docs/api-v2.md` e teste de compatibilidade.
- Privacidade checada (`npm run privacy-check`), sem dados pessoais em commit, output, screenshot ou logs.
- O Claude principal revisou o diff e registrou no status: commit, testes executados, resultado, risco residual, skills/agentes usados.
- Se a tarefa envolver UI, capturas reais de navegador sintético foram inspecionadas; se não houve navegador, status `BLOQUEADO` para homologação visual.

## Definição de PRONTO para cada gate

**G0:** baseline de `npm run test:public`, CI atual, banco isolado, inventário de 14 telas, capturas iniciais.  
**G1:** pagamentos integrais/parciais/antecipados, créditos e fontes repetidas demonstrados com testes; nenhum valor recalculado duas vezes; homologação pessoal explicitamente separada.  
**G2:** ledger bancário Pix/débito/transferência/tarifa, origem e reconciliação; cobertura de extrato e saldo fechado; migração aditiva reversível testada.  
**G3:** navegação agrupada, tela inicial decisória, cartão com saldo restante explícito, legibilidade e responsividade; 14 rotas acessíveis.  
**G4:** prévia de importação, feedback confiável, correção em massa segura, paginação e filtros; idempotência/regressão.  
**G5:** orçamento por categoria e simulador sem gravação, capacidade de gasto com reserva e incerteza; modo sem dados é honestamente indisponível.  
**G6:** CI, Playwright, axe/teclado, métricas antes/depois, README Windows, backup e relatório final.

## Documento de status persistente (modelo)

```md
# Evolução Controle de Contas V2 — STATUS
HEAD origem: ...
Branch: ...
Último commit: ...
Gate ativo: G2 | T23
Último resultado: ...
Testes: unitários x/y; integração x/y; E2E x/y; pulados x; falhas x
Privacidade: ok/erro e evidência
Arquivos modificados: ...
Agentes/skills: ... (modelo/consumo se medido)
Bloqueios: ...
Próxima tarefa executável: ...
Risco para base real: ...
```

Preferir atualizar o `docs/EVOLUCAO_STATUS.md` existente com seção datada e link para este pacote, mas não apagar a história anterior. O documento do repositório ainda tem notas antigas de 13 páginas, bloqueios resolvidos/abertos misturados: identificar que cada entrada tem **data e commit de referência**, nunca tratar relatório antigo como problema atual automaticamente.

## Pacote de revisão final que o Claude deve produzir

1. **Resumo executivo de 1 página**: novidades realmente funcionando; funcionalidades preservadas; riscos e pendências.
2. **Mapa de funcionalidades**: 14 telas + novas áreas, status implementado/testado/bloqueado, rota e screenshot sintético.
3. **Relatório financeiro**: invariantes F01–F12, MB01–MB16, IM01–IM10; resultados reais de testes, falhas e explicação; comparar resumo x caixa x fatura.
4. **Provas de UX**: screenshots antes/depois desktop/mobile, falhas de acessibilidade corrigidas e fluxos de cliques.
5. **Métricas de desempenho**: valores baseline/atual medidos sob fixture igual, sem promessa vaga.
6. **Dados e migrações**: versão de esquema, backup e rollback testado, scripts/comandos de validação.
7. **Git**: branch, SHA de cada entrega, `git diff --stat`, CI, arquivos novos, dependências externas e licenças verificadas.
8. **Privacidade**: saída do `privacy-check` sem segredos, lista de diretórios ignorados, nenhuma publicação de extrato.
9. **Gastos de agentes**: papéis usados e consumos observáveis (ou `não mensurado`), justificativa para escalonamento.
10. **Passos restantes de homologação com dados reais**: procedimento executável em cópia, expectativa, recuperação; não executar o teste nem reiniciar o app real por conta própria.

## Roteiro de demonstração funcional (com banco sintético)

1. Abrir Visão geral; mostrar posição de saldo, status da atualização, faturas restantes, próximos 7 dias e dados necessários.
2. Abrir um cartão com compra R$ 1.000 e adiantamento R$ 300; mostrar R$ 700 restantes. Reverter o adiantamento e mostrar R$ 1.000 sem alterar o consumo; reaplicar via evidência e recuperar R$ 700.
3. Importar extrato de conta em dois arquivos sobrepostos e confirmar que não duplica; ver Pix, tarifa e transferência categorizados.
4. Abrir Saldo; demonstrar risco por conta e que transferência própria não cria receita global.
5. Ir à Conciliação; mostrar sugestão ambígua e como confirmar/ignorar/desfazer.
6. Ver 2.500 movimentos, filtrar, pesquisar e passar para página 2.
7. Alternar desktop/mobile e tema escuro/claro; abrir e fechar modal por teclado.
8. Abrir orçamento e simular compra parcelada (quando G5 concluído); voltar ao cenário original, provando que o banco não foi alterado.
9. Executar `npm run privacy-check`, teste público e E2E; mostrar CI se push autorizado.

## Homologação com dados pessoais — SOMENTE com autorização expressa

- Receber aprovação específica para executar comparação em **cópia do SQLite real**, nunca sobre o arquivo em uso. Fazer backup consistente e inspecionar `integrity_check`; registrar contagens e hashes locais sem valores/descrições.
- Preparar dois bancos e pastas de entrada independentes: `baseline` (antes) e `candidate` (depois); importar a mesma seleção de arquivos pessoais **localmente** e comparar diferenças por cartão/mês/conta, pagamentos aplicados, saldo e número de movimentos. Arquivos pessoais não podem ser vistos nem enviados a agentes remotos.
- Comparar divergências individualmente; não fazer `UPDATE` para empatar testes. Teste que representa mudança de regra precisa de explicação de origem e análise do usuário.
- Ensaiar restauração da cópia e reinicialização só em instância descartável. Alterar serviço real e base real somente após nova aprovação do titular.
- Se a autorização não vier, concluir código, documentação, testes sintéticos e entrega da branch com status `HOMOLOGAÇÃO REAL PENDENTE`, sem declarar produto totalmente homologado.

## Segurança para merge, publicação e operação

- **Nunca** fazer `push --force`, alterar visibilidade, apagar histórico, incluir extratos no Git, fazer merge automático na `main` ou reiniciar serviço de produção sem autorização.
- Uma branch pode estar 'pronta para revisão' sem ter sido aplicada ao sistema real. Diferenciar claramente `implementado`, `testado sinteticamente`, `homologado em cópia real`, `implantado`.
- Se uma etapa de migração falhar, restaurar somente **cópia descartável**. Não aplicar rollback silencioso no banco pessoal.
- O relatório final precisa apontar o que ficou pendente; é melhor entregar 4 gates validados do que declarar 7 concluídos por suposição.