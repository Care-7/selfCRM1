import test from 'node:test';
import assert from 'node:assert/strict';
import type { Contact, ManualJournalEntry } from '../types';
import {
  extractLedgerAccountsFromEntries,
  resolvePreferredAccountCode,
  suggestAccountsForConcept,
  suggestNextLineAccount,
} from './journalAccountResolver';
import {
  buildAccountSearchOptions,
  filterAccountSearchOptions,
} from '../components/AccountSearchCombobox';

const SAMPLE_ENTRIES: ManualJournalEntry[] = [
  {
    id: 'e-1',
    date: '2026-01-15',
    entryDate: '2026-01-15',
    concept: 'DIFERENCIA NOMINA JESUS',
    source: 'imported',
    lines: [
      { accountCode: '4650000', accountName: 'Remuneraciones pendientes de pago (4650000)', debit: 420, credit: 0 },
      { accountCode: '5700000', accountName: 'Caja, euros (5700000)', debit: 0, credit: 420 },
    ],
  },
  {
    id: 'e-2',
    date: '2026-02-01',
    entryDate: '2026-02-01',
    concept: 'COBRO CLIENTE ALCALA',
    source: 'imported',
    lines: [
      { accountCode: '5720001', accountName: 'Banco Santander c/c (5720001)', debit: 1210, credit: 0 },
      { accountCode: '4300002', accountName: '4300002 - Comunidad Alcalá 42', debit: 0, credit: 1210 },
    ],
  },
  {
    id: 'e-3',
    date: '2026-02-05',
    entryDate: '2026-02-05',
    concept: 'COMISION TRANSFERENCIA',
    source: 'imported',
    lines: [
      { accountCode: '6690001', accountName: 'Comisiones bancarias (6690001)', debit: 3.5, credit: 0 },
      { accountCode: '5720001', accountName: 'Banco Santander c/c (5720001)', debit: 0, credit: 3.5 },
    ],
  },
  {
    id: 'e-4',
    date: '2026-02-28',
    entryDate: '2026-02-28',
    concept: 'PAGO SEG. SOC. FEBRERO',
    source: 'imported',
    lines: [
      { accountCode: '4760000', accountName: 'Organismos Seguridad Social acreedores (4760000)', debit: 850, credit: 0 },
      { accountCode: '5720001', accountName: 'Banco Santander c/c (5720001)', debit: 0, credit: 850 },
    ],
  },
];

const SAMPLE_CLIENTS: Contact[] = [
  {
    id: 'cli-1',
    kind: 'cliente',
    name: 'Comunidad Alcalá 42',
    nif: 'H28491023',
    accountCode: '4300002',
    email: 'admin@alcala42.es',
    address: 'Calle Alcalá 42',
    activity: 'Contabilidad Comunidades',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  },
];

const SAMPLE_SUPPLIERS: Contact[] = [
  {
    id: 'sup-1',
    kind: 'proveedor',
    name: 'Iberdrola Clientes SA',
    nif: 'A95075578',
    accountCode: '4100011',
    email: 'facturas@iberdrola.es',
    address: 'Bilbao',
    activity: 'General',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  },
];

test('resolvePreferredAccountCode returns most frequent company subaccount for prefix or falls back to prefix', () => {
  assert.equal(resolvePreferredAccountCode('572', SAMPLE_ENTRIES), '5720001');
  assert.equal(resolvePreferredAccountCode('570', SAMPLE_ENTRIES), '5700000');
  assert.equal(resolvePreferredAccountCode('465', SAMPLE_ENTRIES), '4650000');
  assert.equal(resolvePreferredAccountCode('476', SAMPLE_ENTRIES), '4760000');
  assert.equal(resolvePreferredAccountCode('628', SAMPLE_ENTRIES), '628');
});

test('AccountSearchCombobox filterAccountSearchOptions prioritizes real company subaccounts (4650000) above generic PGC 3-digit (465)', () => {
  const ledgerAccounts = extractLedgerAccountsFromEntries(SAMPLE_ENTRIES);
  const options = buildAccountSearchOptions({
    accounts: ledgerAccounts,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    includeStandardPgc: true,
  });

  // Searching "465" must return real subaccount 4650000 FIRST before generic PGC 465
  const res465 = filterAccountSearchOptions(options, '465');
  assert.ok(res465.length >= 2);
  assert.equal(res465[0].accountCode, '4650000');
  assert.equal(res465[0].badgeTone, 'ledger');
  assert.ok(res465.some((o) => o.accountCode === '465' && o.badgeTone === 'pgc'));

  // Searching "572" must return real subaccount 5720001 FIRST before generic PGC 572
  const res572 = filterAccountSearchOptions(options, '572');
  assert.equal(res572[0].accountCode, '5720001');
  assert.equal(res572[0].badgeTone, 'ledger');

  // Exact match on 4650000 returns 4650000 first
  const resExact = filterAccountSearchOptions(options, '4650000');
  assert.equal(resExact[0].accountCode, '4650000');
});

test('suggestAccountsForConcept resolves accounts from historical entries, contacts, and Spanish PGC rules', () => {
  // 1. Historical concept match
  const histNomina = suggestAccountsForConcept({
    concept: 'Diferencia nómina Jesús',
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.ok(histNomina);
  assert.equal(histNomina.source, 'history');
  assert.equal(histNomina.primaryAccount.accountCode, '4650000');
  assert.equal(histNomina.counterAccount.accountCode, '5700000');

  // 2. Supplier mention by name
  const supMatch = suggestAccountsForConcept({
    concept: 'Recibo luz Iberdrola Clientes SA',
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.ok(supMatch);
  assert.equal(supMatch.source, 'contact');
  assert.equal(supMatch.primaryAccount.accountCode, '4100011');
  assert.equal(supMatch.counterAccount.accountCode, '5720001');

  // 3. Client mention by NIF
  const cliMatch = suggestAccountsForConcept({
    concept: 'Transferencia recibida H28491023',
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.ok(cliMatch);
  assert.equal(cliMatch.source, 'contact');
  assert.equal(cliMatch.primaryAccount.accountCode, '5720001');
  assert.equal(cliMatch.counterAccount.accountCode, '4300002');

  // 4. PGC rule: gasolina / viaje -> 6290004 + 5700000
  const gasRule = suggestAccountsForConcept({
    concept: 'Gasolina viaje visita cliente',
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.ok(gasRule);
  assert.equal(gasRule.source, 'pgc_rule');
  assert.equal(gasRule.primaryAccount.accountCode, '6290004');
  assert.equal(gasRule.counterAccount.accountCode, '5700000');

  // 5. PGC rule: nómina en efectivo -> 4650000 + 5700000
  const nominaRule = suggestAccountsForConcept({
    concept: 'Anticipo nómina marzo en efectivo',
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.ok(nominaRule);
  assert.equal(nominaRule.primaryAccount.accountCode, '4650000');
  assert.equal(nominaRule.counterAccount.accountCode, '5700000');
});

test('suggestNextLineAccount proposes a coherent subaccount instead of leaving new lines blank', () => {
  const nextForExpense = suggestNextLineAccount({
    lines: [{ accountCode: '6290004', accountName: 'Viajes', debit: 100, credit: 0 }],
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.equal(nextForExpense.accountCode, '472');

  const nextForClient = suggestNextLineAccount({
    lines: [{ accountCode: '4300002', accountName: 'Cliente', debit: 0, credit: 500 }],
    existingEntries: SAMPLE_ENTRIES,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });
  assert.equal(nextForClient.accountCode, '5720001');
});
