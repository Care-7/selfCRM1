import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';
import App from '../App';
import { DashboardPage } from '../pages/DashboardPage';
import { LanguageProvider, normalizeAppLanguage } from '../context/LanguageContext';
import { TenantProvider } from '../context/TenantContext';
import { TRANSLATIONS, translateStatus } from '../i18n/translations';
import {
  AccountingPage,
  normalizeSearchQuery,
  resolveManualEntryForEdit,
  resolveSourceDocumentForEntry,
  type AccountingSubView,
} from '../pages/AccountingPage';
import { sortContactsList } from '../pages/ContactsPage';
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
import {
  ContactSearchCombobox,
  filterContactsByQuery,
  formatContactClosedDisplay,
} from '../components/ContactSearchCombobox';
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
      assert.ok(
        htmlPopulated.includes('Agrupar por cuenta PGC (3 dígitos)'),
        'Sumas y Saldos must render 3-digit PGC grouping toggle'
      );
      const htmlDetailedTrial = renderToStaticMarkup(
        React.createElement(AccountingPage, {
          issuedInvoices: MOCK_ISSUED,
          receivedInvoices: MOCK_RECEIVED,
          manualEntries: MOCK_MANUAL,
          clients: MOCK_CLIENTS,
          suppliers: MOCK_SUPPLIERS,
          activities: [{ id: 'act-1', name: 'Contabilidad Comunidades' }],
          activityFilter: 'Todas las actividades',
          initialSubView: 'trial',
          initialGroupByParent3: false,
          onOpenClientDashboard: () => {},
        })
      );
      assert.ok(
        htmlDetailedTrial.includes('Ver ficha cliente'),
        'Detailed Sumas y Saldos must render Ver ficha cliente for individual 430* subaccounts'
      );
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

test('ContactSearchCombobox filters contacts accent-insensitively across name, NIF, subaccount and activity', () => {
  const contacts: Contact[] = [
    ...MOCK_CLIENTS,
    {
      id: 'cli-cem-18',
      kind: 'cliente',
      name: 'Comunidad El Mirador 18',
      nif: 'H28111111',
      accountCode: '4300018',
      email: 'mirador18@ejemplo.es',
      address: 'Av. del Mirador 18',
      city: 'Madrid',
      activity: 'Gestión Fincas Especiales',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  // Accent-insensitive activity match
  assert.equal(filterContactsByQuery(contacts, 'gestion fincas').length, 1);
  assert.equal(filterContactsByQuery(contacts, 'gestion fincas')[0].id, 'cli-cem-18');

  // Subaccount match
  assert.equal(filterContactsByQuery(contacts, '4300018')[0].id, 'cli-cem-18');

  // NIF match
  assert.equal(filterContactsByQuery(contacts, 'h28111111')[0].id, 'cli-cem-18');

  // Closed display format
  assert.equal(
    formatContactClosedDisplay(contacts[1]),
    '[4300018] · Comunidad El Mirador 18 · H28111111'
  );

  // SSR render of ContactSearchCombobox with allowCustomOption
  const htmlCombobox = renderToStaticMarkup(
    React.createElement(ContactSearchCombobox, {
      id: 'test-combo',
      contacts,
      selectedId: 'cli-cem-18',
      onSelect: () => {},
      allowCustomOption: true,
      onSelectCustom: () => {},
    })
  );
  assert.ok(htmlCombobox.includes('role="combobox"'));
  assert.ok(htmlCombobox.includes('[4300018] · Comunidad El Mirador 18 · H28111111'));
});

/**
 * Lightweight in-memory DOM shim enabling genuine React 19 createRoot + act()
 * interactive testing in Node without external DOM packages.
 */
function createMiniDom() {
  const listenersByNode = new WeakMap<object, Map<string, Set<(...args: any[]) => void>>>();

  class MiniEvent {
    type: string;
    bubbles: boolean;
    cancelable: boolean;
    defaultPrevented = false;
    target: any = null;
    currentTarget: any = null;
    eventPhase = 0;
    key?: string;
    private _stopped = false;

    constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; key?: string } = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.key = init.key;
    }

    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this._stopped = true;
    }
    stopImmediatePropagation() {
      this._stopped = true;
    }
    get propagationStopped() {
      return this._stopped;
    }
    composedPath() {
      const path: any[] = [];
      let cur = this.target;
      while (cur) {
        path.push(cur);
        cur = cur.parentNode;
      }
      return path;
    }
  }

  class MiniNode {
    nodeType: number;
    nodeName: string;
    parentNode: any = null;
    childNodes: any[] = [];
    ownerDocument: any;

    constructor(nodeType: number, nodeName: string, ownerDocument: any) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] ?? null : null;
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }

    appendChild(child: any) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(child: any, ref: any) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      if (idx === -1) {
        this.childNodes.push(child);
      } else {
        this.childNodes.splice(idx, 0, child);
      }
      return child;
    }

    removeChild(child: any) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    contains(other: any): boolean {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    addEventListener(type: string, fn: any) {
      let map = listenersByNode.get(this);
      if (!map) {
        map = new Map();
        listenersByNode.set(this, map);
      }
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(fn);
    }

    removeEventListener(type: string, fn: any) {
      listenersByNode.get(this)?.get(type)?.delete(fn);
    }

    dispatchEvent(event: MiniEvent) {
      event.target = this;
      const path: any[] = [];
      let cur: any = this;
      while (cur) {
        path.push(cur);
        cur = cur.parentNode;
      }
      for (const node of path) {
        if (event.propagationStopped) break;
        event.currentTarget = node;
        const set = listenersByNode.get(node)?.get(event.type);
        if (set) {
          for (const fn of Array.from(set)) {
            fn.call(node, event);
            if (event.propagationStopped) break;
          }
        }
        if (!event.bubbles) break;
      }
      return !event.defaultPrevented;
    }
  }

  class MiniText extends MiniNode {
    private _data: string;
    constructor(data: string, ownerDocument: any) {
      super(3, '#text', ownerDocument);
      this._data = String(data);
    }
    get nodeValue() {
      return this._data;
    }
    set nodeValue(v: string) {
      this._data = String(v);
    }
    get data() {
      return this._data;
    }
    set data(v: string) {
      this._data = String(v);
    }
    get textContent() {
      return this._data;
    }
    set textContent(v: string) {
      this._data = String(v);
    }
  }

  class MiniElement extends MiniNode {
    tagName: string;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    private _value = '';
    private _checked = false;
    disabled = false;
    selected = false;
    defaultSelected = false;
    type = '';
    oninput: any = null;
    onchange: any = null;
    onclick: any = null;
    onmousedown: any = null;
    onkeydown: any = null;

    constructor(tagName: string, ownerDocument: any) {
      super(1, tagName.toUpperCase(), ownerDocument);
      this.tagName = tagName.toUpperCase();
    }

    get options() {
      return this.childNodes.filter(
        (n) => n.nodeType === 1 && n.tagName === 'OPTION'
      );
    }

    get id() {
      return this.attributes.get('id') ?? '';
    }
    set id(v: string) {
      this.attributes.set('id', String(v));
    }
    get className() {
      return this.attributes.get('class') ?? '';
    }
    set className(v: string) {
      this.attributes.set('class', String(v));
    }
    get value() {
      return this._value;
    }
    set value(v: string) {
      this._value = String(v ?? '');
    }
    get defaultValue() {
      return this._value;
    }
    set defaultValue(v: string) {
      this._value = String(v ?? '');
    }
    get checked() {
      return this._checked;
    }
    set checked(v: boolean) {
      this._checked = Boolean(v);
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent ?? '').join('');
    }
    set textContent(v: string) {
      this.childNodes = v ? [new MiniText(String(v), this.ownerDocument)] : [];
    }

    setAttribute(name: string, value: string) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'value') this._value = str;
      if (name === 'type') this.type = str;
      if (name === 'disabled') this.disabled = true;
    }
    setAttributeNS(_ns: any, name: string, value: string) {
      this.setAttribute(name, value);
    }
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
      if (name === 'disabled') this.disabled = false;
    }
    hasAttribute(name: string) {
      return this.attributes.has(name);
    }
    focus() {
      this.ownerDocument.activeElement = this;
      this.dispatchEvent(new MiniEvent('focus', { bubbles: false }));
      this.dispatchEvent(new MiniEvent('focusin', { bubbles: true }));
    }
    blur() {
      if (this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
      this.dispatchEvent(new MiniEvent('blur', { bubbles: false }));
      this.dispatchEvent(new MiniEvent('focusout', { bubbles: true }));
    }
    getElementById(id: string): MiniElement | null {
      return this.findFirst((el) => el.id === id);
    }
    findFirst(predicate: (el: MiniElement) => boolean): MiniElement | null {
      for (const child of this.childNodes) {
        if (child instanceof MiniElement) {
          if (predicate(child)) return child;
          const nested = child.findFirst(predicate);
          if (nested) return nested;
        }
      }
      return null;
    }
    findAll(predicate: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
      for (const child of this.childNodes) {
        if (child instanceof MiniElement) {
          if (predicate(child)) acc.push(child);
          child.findAll(predicate, acc);
        }
      }
      return acc;
    }
  }

  class MiniDocument extends MiniNode {
    documentElement: MiniElement;
    body: MiniElement;
    head: MiniElement;
    activeElement: any = null;
    defaultView: any = null;
    oninput: any = null;
    onchange: any = null;

    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new MiniElement('html', this);
      this.head = new MiniElement('head', this);
      this.body = new MiniElement('body', this);
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }

    createElement(tagName: string) {
      return new MiniElement(tagName, this);
    }
    createElementNS(_ns: string, tagName: string) {
      return new MiniElement(tagName, this);
    }
    createTextNode(text: string) {
      return new MiniText(text, this);
    }
    createComment(text: string) {
      return new MiniText(text, this);
    }
    getElementById(id: string) {
      return this.body.getElementById(id);
    }
  }

  const doc = new MiniDocument();
  const win: any = {
    document: doc,
    window: null as any,
    navigator: { userAgent: 'node-test' },
    HTMLElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLSelectElement: MiniElement,
    HTMLTextAreaElement: MiniElement,
    HTMLButtonElement: MiniElement,
    HTMLIFrameElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniText,
    Event: MiniEvent,
    MouseEvent: MiniEvent,
    KeyboardEvent: MiniEvent,
    FocusEvent: MiniEvent,
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
    dispatchEvent: doc.dispatchEvent.bind(doc),
    getComputedStyle: () => ({}),
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: any) => clearTimeout(id),
    setTimeout,
    clearTimeout,
  };
  win.window = win;
  doc.defaultView = win;

  return { doc, win, MiniEvent, MiniElement };
}

test('InvoiceEditorModal: searching a client in ContactSearchCombobox and selecting the first/only filtered result immediately updates Razón social, NIF and client correlative number (CEM-18-02 -> CEM-18-03)', async () => {
  const { doc, win, MiniEvent } = createMiniDom();
  const prevGlobals: Record<string, any> = {};
  const globalKeys = [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'HTMLIFrameElement',
    'Element',
    'Node',
    'Text',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'FocusEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ];

  for (const key of globalKeys) {
    prevGlobals[key] = (globalThis as any)[key];
  }

  Object.assign(globalThis, {
    window: win,
    document: doc,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    Element: win.Element,
    Node: win.Node,
    Text: win.Text,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    FocusEvent: win.FocusEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  try {
    const { createRoot } = await import('react-dom/client');
    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    const clients: Contact[] = [
      ...MOCK_CLIENTS,
      {
        id: 'cli-cem-18',
        kind: 'cliente',
        name: 'Comunidad El Mirador 18',
        nif: 'H28111111',
        accountCode: '4300018',
        email: 'mirador18@ejemplo.es',
        address: 'Av. del Mirador 18',
        city: 'Madrid',
        iban: 'ES6621000418401234567891',
        activity: 'Contabilidad Comunidades',
        defaultIva: 21,
        defaultIrpf: 0,
        status: 'Activo',
        historicalVolume: 0,
      },
    ];

    const issuedHistory: IssuedInvoice[] = [
      ...MOCK_ISSUED,
      {
        id: 'inv-cem-02',
        number: 'CEM-18-02',
        series: 'CEM',
        documentType: 'normal',
        clientId: 'cli-cem-18',
        clientName: 'Comunidad El Mirador 18',
        clientNif: 'H28111111',
        activity: 'Contabilidad Comunidades',
        issueDate: '2026-03-20',
        dueDate: '2026-04-20',
        lines: [{ id: 'l-cem', description: 'Cuota marzo', quantity: 1, unitPrice: 350 }],
        ivaRate: 21,
        irpfRate: 0,
        taxBase: 350,
        vatTotal: 73.5,
        irpfTotal: 0,
        totalAmount: 423.5,
        status: 'Cobrada',
        veriFactuLocked: false,
      },
    ];

    await React.act(async () => {
      root.render(
        React.createElement(InvoiceEditorModal, {
          isOpen: true,
          invoice: null,
          clients,
          allIssuedInvoices: issuedHistory,
          defaultActivity: 'Contabilidad Comunidades',
          veriFactuEnabled: false,
          onClose: () => {},
          onSaveInvoice: async () => {},
          onMarkPaid: async () => {},
        })
      );
    });

    // Initial state starts on first active client (Comunidad Parque Norte -> CC-2026-0002)
    const initialNameInput = doc.getElementById('inv-client-name-override');
    const initialNifInput = doc.getElementById('inv-client-nif-override');
    const initialNumberInput = doc.getElementById('inv-number-preview');
    assert.ok(initialNameInput && initialNifInput && initialNumberInput);
    assert.equal(initialNameInput.value, 'Comunidad Parque Norte');
    assert.equal(initialNumberInput.value, 'CC-2026-0002');

    // Focus the ContactSearchCombobox and type "Mirador" so the target client becomes index 0 (sole filtered option)
    const comboInput = doc.getElementById('inv-client');
    assert.ok(comboInput, 'ContactSearchCombobox input #inv-client must exist');

    await React.act(async () => {
      comboInput.focus();
    });

    await React.act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        win.HTMLInputElement.prototype,
        'value'
      )?.set;
      valueSetter?.call(comboInput, 'Mirador');
      comboInput.dispatchEvent(new MiniEvent('input', { bubbles: true }));
    });

    const listbox = doc.body.findFirst((el) => el.getAttribute('role') === 'listbox');
    assert.ok(listbox, 'Searching in ContactSearchCombobox must open role="listbox"');

    const options = listbox.findAll((el) => el.getAttribute('role') === 'option');
    assert.equal(options.length, 1, 'Filtering by "Mirador" must leave Comunidad El Mirador 18 as the sole/first option');
    assert.equal(options[0].getAttribute('data-contact-id'), 'cli-cem-18');

    // Click (mousedown) on that index-0 filtered option
    await React.act(async () => {
      options[0].dispatchEvent(new MiniEvent('mousedown', { bubbles: true, cancelable: true }));
    });

    // Verify Razón social, NIF, and client correlative invoice number updated immediately
    assert.equal(
      doc.getElementById('inv-client-name-override')?.value,
      'Comunidad El Mirador 18',
      'Razón social input must immediately update to the filtered selected client'
    );
    assert.equal(
      doc.getElementById('inv-client-nif-override')?.value,
      'H28111111',
      'NIF input must immediately update to the filtered selected client'
    );
    assert.equal(
      doc.getElementById('inv-number-preview')?.value,
      'CEM-18-03',
      'Invoice number input must immediately update to the client correlative CEM-18-03'
    );

    // Dropdown closes after selection
    assert.equal(
      doc.body.findFirst((el) => el.getAttribute('role') === 'listbox'),
      null,
      'Dropdown must close after selecting contact'
    );

    // Keyboard flow: search "Parque" and press Enter to select the first filtered match
    await React.act(async () => {
      comboInput.focus();
    });
    await React.act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        win.HTMLInputElement.prototype,
        'value'
      )?.set;
      valueSetter?.call(comboInput, 'Parque');
      comboInput.dispatchEvent(new MiniEvent('input', { bubbles: true }));
    });
    await React.act(async () => {
      comboInput.dispatchEvent(
        new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
      );
    });
    assert.equal(
      doc.getElementById('inv-client-name-override')?.value,
      'Comunidad Parque Norte',
      'Pressing Enter on filtered result must immediately update Razón social'
    );
    assert.equal(
      doc.getElementById('inv-number-preview')?.value,
      'CC-2026-0002',
      'Pressing Enter on filtered result must immediately update invoice number correlative'
    );

    await React.act(async () => {
      root.unmount();
    });
  } finally {
    for (const key of globalKeys) {
      if (prevGlobals[key] === undefined) {
        delete (globalThis as any)[key];
      } else {
        (globalThis as any)[key] = prevGlobals[key];
      }
    }
  }
});

test('TRANSLATIONS.es and TRANSLATIONS.en have 100% key parity with non-empty strings and translateStatus maps statuses cleanly', () => {
  const esKeys = Object.keys(TRANSLATIONS.es).sort();
  const enKeys = Object.keys(TRANSLATIONS.en).sort();
  assert.deepEqual(esKeys, enKeys, 'ES and EN translation dictionaries must have identical keys');

  for (const key of esKeys) {
    assert.ok(
      String((TRANSLATIONS.es as Record<string, string>)[key]).trim().length > 0,
      `ES key ${key} must be non-empty`
    );
    assert.ok(
      String((TRANSLATIONS.en as Record<string, string>)[key]).trim().length > 0,
      `EN key ${key} must be non-empty`
    );
  }

  assert.equal(translateStatus('Pendiente', 'en'), 'Pending');
  assert.equal(translateStatus('Cobrada', 'en'), 'Paid');
  assert.equal(translateStatus('Contabilizada', 'en'), 'Posted');
  assert.equal(translateStatus('Borrador', 'en'), 'Draft');
  assert.equal(translateStatus('Activo', 'en'), 'Active');
  assert.equal(translateStatus('Pendiente', 'es'), 'Pendiente');
});

test('normalizeSearchQuery strips accents and sortContactsList sorts naturally by numeric name, accountCode, volume, and pending balance', () => {
  assert.equal(normalizeSearchQuery('  José María · 64,03  '), 'jose maria · 64,03');

  const contacts: Contact[] = [
    {
      id: 'c106',
      kind: 'cliente',
      name: '106 B Sara García',
      nif: '11111111A',
      accountCode: '4300106',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
    {
      id: 'c2',
      kind: 'cliente',
      name: '2 A Carlos Pérez',
      nif: '22222222B',
      accountCode: '4300002',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Inactivo',
      historicalVolume: 0,
    },
    {
      id: 'c46',
      kind: 'cliente',
      name: '46 C Juan Mateo',
      nif: '33333333C',
      accountCode: '4300046',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  const summaryMap = new Map<string, any>([
    ['c106', { totalBilledOrPurchased: 500, pendingBalance: 100 }],
    ['c2', { totalBilledOrPurchased: 1500, pendingBalance: 0 }],
    ['c46', { totalBilledOrPurchased: 900, pendingBalance: 900 }],
  ]);

  const byNameAsc = sortContactsList(contacts, summaryMap, 'name', 'asc', 'es');
  assert.deepEqual(
    byNameAsc.map((c) => c.id),
    ['c2', 'c46', 'c106']
  );

  const byAccountDesc = sortContactsList(contacts, summaryMap, 'accountCode', 'desc', 'es');
  assert.deepEqual(
    byAccountDesc.map((c) => c.accountCode),
    ['4300106', '4300046', '4300002']
  );

  const byVolumeDesc = sortContactsList(contacts, summaryMap, 'volume', 'desc', 'es');
  assert.deepEqual(
    byVolumeDesc.map((c) => c.id),
    ['c2', 'c46', 'c106']
  );

  const byPendingDesc = sortContactsList(contacts, summaryMap, 'pending', 'desc', 'es');
  assert.deepEqual(
    byPendingDesc.map((c) => c.id),
    ['c46', 'c106', 'c2']
  );
});

test('App and DashboardPage boot and render cleanly via renderToString across month, quarter, and year views (empty & populated)', () => {
  // 1. i18n structural parity & sanitization
  assert.deepEqual(
    Object.keys(TRANSLATIONS.es).sort(),
    Object.keys(TRANSLATIONS.en).sort(),
    'ES and EN translation dictionaries must have 100% key parity'
  );
  assert.equal(normalizeAppLanguage('en'), 'en');
  assert.equal(normalizeAppLanguage('en-US'), 'en');
  assert.equal(normalizeAppLanguage('fr-invalid'), 'es');
  assert.equal(normalizeAppLanguage(null), 'es');

  // 2. Full App boot inside LanguageProvider + ErrorBoundary
  const appHtml = renderToString(
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(ErrorBoundary, {
        title: 'Error al cargar la aplicación',
        showResetCache: true,
        children: React.createElement(App),
      })
    )
  );
  assert.ok(appHtml.includes('SelfSME'), 'Full App must render SelfSME shell without crashing');
  assert.ok(appHtml.includes('Resumen financiero'), 'App must render Dashboard by default');

  // 3. DashboardPage across all 3 periods (month, quarter, year) with empty and populated datasets
  for (const period of ['month', 'quarter', 'year'] as const) {
    const emptyHtml = renderToString(
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(
          TenantProvider,
          null,
          React.createElement(DashboardPage, {
            issuedInvoices: [],
            receivedInvoices: [],
            manualEntries: [],
            activityFilter: 'Todas las actividades',
            period,
            onChangePeriod: () => {},
            taxRegime: 'autonomo',
            onNavigate: () => {},
            onSelectInvoice: () => {},
            onNewInvoice: () => {},
          })
        )
      )
    );
    assert.ok(
      emptyHtml.includes('Resumen financiero'),
      `DashboardPage empty state (${period}) must render cleanly`
    );

    const populatedHtml = renderToString(
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(
          TenantProvider,
          null,
          React.createElement(DashboardPage, {
            issuedInvoices: MOCK_ISSUED,
            receivedInvoices: MOCK_RECEIVED,
            manualEntries: MOCK_MANUAL,
            activityFilter: 'Todas las actividades',
            period,
            onChangePeriod: () => {},
            taxRegime: 'autonomo',
            onNavigate: () => {},
            onSelectInvoice: () => {},
            onNewInvoice: () => {},
          })
        )
      )
    );
    assert.ok(
      populatedHtml.includes('Resumen financiero'),
      `DashboardPage populated state (${period}) must render cleanly`
    );
  }
});

test('Static Rules-of-Hooks audit: zero TSX components in src/ invoke React hooks after an early return or inside conditionals', () => {
  const HOOK_CALL_RE =
    /\b(useState|useMemo|useEffect|useCallback|useRef|useContext|useLayoutEffect|useReducer|useLanguage|useTenant)\s*(?:<[^>()]*>)?\s*\(/g;

  const walkTsx = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkTsx(full));
      else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) out.push(full);
    }
    return out;
  };

  const stripCommentsAndStrings = (code: string): string => {
    let out = '';
    let i = 0;
    while (i < code.length) {
      const ch = code[i];
      const next = code[i + 1];
      if (ch === '/' && next === '/') {
        while (i < code.length && code[i] !== '\n') {
          out += ' ';
          i++;
        }
        continue;
      }
      if (ch === '/' && next === '*') {
        out += '  ';
        i += 2;
        while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
          out += code[i] === '\n' ? '\n' : ' ';
          i++;
        }
        if (i < code.length) {
          out += '  ';
          i += 2;
        }
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        const quote = ch;
        out += quote;
        i++;
        while (i < code.length && code[i] !== quote) {
          if (code[i] === '\\' && i + 1 < code.length) {
            out += '  ';
            i += 2;
            continue;
          }
          out += code[i] === '\n' ? '\n' : ' ';
          i++;
        }
        if (i < code.length) {
          out += quote;
          i++;
        }
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  };

  const tsxFiles = walkTsx(path.join(process.cwd(), 'src'));
  assert.ok(tsxFiles.length > 10, 'Should scan all TSX components in src/');
  const violations: string[] = [];

  const compStartRe =
    /^(?:export\s+(?:default\s+)?)?(?:function\s+([A-Z]\w*)|const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:\([^)]*\)|[a-zA-Z_$]\w*)\s*=>)/;

  for (const file of tsxFiles) {
    const cleaned = stripCommentsAndStrings(fs.readFileSync(file, 'utf8'));
    const lines = cleaned.split('\n');
    let i = 0;

    while (i < lines.length) {
      const m = lines[i].match(compStartRe);
      if (!m) {
        i++;
        continue;
      }
      const compName = m[1] || m[2];
      let k = i;
      let braceDepth = 0;
      let enteredBody = false;
      let earlyReturnLine: number | null = null;
      let innerFnDepth: number | null = null;
      let conditionalDepth: number | null = null;

      while (k < lines.length) {
        const line = lines[k];
        const trimmed = line.trim();

        if (enteredBody && innerFnDepth === null) {
          // Detect early return at component top-level (or inside a top-level if block)
          if (
            (braceDepth === 1 && /^\s*if\s*\([^)]*\)\s*return\b/.test(line)) ||
            (braceDepth === 1 && /^\s*return\b/.test(trimmed)) ||
            (conditionalDepth !== null && /^\s*return\b/.test(trimmed))
          ) {
            if (earlyReturnLine === null) earlyReturnLine = k + 1;
          }

          HOOK_CALL_RE.lastIndex = 0;
          let hm: RegExpExecArray | null;
          while ((hm = HOOK_CALL_RE.exec(line)) !== null) {
            const hookName = hm[1];
            if (earlyReturnLine !== null) {
              violations.push(
                `${path.relative(process.cwd(), file)} :: ${compName} calls ${hookName} at line ${k + 1} AFTER early return at line ${earlyReturnLine}`
              );
            }
            if (conditionalDepth !== null) {
              violations.push(
                `${path.relative(process.cwd(), file)} :: ${compName} calls ${hookName} conditionally at line ${k + 1}`
              );
            }
          }
        }

        // Track entering an inner function or a conditional block
        if (enteredBody && innerFnDepth === null && braceDepth >= 1) {
          const isHookCallLine = HOOK_CALL_RE.test(line);
          HOOK_CALL_RE.lastIndex = 0;
          if (/(?:=>\s*\{|\bfunction\b[^{]*\{)/.test(line) && !isHookCallLine) {
            innerFnDepth = braceDepth;
          } else if (
            conditionalDepth === null &&
            braceDepth === 1 &&
            /^\s*(?:if|else\s+if|else|for|while|switch)\b/.test(trimmed) &&
            line.includes('{')
          ) {
            conditionalDepth = braceDepth;
          }
        }

        for (const ch of line) {
          if (ch === '{') {
            braceDepth++;
            if (!enteredBody) enteredBody = true;
          } else if (ch === '}') {
            braceDepth--;
            if (innerFnDepth !== null && braceDepth <= innerFnDepth) innerFnDepth = null;
            if (conditionalDepth !== null && braceDepth <= conditionalDepth) conditionalDepth = null;
            if (enteredBody && braceDepth === 0) break;
          }
        }

        if (enteredBody && braceDepth === 0) break;
        k++;
      }

      i = Math.max(k + 1, i + 1);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Rules of Hooks violations detected:\n${violations.join('\n')}`
  );
});

test('Multi-render state transitions (loading true->false, Dashboard month->quarter->year, Accounting balance->avisos->diario) trigger 0 React #310 hook errors', async () => {
  const { createRoot } = await import('react-dom/client');
  const { doc, win, MiniElement, MiniEvent } = createMiniDom();
  (MiniElement.prototype as any).getBoundingClientRect = () => ({
    width: 640,
    height: 300,
    top: 0,
    left: 0,
    right: 640,
    bottom: 300,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  (MiniElement.prototype as any).getElementsByClassName = () => [];
  (MiniElement.prototype as any).getBBox = () => ({ x: 0, y: 0, width: 40, height: 14 });
  win.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  win.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  win.sessionStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  win.location = { hash: '#/inicio', search: '', reload: () => {} };

  const globalKeys = [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'Node',
    'Element',
    'Event',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ];
  const prevGlobals: Record<string, any> = {};
  for (const key of globalKeys) {
    prevGlobals[key] = (globalThis as any)[key];
  }

  try {
    (globalThis as any).window = win;
    (globalThis as any).document = doc;
    (globalThis as any).HTMLElement = MiniElement;
    (globalThis as any).HTMLInputElement = MiniElement;
    (globalThis as any).Node = MiniElement;
    (globalThis as any).Element = MiniElement;
    (globalThis as any).Event = MiniEvent;
    (globalThis as any).ResizeObserver = win.ResizeObserver;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const container = doc.createElement('div');
    doc.body.appendChild(container);
    const root = createRoot(container as any);

    // 1. Transition loading: true -> loading: false wrapper + DashboardPage month -> quarter -> year
    function LoadingWrapper({
      loading,
      period,
    }: {
      loading: boolean;
      period: 'month' | 'quarter' | 'year';
    }) {
      if (loading) {
        return React.createElement('div', null, 'Cargando...');
      }
      return React.createElement(DashboardPage, {
        issuedInvoices: MOCK_ISSUED,
        receivedInvoices: MOCK_RECEIVED,
        manualEntries: MOCK_MANUAL,
        activityFilter: 'Todas las actividades',
        period,
        onChangePeriod: () => {},
        taxRegime: 'autonomo',
        onNavigate: () => {},
        onSelectInvoice: () => {},
        onNewInvoice: () => {},
      });
    }

    const renderWrapped = async (el: React.ReactElement) => {
      await React.act(async () => {
        root.render(
          React.createElement(
            LanguageProvider,
            null,
            React.createElement(TenantProvider, null, el)
          )
        );
      });
    };

    await renderWrapped(React.createElement(LoadingWrapper, { loading: true, period: 'month' }));
    await renderWrapped(React.createElement(LoadingWrapper, { loading: false, period: 'month' }));
    await renderWrapped(React.createElement(LoadingWrapper, { loading: false, period: 'quarter' }));
    await renderWrapped(React.createElement(LoadingWrapper, { loading: false, period: 'year' }));

    // 2. AccountingPage live subview transitions: balance -> avisos -> diario
    for (const subView of ['balance', 'avisos', 'diario'] as AccountingSubView[]) {
      await renderWrapped(
        React.createElement(AccountingPage, {
          issuedInvoices: MOCK_ISSUED,
          receivedInvoices: MOCK_RECEIVED,
          manualEntries: MOCK_MANUAL,
          clients: MOCK_CLIENTS,
          suppliers: MOCK_SUPPLIERS,
          activityFilter: 'Todas las actividades',
          initialSubView: subView,
        })
      );
    }

    await React.act(async () => {
      root.unmount();
    });
  } finally {
    for (const key of globalKeys) {
      if (prevGlobals[key] === undefined) {
        delete (globalThis as any)[key];
      } else {
        (globalThis as any)[key] = prevGlobals[key];
      }
    }
  }
});

test('TRANSLATIONS.es and TRANSLATIONS.en have 100% key parity with non-empty strings and translateStatus maps statuses cleanly', () => {
  const esKeys = Object.keys(TRANSLATIONS.es).sort();
  const enKeys = Object.keys(TRANSLATIONS.en).sort();
  assert.deepEqual(esKeys, enKeys, 'ES and EN translation dictionaries must have identical keys');

  for (const key of esKeys) {
    assert.ok(
      String((TRANSLATIONS.es as Record<string, string>)[key]).trim().length > 0,
      `ES key ${key} must be non-empty`
    );
    assert.ok(
      String((TRANSLATIONS.en as Record<string, string>)[key]).trim().length > 0,
      `EN key ${key} must be non-empty`
    );
  }

  assert.equal(translateStatus('Pendiente', 'en'), 'Pending');
  assert.equal(translateStatus('Cobrada', 'en'), 'Paid');
  assert.equal(translateStatus('Contabilizada', 'en'), 'Posted');
  assert.equal(translateStatus('Borrador', 'en'), 'Draft');
  assert.equal(translateStatus('Activo', 'en'), 'Active');
  assert.equal(translateStatus('Pendiente', 'es'), 'Pendiente');
});

test('normalizeSearchQuery strips accents and sortContactsList sorts naturally by numeric name, accountCode, volume, and pending balance', () => {
  assert.equal(normalizeSearchQuery('  José María · 64,03  '), 'jose maria · 64,03');

  const contacts: Contact[] = [
    {
      id: 'c106',
      kind: 'cliente',
      name: '106 B Sara García',
      nif: '11111111A',
      accountCode: '4300106',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
    {
      id: 'c2',
      kind: 'cliente',
      name: '2 A Carlos Pérez',
      nif: '22222222B',
      accountCode: '4300002',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Inactivo',
      historicalVolume: 0,
    },
    {
      id: 'c46',
      kind: 'cliente',
      name: '46 C Juan Mateo',
      nif: '33333333C',
      accountCode: '4300046',
      email: '',
      address: '',
      activity: 'Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  const summaryMap = new Map<string, any>([
    ['c106', { totalBilledOrPurchased: 500, pendingBalance: 100 }],
    ['c2', { totalBilledOrPurchased: 1500, pendingBalance: 0 }],
    ['c46', { totalBilledOrPurchased: 900, pendingBalance: 900 }],
  ]);

  const byNameAsc = sortContactsList(contacts, summaryMap, 'name', 'asc', 'es');
  assert.deepEqual(
    byNameAsc.map((c) => c.id),
    ['c2', 'c46', 'c106']
  );

  const byAccountDesc = sortContactsList(contacts, summaryMap, 'accountCode', 'desc', 'es');
  assert.deepEqual(
    byAccountDesc.map((c) => c.accountCode),
    ['4300106', '4300046', '4300002']
  );

  const byVolumeDesc = sortContactsList(contacts, summaryMap, 'volume', 'desc', 'es');
  assert.deepEqual(
    byVolumeDesc.map((c) => c.id),
    ['c2', 'c46', 'c106']
  );

  const byPendingDesc = sortContactsList(contacts, summaryMap, 'pending', 'desc', 'es');
  assert.deepEqual(
    byPendingDesc.map((c) => c.id),
    ['c46', 'c106', 'c2']
  );
});

