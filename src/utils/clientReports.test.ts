import test from 'node:test';
import assert from 'node:assert/strict';
import type { Contact, IssuedInvoice, ManualJournalEntry, ReceivedInvoice } from '../types';
import {
  buildContact360Summary,
  detectMissingContactsFromAccounting,
  matchClientForAccount,
  matchContactForAccount,
  matchSupplierForAccount,
  normalizePgcAccountCode,
} from './clientReports';
import { generateContact360Pdf } from '../services/reportsPdfService';
import { canDeleteIssuedInvoice } from '../services/invoiceService';

const CLIENT_A: Contact = {
  id: 'cli-a',
  kind: 'cliente',
  name: 'Comunidad Mayor 18',
  nif: 'H28111222',
  accountCode: '4300106',
  email: 'mayor18@comunidad.es',
  address: 'Calle Mayor 18',
  activity: 'Contabilidad Comunidades',
  defaultIva: 21,
  defaultIrpf: 0,
  status: 'Activo',
  historicalVolume: 0,
};

const SUPPLIER_B: Contact = {
  id: 'sup-b',
  kind: 'proveedor',
  name: 'Suministros Eléctricos Norte SL',
  nif: 'B88776655',
  accountCode: '4100011',
  email: 'facturas@suministrosnorte.es',
  address: 'Pol. Norte 4',
  activity: 'Contabilidad Comunidades',
  defaultIva: 21,
  defaultIrpf: 0,
  status: 'Activo',
  historicalVolume: 0,
};

test('normalizePgcAccountCode and matchers link dotted ContaSol subaccounts (430* and 410*/400*) accurately', () => {
  assert.equal(normalizePgcAccountCode('430.0.1.06'), '4300106');
  assert.equal(normalizePgcAccountCode('410.0.0.11'), '4100011');
  assert.equal(normalizePgcAccountCode(' 400.00.25 '), '4000025');

  const matchedClient = matchClientForAccount('430.0.1.06', '430.0.1.06 - Clientes', [CLIENT_A]);
  assert.equal(matchedClient?.id, 'cli-a');

  const matchedSupplier = matchSupplierForAccount('410.0.0.11', 'Acreedores', [SUPPLIER_B]);
  assert.equal(matchedSupplier?.id, 'sup-b');

  const unifiedClient = matchContactForAccount('4300106', '', [CLIENT_A, SUPPLIER_B]);
  assert.equal(unifiedClient?.id, 'cli-a');

  const unifiedSupplierByName = matchContactForAccount(
    '410',
    '410 - Suministros Eléctricos Norte SL',
    [CLIENT_A, SUPPLIER_B]
  );
  assert.equal(unifiedSupplierByName?.id, 'sup-b');
});

test('buildContact360Summary links F_APU imported entries for both Clients (430*) and Suppliers (410*) without duplicates', () => {
  const importedEntries: ManualJournalEntry[] = [
    // Opening entry (Asiento de apertura)
    {
      id: 'fapu-open',
      date: '2026-01-01',
      entryDate: '2026-01-01',
      concept: 'Asiento de apertura ejercicio 2026',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '430.0.1.06', accountName: '4300106 - Comunidad Mayor 18', debit: 500, credit: 0 },
        { accountCode: '410.0.0.11', accountName: '4100011 - Suministros Eléctricos Norte SL', debit: 0, credit: 300 },
        { accountCode: '1000000', accountName: 'Capital', debit: 0, credit: 200 },
      ],
    },
    // Imported client invoice & partial cobro
    {
      id: 'fapu-cli-inv',
      date: '2026-02-10',
      entryDate: '2026-02-10',
      documentNumber: 'CC-2026-010',
      concept: 'Factura CC-2026-010 Comunidad Mayor 18',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '4300106', accountName: 'Comunidad Mayor 18', debit: 1210, credit: 0 },
        { accountCode: '7050000', accountName: 'Prestación servicios', debit: 0, credit: 1000 },
        { accountCode: '4770000', accountName: 'IVA Repercutido', debit: 0, credit: 210 },
      ],
    },
    {
      id: 'fapu-cli-cobro',
      date: '2026-02-20',
      entryDate: '2026-02-20',
      documentNumber: 'COB-01',
      concept: 'Cobro transferencia Comunidad Mayor 18',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '5720001', accountName: 'Bancos', debit: 1000, credit: 0 },
        { accountCode: '4300106', accountName: 'Comunidad Mayor 18', debit: 0, credit: 1000 },
      ],
    },
    // Imported supplier purchase & partial payment
    {
      id: 'fapu-sup-exp',
      date: '2026-03-01',
      entryDate: '2026-03-01',
      documentNumber: 'PROV-99',
      concept: 'Factura suministro eléctrico',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '6280000', accountName: 'Suministros', debit: 500, credit: 0 },
        { accountCode: '4720000', accountName: 'IVA Soportado', debit: 105, credit: 0 },
        { accountCode: '4100011', accountName: 'Suministros Eléctricos Norte SL', debit: 0, credit: 605 },
      ],
    },
    {
      id: 'fapu-sup-pago',
      date: '2026-03-10',
      entryDate: '2026-03-10',
      documentNumber: 'PAG-01',
      concept: 'Pago Suministros Eléctricos Norte SL',
      source: 'imported',
      sourceType: 'imported',
      lines: [
        { accountCode: '4100011', accountName: 'Suministros Eléctricos Norte SL', debit: 500, credit: 0 },
        { accountCode: '5720001', accountName: 'Bancos', debit: 0, credit: 500 },
      ],
    },
  ];

  const clientSummary = buildContact360Summary({
    contact: CLIENT_A,
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: importedEntries,
    year: 2026,
  });

  // Client: opening 500, billed 1210, collected 1000, live pending = 1710 - 1000 = 710
  assert.equal(clientSummary.openingBalance, 500);
  assert.equal(clientSummary.totalBilledOrPurchased, 1210);
  assert.equal(clientSummary.totalSettled, 1000);
  assert.equal(clientSummary.pendingBalance, 710);
  assert.equal(clientSummary.timeline.length, 3);

  const supplierSummary = buildContact360Summary({
    contact: SUPPLIER_B,
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: importedEntries,
    year: 2026,
  });

  // Supplier: opening 300, purchased 605, paid 500, live pending = 905 - 500 = 405
  assert.equal(supplierSummary.openingBalance, 300);
  assert.equal(supplierSummary.totalBilledOrPurchased, 605);
  assert.equal(supplierSummary.totalSettled, 500);
  assert.equal(supplierSummary.pendingBalance, 405);
  assert.equal(supplierSummary.timeline.length, 3);

  // Also ensure PDF 360° generates cleanly for a supplier
  const supplierPdf = generateContact360Pdf({
    contact: SUPPLIER_B,
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: importedEntries,
  });
  const pdfBytes = new Uint8Array(supplierPdf.output('arraybuffer'));
  assert.equal(String.fromCharCode(...pdfBytes.slice(0, 5)), '%PDF-');
  assert.ok(pdfBytes.byteLength > 1000);
});

test('detectMissingContactsFromAccounting finds 430xxxx and 410xxxx/400xxxx subaccounts without contact records', () => {
  const entries: ManualJournalEntry[] = [
    {
      id: 'm-1',
      date: '2026-04-01',
      entryDate: '2026-04-01',
      concept: 'Factura cliente nuevo',
      source: 'imported',
      lines: [
        { accountCode: '4300106', accountName: '4300106 - Comunidad Mayor 18', debit: 100, credit: 0 }, // already exists
        { accountCode: '4300250', accountName: '4300250 - Comunidad Gran Vía 9', debit: 250, credit: 0 }, // missing
        { accountCode: '430', accountName: 'Clientes', debit: 50, credit: 0 }, // generic 3-digit ignored
        { accountCode: '7050000', accountName: 'Ingresos', debit: 0, credit: 400 },
      ],
    },
    {
      id: 'm-2',
      date: '2026-04-02',
      entryDate: '2026-04-02',
      concept: 'Compra proveedor nuevo',
      source: 'imported',
      lines: [
        { accountCode: '6000000', accountName: 'Compras', debit: 600, credit: 0 },
        { accountCode: '4100011', accountName: 'Suministros Eléctricos Norte SL', debit: 0, credit: 200 }, // already exists
        { accountCode: '4000055', accountName: '4000055 - Papelera Central SL', debit: 0, credit: 400 }, // missing
      ],
    },
  ];

  const detected = detectMissingContactsFromAccounting({
    clients: [CLIENT_A],
    suppliers: [SUPPLIER_B],
    manualEntries: entries,
  });

  assert.equal(detected.missingClients.length, 1);
  assert.equal(detected.missingClients[0].accountCode, '4300250');
  assert.equal(detected.missingClients[0].suggestedName, 'Comunidad Gran Vía 9');

  assert.equal(detected.missingSuppliers.length, 1);
  assert.equal(detected.missingSuppliers[0].accountCode, '4000055');
  assert.equal(detected.missingSuppliers[0].suggestedName, 'Papelera Central SL');
  assert.equal(detected.all.length, 2);
});

test('canDeleteIssuedInvoice enforces VeriFactu RD 1007/2023 block when active & hashed, and allows otherwise', () => {
  const hashedNormal: Partial<IssuedInvoice> = {
    documentType: 'normal',
    veriFactuHash: 'SHA256-CHAIN-ABC123',
  };
  const unhashedNormal: Partial<IssuedInvoice> = {
    documentType: 'normal',
    veriFactuHash: undefined,
  };
  const proforma: Partial<IssuedInvoice> = {
    documentType: 'proforma',
    veriFactuHash: 'SHOULD-NOT-BLOCK',
  };

  // VeriFactu ON + normal with hash -> BLOCKED
  const blocked = canDeleteIssuedInvoice(hashedNormal, true);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reason?.includes('Rectificativa'));

  // VeriFactu OFF (paused) + normal with hash -> STILL BLOCKED (irreversible cryptographic immutability)
  const blockedWhenPaused = canDeleteIssuedInvoice(hashedNormal, false);
  assert.equal(blockedWhenPaused.allowed, false);

  // VeriFactu ON + normal draft without hash -> ALLOWED
  const allowedDraft = canDeleteIssuedInvoice(unhashedNormal, true);
  assert.equal(allowedDraft.allowed, true);

  // VeriFactu ON + proforma -> ALLOWED
  const allowedProforma = canDeleteIssuedInvoice(proforma, true);
  assert.equal(allowedProforma.allowed, true);
});
