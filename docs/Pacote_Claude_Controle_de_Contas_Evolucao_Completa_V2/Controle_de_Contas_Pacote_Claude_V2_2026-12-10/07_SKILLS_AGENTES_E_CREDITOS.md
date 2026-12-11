# 07 — Orquestração de agentes, skills e economia de créditos

Este documento é vinculante para a execução do pacote. Prioridades: **integridade/privacidade > correção > testes/UX > economia**, mas economia é exigência em toda decisão que não comprometa os níveis anteriores.

## Papéis

**Claude Code principal = gerente/arquitetura/integrador**: avalia HEAD e contratos, quebra problemas, dá briefs curtos, reserva arquivos, confere diffs/testes, faz integração e checkpoints; NÃO codifica grandes blocos por impulso se um executor barato e capaz está disponível.

**Codex = executor preferencial** para tarefas de código e testes, SE houver integração real, autorizada e operacional no ambiente do Claude. Descobrir a capacidade instalada antes de delegar. Ajustar o modelo do Codex à complexidade usando o mais barato competente. Não assumir nomes de modelos fixos sem consultar o runtime; não inventar chamadas ou prometer agentes inexistentes.

**Fallback quando não houver Codex**: Claude Haiku para navegação, diagnóstico pontual e documentação; Sonnet para CSS/JS, APIs e testes; modelo de raciocínio alto (como Opus) somente para problema financeiro complexo não resolvido após teste e tentativa econômica, com justificativa no status. Não criar agente caro para tarefa de 5 linhas.

## Política de paralelismo

- **Padrão: 1 agente executor de cada vez. Máximo absoluto: 2 simultâneos.** Claude gestor não conta como executor, mas sua leitura precisa ser mínima.
- Paralelismo permitido: um agente para UI (ex.: `pages/overview.js`/CSS) e outro para testes isolados ou backend financeiro, desde que não editem os mesmos arquivos e não gerem migrações conflitantes.
- Proibido: 2 agentes alterando `server.js`, `db.js`, `importer.js`, `queries.js`, `cashflow.js`, `app/public/app.js` ao mesmo tempo; múltiplos agentes reimplementando o mesmo helper.
- Cada agente só pode usar **fixtures sintéticas**, ler código saneado e documentos técnicos sem dados pessoais. Nenhum agente remoto deve ler arquivos em `Dados Base`, `backups`, `app/contas.sqlite*`, `test/local` ou seeds pessoais.
- Preferir tarefa curta (1 função, 1 tela, 1 classe de testes) com critério verificável ao pedido geral 'melhore o sistema'.

## Skills: verificar disponibilidade, usar quando aplicável, registrar o uso

| Ferramenta/skill | Uso permitido/eficiente | Proibição/limite |
|---|---|---|
| **RTK (Rust Token Killer)** | Comprima output de comandos git, testes e buscas. Se hook já ativo, NÃO chamar RTK extra em cada comando. | Não perder mensagens de erro ou resumo de testes relevantes. |
| **Caveman** | Resumos curtos de estado, comunicação compacta com agentes e handoffs. | Não omitir critérios de aceite ou riscos financeiros para economizar tokens. |
| **Graphify** | Grafos de dependência somente AST local, `--code-only`; consultas por símbolo/caminho quando editar módulos acoplados. | **Nunca modo completo que envia código/documentos ou dados financeiros a LLM externo**; não reextrair todo projeto a cada tarefa. |
| **Superpowers** | TDD, debugging sistemático, planejamento de uma fatia pequena, revisão final de mudanças. | Não gerar um novo plano de 50 páginas para cada função nem abrir debate interminável. |
| **context-mode** (se instalado) | Buscar trechos e referenciar saída indexada em vez de despejar logs. | Não depender exclusivamente disso para confirmação de testes. |

O `CLAUDE.md` do repositório registra RTK, Graphify (`python -m graphify extract app --code-only`), Caveman, Superpowers e context-mode disponíveis em 04/12. O Claude deve conferir disponibilidade atual; tool ausente: registrar e seguir sem instalar serviços pagos ou de rede. **Todas as quatro skills citadas pelo usuário devem ser consideradas em cada gate**, mas uma skill não deve ser executada se sua aplicação for inútil ou causar vazamento/custo. Relatar as realmente utilizadas.

## Política de contexto (fundamental)

1. Ler `CLAUDE.md` + status atual + este pacote no início, depois apenas trechos relevantes do código. Não mandar o repositório completo para cada agente.
2. Fazer `git diff --stat` e buscas por símbolo antes de abrir arquivo completo. `rg`/`grep` direcionados, usar Graphify AST quando dependência não estiver clara.
3. Em agentes, anexar no máximo: objetivo, 2–6 arquivos alvo, contrato financeiro, casos de teste e diff relevante, jamais 62 KB do plano do projeto para uma alteração de UI.
4. Não solicitar repetição do mesmo diagnóstico à equipe. Um agente investiga, outro implementa/testa apenas quando é valor distinto, com diffs não conflitantes.
5. Padrão de output do agente **máximo 15–25 linhas**: arquivos, mudança, testes, falhas, riscos. Sem transcrever logs. O gestor pode pedir detalhes pontuais se necessário.
6. Logs verbosos: redirecionar a arquivo temporário local, extrair apenas falhas e resumo do teste. Conservar artefato de evidência fora do Git se contiver qualquer dado potencialmente sensível.
7. Agente não pode aprovar seu próprio trabalho como gate final. O Claude integra e valida, executando testes independentes.
8. Executar teste específico logo após a mudança; suíte completa e Playwright em pontos de controle G1, G2, G3, G4, G5, G6.
9. Paralelismo não gera economia se dois agentes repetem leitura ou exigem conciliação complexa. Preferir sequencial quando arquivo central comum.
10. Atualizar status com 5–8 linhas por tarefa; detalhes de design residem em docs de arquitetura, não em prompts repetidos.

## Matriz para seleção do executor

| Tipo da tarefa | Seleção preferida | Supervisão |
|---|---|---|
| localizar símbolo, mapear rota, atualizar README | Codex econômico ou Haiku | diff e privacidade |
| CSS/tokens/menu/UI de página isolada | Codex econômico/intermediário | Playwright visual e acessibilidade |
| criar novos testes unitários de casos claros | Codex econômico | assert independente e execução |
| API e SQL com contratos bem definidos | Codex intermediário | integridade, migração, testes |
| idempotência de extrato, fatura parcial, saldo-âncora e esquema | Codex de maior capacidade se necessário + revisão do Claude | testes invariantes, rollback e homologação |
| decisão arquitetural profunda sem referência testada | Claude principal (esforço médio/alto justificado) | registrar alternativas/riscos |
| revisão da interface de todas as páginas | dividir por 1–3 páginas, reutilizar componentes | capturas do browser, não só leitura de CSS |

## Modelo de briefing para qualquer agente

```text
Tarefa: [Gx/Tyy] [resultado específico].
Escopo: SOMENTE [arquivos permitidos].
Leitura: [funções/trechos mínimos relevantes].
Contrato: [fórmula/invariante ou UX esperado].
Faça: teste falhando -> correção mínima -> teste específico -> checagem do diff.
Não faça: editar fora do escopo; instalar framework; usar dados reais; publicar; mexer no servidor de produção.
Retorno curto: [arquivos], [testes+resultado], [impacto], [risco pendente].
Se encontrar conflito de arquitetura, pare só sua tarefa e reporte em 5 linhas.
```

## Checkpoints e orçamento de esforço

Em cada gate, registrar uma tabela simples: `Tarefa`, `agente`, `modelo` (se disponível), `skill`, `testes`, `estado`, `próximo`. Não inventar valores financeiros de créditos: se runtime não fornecer métricas, escrever `consumo não medido`.

- **Limite de investigação:** para cada bug, um diagnóstico direcionado com reproducer. Se falhar duas abordagens, escalar modelo ou pedir revisão arquitetural; não rodar loop infinito.
- **Limite de busca GitHub:** pesquisar referências em tarefa apropriada, pin no arquivo `08`, sem repetir a cada agente e sem copiar projetos inteiros.
- **Limite de dependências:** Playwright e axe são justificáveis para E2E; novos componentes de frontend/estado devem ser mínimos. Nunca instalar dependência grande para desenhar um card.
- **Limite de refatoração:** só refatorar quando torna o gate mais seguro/testável e diffs não obscurecem a correção.
- **Escolha prática:** primeiro resolver uma fatura concreta em fixture, depois generalizar a regra; primeiro uma tela modelo, depois aplicar design tokens às demais.

## Autonomia e segurança do Git

- Criar branch de implementação. Commits locais pequenos, um escopo por commit, check de privacidade antes. Push de branch apenas se credenciais/autorização já existentes e código saneado; nunca na `main` automaticamente.
- É permitido realizar refatorações triviais, UX, testes e documentação sem confirmação a cada linha. **Requer confirmação explícita**: tocar banco pessoal real, alterar conta/senhas reais, reinstalar serviço de produção, apagar histórico, mudar visibilidade, migrar dados em produção, publicar/exportar registros privados.
- Ao encontrar bloqueio de autorização, não parar tudo: documentar, prosseguir em tasks independentes e entregar branch com homologação pendente.