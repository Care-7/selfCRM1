import { supabase } from '../lib/supabase';
import type {
  CreateManualJournalEntryInput,
  ManualJournalEntryRow,
  ManualJournalLineDb,
} from '../types/database';
import type { ManualJournalEntry, ManualJournalLine } from '../types';
import { round2 } from '../utils/finance';
import { isValidUuid, mapDatabaseError } from './databaseErrors';

/**
 * Validates that a journal entry is strictly balanced (Debe === Haber)
 * and contains at least two lines.
 */
export function validateManualJournalLines(lines: ManualJournalLine[]): {
  isValid: boolean;
  totalDebit: number;
  totalCredit: number;
  difference: number;
  errorMessage?: string;
} {
  if (!lines || lines.length < 2) {
    return {
      isValid: false,
      totalDebit: 0,
      totalCredit: 0,
      difference: 0,
      errorMessage: 'El asiento debe contener al menos 2 apuntes contables (partida doble).',
    };
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const code = String(line?.accountCode ?? line?.account_code ?? '').trim();
    if (!code) {
      return {
        isValid: false,
        totalDebit: 0,
        totalCredit: 0,
        difference: 0,
        errorMessage: `La línea ${i + 1} no tiene una cuenta contable asignada.`,
      };
    }
  }

  const totalDebit = round2(lines.reduce((s, l) => s + (Number(l?.debit ?? l?.debe) || 0), 0));
  const totalCredit = round2(lines.reduce((s, l) => s + (Number(l?.credit ?? l?.haber) || 0), 0));
  const difference = round2(Math.abs(totalDebit - totalCredit));

  if (difference >= 0.005) {
    return {
      isValid: false,
      totalDebit,
      totalCredit,
      difference,
      errorMessage: `El asiento está descuadrado: Debe (${totalDebit.toFixed(2)} €) !== Haber (${totalCredit.toFixed(2)} €). Descuadre: ${difference.toFixed(2)} €.`,
    };
  }

  return {
    isValid: true,
    totalDebit,
    totalCredit,
    difference: 0,
  };
}

/**
 * Maps a database row to the UI ManualJournalEntry model.
 */
export function mapRowToManualJournalEntry(row: ManualJournalEntryRow): ManualJournalEntry {
  let rawLines: unknown = row.lines;
  if (typeof rawLines === 'string') {
    try {
      rawLines = JSON.parse(rawLines);
    } catch {
      rawLines = [];
    }
  }

  const lines: ManualJournalLine[] = Array.isArray(rawLines)
    ? rawLines
        .filter((l): l is Record<string, any> => Boolean(l && typeof l === 'object'))
        .map((l) => ({
          accountCode: String(l.accountCode ?? l.account_code ?? '').trim(),
          accountName: String(l.accountName ?? l.account_name ?? '').trim(),
          debit: Number(l.debit ?? l.debe) || 0,
          credit: Number(l.credit ?? l.haber) || 0,
          debe: Number(l.debe ?? l.debit) || 0,
          haber: Number(l.haber ?? l.credit) || 0,
          concept: l.concept ? String(l.concept) : undefined,
        }))
    : [];

  const totalDebit = round2(lines.reduce((s, l) => s + (l.debit ?? l.debe ?? 0), 0));
  const totalCredit = round2(lines.reduce((s, l) => s + (l.credit ?? l.haber ?? 0), 0));

  return {
    id: row.id,
    organizationId: row.organization_id,
    activityId: row.activity_id || undefined,
    date: row.entry_date,
    entryDate: row.entry_date,
    documentNumber: row.document_number || undefined,
    concept: row.concept || '',
    source: row.source || 'manual',
    sourceType: row.source || 'manual',
    lines,
    totalDebit,
    totalCredit,
    createdAt: row.created_at,
  };
}

export const manualJournalEntryRowToDomain = mapRowToManualJournalEntry;

/**
 * Fetches all manual and imported journal entries for an organization.
 */
export async function fetchManualJournalEntries(organizationId: string): Promise<ManualJournalEntry[]> {
  if (!organizationId) return [];

  const { data, error } = await (supabase
    .from('manual_journal_entries') as any)
    .select('*')
    .eq('organization_id', organizationId)
    .order('entry_date', { ascending: false });

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }

  return ((data as ManualJournalEntryRow[]) || []).map(mapRowToManualJournalEntry);
}

/**
 * Creates and persists a new manual journal entry.
 */
export async function createManualJournalEntry(
  input: CreateManualJournalEntryInput
): Promise<ManualJournalEntry> {
  const validation = validateManualJournalLines(input.lines);
  if (!validation.isValid) {
    throw new Error(validation.errorMessage);
  }

  if (!input.concept?.trim()) {
    throw new Error('El concepto del asiento es obligatorio.');
  }

  if (!input.entry_date?.trim()) {
    throw new Error('La fecha del asiento es obligatoria.');
  }

  const sanitizedActivityId = isValidUuid(input.activity_id) ? input.activity_id : null;

  const payload = {
    organization_id: input.organization_id,
    activity_id: sanitizedActivityId,
    entry_date: input.entry_date,
    document_number: input.document_number?.trim() || null,
    concept: input.concept.trim(),
    source: input.source || 'manual',
    lines: input.lines.map((l) => ({
      accountCode: (l.accountCode || l.account_code || '').trim(),
      accountName: (l.accountName || l.account_name || '').trim(),
      debit: round2(Number(l.debit ?? l.debe) || 0),
      credit: round2(Number(l.credit ?? l.haber) || 0),
      concept: l.concept?.trim() || null,
    })),
  };

  const { data, error } = await (supabase
    .from('manual_journal_entries') as any)
    .insert(payload)
    .select('*')
    .single();

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }

  return mapRowToManualJournalEntry(data as ManualJournalEntryRow);
}

export interface UpdateManualJournalEntryInput {
  organization_id?: string;
  activity_id?: string | null;
  entry_date: string;
  document_number?: string | null;
  concept: string;
  lines: ManualJournalLineDb[];
}

/**
 * Updates an existing manual or imported journal entry after strict double-entry validation.
 */
export async function updateManualJournalEntry(
  id: string,
  input: UpdateManualJournalEntryInput
): Promise<ManualJournalEntry> {
  if (!id?.trim()) {
    throw new Error('Identificador de asiento contable no válido.');
  }

  const validation = validateManualJournalLines(input.lines);
  if (!validation.isValid) {
    throw new Error(validation.errorMessage);
  }

  if (!input.concept?.trim()) {
    throw new Error('El concepto del asiento es obligatorio.');
  }

  if (!input.entry_date?.trim()) {
    throw new Error('La fecha del asiento es obligatoria.');
  }

  const sanitizedActivityId = isValidUuid(input.activity_id) ? input.activity_id : null;

  const payload = {
    activity_id: sanitizedActivityId,
    entry_date: input.entry_date,
    document_number: input.document_number?.trim() || null,
    concept: input.concept.trim(),
    lines: input.lines.map((l) => ({
      accountCode: (l.accountCode || l.account_code || '').trim(),
      accountName: (l.accountName || l.account_name || '').trim(),
      debit: round2(Number(l.debit ?? l.debe) || 0),
      credit: round2(Number(l.credit ?? l.haber) || 0),
      concept: l.concept?.trim() || null,
    })),
  };

  let query = (supabase.from('manual_journal_entries') as any)
    .update(payload)
    .eq('id', id);

  if (input.organization_id && isValidUuid(input.organization_id)) {
    query = query.eq('organization_id', input.organization_id);
  }

  const { data, error } = await query.select('*').single();

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }

  return mapRowToManualJournalEntry(data as ManualJournalEntryRow);
}

/**
 * Deletes a manual or imported journal entry with strict multi-tenant organization isolation.
 */
export async function deleteManualJournalEntry(
  id: string,
  organizationId: string
): Promise<void> {
  if (!isValidUuid(id)) {
    throw new Error('Identificador de asiento contable no válido.');
  }
  if (!isValidUuid(organizationId)) {
    throw new Error('Identificador de organización no válido para eliminar el asiento.');
  }

  const { error } = await (supabase
    .from('manual_journal_entries') as any)
    .delete()
    .eq('id', id)
    .eq('organization_id', organizationId);

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }
}

/**
 * Bulk imports multiple journal entries (e.g. from historical CSV / ContaSol).
 */
export async function bulkImportManualJournalEntries(
  organizationId: string,
  entries: Array<Omit<CreateManualJournalEntryInput, 'organization_id'>>
): Promise<ManualJournalEntry[]> {
  if (!organizationId || entries.length === 0) return [];

  const payloads = entries.map((entry) => {
    const val = validateManualJournalLines(entry.lines);
    if (!val.isValid) {
      throw new Error(`Error en asiento "${entry.concept}": ${val.errorMessage}`);
    }

    return {
      organization_id: organizationId,
      activity_id: isValidUuid(entry.activity_id) ? entry.activity_id : null,
      entry_date: entry.entry_date,
      document_number: entry.document_number?.trim() || null,
      concept: entry.concept.trim(),
      source: 'imported' as const,
      lines: entry.lines.map((l) => ({
        accountCode: l.accountCode.trim(),
        accountName: l.accountName.trim(),
        debit: round2(Number(l.debit) || 0),
        credit: round2(Number(l.credit) || 0),
        concept: l.concept?.trim() || null,
      })),
    };
  });

  const CHUNK_SIZE = 100;
  const insertedRows: ManualJournalEntryRow[] = [];

  for (let i = 0; i < payloads.length; i += CHUNK_SIZE) {
    const chunk = payloads.slice(i, i + CHUNK_SIZE);
    const { data, error } = await (supabase
      .from('manual_journal_entries') as any)
      .insert(chunk)
      .select('*');

    if (error) {
      throw new Error(mapDatabaseError(error, 'asiento contable'));
    }

    if (Array.isArray(data)) {
      insertedRows.push(...(data as ManualJournalEntryRow[]));
    }
  }

  return insertedRows.map(mapRowToManualJournalEntry);
}

/**
 * Atomically replaces all previously imported journal entries (`source = 'imported'`)
 * for a given organization and fiscal year (`YYYY-01-01` .. `YYYY-12-31`).
 * Never touches manual entries (`source = 'manual'`) or other fiscal years.
 * Strictly validates all incoming entries BEFORE deleting any existing rows.
 */
export async function replaceImportedJournalEntriesForYear(
  organizationId: string,
  year: number,
  entries: Array<Omit<CreateManualJournalEntryInput, 'organization_id'>>
): Promise<ManualJournalEntry[]> {
  if (!isValidUuid(organizationId)) {
    throw new Error('Identificador de organización no válido para reemplazar asientos importados.');
  }
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error(`Ejercicio contable no válido (${year}). Debe estar comprendido entre 2000 y 2100.`);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('No hay asientos válidos para reemplazar el ejercicio seleccionado.');
  }

  // Validate ALL incoming entries BEFORE deleting anything so data is never lost on error
  for (const entry of entries) {
    const val = validateManualJournalLines(entry.lines);
    if (!val.isValid) {
      throw new Error(`Error en asiento "${entry.concept}": ${val.errorMessage}`);
    }
    if (!entry.concept?.trim()) {
      throw new Error('Todos los asientos a importar deben tener un concepto.');
    }
    if (!entry.entry_date?.trim()) {
      throw new Error(`El asiento "${entry.concept}" no tiene fecha válida.`);
    }
  }

  // Atomic transactional replacement via PostgreSQL RPC (DELETE + INSERT in a single transaction)
  const rpcPayload = entries.map((e) => ({
    activity_id: isValidUuid(e.activity_id) ? e.activity_id : null,
    entry_date: e.entry_date,
    document_number: e.document_number?.trim() || null,
    concept: e.concept.trim(),
    lines: e.lines,
  }));

  const { data, error } = await (supabase.rpc as any)('replace_imported_journal_entries_rpc', {
    p_organization_id: organizationId,
    p_year: year,
    p_entries: rpcPayload,
  });

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }

  return Array.isArray(data) ? data.map((row: ManualJournalEntryRow) => mapRowToManualJournalEntry(row)) : [];
}

/**
 * Deletes ONLY `source = 'imported'` journal entries for a specific calendar year,
 * leaving `source = 'manual'` entries and other fiscal years untouched.
 */
export async function deleteImportedJournalEntriesForYear(
  organizationId: string,
  year: number
): Promise<void> {
  if (!isValidUuid(organizationId)) {
    throw new Error('Identificador de organización no válido para eliminar asientos importados.');
  }
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error(`Ejercicio contable no válido (${year}). Debe estar comprendido entre 2000 y 2100.`);
  }

  const { error } = await (supabase
    .from('manual_journal_entries') as any)
    .delete()
    .eq('organization_id', organizationId)
    .eq('source', 'imported')
    .gte('entry_date', `${year}-01-01`)
    .lte('entry_date', `${year}-12-31`);

  if (error) {
    throw new Error(mapDatabaseError(error, 'asiento contable'));
  }
}

