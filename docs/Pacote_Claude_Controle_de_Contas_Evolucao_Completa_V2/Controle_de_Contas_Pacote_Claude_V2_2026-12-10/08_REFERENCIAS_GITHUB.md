# 08 — Projetos do GitHub para estudar sem reescrever o aplicativo

**Objetivo:** aproveitar padrões de experiência, validação e domínio que façam sentido na arquitetura local. Isto NÃO autoriza copiar código de projetos com licença incompatível, nem adicionar dependências sem justificativa. Links e licenças foram verificados em 10/12/2026; conferir novamente antes de qualquer importação de código.

## 1. Actual Budget — referência funcional prioritária

- GitHub: https://github.com/actualbudget/actual
- Site/documentação: https://actualbudget.org/
- Perfil: finanças pessoais `local-first`, orçamento e gestão de movimentações. Repositório informa licença **MIT**.
- Estudar: (a) como separa contas e transações, (b) UX de orçamento por categoria/mês, (c) revisão de importação e duplicatas, (d) indicadores disponíveis x comprometidos, (e) fluxo de entrada simples.
- Aplicação ao projeto: usar como **referência de fluxo e organização**, sem importar arquitetura inteira, sync de nuvem ou UI framework. Avaliar componentes pontuais só se realmente reduzem trabalho e satisfazem licença.
- Responsável ideal: agente UX econômico consultando páginas/docs pontuais; Claude decide o que reaproveitar.

## 2. Firefly III + Data Importer — inspiração para importação e regras

- GitHub app: https://github.com/firefly-iii/firefly-iii
- Importador: https://github.com/firefly-iii/data-importer
- Documentação: https://docs.firefly-iii.org/
- Importador suporta estratégias de mapeamento de entradas e regras e possui licença **AGPL-3.0** (verificar implicações legais antes de copiar ou integrar código).
- Estudar: importação configurável, distinção de conta bancária/receita/despesa/transferência, validação de erros, histórico de lote, reversão e categorização orientada por regras.
- Aplicação: **reproduzir conceitos do domínio via implementação própria** no Node + SQLite atual. Não copiar módulos AGPL para um projeto com licença diferente sem revisão de licenciamento.
- Responsável ideal: agente backend focado na lista de funcionalidades, não no código inteiro.

## 3. Playwright — E2E e inspeção das telas

- GitHub: https://github.com/microsoft/playwright
- Documentação: https://playwright.dev/
- Referência de licença: Apache-2.0 no projeto; confirmar versão no pacote antes de instalar.
- Usos: capturar screenshots comparáveis, testar 14 rotas, ver console, simular teclado/mobile e automatizar login/importação/conciliação/fatura com banco sintético.
- Opções: Playwright Test para regressão persistente; `@playwright/cli` apenas quando ajudar o agente a inspecionar telas com contexto menor que navegação extensa via MCP. Não trocar tests do Node por Playwright; é camada complementar.
- Garantir que **nunca** apontará acidentalmente para a instância real `localhost:3000`; usar porta temporária com `DB_PATH` de teste.

## 4. axe-core + @axe-core/playwright — revisão de acessibilidade

- GitHub: https://github.com/dequelabs/axe-core
- Integração: https://github.com/dequelabs/axe/tree/develop/packages/playwright (verificar caminho/versão atual antes de instalar) ou pacote npm `@axe-core/playwright`.
- Licença do `axe-core`: **MPL-2.0**; checar obrigações para qualquer componente integrado.
- Usos: localizar contraste inadequado, ausência de rótulos, foco e erros ARIA em telas, modais e navegação; complementar com revisão manual de teclado.
- **Não** contratar serviços ou instalar plugins de auditoria que exijam autenticação externa para executar a suíte local; dependência local suficiente.

## 5. Repositório próprio — o material mais importante

- https://github.com/brunosousa6/controle-de-contas
- Não instalar importador de terceiro antes de entender `app/lib.js`, `app/mercadopago.js`, `app/importer.js`, `app/dedupe.js`, `app/invoicepay.js`.
- Não instalar dashboard de terceiro antes de entender `app/public/style.css`, `app/public/js/svgcharts.js`, `app/public/js/detail.js` e `app/public/js/pages/overview.js`.
- O plano do projeto já prevê a Fase 2 de movimentações bancárias e a evolução de UX; apenas especificar tickets e provar testes, sem clonar dezenas de milhares de linhas de frameworks alheios.

## Relatório comparativo que o agente deve devolver (até 1 página)

| Referência | Padrão estudado | Já existe no projeto? | Ganho líquido? | Esforço/risco | Decisão |
|---|---|---|---|---|---|
| Actual | onboarding, orçamento | parcial | estimado com justificativa | baixo/médio/alto | estudar/adotar/rejeitar |
| Firefly III | importação e classificação | parcial | estimado com justificativa | baixo/médio/alto | estudar/adotar/rejeitar |
| Playwright | E2E real | insuficiente | mensurável em cobertura | médio | implementar em G6 |
| axe-core | acessibilidade | parcial | mensurável em violações | baixo/médio | implementar em G6 |

**Limites de pesquisa:** uma pesquisa por ferramenta e uma por área; registrar achados nesse documento/decisão técnica. Não gastar tokens vasculhando todos os arquivos de projetos de terceiros. Se a conclusão for `não copiar`, ainda pode aproveitar o padrão como referência de UX.