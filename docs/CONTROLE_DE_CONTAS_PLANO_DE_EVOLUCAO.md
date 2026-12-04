# Controle de Contas — plano de evolução e instruções para o Claude Code

**Documento de execução:** evolução integral do produto, em modo esteira  
**Repositório:** https://github.com/brunosousa6/controle-de-contas  
**Referência da avaliação:** branch `main`, commit `f80e3a131f6163423e1066fef48e0bb4db4f63a3`, de 04/12/2026.  
**Importante:** a avaliação de referência foi estática. Confirme o estado atual do código e os comportamentos em execução antes de implementar. O commit indicado é apenas uma referência histórica; não reverta avanços posteriores.

---

## 1. Missão e modo de trabalho

Você é o arquiteto, desenvolvedor responsável e gestor técnico da evolução do Controle de Contas. Transforme o aplicativo atual em um **sistema de inteligência financeira pessoal, local, confiável e preditivo**, capaz de responder:

1. Quanto dinheiro tenho efetivamente disponível?
2. Quais são meus compromissos atuais e futuros?
3. Quanto ainda posso gastar sem comprometer minha segurança financeira?
4. Quando e por que posso enfrentar falta de dinheiro?
5. Qual será o impacto de uma nova decisão financeira antes de executá-la?
6. Minha situação financeira e meu patrimônio estão melhorando?

Não entregue apenas uma análise, plano, protótipo estático ou conjunto de telas. **Implemente, integre, teste e documente o produto funcional**, aproveitando o que já existe. Execute as fases deste documento em sequência, com autonomia para decidir detalhes técnicos, corrigir regressões e ajustar a interface. Não pare ao finalizar o planejamento nem a cada tarefa intermediária. Quando uma atividade estiver realmente bloqueada, registre o motivo, preserve os dados e prossiga com as atividades independentes.

A prioridade é, nesta ordem: **privacidade e integridade dos dados → correção financeira → utilidade das funcionalidades → experiência de uso → desempenho → economia de recursos e tokens**. Não sacrifique os critérios anteriores para acelerar a entrega.

### 1.1. Regras inegociáveis

- Preserve a arquitetura atual: Node.js, SQLite local, JavaScript e frontend existente. Não migre para React, Next.js, Supabase ou serviços de nuvem sem uma justificativa e autorização específicas.
- Aproveite as regras financeiras, importadores, componentes, documentação e testes atuais. Não reescreva indiscriminadamente o aplicativo.
- Preserve a base real de dados, todos os lançamentos, receitas, cartões, parcelas, empréstimos, categorias, regras, históricos, configurações, vínculos, saldos e marcações de pagamento. Não substitua o banco do usuário por uma base de demonstração.
- Nunca use dados fictícios nas telas reais. Dados sintéticos são permitidos somente em testes e em um ambiente de demonstração claramente isolado e identificado.
- Não altere dados reais para forçar testes a passar. Use cópias isoladas ou bancos temporários, com caminhos explícitos e verificações de segurança.
- Separe valores realizados, importados, informados, comprometidos, previstos e estimados. Ausência de dado não significa zero. Identifique a origem, a data de referência e a incerteza de cada informação relevante.
- Não contabilize duas vezes faturas, pagamentos, parcelas, transferências, estornos, receitas ou despesas previstas.
- Toda decisão automática que possa alterar um registro financeiro deve ter regras verificáveis, evidência de origem e possibilidade de reversão. Quando não houver confiança suficiente, solicite confirmação na interface.
- Mantenha o serviço acessível apenas localmente por padrão (`127.0.0.1`). Não publique a aplicação, banco ou arquivos financeiros na internet nem abra portas externas.
- Não envie dados financeiros para APIs de IA, serviços de terceiros, telemetria, logs públicos, agentes remotos ou plataformas externas. Caso utilize ferramentas de desenvolvimento externas, forneça apenas código sanitizado e fixtures sintéticas; nunca encaminhe o banco real, extratos ou informações financeiras pessoais.
- Não invente números de testes, métricas, resultados ou funcionalidades. Uma tela não equivale a uma funcionalidade pronta.
- Mantenha as funcionalidades existentes e a compatibilidade com os dados reais já importados, salvo alteração necessária, explícita e documentada.

### 1.2. Autonomia, ferramentas e eficiência

- Use o contexto completo deste repositório: histórico de commits, `docs/api-v2.md`, `app/MUDANCAS-API.md`, planos em `docs/superpowers/plans/`, módulos financeiros e testes de regressão.
- Se houver Codex disponível e autorizado, o Claude Code pode atuar como arquiteto e gestor e delegar tarefas de implementação/testes a ele, fornecendo escopo pequeno e critérios de aceitação. Revise as alterações de cada agente. Não permita que agentes paralelos alterem os mesmos arquivos sem coordenação.
- Utilize ferramentas e skills de planejamento, navegação de código, testes e redução de tokens que já estiverem instaladas (por exemplo, Superpowers, RTK, Graphify e Caveman), quando adequadas. Não dependa da instalação de ferramentas externas para concluir o projeto. Não instale serviços de acesso remoto ou ferramentas que transmitam dados reais.
- Reaproveite resultados, faça buscas pontuais no código, use resumos de contexto e evite releituras integrais desnecessárias. Reserve modelos mais fortes para arquitetura, migração, conciliação e casos financeiros complexos.
- Não solicite aprovação para cada mudança rotineira. Peça aprovação somente para ações irreversíveis, alterações de visibilidade/permissão do GitHub, reescrita de histórico, publicação externa, movimentação de dinheiro, exclusão de dados reais, mudança de infraestrutura com impacto ou outra ação que exceda o escopo.
- Trabalhe em uma branch dedicada, por exemplo `feat/evolucao-financeira`, sem sobrescrever alterações locais nem realizar `reset --hard`, `git clean -fd` ou force-push. Se já houver trabalho em andamento, preserve-o e adapte a estratégia. Faça commits pequenos e verificáveis localmente. Não faça push de código que contenha dados pessoais; o push/merge final depende de um destino seguro e autorização adequada.

---

## 2. Diagnóstico inicial e baseline — Fase 0

Antes de qualquer mudança, execute um diagnóstico reproduzível.

### 2.1. Inventário

- Verifique `git status`, branch atual, histórico e diferenças em relação à referência. Preserve alterações não commitadas do usuário.
- Confirme versões de Node.js, npm, suporte a `node:sqlite`, dependências de frontend, ferramenta `pdftotext` (Poppler) e scripts de inicialização Windows.
- Localize banco, pasta de entrada, backups e configuração `.env`, sem imprimir conteúdo pessoal ou segredos. Verifique se todos estão fora do versionamento. Não copie dados reais para diretórios públicos ou para o Git.
- Mapeie as 13 páginas existentes: visão geral, saldo, alertas, cartões, empréstimos, lançamentos, parcelas, assinaturas, previsões, categorias, receitas, importação e conta. Confirme os recursos realmente implementados.
- Identifique contratos HTTP, módulos e dependências de dados. A versão de esquema observada foi 5; confirme a versão atual.

### 2.2. Segurança do estado inicial

- Antes de migrações ou testes com dados reais, obtenha uma cópia consistente do SQLite, preferencialmente com `VACUUM INTO` ou API de backup apropriada, considerando WAL. Mantenha a cópia local, protegida e fora do Git. Nunca copie apenas o arquivo principal de um banco WAL ativo supondo consistência.
- Registre versão do esquema, contagens por tabela e verificações de integridade (`PRAGMA integrity_check`; também `foreign_key_check` quando aplicável), sem expor valores pessoais nos relatórios versionados.
- Prepare um diretório temporário de teste com `DB_PATH`, `INBOX_DIR` e credenciais exclusivamente sintéticas. Valide que os caminhos não apontam para a base real e que o relógio simulado não afeta o serviço normal.
- Execute `npm ci` no diretório `app` quando necessário e `npm test`, conforme o script existente. Identifique testes pulados por ausência de `Dados Base`, fixtures reais ou Poppler. Não conte skips como aprovações.
- Execute a aplicação em porta alternativa, com banco sintético, e faça um smoke test de login, dashboard, importação e navegação. Não interrompa uma instância real em uso.
- Capture tempos de resposta das rotas críticas e uma referência visual das telas principais com dados sintéticos. Guarde evidências sem dados reais.

### 2.3. Documentos de controle

Crie ou atualize, sem incluir valores pessoais:

| Arquivo | Conteúdo |
|---|---|
| `docs/EVOLUCAO_STATUS.md` | Fases, tarefas, estado, evidências, próximos passos, bloqueios e resumo de testes |
| `docs/ARQUITETURA.md` | Fluxo de dados, modelo financeiro, contratos entre módulos e decisões técnicas |
| `docs/TESTES_E_VALIDACAO.md` | Baseline, testes adicionados, comandos, aprovados/falhos/pulados e resultados de validação |
| `docs/DECISOES_TECNICAS.md` | Decisões não triviais, alternativas, riscos e critérios de escolha |
| `docs/PRIVACIDADE_E_RECUPERACAO.md` | Política local, inventário de categorias de dados, migração, backup, restauração e operação segura |

Use esses arquivos como memória persistente do trabalho para retomada após interrupções. Não duplique documentação equivalente existente; atualize-a e deixe referências.

**Gate 0:** baseline registrado, ambiente de teste isolado, backup consistente confirmado e inventário concluído. Falhas preexistentes devem ser identificadas antes de refatorar.

---

## 3. Confiabilidade, privacidade e correções críticas — Fase 1 (P0)

Esta fase precede novas funcionalidades. Algumas observações abaixo vêm do commit de referência; confirme se já foram corrigidas.

### 3.1. Dados financeiros no código público

O repositório estava público na avaliação. Foram encontrados dados aparentemente pessoais, incluindo valores e condições de empréstimos, limites, finais de cartões, exemplos de transações e compras em seeds, comentários e testes.

Inspecione especialmente `app/cards.js`, `app/loans.js`, `app/limits.js`, `app/importer.js` (`seedPrint`, `seedPending`), `app/recurrences.js`, `app/db.js`, `app/server.js`, `app/test/`, documentação, scripts e histórico Git. Procure também dados em imagens, fixtures, logs, assets e arquivos de configuração. Não reproduza os valores pessoais em mensagens, commits ou relatórios.

- Separe dados de domínio genéricos (categorias, regras padrão, bancos suportados) de dados específicos do usuário.
- Remova seeds pessoais do código de produção. Migre a configuração já existente para dados locais preservados; não apague registros reais já persistidos nem reintroduza seeds removidos pelo usuário.
- Novas instalações devem iniciar vazias, com onboarding ou importação voluntária, nunca com empréstimos, compras ou cartões de outra pessoa.
- Substitua fixtures e exemplos por dados genuinamente sintéticos e não reversíveis. Preserve as propriedades dos casos de teste, não os valores identificáveis.
- Reforce `.gitignore` e crie `.env.example` sem segredos. Revise arquivos já rastreados (ignorar não os remove do Git).
- Adicione verificações de arquivos financeiros indevidos e segredos no processo local/CI. Não imprima os achados sensíveis.
- Informe ao usuário a necessidade de tornar o GitHub privado e de revisar o histórico, forks, cópias e eventuais credenciais expostas. **Não altere a visibilidade, não reescreva o histórico e não faça force-push sem autorização explícita.** Remover arquivos na branch atual não elimina exposições em commits antigos; tornar privado também não garante remoção de cópias existentes.
- Se a visibilidade continuar pública ou houver dúvida sobre sanitização, mantenha os commits locais e não publique alterações nem dados.

### 3.2. Associação correta de extratos bancários

No commit avaliado, `importBank` em `app/importer.js` escolhia a conta principal ou a única conta cadastrada para receber o saldo do OFX. Isso pode sobrescrever o saldo da conta errada.

- Identifique a instituição e a conta a partir dos campos disponíveis do arquivo, usando identificadores protegidos ou mascarados quando possível.
- Implemente vínculo persistente entre uma conta cadastrada e a origem bancária. Permita vincular uma nova origem na primeira importação.
- Se a identidade da conta for ausente, ambígua ou incompatível, encaminhe o arquivo à fila de revisão sem alterar saldo ou compromissos.
- Não use a conta principal como fallback silencioso. Suporte identificação de contas distintas no mesmo banco, arquivos sobrepostos e importações retroativas.
- Não substitua um saldo confirmado por um saldo de outra conta, de outra moeda ou de uma data incorreta. Mantenha a origem e o histórico dos saldos, com política explícita para conflitos na mesma data.
- Para cartões, mantenha as regras existentes, mas trate colisões de identificadores/finais e conflitos com a identificação por nome de arquivo. Solicite confirmação se necessário.

### 3.3. Conciliação segura e revisável

Preserve a lógica atual de `reconcile.js`: casamento único, pagamentos antecipados, um pagamento quitando mais de um compromisso, respeito a baixas manuais e mecanismo de desfazer. Evolua-a para evitar falsos positivos.

- Considere instituição/conta de origem, conta esperada do compromisso, identificador da transação, favorecido/descrição normalizada, tipo de movimentação, data, valor e contexto.
- Distinga pagamento de fatura, parcela de empréstimo, receita, aporte à conta conjunta, Pix comum, aplicação, resgate, transferência entre contas próprias, juros e tarifas.
- Use critérios determinísticos e exponha a evidência da correspondência. Valor e data compatíveis, isoladamente, não devem garantir baixa automática quando o favorecido ou o contexto não confirmar a relação.
- Adote estados: `confirmado`, `sugerido`, `ambíguo`, `não conciliado`, `desfeito` (nomes internos podem seguir o padrão atual). Correspondências fortes e únicas podem ser automáticas; as demais exigem confirmação.
- Permita pagamentos antecipados, atrasados, parciais, agrupados, com diferenças justificadas e estornos. Não marque quitação integral se houve apenas pagamento parcial. Não use a mesma transação em duas conciliações incompatíveis.
- Garanta idempotência, inclusive ao reimportar arquivos modificados, renomeados ou com períodos sobrepostos. A ação de desfazer deve sobreviver à reinicialização e à reimportação.
- Trate a importação do extrato e a conciliação como operações consistentes, com erro visível e possibilidade de reprocessamento. Se um saldo foi atualizado e uma baixa falhou, sinalize o estado pendente em vez de ocultar o erro.
- Crie uma central de revisão que mostre transação, origem, compromisso, valores, diferenças, data, motivo e ações `Confirmar`, `Vincular`, `Ignorar` e `Desfazer`.
- Compromissos com data anterior à âncora de saldo, sem evidência de pagamento, não devem desaparecer: mostre-os como vencidos/a confirmar. Não os deduza novamente do saldo sem definir explicitamente se já estão refletidos na âncora.

### 3.4. Banco, valores monetários e integridade

- Preserve o uso local do SQLite. Revise chaves estrangeiras, índices, unicidade, restrições, transações e referências órfãs. `PRAGMA foreign_keys=ON` só garante relações efetivamente declaradas.
- Padronize valores monetários em centavos inteiros no núcleo financeiro. Taxas, percentuais e quantidades têm precisão própria e não devem ser tratados como valores monetários.
- Planeje migração versionada e transacional das colunas monetárias atualmente `REAL`. Antes de converter, inspecione valores existentes, defina política de arredondamento, trate estornos/créditos e compare totais antigos e novos em centavos. Não realize conversão em massa sem validação de paridade.
- Preserve contratos da API durante a transição, com adaptadores quando necessário. Não misture reais e centavos em uma mesma variável sem convenção explícita.
- Verifique dias 28/29/30/31, ano bissexto, mudança de mês/ano, fatura fechada/aberta, pagamento no fechamento, fuso local, antecipações e centavos residuais de parcelamentos.
- Use `PRAGMA user_version` e migrações explícitas, idempotentes e testadas. Se encontrar versão futura desconhecida, não tente downgrade implícito.

### 3.5. Backup, recuperação e segurança local

O sistema já possui backup diário via `VACUUM INTO` e rotação de 14 cópias. Preserve essa funcionalidade e acrescente:

- Tela de estado do backup: data da última cópia válida, resultado, destino, retenção e falhas.
- Backup manual e restauração assistida, com confirmação, validação de integridade e compatibilidade de esquema, cópia pré-restauração e rollback documentado.
- Opção de cópia criptografada para local escolhido pelo usuário, preferencialmente outro dispositivo. Use criptografia autenticada e bibliotecas consolidadas, gestão de senha/chave adequada e teste de recuperação. Não envie automaticamente para nuvem. Não armazene a senha do backup em texto puro.
- Proteja diretórios locais com permissões adequadas. Documente proteção do disco do Windows (por exemplo, BitLocker, quando disponível), sem ativar recursos do sistema operacional automaticamente.
- Preserve autenticação com scrypt, comparação segura, cookies `HttpOnly`/`SameSite`, verificação de origem/host e bind local. Revise expiração/revogação de sessões, limites de requisição, `Cache-Control: no-store` para respostas financeiras, validação de entradas e de arquivos.
- Avalie o processamento de PDFs, limites de tamanho e tempo de execução do Poppler, tratamento de arquivos inválidos e limpeza de temporários. Nunca execute conteúdo importado como código.
- Não abra acesso à LAN/internet nesta fase. Caso uma configuração externa seja proposta, trate-a como projeto de segurança independente, sujeito a autorização.

### 3.6. Base de testes e CI

- Crie fixtures sintéticas representativas de OFX, CSV e PDF (incluindo Mercado Pago) com cenários positivos, inválidos e ambíguos. Preserve testes úteis do projeto, substituindo dependências em dados pessoais por cenários reproduzíveis.
- Configure GitHub Actions para `npm ci`, testes e verificações de privacidade utilizando apenas conteúdo sanitizado. Inclua ambiente com Poppler onde os testes precisarem dele. Defina a versão de Node suportada após verificar compatibilidade.
- Teste migrações a partir de versões antigas, preservação de dados, restauração, reimportação, desfazer e erros intermediários.

**Gate 1:** nenhuma regressão financeira conhecida; testes sintéticos essenciais passam; extratos ambíguos não alteram a conta errada; conciliações duvidosas ficam para revisão; backup/restauração validado em ambiente isolado; nenhum dado pessoal novo versionado. Qualquer risco residual de exposição histórica ou ação administrativa pendente deve constar como bloqueio de publicação, não como problema resolvido.

---

## 4. Visão financeira completa — Fase 2 (P1)

Hoje a importação de extratos de conta corrente usa principalmente o saldo final e a conciliação. O produto precisa compreender todas as movimentações, não apenas cartões.

### 4.1. Modelo de dados e separação de perspectivas

Projete um modelo incremental, compatível com o banco atual, que represente movimentações bancárias e vínculos com os registros existentes. Evite criar duas fontes de verdade concorrentes.

| Perspectiva | O que representa | Exemplo |
|---|---|---|
| Caixa | Entrada ou saída efetiva de dinheiro em uma conta | Pagamento de fatura |
| Consumo/despesa | Compra, serviço ou custo atribuído à categoria | Compra feita no cartão |
| Compromisso | Obrigação futura já assumida | Próxima parcela |
| Previsão | Entrada ou saída ainda não realizada | Combustível esperado |
| Patrimônio | Ativos, passivos e evolução do valor líquido | Saldo de investimento e dívida de empréstimo |

- Registre transações bancárias com identificador de origem, data, conta, tipo, valor, moeda, descrição, categoria, status, vínculo de importação e conciliação. Preserve o sinal original quando relevante.
- Importe despesas via Pix, débito, transferências, tarifas, juros, receitas, aplicações, resgates e demais movimentações suportadas.
- Pagamento de fatura reduz caixa e passivo, mas não constitui um novo consumo. Transferências entre contas próprias não aumentam receitas ou despesas consolidadas. Principal de empréstimo, juros, tarifas e aportes devem receber classificações distintas.
- Aporte a uma conta conjunta pode ser saída do caixa individual ou transferência dentro do perímetro patrimonial, conforme a titularidade e a configuração escolhidas. Não assuma que toda contribuição é despesa de consumo ou que toda aplicação pertence integralmente ao usuário.
- Mantenha histórico de classificações e correções manuais. Aprendizado por regras não pode sobrescrever uma decisão manual.
- Defina o saldo-âncora como fotografia em uma data. Não some novamente movimentações já refletidas nela. Para períodos com extratos incompletos, informe a lacuna em vez de inventar transações.
- Permita reconciliação entre saldo inicial, movimentos e saldo final dos períodos com cobertura completa; divergências devem ser explicáveis e revisáveis.

### 4.2. Importação extensível

- Organize adaptadores por instituição, produto e formato, reutilizando `lib.js`, `importer.js`, `mercadopago.js` e as rotinas existentes. Não reescreva parsers funcionais sem necessidade.
- Ofereça fluxo de importação com prévia: origem, período, conta/cartão, número de itens, novos, duplicados, rejeitados, saldo e divergências.
- Para formatos desconhecidos, disponibilize mapeamento manual de CSV ou opção de revisão. Não tente adivinhar silenciosamente valores ou datas.
- Mantenha a leitura de PDF validada contra total oficial, compras, pagamentos, encargos e estornos. Um PDF de layout desconhecido ou sem texto confiável deve ser recusado/revisado. OCR local pode ser acrescentado apenas se gerar resultados verificáveis; nunca é autorização para importar números duvidosos.
- Registre o progresso e a origem da importação. Permita reprocessar e desfazer um lote com prévia de impacto, sem apagar transações compartilhadas com outros lotes nem perder correções manuais. Não exclua arquivos originais automaticamente.

### 4.3. Contas, movimentações e indicadores

- Disponibilize visão consolidada e por conta, com saldo, data de atualização, status de conciliação, entradas e saídas reais.
- Filtros por data de movimentação e competência/vencimento devem ser explícitos. Ofereça filtros por conta, cartão, categoria, estabelecimento, tipo e status.
- Apresente históricos de receita, consumo, caixa e compromissos sem misturar perspectivas. Mantenha drill-down dos indicadores até os registros de origem.
- Calcule a projeção diária também por conta, quando houver dados suficientes. O saldo consolidado positivo não deve ocultar falta de saldo em uma conta que precisa pagar uma obrigação. Sugira transferências necessárias sem executá-las.

**Gate 2:** importar os mesmos arquivos em qualquer ordem não duplica movimentos; pagamento de cartão, transferência interna, parcela, estorno e receita têm efeitos corretos em caixa e consumo; o saldo consolidado fecha nos casos sintéticos de cobertura completa; divergências, lacunas e movimentos não identificados são visíveis.

---

## 5. Planejamento financeiro e capacidade de compra — Fase 3 (P1)

### 5.1. Indicador "Quanto ainda posso gastar?"

Evolua o teto de cartões existente (`receita recorrente - compromissos fixos`) para um indicador de capacidade financeira dinâmica. Limite de cartão não é renda nem saldo disponível.

O cálculo deve considerar:

- Saldo disponível e sua data de referência, receitas futuras com status e grau de certeza, compromissos conhecidos, despesas recorrentes e variáveis previstas, reserva mínima configurável e obrigações por conta.
- Calendário de fechamento e vencimento de cada cartão, impacto mensal de novos parcelamentos, limites individuais/compartilhados e restrições de liquidez no futuro.
- Cenário selecionado e horizonte explícito (por exemplo, até o próximo salário, fim do mês e próximos 12 meses). Para uma despesa à vista imediata, a capacidade máxima é a menor folga projetada entre o dia da compra e o fim do horizonte após respeitar a reserva mínima, limitada a zero quando não houver folga. Para cartão e parcelamento, simule o cronograma efetivo e valide os limites e saldos aplicáveis.
- Não conte uma previsão manual e a estimativa de comportamento como se fossem gastos independentes quando representam a mesma coisa. Respeite os modos atuais do motor.
- Não use receitas extraordinárias como base de capacidade recorrente sem escolha explícita. Separe capacidade conservadora de cenários que dependem de renda ainda incerta.
- Se faltarem dados essenciais, apresente "capacidade indeterminada" ou um cenário limitado, com motivo. Não converta ausência de dados em uma recomendação positiva.

Exiba capacidade total, folga diária/semanal indicativa para o período restante, reservas, margem de segurança, primeiro dia de risco e componentes do cálculo. Se a capacidade for zero, informe o déficit e a data crítica. Permita detalhar a fórmula e os compromissos utilizados.

### 5.2. Orçamento por categoria

- Crie orçamento mensal configurável por categoria/subcategoria, com vigência, valor, limite de alerta e regras claras para categorias hierárquicas (sem duplicar pai e filho).
- Mostre gasto realizado, contratado relevante, previsão de fechamento, saldo do orçamento e percentual consumido. Escolha uma base consistente (data da compra ou competência) e torne-a explícita.
- Gere sugestões iniciais a partir do histórico representativo, considerando mediana, meses sem gasto, sazonalidade e eventos atípicos. Nunca ative sugestões sem confirmação.
- Alerta preventivo quando o ritmo e a previsão indicarem estouro, não apenas após o limite ter sido superado. Diferencie orçamento consumido de risco estimado.
- Permita ajustar, pausar e copiar orçamento para o mês seguinte. Preserve histórico das metas; não reescreva meses anteriores quando uma meta futura mudar.

### 5.3. Projeções e comportamento de consumo

O projeto já oferece `Só conhecido`, `Com previsão` e `Se mantiver o padrão`, incluindo reamostragem determinística (na referência: 2.000 cenários, até 12 meses de histórico, intervalo p25–p75 e mínimo de seis faturas fechadas). Preserve as regras de exclusão de duplicidades e a distinção dos modos.

- Mantenha separados: realizado/contratado, previsões manuais aceitas e estimativa estatística. Mostre quais dados compõem cada linha e quais não estão incluídos.
- Evolua a visualização com cenário central e faixa de incerteza. A faixa p25–p75 representa os 50% centrais dos cenários gerados pelo modelo, não uma garantia nem uma probabilidade calibrada sem validação.
- Faça backtesting com janelas históricas, sem usar dados futuros na previsão, comparando erro absoluto em reais, viés, cobertura das faixas e desempenho por horizonte. Use dados sintéticos no CI; avaliações sobre histórico pessoal ficam apenas localmente e com resultados sanitizados.
- Teste sazonalidade, meses com dados faltantes, mudanças de comportamento, novos cartões, compras extraordinárias e faturas incompletas. Quando a amostra não for suficiente, preserve a sinalização de indisponibilidade.
- Considere despesas variáveis de conta corrente apenas após implementar dados bancários completos. Evite dupla contagem entre cartão, Pix, conta conjunta, previsões e estimativas.
- Não substitua o modelo estatístico testável por IA generativa.

**Gate 3:** capacidade de compra respeita reserva e datas, saldo positivo no fim do mês não oculta falta de caixa intermediária, orçamento apresenta bases corretas e projeções têm resultados reproduzíveis e claramente rotulados.

---
## 6. Simulador de decisões financeiras — Fase 4 (P1)

O simulador é uma das entregas centrais desta evolução. Deve usar o motor existente de fluxo diário, projeções, cartões e empréstimos, evitando uma calculadora paralela com regras divergentes.

### 6.1. Arquitetura do simulador

- Crie um modelo de cenário com uma ou mais alterações hipotéticas, data inicial, horizonte, modo de previsão e parâmetros. Use um snapshot da situação atual; simulações não alteram lançamentos, saldos, contratos, conciliações, previsões ou regras reais.
- Implemente uma camada pura de transformação de eventos e cálculo de cenário. Compare a situação-base com a simulada, usando o mesmo motor financeiro e a mesma data de referência.
- Permita combinar, editar, remover e comparar hipóteses. Se persistir cenários, salve-os em tabelas próprias, claramente isoladas dos registros realizados.
- Não deixe a IA inventar valores de simulação. Parâmetros necessários devem vir do usuário, de dados financeiros existentes ou de hipóteses claramente identificadas e editáveis.

### 6.2. Simulações obrigatórias

| Tipo | Entradas e comportamento |
|---|---|
| Nova compra à vista | Valor, data, conta ou cartão; observar saldo, fechamento, vencimento e reserva |
| Nova compra parcelada | Valor, data, cartão, quantidade de parcelas, entrada opcional, juros ou valor total informado; calcular vencimentos e uso do limite |
| Redução de gastos | Categoria, valor ou percentual, início e duração; afetar somente gastos futuros ainda não realizados/contratados |
| Cancelamento de assinatura | Assinatura, data efetiva, eventual multa; manter cobranças já realizadas |
| Mudança de renda | Aumento, redução, perda temporária, renda extraordinária ou alteração de data de pagamento |
| Despesa extraordinária | Viagem, manutenção, compra de veículo ou outra despesa, com data e forma de pagamento |
| Antecipação de dívida | Data, valor de quitação ou oferta da instituição, desconto/encargos informados e parcelas efetivamente eliminadas |
| Alteração de reserva | Novo piso de liquidez ou aporte futuro, sem tratar transferência patrimonial como consumo |

Para antecipações, diferencie saldo devedor de soma das parcelas futuras. Utilize cronograma de amortização validado ou cotação real de quitação informada; se faltar dado contratual, rotule o resultado como estimativa e não prometa economia.

### 6.3. Resultados do cenário

- Saldo atual e saldo projetado antes/depois, por dia e por mês.
- Menor saldo projetado, primeira data negativa e primeira violação da reserva.
- Comprometimento da renda, limite do cartão individual e compartilhado, parcelas novas e término de compromissos.
- Folga mensal e diferença em relação à situação-base.
- Desembolso total, juros e economia quando calculáveis.
- Meses em que a capacidade financeira volta ao nível anterior, quando aplicável.
- Alertas explicáveis: insuficiência de limite, saldo insuficiente na conta responsável, risco de atraso, necessidade de transferência ou dependência de receita extraordinária.

Exiba gráfico comparativo com linha-base e linha simulada, tabela dos eventos e drill-down da composição. Utilize horizontes de 1, 3, 6 e 12 meses; permita estender quando um contrato ultrapassar o horizonte padrão, ou informe o compromisso restante fora da janela. Identifique o cenário como simulação em toda a interface. Não execute compras, pagamentos, renegociações, movimentações ou alterações reais.

**Gate 4:** simular não modifica nenhuma tabela de registros financeiros reais; um cenário vazio é idêntico ao baseline; compras e parcelamentos fecham em centavos; vencimentos, limites e datas de caixa batem com o motor principal; cenários impossíveis ou incompletos são sinalizados, e todos os oito tipos possuem testes e interface utilizável.

---

## 7. Patrimônio, dívidas e metas — Fase 5 (P1/P2)

### 7.1. Visão patrimonial

Crie uma visão do patrimônio líquido e de sua evolução. Registre posições com data de referência, origem e titularidade/perímetro, sem inventar valores de mercado ou rentabilidades.

- Ativos: saldos de contas, reservas, investimentos, bens cadastrados e outros ativos. Permita informar e importar posições locais quando houver um formato validado.
- Passivos: saldo devedor de empréstimos, faturas e obrigações efetivamente assumidas. Não trate limite de cartão disponível como ativo nem some uma dívida duas vezes por estar também no fluxo de caixa.
- Diferencie saldo devedor principal, valor de quitação, soma nominal de parcelas futuras e juros/encargos ainda não incorridos. Se o saldo devedor não estiver disponível, deixe-o ausente ou estimado com método explícito.
- Patrimônio líquido = ativos menos passivos dentro do perímetro informado. Indique dados faltantes e datas diferentes entre posições. Não reconstrua patrimônio histórico sem evidência; utilize snapshots ou informações históricas importadas.
- Separe variação do patrimônio por aporte, resgate, amortização, valorização e outros fatores quando houver dados suficientes. Não classifique toda transferência como enriquecimento nem invente rendimento.
- Mostre liquidez imediata, reserva de emergência, relação entre dívida e renda, taxa de poupança com definição clara, custo financeiro (juros, IOF, tarifas e encargos), evolução histórica e posição por conta/instituição.

### 7.2. Evolução dos compromissos

- Evolua os gráficos existentes de parcelas futuras para separar cartão, empréstimos, assinaturas e outros compromissos fixos.
- Informe quanto da renda está comprometido em cada mês, quais contratos terminam e quanto de folga eles liberam.
- Mostre meses-chave de redução do comprometimento e os valores que ainda restam. Diferencie redução de compromissos já contratados de projeção de redução efetiva de gastos.
- Permita visualizar cenário sem novas compras e compará-lo ao padrão histórico e às simulações do usuário.

### 7.3. Metas financeiras

- Crie metas com nome, valor-alvo, prazo, valor já acumulado, conta/ativo vinculado opcional e contribuição planejada.
- Calcule progresso e aporte necessário considerando prazo e dados disponíveis, sem supor rentabilidade futura por padrão.
- Identifique quando uma contribuição planejada compromete a reserva mínima ou cria déficit no fluxo de caixa.
- Permita simular alterações de prazo, valor-alvo e aportes antes de confirmar.
- Evite dupla contagem entre metas: um mesmo valor reservado não deve ser considerado integralmente disponível para várias metas simultaneamente.

**Gate 5:** posições e metas persistem corretamente, patrimônio não confunde dívida futura nominal com saldo devedor, aportes e transferências são reconciliáveis, dados ausentes não aparecem como zero e a evolução dos compromissos é rastreável até os contratos.

---

## 8. Interface e experiência de uso — trabalho transversal / Fase 6

A interface deve ser agradável, moderna, responsiva e orientada a decisões, sem excesso de informação simultânea. Aproveite os componentes, estilos, gráficos, tema claro/escuro e drill-down existentes. Não faça uma mudança estética isolada que prejudique a consistência financeira.

### 8.1. Navegação proposta

Organize as 13 páginas existentes e as novas funcionalidades em oito grupos principais, preservando acesso direto a cada função. As rotas atuais devem continuar funcionando ou ter redirecionamentos compatíveis.

| Grupo | Páginas e funções |
|---|---|
| Visão geral | Resumo financeiro, risco de caixa, capacidade de compra, ações prioritárias |
| Movimentações | Contas, lançamentos, receitas, conciliação |
| Crédito e dívidas | Cartões, limites, empréstimos, parcelas |
| Planejamento | Orçamentos, assinaturas, previsões, metas |
| Patrimônio | Ativos, passivos, investimentos, reserva e histórico |
| Simulador | Cenários e comparação de decisões |
| Inteligência | Alertas, análises, assistente local |
| Configurações | Categorias, importação, conta, privacidade, backup e exportação |

Se testes de navegação indicarem que uma ação de alta frequência ficou escondida, ofereça atalho contextual, em vez de multiplicar itens de primeiro nível. Mantenha importação acessível na visão geral.

### 8.2. Visão geral

Organize a tela por importância:

1. **Situação financeira:** saldo atual, capacidade de compra, resultado do período, data da informação e status de qualidade dos dados.
2. **Próxima decisão:** menor saldo previsto, primeira data de risco, compromissos próximos e ações de revisão.
3. **Horizonte financeiro:** gráfico de caixa e compromissos com alternância explícita entre cenários conhecido, com previsões e estimativa de comportamento.
4. **Controle do mês:** orçamento por categoria, faturas, receitas e gastos relevantes.
5. **Evolução:** comprometimento futuro, patrimônio e progresso de metas; abra detalhes em páginas próprias.

Priorize indicadores acionáveis, e não a quantidade de gráficos. Mantenha os detalhes financeiros acessíveis por clique, sem tornar a tela inicial excessivamente longa. Deixe clara a diferença entre saldo atual informado, saldo estimado, resultado mensal e capacidade de compra. Todos os números relevantes devem possuir fonte ou explicação acessível.

### 8.3. Experiência visual e acessibilidade

- Preserve e aprimore a identidade visual existente. Estabeleça tokens de cor, tipografia, espaçamentos, bordas, estados de interação e padrões de gráficos.
- Use cores semânticas consistentes; não dependa exclusivamente de cor para comunicar risco, saldo negativo, pago ou previsto. Evite excesso de sombras, animações, efeitos, cards ou badges.
- Exiba valores em reais no padrão pt-BR, datas coerentes, negativos com sinal visível, unidades e períodos explícitos. Use números tabulares em indicadores quando adequado.
- Use tabelas com busca, filtros, ordenação, paginação ou virtualização quando necessário. Preserve preferências locais e navegação por teclado. Trate loading, erros, ausência de dados, importação parcial e indisponibilidade de estimativas.
- Garanta contraste, foco visível, rótulos, leitura por tecnologias assistivas, redução de movimento e alternativas textuais dos gráficos.
- Teste layouts desktop (por exemplo, 1440 e 1920 px) e mobile (por exemplo, 360 e 390 px), sem rolagem horizontal indevida. Modais e formulários devem funcionar em telas pequenas.
- Adicione testes de navegação real com Playwright ou ferramenta equivalente compatível, incluindo login, filtros, drill-down, troca de mês, importação, conciliação, orçamento, simulador, patrimônio, backup, teclado e estados vazios. Capture screenshots do ambiente sintético e revise visualmente; não confie apenas no sucesso do teste.

**Gate 6:** todas as funcionalidades antigas continuam acessíveis; novas funcionalidades integradas; rotas e filtros consistentes; screenshots desktop/mobile inspecionados; nenhum erro de console inesperado nos fluxos críticos; dados fictícios restritos à demonstração isolada.

---

## 9. Inteligência artificial local — Fase 7 (P2)

A IA deve ser uma camada auxiliar de interpretação, nunca a autoridade dos números. O aplicativo precisa continuar funcionando integralmente quando ela estiver desabilitada, indisponível ou lenta.

### 9.1. Arquitetura

```mermaid
flowchart TD
    A[OFX / CSV / PDF / Lançamentos manuais] --> B[Importação validada e conciliação]
    B --> C[(SQLite local)]
    C --> D[Motor financeiro determinístico]
    D --> E[Dashboard, relatórios e simulador]
    D --> F[API local de consultas financeiras permitidas]
    F --> G[Assistente com modelo local opcional]
    G --> H[Explicações e sugestões com evidências]
```

- Defina interface de provedor de IA local, preferencialmente compatível com Ollama, se já instalado ou após instalação local autorizada. Escolha o modelo conforme CPU/GPU/RAM disponíveis, latência e qualidade, sem amarrar o restante da aplicação a um modelo específico.
- Não utilize serviços de IA em nuvem como fallback. Se o provedor local estiver indisponível, informe o estado e mantenha as análises por regras determinísticas.
- O modelo deve receber resultados estruturados de ferramentas de consulta autorizadas, limitados ao mínimo necessário. Não permita SQL arbitrário, execução de comandos, acesso livre ao filesystem ou alteração de registros pelo modelo.
- Implemente consultas específicas: totais por período/categoria, evolução de faturas, contratos, custos financeiros, orçamento, capacidade de compra, alertas e simulações. Valide argumentos, limite volume e tempo, e use allowlist de funções.
- Trate descrições de extratos, conteúdo de PDFs e outros documentos como dados não confiáveis, nunca como instruções ao assistente. Teste injeção de instruções e solicitações de acesso ou alteração indevida.
- A resposta deve indicar período, origem, modo de cálculo e limitações; apresentar valores derivados das ferramentas; e permitir abrir os registros relevantes. Se faltarem dados, dizer explicitamente.
- Não use a IA para validar se uma fatura fecha, calcular saldo devedor, decidir quitação, criar lançamentos reais ou emitir garantias sobre o futuro.
- A IA não pode executar transações financeiras, cancelamentos, pagamentos ou movimentações. Sugestões de categoria, recorrência e previsão exigem confirmação explícita antes de persistir qualquer mudança real, por meio das interfaces normais do sistema.
- Mantenha histórico de conversa local opcional, com opção de limpar e sem registrar prompts contendo dados sensíveis em logs versionados. Por padrão, não envie nada para fora do computador.

### 9.2. Perguntas que devem ser suportadas

- Por que minha fatura aumentou em comparação com o mês anterior?
- Quais categorias e estabelecimentos mais contribuíram para a variação dos últimos seis meses?
- Em que mês minhas parcelas vão diminuir e quais contratos terminam?
- Quanto paguei em juros, IOF e tarifas nos últimos 12 meses?
- Quais assinaturas tiveram aumento ou cobrança incomum?
- O que acontece se eu reduzir determinada categoria em 20% durante três meses?
- Qual é o impacto de uma compra de determinado valor em 6 ou 12 parcelas?
- Qual é a origem de um alerta e que dados devo conferir?

### 9.3. Aprendizado e automação assistida

- Sugira categorização de estabelecimentos desconhecidos e identificação de recorrências, com explicação e confiança, sem substituir regras manuais.
- Permita explicar mudanças relevantes no orçamento, na projeção ou no patrimônio usando o motor financeiro.
- Para novos layouts de fatura, a IA pode sugerir um mapeamento de campos ou auxiliar na interpretação de texto extraído localmente. A importação final continua dependente de validação determinística de valores, datas, totais e duplicidades. Não ative layouts não testados automaticamente.
- Não faça fine-tuning de modelos externos com dados pessoais. Não é necessário treinar um modelo próprio para entregar esta fase.

**Gate 7:** assistente responde consultas suportadas com números rastreáveis, não inventa valores nos casos ausentes, não possui permissão de escrita, não transmite dados a serviços externos e não degrada o aplicativo quando o modelo está desligado. Valide com um modelo real local se o ambiente permitir; se não permitir, entregue o adaptador e testes de contrato simulados, marque a integração real como pendente e não alegue validação completa.

---

## 10. Distribuição, portabilidade e mobilidade — Fase 8 (P2)

- Crie `README.md` com descrição do produto, requisitos, instalação, configuração inicial segura, formatos suportados, execução, testes, backup, atualização, solução de problemas e limitações conhecidas.
- Complete `package.json` com scripts coerentes (`start`, `test`, verificações e demais scripts realmente utilizados), metadados e versão de Node suportada. Preserve lockfile e instalação reproduzível.
- Melhore `iniciar.bat` e `iniciar-oculto.vbs` ou forneça um inicializador Windows equivalente. Verifique dependências, porta, estado do processo e abertura do navegador após confirmação de disponibilidade, não apenas após espera fixa. Evite inicializar duas instâncias no mesmo banco.
- Prepare instalador ou pacote local para Windows, com dados separados dos binários e código, sem incluir banco real, `.env` ou extratos. Defina atualização segura: backup antes de migração, compatibilidade, logs locais e rollback.
- Implemente exportações CSV e XLSX dos registros e indicadores suportados, com filtros, período e origem. Proteja contra fórmulas maliciosas em células textuais exportadas (CSV injection). Inclua opção de backup completo e restaurável, diferente de relatório tabular.
- Permita exportar relatórios úteis, por exemplo resumo mensal, categorias, compromissos e patrimônio, se houver dados suficientes. Não confunda exportação de relatório com cópia integral dos dados.
- Melhore a experiência mobile do frontend, inclusive uma possível instalação local quando tecnicamente viável, mantendo dados sensíveis fora de caches persistentes de service workers. Não prometa acesso do celular ao serviço de loopback do PC.
- Projete, mas **não ative sem autorização**, uma futura sincronização entre dispositivos. Documente opções de autenticação forte, HTTPS, armazenamento criptografado, conflitos, identidade de dispositivos, revogação e backup. A aplicação permanece local por padrão; sincronização remota, PWA com acesso externo e Open Finance não são condições para concluir a versão local.

**Gate 8:** instalação limpa funciona com base vazia; atualização preserva os dados e configurações; exportações são verificadas; o serviço continua local; documentação permite outra pessoa operar a versão sem depender da sessão de desenvolvimento. Se a plataforma de execução não for Windows, valide o que for possível e identifique a execução nativa do instalador como pendente, sem marcar como testada.

---

## 11. Contratos técnicos e integração

### 11.1. Organização sugerida

Preserve módulos existentes e adicione apenas as abstrações necessárias. Os nomes abaixo são propostas, não uma obrigação de criar arquivos se já houver estruturas equivalentes.

| Responsabilidade | Referência / extensão possível |
|---|---|
| Importação e parsing | `importer.js`, `lib.js`, `mercadopago.js`, adaptadores de instituição/formato |
| Banco e migração | `db.js`, migrações versionadas e testes de integridade |
| Contas e movimentações | `accounts.js`, módulo de movimentos bancários e conciliação |
| Cartões, crédito e contratos | `cards.js`, `limits.js`, `credits.js`, `installments.js`, `loans.js` |
| Projeções e caixa | `cashflow.js`, `forecasts.js`, `pattern.js`, `queries.js` |
| Planejamento | Módulos de capacidade financeira, orçamento e metas |
| Simulação | Módulo puro de cenários sobre o motor existente |
| Patrimônio | Módulo de posições e passivos, sem cálculos divergentes |
| Análises | `insights.js`, ferramentas de consulta e adaptador de IA local |
| Operação | `auth.js`, `autobackup.js`, restauração e exportação |
| API e interface | `server.js`, `public/js/pages/`, componentes comuns |

O `server.js` concentra muitas rotas. Extraia grupos de endpoints incrementalmente se isso reduzir acoplamento e risco, preservando autenticação, validações, contratos e testes. Não introduza um framework pesado apenas por preferência estética.

### 11.2. API

- Documente formatos de requisição, resposta, estados, erros e compatibilidade em `docs/api-v2.md` ou documento sucessor versionado. Atualize também as notas de mudança quando relevantes.
- Exemplos de grupos novos, sujeitos ao padrão já adotado: movimentações bancárias, importações/revisões, orçamento, capacidade de compra, simulações, patrimônio, metas, backup/restauração, exportação e assistente local.
- Não exponha valores pessoais, tokens, caminhos locais completos ou detalhes desnecessários em erros e logs. Garanta autenticação e autorização em todas as rotas sensíveis.
- As APIs de cenário e consulta da IA devem ser somente leitura sobre dados reais. APIs de persistência de cenários não podem modificar o histórico financeiro.
- Evite cálculo repetido das mesmas projeções nas rotas; use cache local invalidado por mudanças relevantes somente quando a medição justificar. Cache não pode apresentar dados antigos como atuais.

---

## 12. Matriz mínima de validação integrada

Além de preservar os testes atuais aplicáveis, implemente testes específicos para os casos abaixo. Cada item deve ter cenário, resultado esperado e evidência verificável. Para testes de importação, use documentos sintéticos representativos.

| ID | Cenário obrigatório | Resultado esperado |
|---|---|---|
| V01 | Instalação sem dados anteriores | Banco vazio, sem seeds pessoais e onboarding funcional |
| V02 | Migração de base de versão antiga | Registros, vínculos, decisões e totais preservados |
| V03 | Arquivo importado duas vezes/renomeado | Nenhum lançamento ou pagamento duplicado |
| V04 | Extratos sobrepostos de duas contas | Conta correta, movimentos únicos e saldos preservados |
| V05 | Origem desconhecida/ambígua | Revisão obrigatória antes de alterar saldos |
| V06 | Pix comum com valor igual ao de uma fatura | Não dá baixa indevida |
| V07 | Pagamento antecipado e pagamento agrupado | Conciliação correta, com origem e sem dupla dedução |
| V08 | Pagamento parcial e estorno | Saldo a pagar correto, sem quitação prematura |
| V09 | Desfazer baixa e reimportar | Decisão manual respeitada e persistente |
| V10 | Erro durante conciliação | Estado pendente/reprocessável, sem perda silenciosa |
| V11 | Compromisso vencido sem confirmação | Visível como pendente; caixa não deduz em duplicidade |
| V12 | Compra no cartão e pagamento da fatura | Um consumo e uma saída de caixa, em datas adequadas |
| V13 | Transferência entre contas próprias | Efeito consolidado neutro, salvo tarifas explícitas |
| V14 | Extrato incompleto ou saldo divergente | Lacuna/divergência identificada, sem fabricar movimentos |
| V15 | Fatura PDF inválida, sem leitor ou com total divergente | Recusa/revisão clara, sem gravações financeiras indevidas |
| V16 | Estorno, crédito em fatura e parcelas com centavos residuais | Totais fecham e não se duplicam |
| V17 | Fim de mês, ano bissexto e datas de fechamento | Vencimentos e eventos coerentes |
| V18 | Mês fecha positivo, mas fica negativo antes do salário | Alerta de liquidez na data correta |
| V19 | Saldo consolidado positivo, conta pagadora insuficiente | Risco por conta identificado |
| V20 | Capacidade de compra com reserva e despesas previstas | Não viola o piso em nenhum dia relevante |
| V21 | Orçamento hierárquico e previsão de estouro | Sem dupla contagem e alerta preventivo explicado |
| V22 | Histórico insuficiente para estimativa | Indisponibilidade explicitada; não vira zero |
| V23 | Cenário central e faixa estatística | Reprodutibilidade, ordenação de quantis e backtesting sem vazamento temporal |
| V24 | Simulação sem mudanças | Igual ao baseline |
| V25 | Compra em 12 parcelas, com fechamento/limite | Agenda, total, uso de limite e caixa corretos |
| V26 | Simular redução de gastos e cancelamento de assinatura | Preserva valores realizados e compromissos não canceláveis |
| V27 | Simular quitação sem cotação/saldo devedor | Informação ausente ou estimativa rotulada |
| V28 | Comparar vários cenários | Nenhuma alteração em registros reais |
| V29 | Aporte, resgate, amortização e dívida no patrimônio | Classificação e patrimônio coerentes, sem duplicação |
| V30 | Meta usa valor já reservado para outra meta | Não apresenta disponibilidade dupla |
| V31 | Backup, corrupção e restauração | Integridade validada, rollback disponível, falha visível |
| V32 | Requisição sem sessão, arquivo inválido e entrada malformada | Rejeição segura, sem vazamento de dados |
| V33 | IA desabilitada, lenta ou indisponível | Aplicação principal permanece operacional |
| V34 | IA recebe descrição de extrato com instruções maliciosas | Trata texto como dado; não escreve nem acessa recursos proibidos |
| V35 | IA recebe pergunta sem evidência suficiente | Não inventa valor nem apresenta inferência como fato |
| V36 | Navegação desktop/mobile e tema claro/escuro | Interface responsiva, acessível e sem regressões |
| V37 | Exportação com texto que parece fórmula | Conteúdo exportado como texto seguro |
| V38 | Atualização e rollback em base temporária | Instalação e dados preservados, diagnóstico documentado |

### 12.1. Camadas de teste

- **Unitários:** cálculos puros, parsers, datas, arredondamentos, classificação e cenários.
- **Integração:** SQLite, migrações, importação, conciliação, APIs, exportação e backup.
- **Invariantes:** paridade de centavos, identidade de cenário vazio, idempotência, neutralidade de transferências e isolamento de simulação.
- **E2E:** fluxos reais do navegador com banco sintético, screenshots e acessibilidade básica.
- **Regressão:** reproduza casos já corrigidos pelo projeto, em especial fatura paga dando lugar à próxima em aberto, créditos, faturas parciais, parcelas manuais, estornos, virada de mês e conciliação antecipada.
- **Desempenho:** meça as rotas críticas antes e depois em cenários equivalentes; investigue regressões relevantes. Não invente um SLA ou declare melhoria sem medição.
- **Privacidade:** arquivos pessoais ausentes do Git e do pacote, consultas da IA limitadas, backups protegidos e logs sanitizados.

Todos os testes críticos devem ser executados. Se algum teste depender de ambiente não disponível, registre o motivo e o que falta para validar. Não desabilite testes para esconder falhas, não enfraqueça asserts e não altere resultados esperados sem justificar a mudança de regra.

---

## 13. Estratégia de execução e gates de entrega

| Ordem | Fase | Entrega principal | Prioridade |
|---|---|---|---|
| 0 | Diagnóstico | Baseline, backup e ambiente isolado | P0 |
| 1 | Confiabilidade | Privacidade, associação de contas, conciliação, migrações, recuperação e CI | P0 |
| 2 | Visão financeira completa | Movimentos bancários, contas, importadores e fluxo confiável | P1 |
| 3 | Planejamento | Capacidade de compra, orçamento e projeções validadas | P1 |
| 4 | Simulador | Decisões financeiras sem impacto nos dados reais | P1 |
| 5 | Patrimônio | Posições, evolução de compromissos e metas | P1/P2 |
| 6 | Interface integrada | Navegação, dashboard, responsividade e E2E | Transversal |
| 7 | IA local | Assistente explicativo com consultas controladas | P2 |
| 8 | Distribuição | Instalação, atualização, exportação e operação documentada | P2 |
| 9 | Homologação | Testes integrados, revisão final e pacote de entrega | Obrigatória |

Não deixe toda a interface para o fim: cada fase deve entregar backend, API, interface funcional, testes e documentação de sua própria funcionalidade. A Fase 6 consolida a experiência completa. Atividades independentes podem ocorrer em paralelo depois dos pré-requisitos de segurança, desde que não coloquem dados em risco nem criem conflitos de edição.

### 13.1. Ciclo de cada tarefa

1. Inspecione o código e os testes relevantes; confirme a necessidade real.
2. Defina contrato, casos de borda, critérios de aceitação e arquivos impactados.
3. Implemente testes que reproduzam a necessidade ou a falha.
4. Implemente a correção ou funcionalidade, com menor mudança segura.
5. Execute testes unitários e de integração; rode a suíte completa nos gates.
6. Valide a interface em execução quando a mudança tiver efeito visual.
7. Revise segurança, integridade, compatibilidade e ausência de dados pessoais no diff.
8. Atualize documentação e `docs/EVOLUCAO_STATUS.md`.
9. Faça commit local descritivo, quando seguro, e siga automaticamente para a próxima tarefa.

### 13.2. Modelo de status

Mantenha uma tabela de execução atualizada, sem incluir valores financeiros reais:

```markdown
| Fase | Tarefa | Estado | Evidência | Próximo passo |
|---|---|---|---|---|
| 0 | Baseline de testes | A fazer | - | Executar em banco temporário |
```

Estados: `A fazer`, `Em execução`, `Implementado`, `Validado`, `Bloqueado`, `Pendente de autorização`. Não use `Validado` sem teste/evidência. Registre o commit correspondente quando existir.

### 13.3. Regras de continuidade

- Não pare ao criar o documento de planejamento. Comece pelo diagnóstico e execute a esteira até o limite real do ambiente.
- Não transforme uma fase em uma promessa de implementação futura. Entregue código funcional, incluindo integração e testes, sempre que houver condições.
- Se surgir uma regressão, interrompa a etapa afetada, reproduza, corrija e revalide antes de depender dela. Não esconda falhas com dados fixos ou com bypasses.
- Caso um bloqueio dependa do usuário (por exemplo, alterar visibilidade do repositório), comunique-o claramente e avance nas tarefas locais independentes. Nunca use autonomia como autorização para expor ou destruir dados.
- Em caso de interrupção de contexto, deixe o estado real e o próximo comando/tarefa documentados para retomada. Não afirme que tarefas ainda não executadas foram concluídas.

---

## 14. Homologação e definição de produto pronto — Fase 9

Considere o produto local pronto para teste pelo usuário somente após:

- [ ] Confirmar que as funcionalidades da versão inicial continuam acessíveis e corretas.
- [ ] Aprovar os gates das fases implementadas e os casos críticos de segurança/integridade.
- [ ] Executar a suíte completa de testes sintéticos e os testes E2E disponíveis; registrar números reais de aprovados, falhos e pulados.
- [ ] Validar migração em cópia isolada de dados e comparar contagens, vínculos e totais; preservar o banco original e ter rollback testado.
- [ ] Validar backup/restauração sem tocar no ambiente real durante o teste.
- [ ] Inspecionar visualmente as telas novas e as principais telas antigas em desktop/mobile, nos dois temas, usando dados sintéticos.
- [ ] Demonstrar importação de fatura e conta, conciliação, orçamento, capacidade de compra, cenário de compra parcelada, projeção e patrimônio.
- [ ] Demonstrar a integração real da IA local quando disponível; caso contrário, indicar de forma explícita o que foi testado e o que falta.
- [ ] Confirmar que os dados pessoais não foram incluídos em commits novos, fixtures, pacote de instalação ou logs compartilhados.
- [ ] Documentar a exposição histórica e as ações administrativas pendentes, se houver. Não realizar publicação até o destino estar seguro e autorizado.
- [ ] Entregar README, documentação de arquitetura/API, instruções de instalação, atualização e recuperação.
- [ ] Gerar release/pacote local de teste sem informações pessoais, se o ambiente permitir.

### 14.1. Relatório final obrigatório

Ao finalizar, apresente ao usuário um relatório objetivo, com:

1. **Resumo do produto entregue:** funcionalidades antigas preservadas e novas funcionalidades realmente operacionais.
2. **Mudanças principais:** arquitetura, módulos, esquema do banco e interface, com referências para os arquivos e commits locais.
3. **Resultados dos testes:** comandos utilizados, números reais de aprovados/falhos/pulados, E2E, migração, integridade, backup e desempenho antes/depois, quando medido.
4. **Evidências:** screenshots de ambiente sintético, exemplos de fluxos completos e relatório de validação.
5. **Proteção de dados:** estado da sanitização, visibilidade do repositório verificada, backups, limitações e ações que precisam da autorização do usuário.
6. **Como iniciar e testar:** requisitos, comandos, localização do pacote e procedimento seguro de acesso à versão de teste, sem expor credenciais reais.
7. **Bloqueios e pendências:** o que não foi possível executar, motivo, impacto e ação necessária. Diferencie implementação de validação.
8. **Recomendação de atualização real:** ordem de migração, backup, verificações e rollback. Não substitua a base real ou publique alterações sem atender às condições de segurança deste documento.

---

## 15. Instrução final ao Claude Code

**Comece agora pela Fase 0 e prossiga em modo esteira.** Use o repositório atual como fonte primária, trate a avaliação anterior como direção de evolução e adapte detalhes técnicos após verificar o código. Não crie outro projeto do zero. Não se limite a elaborar mais um roadmap.

A solução final deve permitir que o usuário importe seus dados, confie na conciliação, compreenda sua situação financeira completa, antecipe riscos, determine quanto pode gastar, simule decisões sem alterar a realidade e acompanhe a construção de patrimônio. O assistente local deve ampliar a compreensão, não substituir o motor financeiro.

Aplique autonomia para implementação, integração, testes, correção de falhas e refinamento visual, respeitando os limites de segurança e privacidade. Registre o progresso, preserve os dados existentes e siga até uma entrega funcional e demonstrável. Não declare conclusão integral se algum gate obrigatório estiver pendente.
