import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generatePgcJournalEntries,
  generateAccountingSnapshot,
  exportJournalCsv,
  generateGeneralLedger,
  exportGeneralLedgerCsv,
  generateNextSupplierAccountCode,
  generateNextClientAccountCode,
  getPgcAccountName,
  getParent3AccountCode,
  groupTrialBalanceByParent3,
} from './pgcAccounting';
import { calculateModel115, calculateModel111 } from './aeatTaxModels';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';
import {
  buildAccountSearchOptions,
  filterAccountSearchOptions,
} from '../components/AccountSearchCombobox';

test('generatePgcJournalEntries ensures Debe === Haber in every entry without exception', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'FAC-001',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'B12345678',
      activity: 'Actividad General',
      issueDate: '2026-01-10',
      dueDate: '2026-02-10',
      lines: [],
      ivaRate: 21,
      irpfRate: 15, // Has IRPF
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 150,
      totalAmount: 1060, // 1000 + 210 - 150
      status: 'Cobrada', // Triggers cobro entry
      veriFactuLocked: true,
    },
    {
      id: 'inv-rec',
      number: 'REC-001',
      series: 'REC',
      documentType: 'rectificativa',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'B12345678',
      activity: 'Actividad General',
      issueDate: '2026-01-15',
      dueDate: '2026-02-15',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: -300,
      vatTotal: -63,
      irpfTotal: 0,
      totalAmount: -363,
      status: 'Pendiente',
      veriFactuLocked: true,
    },
  ];

  const received: ReceivedInvoice[] = [
    {
      id: 'exp-1',
      number: 'G-001',
      supplierId: 's1',
      supplierName: 'Proveedor 1',
      supplierNif: 'A99999999',
      activity: 'Actividad General',
      issueDate: '2026-01-20',
      accountingDate: '2026-01-20',
      concept: 'Alquiler local',
      pgcAccountCode: '621',
      pgcAccountName: 'Arrendamientos y cánones',
      baseAmount: 800,
      ivaRate: 21,
      irpfRetainedRate: 15,
      status: 'Contabilizada',
      deductible: true,
      deductibleVatPct: 100,
      deductibleExpensePct: 100,
      paymentStatus: 'paid', // Triggers pago entry
    },
  ];

  const entries = generatePgcJournalEntries(issued, received);

  assert.equal(entries.length, 5, 'Should generate 2 emission, 1 credit note, 1 collection and 1 payment entry');

  for (const entry of entries) {
    assert.equal(entry.isBalanced, true, `Entry #${entry.entryNumber} (${entry.concept}) must be balanced`);
    assert.equal(entry.totalDebe, entry.totalHaber, `Debe (${entry.totalDebe}) must match Haber (${entry.totalHaber}) in entry #${entry.entryNumber}`);
  }
});

test('NRV 12ª PGC: Non-deductible VAT is recognized as higher expense in group 6', () => {
  const received: ReceivedInvoice[] = [
    {
      id: 'exp-vehicle',
      number: 'VEH-001',
      supplierId: 's-veh',
      supplierName: 'Gasolinera S.A.',
      supplierNif: 'A12345678',
      activity: 'General',
      issueDate: '2026-02-01',
      accountingDate: '2026-02-01',
      concept: 'Combustible turismo mixto',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 100,
      ivaRate: 21,
      status: 'Contabilizada',
      deductible: true,
      deductibleVatPct: 50, // 50% vehicle rule
      deductibleExpensePct: 50,
      paymentStatus: 'pending',
    },
  ];

  const entries = generatePgcJournalEntries([], received);
  const entry = entries[0];

  // Base: 100 €. Total VAT: 21 €.
  // Deductible VAT: 50% of 21 = 10.50 € (account 472)
  // Non-deductible VAT: 10.50 € (added to account 628: 100 + 10.50 = 110.50 €)
  // Account 410 (Acreedor): 121 €
  const line628 = entry.lines.find((l) => l.accountCode === '628')!;
  const line472 = entry.lines.find((l) => l.accountCode === '472')!;
  const line410 = entry.lines.find((l) => l.accountCode === '410')!;

  assert.equal(line628.debe, 110.5);
  assert.equal(line472.debe, 10.5);
  assert.equal(line410.haber, 121);
  assert.equal(entry.totalDebe, 121);
  assert.equal(entry.totalHaber, 121);
  assert.equal(entry.isBalanced, true);
});

test('generateAccountingSnapshot guarantees Activo === Patrimonio Neto + Pasivo', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'FAC-001',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'B12345678',
      activity: 'General',
      issueDate: '2026-03-01',
      dueDate: '2026-03-31',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1500,
      vatTotal: 315,
      totalAmount: 1815,
      status: 'Cobrada', // Bank +1815, Clientes 0
      veriFactuLocked: true,
    },
    {
      id: 'inv-2',
      number: 'FAC-002',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c2',
      clientName: 'Cliente 2',
      clientNif: 'B22222222',
      activity: 'General',
      issueDate: '2026-03-15',
      dueDate: '2026-04-15',
      lines: [],
      ivaRate: 21,
      irpfRate: 15,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 150,
      totalAmount: 1060,
      status: 'Pendiente', // Clientes +1060, HP Retenciones 473 +150
      veriFactuLocked: true,
    },
    {
      id: 'inv-rec',
      number: 'REC-001',
      series: 'REC',
      documentType: 'rectificativa',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'B12345678',
      activity: 'General',
      issueDate: '2026-03-20',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: -200,
      vatTotal: -42,
      totalAmount: -242,
      status: 'Pendiente', // Clientes -242
      veriFactuLocked: true,
    },
  ];

  const received: ReceivedInvoice[] = [
    {
      id: 'exp-1',
      number: 'G-001',
      supplierId: 's1',
      supplierName: 'Asesoría',
      supplierNif: 'B33333333',
      activity: 'General',
      issueDate: '2026-03-10',
      accountingDate: '2026-03-10',
      concept: 'Gestión mensual',
      pgcAccountCode: '623',
      pgcAccountName: 'Servicios profesionales',
      baseAmount: 400,
      ivaRate: 21,
      irpfRetainedRate: 15,
      status: 'Contabilizada',
      deductible: true,
      deductibleVatPct: 100,
      deductibleExpensePct: 100,
      paymentStatus: 'paid', // Bank -424, 4751 +60
    },
    {
      id: 'exp-2',
      number: 'G-002',
      supplierId: 's2',
      supplierName: 'Software Cloud',
      supplierNif: 'B44444444',
      activity: 'General',
      issueDate: '2026-03-25',
      accountingDate: '2026-03-25',
      concept: 'Servidores cloud',
      pgcAccountCode: '629',
      pgcAccountName: 'Otros servicios',
      baseAmount: 300,
      ivaRate: 21,
      status: 'Contabilizada',
      deductible: true,
      deductibleVatPct: 100,
      deductibleExpensePct: 100,
      paymentStatus: 'pending', // 410 +363
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: issued,
    receivedInvoices: received,
    year: 2026,
    period: '1T',
  });

  // Verify Trial Balance
  assert.equal(snapshot.trialBalance.isBalanced, true);
  assert.equal(snapshot.trialBalance.totalDebit, snapshot.trialBalance.totalCredit);
  assert.equal(snapshot.trialBalance.totalDebitBalance, snapshot.trialBalance.totalCreditBalance);

  // Fundamental Accounting Equation
  const { balanceSheet } = snapshot;
  assert.equal(balanceSheet.isBalanced, true);
  assert.equal(
    balanceSheet.totalActivo,
    balanceSheet.totalPasivoYPatrimonio,
    `Total Activo (${balanceSheet.totalActivo}) must equal Total Pasivo + PN (${balanceSheet.totalPasivoYPatrimonio})`
  );
});

test('generateAccountingSnapshot strictly excludes proforma and albaran', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'prof-1',
      number: 'PROF-001',
      series: 'PROF',
      documentType: 'proforma',
      clientId: 'c1',
      clientName: 'Cliente Proforma',
      clientNif: 'B11111111',
      activity: 'General',
      issueDate: '2026-01-10',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 50000,
      vatTotal: 10500,
      totalAmount: 60500,
      status: 'Pendiente',
      veriFactuLocked: false,
    },
    {
      id: 'alb-1',
      number: 'ALB-001',
      series: 'ALB',
      documentType: 'albaran',
      clientId: 'c2',
      clientName: 'Cliente Albaran',
      clientNif: 'B22222222',
      activity: 'General',
      issueDate: '2026-01-12',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 30000,
      vatTotal: 6300,
      totalAmount: 36300,
      status: 'Pendiente',
      veriFactuLocked: false,
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: issued,
    receivedInvoices: [],
    year: 2026,
    period: 'ALL',
  });

  assert.equal(snapshot.journalEntries.length, 0, 'No journal entries should be created for proformas or albaranes');
  assert.equal(snapshot.profitAndLoss.operatingRevenue, 0);
  assert.equal(snapshot.balanceSheet.totalActivo, 0);
  assert.equal(snapshot.balanceSheet.totalPasivoYPatrimonio, 0);
  assert.equal(snapshot.balanceSheet.isBalanced, true);
});

test('generateAccountingSnapshot protects all financial ratios against NaN and Infinity with empty dataset', () => {
  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    year: 2026,
    period: 'ALL',
  });

  const { financialRatios, balanceSheet } = snapshot;

  assert.equal(Number.isNaN(financialRatios.liquidezGeneral), false);
  assert.equal(Number.isFinite(financialRatios.liquidezGeneral), true);
  assert.equal(financialRatios.liquidezGeneral, 0);

  assert.equal(Number.isNaN(financialRatios.margenNetoPct), false);
  assert.equal(Number.isFinite(financialRatios.margenNetoPct), true);
  assert.equal(financialRatios.margenNetoPct, 0);

  assert.equal(Number.isNaN(financialRatios.periodoMedioCobroDias), false);
  assert.equal(Number.isFinite(financialRatios.periodoMedioCobroDias), true);
  assert.equal(financialRatios.periodoMedioCobroDias, 0);

  assert.equal(Number.isNaN(financialRatios.periodoMedioPagoDias), false);
  assert.equal(Number.isFinite(financialRatios.periodoMedioPagoDias), true);
  assert.equal(financialRatios.periodoMedioPagoDias, 0);

  assert.equal(balanceSheet.isBalanced, true);
  assert.equal(balanceSheet.totalActivo, 0);
  assert.equal(balanceSheet.totalPasivoYPatrimonio, 0);
});

test('exportJournalCsv outputs valid UTF-8 BOM with semicolon separator and DD/MM/YYYY dates', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'FAC-001',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente Uno',
      clientNif: 'B12345678',
      activity: 'General',
      issueDate: '2026-05-15',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
      status: 'Pendiente',
      veriFactuLocked: true,
    },
  ];

  const entries = generatePgcJournalEntries(issued, []);
  const csv = exportJournalCsv(entries);

  assert.equal(csv.charCodeAt(0), 0xfeff, 'Must start with UTF-8 BOM');
  assert.ok(csv.includes('Asiento;Fecha;Cuenta;Descripcion_Cuenta;Concepto;Documento;Debe;Haber'));
  assert.ok(csv.includes('15/05/2026;430;Clientes;Emisión Factura FAC-001;FAC-001;1210,00;0,00'));
});

test('subaccount assignment uses contact account_code in journal entries for emission, cobro, gasto and pago', () => {
  const clients: Contact[] = [
    {
      id: 'client-1',
      name: 'CASA 2A-ODED COHEN',
      nif: 'Y1234567X',
      accountCode: '4300002',
      email: 'oded@example.com',
      address: 'Calle Mayor 1',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'cliente',
    },
  ];

  const suppliers: Contact[] = [
    {
      id: 'sup-1',
      name: 'PROVEEDOR SL',
      nif: 'B99887766',
      accountCode: '4100010',
      email: 'prov@example.com',
      address: 'Poligono Industrial 4',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'proveedor',
    },
  ];

  const issued: IssuedInvoice[] = [
    {
      id: 'inv-oded',
      number: 'FAC-100',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'client-1',
      clientName: 'CASA 2A-ODED COHEN',
      clientNif: 'Y1234567X',
      activity: 'General',
      issueDate: '2026-03-01',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
      status: 'Cobrada',
      veriFactuLocked: true,
    },
  ];

  const received: ReceivedInvoice[] = [
    {
      id: 'exp-prov',
      number: 'EXP-100',
      supplierId: 'sup-1',
      supplierName: 'PROVEEDOR SL',
      supplierNif: 'B99887766',
      activity: 'General',
      issueDate: '2026-03-05',
      accountingDate: '2026-03-05',
      concept: 'Servicios de asesoría',
      pgcAccountCode: '623',
      pgcAccountName: 'Servicios de profesionales independientes',
      baseAmount: 500,
      ivaRate: 21,
      paymentStatus: 'paid',
      deductible: true,
      deductibleVatPct: 100,
      deductibleExpensePct: 100,
      status: 'Contabilizada',
    },
  ];

  const entries = generatePgcJournalEntries(issued, received, 'Todas las actividades', clients, suppliers);

  // Check emission entry
  const emissionEntry = entries.find((e) => e.id === 'entry-inv-inv-oded');
  assert.ok(emissionEntry);
  const clientLine = emissionEntry.lines.find((l) => l.accountCode === '4300002');
  assert.ok(clientLine, 'Should use 4300002 instead of 430');
  assert.equal(clientLine.accountName, '4300002 - CASA 2A-ODED COHEN');
  assert.equal(clientLine.debe, 1210);

  // Check cobro entry
  const cobroEntry = entries.find((e) => e.id === 'entry-pay-inv-oded');
  assert.ok(cobroEntry);
  const cobroClientLine = cobroEntry.lines.find((l) => l.accountCode === '4300002');
  assert.ok(cobroClientLine, 'Cobro entry must credit 4300002');
  assert.equal(cobroClientLine.haber, 1210);

  // Check expense entry
  const expEntry = entries.find((e) => e.id === 'entry-exp-exp-prov');
  assert.ok(expEntry);
  const supLine = expEntry.lines.find((l) => l.accountCode === '4100010');
  assert.ok(supLine, 'Should use 4100010 instead of 410');
  assert.equal(supLine.accountName, '4100010 - PROVEEDOR SL');

  // Check pago entry
  const pagoEntry = entries.find((e) => e.id === 'entry-exppay-exp-prov');
  assert.ok(pagoEntry);
  const pagoSupLine = pagoEntry.lines.find((l) => l.accountCode === '4100010');
  assert.ok(pagoSupLine, 'Pago entry must debit 4100010');
});

test('Balance Sheet properly groups multiple 430* and 410* subaccounts and keeps Activo === Pasivo + Patrimonio Neto', () => {
  const clients: Contact[] = [
    {
      id: 'c1',
      name: 'Cliente Alpha',
      nif: 'A11111111',
      accountCode: '4300001',
      email: 'a@test.com',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'cliente',
    },
    {
      id: 'c2',
      name: 'Cliente Beta',
      nif: 'B22222222',
      accountCode: '4300002',
      email: 'b@test.com',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'cliente',
    },
  ];

  const suppliers: Contact[] = [
    {
      id: 's1',
      name: 'Proveedor Gamma',
      nif: 'G33333333',
      accountCode: '4100005',
      email: 'g@test.com',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'proveedor',
    },
  ];

  const issued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'FAC-1',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente Alpha',
      clientNif: 'A11111111',
      activity: 'General',
      issueDate: '2026-04-10',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 2000,
      vatTotal: 420,
      totalAmount: 2420,
      status: 'Pendiente', // unpaid -> saldo deudor in 4300001
      veriFactuLocked: true,
    },
    {
      id: 'inv-2',
      number: 'FAC-2',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c2',
      clientName: 'Cliente Beta',
      clientNif: 'B22222222',
      activity: 'General',
      issueDate: '2026-04-15',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
      status: 'Pendiente', // unpaid -> saldo deudor in 4300002
      veriFactuLocked: true,
    },
  ];

  const received: ReceivedInvoice[] = [
    {
      id: 'exp-1',
      number: 'EXP-1',
      supplierId: 's1',
      supplierName: 'Proveedor Gamma',
      supplierNif: 'G33333333',
      activity: 'General',
      issueDate: '2026-04-20',
      accountingDate: '2026-04-20',
      concept: 'Mantenimiento',
      pgcAccountCode: '622',
      pgcAccountName: 'Reparaciones y conservación',
      baseAmount: 600,
      ivaRate: 21,
      paymentStatus: 'pending', // unpaid -> saldo acreedor in 4100005
      deductible: true,
      deductibleVatPct: 100,
      deductibleExpensePct: 100,
      status: 'Contabilizada',
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: issued,
    receivedInvoices: received,
    year: 2026,
    period: 'ALL',
    clients,
    suppliers,
  });

  const { balanceSheet, trialBalance } = snapshot;

  assert.equal(balanceSheet.isBalanced, true, 'Balance sheet must balance strictly');
  assert.equal(trialBalance.isBalanced, true, 'Trial balance must balance strictly');

  // Total clients in Activo Corriente -> III. Deudores comerciales (AC-III) grouped cleanly under parent 430 (2420 + 1210 = 3630)
  const debtorsItem = balanceSheet.activoCorriente.find((i) => i.code === 'AC-III');
  assert.ok(debtorsItem);
  assert.equal(debtorsItem.epigrafe, 'III.');
  assert.equal(debtorsItem.amount, 3630);
  assert.equal(debtorsItem.accounts?.length, 1);
  assert.equal(debtorsItem.accounts?.find((a) => a.accountCode === '430')?.amount, 3630);

  // Total creditors + net VAT in Pasivo Corriente -> V. Acreedores comerciales (PC-V): 410 (726) + 475 (504) = 1230
  const creditorsItem = balanceSheet.pasivoCorriente.find((i) => i.code === 'PC-V');
  assert.ok(creditorsItem);
  assert.equal(creditorsItem.epigrafe, 'V.');
  assert.equal(creditorsItem.accounts?.find((a) => a.accountCode === '410')?.amount, 726);
  assert.equal(creditorsItem.accounts?.find((a) => a.accountCode === '475')?.amount, 504);
  assert.equal(creditorsItem.amount, 1230);

  assert.equal(
    balanceSheet.totalActivo,
    balanceSheet.totalPasivoYPatrimonio,
    `Activo (${balanceSheet.totalActivo}) must equal Pasivo+PN (${balanceSheet.totalPasivoYPatrimonio})`
  );
});

test('generateGeneralLedger calculates accurate chronological running balances and closing balances per account', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'FAC-1',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'A11111111',
      activity: 'General',
      issueDate: '2026-01-10',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
      status: 'Cobrada', // Emission on 2026-01-10, cobro on 2026-01-10
      veriFactuLocked: true,
    },
    {
      id: 'inv-2',
      number: 'FAC-2',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente 1',
      clientNif: 'A11111111',
      activity: 'General',
      issueDate: '2026-02-15',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 500,
      vatTotal: 105,
      totalAmount: 605,
      status: 'Pendiente', // Emission only
      veriFactuLocked: true,
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: issued,
    receivedInvoices: [],
    year: 2026,
  });

  const ledger = generateGeneralLedger(snapshot);

  assert.ok(ledger.accounts.length > 0);
  const clientAccount = ledger.accountMap['430'];
  assert.ok(clientAccount, 'Account 430 should exist in General Ledger');

  // Movements in 430:
  // 1. Emission FAC-1: Debe 1210, Haber 0 -> runningBalance 1210 (D)
  // 2. Cobro FAC-1: Debe 0, Haber 1210 -> runningBalance 0 (C)
  // 3. Emission FAC-2: Debe 605, Haber 0 -> runningBalance 605 (D)
  assert.equal(clientAccount.movements.length, 3);
  assert.equal(clientAccount.movements[0].debe, 1210);
  assert.equal(clientAccount.movements[0].runningBalance, 1210);
  assert.equal(clientAccount.movements[0].balanceType, 'D');

  assert.equal(clientAccount.movements[1].haber, 1210);
  assert.equal(clientAccount.movements[1].runningBalance, 0);
  assert.equal(clientAccount.movements[1].balanceType, 'C');

  assert.equal(clientAccount.movements[2].debe, 605);
  assert.equal(clientAccount.movements[2].runningBalance, 605);
  assert.equal(clientAccount.movements[2].balanceType, 'D');

  assert.equal(clientAccount.totalDebit, 1815);
  assert.equal(clientAccount.totalCredit, 1210);
  assert.equal(clientAccount.closingBalance, 605);
  assert.equal(clientAccount.closingBalanceType, 'D');
});

test('exportGeneralLedgerCsv outputs official UTF-8 BOM CSV with semicolons and comma decimals', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-csv',
      number: 'FAC-CSV',
      series: 'FAC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Cliente CSV',
      clientNif: 'A11111111',
      activity: 'General',
      issueDate: '2026-05-20',
      dueDate: '',
      lines: [],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 100,
      vatTotal: 21,
      totalAmount: 121,
      status: 'Pendiente',
      veriFactuLocked: true,
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: issued,
    receivedInvoices: [],
    year: 2026,
  });

  const ledger = generateGeneralLedger(snapshot);
  const csv = exportGeneralLedgerCsv(ledger, '430');

  assert.equal(csv.charCodeAt(0), 0xfeff, 'Must start with UTF-8 BOM');
  assert.ok(csv.includes('Cuenta;Descripcion_Cuenta;Fecha;Asiento;Documento;Concepto;Debe;Haber;Saldo;D_H'));
  assert.ok(csv.includes('430;Clientes;20/05/2026;1;FAC-CSV;Emisión Factura FAC-CSV;121,00;0,00;121,00;D'));
});

test('manual journal entries integrate into snapshot, mayor and maintain double entry balance', () => {
  const manualEntries = [
    {
      id: 'man-1',
      organizationId: 'org-1',
      entryNumber: 'MAN-001',
      entryDate: '2026-01-02',
      concept: 'Constitución y aportación inicial capital',
      documentNumber: 'ESCRITURA-1',
      sourceType: 'manual' as const,
      isManual: true,
      lines: [
        { accountCode: '572', accountName: 'Bancos', debe: 10000, haber: 0 },
        { accountCode: '100', accountName: 'Capital Social', debe: 0, haber: 10000 },
      ],
      totalDebe: 10000,
      totalHaber: 10000,
      createdAt: '2026-01-02T10:00:00Z',
      updatedAt: '2026-01-02T10:00:00Z',
    },
    {
      id: 'man-2',
      organizationId: 'org-1',
      entryNumber: 'MAN-002',
      entryDate: '2026-01-10',
      concept: 'Adquisición de equipamiento informático',
      documentNumber: 'FACT-PC',
      sourceType: 'manual' as const,
      isManual: true,
      lines: [
        { accountCode: '217', accountName: 'Equipos para procesos de información', debe: 2500, haber: 0 },
        { accountCode: '572', accountName: 'Bancos', debe: 0, haber: 2500 },
      ],
      totalDebe: 2500,
      totalHaber: 2500,
      createdAt: '2026-01-10T10:00:00Z',
      updatedAt: '2026-01-10T10:00:00Z',
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
  });

  // Verify journal entries contains manual entries
  assert.equal(snapshot.journalEntries.length, 2);
  assert.equal(snapshot.journalEntries[0].concept, 'Constitución y aportación inicial capital');
  assert.equal(snapshot.journalEntries[0].isManual, true);
  assert.equal(snapshot.journalEntries[0].sourceType, 'manual');

  // Verify trial balance contains accounts 100, 217, 572
  const tb100 = snapshot.trialBalance.rows.find((r) => r.accountCode === '100');
  const tb217 = snapshot.trialBalance.rows.find((r) => r.accountCode === '217');
  const tb572 = snapshot.trialBalance.rows.find((r) => r.accountCode === '572');

  assert.ok(tb100, 'Trial balance must include account 100');
  assert.equal(tb100?.creditBalance, 10000);

  assert.ok(tb217, 'Trial balance must include account 217');
  assert.equal(tb217?.debitBalance, 2500);

  assert.ok(tb572, 'Trial balance must include account 572');
  assert.equal(tb572?.sumDebit, 10000);
  assert.equal(tb572?.sumCredit, 2500);
  assert.equal(tb572?.debitBalance, 7500);

  // Verify Balance Sheet: Activo (2500 Inmovilizado + 7500 Tesorería) = 10000 === Patrimonio Neto (10000 Capital)
  assert.equal(snapshot.balanceSheet.totalActivo, 10000);
  assert.equal(snapshot.balanceSheet.totalPasivoYPatrimonio, 10000);
  assert.equal(snapshot.balanceSheet.isBalanced, true);

  // Verify General Ledger
  const ledger = generateGeneralLedger(snapshot);
  const account217 = ledger.accountMap['217'];
  assert.ok(account217);
  assert.equal(account217.closingBalance, 2500);
  assert.equal(account217.closingBalanceType, 'D');

  const account572 = ledger.accountMap['572'];
  assert.ok(account572);
  assert.equal(account572.closingBalance, 7500);
  assert.equal(account572.closingBalanceType, 'D');
});

test('editing a manual journal entry immediately recalculates snapshot, Balance Sheet, and Libro Mayor', () => {
  const initialEntry = {
    id: 'man-edit-1',
    organizationId: 'org-1',
    entryDate: '2026-02-10',
    concept: 'Nómina Febrero (borrador)',
    documentNumber: 'NOM-2026-02',
    source: 'manual' as const,
    sourceType: 'manual' as const,
    lines: [
      { accountCode: '640', accountName: 'Sueldos y salarios', debit: 2000, credit: 0, debe: 2000, haber: 0 },
      { accountCode: '572', accountName: 'Bancos e instituciones de crédito', debit: 0, credit: 2000, debe: 0, haber: 2000 },
    ],
    totalDebit: 2000,
    totalCredit: 2000,
  };

  const beforeSnap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: [initialEntry],
    year: 2026,
  });

  assert.equal(beforeSnap.profitAndLoss.operatingExpenses, 2000);
  assert.equal(beforeSnap.balanceSheet.isBalanced, true);

  // Simulate editing the manual entry (changing amount + adding IRPF 4751 line)
  const editedEntry = {
    ...initialEntry,
    concept: 'Nómina Febrero (ajustada con retención IRPF)',
    lines: [
      { accountCode: '640', accountName: 'Sueldos y salarios', debit: 2500, credit: 0, debe: 2500, haber: 0 },
      { accountCode: '4751', accountName: 'HP acreedora por retenciones practicadas', debit: 0, credit: 350, debe: 0, haber: 350 },
      { accountCode: '572', accountName: 'Bancos e instituciones de crédito', debit: 0, credit: 2150, debe: 0, haber: 2150 },
    ],
    totalDebit: 2500,
    totalCredit: 2500,
  };

  const afterSnap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: [editedEntry],
    year: 2026,
  });

  assert.equal(afterSnap.profitAndLoss.operatingExpenses, 2500);
  assert.equal(afterSnap.balanceSheet.isBalanced, true);
  assert.equal(afterSnap.balanceSheet.totalActivo, afterSnap.balanceSheet.totalPasivoYPatrimonio);

  const ledger = generateGeneralLedger(afterSnap);
  assert.equal(ledger.accountMap['640'].closingBalance, 2500);
  assert.equal(ledger.accountMap['640'].closingBalanceType, 'D');
  assert.equal(ledger.accountMap['4751'].closingBalance, 350);
  assert.equal(ledger.accountMap['4751'].closingBalanceType, 'H');
  assert.equal(ledger.accountMap['572'].closingBalance, 2150);
  assert.equal(ledger.accountMap['572'].closingBalanceType, 'H');
  assert.equal(ledger.accountMap['640'].movements[0].entryId, 'man-edit-1');
  assert.equal(ledger.accountMap['640'].movements[0].isManual, true);
});

test('editing an issued invoice when VeriFactu is disabled updates accounting entries and preserves sourceRecordId', () => {
  const originalInvoice: IssuedInvoice = {
    id: 'inv-edit-1',
    number: 'CC-2026-0010',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-1',
    clientName: 'Comunidad Sol',
    clientNif: 'H12345678',
    activity: 'General',
    issueDate: '2026-03-01',
    dueDate: '2026-03-31',
    lines: [{ id: 'l1', description: 'Honorarios', quantity: 1, unitPrice: 1000 }],
    ivaRate: 21,
    irpfRate: 0,
    status: 'Pendiente',
    veriFactuLocked: false,
  };

  const editedInvoice: IssuedInvoice = {
    ...originalInvoice,
    number: 'CC-2026-0099',
    lines: [{ id: 'l1', description: 'Honorarios actualizados', quantity: 1, unitPrice: 1500 }],
    status: 'Cobrada',
  };

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [editedInvoice],
    receivedInvoices: [],
    year: 2026,
  });

  assert.equal(snapshot.journalEntries.length, 2); // Emission + Cobro
  assert.equal(snapshot.journalEntries[0].documentNumber, 'CC-2026-0099');
  assert.equal(snapshot.journalEntries[0].sourceRecordId, 'inv-edit-1');
  assert.equal(snapshot.profitAndLoss.operatingRevenue, 1500);
  assert.equal(snapshot.balanceSheet.isBalanced, true);

  const ledger = generateGeneralLedger(snapshot);
  assert.equal(ledger.accountMap['430'].closingBalance, 0);
  assert.equal(ledger.accountMap['430'].movements[0].sourceRecordId, 'inv-edit-1');
  assert.equal(ledger.accountMap['572'].closingBalance, 1815);
});

test('buildAccountSearchOptions and filterAccountSearchOptions match PGC codes, account names, contacts and NIFs', () => {
  const clients: Contact[] = [
    {
      id: 'c-1',
      name: 'Comunidad Alcalá 42',
      nif: 'H28491023',
      accountCode: '4300002',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'cliente',
    },
  ];
  const suppliers: Contact[] = [
    {
      id: 's-1',
      name: 'Gestoría Norte SL',
      nif: 'B99887762',
      accountCode: '4100010',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 15,
      status: 'Activo',
      historicalVolume: 0,
      kind: 'proveedor',
    },
  ];

  const options = buildAccountSearchOptions({
    clients,
    suppliers,
    accounts: [
      { accountCode: '5720001', accountName: 'Banco Sabadell Cuenta Operativa' },
    ],
  });

  // Search by subaccount code
  const bySubaccount = filterAccountSearchOptions(options, '4300002');
  assert.ok(bySubaccount.some((o) => o.accountCode === '4300002' && o.accountName.includes('Alcalá 42')));

  // Search by supplier NIF
  const byNif = filterAccountSearchOptions(options, 'B99887762');
  assert.ok(byNif.some((o) => o.accountCode === '4100010' && o.accountName.includes('Gestoría Norte')));

  // Search by PGC account code
  const byPgcCode = filterAccountSearchOptions(options, '623');
  assert.ok(byPgcCode.some((o) => o.accountCode === '623'));

  // Search by PGC account name (accent-insensitive)
  const byPgcName = filterAccountSearchOptions(options, 'arrendamientos');
  assert.ok(byPgcName.some((o) => o.accountCode === '621'));

  // Search by custom ledger subaccount
  const byLedger = filterAccountSearchOptions(options, 'sabadell');
  assert.ok(byLedger.some((o) => o.accountCode === '5720001'));
});

test('generateNextSupplierAccountCode handles empty list, 7-digit, 8-digit, and 600 merchandise purchases deterministically', () => {
  const makeSupplier = (id: string, accountCode?: string): Contact => ({
    id,
    kind: 'proveedor',
    name: `Proveedor ${id}`,
    nif: `B000000${id}`,
    accountCode,
    email: '',
    address: '',
    activity: 'General',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  });

  // Empty list -> 8-digit default 41000001
  assert.equal(generateNextSupplierAccountCode([]), '41000001');
  assert.equal(generateNextSupplierAccountCode([], '629'), '41000001');

  // Merchandise purchase (600) -> 40000001
  assert.equal(generateNextSupplierAccountCode([], '600'), '40000001');

  // Existing 7-digit codes (4100014 -> 4100015)
  const sevenDigitSuppliers = [
    makeSupplier('1', '4100001'),
    makeSupplier('2', '4100014'),
  ];
  assert.equal(generateNextSupplierAccountCode(sevenDigitSuppliers, '623'), '4100015');

  // Existing 8-digit codes (41000002 -> 41000003)
  const eightDigitSuppliers = [
    makeSupplier('1', '41000001'),
    makeSupplier('2', '41000002'),
  ];
  assert.equal(generateNextSupplierAccountCode(eightDigitSuppliers, '629'), '41000003');

  // Merchandise 600 ignores 410* subaccounts and starts 40000001 (or increments existing 400*)
  assert.equal(generateNextSupplierAccountCode(eightDigitSuppliers, '600'), '40000001');
  const with400 = [...eightDigitSuppliers, makeSupplier('3', '40000004')];
  assert.equal(generateNextSupplierAccountCode(with400, '600'), '40000005');
});

test('generatePgcJournalEntries credits individual 410xxxx subaccount after auto-assigning supplier accountCode', () => {
  const existingSuppliers: Contact[] = [
    {
      id: 'sup-1',
      kind: 'proveedor',
      name: 'Proveedor Inicial SL',
      nif: 'B11111111',
      accountCode: '41000001',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  // Simulate auto-creating a new supplier on expense save
  const autoCode = generateNextSupplierAccountCode(existingSuppliers, '629');
  assert.equal(autoCode, '41000002');

  const autoCreatedSupplier: Contact = {
    id: 'sup-auto-2',
    kind: 'proveedor',
    name: 'Cloud Hosting España SL',
    nif: 'B22222222',
    accountCode: autoCode,
    email: '',
    address: '',
    activity: 'General',
    defaultIva: 21,
    defaultIrpf: 0,
    status: 'Activo',
    historicalVolume: 0,
  };

  const expense: ReceivedInvoice = {
    id: 'rec-auto-1',
    number: 'CH-2026-009',
    supplierId: autoCreatedSupplier.id,
    supplierName: autoCreatedSupplier.name,
    supplierNif: autoCreatedSupplier.nif,
    activity: 'General',
    issueDate: '2026-06-10',
    accountingDate: '2026-06-10',
    concept: 'Servidor mensual',
    pgcAccountCode: '629',
    pgcAccountName: 'Otros servicios',
    baseAmount: 100,
    ivaRate: 21,
    irpfRetainedRate: 0,
    status: 'Pendiente',
    deductible: true,
    deductibleVatPct: 100,
    deductibleExpensePct: 100,
    paymentStatus: 'pending',
  };

  const allSuppliers = [...existingSuppliers, autoCreatedSupplier];
  const entries = generatePgcJournalEntries([], [expense], 'Todas las actividades', [], allSuppliers);

  const expEntry = entries.find((e) => e.id === 'entry-exp-rec-auto-1');
  assert.ok(expEntry, 'Expense journal entry must be generated');
  assert.equal(expEntry.isBalanced, true);

  const creditLine = expEntry.lines.find((l) => l.haber > 0);
  assert.ok(creditLine, 'Credit line must exist');
  assert.equal(creditLine.accountCode, '41000002', 'Must credit individual 41000002 instead of generic 410');
  assert.equal(creditLine.accountName, '41000002 - Cloud Hosting España SL');
  assert.equal(creditLine.haber, 121);
  assert.equal(
    expEntry.lines.some((l) => l.accountCode === '410'),
    false,
    'Generic 410 must not be used when supplier has an individual subaccount'
  );
});

test('generatePgcJournalEntries uses paidAt date for issued invoice collection entry (572 -> 430)', () => {
  const paidInvoice: IssuedInvoice = {
    id: 'inv-paid-at-1',
    number: 'CC-2026-0099',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-paid-1',
    clientName: 'Comunidad Sol',
    clientNif: 'H99887766',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-11-10',
    dueDate: '2026-12-10',
    paidAt: '2026-12-09T16:45:00.000Z',
    lines: [{ id: 'l1', description: 'Cuota', quantity: 1, unitPrice: 500 }],
    ivaRate: 21,
    irpfRate: 0,
    taxBase: 500,
    vatTotal: 105,
    irpfTotal: 0,
    totalAmount: 605,
    status: 'Cobrada',
    veriFactuLocked: false,
  };

  const entries = generatePgcJournalEntries([paidInvoice], [], 'Todas las actividades', [
    {
      id: 'cli-paid-1',
      kind: 'cliente',
      name: 'Comunidad Sol',
      nif: 'H99887766',
      accountCode: '4300009',
      email: '',
      address: '',
      activity: 'Contabilidad Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ]);

  const emission = entries.find((e) => e.id === 'entry-inv-inv-paid-at-1');
  const cobro = entries.find((e) => e.id === 'entry-pay-inv-paid-at-1');
  assert.ok(emission);
  assert.ok(cobro);
  assert.equal(emission.date, '2026-11-10');
  assert.equal(cobro.date, '2026-12-09', 'Collection entry must use paidAt YYYY-MM-DD');
  assert.equal(cobro.lines[0].accountCode, '572');
  assert.equal(cobro.lines[0].debe, 605);
  assert.equal(cobro.lines[1].accountCode, '4300009');
  assert.equal(cobro.lines[1].haber, 605);
});

test('generateNextSupplierAccountCode advances 4100050 -> 4100051 and avoids collisions with manualEntries account codes', () => {
  const suppliers: Contact[] = [
    {
      id: 'sup-50',
      kind: 'proveedor',
      name: 'Proveedor Cincuenta SL',
      nif: 'B50505050',
      accountCode: '4100050',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  // Without manual entries -> next free correlative is 4100051
  assert.equal(generateNextSupplierAccountCode(suppliers, '629', []), '4100051');

  // If 4100051 is already used in a manual journal entry -> skips directly to 4100052
  assert.equal(
    generateNextSupplierAccountCode(suppliers, '629', ['4100051', '572']),
    '4100052'
  );

  // Client correlative generator 4300010 -> 4300011 (skipping 4300011 if present in manualEntries)
  const clients: Contact[] = [
    {
      id: 'cli-10',
      kind: 'cliente',
      name: 'Cliente Diez SL',
      nif: 'B10101010',
      accountCode: '4300010',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];
  assert.equal(generateNextClientAccountCode(clients, []), '4300011');
  assert.equal(generateNextClientAccountCode(clients, ['4300011']), '4300012');
});

test('generatePgcJournalEntries generates received expense payment entry (410xxxx -> 572) on exact user-chosen paidAt date', () => {
  const paidExpense: ReceivedInvoice = {
    id: 'exp-paid-date-1',
    number: 'PROV-2026-44',
    supplierId: 'sup-51',
    supplierName: 'Notaría Central',
    supplierNif: 'B51515151',
    activity: 'General',
    issueDate: '2026-11-05',
    accountingDate: '2026-11-05',
    concept: 'Escritura pública',
    pgcAccountCode: '623',
    pgcAccountName: 'Servicios de profesionales independientes',
    baseAmount: 200,
    ivaRate: 21,
    irpfRetainedRate: 0,
    status: 'Contabilizada',
    deductible: true,
    paymentStatus: 'paid',
    paidAt: '2026-12-14T12:00:00.000Z',
    paymentMethod: 'Transferencia bancaria',
  };

  const entries = generatePgcJournalEntries(
    [],
    [paidExpense],
    'Todas las actividades',
    [],
    [
      {
        id: 'sup-51',
        kind: 'proveedor',
        name: 'Notaría Central',
        nif: 'B51515151',
        accountCode: '4100051',
        email: '',
        address: '',
        activity: 'General',
        defaultIva: 21,
        defaultIrpf: 0,
        status: 'Activo',
        historicalVolume: 0,
      },
    ]
  );

  const registro = entries.find((e) => e.id === 'entry-exp-exp-paid-date-1');
  const pago = entries.find((e) => e.id === 'entry-exppay-exp-paid-date-1');
  assert.ok(registro);
  assert.ok(pago);
  assert.equal(registro.date, '2026-11-05');
  assert.equal(pago.date, '2026-12-14', 'Payment entry must use custom paidAt date');
  assert.equal(pago.lines[0].accountCode, '4100051');
  assert.equal(pago.lines[0].debe, 242);
  assert.equal(pago.lines[1].accountCode, '572');
  assert.equal(pago.lines[1].haber, 242);
});

test('getPgcAccountName resolves exact codes and 4-digit/3-digit prefixes for 7+ digit subaccounts', () => {
  assert.equal(getPgcAccountName('2210000'), 'Inversiones en construcciones (2210000)');
  assert.equal(getPgcAccountName('5720001'), 'Bancos e instituciones de crédito c/c (5720001)');
  assert.equal(getPgcAccountName('4750000'), 'H.P., acreedora por IVA (Mod. 303) (4750000)');
  assert.equal(getPgcAccountName('2060001'), 'Aplicaciones informáticas (2060001)');
  assert.equal(getPgcAccountName('6400001'), 'Sueldos y salarios (6400001)');
  assert.equal(getPgcAccountName('2820001'), 'Amortización acumulada de las inversiones inmobiliarias (2820001)');
});

test('Spanish PGC Balance Sheet classifies all official masses & epígrafes accurately and balances strictly across ALL, 1T, 2T, and 3T (YTD)', () => {
  const manualEntries: ManualJournalEntry[] = [
    // Opening entry (1T - 2026-01-01):
    // Activo:
    //   2170001 Equipos inf. +2500, 2810001 Amort. acum. -500  => ANC-II = 2000
    //   2210000 Inversiones en construcciones +50000           => ANC-III = 50000
    //   4070001 Anticipos a proveedores +1500                  => AC-II = 1500
    //   4300001 Clientes +4000                                 => AC-III = 4000
    //   5700001 Caja +1000, 5720001 Bancos +11500              => AC-VII = 12500
    //   TOTAL ACTIVO APERTURA = 2000 + 50000 + 1500 + 4000 + 12500 = 70000
    // Pasivo + PN:
    //   1000000 Capital social +40000                          => PN-I = 40000
    //   1200000 Remanente +3000, 1210000 Res. neg. -1000       => PN-V = 2000
    //   1700001 Deudas LP entidades crédito +20000             => PNC-II = 20000
    //   4000001 Proveedores +5000, 4100001 Acreedores +3000    => PC-V = 8000
    //   TOTAL PN + PASIVO APERTURA = 40000 + 2000 + 20000 + 8000 = 70000
    {
      id: 'man-open-2026',
      organizationId: 'org-1',
      entryDate: '2026-01-01',
      date: '2026-01-01',
      concept: 'Asiento de apertura 2026',
      documentNumber: 'AP-2026',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '2170001', accountName: 'Equipos informáticos', debit: 2500, credit: 0 },
        { accountCode: '2810001', accountName: 'Amortización acumulada IM', debit: 0, credit: 500 },
        { accountCode: '2210000', accountName: 'Inversiones en construcciones', debit: 50000, credit: 0 },
        { accountCode: '4070001', accountName: 'Anticipos a proveedores', debit: 1500, credit: 0 },
        { accountCode: '4300001', accountName: '4300001 - Comunidad Norte', debit: 4000, credit: 0 },
        { accountCode: '5700001', accountName: 'Caja euros', debit: 1000, credit: 0 },
        { accountCode: '5720001', accountName: 'Banco Principal', debit: 11500, credit: 0 },
        { accountCode: '1000000', accountName: 'Capital social', debit: 0, credit: 40000 },
        { accountCode: '1200000', accountName: 'Remanente', debit: 0, credit: 3000 },
        { accountCode: '1210000', accountName: 'Resultados negativos', debit: 1000, credit: 0 },
        { accountCode: '1700001', accountName: 'Préstamo hipotecario LP', debit: 0, credit: 20000 },
        { accountCode: '4000001', accountName: '4000001 - Proveedor Uno', debit: 0, credit: 5000 },
        { accountCode: '4100001', accountName: '4100001 - Acreedor Dos', debit: 0, credit: 3000 },
      ],
    },
    // Q2 entry (2026-05-10): Service revenue +1000, VAT +210, Bank +1210, plus sales return 708 (-100)
    {
      id: 'man-q2-rev',
      organizationId: 'org-1',
      entryDate: '2026-05-10',
      date: '2026-05-10',
      concept: 'Ingresos 2T con devolución comercial',
      documentNumber: 'V-Q2',
      source: 'manual',
      sourceType: 'manual',
      lines: [
        { accountCode: '5720001', accountName: 'Banco Principal', debit: 1089, credit: 0 },
        { accountCode: '7080000', accountName: 'Devoluciones de ventas', debit: 100, credit: 0 },
        { accountCode: '7050000', accountName: 'Prestaciones de servicios', debit: 0, credit: 1000 },
        { accountCode: '4770000', accountName: 'IVA repercutido', debit: 0, credit: 189 },
      ],
    },
    // Q3 entry (2026-08-15): Salary expense 640 (+2000) paid by bank
    {
      id: 'man-q3-exp',
      organizationId: 'org-1',
      entryDate: '2026-08-15',
      date: '2026-08-15',
      concept: 'Nómina agosto',
      documentNumber: 'NOM-08',
      source: 'manual',
      sourceType: 'manual',
      lines: [
        { accountCode: '6400001', accountName: 'Sueldos y salarios', debit: 2000, credit: 0 },
        { accountCode: '5720001', accountName: 'Banco Principal', debit: 0, credit: 2000 },
      ],
    },
  ];

  // Check strict balance across ALL, 1T, 2T, and 3T
  for (const period of ['1T', '2T', '3T', 'ALL'] as const) {
    const snap = generateAccountingSnapshot({
      issuedInvoices: [],
      receivedInvoices: [],
      manualEntries,
      year: 2026,
      period,
    });
    assert.equal(snap.balanceSheet.isBalanced, true, `Balance must balance strictly in ${period}`);
    assert.equal(
      snap.balanceSheet.totalActivo,
      snap.balanceSheet.totalPasivoYPatrimonio,
      `Activo (${snap.balanceSheet.totalActivo}) === PN+Pasivo (${snap.balanceSheet.totalPasivoYPatrimonio}) in ${period}`
    );
    assert.equal(
      snap.balanceSheet.totalActivo,
      Math.round((snap.balanceSheet.totalActivoNoCorriente + snap.balanceSheet.totalActivoCorriente) * 100) / 100
    );
    assert.equal(
      snap.balanceSheet.totalPasivoYPatrimonio,
      Math.round(
        (snap.balanceSheet.totalPatrimonioNeto +
          snap.balanceSheet.totalPasivoNoCorriente +
          snap.balanceSheet.totalPasivoCorriente) *
          100
      ) / 100
    );
  }

  // Verify 2T specifically: Balance Sheet is YTD (keeps opening Fixed Assets & Capital from 1T + Q2 profit 900)
  // while PyG shows Q2 net revenue (1000 - 100 return = 900)
  const snapQ2 = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
    period: '2T',
  });
  assert.equal(snapQ2.profitAndLoss.operatingRevenue, 900, 'PyG must deduct 708 debit return from 705 revenue');
  assert.equal(snapQ2.profitAndLoss.netOperatingProfit, 900);

  const bs = snapQ2.balanceSheet;
  // Activo No Corriente: II. Inmovilizado material (2500 - 500 = 2000) + III. Inversiones inmobiliarias (50000) = 52000
  assert.equal(bs.totalActivoNoCorriente, 52000);
  assert.equal(bs.activoNoCorriente.find((i) => i.code === 'ANC-II')?.amount, 2000);
  assert.equal(bs.activoNoCorriente.find((i) => i.code === 'ANC-III')?.amount, 50000);

  // Activo Corriente: II. Existencias (4070001 = 1500), III. Deudores (4300001 = 4000), VII. Efectivo (1000 + 11500 + 1089 = 13589)
  assert.equal(bs.activoCorriente.find((i) => i.code === 'AC-II')?.amount, 1500);
  assert.equal(bs.activoCorriente.find((i) => i.code === 'AC-III')?.amount, 4000);
  assert.equal(bs.activoCorriente.find((i) => i.code === 'AC-VII')?.amount, 13589);
  assert.equal(bs.totalActivoCorriente, 19089);
  assert.equal(bs.totalActivo, 71089);

  // Patrimonio Neto: I. Capital (40000), V. Resultados ejercicios anteriores (3000 - 1000 = 2000), VII. Resultado ejercicio (+900)
  assert.equal(bs.patrimonioNeto.find((i) => i.code === 'PN-I')?.amount, 40000);
  assert.equal(bs.patrimonioNeto.find((i) => i.code === 'PN-V')?.amount, 2000);
  assert.equal(bs.patrimonioNeto.find((i) => i.code === 'PN-VII')?.amount, 900);
  assert.equal(bs.totalPatrimonioNeto, 42900);

  // Pasivo No Corriente: II. Deudas a largo plazo (1700001 = 20000)
  assert.equal(bs.pasivoNoCorriente.find((i) => i.code === 'PNC-II')?.amount, 20000);
  assert.equal(bs.totalPasivoNoCorriente, 20000);

  // Pasivo Corriente: V. Acreedores comerciales (5000 + 3000 + 189 VAT = 8189)
  assert.equal(bs.pasivoCorriente.find((i) => i.code === 'PC-V')?.amount, 8189);
  assert.equal(bs.totalPasivoCorriente, 8189);
  assert.equal(bs.totalPasivoYPatrimonio, 71089);

  // Endeudamiento includes Pasivo No Corriente + Pasivo Corriente: (20000 + 8189) / 71089 * 100 = 39.65%
  assert.equal(snapQ2.financialRatios.endeudamientoPct, 39.65);

  // Verify Modelo 115 recognizes 621* subaccounts (e.g. 6210001) and Modelo 111 excludes them
  const rentSubaccountExpense: ReceivedInvoice = {
    id: 'rent-621-sub',
    number: 'ALQ-2026-01',
    supplierId: 'sup-landlord',
    supplierName: 'Arrendador Inmuebles SL',
    supplierNif: 'B12341234',
    activity: 'General',
    issueDate: '2026-02-01',
    accountingDate: '2026-02-01',
    concept: 'Alquiler oficina febrero',
    pgcAccountCode: '6210001',
    pgcAccountName: 'Arrendamientos y cánones (6210001)',
    baseAmount: 1000,
    ivaRate: 21,
    irpfRetainedRate: 15,
    status: 'Contabilizada',
    deductible: true,
    paymentStatus: 'paid',
  };
  const m115 = calculateModel115({
    issuedInvoices: [],
    receivedInvoices: [rentSubaccountExpense],
    year: 2026,
    quarter: '1T',
  });
  assert.equal(m115.perceptores, 1);
  assert.equal(m115.baseRetenciones, 1000);
  assert.equal(m115.retencionesIngresadas, 150);

  const m111 = calculateModel111({
    issuedInvoices: [],
    receivedInvoices: [rentSubaccountExpense],
    year: 2026,
    quarter: '1T',
  });
  assert.equal(m111.perceptores, 0, 'Model 111 must not double-count 621* rent withholdings');
});

test('Account 410 classifies solely in Pasivo Corriente (137,53 € for 44.088,61 Haber vs 43.951,08 Debe) and groups all 7-digit subaccounts by 3-digit parent across P&L, Balance, Trial Balance, and Mayor', () => {
  // Real-world scenario: multiple 410xxxx subaccounts where one has a temporary debit balance (overpayment/advance)
  // while total 410 Haber (44.088,61) > total 410 Debe (43.951,08) -> net credit = 137,53 €
  const manualEntries: ManualJournalEntry[] = [
    {
      id: 'e-410-1',
      organizationId: 'org-1',
      date: '2026-02-01',
      entryDate: '2026-02-01',
      concept: 'Gastos reparación subcuenta 6220001 y 6220002',
      documentNumber: 'G-01',
      source: 'imported',
      lines: [
        { accountCode: '6220001', accountName: 'Reparaciones A', debit: 20000.0, credit: 0 },
        { accountCode: '6220002', accountName: 'Reparaciones B', debit: 24088.61, credit: 0 },
        { accountCode: '4100001', accountName: '4100001 - Acreedor Uno', debit: 0, credit: 19000.0 },
        { accountCode: '4100002', accountName: '4100002 - Acreedor Dos', debit: 0, credit: 25088.61 },
      ],
    },
    {
      id: 'e-410-2',
      organizationId: 'org-1',
      date: '2026-02-15',
      entryDate: '2026-02-15',
      concept: 'Pagos a acreedores (4100001 queda deudor en 1000 y 4100002 acreedor en 1137,53)',
      documentNumber: 'P-01',
      source: 'imported',
      lines: [
        { accountCode: '4100001', accountName: '4100001 - Acreedor Uno', debit: 20000.0, credit: 0 },
        { accountCode: '4100002', accountName: '4100002 - Acreedor Dos', debit: 23951.08, credit: 0 },
        { accountCode: '5720001', accountName: 'Banco Principal', debit: 0, credit: 43951.08 },
      ],
    },
    {
      id: 'e-rev-1',
      organizationId: 'org-1',
      date: '2026-02-20',
      entryDate: '2026-02-20',
      concept: 'Cobros de ventas subcuentas 7000001 y 7000002',
      documentNumber: 'V-01',
      source: 'imported',
      lines: [
        { accountCode: '5720001', accountName: 'Banco Principal', debit: 50000.0, credit: 0 },
        { accountCode: '7000001', accountName: 'Ventas A', debit: 0, credit: 30000.0 },
        { accountCode: '7000002', accountName: 'Ventas B', debit: 0, credit: 20000.0 },
      ],
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
    period: 'ALL',
    groupByParent3: true,
  });

  // 1. Strict double-entry & Balance Sheet equation
  assert.equal(snapshot.trialBalance.isBalanced, true);
  assert.equal(snapshot.balanceSheet.isBalanced, true);
  assert.equal(snapshot.balanceSheet.totalActivo, snapshot.balanceSheet.totalPasivoYPatrimonio);

  // 2. Account 410 MUST appear ONLY in Pasivo Corriente (PC-V) with exact 137.53 €, NEVER in Activo Corriente
  const pcV = snapshot.balanceSheet.pasivoCorriente.find((i) => i.code === 'PC-V');
  assert.ok(pcV, 'PC-V must exist in Pasivo Corriente');
  const acc410InPc = pcV.accounts?.find((a) => a.accountCode === '410');
  assert.ok(acc410InPc, '410 must be listed as a single 3-digit parent account in PC-V');
  assert.equal(acc410InPc.amount, 137.53);

  const any410InActivo = [
    ...snapshot.balanceSheet.activoCorriente,
    ...snapshot.balanceSheet.activoNoCorriente,
  ].some((item) => item.accounts?.some((a) => a.accountCode.startsWith('410')));
  assert.equal(any410InActivo, false, '410 must NEVER appear duplicated in Activo Corriente');

  // 3. P&L grouped cleanly by 3-digit parent (622 and 700)
  assert.equal(snapshot.profitAndLoss.revenueBreakdown.length, 1);
  assert.equal(snapshot.profitAndLoss.revenueBreakdown[0].code, '700');
  assert.equal(snapshot.profitAndLoss.revenueBreakdown[0].amount, 50000);
  assert.equal(snapshot.profitAndLoss.expenseBreakdown.length, 1);
  assert.equal(snapshot.profitAndLoss.expenseBreakdown[0].code, '622');
  assert.equal(snapshot.profitAndLoss.expenseBreakdown[0].amount, 44088.61);

  // 4. Trial Balance and General Ledger grouped by 3-digit parent
  assert.equal(getParent3AccountCode('4100002'), '410');
  const tb410 = snapshot.trialBalance.rows.find((r) => r.accountCode === '410');
  assert.ok(tb410);
  assert.equal(tb410.sumDebit, 43951.08);
  assert.equal(tb410.sumCredit, 44088.61);
  assert.equal(tb410.creditBalance, 137.53);

  const groupedLedger = generateGeneralLedger(snapshot, { groupByParent3: true });
  assert.ok(groupedLedger.accountMap['410']);
  assert.equal(groupedLedger.accountMap['410'].closingBalance, 137.53);
  assert.equal(groupedLedger.accountMap['410'].closingBalanceType, 'H');
  assert.ok(groupedLedger.accountMap['572']);
  assert.equal(groupedLedger.accountMap['572'].closingBalance, 6048.92);

  // Also test groupTrialBalanceByParent3 helper on an ungrouped snapshot
  const detailedSnap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
    groupByParent3: false,
  });
  const regroupped = groupTrialBalanceByParent3(detailedSnap.trialBalance);
  assert.equal(regroupped.isBalanced, true);
  assert.equal(regroupped.rows.find((r) => r.accountCode === '410')?.creditBalance, 137.53);

  // 5. Net debit 410 edge case -> reclassified to AC-II (407 Anticipos a proveedores), never AC-III
  const debitOnly410Snap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: [
      {
        id: 'e-410-adv',
        organizationId: 'org-1',
        date: '2026-03-01',
        entryDate: '2026-03-01',
        concept: 'Anticipo pagado a acreedor',
        source: 'manual',
        lines: [
          { accountCode: '4100009', accountName: 'Acreedor Anticipo', debit: 300, credit: 0 },
          { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 300 },
        ],
      },
    ],
    year: 2026,
  });
  assert.equal(debitOnly410Snap.balanceSheet.isBalanced, true);
  const acII = debitOnly410Snap.balanceSheet.activoCorriente.find((i) => i.code === 'AC-II');
  assert.equal(acII?.amount, 300);
  assert.equal(acII?.accounts?.find((a) => a.accountCode === '407')?.amount, 300);
  const acIII = debitOnly410Snap.balanceSheet.activoCorriente.find((i) => i.code === 'AC-III');
  assert.equal(acIII, undefined, '410 net debit must not go to AC-III');
});








test('generateAccountingSnapshot keeps entryNumber immutable across ALL and quarterly (1T/2T) views and enriches 4300XXX client names', () => {
  const clients: Contact[] = [
    {
      id: 'cli-46',
      kind: 'cliente',
      name: '46 C Juan Mateo Ordoñez',
      nif: '12345678Z',
      accountCode: '4300046',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];
  const manualEntries = [
    {
      id: 'e-q1',
      organizationId: 'org-1',
      date: '2026-01-15',
      entryDate: '2026-01-15',
      concept: 'Asiento 1T',
      source: 'imported' as const,
      lines: [
        { accountCode: '572', accountName: 'Bancos', debit: 100, credit: 0 },
        { accountCode: '705', accountName: 'Ingresos', debit: 0, credit: 100 },
      ],
    },
    {
      id: 'e-q2',
      organizationId: 'org-1',
      date: '2026-04-20',
      entryDate: '2026-04-20',
      concept: 'Asiento 2T cliente 46',
      source: 'imported' as const,
      lines: [
        { accountCode: '4300046', accountName: 'Cuenta 4300046', debit: 300, credit: 0 },
        { accountCode: '705', accountName: 'Ingresos', debit: 0, credit: 300 },
      ],
    },
  ];

  const allSnap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    clients,
    year: 2026,
    period: 'ALL',
    customRules: { client430LeadingNumberMapping: true },
  });
  const q2Snap = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    clients,
    year: 2026,
    period: '2T',
    customRules: { client430LeadingNumberMapping: true },
  });

  assert.equal(allSnap.journalEntries.length, 2);
  assert.equal(allSnap.journalEntries[0].entryNumber, 1);
  assert.equal(allSnap.journalEntries[1].entryNumber, 2);

  // In 2T, the entry keeps entryNumber === 2 (not reset to 1!)
  assert.equal(q2Snap.journalEntries.length, 1);
  assert.equal(q2Snap.journalEntries[0].entryNumber, 2);
  assert.equal(q2Snap.allYearJournalEntries?.length, 2);
  assert.equal(q2Snap.journalEntries[0].lines[0].accountName, '4300046 · 46 C Juan Mateo Ordoñez');
});

test('getPgcAccountName, generateAccountingSnapshot and generateGeneralLedger honor customAccountNames (e.g. 701) and preserve entryNumber across date sorting', () => {
  const customAccountNames = {
    '701': 'Venta de productos terminados',
    '7000001': 'Cuotas ordinarias',
  };

  assert.equal(getPgcAccountName('701', customAccountNames), 'Venta de productos terminados');
  assert.equal(getPgcAccountName('7000001', customAccountNames), 'Cuotas ordinarias');
  assert.equal(getPgcAccountName('7010002', customAccountNames), 'Venta de productos terminados (7010002)');

  const manualEntries: ManualJournalEntry[] = [
    {
      id: 'm-1',
      date: '2026-01-10',
      entryDate: '2026-01-10',
      concept: 'Venta producto A',
      source: 'manual',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debit: 500, credit: 0 },
        { accountCode: '701', accountName: 'Ingresos', debit: 0, credit: 500 },
      ],
    },
    {
      id: 'm-2',
      date: '2026-03-15',
      entryDate: '2026-03-15',
      concept: 'Cuota ordinaria',
      source: 'manual',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debit: 200, credit: 0 },
        { accountCode: '7000001', accountName: 'Ingresos', debit: 0, credit: 200 },
      ],
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
    customRules: { customAccountNames },
  });

  const ledger = generateGeneralLedger(snapshot, { customAccountNames });
  assert.equal(ledger.accountMap['701']?.accountName, 'Venta de productos terminados');
  assert.equal(ledger.accountMap['7000001']?.accountName, 'Cuotas ordinarias');

  // Descending date sort preserves immutable annual entryNumber
  const descSorted = [...snapshot.journalEntries].sort((a, b) => b.date.localeCompare(a.date));
  assert.equal(descSorted[0].entryNumber, 2);
  assert.equal(descSorted[1].entryNumber, 1);
});
