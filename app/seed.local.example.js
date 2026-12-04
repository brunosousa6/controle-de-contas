'use strict';
// EXEMPLO do formato de seed.local.js (semente pessoal, git-ignored). Todos os dados abaixo são FICTÍCIOS.
// Para usar: copie para seed.local.js e troque pelos seus dados. Sem seed.local.js o app começa vazio (sem cartões, limites, empréstimo, assinaturas).
// Os testes públicos rodam com ESTE arquivo (helpers.js aponta SEED_LOCAL para ele), então ele também serve de fixture. Cada chave é opcional.
module.exports = {
  // Cartões semeados (INSERT OR IGNORE por nome). match: palavras do nome do arquivo e/ou "acct:NNNN" (4 últimos dígitos do ACCTID do OFX), separadas por vírgula.
  cards: [
    { name: 'Nubank', issuer: 'Nubank', brand: '', last4: '', closing_day: 3, due_day: 10, color: '#820AD1', match: 'NUBANK' },
    { name: 'Ourocard Visa', issuer: 'Banco do Brasil', brand: 'Visa', last4: '1111', closing_day: 25, due_day: 6, color: '#1A1F71', match: 'acct:1111,VISA' },
    { name: 'Ourocard Elo', issuer: 'Banco do Brasil', brand: 'Elo', last4: '2222', closing_day: 27, due_day: 11, color: '#0B3B33', match: 'acct:2222,ELO' },
    { name: 'Ourocard Mastercard', issuer: 'Banco do Brasil', brand: 'Mastercard', last4: '3333', closing_day: 27, due_day: 11, color: '#B71C1C', match: 'acct:3333,MASTERCARD' },
    { name: 'Mercado Pago', issuer: 'Mercado Pago', brand: '', last4: '', closing_day: 8, due_day: 15, color: '#009EE3', match: 'MERCADO PAGO,MERCADOPAGO' },
  ],

  // Limites: um grupo compartilhado (members = nomes de cartões), um cartão avulso (nubank), um cartão extra e o uso externo (conta conjunta).
  limits: {
    group: { name: 'Banco Alfa', limit_value: 60000.0, used_reported: 12000.0, reported_at: '2026-12-02', members: ['Ourocard Visa', 'Ourocard Elo', 'Ourocard Mastercard'] },
    nubank: { name: 'Nubank', limit_value: 10000.0, used_reported: 900.0, reported_at: '2026-12-02' },
    santander: { name: 'Banco Beta Visa Gold', issuer: 'Banco Beta', brand: 'Visa', last4: '4444', limit_value: 20000.0, color: '#ec0000', match: 'acct:4444,BETA', note: 'Uso raro (fictício).' },
    external: { value: 5000.0, note: 'Cartão da conta conjunta', ref: 12000.0 },
    mastercardName: 'Ourocard Mastercard', mastercardNote: 'Fechamento ainda é suposição (fictício).',
  },

  // Empréstimo/financiamento com débito em conta (uma parcela fixa; paid_count = parcelas já pagas).
  loan: {
    name: 'Financiamento do carro', lender: 'Financeira Exemplo', purpose: 'Compra de carro', category: 'Financiamento do carro',
    principal: 20000.0, released: 19999.6, iof: 0.4, monthly_rate: 1.8, annual_rate: 23.87, cet_year: 24.5, installment: 950.0, total_n: 24,
    first_due: '2026-08-10', due_day: 10, contract_total: 22800.15, paid_count: 4, note: 'Contrato fictício.',
  },

  // rules (opcional): lista COMPLETA [padrão, categoria] que substitui as regras padrão genéricas de lib.js (SEED_RULES).
  // rules: [['PADARIA DO ZE', 'Padaria/café'], ['MERCADO BOM', 'Supermercado']],

  // Compra "em processamento" (print do app do banco) criada uma vez no cartão `card`.
  pending: {
    card: 'Ourocard Elo', uid: 'manual|pending|exemplo-2026-12-01', date: '2026-12-01', charge_date: '2027-01-11', month: '2027-01', due_date: '2027-01-11',
    descr: 'EC*LOJAEXEMPLO', amount: 12.5, note: 'Em processamento (exemplo fictício); some quando a compra real chegar no OFX',
  },

  // Parcelas lançadas a partir de um print (imagem não é lida). items[].date = data da compra; importDate = data provisória de importação (migração v3->v4 troca por `date`).
  print: {
    card: 'Mercado Pago', descr: 'MERCADO LIVRE', total: 12, month: '2026-12', due_date: '2026-12-15', uidPrefix: 'manual|print2|',
    note: 'Print de exemplo (fictício)',
    items: [{ amount: 100.0, n: 3, date: '2026-09-20' }, { amount: 50.0, n: 9, date: '2026-07-10' }],
    importDate: '2026-12-02',
  },

  // Assinaturas mensais ativas. [nome, marca (logo), match (texto do lançamento; "A|B" = qualquer), cartão, valor, dia, início AAAA-MM, categoria]
  recurrences: {
    cards: ['Ourocard Elo', 'Ourocard Visa'], note: 'Confirmada pelo usuário (exemplo)',
    items: [
      ['Streaming Exemplo', 'netflix', 'NETFLIX', 'Ourocard Elo', 40, 12, '2026-12', 'Assinaturas'],
      ['Nuvem Exemplo', 'google', 'GOOGLE GOOGLE', 'Ourocard Elo', 20, 2, '2026-12', 'Assinaturas'],
      ['Seguro Exemplo', '', 'SEGURO EXEMPLO', 'Ourocard Visa', 100, 8, '2026-12', 'Seguros'],
      ['Academia Exemplo (Fulano)', 'wellhub', 'WELLHUB FULANO', 'Ourocard Visa', 150, 10, '2027-01', 'Academia'],
    ],
  },

  // Padrões de configuração (settings) usados quando a chave ainda não foi gravada. conj_total = repasse mensal da conta conjunta.
  defaults: { conj_total: 3000 },
};
