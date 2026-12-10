import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONCEPT_HISTORY_STORAGE_KEY,
  extractSavedConcepts,
  saveConceptToHistory,
  getMergedConceptSuggestions,
} from './conceptHistory';
import type { IssuedInvoice, ReceivedInvoice } from '../types';

function createMockLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test('extractSavedConcepts deduplicates case-insensitively and preserves latest unitPrice & ivaRate', () => {
  const issued: IssuedInvoice[] = [
    {
      id: 'inv-old',
      number: 'CC-2026-001',
      series: 'CC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Comunidad A',
      clientNif: 'H11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-01-15',
      dueDate: '2026-02-15',
      lines: [
        { id: 'l1', description: 'Cuota mensual contabilidad', quantity: 1, unitPrice: 300 },
      ],
      ivaRate: 21,
      irpfRate: 0,
      status: 'Cobrada',
      veriFactuLocked: false,
    },
    {
      id: 'inv-new',
      number: 'CC-2026-012',
      series: 'CC',
      documentType: 'normal',
      clientId: 'c1',
      clientName: 'Comunidad A',
      clientNif: 'H11111111',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      lines: [
        { id: 'l2', description: 'cuota mensual contabilidad', quantity: 1, unitPrice: 350 },
        { id: 'l3', description: 'Cierre ejercicio fiscal', quantity: 1, unitPrice: 600 },
      ],
      ivaRate: 21,
      irpfRate: 0,
      status: 'Pendiente',
      veriFactuLocked: false,
    },
  ];

  const received: ReceivedInvoice[] = [
    {
      id: 'rec-1',
      number: 'EXP-1',
      supplierId: 's1',
      supplierName: 'Telefónica',
      supplierNif: 'A82018474',
      activity: 'Contabilidad Comunidades',
      issueDate: '2026-12-05',
      concept: 'Fibra óptica despacho',
      pgcAccountCode: '628',
      pgcAccountName: 'Suministros',
      baseAmount: 45,
      ivaRate: 21,
      status: 'Pendiente',
      deductible: true,
    },
  ];

  const extracted = extractSavedConcepts(issued, received);
  assert.equal(extracted.length, 3);

  const cuota = extracted.find((c) => c.description.toLowerCase() === 'cuota mensual contabilidad');
  assert.ok(cuota);
  assert.equal(cuota.unitPrice, 350, 'Most recent invoice price (350) must win');
  assert.equal(cuota.ivaRate, 21);

  const fibra = extracted.find((c) => c.description === 'Fibra óptica despacho');
  assert.ok(fibra);
  assert.equal(fibra.source, 'expense');
  assert.equal(fibra.unitPrice, 45);
});

test('saveConceptToHistory and getMergedConceptSuggestions persist, prioritize recent history, and handle storage errors safely', () => {
  const storage = createMockLocalStorage();

  saveConceptToHistory(
    { description: 'Asesoría fiscal mensual', unitPrice: 400, ivaRate: 21, source: 'invoice' },
    storage
  );
  saveConceptToHistory(
    { description: 'Licencia software contable', unitPrice: 89, ivaRate: 21, source: 'expense' },
    storage
  );
  // Updating an existing concept moves it to the top with updated price
  const updated = saveConceptToHistory(
    { description: 'asesoría fiscal mensual', unitPrice: 425, ivaRate: 21, source: 'invoice' },
    storage
  );

  assert.equal(updated.length, 2);
  assert.equal(updated[0].unitPrice, 425);
  assert.ok(storage.getItem(CONCEPT_HISTORY_STORAGE_KEY));

  const merged = getMergedConceptSuggestions(
    [
      {
        id: 'inv-1',
        number: 'F-1',
        series: 'F',
        documentType: 'normal',
        clientId: 'c1',
        clientName: 'Cli',
        clientNif: 'B11111111',
        activity: 'General',
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        lines: [
          { id: '1', description: 'Asesoría fiscal mensual', quantity: 1, unitPrice: 300 },
          { id: '2', description: 'Auditoría anual', quantity: 1, unitPrice: 1200 },
        ],
        ivaRate: 21,
        irpfRate: 0,
        status: 'Pendiente',
        veriFactuLocked: false,
      },
    ],
    [],
    storage
  );

  assert.equal(merged.length, 3);
  assert.equal(merged[0].unitPrice, 425, 'Saved history entry should take precedence');
  assert.ok(merged.some((c) => c.description === 'Auditoría anual'));

  // Broken storage never crashes
  const brokenStorage = {
    getItem: () => {
      throw new Error('QuotaExceeded');
    },
    setItem: () => {
      throw new Error('QuotaExceeded');
    },
  };
  assert.doesNotThrow(() => {
    saveConceptToHistory({ description: 'Test seguro' }, brokenStorage);
    getMergedConceptSuggestions([], [], brokenStorage);
  });
});
