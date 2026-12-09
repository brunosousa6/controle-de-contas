# Pacote Claude Code - Controle de Contas

**Data de preparo:** 09/12/2026  
**Repositório:** https://github.com/brunosousa6/controle-de-contas  
**SHA público conferido:** `c5501682dbe2a2f739a4779ab4337721a0f0e0cd` (main, em 09/12; confirme o estado ao executar)

## Uso em 3 passos
1. Extraia este ZIP em pasta LOCAL fora do repositório (por exemplo, pasta de instruções no mesmo nivel). Deixe o código do repositório separado, e não sobrescreva nenhuma configuracao `.claude` existente.
2. Abra o Claude Code no repositório e cole o conteudo de `00_COMECE_AQUI_PROMPT.md`, informando a pasta extraida. Ele deve ler os arquivos adicionais somente quando necessários.
3. O `Dados Base.zip` e fonte PRIVADA OPCIONAL para validar no computador, não faz parte deste pacote. Não o envie em prompts de agentes nem para o GitHub público; o Claude deve fazer os testes principais com arquivos sintéticos.

## Arquivos
- `00_COMECE_AQUI_PROMPT.md`: prompt principal, ordem de operação e autonomia.
- `01_MAPA_TECNICO.md`: caminhos reais, pontos de investigacao e precaucoes para não inventar bugs.
- `02_PLANO_DE_EXECUCAO.md`: gates G0-G5, tarefas e critérios de conclusão.
- `03_TESTES_DE_ACEITE.md`: matriz T01-T19 para verificar regressao e integridade.
- `04_SKILLS_AGENTES_CREDITOS.md`: orquestracao de Codex/agentes/modelos e uso economico de skills.
- `05_CRITERIOS_DE_ENTREGA.md`: conferencia final obrigatoria.

## Nota de escopo
Não contem dados bancarios pessoais, transações reais ou credenciais. Não troca a base de dados, não modifica o repositório e não executa migrações: sao instruções para o Claude executar com seguranca. Mesmo que docs antigos do repo mencionem outra branch/SHA, o Claude deve conferir o atual antes de qualquer alteracao.
