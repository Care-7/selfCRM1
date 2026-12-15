import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateJournalEntries,
  findDuplicateReceivedInvoice,
  findDuplicateIssuedInvoice,
  findCrossDuplicateJournalForIssued,
  findCrossDuplicateJournalForReceived,
  detectDuplicateFlags,
  findDuplicateContacts,
  buildDuplicatePairKey,
  isDuplicateClusterDismissed,
  classifyJournalEntryNature,
} from './duplicateDetector';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';

test('findDuplicateJournalEntries detects duplicate by document number + matching amount (and avoids false positives)', () => {
  const existing = [
    {
      id: 'entry-1',
      entryNumber: '1',
      entryDate: '2026-03-15',
      concept: 'Aportación inicial capital',
      documentNumber: 'DOC-100',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debe: 3000, haber: 0 },
        { accountCode: '100', accountName: 'Capital Social', debe: 0, haber: 3000 },
      ],
      totalDebe: 3000,
      totalHaber: 3000,
    },
  ];

  // Same document number + same amount -> duplicate
  const dup = findDuplicateJournalEntries({
    date: '2026-03-20',
    documentNumber: 'DOC-100',
    concept: 'Otro concepto',
    lines: [
      { accountCode: '572', debe: 3000, haber: 0 },
      { accountCode: '100', debe: 0, haber: 3000 },
    ],
    existingEntries: existing,
  });
  assert.ok(dup !== null);
  assert.equal(dup?.duplicateEntry.id, 'entry-1');
  assert.ok(dup?.reason.includes('documento'));

  // Same document number + DIFFERENT amount -> NOT a duplicate (0 false positives)
  const noDupDifferentAmount = findDuplicateJournalEntries({
    date: '2026-03-20',
    documentNumber: 'DOC-100',
    concept: 'Otro concepto',
    lines: [
      { accountCode: '572', debe: 500, haber: 0 },
      { accountCode: '700', debe: 0, haber: 500 },
    ],
    existingEntries: existing,
  });
  assert.equal(noDupDifferentAmount, null);
});

test('findDuplicateJournalEntries detects duplicate by exact concept + amount + date (and rejects generic date+amount match)', () => {
  const existing = [
    {
      id: 'entry-1',
      entryNumber: '1',
      entryDate: '2026-03-15',
      concept: 'Aportación inicial capital',
      documentNumber: 'DOC-100',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debe: 3000, haber: 0 },
        { accountCode: '100', accountName: 'Capital Social', debe: 0, haber: 3000 },
      ],
      totalDebe: 3000,
      totalHaber: 3000,
    },
  ];

  // Same date + same amount + EXACT same concept -> duplicate
  const dup = findDuplicateJournalEntries({
    date: '2026-03-15',
    documentNumber: 'DIFF-DOC',
    concept: 'Aportacion inicial capital',
    lines: [
      { accountCode: '572', debe: 3000, haber: 0 },
      { accountCode: '551', debe: 0, haber: 3000 },
    ],
    existingEntries: existing,
  });
  assert.ok(dup !== null);
  assert.equal(dup?.duplicateEntry.id, 'entry-1');
  assert.ok(dup?.reason.includes('3.000,00'));

  // Same date + same amount + DIFFERENT concept + different doc -> NOT a duplicate
  const noDupDifferentConcept = findDuplicateJournalEntries({
    date: '2026-03-15',
    documentNumber: 'DIFF-DOC',
    concept: 'Transferencia nómina distinta',
    lines: [
      { accountCode: '572', debe: 3000, haber: 0 },
      { accountCode: '551', debe: 0, haber: 3000 },
    ],
    existingEntries: existing,
  });
  assert.equal(noDupDifferentConcept, null);
});

test('findDuplicateJournalEntries ignores current entry if editing', () => {
  const existing = [
    {
      id: 'entry-1',
      entryNumber: '1',
      entryDate: '2026-03-15',
      concept: 'Aportación inicial capital',
      documentNumber: 'DOC-100',
      lines: [
        { accountCode: '572', accountName: 'Bancos', debe: 3000, haber: 0 },
        { accountCode: '100', accountName: 'Capital Social', debe: 0, haber: 3000 },
      ],
      totalDebe: 3000,
      totalHaber: 3000,
    },
  ];

  const dup = findDuplicateJournalEntries({
    date: '2026-03-15',
    documentNumber: 'DOC-100',
    concept: 'Aportación inicial capital',
    lines: [
      { accountCode: '572', debe: 3000, haber: 0 },
      { accountCode: '100', debe: 0, haber: 3000 },
    ],
    existingEntries: existing,
    currentEntryId: 'entry-1',
  });

  assert.equal(dup, null);
});

test('findDuplicateReceivedInvoice strictly matches (same supplier + same number) OR (same supplier + exact concept + amount + date)', () => {
  const existingReceived: ReceivedInvoice[] = [
    {
      id: 'rec-1',
      number: 'FAC-2026-01',
      supplierId: 'sup-1',
      supplierName: 'Iberdrola Clientes SA',
      supplierNif: 'A95075578',
      activity: 'Actividad Principal',
      issueDate: '2026-02-10',
      concept: 'Suministro eléctrico',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 100,
      ivaRate: 21,
      status: 'Contabilizada',
      deductible: true,
    },
  ];

  // 1. Same supplier + same invoice number -> duplicate
  const dupByNumber = findDuplicateReceivedInvoice({
    supplierNif: 'A95075578',
    supplierName: 'Iberdrola',
    invoiceNumber: 'FAC-2026-01',
    issueDate: '2026-02-12',
    total: 121,
    existingInvoices: existingReceived,
  });
  assert.ok(dupByNumber !== null);
  assert.equal(dupByNumber?.duplicateInvoice.id, 'rec-1');
  assert.ok(dupByNumber?.reason.includes('número de factura'));

  // 2. Same supplier + exact same concept + same total + same date -> duplicate
  const dupByConcept = findDuplicateReceivedInvoice({
    supplierNif: 'A95075578',
    supplierName: 'Iberdrola Clientes SA',
    invoiceNumber: 'OTRO-NUM',
    issueDate: '2026-02-10',
    concept: 'Suministro electrico',
    total: 121,
    existingInvoices: existingReceived,
  });
  assert.ok(dupByConcept !== null);
  assert.equal(dupByConcept?.duplicateInvoice.id, 'rec-1');
  assert.ok(dupByConcept?.reason.includes('mismo concepto'));

  // 3. Same supplier + same date + same total + DIFFERENT concept -> NO false positive
  const noDupDifferentConcept = findDuplicateReceivedInvoice({
    supplierNif: 'A95075578',
    supplierName: 'Iberdrola Clientes SA',
    invoiceNumber: 'OTRO-NUM',
    issueDate: '2026-02-10',
    concept: 'Suministro gas natural local 2',
    total: 121,
    existingInvoices: existingReceived,
  });
  assert.equal(noDupDifferentConcept, null);

  // 4. Same supplier + DIFFERENT date + same amount + different number -> NO false positive
  const noDupPeriodic = findDuplicateReceivedInvoice({
    supplierNif: 'A95075578',
    supplierName: 'Iberdrola Clientes SA',
    invoiceNumber: 'FAC-2026-02',
    issueDate: '2026-03-10',
    concept: 'Suministro eléctrico',
    total: 121,
    existingInvoices: existingReceived,
  });
  assert.equal(noDupPeriodic, null);
});

test('findDuplicateIssuedInvoice eliminates false positives and detects exact 3 duplicate conditions', () => {
  const existingIssued: IssuedInvoice[] = [
    {
      id: 'inv-1',
      number: 'CEM-18-02',
      series: 'CEM-18',
      documentType: 'normal',
      clientId: 'cli-1',
      clientName: 'Comunidad Propietarios Serrano 40',
      clientNif: 'H28000001',
      activity: 'Actividad Principal',
      issueDate: '2026-01-15',
      dueDate: '2026-02-15',
      lines: [
        { id: 'l-1', description: 'Cuota administración mensual', quantity: 1, unitPrice: 1000 },
      ],
      ivaRate: 21,
      irpfRate: 0,
      status: 'Cobrada',
      veriFactuLocked: true,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
    },
  ];

  // 0 FALSE POSITIVES: Same client on a DIFFERENT date with the SAME amount and different number/concept
  const periodicInvoice = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-03',
    clientId: 'cli-1',
    clientNif: 'H28000001',
    clientName: 'Comunidad Propietarios Serrano 40',
    issueDate: '2026-02-15',
    total: 1210,
    lines: [{ description: 'Cuota administración febrero' }],
    existingInvoices: existingIssued,
  });
  assert.equal(periodicInvoice, null, 'Periodic invoice in another month must NEVER be flagged as duplicate');

  // 0 FALSE POSITIVES: Same client, SAME date, SAME amount, DIFFERENT number and DIFFERENT concept
  const sameDayDifferentConcept = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-03',
    clientId: 'cli-1',
    clientNif: 'H28000001',
    clientName: 'Comunidad Propietarios Serrano 40',
    issueDate: '2026-01-15',
    total: 1210,
    lines: [{ description: 'Certificado energético extraordinario' }],
    existingInvoices: existingIssued,
  });
  assert.equal(sameDayDifferentConcept, null, 'Different concept on same day must NOT be flagged as duplicate');

  // 0 FALSE POSITIVES: Same invoice number, DIFFERENT client, DIFFERENT amount
  const sameNumOtherClientDiffAmount = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-02',
    clientId: 'cli-2',
    clientNif: 'B99999999',
    clientName: 'Otro Cliente SL',
    issueDate: '2026-01-20',
    total: 500,
    lines: [{ description: 'Asesoría puntual' }],
    existingInvoices: existingIssued,
  });
  assert.equal(
    sameNumOtherClientDiffAmount,
    null,
    'Same number on another client with different amount must NOT trigger duplicate'
  );

  // CONDITION (a): Same invoice number + same client (even with different amount/date)
  const dupA = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-02',
    clientId: 'cli-1',
    clientNif: 'H28000001',
    clientName: 'Comunidad Propietarios Serrano 40',
    issueDate: '2026-02-15',
    total: 605,
    existingInvoices: existingIssued,
  });
  assert.ok(dupA !== null, 'Condition (a): same number + same client must be flagged');
  assert.equal(dupA?.duplicateInvoice.id, 'inv-1');
  assert.ok(dupA?.reason.includes('CEM-18-02'));

  // CONDITION (b): Same invoice number + DIFFERENT client + exact SAME total
  const dupB = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-02',
    clientId: 'cli-2',
    clientNif: 'B99999999',
    clientName: 'Otro Cliente SL',
    issueDate: '2026-01-20',
    total: 1210,
    existingInvoices: existingIssued,
  });
  assert.ok(dupB !== null, 'Condition (b): same number + another client + same amount must be flagged');
  assert.equal(dupB?.duplicateInvoice.id, 'inv-1');
  assert.ok(dupB?.reason.includes('otro cliente'));

  // CONDITION (c): Same client + EXACT same concept + same total + same issueDate
  const dupC = findDuplicateIssuedInvoice({
    invoiceNumber: 'CEM-18-03',
    clientId: 'cli-1',
    clientNif: 'H28000001',
    clientName: 'Comunidad Propietarios Serrano 40',
    issueDate: '2026-01-15',
    total: 1210,
    lines: [{ description: 'Cuota administracion mensual' }],
    existingInvoices: existingIssued,
  });
  assert.ok(dupC !== null, 'Condition (c): same client + exact same concept + same total + same date must be flagged');
  assert.equal(dupC?.duplicateInvoice.id, 'inv-1');
  assert.ok(dupC?.reason.includes('mismo concepto'));
});

test('cross-duplicate detection flags exact matches with prior manual journal entries without false positives', () => {
  const manualEntries: ManualJournalEntry[] = [
    {
      id: 'manual-iss-1',
      date: '2026-12-01',
      entryDate: '2026-12-01',
      documentNumber: 'CC-2026-0099',
      concept: 'Factura emitida manual CC-2026-0099',
      source: 'manual',
      lines: [
        { accountCode: '4300001', accountName: 'Cliente 1', debit: 1210, credit: 0 },
        { accountCode: '705', accountName: 'Prestaciones de servicios', debit: 0, credit: 1000 },
        { accountCode: '477', accountName: 'IVA repercutido', debit: 0, credit: 210 },
      ],
    },
    {
      id: 'manual-exp-1',
      date: '2026-12-03',
      entryDate: '2026-12-03',
      documentNumber: '',
      concept: 'Gasto telefónico diciembre',
      source: 'manual',
      lines: [
        { accountCode: '628', accountName: 'Suministros', debit: 100, credit: 0 },
        { accountCode: '472', accountName: 'IVA soportado', debit: 21, credit: 0 },
        { accountCode: '4100050', accountName: 'Telefónica', debit: 0, credit: 121 },
      ],
    },
  ];

  // 1. Issued invoice matching manual entry by documentNumber + amount
  const issuedCross = findCrossDuplicateJournalForIssued(
    {
      invoiceNumber: 'CC-2026-0099',
      issueDate: '2026-12-01',
      totalAmount: 1210,
      clientName: 'Cliente 1',
    },
    manualEntries
  );
  assert.equal(issuedCross.length, 1);
  assert.equal(issuedCross[0].entryId, 'manual-iss-1');
  assert.equal(issuedCross[0].confidence, 'high');

  // 2. Received expense matching manual entry by exact concept + exact amount + exact date
  const receivedCross = findCrossDuplicateJournalForReceived(
    {
      invoiceNumber: 'TF-9999',
      issueDate: '2026-12-03',
      totalAmount: 121,
      supplierName: 'Telefónica',
      concept: 'Gasto telefónico diciembre',
    },
    manualEntries
  );
  assert.equal(receivedCross.length, 1);
  assert.equal(receivedCross[0].entryId, 'manual-exp-1');
  assert.equal(receivedCross[0].confidence, 'medium');

  // 2b. Received expense with same date + same amount but DIFFERENT concept & doc -> NO false positive
  const receivedNoFalsePositive = findCrossDuplicateJournalForReceived(
    {
      invoiceNumber: 'TF-9999',
      issueDate: '2026-12-03',
      totalAmount: 121,
      supplierName: 'Telefónica',
      concept: 'Compra material oficina',
    },
    manualEntries
  );
  assert.equal(receivedNoFalsePositive.length, 0);

  // 3. detectDuplicateFlags marks both the invoice/expense AND the corresponding journal entries
  const issuedList: IssuedInvoice[] = [
    {
      id: 'inv-cross-1',
      number: 'CC-2026-0099',
      series: 'CC',
      documentType: 'normal',
      clientId: 'cli-1',
      clientName: 'Cliente 1',
      clientNif: 'B11111111',
      activity: 'General',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      lines: [{ id: 'l1', description: 'Servicios', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      irpfTotal: 0,
      totalAmount: 1210,
      status: 'Pendiente',
      veriFactuLocked: false,
    },
  ];
  const receivedList: ReceivedInvoice[] = [
    {
      id: 'rec-cross-1',
      number: 'TF-9999',
      supplierId: 'sup-1',
      supplierName: 'Telefónica',
      supplierNif: 'A82018474',
      activity: 'General',
      issueDate: '2026-12-03',
      concept: 'Gasto telefónico diciembre',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 100,
      ivaRate: 21,
      status: 'Pendiente',
      deductible: true,
      totalAmount: 121,
    },
  ];

  const flags = detectDuplicateFlags(issuedList, receivedList, manualEntries);
  assert.ok(flags.issued['inv-cross-1'], 'Issued invoice must be flagged as cross-duplicate');
  assert.ok(flags.received['rec-cross-1'], 'Received invoice must be flagged as cross-duplicate');
  assert.ok(flags.journal['manual-iss-1'], 'Manual issued journal entry must be flagged');
  assert.ok(flags.journal['manual-exp-1'], 'Manual expense journal entry must be flagged');
  assert.ok(flags.journal['entry-inv-inv-cross-1'], 'Auto issued journal entry must be flagged');
  assert.ok(flags.journal['entry-exp-rec-cross-1'], 'Auto expense journal entry must be flagged');

  // 4. Verify journalDetails returns exact matchedEntryIds (including with & without `man-` prefix)
  const issDetail = flags.journalDetails['entry-inv-inv-cross-1'];
  assert.ok(issDetail, 'journalDetails must exist for entry-inv-inv-cross-1');
  assert.ok(issDetail.matchedEntryIds.includes('entry-inv-inv-cross-1'));
  assert.ok(issDetail.matchedEntryIds.includes('manual-iss-1'));
  assert.ok(issDetail.matchedEntryIds.includes('man-manual-iss-1'));

  const manDetail = flags.journalDetails['man-manual-iss-1'];
  assert.ok(manDetail, 'journalDetails must be accessible via man- prefixed key too');
  assert.ok(manDetail.matchedEntryIds.includes('entry-inv-inv-cross-1'));
  assert.ok(manDetail.matchedEntryIds.includes('manual-iss-1'));
});

test('detectDuplicateFlags resolves matchedEntryIds pairs for manual-vs-manual duplicate entries', () => {
  const dupManuals: ManualJournalEntry[] = [
    {
      id: 'dup-a',
      date: '2026-06-15',
      entryDate: '2026-06-15',
      documentNumber: 'NOM-06',
      concept: 'Pago nómina junio',
      source: 'manual',
      lines: [
        { accountCode: '4650000', accountName: 'Remuneraciones', debit: 1500, credit: 0 },
        { accountCode: '5720001', accountName: 'Bancos', debit: 0, credit: 1500 },
      ],
    },
    {
      id: 'dup-b',
      date: '2026-06-15',
      entryDate: '2026-06-15',
      documentNumber: 'NOM-06',
      concept: 'Pago nómina junio',
      source: 'imported',
      lines: [
        { accountCode: '4650000', accountName: 'Remuneraciones', debit: 1500, credit: 0 },
        { accountCode: '5720001', accountName: 'Bancos', debit: 0, credit: 1500 },
      ],
    },
  ];

  const flags = detectDuplicateFlags([], [], dupManuals);
  assert.ok(flags.journal['dup-a']);
  assert.ok(flags.journal['dup-b']);
  assert.ok(flags.journalDetails['dup-a']?.matchedEntryIds.includes('dup-b'));
  assert.ok(flags.journalDetails['dup-a']?.matchedEntryIds.includes('man-dup-b'));
  assert.ok(flags.journalDetails['man-dup-b']?.matchedEntryIds.includes('dup-a'));
  assert.ok(flags.journalDetails['man-dup-b']?.matchedEntryIds.includes('man-dup-a'));
});

test('detectDuplicateFlags returns issuedDetails and receivedDetails with exact matchedIds for side-by-side comparison', () => {
  const dupIssued: IssuedInvoice[] = [
    {
      id: 'iss-dup-1',
      number: 'CEM-20-01',
      series: 'CEM-20',
      documentType: 'normal',
      clientId: 'cli-1',
      clientName: 'Comunidad Parque 20',
      clientNif: 'H28000020',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-04-01',
      dueDate: '2026-05-01',
      lines: [{ id: 'l1', description: 'Cuota abril', quantity: 1, unitPrice: 500 }],
      ivaRate: 21,
      irpfRate: 0,
      status: 'Pendiente',
      veriFactuLocked: false,
      taxBase: 500,
      vatTotal: 105,
      totalAmount: 605,
    },
    {
      id: 'iss-dup-2',
      number: 'CEM-20-01',
      series: 'CEM-20',
      documentType: 'normal',
      clientId: 'cli-1',
      clientName: 'Comunidad Parque 20',
      clientNif: 'H28000020',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-04-02',
      dueDate: '2026-05-02',
      lines: [{ id: 'l2', description: 'Cuota abril', quantity: 1, unitPrice: 500 }],
      ivaRate: 21,
      irpfRate: 0,
      status: 'Pendiente',
      veriFactuLocked: false,
      taxBase: 500,
      vatTotal: 105,
      totalAmount: 605,
    },
  ];

  const dupReceived: ReceivedInvoice[] = [
    {
      id: 'rec-dup-1',
      number: 'END-2026-77',
      supplierId: 'sup-end',
      supplierName: 'Endesa Energía SAU',
      supplierNif: 'A81948077',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-04-10',
      concept: 'Factura electricidad abril',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 150,
      ivaRate: 21,
      status: 'Contabilizada',
      deductible: true,
      totalAmount: 181.5,
    },
    {
      id: 'rec-dup-2',
      number: 'END-2026-77',
      supplierId: 'sup-end',
      supplierName: 'Endesa Energía SAU',
      supplierNif: 'A81948077',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-04-11',
      concept: 'Factura electricidad abril',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 150,
      ivaRate: 21,
      status: 'Pendiente',
      deductible: true,
      totalAmount: 181.5,
    },
  ];

  const flags = detectDuplicateFlags(dupIssued, dupReceived, []);
  assert.ok(flags.issuedDetails['iss-dup-1']);
  assert.ok(flags.issuedDetails['iss-dup-1'].matchedIds.includes('iss-dup-1'));
  assert.ok(flags.issuedDetails['iss-dup-1'].matchedIds.includes('iss-dup-2'));
  assert.ok(flags.issuedDetails['iss-dup-2'].matchedIds.includes('iss-dup-1'));

  assert.ok(flags.receivedDetails['rec-dup-1']);
  assert.ok(flags.receivedDetails['rec-dup-1'].matchedIds.includes('rec-dup-1'));
  assert.ok(flags.receivedDetails['rec-dup-1'].matchedIds.includes('rec-dup-2'));
  assert.ok(flags.receivedDetails['rec-dup-2'].matchedIds.includes('rec-dup-1'));
});

test('findDuplicateContacts detects symmetric duplicates by NIF, normalized name, accountCode, and leading number, and supports dismissal', () => {
  const contacts: Contact[] = [
    {
      id: 'c1',
      kind: 'cliente',
      name: '46 C Juan Mateo Ordoñez S.L.',
      nif: 'B12345678',
      accountCode: '4300046',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
    {
      id: 'c2',
      kind: 'cliente',
      name: '46 C Juan Mateo Ordonez',
      nif: 'B-12345678',
      accountCode: '4300046',
      email: 'juan@test.es',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
    {
      id: 'c3',
      kind: 'cliente',
      name: 'Cliente Único Distinto SA',
      nif: 'A99999999',
      accountCode: '4300999',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  const dupRes = findDuplicateContacts(contacts, { client430LeadingNumberMapping: true });
  assert.ok(dupRes.contactMap['c1']);
  assert.ok(dupRes.contactMap['c2']);
  assert.equal(dupRes.contactMap['c3'], undefined);
  assert.deepEqual(dupRes.contactDetails['c1'].matchedIds.sort(), ['c1', 'c2']);
  assert.deepEqual(dupRes.contactDetails['c2'].matchedIds.sort(), ['c1', 'c2']);

  const keyA = buildDuplicatePairKey('client', ['c2', 'c1']);
  const keyB = buildDuplicatePairKey('client', ['c1', 'c2']);
  assert.equal(keyA, keyB);
  assert.equal(isDuplicateClusterDismissed('client', ['c1', 'c2'], [keyA]), true);
  assert.equal(isDuplicateClusterDismissed('client', ['c1', 'c3'], [keyA]), false);
});

test('classifyJournalEntryNature and detectDuplicateFlags NEVER flag an invoice accrual and its cobro/pago settlement as duplicates', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-settle-1',
      number: 'F-2026-010',
      series: 'F',
      documentType: 'normal',
      clientId: 'cli-1',
      clientName: 'Cliente Uno SL',
      clientNif: 'B11111111',
      activity: 'General',
      issueDate: '2026-05-10',
      dueDate: '2026-05-10',
      lines: [{ id: 'l1', description: 'Servicios', quantity: 1, unitPrice: 1000 }],
      ivaRate: 21,
      irpfRate: 0,
      taxBase: 1000,
      vatTotal: 210,
      totalAmount: 1210,
      status: 'Cobrada',
      paidAt: '2026-05-10',
      veriFactuLocked: false,
    },
  ];

  const settlementManualEntry: ManualJournalEntry = {
    id: 'man-cobro-1',
    date: '2026-05-10',
    entryDate: '2026-05-10',
    documentNumber: 'F-2026-010',
    concept: 'Cobro factura F-2026-010',
    source: 'manual',
    lines: [
      { accountCode: '5720001', accountName: 'Bancos', debit: 1210, credit: 0 },
      { accountCode: '4300001', accountName: 'Cliente Uno SL', debit: 0, credit: 1210 },
    ],
  };

  assert.equal(classifyJournalEntryNature({ sourceType: 'emitida', lines: [] }), 'accrual');
  assert.equal(classifyJournalEntryNature({ sourceType: 'cobro', lines: [] }), 'settlement');
  assert.equal(classifyJournalEntryNature(settlementManualEntry), 'settlement');

  const flags = detectDuplicateFlags(issued, [], [settlementManualEntry]);
  assert.equal(flags.issued['inv-settle-1'], undefined, 'Issued accrual must NOT be flagged against 572/430 settlement');
  assert.equal(flags.journal['man-cobro-1'], undefined, 'Settlement entry must NOT be flagged against issued accrual');

  // However, two identical settlement entries ARE flagged
  const dupSettlement: ManualJournalEntry = {
    ...settlementManualEntry,
    id: 'man-cobro-2',
  };
  const settlementFlags = detectDuplicateFlags([], [], [settlementManualEntry, dupSettlement]);
  assert.ok(settlementFlags.journal['man-cobro-1']);
  assert.ok(settlementFlags.journal['man-cobro-2']);
});
