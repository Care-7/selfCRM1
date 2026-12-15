import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpanishNumber,
  parseHistoricalDate,
  parseHistoricalIssuedInvoicesCsv,
  parseHistoricalReceivedInvoicesCsv,
  parseContaSolJournalCsv,
  filterNewContaSolEntries,
  detectPrimaryYearFromEntries,
} from './historicalImport';
import { normalizeToOfficialPgcAccount } from './pgcAccounting';
import type { Contact, ManualJournalEntry } from '../types';

test('parseSpanishNumber parses Spanish number formats correctly', () => {
  assert.equal(parseSpanishNumber('1.234,56'), 1234.56);
  assert.equal(parseSpanishNumber('1234,56'), 1234.56);
  assert.equal(parseSpanishNumber('1234.56'), 1234.56);
  assert.equal(parseSpanishNumber(500), 500);
  assert.equal(parseSpanishNumber(''), 0);
  assert.equal(parseSpanishNumber(undefined), 0);
});

test('parseHistoricalDate parses historical dates correctly', () => {
  assert.equal(parseHistoricalDate('20250115'), '2025-01-15');
  assert.equal(parseHistoricalDate('15/01/2025'), '2025-01-15');
  assert.equal(parseHistoricalDate('15-01-2025'), '2025-01-15');
  assert.equal(parseHistoricalDate('2025-01-15'), '2025-01-15');
  assert.equal(parseHistoricalDate(undefined, '2026-01-01'), '2026-01-01');
});

test('parseHistoricalIssuedInvoicesCsv parses valid historical issued invoices with is_migrated = true and veriFactuLocked = true', () => {
  const clients: Contact[] = [
    {
      id: 'cli-1',
      kind: 'cliente',
      name: 'Comunidad de Propietarios Alcalá 42',
      nif: 'H28491023',
      activity: 'Contabilidad Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      email: 'alcala42@example.com',
      address: 'Calle Alcalá 42',
      historicalVolume: 0,
    },
  ];

  const csv = `Numero_Factura;Fecha_Emision;Nombre_Cliente;NIF_Cliente;Concepto;Base_Imponible;Tipo_IVA;Retencion_IRPF
HIST-2025-01;15/06/2025;Comunidad de Propietarios Alcalá 42;H28491023;Honorarios administración;1000;21;0`;

  const result = parseHistoricalIssuedInvoicesCsv(csv, { clients });
  assert.equal(result.summary.valid, 1);
  assert.equal(result.validInvoices[0].number, 'HIST-2025-01');
  assert.equal(result.validInvoices[0].isMigrated, true);
  assert.equal(result.validInvoices[0].veriFactuLocked, true);
  assert.equal(result.validInvoices[0].status, 'Cobrada');
  assert.equal(result.validInvoices[0].clientId, 'cli-1');
  assert.equal(result.validInvoices[0].taxBase, 1000);
  assert.equal(result.validInvoices[0].totalAmount, 1210);
});

test('parseHistoricalIssuedInvoicesCsv rejects rows with missing customer name and tax id', () => {
  const clients: Contact[] = [];
  const csv = `Numero_Factura;Fecha_Emision;Nombre_Cliente;NIF_Cliente;Concepto;Base_Imponible;Tipo_IVA;Retencion_IRPF
HIST-2025-02;15/06/2025;;;Honorarios administración;1000;21;0`;

  const result = parseHistoricalIssuedInvoicesCsv(csv, { clients });
  assert.equal(result.summary.valid, 0);
  assert.equal(result.summary.invalid, 1);
  assert.ok(result.invalidRows[0].reason.includes('Nombre o el NIF'));
});

test('parseHistoricalReceivedInvoicesCsv parses valid historical received invoices with deductible and status', () => {
  const suppliers: Contact[] = [
    {
      id: 'sup-1',
      kind: 'proveedor',
      name: 'Telefónica de España SAU',
      nif: 'A28015865',
      activity: 'Contabilidad Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      email: 'facturas@telefonica.es',
      address: 'Gran Vía 28',
      historicalVolume: 0,
    },
  ];

  const csv = `Numero_Factura;Fecha_Emision;Nombre_Proveedor;NIF_Proveedor;Concepto;Cuenta_PGC;Base_Imponible;Tipo_IVA
REC-2025-99;10/05/2025;Telefónica de España SAU;A28015865;Fibra óptica;628;150;21`;

  const result = parseHistoricalReceivedInvoicesCsv(csv, { suppliers });
  assert.equal(result.summary.valid, 1);
  const inv = result.validInvoices[0];
  assert.equal(inv.number, 'REC-2025-99');
  assert.equal(inv.supplierId, 'sup-1');
  assert.equal(inv.pgcAccountCode, '628');
  assert.equal(inv.status, 'Contabilizada');
  assert.equal(inv.paymentStatus, 'paid');
  assert.equal(inv.baseAmount, 150);
  assert.equal(inv.isMigrated, true);
});

test('parseContaSolJournalCsv parses and groups F_APU entries by ASIAPU, verifying double entry balance', () => {
  const csv = `ASIAPU;FECAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
1;20250102;5720000;Aportacion inicial;DOC-01;D;3000,00
1;20250102;1000000;Aportacion inicial;DOC-01;H;3000,00
2;20250110;2170000;Compra ordenador;DOC-02;D;1200,00
2;20250110;5720000;Pago ordenador;DOC-02;H;1200,00`;

  const result = parseContaSolJournalCsv(csv);
  assert.equal(result.summary.validEntries, 2);
  assert.equal(result.summary.invalidEntries, 0);

  const entry1 = result.validEntries.find((e) => e.entry_number === '1');
  assert.ok(entry1);
  assert.equal(entry1?.lines.length, 2);
  assert.equal(entry1?.lines[0].account_code, '572');
  assert.equal(entry1?.lines[0].debe, 3000);
  assert.equal(entry1?.lines[1].account_code, '100');
  assert.equal(entry1?.lines[1].haber, 3000);
});

test('parseContaSolJournalCsv rejects unbalanced entries (Debe !== Haber) beyond tolerance', () => {
  const csv = `ASIAPU;FECAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
1;20250102;5720000;Asiento descuadrado;;D;500,00
1;20250102;1000000;Asiento descuadrado;;H;300,00`;

  const result = parseContaSolJournalCsv(csv);
  assert.equal(result.summary.validEntries, 0);
  assert.equal(result.summary.invalidEntries, 1);
  assert.ok(result.invalidEntries[0].reason.includes('Descuadre contable detectado'));
});

test('parseContaSolJournalCsv omits commercial accounts (430*, 400*, 410*) when omitCommercialAccounts is true', () => {
  const csv = `ASIAPU;FECAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
1;20250102;5720000;Aportacion inicial;DOC-01;D;3000,00
1;20250102;1000000;Aportacion inicial;DOC-01;H;3000,00
2;20250110;4300001;Factura cliente;FAC-01;D;1210,00
2;20250110;7000000;Ventas;FAC-01;H;1000,00
2;20250110;4770000;IVA;FAC-01;H;210,00`;

  const result = parseContaSolJournalCsv(csv, { omitCommercialAccounts: true });
  assert.equal(result.skippedCommercialLinesCount, 1);
  assert.equal(result.validEntries.some((e) => e.entry_number === '1'), true);
});

test('parseHistoricalDate parses ContaSol timestamps (DD/MM/YYYY 0:00:00) and ISO timestamps accurately', () => {
  assert.equal(parseHistoricalDate('05/01/2026 0:00:00'), '2026-01-05');
  assert.equal(parseHistoricalDate('5/1/2026 00:00:00'), '2026-01-05');
  assert.equal(parseHistoricalDate('2026-01-05T00:00:00'), '2026-01-05');
  assert.equal(parseHistoricalDate('2026-01-05T14:35:00.000Z'), '2026-01-05');
});

test('parseContaSolJournalCsv handles timestamped FECAPU, unordered ORDAPU rows, omitCommercialAccounts=false, and contact subaccount enrichment', () => {
  const clients: Contact[] = [
    {
      id: 'cli-430',
      kind: 'cliente',
      name: 'Comunidad Alcalá 42',
      nif: 'H28491023',
      accountCode: '4300001',
      activity: 'Contabilidad Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      email: 'alcala@example.com',
      address: 'Calle Alcalá 42',
      historicalVolume: 0,
    },
  ];

  // Note: ORDAPU=4 ("FACTURA") appears BEFORE ORDAPU=1 ("FRA. 2026/001 COMUNIDAD ALCALÁ")
  const csv = `ASIAPU;FECAPU;ORDAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
12;05/01/2026 0:00:00;4;4770000;FACTURA;F-001;H;210,00
12;05/01/2026 0:00:00;2;7050000;Prestacion servicios;F-001;H;1000,00
12;05/01/2026 0:00:00;1;4300001;FRA. 2026/001 COMUNIDAD ALCALA;F-001;D;1210,00
13;07/01/2026 0:00:00;2;4300001;COBRO FRA. 2026/001;COB-001;H;1210,00
13;07/01/2026 0:00:00;1;5720001;COBRO BANCO COMUNIDAD ALCALA;COB-001;D;1210,00`;

  const result = parseContaSolJournalCsv(csv, {
    omitCommercialAccounts: false,
    clients,
  });

  assert.equal(result.summary.totalEntries, 2);
  assert.equal(result.summary.validEntries, 2);
  assert.equal(result.summary.invalidEntries, 0);
  assert.equal(result.skippedCommercialLinesCount, 0);

  const entry12 = result.validEntries.find((e) => e.entry_number === '12');
  assert.ok(entry12);
  assert.equal(entry12.entry_date, '2026-01-05');
  assert.equal(entry12.concept, 'FRA. 2026/001 COMUNIDAD ALCALA');
  assert.equal(entry12.lines.length, 3);
  // Lines sorted by ORDAPU ascending: 1 (4300001 preserved), 2 (705 normalized), 4 (477 normalized)
  assert.equal(entry12.lines[0].accountCode, '4300001');
  assert.equal(entry12.lines[0].accountName, '4300001 - Comunidad Alcalá 42');
  assert.equal(entry12.lines[1].accountCode, '705');
  assert.equal(entry12.lines[2].accountCode, '477');

  const entry13 = result.validEntries.find((e) => e.entry_number === '13');
  assert.ok(entry13);
  assert.equal(entry13.entry_date, '2026-01-07');
  assert.equal(entry13.concept, 'COBRO BANCO COMUNIDAD ALCALA');
  assert.equal(entry13.lines[0].accountCode, '572');
  assert.equal(entry13.lines[1].accountCode, '4300001');
  assert.equal(entry13.lines[1].accountName, '4300001 - Comunidad Alcalá 42');
});

test('parseContaSolJournalCsv strictly prioritizes IMEAPU (exact euro cents like 89902,75) over earlier IMPAPU column', () => {
  // IMPAPU precedes IMEAPU with rounded integer values that would unbalance the entries
  // IMEAPU contains the exact euro amounts with cents that balance cleanly
  const csv = `ASIAPU;FECAPU;ORDAPU;CUEAPU;CONAPU;DOCAPU;IMPAPU;D-HAPU;IMEAPU
1;01/01/2026 0:00:00;1;5720001;ASIENTO DE APERTURA;AP-2026;89903;D;89902,75
1;01/01/2026 0:00:00;2;1000000;ASIENTO DE APERTURA;AP-2026;89902;H;89902,75
52;15/02/2026 0:00:00;1;4300005;FRA. 52 CLIENTE;F-52;101;D;100,43
52;15/02/2026 0:00:00;2;7050000;Prestacion servicios;F-52;83;H;83,00
52;15/02/2026 0:00:00;3;4770000;IVA repercutido;F-52;17;H;17,43`;

  const result = parseContaSolJournalCsv(csv, { omitCommercialAccounts: false });
  assert.equal(result.summary.validEntries, 2);
  assert.equal(result.summary.invalidEntries, 0);

  const entry1 = result.validEntries.find((e) => e.entry_number === '1');
  assert.ok(entry1);
  assert.equal(entry1.entry_date, '2026-01-01');
  assert.equal(entry1.lines[0].debit, 89902.75);
  assert.equal(entry1.lines[1].credit, 89902.75);

  const entry52 = result.validEntries.find((e) => e.entry_number === '52');
  assert.ok(entry52);
  assert.equal(entry52.entry_date, '2026-02-15');
  assert.equal(entry52.lines[0].debit, 100.43);
  assert.equal(entry52.lines[1].credit, 83);
  assert.equal(entry52.lines[2].credit, 17.43);
  assert.equal(detectPrimaryYearFromEntries(result.validEntries), 2026);
});

test('filterNewContaSolEntries omits already-imported entries and passes only brand-new entries (0 duplicates)', () => {
  const csv = `ASIAPU;FECAPU;ORDAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
1;05/01/2026 0:00:00;1;4300001;FRA. 1 COMUNIDAD;F-001;D;1210,00
1;05/01/2026 0:00:00;2;7050000;Servicios;F-001;H;1000,00
1;05/01/2026 0:00:00;3;4770000;IVA;F-001;H;210,00
2;08/01/2026 0:00:00;1;6280000;Suministro luz;LUZ-01;D;100,00
2;08/01/2026 0:00:00;2;4100001;Iberdrola;LUZ-01;H;100,00
3;12/01/2026 0:00:00;1;5720001;COBRO NUEVO CLIENTE;COB-99;D;450,50
3;12/01/2026 0:00:00;2;4300009;COBRO NUEVO CLIENTE;COB-99;H;450,50`;

  const parsed = parseContaSolJournalCsv(csv, { omitCommercialAccounts: false });
  assert.equal(parsed.validEntries.length, 3);

  const existingEntries: ManualJournalEntry[] = [
    // Matches Entry #1 by (date + normalized concept + sorted accounts), even with slightly different rounded amount
    {
      id: 'ex-1',
      organizationId: 'org-1',
      entryDate: '2026-01-05',
      date: '2026-01-05',
      concept: 'fra. 1 comunidad',
      documentNumber: '',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '7050000', accountName: 'Servicios', debit: 0, credit: 1000 },
        { accountCode: '4770000', accountName: 'IVA', debit: 0, credit: 210 },
        { accountCode: '4300001', accountName: 'Cliente', debit: 1210, credit: 0 },
      ],
    },
    // Matches Entry #2 by (date + normalized document_number + amount)
    {
      id: 'ex-2',
      organizationId: 'org-1',
      entryDate: '2026-01-08',
      date: '2026-01-08',
      concept: 'Otro concepto distinto',
      documentNumber: 'LUZ-01',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '6280000', accountName: 'Suministros', debit: 100, credit: 0 },
        { accountCode: '4100001', accountName: 'Acreedor', debit: 0, credit: 100 },
      ],
    },
  ];

  const { newEntries, skippedDuplicatesCount } = filterNewContaSolEntries(
    parsed.validEntries,
    existingEntries
  );

  assert.equal(skippedDuplicatesCount, 2);
  assert.equal(newEntries.length, 1);
  assert.equal(newEntries[0].entry_number, '3');
  assert.equal(newEntries[0].concept, 'COBRO NUEVO CLIENTE');
});

test('normalizeToOfficialPgcAccount normalizes general accounts (5700000->570, 5720001->572, 4751000->4751) while preserving 430*/410*/400*/465* subaccounts', () => {
  assert.equal(normalizeToOfficialPgcAccount('570.0.0.00'), '570');
  assert.equal(normalizeToOfficialPgcAccount('5700000'), '570');
  assert.equal(normalizeToOfficialPgcAccount('5720001'), '572');
  assert.equal(normalizeToOfficialPgcAccount('4720000'), '472');
  assert.equal(normalizeToOfficialPgcAccount('4760000'), '476');
  assert.equal(normalizeToOfficialPgcAccount('6000000'), '600');
  assert.equal(normalizeToOfficialPgcAccount('6220002'), '622');
  assert.equal(normalizeToOfficialPgcAccount('7000002'), '700');
  assert.equal(normalizeToOfficialPgcAccount('2210000'), '221');
  assert.equal(normalizeToOfficialPgcAccount('1200000'), '120');
  assert.equal(normalizeToOfficialPgcAccount('1210000'), '121');
  assert.equal(normalizeToOfficialPgcAccount('1290000'), '129');

  // Official 4-digit PGC accounts preserved
  assert.equal(normalizeToOfficialPgcAccount('4700000'), '4700');
  assert.equal(normalizeToOfficialPgcAccount('4709000'), '4709');
  assert.equal(normalizeToOfficialPgcAccount('4750000'), '4750');
  assert.equal(normalizeToOfficialPgcAccount('4751000'), '4751');
  assert.equal(normalizeToOfficialPgcAccount('4752000'), '4752');
  assert.equal(normalizeToOfficialPgcAccount('5201000'), '5201');

  // Individualized third-party & personnel subaccounts preserved intact
  assert.equal(normalizeToOfficialPgcAccount('4300106'), '4300106');
  assert.equal(normalizeToOfficialPgcAccount('430.0.1.06'), '4300106');
  assert.equal(normalizeToOfficialPgcAccount('4100011'), '4100011');
  assert.equal(normalizeToOfficialPgcAccount('4000003'), '4000003');
  assert.equal(normalizeToOfficialPgcAccount('4650000'), '4650000');

  // ContaSol CSV import normalizes 5700000 -> 570 and 5720001 -> 572 cleanly
  const csv = `ASIAPU;FECAPU;ORDAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
1;05/01/2026 0:00:00;1;5700000;RETIRADA EFECTIVO CAJA;CAJ-01;D;500,00
1;05/01/2026 0:00:00;2;5720001;RETIRADA EFECTIVO BANCO;CAJ-01;H;500,00`;

  const parsed = parseContaSolJournalCsv(csv, { omitCommercialAccounts: false });
  assert.equal(parsed.summary.validEntries, 1);
  assert.equal(parsed.validEntries[0].lines[0].accountCode, '570');
  assert.equal(parsed.validEntries[0].lines[1].accountCode, '572');
  assert.equal(parsed.validEntries[0].concept, 'RETIRADA EFECTIVO CAJA');
});




test('parseHistoricalDate returns empty string by default on invalid/empty dates and parseContaSolJournalCsv rejects entries without valid FECAPU', () => {
  assert.equal(parseHistoricalDate(''), '');
  assert.equal(parseHistoricalDate(undefined), '');
  assert.equal(parseHistoricalDate('fecha-invalida'), '');

  const csv = `ASIAPU;FECAPU;CUEAPU;CONAPU;DOCAPU;D-HAPU;IMEAPU
99;fecha-invalida;5720000;Asiento sin fecha;;D;100,00
99;fecha-invalida;7050000;Asiento sin fecha;;H;100,00`;

  const result = parseContaSolJournalCsv(csv);
  assert.equal(result.summary.validEntries, 0);
  assert.equal(result.summary.invalidEntries, 1);
  assert.ok(result.invalidEntries[0].reason.includes('Fecha inválida o vacía en FECAPU'));
});
