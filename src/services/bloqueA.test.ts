import test from 'node:test';
import assert from 'node:assert/strict';
import { supabase } from '../lib/supabase';
import { issueInvoice, updateIssuedInvoice } from './issuedInvoicesService';
import { createClient } from './clientsService';
import { updateManualJournalEntry, validateManualJournalLines } from './manualJournalService';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const INV_ID = '22222222-2222-4222-8222-222222222222';
const ACT_ID = '33333333-3333-4333-8333-333333333333';
const CLI_ID = '44444444-4444-4444-8444-444444444444';
const ENTRY_ID = '55555555-5555-4555-8555-555555555555';

test('updateIssuedInvoice allows full editing of an issued invoice when verifactuEnabled is false', async () => {
  const originalFrom = supabase.from.bind(supabase);
  let capturedPayload: any = null;

  (supabase as any).from = (table: string) => {
    assert.equal(table, 'issued_invoices');
    return {
      update: (payload: Record<string, any>) => {
        capturedPayload = payload;
        return {
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: INV_ID,
                    organization_id: ORG_ID,
                    invoice_number: payload.invoice_number,
                    sequence_number: payload.sequence_number,
                    tax_base: payload.tax_base,
                    vat_total: payload.vat_total,
                    total_amount: payload.total_amount,
                    payment_status: payload.payment_status,
                    notes: payload.notes,
                    verifactu_locked: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      },
    };
  };

  try {
    const updated = await updateIssuedInvoice(
      INV_ID,
      ORG_ID,
      {
        invoice_number: 'CC-2026-0088',
        series: 'CC',
        issue_date: '2026-04-12',
        tax_base: 1200,
        vat_total: 252,
        irpf_total: 0,
        total_amount: 1452,
        payment_status: 'paid',
        notes: 'Rectificado manualmente en modo On-Hold',
      },
      false
    );

    assert.equal(updated.invoice_number, 'CC-2026-0088');
    assert.equal(updated.sequence_number, 88);
    assert.equal(updated.total_amount, 1452);
    assert.equal(updated.payment_status, 'paid');
    assert.equal(capturedPayload?.invoice_number, 'CC-2026-0088');
    assert.equal(capturedPayload?.sequence_number, 88);
  } finally {
    (supabase as any).from = originalFrom;
  }
});

test('updateIssuedInvoice blocks editing a locked invoice when verifactuEnabled is true', async () => {
  const originalFrom = supabase.from.bind(supabase);

  (supabase as any).from = () => ({
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: async () => ({
            data: { verifactu_locked: true, is_migrated: false },
            error: null,
          }),
        }),
      }),
    }),
  });

  try {
    await assert.rejects(
      () =>
        updateIssuedInvoice(
          INV_ID,
          ORG_ID,
          { invoice_number: 'CC-2026-9999', tax_base: 500 },
          true
        ),
      /Inmutabilidad VeriFactu/
    );
  } finally {
    (supabase as any).from = originalFrom;
  }
});

test('issueInvoice passes exact manual invoice_number, sequence_number and verifactu_enabled to RPC', async () => {
  const originalRpc = supabase.rpc.bind(supabase);
  let capturedRpcName = '';
  let capturedParams: Record<string, any> = {};

  (supabase as any).rpc = async (fnName: string, params: Record<string, any>) => {
    capturedRpcName = fnName;
    capturedParams = params;
    return {
      data: {
        id: INV_ID,
        organization_id: ORG_ID,
        invoice_number: params.p_invoice_number,
        sequence_number: params.p_sequence_number,
        series: params.p_series,
        verifactu_locked: false,
      },
      error: null,
    };
  };

  try {
    const result = await issueInvoice({
      organization_id: ORG_ID,
      activity_id: ACT_ID,
      client_id: CLI_ID,
      series: 'CC',
      document_type: 'normal',
      invoice_number: 'CC-2026-0045',
      verifactu_enabled: false,
      issuer_snapshot: { name: 'Emisor SL', tax_id: 'B12345678' },
      client_snapshot: { name: 'Cliente Test', tax_id: '' },
      lines: [
        {
          id: 'l1',
          description: 'Servicio mensual',
          quantity: 1,
          unit_price: 500,
          vat_rate: 21,
          irpf_rate: 0,
          tax_base: 500,
          vat_amount: 105,
          irpf_amount: 0,
          total: 605,
        },
      ],
      tax_base: 500,
      vat_total: 105,
      irpf_total: 0,
      total_amount: 605,
      issue_date: '2026-05-01',
    });

    assert.equal(capturedRpcName, 'issue_invoice_atomic');
    assert.equal(capturedParams.p_invoice_number, 'CC-2026-0045');
    assert.equal(capturedParams.p_sequence_number, 45);
    assert.equal(capturedParams.p_verifactu_enabled, false);
    assert.equal(result.invoice_number, 'CC-2026-0045');
  } finally {
    (supabase as any).rpc = originalRpc;
  }
});

test('createClient accepts empty email (stored as null) and rejects malformed email', async () => {
  const originalFrom = supabase.from.bind(supabase);
  let insertedPayload: any = null;

  (supabase as any).from = (table: string) => {
    assert.equal(table, 'clients');
    return {
      insert: (payload: Record<string, any>) => {
        insertedPayload = payload;
        return {
          select: () => ({
            single: async () => ({
              data: { id: CLI_ID, ...payload, is_active: true, created_at: '', updated_at: '' },
              error: null,
            }),
          }),
        };
      },
    };
  };

  try {
    const created = await createClient({
      organization_id: ORG_ID,
      name: 'Inquilino Sin Correo',
      tax_id: '',
      email: '   ',
    });

    assert.equal(created.name, 'Inquilino Sin Correo');
    assert.equal(insertedPayload?.email, null);

    await assert.rejects(
      () =>
        createClient({
          organization_id: ORG_ID,
          name: 'Cliente Email Incorrecto',
          email: 'no-es-un-email',
        }),
      /correo electrónico válido/i
    );
  } finally {
    (supabase as any).from = originalFrom;
  }
});

test('updateManualJournalEntry validates double entry and persists updated lines cleanly', async () => {
  // Rejects unbalanced entry before hitting DB
  const invalidCheck = validateManualJournalLines([
    { accountCode: '640', accountName: 'Sueldos', debit: 1000, credit: 0 },
    { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 900 },
  ]);
  assert.equal(invalidCheck.isValid, false);

  await assert.rejects(
    () =>
      updateManualJournalEntry(ENTRY_ID, {
        organization_id: ORG_ID,
        entry_date: '2026-06-01',
        concept: 'Asiento descuadrado',
        lines: [
          { accountCode: '640', accountName: 'Sueldos', debit: 1000, credit: 0 },
          { accountCode: '572', accountName: 'Bancos', debit: 0, credit: 950 },
        ],
      }),
    /descuadrado/i
  );

  // Persists balanced update cleanly
  const originalFrom = supabase.from.bind(supabase);
  let capturedUpdate: any = null;

  (supabase as any).from = (table: string) => {
    assert.equal(table, 'manual_journal_entries');
    return {
      update: (payload: Record<string, any>) => {
        capturedUpdate = payload;
        const resultObj = {
          eq: () => resultObj,
          select: () => ({
            single: async () => ({
              data: {
                id: ENTRY_ID,
                organization_id: ORG_ID,
                activity_id: null,
                entry_date: payload.entry_date,
                document_number: payload.document_number,
                concept: payload.concept,
                source: 'manual',
                lines: payload.lines,
                created_at: '2026-06-01T10:00:00Z',
              },
              error: null,
            }),
          }),
        };
        return resultObj;
      },
    };
  };

  try {
    const updated = await updateManualJournalEntry(ENTRY_ID, {
      organization_id: ORG_ID,
      entry_date: '2026-06-15',
      document_number: 'AJ-001',
      concept: 'Asiento corregido de amortización',
      lines: [
        { accountCode: '681', accountName: 'Amortización inmovilizado material', debit: 450, credit: 0 },
        { accountCode: '281', accountName: 'Amortización acumulada', debit: 0, credit: 450 },
      ],
    });

    assert.equal(updated.id, ENTRY_ID);
    assert.equal(updated.concept, 'Asiento corregido de amortización');
    assert.equal(updated.totalDebit, 450);
    assert.equal(updated.totalCredit, 450);
    assert.equal(capturedUpdate?.lines.length, 2);
    assert.equal(capturedUpdate?.lines[0].debit, 450);
    assert.equal(capturedUpdate?.lines[1].credit, 450);
  } finally {
    (supabase as any).from = originalFrom;
  }
});
