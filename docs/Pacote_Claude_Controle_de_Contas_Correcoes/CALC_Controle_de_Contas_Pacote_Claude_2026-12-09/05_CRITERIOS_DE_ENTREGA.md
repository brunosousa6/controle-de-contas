# Check final de entrega para o Claude Code

Assinale cada item como [PASSA], [FALHA] ou [NÃO EXECUTADO] com evidencia real; não declare 'pronto' apenas com teste de sintaxe.

## Financeiro
- [ ] Pagamento antecipado integral quita obrigação sem apagar o gasto histórico.
- [ ] Pagamentos parciais acumulam sem tratar um pagamento de R$ 300 como quitacao de R$ 1.000.
- [ ] Fluxo diario respeita âncora bancaria (nunca debito 2x), data de cada pagamento e saldo residual no vencimento.
- [ ] Pagamento não e receita, estorno não e pagamento, crédito não e saldo bancario.
- [ ] PDF, OFX e CSV sao normalizados; mesma operação em dois arquivos não gera baixa duplicada; compras legitimas iguais continuam distintas.
- [ ] Fatura anterior, encargos, consumos e pagamentos explicam saldo oficial quando a fonte permitir.
- [ ] Faturas abertas, parcelas futuras, notas manuais e reversoes mantidas.
- [ ] `credits.js`, `invoicegap.js`, `/api/summary`, `/api/cashflow` e UI concordam em centavos.

## Técnico
- [ ] `npm test` ou comando oficial de suite pública funciona no checkout público sem testes privados.
- [ ] T01-T19 sintéticos: registrar aprovado/falho/não executado; nenhuma assertiva foi excluida apenas para forcar sucesso.
- [ ] Migração idempotente e retrocompatibilidade comprovadas em banco sintético; integridade SQLite verificada.
- [ ] Reprocessar um PDF após mudança do parser e importar os mesmos arquivos em ordem inversa não causa duplicatas.
- [ ] Nenhum dado pessoal, ZIP real, seed.local, token, senha, DB ou extrato foi incluido na branch ou enviado a agentes.
- [ ] Servidor escuta somente no loopback por padrão, sem dependencias remotas obrigatorias.
- [ ] Endpoint novo documentado; erros conservadores/ambiguidade possuem revisão ou aviso visivel.
- [ ] Branch de trabalho, commits pequenos, `git status` verificado, sem push inseguro e sem `reset --hard`/force-push.

## Resposta final obrigatoria (curta, factual)
1. SHA inicial e final; branch; commits produzidos.
2. Tabela de gates G0-G5 (estado e 1 evidencia cada).
3. Resultado dos testes públicos (número exato passa/falha/skips) e testes privados locais (apenas status, caso autorizados).
4. Migration: número antigo/novo, riscos e como fazer rollback/restauracao.
5. O que mudou na experiencia do usuario em 3-5 frases + como testar o adiantamento de R$ 300/1000 em dados sintéticos.
6. Pendencias reais e o que exige aprovacao do dono; não mascarar falhas.

**Condicao de parada:** se G1-G4 e testes obrigatórios concluirem, pode encerrar sem iniciar fases de IA/patrimonio/mobile. Se parte falhar, entregar o progresso verificavel e o motivo sem prometer resultado futuro.
