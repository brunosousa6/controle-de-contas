# PROMPT EXECUTIVO - CLAUDE CODE

Execute este pacote no repositório `https://github.com/brunosousa6/controle-de-contas`, com autonomia, implementando e testando (não apenas planejando). O objetivo prioritário e corrigir a interpretação de faturas e a conciliação de pagamentos antecipados/parciais, mantendo o aplicativo local Node.js + SQLite e as funcionalidades existentes.

## Contexto verificado
- `main` pública inspecionada em 09/12/2026: commit `c5501682dbe2a2f739a4779ab4337721a0f0e0cd` (referência; confirme o HEAD atual antes de agir).
- Já existem `app/reconcile.js`, `app/credits.js`, `app/mercadopago.js`, `app/importer.js`, `app/invoicegap.js`, `app/cashflow.js`, `app/queries.js` e testes `app/test/`.
- Já existe plano amplo em `docs/CONTROLE_DE_CONTAS_PLANO_DE_EVOLUCAO.md`. NÃO execute todas as fases desse plano agora; use este pacote como prioridade restrita de confiabilidade financeira. `docs/EVOLUCAO_STATUS.md` pode conter apontamentos antigos, inclusive branch/SHA anteriores: valide antes de confiar.
- O ZIP privado `Dados Base.zip` (faturas PDF, OFX e CSV) pode ser disponibilizado pelo dono apenas para validação LOCAL e em copias. Não inclua arquivos, nomes pessoais, extratos, dados de bancos ou valores reais em commits, prompts de subagentes, stdout de logs ou relatórios públicos.

## Instruções de operação
1. Leia so este arquivo e `01_MAPA_TECNICO.md` no inicio. Consulte `02_PLANO_DE_EXECUCAO.md`, `03_TESTES_DE_ACEITE.md` e `04_SKILLS_AGENTES_CREDITOS.md` por demanda. O documento maior de evolucao e material de consulta, não um novo escopo.
2. Cheque `git status`, HEAD, Node >= 24 e ambiente isolado. Preserve mudanças locais; crie/reutilize uma branch de trabalho, sem rebase/reset/clean/force-push. Verifique como executar a suite pública sem depender de `app/test/local/` (ignorada no Git).
3. Registre a baseline: testes públicos, integridade do banco de testes, comportamento antes das correcoes. Nunca execute migrações ou testes destrutivos no banco em uso. Para homologacao de dados reais, use copia SQLite consistente, privada e separada.
4. Trabalhe por gates G0 a G5 em `02_PLANO_DE_EXECUCAO.md`. Primeiro escreva testes sintéticos que falhem pelo motivo correto; depois implemente correcoes pequenas e reteste. Prefira ajustes concentrados a refatoracao geral.
5. Claude Code e arquiteto/gestor/revisor. Use Codex como executor preferencial SE estiver realmente acessivel e autorizado. Escolha o modelo menos caro capaz para cada tarefa e no maximo 2 agentes paralelos com arquivos disjuntos; se a delegacao custar mais contexto do que poupa, execute diretamente. Siga `04_SKILLS_AGENTES_CREDITOS.md`.
6. Use RTK, Caveman, Graphify e Superpowers se presentes e quando gerarem beneficio real; confirme antes de usar. Não interrompa o trabalho por ausencia de ferramenta nem gaste créditos instalando algo desnecessario.
7. Mantenha valores monetarios e conciliação deterministica, rastreavel, reversível e testavel. Nunca classifique pagamento de cartão como receita, nunca marque quitacao integral se houve so adiantamento, nunca some o mesmo pagamento do OFX bancario com o PDF/OFX/CSV do cartão.
8. Atualize testes e documentacao de API quando mudar contrato. Commits pequenos na branch, após testes. Nunca publique dados pessoais no GitHub público. Não altere a main diretamente.
9. Finalize com `05_CRITERIOS_DE_ENTREGA.md`: status PASSA/FALHA/N-A por gate, testes executados e contagem real, arquivos mudados, migrações, limites conhecidos, como testar no Windows e demonstracao curta da tela de fatura. Não invente conclusões ou testes não executados.

## Autonomia e limites
Não pergunte aprovacao a cada passo técnico rotineiro. Peça autorizacao somente para operações irreversiveis, dados reais, mudanças na visibilidade do GitHub, push com risco de informação pessoal ou migração de produção. Se uma etapa bloquear, registre o motivo e avance nas partes independentes sem fingir conclusão. Execute apenas escopo deste pacote; melhorias cosmeticas grandes, IA externa e novos modulos de patrimonio ficam para outra fase.
