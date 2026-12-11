# Pacote de execução v2 — Controle de Contas

**Projeto:** https://github.com/brunosousa6/controle-de-contas  
**Referência estática verificada:** `main` em `14fcbc099fe97404a2dfda9ad0184444823b76a6` (09/12/2026). **Revalidar SHA antes de agir.**  
**Data do pacote:** 10/12/2026.  
**Meta:** evoluir as funcionalidades, as 14 telas, a apresentação e a praticidade, mantendo os cálculos corretos e os dados privados.

## Como usar

1. Extraia este ZIP **fora da pasta `Dados Base`**. É permitido copiar **somente estes documentos de instruções**, sem extratos ou dados pessoais, para `docs/execucao-produto-v2/` no repositório local, ou manter a pasta ao lado dele.
2. Abra o Claude Code **na raiz do repositório**; assim ele recebe o `CLAUDE.md` atual.
3. Anexe ou indique `00_COMECE_AQUI.md` e o caminho da pasta. O Claude deve ler os demais arquivos deste pacote por etapa, nunca tudo a cada subtarefa.
4. Autorize apenas tarefas comuns de desenvolvimento e testes em banco sintético. **Aplicar migração sobre a base pessoal, restaurar, apagar ou publicar dados exige autorização expressa.**
5. O Claude deve criar branch de trabalho, preservar a `main` e manter uma trilha de execução verificável em `docs/EVOLUCAO_STATUS.md` ou documento novo com referência cruzada.

## Arquivos

| Arquivo | Finalidade |
|---|---|
| `00_COMECE_AQUI.md` | Prompt mestre de execução autônoma, custo e segurança |
| `01_DIAGNOSTICO_VERIFICADO.md` | Estado da `main`, inventário das telas e riscos concretos |
| `02_BACKLOG_E_GATES.md` | Tarefas ordenadas por dependência, entregáveis e critérios por etapa |
| `03_REGRAS_FINANCEIRAS.md` | Contratos de caixa, consumo, faturas, débitos, transferências e saldos |
| `04_FRONTEND_E_EXPERIENCIA.md` | Direção visual, navegação, prioridades das telas e microinterações |
| `05_IMPORTACOES_E_CONCILIACAO.md` | Arquitetura incremental de importadores, prévia, deduplicação, reconciliação |
| `06_TESTES_DE_ACEITE.md` | Matriz de cenários, QA visual, testes E2E, indicadores de qualidade |
| `07_SKILLS_AGENTES_E_CREDITOS.md` | Como delegar a Codex/Claude, usar skills e limitar custos |
| `08_REFERENCIAS_GITHUB.md` | Referências de código e design a estudar, com licença e cuidados |
| `09_CRITERIOS_DE_ENTREGA.md` | Checklist de encerramento de cada gate, lançamento e rollback |
| `10_BRIEFS_DE_AGENTES.md` | Briefs curtos prontos para delegar tarefas a agentes |

## Escopo e decisões

- **Implementar** as melhorias; não entregar apenas um novo planejamento, imagens sem código ou telas com números fictícios.
- Manter **Node.js 24, SQLite local, JS e CSS atuais**; conservar autenticação, rotas, importadores, tela de cartão, gráficos existentes, acessibilidade e privacidade.
- Os documentos `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`, `docs/api-v2.md`, `docs/ARQUITETURA.md`, `docs/DECISOES_TECNICAS.md`, `docs/TESTES_E_VALIDACAO.md` e `CLAUDE.md` do repositório continuam **fontes primárias**. Este pacote detalha e reprioriza; não os revoga.
- **Usar apenas fixtures sintéticas na execução de agentes remotos e CI.** Os arquivos pessoais e as bases reais permanecem exclusivamente locais, fora do versionamento.
- Não instalar nem adotar projetos de terceiros integralmente. Aproveitar ideias e APIs pontuais, verificando licença e necessidade.

## Resultado esperado

Uma experiência em que a página inicial indica saldo atualizado, saldo restante das faturas, compromissos próximos, qualidade dos dados e um indicador de capacidade de gasto com premissas; e em que todo Pix, débito, pagamento de cartão, transferência ou estorno aparece uma única vez na perspectiva financeira correta. Comprovar em testes antes de habilitar sobre a base real.