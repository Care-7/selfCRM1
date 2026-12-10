import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';
import {
  AccountingPage,
  resolveManualEntryForEdit,
  resolveSourceDocumentForEntry,
  type AccountingSubView,
} from '../pages/AccountingPage';
import {
  ManualJournalModal,
  normalizeManualEntryDate,
  normalizeManualJournalEntryLines,
} from '../components/ManualJournalModal';
import { AiExpenseModal } from '../components/AiExpenseModal';
import { InvoiceEditorModal } from '../components/InvoiceEditorModal';
import { HistoricalImportModal } from '../components/HistoricalImportModal';
import { AccountingReportPdfModal } from '../components/ReportExportModals';
import {
  AccountSearchCombobox,
  buildAccountSearchOptions,
  filterAccountSearchOptions,
} from '../components/AccountSearchCombobox';
import { ClientDashboardView } from '../components/ClientDashboardView';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { generateAccountingSnapshot } from './pgcAccounting';

const MOCK_CLIENTS: Contact[] = [
  {
    id: 'cli-audit-1',
    kind: 'cliente',
    name: 'Comunidad Parque Norte',
    nif: 'H28491023',
    accountCode: '4300002',
    email: 'admin@parquenorte.es',
    address: 'Paseo de la Castellana 100',
    city: 'Madrid',
    activity: 'Contabilidad Comunidades',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  },
];

const MOCK_SUPPLIERS: Contact[] = [
  {
    id: 'sup-audit-1',
    kind: 'proveedor',
    name: 'Servicios Técnicos Iberia SL',
    nif: 'B99887762',
    accountCode: '4100010',
    email: 'facturacion@iberia-tec.es',
    address: 'Calle Velázquez 20',
    city: 'Madrid',
    activity: 'Contabilidad Comunidades',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  },
];

const MOCK_ISSUED: IssuedInvoice[] = [
  {
    id: 'inv-audit-1',
    number: 'CC-2026-0001',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-audit-1',
    clientName: 'Comunidad Parque Norte',
    clientNif: 'H28491023',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-03-15',
    dueDate: '2026-04-15',
    lines: [{ id: 'l1', description: 'Honorarios contables', quantity: 1, unitPrice: 1000 }],
    ivaRate: 21,
    irpfRate: 0,
    taxBase: 1000,
    vatTotal: 210,
    irpfTotal: 0,
    totalAmount: 1210,
    status: 'Cobrada',
    veriFactuLocked: false,
  },
];

const MOCK_RECEIVED: ReceivedInvoice[] = [
  {
    id: 'exp-audit-1',
    number: 'ST-2026-044',
    supplierId: 'sup-audit-1',
    supplierName: 'Servicios Técnicos Iberia SL',
    supplierNif: 'B99887762',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-03-20',
    accountingDate: '2026-03-20',
    concept: 'Mantenimiento servidores',
    pgcAccountCode: '622',
    pgcAccountName: 'Reparaciones y conservación',
    baseAmount: 400,
    ivaRate: 21,
    paymentStatus: 'paid',
    deductible: true,
    deductibleVatPct: 100,
    deductibleExpensePct: 100,
    status: 'Contabilizada',
  },
];

const MOCK_MANUAL: ManualJournalEntry[] = [
  {
    id: 'man-audit-1',
    organizationId: 'org-1',
    entryDate: '2026-04-02',
    date: '2026-04-02',
    documentNumber: 'NOM-2026-04',
    concept: 'Nómina y seguros sociales Abril',
    source: 'manual',
    sourceType: 'manual',
    lines: [
      { accountCode: '640', accountName: 'Sueldos y salarios', debit: 2000, credit: 0, debe: 2000, haber: 0 },
      { accountCode: '572', accountName: 'Bancos e instituciones de crédito', debit: 0, credit: 2000, debe: 0, haber: 2000 },
    ],
    totalDebit: 2000,
    totalCredit: 2000,
  },
];

test('resolveManualEntryForEdit resolves from manualEntries, strips man- prefix, and falls back to snapshot safely', () => {
  const snapshot = generateAccountingSnapshot({
    issuedInvoices: MOCK_ISSUED,
    receivedInvoices: MOCK_RECEIVED,
    manualEntries: MOCK_MANUAL,
    clients: MOCK_CLIENTS,
    suppliers: MOCK_SUPPLIERS,
    year: 2026,
  });

  // 1. Direct match from manualEntries
  const direct = resolveManualEntryForEdit('man-audit-1', MOCK_MANUAL, snapshot.journalEntries);
  assert.ok(direct);
  assert.equal(direct.id, 'man-audit-1');
  assert.equal(direct.entryDate, '2026-04-02');
  assert.equal(direct.lines.length, 2);
  assert.equal(direct.lines[0].debit, 2000);

  // 2. Fallback when manualEntries state does not contain the entry but snapshot does
  const fromSnap = resolveManualEntryForEdit('man-audit-1', [], snapshot.journalEntries);
  assert.ok(fromSnap);
  assert.equal(fromSnap.concept, 'Nómina y seguros sociales Abril');
  assert.equal(fromSnap.lines.length, 2);
  assert.equal(fromSnap.lines[1].credit, 2000);

  // 3. Defensive line & date normalization on malformed / stringified / numeric data
  const normalizedLines = normalizeManualJournalEntryLines(
    JSON.stringify([{ accountCode: 572, accountName: null, debit: '150.5', credit: 0 }])
  );
  assert.equal(normalizedLines.length, 2); // Padded to at least 2 lines
  assert.equal(normalizedLines[0].accountCode, '572');
  assert.equal(normalizedLines[0].debit, 150.5);
  assert.equal(normalizeManualEntryDate('invalid-date', '2026-05-01'), '2026-05-01');
  assert.equal(normalizeManualEntryDate('2026-05-15T10:00:00Z'), '2026-05-15');
});

test('resolveSourceDocumentForEntry resolves issued invoices and received expenses without confusing IDs', () => {
  const issuedMatch = resolveSourceDocumentForEntry('emitida', 'inv-audit-1', MOCK_ISSUED, MOCK_RECEIVED);
  assert.equal(issuedMatch?.kind, 'issued');
  assert.equal(issuedMatch?.record.number, 'CC-2026-0001');

  const cobroMatch = resolveSourceDocumentForEntry('cobro', 'inv-audit-1', MOCK_ISSUED, MOCK_RECEIVED);
  assert.equal(cobroMatch?.kind, 'issued');

  const receivedMatch = resolveSourceDocumentForEntry('recibida', 'exp-audit-1', MOCK_ISSUED, MOCK_RECEIVED);
  assert.equal(receivedMatch?.kind, 'received');
  assert.equal(receivedMatch?.record.number, 'ST-2026-044');

  const pagoMatch = resolveSourceDocumentForEntry('pago', 'exp-audit-1', MOCK_ISSUED, MOCK_RECEIVED);
  assert.equal(pagoMatch?.kind, 'received');

  // Mismatched type/ID returns null safely
  const wrongType = resolveSourceDocumentForEntry('recibida', 'inv-audit-1', MOCK_ISSUED, MOCK_RECEIVED);
  assert.equal(wrongType, null);
});

test('AccountingPage renders ALL 6 tabs with populated and empty datasets without crashing', () => {
  const tabs: AccountingSubView[] = ['balance', 'pyg', 'trial', 'mayor', 'diario', 'ratios'];

  for (const tab of tabs) {
    const htmlPopulated = renderToStaticMarkup(
      React.createElement(AccountingPage, {
        issuedInvoices: MOCK_ISSUED,
        receivedInvoices: MOCK_RECEIVED,
        manualEntries: MOCK_MANUAL,
        clients: MOCK_CLIENTS,
        suppliers: MOCK_SUPPLIERS,
        activities: [{ id: 'act-1', name: 'Contabilidad Comunidades' }],
        activityFilter: 'Todas las actividades',
        initialSubView: tab,
        onCreateManualEntry: async () => {},
        onUpdateManualEntry: async () => {},
        onDeleteManualEntry: async () => {},
        onEditIssuedInvoice: () => {},
        onEditReceivedInvoice: () => {},
        onOpenNewExpense: () => {},
        onOpenClientDashboard: () => {},
        onHistoricalImportIssued: async () => {},
      })
    );

    assert.ok(htmlPopulated.includes('Contabilidad'), `Tab ${tab} must render header`);
    assert.ok(htmlPopulated.includes('Nuevo Asiento'), `Tab ${tab} must render Nuevo Asiento`);
    assert.ok(htmlPopulated.includes('+ Gasto'), `Tab ${tab} must render + Gasto`);
    assert.ok(htmlPopulated.includes('Informe PDF'), `Tab ${tab} must render Informe PDF`);

    if (tab === 'diario') {
      assert.ok(htmlPopulated.includes('Editar'), 'Libro Diario must render Editar button for manual entries');
      assert.ok(htmlPopulated.includes('Editar factura origen'), 'Libro Diario must render Editar factura origen');
      assert.ok(htmlPopulated.includes('Editar gasto origen'), 'Libro Diario must render Editar gasto origen');
      assert.ok(htmlPopulated.includes('Ver ficha cliente'), 'Libro Diario must render Ver ficha cliente');
    }
    if (tab === 'mayor') {
      assert.ok(htmlPopulated.includes('Extracto Cronológico'), 'Libro Mayor must render extract header');
    }
    if (tab === 'trial') {
      assert.ok(htmlPopulated.includes('Ver ficha cliente'), 'Sumas y Saldos must render Ver ficha cliente');
    }

    // Also render completely empty dataset
    const htmlEmpty = renderToStaticMarkup(
      React.createElement(AccountingPage, {
        issuedInvoices: [],
        receivedInvoices: [],
        manualEntries: [],
        clients: [],
        suppliers: [],
        activityFilter: 'Todas las actividades',
        initialSubView: tab,
      })
    );
    assert.ok(htmlEmpty.includes('Contabilidad'), `Empty dataset on tab ${tab} must render cleanly`);
  }
});

test('ManualJournalModal renders cleanly in create and edit modes, even with partial or numeric-code entries', () => {
  const htmlClosed = renderToStaticMarkup(
    React.createElement(ManualJournalModal, {
      isOpen: false,
      onClose: () => {},
      onSave: async () => {},
    })
  );
  assert.equal(htmlClosed, '');

  const htmlEdit = renderToStaticMarkup(
    React.createElement(ManualJournalModal, {
      isOpen: true,
      initialEntry: MOCK_MANUAL[0],
      clients: MOCK_CLIENTS,
      suppliers: MOCK_SUPPLIERS,
      activities: [{ id: 'act-1', name: 'Contabilidad Comunidades' }],
      onClose: () => {},
      onSave: async () => {},
    })
  );
  assert.ok(htmlEdit.includes('Editar Asiento Contable'));
  assert.ok(htmlEdit.includes('Nómina y seguros sociales Abril'));
  assert.ok(htmlEdit.includes('Guardar cambios'));

  // Malformed entry (numeric accountCode, null name, single line) must NEVER throw
  const malformedEntry: any = {
    id: 'bad-1',
    date: null,
    concept: null,
    lines: [{ accountCode: 572, accountName: null, debit: 100, credit: 0 }],
  };
  const htmlMalformed = renderToStaticMarkup(
    React.createElement(ManualJournalModal, {
      isOpen: true,
      initialEntry: malformedEntry,
      clients: undefined as any,
      suppliers: undefined as any,
      onClose: () => {},
      onSave: async () => {},
    })
  );
  assert.ok(htmlMalformed.includes('Editar Asiento Contable'));
});

test('AiExpenseModal renders cleanly in closed, new-expense, and edit-expense modes without hook ordering crashes', () => {
  // 1. Closed
  const htmlClosed = renderToStaticMarkup(
    React.createElement(AiExpenseModal, {
      isOpen: false,
      expense: null,
      suppliers: MOCK_SUPPLIERS,
      onClose: () => {},
      onSaveExpense: async () => {},
    })
  );
  assert.equal(htmlClosed, '');

  // 2. Open for new expense (clicking "+ Gasto")
  const htmlNew = renderToStaticMarkup(
    React.createElement(AiExpenseModal, {
      isOpen: true,
      expense: null,
      suppliers: MOCK_SUPPLIERS,
      allReceivedInvoices: MOCK_RECEIVED,
      onClose: () => {},
      onSaveExpense: async () => {},
    })
  );
  assert.ok(htmlNew.includes('Registrar Factura Recibida o Gasto'));

  // 3. Open for editing an existing expense (clicking "Gasto" / "Editar gasto origen")
  const htmlEdit = renderToStaticMarkup(
    React.createElement(AiExpenseModal, {
      isOpen: true,
      expense: MOCK_RECEIVED[0],
      suppliers: undefined as any,
      allReceivedInvoices: undefined as any,
      activities: undefined as any,
      onClose: () => {},
      onSaveExpense: async () => {},
    })
  );
  assert.ok(htmlEdit.includes('ST-2026-044'));
  assert.ok(htmlEdit.includes('Guardar cambios'));
});

test('InvoiceEditorModal, HistoricalImportModal, AccountingReportPdfModal, AccountSearchCombobox, and ClientDashboardView render cleanly', () => {
  // InvoiceEditorModal with empty/missing lines (migrated edge case)
  const htmlInv = renderToStaticMarkup(
    React.createElement(InvoiceEditorModal, {
      isOpen: true,
      invoice: { ...MOCK_ISSUED[0], lines: undefined as any },
      clients: MOCK_CLIENTS,
      allIssuedInvoices: MOCK_ISSUED,
      defaultActivity: 'Contabilidad Comunidades',
      veriFactuEnabled: false,
      onClose: () => {},
      onSaveInvoice: async () => {},
      onMarkPaid: async () => {},
    })
  );
  assert.ok(htmlInv.includes('CC-2026-0001'));

  // HistoricalImportModal
  const htmlImport = renderToStaticMarkup(
    React.createElement(HistoricalImportModal, {
      isOpen: true,
      clients: MOCK_CLIENTS,
      suppliers: MOCK_SUPPLIERS,
      existingIssuedInvoices: MOCK_ISSUED,
      existingReceivedInvoices: MOCK_RECEIVED,
      onClose: () => {},
      onImportIssuedInvoices: async () => {},
      onImportReceivedInvoices: async () => {},
      onImportJournalEntries: async () => {},
    })
  );
  assert.ok(htmlImport.includes('Importar'));

  // AccountingReportPdfModal
  const htmlPdfModal = renderToStaticMarkup(
    React.createElement(AccountingReportPdfModal, {
      isOpen: true,
      onClose: () => {},
      issuedInvoices: MOCK_ISSUED,
      receivedInvoices: MOCK_RECEIVED,
      manualEntries: MOCK_MANUAL,
      clients: MOCK_CLIENTS,
      suppliers: MOCK_SUPPLIERS,
      activityFilter: 'Todas las actividades',
      defaultYear: 2026,
      ledgerAccounts: [{ accountCode: '4300002', accountName: '4300002 - Comunidad Parque Norte', movementCount: 2 }],
    })
  );
  assert.ok(htmlPdfModal.includes('Informe PDF de Contabilidad'));

  // AccountSearchCombobox with numeric/null edge cases
  const opts = buildAccountSearchOptions({
    accounts: [{ accountCode: 572 as any, accountName: null as any }],
    clients: MOCK_CLIENTS,
    suppliers: MOCK_SUPPLIERS,
  });
  assert.ok(filterAccountSearchOptions(opts, '4300002').length >= 1);
  const htmlCombo = renderToStaticMarkup(
    React.createElement(AccountSearchCombobox, {
      value: 572 as any,
      selectedLabel: null as any,
      onChange: () => {},
      clients: MOCK_CLIENTS,
      suppliers: MOCK_SUPPLIERS,
    })
  );
  assert.ok(htmlCombo.includes('572'));

  // ClientDashboardView
  const htmlClient360 = renderToStaticMarkup(
    React.createElement(ClientDashboardView, {
      client: MOCK_CLIENTS[0],
      clients: MOCK_CLIENTS,
      suppliers: MOCK_SUPPLIERS,
      issuedInvoices: MOCK_ISSUED,
      receivedInvoices: MOCK_RECEIVED,
      manualEntries: MOCK_MANUAL,
      onBack: () => {},
      onEditClient: () => {},
      onCreateInvoiceForClient: () => {},
      onOpenInvoice: () => {},
    })
  );
  assert.ok(htmlClient360.includes('Comunidad Parque Norte'));
  assert.ok(htmlClient360.includes('Descargar Informe PDF del Cliente'));

  // ErrorBoundary renders children cleanly when no error
  const htmlBoundary = renderToStaticMarkup(
    <ErrorBoundary title="Error de prueba">
      <div>Contenido seguro</div>
    </ErrorBoundary>
  );
  assert.ok(htmlBoundary.includes('Contenido seguro'));
});
