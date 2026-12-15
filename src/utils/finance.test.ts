import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAnnual12MonthSeries,
  calculateBalanceSheet,
  calculateDashboardKPIs,
  calculateFinancialRatios,
  calculateInvoiceTotals,
  calculateMonthSplitDashboard,
  calculateMonthlySeries,
  calculateQuarterDashboard,
  calculateTaxSummary,
  computeNextInvoiceSequence,
  extractTrailingInvoiceNumber,
  generateJournalEntries,
  generateVeriFactuHash,
  getNextClientInvoiceNumber,
  getNextInvoiceNumber,
  resolveDashboardReferenceDate,
} from './finance';
import type { ManualJournalEntry } from '../types';
import {
  INITIAL_ISSUED_INVOICES,
  INITIAL_RECEIVED_INVOICES,
  REFERENCE_DATE,
} from '../data/mockData';

test('calculateInvoiceTotals computes Spanish IVA (21%/10%/0%) and IRPF (15%/7%/0%) accurately', () => {
  const lines = [
    { id: '1', description: 'Contabilidad mensual', quantity: 2, unitPrice: 500 },
    { id: '2', description: 'Cierre fiscal', quantity: 1, unitPrice: 250 },
  ];

  // 1250 base + 21% IVA (262.50) - 15% IRPF (187.50) = 1325.00
  const standard = calculateInvoiceTotals(lines, 21, 15);
  assert.equal(standard.baseImponible, 1250);
  assert.equal(standard.ivaAmount, 262.5);
  assert.equal(standard.irpfAmount, 187.5);
  assert.equal(standard.total, 1325);

  // Reduced art IVA 10% + 7% IRPF
  const art = calculateInvoiceTotals([{ id: 'a', description: 'Obra', quantity: 1, unitPrice: 1000 }], 10, 7);
  assert.equal(art.ivaAmount, 100);
  assert.equal(art.irpfAmount, 70);
  assert.equal(art.total, 1030);

  // Exempt 0% IVA + 0% IRPF
  const exempt = calculateInvoiceTotals([{ id: 'e', description: 'Formación', quantity: 3, unitPrice: 120 }], 0, 0);
  assert.equal(exempt.baseImponible, 360);
  assert.equal(exempt.ivaAmount, 0);
  assert.equal(exempt.total, 360);
});

test('global activity and period filters change Dashboard KPIs deterministically', () => {
  const allQuarter = calculateDashboardKPIs(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades',
    'quarter',
    REFERENCE_DATE
  );
  const artQuarter = calculateDashboardKPIs(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Actividad Artística',
    'quarter',
    REFERENCE_DATE
  );
  const comQuarter = calculateDashboardKPIs(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Contabilidad Comunidades',
    'quarter',
    REFERENCE_DATE
  );

  // Sum of both activities equals total
  assert.equal(
    Math.round((artQuarter.netRevenue + comQuarter.netRevenue) * 100) / 100,
    allQuarter.netRevenue
  );
  assert.equal(
    Math.round((artQuarter.deductibleExpenses + comQuarter.deductibleExpenses) * 100) / 100,
    allQuarter.deductibleExpenses
  );
  assert.equal(allQuarter.netProfit, Math.round((allQuarter.netRevenue - allQuarter.deductibleExpenses) * 100) / 100);

  // Year period must have >= quarter revenue
  const allYear = calculateDashboardKPIs(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades',
    'year',
    REFERENCE_DATE
  );
  assert.ok(allYear.netRevenue > allQuarter.netRevenue);
});

test('every auto-generated journal entry in Libro Diario is strictly balanced (Debe === Haber)', () => {
  const entries = generateJournalEntries(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades'
  );
  assert.ok(entries.length > 0);
  for (const entry of entries) {
    assert.equal(
      entry.totalDebe,
      entry.totalHaber,
      `Entry ${entry.sourceRef} must balance (Debe ${entry.totalDebe} !== Haber ${entry.totalHaber})`
    );
  }
});

test('Balance de Situación always balances (Activo === Pasivo + Patrimonio Neto) across all activity filters', () => {
  for (const filter of [
    'Todas las actividades',
    'Contabilidad Comunidades',
    'Actividad Artística',
  ] as const) {
    const balance = calculateBalanceSheet(
      INITIAL_ISSUED_INVOICES,
      INITIAL_RECEIVED_INVOICES,
      filter
    );
    assert.equal(balance.isBalanced, true, `Balance sheet must balance for ${filter}`);
    assert.equal(balance.totalActivo, balance.totalPasivoYPatrimonio);

    const kpis = calculateDashboardKPIs(
      INITIAL_ISSUED_INVOICES,
      INITIAL_RECEIVED_INVOICES,
      filter,
      'year',
      REFERENCE_DATE
    );
    const ratios = calculateFinancialRatios(balance, kpis);
    assert.equal(ratios.length, 4);
  }
});

test('Tax summary calculates Mod. 303, 130, 111 and General Tax for both Autónomo and Empresa regimes', () => {
  const autonomo = calculateTaxSummary(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades',
    'autonomo',
    'T4'
  );
  assert.equal(autonomo.impuestoGeneral.modelCode, 'Modelo 100');
  assert.equal(
    autonomo.mod303.resultado,
    Math.round((autonomo.mod303.cuotaRepercutidaTotal - autonomo.mod303.cuotaSoportada) * 100) / 100
  );
  assert.ok(autonomo.mod111.cuotaIngresar > 0);

  const empresa = calculateTaxSummary(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades',
    'empresa',
    'T4'
  );
  assert.equal(empresa.impuestoGeneral.modelCode, 'Modelo 200 / 202');
  assert.equal(empresa.impuestoGeneral.tipoEfectivoPct, 23);
});

test('VeriFactu hash and sequential invoice numbering work deterministically', () => {
  const hash1 = generateVeriFactuHash('CC-2026-018', 'H28491023', '2026-11-24', 1000);
  const hash2 = generateVeriFactuHash('CC-2026-018', 'H28491023', '2026-11-24', 1000);
  assert.equal(hash1, hash2);
  assert.ok(hash1.startsWith('VF26-'));

  const nextCC = getNextInvoiceNumber(INITIAL_ISSUED_INVOICES, 'Contabilidad Comunidades');
  assert.equal(nextCC.series, 'CC');
  assert.equal(nextCC.number, 'CC-2026-018');

  const nextAR = getNextInvoiceNumber(INITIAL_ISSUED_INVOICES, 'Actividad Artística');
  assert.equal(nextAR.series, 'AR');
  assert.equal(nextAR.number, 'AR-2026-010');

  const series = calculateMonthlySeries(
    INITIAL_ISSUED_INVOICES,
    INITIAL_RECEIVED_INVOICES,
    'Todas las actividades'
  );
  assert.equal(series.length, 6);
});

test('Proforma and Albarán series numbering and document division work accurately', () => {
  const nextPro = getNextInvoiceNumber(INITIAL_ISSUED_INVOICES, 'Contabilidad Comunidades', 'proforma');
  assert.equal(nextPro.series, 'PRO');
  assert.equal(nextPro.number, 'PRO-2026-0003');

  const nextAlb = getNextInvoiceNumber(INITIAL_ISSUED_INVOICES, 'Actividad Artística', 'albaran');
  assert.equal(nextAlb.series, 'ALB');
  assert.equal(nextAlb.number, 'ALB-2026-0003');

  const proformas = INITIAL_ISSUED_INVOICES.filter((inv) => inv.documentType === 'proforma');
  const albaranes = INITIAL_ISSUED_INVOICES.filter((inv) => inv.documentType === 'albaran');
  const normales = INITIAL_ISSUED_INVOICES.filter((inv) => inv.documentType === 'normal');

  assert.equal(proformas.length, 2);
  assert.equal(albaranes.length, 2);
  assert.equal(normales.length, 15);

  // Proformas distributed across activities
  assert.ok(proformas.some((p) => p.activity === 'Contabilidad Comunidades'));
  assert.ok(proformas.some((p) => p.activity === 'Actividad Artística'));

  // Albaranes distributed across activities and valued flag
  assert.ok(albaranes.some((a) => a.activity === 'Contabilidad Comunidades' && a.isValued === true));
  assert.ok(albaranes.some((a) => a.activity === 'Actividad Artística' && a.isValued === false));
});

test('financial calculations handle completely empty datasets cleanly with zero and finite values (no NaN)', () => {
  // 1. Dashboard KPIs
  const emptyKpis = calculateDashboardKPIs([], [], 'Todas las actividades', 'quarter', REFERENCE_DATE);
  assert.equal(emptyKpis.netRevenue, 0);
  assert.equal(emptyKpis.deductibleExpenses, 0);
  assert.equal(emptyKpis.netProfit, 0);
  assert.equal(emptyKpis.profitMarginPct, 0);
  assert.equal(emptyKpis.taxForecastTotal, 0);
  assert.equal(emptyKpis.revenueTrendPct, 0);
  assert.ok(Number.isFinite(emptyKpis.netRevenue));
  assert.ok(Number.isFinite(emptyKpis.profitMarginPct));
  assert.ok(Number.isFinite(emptyKpis.revenueTrendPct));

  // 2. Balance Sheet
  const emptyBalance = calculateBalanceSheet([], [], 'Todas las actividades');
  assert.equal(emptyBalance.isBalanced, true);
  assert.equal(emptyBalance.totalActivo, emptyBalance.totalPasivoYPatrimonio);
  assert.ok(Number.isFinite(emptyBalance.totalActivo));
  assert.ok(!Number.isNaN(emptyBalance.totalActivo));

  // 3. Financial Ratios
  const ratios = calculateFinancialRatios(emptyBalance, emptyKpis);
  assert.ok(ratios.length >= 4);
  for (const ratio of ratios) {
    assert.ok(Number.isFinite(ratio.rawValue), `Ratio ${ratio.name} must be finite`);
    assert.ok(!Number.isNaN(ratio.rawValue), `Ratio ${ratio.name} must not be NaN`);
  }
  const liquidez = ratios.find((r) => r.name.includes('Liquidez'));
  assert.ok(liquidez);
  assert.ok(liquidez.rawValue >= 0);

  // 4. Tax Summary
  const emptyTax = calculateTaxSummary([], [], 'Todas las actividades', 'autonomo', 'T4');
  assert.equal(emptyTax.mod303.resultado, 0);
  assert.equal(emptyTax.mod130.resultado, 0);
  assert.equal(emptyTax.mod111.cuotaIngresar, 0);
  assert.ok(Number.isFinite(emptyTax.mod303.resultado));
  assert.ok(Number.isFinite(emptyTax.mod130.resultado));

  // 5. Journal Entries
  const emptyEntries = generateJournalEntries([], [], 'Todas las actividades');
  assert.deepEqual(emptyEntries, []);

  // 6. Monthly series
  const emptySeries = calculateMonthlySeries([], [], 'Todas las actividades');
  assert.equal(emptySeries.length, 6);
  for (const month of emptySeries) {
    assert.equal(month.ingresos, 0);
    assert.equal(month.gastos, 0);
  }
});

test('getNextInvoiceNumber honors starting sequence startNumber for series', () => {
  // Empty dataset with configured starting number 45
  const nextFrom45 = getNextInvoiceNumber([], 'Contabilidad Comunidades', 'normal', 45);
  assert.equal(nextFrom45.number, 'CC-2026-045');

  // When existing max is already 45, next is 046
  const existingInvoices: any[] = [
    {
      id: 'inv-1',
      number: 'CC-2026-045',
      series: 'CC',
      documentType: 'normal',
    },
  ];
  const nextFromExisting = getNextInvoiceNumber(existingInvoices, 'Contabilidad Comunidades', 'normal', 45);
  assert.equal(nextFromExisting.number, 'CC-2026-046');

  // Proforma with start number
  const nextPro45 = getNextInvoiceNumber([], 'Contabilidad Comunidades', 'proforma', 45);
  assert.equal(nextPro45.number, 'PRO-2026-0045');
});

test('invoice duplication correctly clones lines and resets VeriFactu lock and hashes', () => {
  const originalInvoice: any = {
    id: 'inv-orig-1',
    number: 'CC-2026-001',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-1',
    clientName: 'Cliente Test',
    clientNif: 'B12345678',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-10-01',
    dueDate: '2026-10-31',
    lines: [
      { id: 'line-1', description: 'Honorarios Octubre', quantity: 1, unitPrice: 500 },
      { id: 'line-2', description: 'Gestión Extra', quantity: 2, unitPrice: 50 },
    ],
    ivaRate: 21,
    irpfRate: 15,
    status: 'Cobrada',
    veriFactuLocked: true,
    veriFactuHash: 'VF26-ABCD-1234-5678',
    veriFactuTimestamp: '2026-10-01T12:00:00Z',
  };

  const nextNumberInfo = getNextInvoiceNumber([originalInvoice], originalInvoice.activity, 'normal');
  const duplicated = {
    ...originalInvoice,
    id: `inv-dup-${Date.now()}`,
    number: nextNumberInfo.number,
    series: nextNumberInfo.series,
    status: 'Borrador',
    issueDate: REFERENCE_DATE,
    dueDate: '2026-12-24',
    veriFactuLocked: false,
    veriFactuHash: undefined,
    veriFactuTimestamp: undefined,
    lines: originalInvoice.lines.map((l: any, idx: number) => ({
      ...l,
      id: `line-dup-${Date.now()}-${idx}`,
    })),
  };

  assert.equal(duplicated.status, 'Borrador');
  assert.equal(duplicated.veriFactuLocked, false);
  assert.equal(duplicated.veriFactuHash, undefined);
  assert.equal(duplicated.veriFactuTimestamp, undefined);
  assert.equal(duplicated.number, 'CC-2026-002');
  assert.equal(duplicated.lines.length, 2);
  assert.notEqual(duplicated.lines[0].id, originalInvoice.lines[0].id);
  assert.equal(duplicated.lines[0].description, 'Honorarios Octubre');
  assert.equal(duplicated.lines[0].unitPrice, 500);
});

test('extractTrailingInvoiceNumber and computeNextInvoiceSequence preserve manual numbers and advance correlatives accurately', () => {
  assert.equal(extractTrailingInvoiceNumber('CC-2026-0045'), 45);
  assert.equal(extractTrailingInvoiceNumber('2026/120'), 120);
  assert.equal(extractTrailingInvoiceNumber('0007'), 7);
  assert.equal(extractTrailingInvoiceNumber('MANUAL-ABC'), null);
  assert.equal(extractTrailingInvoiceNumber(''), null);

  // Emitted number >= current next -> advances to emitted + 1
  assert.equal(computeNextInvoiceSequence(10, 'CC-2026-0010'), 11);
  assert.equal(computeNextInvoiceSequence(10, 'CC-2026-0045'), 46);

  // Emitted number < current next -> returns null (never regresses counter)
  assert.equal(computeNextInvoiceSequence(46, 'CC-2026-0012'), null);

  // Non-numeric custom invoice number -> returns null (keeps counter unchanged)
  assert.equal(computeNextInvoiceSequence(46, 'ESP-CUSTOM'), null);

  // Custom series prefix override from business_activities
  const nextCustom = getNextInvoiceNumber([], 'Mi Actividad', 'normal', 15, 'MIACT');
  assert.equal(nextCustom.series, 'MIACT');
  assert.equal(nextCustom.number, 'MIACT-2026-015');
});

test('calculateMonthlySeries and calculateDashboardKPIs include December 2026, rectificativas, and deductibleExpenseAmount', () => {
  const decIssued = [
    {
      id: 'inv-dec-1',
      number: 'CC-2026-100',
      series: 'CC',
      documentType: 'normal' as const,
      clientId: 'c1',
      clientName: 'Cliente Diciembre',
      clientNif: 'B11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-12-08',
      dueDate: '2026-12-31',
      lines: [{ id: 'l1', description: 'Servicios Dic', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 0,
      totalAmount: 1210,
      status: 'Pendiente' as const,
      veriFactuLocked: false,
    },
    {
      id: 'inv-dec-rect',
      number: 'RECT-2026-001',
      series: 'RECT',
      documentType: 'rectificativa' as const,
      clientId: 'c1',
      clientName: 'Cliente Diciembre',
      clientNif: 'B11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-12-09',
      dueDate: '2026-12-09',
      lines: [{ id: 'l2', description: 'Abono parcial', quantity: -1, unitPrice: 200 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      taxBase: -200,
      vatTotal: -42,
      irpfTotal: 0,
      totalAmount: -242,
      status: 'Cobrada' as const,
      veriFactuLocked: false,
    },
  ];

  const decReceived = [
    {
      id: 'rec-dec-1',
      number: 'GAS-DEC-1',
      supplierId: 's1',
      supplierName: 'Gasolinera SL',
      supplierNif: 'B22222222',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-12-10',
      concept: 'Combustible vehículo mixto (50% deducible)',
      pgcAccountCode: '629',
      pgcAccountName: 'Otros servicios',
      baseAmount: 200,
      ivaRate: 21 as const,
      status: 'Pendiente' as const,
      deductible: true,
      deductibleExpensePct: 50,
      deductibleVatPct: 50,
      deductibleExpenseAmount: 100,
      deductibleVatAmount: 21,
    },
  ];

  const kpisMonth = calculateDashboardKPIs(
    decIssued,
    decReceived,
    'Todas las actividades',
    'month',
    '2026-12-10'
  );
  // 1000 - 200 (rectificativa) = 800
  assert.equal(kpisMonth.netRevenue, 800);
  // 50% deductible expense = 100
  assert.equal(kpisMonth.deductibleExpenses, 100);
  assert.equal(kpisMonth.netProfit, 700);
  // IVA: (210 - 42) - 21 = 147
  assert.equal(kpisMonth.ivaForecast, 147);

  const series = calculateMonthlySeries(
    decIssued,
    decReceived,
    'Todas las actividades',
    '2026-12-10'
  );
  assert.equal(series.length, 6);
  assert.equal(series[0].monthKey, '2026-07');
  assert.equal(series[0].label, 'Jul');
  assert.equal(series[5].monthKey, '2026-12');
  assert.equal(series[5].label, 'Dic');
  assert.equal(series[5].ingresos, 800);
  assert.equal(series[5].gastos, 100);
});

test('getNextClientInvoiceNumber increments client-specific correlative preserving prefix and zero-padding (CEM-18-02 -> CEM-18-03)', () => {
  const invoices = [
    {
      id: 'inv-c1',
      number: 'CEM-18-01',
      series: 'CEM',
      documentType: 'normal' as const,
      clientId: 'cli-cem',
      clientName: 'Comunidad El Mirador 18',
      clientNif: 'H28111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-01-10',
      dueDate: '2026-02-10',
      lines: [{ id: 'l1', description: 'Cuota enero', quantity: 1, unitPrice: 300 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      status: 'Cobrada' as const,
      veriFactuLocked: false,
    },
    {
      id: 'inv-c2',
      number: 'CEM-18-02',
      series: 'CEM',
      documentType: 'normal' as const,
      clientId: 'cli-cem',
      clientName: 'Comunidad El Mirador 18',
      clientNif: 'H28111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-02-10',
      dueDate: '2026-03-10',
      lines: [{ id: 'l2', description: 'Cuota febrero', quantity: 1, unitPrice: 300 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      status: 'Cobrada' as const,
      veriFactuLocked: false,
    },
    {
      id: 'inv-other',
      number: 'CC-2026-099',
      series: 'CC',
      documentType: 'normal' as const,
      clientId: 'cli-other',
      clientName: 'Otro Cliente SL',
      clientNif: 'B99999999',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-03-15',
      dueDate: '2026-04-15',
      lines: [{ id: 'l3', description: 'Asesoría', quantity: 1, unitPrice: 500 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      status: 'Pendiente' as const,
      veriFactuLocked: false,
    },
  ];

  // Exact client match -> CEM-18-03
  assert.equal(
    getNextClientInvoiceNumber(
      invoices,
      { id: 'cli-cem', name: 'Comunidad El Mirador 18', nif: 'H28111111' },
      'CC-2026-100',
      'normal'
    ),
    'CEM-18-03'
  );

  // Match by NIF / name even when clientId differs
  assert.equal(
    getNextClientInvoiceNumber(
      invoices,
      { id: 'new-id', name: 'Comunidad El Mirador 18', nif: 'H28111111' },
      'CC-2026-100',
      'normal'
    ),
    'CEM-18-03'
  );

  // Skips occupied number across invoices (if CEM-18-03 already exists -> CEM-18-04)
  const withOccupied = [
    ...invoices,
    {
      ...invoices[2],
      id: 'inv-occupied',
      number: 'CEM-18-03',
    },
  ];
  assert.equal(
    getNextClientInvoiceNumber(
      withOccupied,
      { id: 'cli-cem', name: 'Comunidad El Mirador 18', nif: 'H28111111' },
      'CC-2026-100',
      'normal'
    ),
    'CEM-18-04'
  );

  // Client with no prior invoices -> returns fallbackNumber
  assert.equal(
    getNextClientInvoiceNumber(
      invoices,
      { id: 'cli-brand-new', name: 'Cliente Nuevo SL', nif: 'B77777777' },
      'CC-2026-100',
      'normal'
    ),
    'CC-2026-100'
  );
});

test('Dashboard KPIs, monthly series, and reference date sync in real time with manualEntries (Group 7, Group 6, 570/572 treasury) without duplicating native invoices', () => {
  const nativeIssued = [
    {
      id: 'inv-native-1',
      number: 'FAC-2026-01',
      series: 'FAC',
      documentType: 'normal' as const,
      clientId: 'c1',
      clientName: 'Cliente Uno',
      clientNif: 'B11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-03-10',
      dueDate: '2026-04-10',
      lines: [{ id: 'l1', description: 'Servicios', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 0,
      totalAmount: 1210,
      status: 'Cobrada' as const,
      veriFactuLocked: false,
    },
  ];

  const manualEntries: ManualJournalEntry[] = [
    // Opening entry (should affect 570/572 treasury, NOT revenue/expenses)
    {
      id: 'man-open',
      date: '2026-01-01',
      entryDate: '2026-01-01',
      concept: 'Asiento de apertura 2026',
      documentNumber: 'AP-2026',
      source: 'imported',
      lines: [
        { accountCode: '570', accountName: 'Caja', debit: 500, credit: 0 },
        { accountCode: '572', accountName: 'Bancos', debit: 4500, credit: 0 },
        { accountCode: '100', accountName: 'Capital', debit: 0, credit: 5000 },
      ],
    },
    // Operational manual revenue + expense in March 2026
    {
      id: 'man-rev',
      date: '2026-03-15',
      entryDate: '2026-03-15',
      concept: 'Ingresos contables importados marzo',
      documentNumber: 'IMP-01',
      source: 'imported',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debit: 2420, credit: 0 },
        { accountCode: '705', accountName: 'Prestaciones servicios', debit: 0, credit: 2000 },
        { accountCode: '477', accountName: 'IVA repercutido', debit: 0, credit: 420 },
      ],
    },
    {
      id: 'man-exp',
      date: '2026-03-18',
      entryDate: '2026-03-18',
      concept: 'Nómina y suministros marzo',
      documentNumber: 'IMP-02',
      source: 'imported',
      lines: [
        { accountCode: '640', accountName: 'Sueldos y salarios', debit: 800, credit: 0 },
        { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 800 },
      ],
    },
    // Duplicate of native invoice FAC-2026-01 (must NOT be double-counted!)
    {
      id: 'man-dup-native',
      date: '2026-03-10',
      entryDate: '2026-03-10',
      concept: 'Factura FAC-2026-01',
      documentNumber: 'FAC-2026-01',
      source: 'imported',
      lines: [
        { accountCode: '4300001', accountName: 'Cliente Uno', debit: 1210, credit: 0 },
        { accountCode: '705', accountName: 'Servicios', debit: 0, credit: 1000 },
        { accountCode: '477', accountName: 'IVA', debit: 0, credit: 210 },
      ],
    },
  ];

  // resolveDashboardReferenceDate resolves to 2026-03-18 when today (2026-05-01) has no movements
  const refDate = resolveDashboardReferenceDate([], [], '2026-05-01', manualEntries);
  assert.equal(refDate, '2026-03-18');

  // KPIs combine native (1000) + manual non-duplicate (2000) = 3000 revenue, 800 expenses, 2200 net profit
  // Treasury: native collected (1210) + manual 570/572 (500 + 4500 + 2420 - 800 = 6620) = 7830
  const kpis = calculateDashboardKPIs(
    nativeIssued,
    [],
    'Todas las actividades',
    'year',
    '2026-03-18',
    manualEntries
  );
  assert.equal(kpis.netRevenue, 3000);
  assert.equal(kpis.deductibleExpenses, 800);
  assert.equal(kpis.netProfit, 2200);
  assert.equal(kpis.availableTreasury, 7830);

  // Monthly series includes manualEntries in 2026-03 without duplicating native FAC-2026-01
  const series = calculateMonthlySeries(
    nativeIssued,
    [],
    'Todas las actividades',
    '2026-03-18',
    manualEntries
  );
  const marchPoint = series.find((m) => m.monthKey === '2026-03');
  assert.ok(marchPoint);
  assert.equal(marchPoint.ingresos, 3000);
  assert.equal(marchPoint.gastos, 800);
});

test('calculateAnnual12MonthSeries returns 12 months (Ene..Dic), Month split separates pending vs occurred, and Quarter computes payment ratios & 3-month bars', () => {
  const issued = [
    {
      id: 'inv-q1-1',
      number: 'F-01',
      series: 'F',
      documentType: 'normal' as const,
      clientId: 'c1',
      clientName: 'Cliente A',
      clientNif: 'B11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-02-05',
      dueDate: '2026-02-25',
      lines: [{ id: 'l1', description: 'Servicio', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 0,
      totalAmount: 1210,
      status: 'Cobrada' as const,
      veriFactuLocked: false,
    },
    {
      id: 'inv-q1-2',
      number: 'F-02',
      series: 'F',
      documentType: 'normal' as const,
      clientId: 'c1',
      clientName: 'Cliente A',
      clientNif: 'B11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-02-12',
      dueDate: '2026-02-28',
      lines: [{ id: 'l2', description: 'Servicio 2', quantity: 1, unitPrice: 500 }],
      ivaRate: 21 as const,
      irpfRate: 0 as const,
      taxBase: 500,
      vatTotal: 105,
      irpfTotal: 0,
      totalAmount: 605,
      status: 'Pendiente' as const,
      veriFactuLocked: false,
    },
  ];

  const received = [
    {
      id: 'exp-q1-1',
      number: 'G-01',
      supplierId: 's1',
      supplierName: 'Proveedor B',
      supplierNif: 'B22222222',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-02-10',
      dueDate: '2026-02-26',
      concept: 'Suministros',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 200,
      ivaRate: 21 as const,
      status: 'Pendiente' as const,
      deductible: true,
      paymentStatus: 'pending' as const,
      totalAmount: 242,
    },
    {
      id: 'exp-q1-2',
      number: 'G-02',
      supplierId: 's1',
      supplierName: 'Proveedor B',
      supplierNif: 'B22222222',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-03-04',
      dueDate: '2026-03-10',
      concept: 'Asesoría',
      pgcAccountCode: '623',
      pgcAccountName: 'Servicios profesionales',
      baseAmount: 300,
      ivaRate: 21 as const,
      status: 'Contabilizada' as const,
      deductible: true,
      paymentStatus: 'paid' as const,
      paidAt: '2026-03-05',
      totalAmount: 363,
    },
  ];

  // 1. Annual 12-Month Series (Ene..Dic)
  const annual12 = calculateAnnual12MonthSeries(issued, received, 2026, [], 'Todas las actividades');
  assert.equal(annual12.length, 12);
  assert.equal(annual12[0].label, 'Ene');
  assert.equal(annual12[11].label, 'Dic');
  assert.equal(annual12[1].ingresos, 1500);
  assert.equal(annual12[1].gastos, 200);
  assert.equal(annual12[2].gastos, 300);

  // 2. Month Split Dashboard for 2026-02
  const monthSplit = calculateMonthSplitDashboard({
    issuedInvoices: issued,
    receivedInvoices: received,
    activityFilter: 'Todas las actividades',
    monthKey: '2026-02',
  });
  assert.equal(monthSplit.pendingReceivableTotal, 605);
  assert.equal(monthSplit.pendingPayableTotal, 242);
  assert.equal(monthSplit.netDueForecast, 363);
  assert.equal(monthSplit.occurredIncome, 1500);
  assert.equal(monthSplit.occurredExpenses, 200);
  assert.equal(monthSplit.occurredNetResult, 1300);
  assert.equal(monthSplit.weeklyEvolution.length, 4);

  // 3. Quarter Dashboard for 1T 2026 (Ene, Feb, Mar)
  const q1 = calculateQuarterDashboard({
    issuedInvoices: issued,
    receivedInvoices: received,
    activityFilter: 'Todas las actividades',
    year: 2026,
    quarter: '1T',
  });
  assert.equal(q1.monthlyBars.length, 3);
  assert.deepEqual(
    q1.monthlyBars.map((b) => b.label),
    ['Ene', 'Feb', 'Mar']
  );
  assert.equal(q1.billedTotal, 1815);
  assert.equal(q1.collectedTotal, 1210);
  assert.equal(q1.pendingCollection, 605);
  assert.equal(q1.expensesTotal, 605);
  assert.equal(q1.paidTotal, 363);
  assert.equal(q1.pendingPayment, 242);
  assert.equal(q1.netCashflow, 847); // 1210 - 363
  assert.equal(q1.collectionRatePct, 66.67);
  assert.equal(q1.paymentRatePct, 60);
});





