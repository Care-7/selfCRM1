import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountingAlerts } from './accountingAlerts';
import { buildDuplicatePairKey, detectDuplicateFlags } from './duplicateDetector';
import { generateAccountingSnapshot } from './pgcAccounting';
import type { Contact, ManualJournalEntry } from '../types';

test('buildAccountingAlerts detects duplicate entries, unbalanced entries, unlinked 430/410 subaccounts, and negative cash (570)', () => {
  const clients: Contact[] = [
    {
      id: 'cli-linked',
      kind: 'cliente',
      name: 'Cliente Vinculado SL',
      nif: 'B11111111',
      accountCode: '4300001',
      email: '',
      address: '',
      activity: 'General',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  const manualEntries: ManualJournalEntry[] = [
    // Duplicate pair
    {
      id: 'man-dup-1',
      date: '2026-03-01',
      entryDate: '2026-03-01',
      concept: 'Pago alquiler oficina',
      documentNumber: 'ALQ-03',
      source: 'manual',
      lines: [
        { accountCode: '621', accountName: 'Arrendamientos', debit: 500, credit: 0 },
        { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 500 },
      ],
    },
    {
      id: 'man-dup-2',
      date: '2026-03-01',
      entryDate: '2026-03-01',
      concept: 'Pago alquiler oficina',
      documentNumber: 'ALQ-03',
      source: 'imported',
      lines: [
        { accountCode: '621', accountName: 'Arrendamientos', debit: 500, credit: 0 },
        { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 500 },
      ],
    },
    // Unbalanced entry (Debe 200 != Haber 150) + negative cash 570 + unlinked 4300099
    {
      id: 'man-unbal-1',
      date: '2026-03-05',
      entryDate: '2026-03-05',
      concept: 'Asiento descuadrado con caja negativa',
      documentNumber: 'ERR-01',
      source: 'manual',
      lines: [
        { accountCode: '4300099', accountName: '4300099 - Cliente Sin Ficha', debit: 200, credit: 0 },
        { accountCode: '570', accountName: 'Caja, euros', debit: 0, credit: 150 },
      ],
    },
  ];

  const snapshot = generateAccountingSnapshot({
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries,
    year: 2026,
    clients,
  });

  const duplicateFlags = detectDuplicateFlags([], [], manualEntries);

  const alerts = buildAccountingAlerts({
    snapshot,
    duplicateFlags,
    clients,
    suppliers: [],
  });

  assert.ok(alerts.some((a) => a.category === 'duplicate'), 'Must detect duplicate journal entry alert');
  assert.ok(
    alerts.some((a) => a.category === 'unbalanced' && a.severity === 'critical' && a.amount === 50),
    'Must detect unbalanced journal entry (diff = 50 €)'
  );
  assert.ok(
    alerts.some(
      (a) =>
        a.category === 'unlinked_contact' &&
        a.accountCode === '4300099' &&
        a.contactKind === 'cliente'
    ),
    'Must detect unlinked 4300099 client subaccount'
  );
  assert.ok(
    alerts.some(
      (a) =>
        a.category === 'treasury_anomaly' &&
        a.severity === 'critical' &&
        a.accountCode === '570'
    ),
    'Must detect negative/credit cash balance on 570'
  );

  // Dismissed duplicate alert must be excluded when its pair key is in dismissedDuplicateKeys
  const dupAlert = alerts.find((a) => a.category === 'duplicate');
  assert.ok(dupAlert);
  const dismissedKey = buildDuplicatePairKey('journal', dupAlert.matchedEntryIds || [dupAlert.entryId!]);
  const filteredAlerts = buildAccountingAlerts({
    snapshot,
    duplicateFlags,
    clients,
    suppliers: [],
    dismissedDuplicateKeys: [dismissedKey],
  });
  assert.equal(filteredAlerts.some((a) => a.category === 'duplicate'), false);
});
