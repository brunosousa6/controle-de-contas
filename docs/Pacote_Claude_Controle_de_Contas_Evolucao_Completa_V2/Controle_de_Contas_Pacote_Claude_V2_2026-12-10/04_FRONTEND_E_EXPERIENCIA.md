# 04 — UX, telas, apresentação e praticidade

## Filosofia visual

O projeto já tem cards, gráficos SVG, modais `<dialog>`, tema claro/escuro, ícones e estilo próprio (`style.css`, `ui.js`, `svgcharts.js`, `detail.js`). **Não substituir a identidade por template genérico**. Reduzir ruído, melhorar hierarquia, tornar o estado financeiro e a próxima ação óbvios. Aplicar melhorias com testes em navegador; screenshots em dados sintéticos.

### Antes de codificar

- Abrir instância sintética em porta alternativa, autenticar e capturar TODAS as 14 páginas em desktop e celular; verificar `login`, modal, menu e drill-down.
- Registrar problemas concretos: excesso de texto, quantidade de cliques, rolagem horizontal, labels truncados, tabelas, feedback após erro, datas, valores, foco de teclado, tempo de carregamento.
- Não presumir visual do código sem ver renderizado; se browser indisponível, implementar mudanças pequenas com testes de DOM e marcar QA visual como bloqueado.

## Navegação proposta: 4 grupos com subáreas, não 14 itens indistintos

**Início:** Visão geral, Saldo em conta, Alertas.  
**Movimentações:** Lançamentos, Cartões, Parcelas, Empréstimos, Conciliação, Importar (distinguir no grupo 'Contas e cartões' conforme teste de usabilidade).  
**Planejamento:** Assinaturas, Previsões, Receitas e novos Orçamentos/Simulador.  
**Configurações:** Categorias, Minha conta, Backup/privacidade. 

- Manter rotas de hash existentes (`#/visao`, `#/cartoes`, `#/cartoes/:id`, etc.). Nova navegação não deve quebrar bookmarks, voltar, avançar, `?d=` e deep-links de drill.
- Menu secundário recolhível no mobile e teclado; indicador de alerta em local visível; botão Importar disponível sem caça ao menu.
- Considerar um botão de ação rápida contextual (`+ lançamento`, `Importar`, `Registrar pagamento`, `Atualizar saldo`) em vez de vários CTAs concorrentes.
- Preservar seleção de mês/cartão apenas onde relevante; labels devem dizer **mês de vencimento da fatura** quando apropriado, e **data de movimentação** nas contas.

## Wireframe lógico para `Visão geral`

```text
[Minhas finanças]                      [Atualizado: data] [Importar]
[Saldo nas contas] [Faturas restantes] [Próximos 7 dias] [Posso gastar?]
[Falta atualizar/confirmar X...]  [Resolver pendências]
[Gráfico: caixa ao longo do tempo 30/90/365, conhecido / previsto]
[Compromissos próximos]             [Cartões com restante a pagar]
--------------------- Detalhes -----------------------------
[Receitas, consumo, limites, categorias, estabelecimentos, parcelas]
```

**Contrato de cada indicador:**

1. `Saldo nas contas`: soma somente saldos conhecidos por conta; data de posição e badge `desatualizado` quando aplicável; não substituir saldo desconhecido por zero.
2. `Faturas restantes`: soma do `payment.residual` das faturas selecionadas, com contexto de mês e status (aberta/fechada/projetada). Mostrar vínculo para lista de cartões.
3. `Próximos 7 dias`: total de compromissos não quitados previstos para a janela, inclusive condição de data; apresentar lista ao clicar. Não somar compra do cartão e pagamento dela como duas saídas.
4. `Posso gastar?`: se G5 ainda não pronto, mostrar 'em implementação' apenas em demo ou `indisponível: informe saldo/reserva`; **não** criar número artificial a partir do limite disponível do cartão. Depois de G5: indicador de cenário com premissas, piso/reserva e horizonte.

O gráfico principal deve começar por **caixa conhecido**, permitir previsões com rótulos explícitos, não usar mediana histórica como fato. Os vários gráficos atuais continuam em seções progressivas (`Detalhar mês`, `Ver categorias`, etc.) ou em página de Análises, mantendo drill-down.

## Tela a tela — requisitos concretos

| Tela | Ação mais frequente / novo padrão | Critério de aceite |
|---|---|---|
| Visão geral | ver situação e pendências; passar para detalhe | responder 'saldo, faturas, 7 dias, atualização' sem rolar |
| Saldo | atualizar saldo, ver conta pagadora e primeira data negativa | mostrar posição, origem, data, risco e assumidos separados |
| Cartões (lista) | entender quanto **ainda falta pagar** | valor bruto e restante separados, vencimento e situação na face/card, sem rótulo ambíguo |
| Cartão (detalhe) | registrar/confirmar/desfazer pagamento | compras, créditos, pagamentos, saldo residual e histórico na mesma seção, com confirmação no caso de reversão |
| Lançamentos | pesquisar, filtrar, categorizar e corrigir | filtro por data de compra x mês de fatura, conta, status, pesquisa paginada e origem de cada movimento |
| Importar | importar/revisar documentos | etapa de preview com novos/duplicados/ignorados/pendentes, mensagens claras e ação de concluir |
| Conciliação | limpar pendências mais importantes | agrupamento `requer ação agora`, `ambígua`, `resolvida`; evidência e consequência antes do clique |
| Alertas | descobrir próximo passo | ordenar risco financeiro, dados desatualizados, vencimentos; links claros para ação |
| Parcelas | ver futuro comprometido | linha de mês, valor e parcelas restantes; acesso ao contrato e origem |
| Assinaturas | entender cobrança recorrente e aumento | valor atual, próximo vencimento, frequência, histórico e opção de pausa |
| Previsões | alterar premissas sem confundir com realizado | simulação clara, confirmação, link para fonte/padrão e motivo de indisponibilidade |
| Empréstimos | ver saldo estimado e parcelas | distinguir cotação real de quitação e cálculo estimado |
| Categorias | ajustar regras sem dano em massa | visualização do impacto e histórico, não mudar usuário silenciosamente |
| Receitas | registrar salário, renda e transferência | data de entrada e vínculo de conta separados; transferência não vira renda |
| Minha conta | acesso, backup, privacidade e recuperação | status da última cópia, teste de restauração em cópia, configurações organizadas |

**Nota:** a tabela cita detalhe de cartão como subtela, portanto são 14 destinos do menu e uma rota de detalhe, não 15 itens independentes.

## Sistema visual mínimo sem framework adicional

- Tokens CSS: `--bg`, `--surface`, `--surface-2`, `--text`, `--text-2`, `--line`, `--accent`, `--positive`, `--negative`, `--warning`, `--radius`, `--space`, `--shadow`. Reaproveitar tokens atuais e adicionar apenas os necessários; evitar números mágicos repetidos.
- Grid: desktop largura confortável, 4 KPIs ao topo, cards com conteúdo escaneável; tablet 2 colunas; telefone 1 ou 2 quando legível. Gráficos largos podem ter rolamento local, mas evitar overflow horizontal da página inteira.
- Tipografia: valores importantes em tamanho grande e tabular; labels concisos; nunca cortar valor monetário, data ou status decisório. Hierarquia `h1`/`h2`/`h3` sem salto semântico.
- Cores: verde=confirmado, âmbar=precisa conferir, vermelho=risco, cinza=indisponível; **sempre** acompanhar de texto/ícone. Não usar selo colorido em toda linha.
- Estados: carregando, sem dados, revisão pendente, divergência, permissão, erro de rede, sucesso, falha parcial. O sucesso não deve ser declarado se houve importação parcial com recusas.
- Inputs: `inputmode=decimal`, validação pt-BR, autofoco no primeiro campo, erro inline, botão desativado durante submissão e restauração de foco ao fechar modal.
- Acessibilidade: foco visível, `aria-live` moderado, skip-link, tooltips não essenciais, teclado Escape/Enter, modais corretos, alternativa tabela para cada gráfico, `prefers-reduced-motion` já existente.
- Densidade: não tirar informação essencial; movê-la para segundo nível. A tela principal é para decisão, não auditoria; auditoria fica disponível no detalhamento.

## Evitar regressões de navegação/estado

- Atualização por hash e troca rápida de mês/cartão já têm token de concorrência em `app/public/app.js`; preservar e testar.
- O popup de detalhamento em `detail.js` conserva foco, URL e histórico: não substituí-lo por tooltips incompatíveis.
- Mostrar indicador `dados de hoje` apenas quando a data realmente corresponde e a conta tem cobertura; `atualizado` em `dataImportacao` não significa que `saldo_ancora` foi atualizado.
- Em mudanças de tema, não recarregar dados bancários sem motivo; medir antes/depois de cache/lazy load.

## Testes de apresentação obrigatórios

- Viewports `360x800`, `390x844`, `768x1024`, `1440x900`, `1920x1080` e 125% de zoom em pelo menos 1 desktop.
- Tema claro/escuro; data truncada e valor grande; receita ausente; saldo negativo; fatura parcial; fatura quitada antecipadamente; 2+ contas; estados vazios.
- Gravar screenshots em pasta local de teste **com conteúdo sintético**; comparar antes/depois manualmente e via screenshot assertions se estáveis.
- Roteiro de no máximo 3 passos para: atualizar saldo, registrar adiantamento, revisar transação desconhecida, importar arquivo, ver resultado dos próximos 7 dias.
- Critério de entrega: todas as ações funcionando com mouse e teclado, sem erros de console e sem propagação do dado fictício ao banco real.