import test from 'node:test';
import assert from 'node:assert/strict';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';
import {
  buildAccountingReportDataset,
  buildClientsReportDataset,
  buildInvoicesReportDataset,
  computeClientDashboardMetrics,
  matchClientForAccount,
  matchClientForInvoice,
} from './clientReports';
import {
  generateAccountingReportPdf,
  generateClientDossierPdf,
  generateClientsReportPdf,
  generateInvoicesReportPdf,
} from '../services/reportsPdfService';

const SAMPLE_CLIENTS: Contact[] = [
  {
    id: 'cli-1',
    kind: 'cliente',
    name: 'Comunidad Alcalá 42',
    nif: 'H28491023',
    accountCode: '4300002',
    email: 'admin@alcala42.es',
    phone: '910001122',
    address: 'Calle Alcalá 42',
    city: 'Madrid',
    postalCode: '28014',
    activity: 'Contabilidad Comunidades',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  },
  {
    id: 'cli-2',
    kind: 'cliente',
    name: 'Estudio Creativo Sur SL',
    nif: 'B99887762',
    accountCode: '4300005',
    email: '',
    address: 'Av. Constitución 10',
    city: 'Sevilla',
    postalCode: '41004',
    activity: 'Actividad Artística',
    defaultIva: 21,
    defaultIrpf: 15,
    status: 'Activo',
    historicalVolume: 0,
  },
];

const SAMPLE_SUPPLIERS: Contact[] = [
  {
    id: 'sup-1',
    kind: 'proveedor',
    name: 'Asesoría Fiscal Centro',
    nif: 'A48265169',
    accountCode: '4100010',
    email: 'facturas@asesoriacentro.es',
    address: 'Gran Vía 12',
    city: 'Madrid',
    activity: 'Contabilidad Comunidades',
    defaultIva: 21,
    defaultIrpf: 15,
    status: 'Activo',
    historicalVolume: 0,
  },
];

const SAMPLE_ISSUED: IssuedInvoice[] = [
  {
    id: 'inv-1',
    number: 'CC-2026-0001',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-1',
    clientName: 'Comunidad Alcalá 42',
    clientNif: 'H28491023',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-01-15',
    dueDate: '2026-02-15',
    lines: [{ id: 'l1', description: 'Honorarios Enero', quantity: 1, unitPrice: 1000 }],
    ivaRate: 21,
    irpfRate: 0,
    taxBase: 1000,
    vatTotal: 210,
    irpfTotal: 0,
    totalAmount: 1210,
    status: 'Cobrada',
    veriFactuLocked: false,
  },
  {
    id: 'inv-2',
    number: 'CC-2026-0002',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-1',
    clientName: 'Comunidad Alcalá 42',
    clientNif: 'H28491023',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-03-10',
    dueDate: '2026-04-10',
    lines: [{ id: 'l2', description: 'Honorarios Marzo', quantity: 1, unitPrice: 500 }],
    ivaRate: 21,
    irpfRate: 0,
    taxBase: 500,
    vatTotal: 105,
    irpfTotal: 0,
    totalAmount: 605,
    status: 'Pendiente',
    veriFactuLocked: false,
  },
  {
    id: 'inv-pro-1',
    number: 'PRO-2026-0001',
    series: 'PRO',
    documentType: 'proforma',
    clientId: 'cli-1',
    clientName: 'Comunidad Alcalá 42',
    clientNif: 'H28491023',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-03-20',
    dueDate: '2026-04-20',
    lines: [{ id: 'lp1', description: 'Presupuesto auditoría', quantity: 1, unitPrice: 2000 }],
    ivaRate: 21,
    irpfRate: 0,
    taxBase: 2000,
    vatTotal: 420,
    irpfTotal: 0,
    totalAmount: 2420,
    status: 'Pendiente',
    veriFactuLocked: false,
  },
  {
    id: 'inv-3',
    number: 'AR-2026-0001',
    series: 'AR',
    documentType: 'normal',
    clientId: 'cli-2',
    clientName: 'Estudio Creativo Sur SL',
    clientNif: 'B99887762',
    activity: 'Actividad Artística',
    issueDate: '2026-05-05',
    dueDate: '2026-06-05',
    lines: [{ id: 'l3', description: 'Dirección creativa', quantity: 1, unitPrice: 1000 }],
    ivaRate: 21,
    irpfRate: 15,
    taxBase: 1000,
    vatTotal: 210,
    irpfTotal: 150,
    totalAmount: 1060,
    status: 'Cobrada',
    veriFactuLocked: false,
  },
  {
    id: 'inv-rect-1',
    number: 'REC-2026-0001',
    series: 'REC',
    documentType: 'rectificativa',
    clientId: 'cli-2',
    clientName: 'Estudio Creativo Sur SL',
    clientNif: 'B99887762',
    activity: 'Actividad Artística',
    issueDate: '2026-05-12',
    dueDate: '2026-05-12',
    lines: [{ id: 'lr1', description: 'Abono parcial', quantity: -1, unitPrice: 200 }],
    ivaRate: 21,
    irpfRate: 15,
    taxBase: -200,
    vatTotal: -42,
    irpfTotal: -30,
    totalAmount: -212,
    status: 'Cobrada',
    veriFactuLocked: false,
  },
];

const SAMPLE_RECEIVED: ReceivedInvoice[] = [
  {
    id: 'exp-1',
    number: 'PROV-2026-01',
    supplierId: 'sup-1',
    supplierName: 'Asesoría Fiscal Centro',
    supplierNif: 'A48265169',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-02-20',
    accountingDate: '2026-02-20',
    concept: 'Asesoría trimestral',
    pgcAccountCode: '623',
    pgcAccountName: 'Servicios de profesionales independientes',
    baseAmount: 400,
    ivaRate: 21,
    paymentStatus: 'paid',
    deductible: true,
    deductibleVatPct: 100,
    deductibleExpensePct: 100,
    status: 'Contabilizada',
  },
];

const SAMPLE_MANUAL: ManualJournalEntry[] = [
  {
    id: 'man-1',
    organizationId: 'org-1',
    entryDate: '2026-04-01',
    date: '2026-04-01',
    documentNumber: 'COMP-01',
    concept: 'Regularización saldo Comunidad Alcalá 42',
    source: 'manual',
    sourceType: 'manual',
    lines: [
      { accountCode: '572', accountName: 'Bancos', debit: 105, credit: 0, debe: 105, haber: 0 },
      { accountCode: '4300002', accountName: '4300002 - Comunidad Alcalá 42', debit: 0, credit: 105, debe: 0, haber: 105 },
    ],
    totalDebit: 105,
    totalCredit: 105,
  },
];

test('computeClientDashboardMetrics calculates exact billed, collected, pending and client General Ledger', () => {
  const metrics = computeClientDashboardMetrics({
    client: SAMPLE_CLIENTS[0],
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
  });

  // Fiscal invoices for cli-1: inv-1 (1210 Cobrada) + inv-2 (605 Pendiente). Proforma excluded from KPIs!
  assert.equal(metrics.fiscalInvoiceCount, 2);
  assert.equal(metrics.totalDocumentsCount, 3); // Includes proforma in documents list
  assert.equal(metrics.totalBilled, 1815);
  assert.equal(metrics.totalCollected, 1210);
  assert.equal(metrics.pendingBalance, 605);

  // Client ledger on subaccount 4300002:
  // inv-1 emission (+1210 D), inv-1 cobro (-1210 H), inv-2 emission (+605 D), man-1 (-105 H) => Closing 500 D
  assert.equal(metrics.ledgerAccountCode, '4300002');
  assert.equal(metrics.ledgerMovements.length, 4);
  assert.equal(metrics.ledgerTotalDebit, 1815);
  assert.equal(metrics.ledgerTotalCredit, 1315);
  assert.equal(metrics.ledgerClosingBalance, 500);
  assert.equal(metrics.ledgerClosingBalanceType, 'D');
});

test('matchClientForInvoice and matchClientForAccount resolve bidirectional links accurately', () => {
  const byInv = matchClientForInvoice(SAMPLE_ISSUED[0], SAMPLE_CLIENTS);
  assert.equal(byInv?.id, 'cli-1');

  const bySubaccount = matchClientForAccount('4300002', '4300002 - Comunidad Alcalá 42', SAMPLE_CLIENTS);
  assert.equal(bySubaccount?.id, 'cli-1');

  const byNameIn430 = matchClientForAccount('430', '430 - Estudio Creativo Sur SL', SAMPLE_CLIENTS);
  assert.equal(byNameIn430?.id, 'cli-2');

  const nonClient = matchClientForAccount('572', 'Bancos e instituciones de crédito', SAMPLE_CLIENTS);
  assert.equal(nonClient, undefined);
});

test('buildClientsReportDataset filters all clients vs only clients with pending balance accurately', () => {
  const allReport = buildClientsReportDataset({
    clients: SAMPLE_CLIENTS,
    issuedInvoices: SAMPLE_ISSUED,
    onlyWithPendingBalance: false,
  });

  assert.equal(allReport.totals.clientCount, 2);
  // cli-1: 1815 billed, 1210 collected, 605 pending
  // cli-2: 1060 - 212 = 848 billed, 848 collected, 0 pending
  assert.equal(allReport.totals.totalBilled, 2663);
  assert.equal(allReport.totals.totalCollected, 2058);
  assert.equal(allReport.totals.totalPending, 605);

  const pendingOnly = buildClientsReportDataset({
    clients: SAMPLE_CLIENTS,
    issuedInvoices: SAMPLE_ISSUED,
    onlyWithPendingBalance: true,
  });

  assert.equal(pendingOnly.totals.clientCount, 1);
  assert.equal(pendingOnly.rows[0].clientId, 'cli-1');
  assert.equal(pendingOnly.totals.totalPending, 605);
});

test('buildInvoicesReportDataset filters accurately by date range, status, and client', () => {
  // Date range Q1 2026: only inv-1 (2026-01-15) and inv-2 (2026-03-10); proforma excluded
  const q1 = buildInvoicesReportDataset({
    issuedInvoices: SAMPLE_ISSUED,
    clients: SAMPLE_CLIENTS,
    dateFrom: '2026-01-01',
    dateTo: '2026-03-31',
    statusFilter: 'all',
  });
  assert.equal(q1.summary.invoiceCount, 2);
  assert.equal(q1.summary.totalBase, 1500);
  assert.equal(q1.summary.totalVat, 315);
  assert.equal(q1.summary.totalBilled, 1815);
  assert.equal(q1.summary.totalPending, 605);

  // Filter only rectificativas
  const rects = buildInvoicesReportDataset({
    issuedInvoices: SAMPLE_ISSUED,
    clients: SAMPLE_CLIENTS,
    statusFilter: 'rectificativa',
  });
  assert.equal(rects.summary.invoiceCount, 1);
  assert.equal(rects.rows[0].number, 'REC-2026-0001');
  assert.equal(rects.summary.totalBilled, -212);

  // Filter by specific client cli-2
  const cli2 = buildInvoicesReportDataset({
    issuedInvoices: SAMPLE_ISSUED,
    clients: SAMPLE_CLIENTS,
    clientId: 'cli-2',
  });
  assert.equal(cli2.summary.invoiceCount, 2);
  assert.equal(cli2.summary.totalBilled, 848);
  assert.equal(cli2.summary.totalIrpf, 120); // 150 + (-30)
});

test('buildAccountingReportDataset filters by date range and multiple PGC accounts accurately', () => {
  // Period Jan-Mar 2026 across all accounts -> strict double-entry balance
  const q1All = buildAccountingReportDataset({
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    dateFrom: '2026-01-01',
    dateTo: '2026-03-31',
    mode: 'sumas_saldos',
    selectedAccountCodes: [],
  });

  assert.equal(q1All.trialBalance.isBalanced, true);
  assert.ok(q1All.ledgerAccounts.some((a) => a.accountCode === '4300002'));
  assert.ok(q1All.ledgerAccounts.some((a) => a.accountCode === '623'));
  // Manual entry on 2026-04-01 and inv-3 on 2026-05-05 must NOT appear in Q1
  assert.equal(q1All.ledgerAccounts.some((a) => a.accountCode === '4300005'), false);

  // Multi-account selection across full year
  const multiAcc = buildAccountingReportDataset({
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    mode: 'mayor',
    selectedAccountCodes: ['4300002', '623'],
  });

  assert.deepEqual(
    multiAcc.ledgerAccounts.map((a) => a.accountCode),
    ['4300002', '623']
  );
  assert.equal(multiAcc.ledgerAccounts[0].movements.length, 4);
  assert.equal(multiAcc.ledgerAccounts[1].movements.length, 1);
});

test('all 3 executive PDF reports and client 360° dossier generate valid %PDF- documents without errors', () => {
  const org = {
    name: 'Asesoría Piloto SL',
    taxId: 'B12345678',
    email: 'info@piloto.es',
  };

  // 1. Clients PDF
  const clientsDoc = generateClientsReportPdf({
    clients: SAMPLE_CLIENTS,
    issuedInvoices: SAMPLE_ISSUED,
    onlyWithPendingBalance: false,
    organization: org,
  });
  const clientsBytes = new Uint8Array(clientsDoc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...clientsBytes.slice(0, 5)), '%PDF-');
  assert.ok(clientsBytes.byteLength > 1000);

  // 2. Invoices PDF
  const invoicesDoc = generateInvoicesReportPdf({
    issuedInvoices: SAMPLE_ISSUED,
    clients: SAMPLE_CLIENTS,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    statusFilter: 'all',
    organization: org,
  });
  const invoicesBytes = new Uint8Array(invoicesDoc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...invoicesBytes.slice(0, 5)), '%PDF-');
  assert.ok(invoicesBytes.byteLength > 1000);

  // 3a. Accounting PDF — Libro Mayor
  const mayorDoc = generateAccountingReportPdf({
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    mode: 'mayor',
    selectedAccountCodes: ['4300002', '572'],
    organization: org,
  });
  const mayorBytes = new Uint8Array(mayorDoc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...mayorBytes.slice(0, 5)), '%PDF-');
  assert.ok(mayorBytes.byteLength > 1000);

  // 3b. Accounting PDF — Sumas y Saldos
  const tbDoc = generateAccountingReportPdf({
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    mode: 'sumas_saldos',
    selectedAccountCodes: [],
    organization: org,
  });
  const tbBytes = new Uint8Array(tbDoc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...tbBytes.slice(0, 5)), '%PDF-');
  assert.ok(tbBytes.byteLength > 1000);

  // 4. Client 360° Dossier PDF
  const dossierDoc = generateClientDossierPdf({
    client: SAMPLE_CLIENTS[0],
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    organization: org,
  });
  const dossierBytes = new Uint8Array(dossierDoc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...dossierBytes.slice(0, 5)), '%PDF-');
  assert.ok(dossierBytes.byteLength > 1000);
});

test('PDF reports preserve clean Spanish tildes and WinAnsi encoding without broken UTF-16BE sequences', () => {
  const org = {
    name: 'Asesoría Económica España SL',
    taxId: 'B12345678',
    email: 'administracion@asesoria.es',
  };

  const clientsDoc = generateClientsReportPdf({
    clients: SAMPLE_CLIENTS,
    issuedInvoices: SAMPLE_ISSUED,
    organization: org,
  });
  const clientsRaw = Buffer.from(
    clientsDoc.output('datauristring').split(',')[1],
    'base64'
  ).toString('latin1');

  // Verify proper Spanish accented labels in WinAnsi (Latin-1 byte encoding)
  assert.ok(clientsRaw.includes('RAZÓN SOCIAL'), 'Clients PDF must include accented RAZÓN SOCIAL');
  assert.ok(clientsRaw.includes('FACTURACIÓN ACUMULADA'), 'Clients PDF must include accented FACTURACIÓN ACUMULADA');
  assert.ok(clientsRaw.includes('Página 1 de'), 'Clients PDF footer must include accented Página');
  // Ensure no broken UTF-16BE null-spaced strings (e.g. \x00F\x00A\x00C) were triggered
  assert.equal(clientsRaw.includes('\x00P\x00'), false, 'PDF must not contain corrupted UTF-16BE text runs');
  assert.equal(clientsRaw.includes('\x001\x00'), false, 'Currency amounts must not trigger UTF-16BE fallback');

  const tbDoc = generateAccountingReportPdf({
    issuedInvoices: SAMPLE_ISSUED,
    receivedInvoices: SAMPLE_RECEIVED,
    manualEntries: SAMPLE_MANUAL,
    clients: SAMPLE_CLIENTS,
    suppliers: SAMPLE_SUPPLIERS,
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31',
    mode: 'sumas_saldos',
    organization: org,
  });
  const tbRaw = Buffer.from(
    tbDoc.output('datauristring').split(',')[1],
    'base64'
  ).toString('latin1');
  assert.ok(tbRaw.includes('DESCRIPCIÓN'), 'Accounting PDF must include accented DESCRIPCIÓN');
  assert.ok(tbRaw.includes('COMPROBACIÓN'), 'Accounting PDF must include accented COMPROBACIÓN');
  assert.equal(tbRaw.includes('\x00D\x00'), false, 'Accounting PDF must not contain broken UTF-16BE text runs');
});

