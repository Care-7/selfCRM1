import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPiloto430AccountCode,
  extractLeadingClientNumber,
  isClient430LeadingNumberEnabled,
  matchesClient430TrailingDigits,
  resolvePilotoClient430Code,
} from './tenantCustomizations';
import { buildContact360Summary, matchClientForAccount } from './clientReports';
import type { Contact, ManualJournalEntry } from '../types';

test('resolvePilotoClient430Code extracts leading 1-3 digit numbers and builds 4300XXX codes', () => {
  assert.equal(extractLeadingClientNumber('46 C Juan Mateo Ordoñez'), 46);
  assert.equal(extractLeadingClientNumber('106 B Sara García'), 106);
  assert.equal(extractLeadingClientNumber('5 C Peter Forten'), 5);
  assert.equal(extractLeadingClientNumber('Comunidad Sin Número'), null);

  assert.equal(buildPiloto430AccountCode(46), '4300046');
  assert.equal(buildPiloto430AccountCode(106), '4300106');
  assert.equal(buildPiloto430AccountCode(5), '4300005');

  assert.equal(resolvePilotoClient430Code('46 C Juan Mateo Ordoñez'), '4300046');
  assert.equal(resolvePilotoClient430Code('106 B Sara García'), '4300106');
  assert.equal(resolvePilotoClient430Code('Comunidad Sin Número'), null);
});

test('isClient430LeadingNumberEnabled is strictly opt-in per tenant (off for base SaaS)', () => {
  assert.equal(isClient430LeadingNumberEnabled(null), false);
  assert.equal(
    isClient430LeadingNumberEnabled({ name: 'Asesoría Base SaaS SL', custom_rules: {} }),
    false
  );
  assert.equal(
    isClient430LeadingNumberEnabled({
      name: 'Asesoría Base SaaS SL',
      custom_rules: { client430LeadingNumberMapping: true },
    }),
    true
  );
  assert.equal(
    isClient430LeadingNumberEnabled({
      name: 'Comunidad Playa Paraíso',
      custom_rules: {},
    }),
    true
  );
  assert.equal(
    isClient430LeadingNumberEnabled({
      name: 'Comunidad Playa Paraíso',
      custom_rules: { client430LeadingNumberMapping: false },
    }),
    false
  );
});

test('matchClientForAccount and buildContact360Summary apply 4300XXX leading number rule ONLY when enabled', () => {
  const clients: Contact[] = [
    {
      id: 'cli-46',
      kind: 'cliente',
      name: '46 C Juan Mateo Ordoñez',
      nif: '12345678A',
      accountCode: undefined, // No accountCode saved yet
      email: '',
      address: '',
      activity: 'Contabilidad Comunidades',
      defaultIva: 21,
      defaultIrpf: 0,
      status: 'Activo',
      historicalVolume: 0,
    },
  ];

  const entries: ManualJournalEntry[] = [
    {
      id: 'man-46-1',
      date: '2026-02-10',
      entryDate: '2026-02-10',
      concept: 'Cuota febrero',
      documentNumber: 'F-46',
      source: 'imported',
      lines: [
        { accountCode: '4300046', accountName: '4300046 - Propietario 46', debit: 250, credit: 0 },
        { accountCode: '705', accountName: 'Prestaciones de servicios', debit: 0, credit: 250 },
      ],
    },
  ];

  // 1. Base SaaS (disabled): does NOT match 4300046 by leading number
  assert.equal(
    matchClientForAccount('4300046', '4300046 - Propietario 46', clients, 'Cuota febrero', {
      client430LeadingNumberMapping: false,
    }),
    undefined
  );
  const baseSummary = buildContact360Summary({
    contact: clients[0],
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: entries,
    customRules: { client430LeadingNumberMapping: false },
  });
  assert.equal(baseSummary.journalMovementsCount, 0);
  assert.equal(baseSummary.pendingBalance, 0);

  // 2. Enabled tenant: automatically links 4300046 and 430.0.0.46 to "46 C Juan Mateo Ordoñez"
  assert.equal(matchesClient430TrailingDigits('430.0.0.46', '46 C Juan Mateo Ordoñez'), true);
  const matched = matchClientForAccount('4300046', '4300046 - Propietario 46', clients, 'Cuota febrero', {
    client430LeadingNumberMapping: true,
  });
  assert.equal(matched?.id, 'cli-46');

  const enabledSummary = buildContact360Summary({
    contact: clients[0],
    issuedInvoices: [],
    receivedInvoices: [],
    manualEntries: entries,
    customRules: { client430LeadingNumberMapping: true },
  });
  assert.equal(enabledSummary.journalMovementsCount, 1);
  assert.equal(enabledSummary.totalBilledOrPurchased, 250);
  assert.equal(enabledSummary.pendingBalance, 250);
  assert.equal(enabledSummary.accountCode, '4300046');
});

test('isClient430LeadingNumberEnabled auto-detects numbered clients with 430xxxx entries unless explicitly disabled', () => {
  const numberedClients = [{ name: '46 C Juan Mateo Ordoñez' }];
  const entriesWith430 = [{ lines: [{ accountCode: '4300046' }] }];

  assert.equal(
    isClient430LeadingNumberEnabled({ name: 'Comunidad Demo', custom_rules: null }, numberedClients, entriesWith430),
    true
  );
  assert.equal(
    isClient430LeadingNumberEnabled(
      { name: 'Comunidad Demo', custom_rules: { client430LeadingNumberMapping: false } },
      numberedClients,
      entriesWith430
    ),
    false
  );
});
