import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateInvoicePdf,
  downloadInvoicePdf,
  sanitizePdfFileName,
} from './invoicePdfService';
import type { IssuedInvoice } from '../types';

function createMockInvoice(overrides: Partial<IssuedInvoice> = {}): IssuedInvoice {
  return {
    id: 'inv-test-1',
    number: 'CC-2026-0001',
    series: 'CC-2026',
    sequenceNumber: 1,
    documentType: 'normal',
    clientId: 'cli-1',
    clientName: 'Cliente Ejemplo S.L.',
    clientNif: 'B12345678',
    activity: 'Contabilidad Comunidades',
    issueDate: '2026-03-15',
    dueDate: '2026-04-15',
    lines: [
      { id: 'l-1', description: 'Servicios contables mensuales', quantity: 1, unitPrice: 100 },
      { id: 'l-2', description: 'Asesoría fiscal trimestral', quantity: 2, unitPrice: 50 },
    ],
    ivaRate: 21,
    irpfRate: 0,
    status: 'Pendiente',
    veriFactuLocked: true,
    veriFactuHash: 'D9B1842838C61D4C667468175510617F6A34F9AE157A3D365314782F482F62DA',
    veriFactuTimestamp: '2026-03-15T10:00:00Z',
    verifactuQrUrl: 'https://sede.agenciatributaria.gob.es/test',
    isMigrated: false,
    issuerSnapshot: {
      name: 'Mi Empresa Asesores S.L.',
      tax_id: 'B99887766',
      address: 'Calle Mayor 10',
      city: 'Madrid',
      postal_code: '28001',
      email: 'facturacion@miempresa.com',
      iban: 'ES9121000418450200051332',
    },
    clientSnapshot: {
      name: 'Cliente Ejemplo S.L.',
      tax_id: 'B12345678',
      address: 'Gran Vía 45',
      city: 'Madrid',
      postal_code: '28013',
      email: 'contabilidad@cliente.com',
    },
    taxBase: 200,
    vatTotal: 42,
    irpfTotal: 0,
    totalAmount: 242,
    ...overrides,
  };
}

test('sanitizePdfFileName normalizes and removes invalid characters', () => {
  assert.equal(
    sanitizePdfFileName('CC/2026/0001', 'Acme Corp S.L.'),
    'CC-2026-0001_Acme_Corp_S.L..pdf'
  );

  // Removes diacritics and special characters
  assert.equal(
    sanitizePdfFileName('REC:2026*002', 'Construcción & Diseño?'),
    'REC-2026-002_Construccion_&_Diseno.pdf'
  );

  // Handles missing or empty client name
  assert.equal(sanitizePdfFileName('ALB-0005', ''), 'ALB-0005.pdf');
  assert.equal(sanitizePdfFileName('', 'Cliente'), 'Factura_Cliente.pdf');
});

test('generateInvoicePdf generates valid %PDF- header for normal VeriFactu locked invoice', () => {
  const inv = createMockInvoice({
    documentType: 'normal',
    veriFactuLocked: true,
    isMigrated: false,
  });

  const doc = generateInvoicePdf(inv);
  const arrayBuffer = doc.output('arraybuffer');
  const bytes = new Uint8Array(arrayBuffer);
  const header = String.fromCharCode(...bytes.slice(0, 5));

  assert.equal(header, '%PDF-');
  assert.ok(bytes.length > 1000, 'PDF should have significant binary content');
  assert.equal(doc.getNumberOfPages(), 1);
});

test('generateInvoicePdf generates valid PDF for rectificativa invoice', () => {
  const inv = createMockInvoice({
    documentType: 'rectificativa',
    number: 'REC-2026-0001',
    rectifiedInvoiceId: 'CC-2026-0001',
    rectificationReason: 'Corrección de tipo de IVA aplicado',
    veriFactuLocked: true,
    isMigrated: false,
  });

  const doc = generateInvoicePdf(inv);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  const header = String.fromCharCode(...bytes.slice(0, 5));

  assert.equal(header, '%PDF-');
  assert.ok(bytes.length > 1000);
});

test('generateInvoicePdf generates valid PDF for proforma and albaran without crashing', () => {
  // Proforma
  const proforma = createMockInvoice({
    documentType: 'proforma',
    number: 'PROF-2026-0001',
    veriFactuLocked: false,
  });
  const docPro = generateInvoicePdf(proforma);
  assert.equal(String.fromCharCode(...new Uint8Array(docPro.output('arraybuffer')).slice(0, 5)), '%PDF-');

  // Albarán non-valued
  const albaranNonValued = createMockInvoice({
    documentType: 'albaran',
    number: 'ALB-2026-0001',
    isValued: false,
    veriFactuLocked: false,
  });
  const docAlb = generateInvoicePdf(albaranNonValued);
  assert.equal(String.fromCharCode(...new Uint8Array(docAlb.output('arraybuffer')).slice(0, 5)), '%PDF-');
});

test('generateInvoicePdf generates valid PDF for migrated invoice (isMigrated === true)', () => {
  const migratedInv = createMockInvoice({
    documentType: 'normal',
    number: 'FAC-2025-0999',
    isMigrated: true,
    veriFactuLocked: true,
  });

  const doc = generateInvoicePdf(migratedInv);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...bytes.slice(0, 5)), '%PDF-');
});

test('generateInvoicePdf handles completely missing optional fields gracefully', () => {
  const minimalInvoice: IssuedInvoice = {
    id: 'inv-min-1',
    number: 'INV-MIN-01',
    series: 'CC',
    documentType: 'normal',
    clientId: 'cli-x',
    clientName: '',
    clientNif: '',
    activity: 'Actividad Principal',
    issueDate: '2026-01-01',
    dueDate: '',
    lines: [],
    ivaRate: 21,
    irpfRate: 0,
    status: 'Pendiente',
    veriFactuLocked: false,
  };

  const doc = generateInvoicePdf(minimalInvoice);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...bytes.slice(0, 5)), '%PDF-');
  assert.equal(doc.getNumberOfPages(), 1);
});

test('generateInvoicePdf automatically paginates invoices with many lines', () => {
  const manyLines = Array.from({ length: 45 }, (_, i) => ({
    id: `line-${i + 1}`,
    description: `Concepto extendido de facturación con desglose de servicios prestados número ${i + 1}`,
    quantity: 1,
    unitPrice: 25,
  }));

  const largeInvoice = createMockInvoice({
    lines: manyLines,
    taxBase: 45 * 25,
    vatTotal: 45 * 25 * 0.21,
    totalAmount: 45 * 25 * 1.21,
  });

  const doc = generateInvoicePdf(largeInvoice);
  assert.ok(doc.getNumberOfPages() > 1, `Large invoice should have multiple pages, got ${doc.getNumberOfPages()}`);
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  assert.equal(String.fromCharCode(...bytes.slice(0, 5)), '%PDF-');
});

test('downloadInvoicePdf returns valid blob, fileName and success', () => {
  const inv = createMockInvoice();
  const result = downloadInvoicePdf(inv);

  assert.equal(result.success, true);
  assert.equal(result.fileName, 'CC-2026-0001_Cliente_Ejemplo_S.L..pdf');
  assert.ok(result.blob instanceof Blob);
  assert.ok(result.blob.size > 1000);
});

test('generateInvoicePdf hides VeriFactu QR and stamp when verifactuEnabled is false', () => {
  const inv = createMockInvoice({
    veriFactuLocked: true,
    veriFactuHash: 'ABCDEF1234567890'.repeat(4),
  });

  const pdfEnabled = generateInvoicePdf(inv, { verifactuEnabled: true });
  const pdfDisabled = generateInvoicePdf(inv, { verifactuEnabled: false });

  const enabledText = pdfEnabled.output('datauristring');
  const disabledText = pdfDisabled.output('datauristring');

  // Decode base64 PDF stream to inspect embedded text
  const enabledRaw = Buffer.from(enabledText.split(',')[1], 'base64').toString('latin1');
  const disabledRaw = Buffer.from(disabledText.split(',')[1], 'base64').toString('latin1');

  assert.ok(enabledRaw.includes('COTEJO OFICIAL AEAT'), 'PDF with verifactuEnabled=true must include VeriFactu stamp');
  assert.ok(enabledRaw.includes('Sello Digital VeriFactu'), 'PDF with verifactuEnabled=true must include VeriFactu title');
  assert.equal(disabledRaw.includes('COTEJO OFICIAL AEAT'), false, 'PDF with verifactuEnabled=false must hide VeriFactu stamp');
  assert.equal(disabledRaw.includes('Sello Digital VeriFactu'), false, 'PDF with verifactuEnabled=false must hide VeriFactu title');
});

test('generateInvoicePdf includes full issuer fiscal address (snapshot and fallback) and never prints Serie:', () => {
  const legacyInvoice = createMockInvoice({
    number: 'CC-2026-0042',
    series: 'CC-2026',
    issuerSnapshot: {
      name: 'Despacho Fiscal Piloto SL',
      tax_id: 'B88776655',
    },
  });

  const doc = generateInvoicePdf(legacyInvoice, {
    organizationAddress: 'Paseo de la Castellana 200, Planta 4, 28046 Madrid',
    organizationEmail: 'facturas@despachopiloto.es',
    verifactuEnabled: false,
  });

  const dataUri = doc.output('datauristring');
  const rawPdf = Buffer.from(dataUri.split(',')[1], 'base64').toString('latin1');

  assert.ok(
    rawPdf.includes('Paseo de la Castellana 200'),
    'PDF must render full issuer fiscal address from organization fallback'
  );
  assert.ok(
    rawPdf.includes('CC-2026-0042'),
    'PDF must render invoice number prominently in header'
  );
  assert.equal(
    rawPdf.includes('Serie:'),
    false,
    'PDF header must NOT contain "Serie:" label'
  );
});

test('generateInvoicePdf prints Forma de pago ONLY when paymentMethod is specified and encodes Spanish tildes cleanly', () => {
  const blankMethodInvoice = createMockInvoice({
    paymentMethod: undefined,
    notes: 'Operación económica sujeta a régimen general · Dirección técnica',
  });
  const blankDoc = generateInvoicePdf(blankMethodInvoice, { verifactuEnabled: false });
  const blankRaw = Buffer.from(
    blankDoc.output('datauristring').split(',')[1],
    'base64'
  ).toString('latin1');

  assert.equal(
    blankRaw.includes('Forma de pago:'),
    false,
    'PDF must NOT print "Forma de pago:" when paymentMethod is blank/undefined'
  );
  assert.ok(blankRaw.includes('Fecha de emisión:'), 'PDF must include accented Fecha de emisión');
  assert.ok(blankRaw.includes('Página 1 de 1'), 'PDF footer must include accented Página');
  assert.equal(blankRaw.includes('\x00F\x00'), false, 'Invoice PDF must not trigger broken UTF-16BE mode');

  const withMethodInvoice = createMockInvoice({
    paymentMethod: 'Transferencia bancaria',
  });
  const withDoc = generateInvoicePdf(withMethodInvoice, { verifactuEnabled: false });
  const withRaw = Buffer.from(
    withDoc.output('datauristring').split(',')[1],
    'base64'
  ).toString('latin1');

  assert.ok(
    withRaw.includes('Forma de pago: Transferencia bancaria'),
    'PDF must print Forma de pago when paymentMethod is provided'
  );
  assert.equal(
    withRaw.includes('Cuenta de domiciliación'),
    false,
    'PDF must NOT print Cuenta de domiciliación for Transferencia bancaria'
  );
});

test('generateInvoicePdf prints Cuenta de domiciliación (IBAN) when paymentMethod is Domiciliación bancaria', () => {
  const domInvoice = createMockInvoice({
    paymentMethod: 'Domiciliación bancaria',
    clientIban: 'ES66 2100 0418 4012 3456 7891',
  });
  const doc = generateInvoicePdf(domInvoice, { verifactuEnabled: false });
  const rawPdf = Buffer.from(
    doc.output('datauristring').split(',')[1],
    'base64'
  ).toString('latin1');

  assert.ok(
    rawPdf.includes('Forma de pago: Domiciliación bancaria'),
    'PDF must print Domiciliación bancaria payment method'
  );
  assert.ok(
    rawPdf.includes('Cuenta de domiciliación \\(IBAN\\):') &&
      rawPdf.includes('ES66 2100 0418 4012 3456 7891'),
    'PDF must print client domiciliación IBAN when payment method is Domiciliación bancaria'
  );
});



