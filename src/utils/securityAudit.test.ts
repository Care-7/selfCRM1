import test from 'node:test';
import assert from 'node:assert/strict';
import type { IssuedInvoice, ManualJournalEntry } from '../types';
import type { IssuedInvoiceRow } from '../types/database';
import { supabase } from '../lib/supabase';
import { generateAccountingSnapshot, generatePgcJournalEntries } from './pgcAccounting';
import { escapeCsvCell, generateIssuedBookCsv } from '../services/aeatBooksExportService';
import { calculateModel130, calculateModel303, calculateModel390 } from './aeatTaxModels';
import { calculateCashflowTaxForecast } from './cashflowForecast';
import { invoiceRowToIssuedInvoice } from '../services/invoiceMappers';
import { getIssuedInvoiceTotals } from './finance';
import { deleteClient } from '../services/clientsService';
import { deleteSupplier } from '../services/suppliersService';
import { mapDatabaseError } from '../services/databaseErrors';
import { deleteManualJournalEntry } from '../services/manualJournalService';
import { canDeleteIssuedInvoice } from '../services/issuedInvoicesService';
import {
  getNavigationStorageKey,
  readPersistedNavigationState,
  writePersistedNavigationState,
  clearPersistedNavigationState,
} from './navigationPersistence';
import { parseContaSolJournalCsv } from './historicalImport';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const CLI_ID = '22222222-2222-4222-8222-222222222222';
const SUP_ID = '33333333-3333-4333-8333-333333333333';
const ENTRY_ID = '44444444-4444-4444-8444-444444444444';

test('Borrador invoices are strictly excluded from PGC accounting, AEAT books, tax models (303/130/390), and cashflow forecast', () => {
  const invoices: IssuedInvoice[] = [
    {
      id: 'inv-emitted',
      number: 'CC-2026-0001',
      series: 'CC',
      documentType: 'normal',
      clientId: CLI_ID,
      clientName: 'Cliente Emitido SL',
      clientNif: 'B12345678',
      activity: 'General',
      issueDate: '2026-02-10',
      dueDate: '2026-03-10',
      lines: [{ id: 'l1', description: 'Servicio emitido', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 0,
      totalAmount: 1210,
      status: 'Pendiente',
      veriFactuLocked: true,
    },
    {
      id: 'inv-draft',
      number: 'CC-2026-0002',
      series: 'CC',
      documentType: 'normal',
      clientId: CLI_ID,
      clientName: 'Cliente Borrador SL',
      clientNif: 'B87654321',
      activity: 'General',
      issueDate: '2026-02-15',
      dueDate: '2026-03-15',
      lines: [{ id: 'l2', description: 'Servicio en borrador', quantity: 1, unitPrice: 5000 }],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 5000,
      vatTotal: 1050,
      irpfTotal: 0,
      totalAmount: 6050,
      status: 'Borrador',
      veriFactuLocked: false,
    },
  ];

  // 1. PGC Accounting
  const entries = generatePgcJournalEntries(invoices, []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].documentNumber, 'CC-2026-0001');

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: invoices,
    receivedInvoices: [],
    year: 2026,
  });
  assert.equal(snapshot.profitAndLoss.operatingRevenue, 1000);
  assert.equal(snapshot.journalEntries.some((e) => e.documentNumber === 'CC-2026-0002'), false);

  // 2. AEAT Issued Book CSV
  const csv = generateIssuedBookCsv(invoices, { year: 2026, period: '1T' });
  assert.ok(csv.includes('CC-2026-0001'));
  assert.equal(csv.includes('CC-2026-0002'), false);
  assert.equal(csv.includes('Cliente Borrador SL'), false);

  // 3. AEAT Models 303, 130, 390
  const m303 = calculateModel303({
    issuedInvoices: invoices,
    receivedInvoices: [],
    year: 2026,
    quarter: '1T',
  });
  assert.equal(m303.base21, 1000);
  assert.equal(m303.cuota21, 210);

  const m130 = calculateModel130({
    issuedInvoices: invoices,
    receivedInvoices: [],
    year: 2026,
    quarter: '1T',
    legalForm: 'autonomo',
  });
  assert.equal(m130.ingresosComputables, 1000);

  const m390 = calculateModel390({
    issuedInvoices: invoices,
    receivedInvoices: [],
    year: 2026,
  });
  assert.equal(m390.totalBaseDevengada, 1000);
  assert.equal(m390.totalCuotaDevengada, 210);

  // 4. Cashflow Tax Forecast
  const forecast = calculateCashflowTaxForecast({
    issuedInvoices: invoices,
    receivedInvoices: [],
    year: 2026,
    quarter: '1T',
    legalForm: 'autonomo',
  });
  assert.equal(forecast.vatCollected, 210);
  assert.equal(forecast.pendingReceivables + forecast.overdueReceivables, 1210);
});

test('invoiceRowToIssuedInvoice preserves 4% super-reduced VAT and getIssuedInvoiceTotals honors coherent persisted totals', () => {
  const row: IssuedInvoiceRow = {
    id: 'inv-iva4',
    organization_id: ORG_ID,
    activity_id: null,
    client_id: CLI_ID,
    document_type: 'normal',
    series: 'LIB-2026',
    sequence_number: 1,
    invoice_number: 'LIB-2026-0001',
    issue_date: '2026-04-01',
    due_date: '2026-05-01',
    paid_at: null,
    issuer_snapshot: { name: 'Editorial SL', tax_id: 'B11111111' },
    client_snapshot: { name: 'Librería Central', tax_id: 'B22222222' },
    lines: [
      {
        id: 'l1',
        description: 'Libros técnicos',
        quantity: 10,
        unit_price: 25,
        vat_rate: 4,
        irpf_rate: 0,
        tax_base: 250,
        vat_amount: 10,
        irpf_amount: 0,
        total: 260,
      },
    ],
    tax_base: 250,
    vat_total: 10,
    irpf_total: 0,
    total_amount: 260,
    payment_status: 'pending',
    payment_method: null,
    notes: null,
    verifactu_locked: true,
    verifactu_hash: null,
    verifactu_prev_hash: null,
    verifactu_timestamp: null,
    verifactu_qr_url: null,
    verifactu_status: 'not_applicable',
    rectified_invoice_id: null,
    rectification_reason: null,
    converted_from_id: null,
    is_migrated: false,
    created_at: '2026-04-01T10:00:00Z',
    updated_at: '2026-04-01T10:00:00Z',
  };

  const mapped = invoiceRowToIssuedInvoice(row);
  assert.equal(mapped.ivaRate, 4, 'Must preserve 4% VAT rate without degrading to 21%');

  const totals = getIssuedInvoiceTotals(mapped);
  assert.equal(totals.baseImponible, 250);
  assert.equal(totals.ivaAmount, 10);
  assert.equal(totals.total, 260);

  // Even when lines are empty (e.g., migrated invoice), coherent persisted totals are preserved
  const migratedWithoutLines: IssuedInvoice = { ...mapped, lines: [] };
  const persistedTotals = getIssuedInvoiceTotals(migratedWithoutLines);
  assert.equal(persistedTotals.baseImponible, 250);
  assert.equal(persistedTotals.ivaAmount, 10);
  assert.equal(persistedTotals.total, 260);
});

test('deleteClient and deleteSupplier block deletion when linked invoices/expenses exist and mapDatabaseError differentiates 23503', async () => {
  const originalFrom = supabase.from.bind(supabase);

  // Mock linked issued_invoices for client & linked received_invoices for supplier
  (supabase as any).from = (table: string) => ({
    select: () => ({
      eq: () => ({
        eq: () => ({
          limit: async () => ({
            data: table === 'issued_invoices' || table === 'received_invoices' ? [{ id: 'linked-1' }] : [],
            error: null,
          }),
        }),
      }),
    }),
  });

  try {
    await assert.rejects(
      () => deleteClient(CLI_ID, ORG_ID),
      /No se puede eliminar este cliente porque tiene facturas asociadas/
    );

    await assert.rejects(
      () => deleteSupplier(SUP_ID, ORG_ID),
      /No se puede eliminar este proveedor porque tiene gastos o facturas asociadas/
    );
  } finally {
    (supabase as any).from = originalFrom;
  }

  // mapDatabaseError differentiates delete reference conflict vs invalid FK on insert
  const deleteConflictMsg = mapDatabaseError(
    {
      code: '23503',
      message: 'update or delete on table "clients" violates foreign key constraint',
      details: 'Key (id)=(...) is still referenced from table "issued_invoices".',
    },
    'cliente'
  );
  assert.match(deleteConflictMsg, /tiene facturas asociadas/);
});

test('deleteManualJournalEntry enforces UUID validation and organization_id multi-tenant scoping', async () => {
  await assert.rejects(() => deleteManualJournalEntry('bad-id', ORG_ID), /Identificador de asiento/);
  await assert.rejects(() => deleteManualJournalEntry(ENTRY_ID, 'bad-org'), /Identificador de organización/);

  const originalFrom = supabase.from.bind(supabase);
  const eqCalls: Array<[string, string]> = [];

  (supabase as any).from = (table: string) => {
    assert.equal(table, 'manual_journal_entries');
    return {
      delete: () => {
        const chain: any = {
          eq: (col: string, val: string) => {
            eqCalls.push([col, val]);
            if (eqCalls.length >= 2) {
              return Promise.resolve({ error: null });
            }
            return chain;
          },
        };
        return chain;
      },
    };
  };

  try {
    await deleteManualJournalEntry(ENTRY_ID, ORG_ID);
    assert.deepEqual(eqCalls, [
      ['id', ENTRY_ID],
      ['organization_id', ORG_ID],
    ]);
  } finally {
    (supabase as any).from = originalFrom;
  }
});

test('escapeCsvCell neutralizes CSV Formula Injection while preserving pure negative numeric amounts', () => {
  assert.equal(escapeCsvCell('=CMD|\' /C calc\'!A0'), '"\'=CMD|\' /C calc\'!A0"');
  assert.equal(escapeCsvCell('+SUM(A1:A5)'), '"\'+SUM(A1:A5)"');
  assert.equal(escapeCsvCell('-2+3*cmd'), '"\'-2+3*cmd"');
  assert.equal(escapeCsvCell('@HYPERLINK("http://evil.com")'), '"\'@HYPERLINK(""http://evil.com"")"');
  assert.equal(escapeCsvCell('\t=1+1'), '"\'=1+1"');

  // Pure numeric strings (including negative Spanish formatted amounts) MUST remain unquoted numeric
  assert.equal(escapeCsvCell('-42,10'), '-42,10');
  assert.equal(escapeCsvCell('-1250.50'), '-1250.50');
  assert.equal(escapeCsvCell('1000,00'), '1000,00');
  assert.equal(escapeCsvCell('Cliente Normal SL'), 'Cliente Normal SL');
});

test('parseContaSolJournalCsv detects duplicate entries against existingEntries and reports duplicateWarnings', () => {
  const existingEntries: ManualJournalEntry[] = [
    {
      id: 'existing-1',
      organizationId: ORG_ID,
      date: '2026-01-15',
      entryDate: '2026-01-15',
      documentNumber: 'DOC-100',
      concept: 'Pago seguro oficina',
      source: 'manual',
      lines: [
        { accountCode: '625', accountName: 'Primas de seguros', debit: 300, credit: 0, debe: 300, haber: 0 },
        { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 300, debe: 0, haber: 300 },
      ],
      totalDebit: 300,
      totalCredit: 300,
    },
  ];

  const csv = [
    'ASIAPU;FECAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU',
    '1;15/01/2026;625;Pago seguro oficina;DOC-100;D;300,00',
    '1;15/01/2026;572;Pago seguro oficina;DOC-100;H;300,00',
    '2;20/01/2026;628;Factura luz enero;LUZ-01;D;120,00',
    '2;20/01/2026;572;Factura luz enero;LUZ-01;H;120,00',
  ].join('\n');

  const parsed = parseContaSolJournalCsv(csv, {
    omitCommercialAccounts: true,
    existingEntries,
  });

  assert.equal(parsed.summary.validEntries, 2);
  assert.equal(parsed.summary.duplicates, 1);
  assert.equal(parsed.duplicateWarnings.length, 1);
  assert.equal(parsed.duplicateWarnings[0].entryNumber, '1');
  assert.match(parsed.duplicateWarnings[0].reason, /DOC-100/);
});

test('navigationPersistence isolates state per organizationId and prevents cross-tenant bleed', () => {
  const store = new Map<string, string>();
  const mockStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };

  assert.equal(getNavigationStorageKey('org-a'), 'selfsme_navigation_state_v1_org-a');
  assert.equal(getNavigationStorageKey('org-b'), 'selfsme_navigation_state_v1_org-b');

  writePersistedNavigationState(
    {
      activeSection: 'contabilidad',
      accountingSubView: 'diario',
      invoicesTab: 'emitidas',
      selectedClientDashboardId: null,
      activityFilter: 'Todas las actividades',
      periodFilter: 'quarter',
    },
    { storage: mockStorage, organizationId: 'org-a', updateHash: () => {} }
  );

  // Org B must start fresh at 'inicio' instead of inheriting Org A's 'contabilidad'
  const orgBState = readPersistedNavigationState({
    storage: mockStorage,
    organizationId: 'org-b',
    hash: '',
  });
  assert.equal(orgBState.activeSection, 'inicio');

  // Clearing Org A must not affect Org B
  writePersistedNavigationState(
    {
      activeSection: 'facturas',
      accountingSubView: 'balance',
      invoicesTab: 'recibidas',
      selectedClientDashboardId: null,
      activityFilter: 'Todas las actividades',
      periodFilter: 'year',
    },
    { storage: mockStorage, organizationId: 'org-b', updateHash: () => {} }
  );
  clearPersistedNavigationState({ storage: mockStorage, organizationId: 'org-a', updateHash: () => {} });

  const orgAAfterClear = readPersistedNavigationState({
    storage: mockStorage,
    organizationId: 'org-a',
    hash: '',
  });
  const orgBAfterClear = readPersistedNavigationState({
    storage: mockStorage,
    organizationId: 'org-b',
    hash: '',
  });
  assert.equal(orgAAfterClear.activeSection, 'inicio');
  assert.equal(orgBAfterClear.activeSection, 'facturas');
  assert.equal(orgBAfterClear.invoicesTab, 'recibidas');
});

test('canDeleteIssuedInvoice irreversibly blocks deletion of stamped VeriFactu invoices even when veriFactuEnabled is false', () => {
  const stampedInvoice = {
    documentType: 'normal',
    veriFactuHash: 'A1B2C3D4E5F600112233445566778899AABBCCDDEEFF00112233445566778899',
    isMigrated: false,
  };

  const guardWhenOff = canDeleteIssuedInvoice(stampedInvoice, false);
  assert.equal(guardWhenOff.allowed, false);
  assert.ok(guardWhenOff.reason?.includes('SHA-256'));

  // Migrated historical invoices or unhashed invoices remain deletable when not stamped
  assert.equal(
    canDeleteIssuedInvoice({ ...stampedInvoice, isMigrated: true }, false).allowed,
    true
  );
  assert.equal(
    canDeleteIssuedInvoice({ documentType: 'normal', veriFactuHash: null, isMigrated: false }, false).allowed,
    true
  );
});
