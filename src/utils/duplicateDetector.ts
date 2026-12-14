import type {
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { PgcJournalEntry } from './pgcAccounting';
import { formatCurrency, getIssuedInvoiceTotals, round2 } from './finance';

export interface DuplicateJournalMatch {
  existingId: string;
  entryNumber?: number | string;
  date: string;
  concept: string;
  documentNumber?: string;
  amount: number;
  reason: string;
  duplicateEntry: PgcJournalEntry | ManualJournalEntry;
}

export interface DuplicateReceivedInvoiceMatch {
  existingId: string;
  number: string;
  supplierName: string;
  issueDate: string;
  totalAmount: number;
  reason: string;
  duplicateInvoice: ReceivedInvoice;
}

export interface DuplicateIssuedInvoiceMatch {
  existingId: string;
  number: string;
  clientName: string;
  issueDate: string;
  totalAmount: number;
  reason: string;
  duplicateInvoice: IssuedInvoice;
}

export type DuplicateInvoiceResult = DuplicateIssuedInvoiceMatch;
export type DuplicateReceivedInvoiceResult = DuplicateReceivedInvoiceMatch;
export type DuplicateJournalResult = DuplicateJournalMatch;

/**
 * Normalizes strings by trimming and lowercasing for fuzzy/exact matching.
 */
function normalize(str?: string | null): string {
  return (str || '').trim().toLowerCase();
}

/**
 * Normalizes tax identification strings (removes hyphens, spaces, uppercase).
 */
function normalizeTaxId(taxId?: string | null): string {
  return (taxId || '').replace(/[\s\-_.]/g, '').toUpperCase();
}

/**
 * Detects if a candidate journal entry duplicates an existing automatic or manual journal entry.
 * Supports both:
 * 1) findDuplicateJournalEntries(candidate, existingEntries) -> DuplicateJournalMatch[]
 * 2) findDuplicateJournalEntries({ ...candidate, existingEntries }) -> DuplicateJournalMatch & DuplicateJournalMatch[] | null
 */
export function findDuplicateJournalEntries(
  arg1: {
    id?: string;
    currentEntryId?: string;
    date: string;
    concept?: string;
    documentNumber?: string;
    lines: Array<{ accountCode: string; debit?: number; credit?: number; debe?: number; haber?: number }>;
    existingEntries?: Array<PgcJournalEntry | ManualJournalEntry>;
  },
  arg2?: Array<PgcJournalEntry | ManualJournalEntry>
): any {
  const isSingleArg = !arg2;
  const existingEntries = arg2 || arg1.existingEntries || [];
  const candidate = arg1;
  const excludeId = candidate.id || candidate.currentEntryId;

  const matches: DuplicateJournalMatch[] = [];
  const candidateDoc = normalize(candidate.documentNumber);
  const safeCandidateLines = Array.isArray(candidate.lines) ? candidate.lines : [];
  const candidateTotalDebe = round2(
    safeCandidateLines.reduce((s, l) => s + (Number(l?.debit ?? l?.debe) || 0), 0)
  );
  const candidateAccounts = new Set(
    safeCandidateLines.map((l) => String(l?.accountCode ?? '').trim()).filter(Boolean)
  );

  for (const existing of existingEntries) {
    if (!existing) continue;
    if (excludeId && existing.id === excludeId) continue;

    const existingDate = (existing as any).date || (existing as any).entryDate || '';
    const existingDoc = normalize((existing as any).documentNumber || '');
    const existingConcept = existing.concept || '';
    const existingLines = Array.isArray((existing as any).lines) ? ((existing as any).lines as any[]) : [];
    const existingTotal = Number(
      (existing as any).totalDebe ??
      (existing as any).totalDebit ??
      (existing as any).totalAmount ??
      existingLines.reduce((s, l) => s + (Number(l?.debit ?? l?.debe) || 0), 0)
    ) || 0;

    // 1. Same non-empty document number
    if (candidateDoc && existingDoc && candidateDoc === existingDoc) {
      matches.push({
        existingId: existing.id,
        entryNumber: 'entryNumber' in existing ? existing.entryNumber : undefined,
        date: existingDate,
        concept: existingConcept,
        documentNumber: 'documentNumber' in existing ? existing.documentNumber : undefined,
        amount: existingTotal,
        reason: `Mismo número de documento o factura ("${candidate.documentNumber}")`,
        duplicateEntry: existing,
      });
      continue;
    }

    // 2. Same date + identical amount (+- 0.01 €) + at least one common account
    const isSameDate = candidate.date && existingDate && candidate.date === existingDate;
    const isSameAmount = Math.abs(candidateTotalDebe - existingTotal) <= 0.01 && candidateTotalDebe > 0;

    if (isSameDate && isSameAmount) {
      const existingAccounts = existingLines
        .map((l) => String(l?.accountCode ?? l?.account_code ?? '').trim())
        .filter(Boolean);
      const hasCommonAccount = existingAccounts.some((acc) => candidateAccounts.has(acc));

      if (hasCommonAccount) {
        matches.push({
          existingId: existing.id,
          entryNumber: 'entryNumber' in existing ? existing.entryNumber : undefined,
          date: existingDate,
          concept: existingConcept,
          documentNumber: 'documentNumber' in existing ? existing.documentNumber : undefined,
          amount: existingTotal,
          reason: `Misma fecha (${candidate.date}), mismo importe (${formatCurrency(candidateTotalDebe)}) y cuentas coincidentes`,
          duplicateEntry: existing,
        });
        continue;
      }
    }
  }

  if (matches.length === 0) {
    return isSingleArg ? null : [];
  }

  const first = matches[0];
  const result: any = matches;
  result.reason = first.reason;
  result.duplicateEntry = first.duplicateEntry;
  result.existingId = first.existingId;

  return isSingleArg ? Object.assign(first, { matches }) : result;
}

/**
 * Detects if a candidate received invoice (expense) duplicates an existing received invoice.
 * Supports both:
 * 1) findDuplicateReceivedInvoice(candidate, existingInvoices) -> DuplicateReceivedInvoiceMatch[]
 * 2) findDuplicateReceivedInvoice({ ...candidate, existingInvoices }) -> DuplicateReceivedInvoiceMatch | null
 */
export function findDuplicateReceivedInvoice(
  arg1: {
    id?: string;
    currentInvoiceId?: string;
    supplierId?: string | null;
    supplierNif?: string | null;
    supplierName?: string | null;
    supplierInvoiceNumber?: string | null;
    invoiceNumber?: string | null;
    number?: string | null;
    issueDate: string;
    total?: number;
    totalAmount?: number;
    existingInvoices?: ReceivedInvoice[];
  },
  arg2?: ReceivedInvoice[]
): any {
  const isSingleArg = !arg2;
  const existingInvoices = arg2 || arg1.existingInvoices || [];
  const candidate = arg1;
  const excludeId = candidate.id || candidate.currentInvoiceId;

  const matches: DuplicateReceivedInvoiceMatch[] = [];
  const candidateSupId = candidate.supplierId;
  const candidateNif = normalizeTaxId(candidate.supplierNif);
  const candidateName = normalize(candidate.supplierName);
  const candidateNum = normalize(candidate.supplierInvoiceNumber || candidate.invoiceNumber || candidate.number);
  const candidateTotal = round2(Number(candidate.totalAmount ?? candidate.total) || 0);

  for (const existing of existingInvoices) {
    if (excludeId && existing.id === excludeId) continue;

    const existingNif = normalizeTaxId(existing.supplierNif);
    const existingName = normalize(existing.supplierName);
    const existingNum = normalize(existing.number);
    const existingTotal = round2(
      Number(existing.totalAmount ?? (existing as any).total ?? (existing.baseAmount * (1 + (existing.ivaRate || 0) / 100))) || 0
    );

    const isSameSupplier =
      (candidateSupId && existing.supplierId && candidateSupId === existing.supplierId) ||
      (candidateNif && existingNif && candidateNif === existingNif) ||
      (candidateName && existingName && candidateName === existingName);

    // 1. Same supplier + identical invoice number
    if (isSameSupplier && candidateNum && existingNum && candidateNum === existingNum) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        supplierName: existing.supplierName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo proveedor y mismo número de factura ("${existing.number}")`,
        duplicateInvoice: existing,
      });
      continue;
    }

    // 2. Same supplier + exact same issue date + exact same total amount (+- 0.02 €)
    const isSameDate = candidate.issueDate && existing.issueDate && candidate.issueDate === existing.issueDate;
    const isSameTotal = Math.abs(candidateTotal - existingTotal) <= 0.05 && candidateTotal > 0;

    if (isSameSupplier && isSameDate && isSameTotal) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        supplierName: existing.supplierName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo proveedor en la misma fecha (${candidate.issueDate}) con el mismo importe (${formatCurrency(candidateTotal)})`,
        duplicateInvoice: existing,
      });
      continue;
    }
  }

  if (matches.length === 0) {
    return isSingleArg ? null : [];
  }

  const first = matches[0];
  const result: any = matches;
  result.reason = first.reason;
  result.duplicateInvoice = first.duplicateInvoice;
  result.existingId = first.existingId;

  return isSingleArg ? Object.assign(first, { matches }) : result;
}

/**
 * Detects if a candidate issued invoice duplicates an existing issued invoice.
 * Supports both:
 * 1) findDuplicateIssuedInvoice(candidate, existingInvoices) -> DuplicateIssuedInvoiceMatch[]
 * 2) findDuplicateIssuedInvoice({ ...candidate, existingInvoices }) -> DuplicateIssuedInvoiceMatch | null
 */
export function findDuplicateIssuedInvoice(
  arg1: {
    id?: string;
    currentInvoiceId?: string;
    clientId?: string | null;
    clientNif?: string | null;
    clientName?: string | null;
    invoiceNumber?: string | null;
    number?: string | null;
    issueDate: string;
    total?: number;
    totalAmount?: number;
    concept?: string | null;
    existingInvoices?: IssuedInvoice[];
  },
  arg2?: IssuedInvoice[]
): any {
  const isSingleArg = !arg2;
  const existingInvoices = arg2 || arg1.existingInvoices || [];
  const candidate = arg1;
  const excludeId = candidate.id || candidate.currentInvoiceId;

  const matches: DuplicateIssuedInvoiceMatch[] = [];
  const candidateClientId = candidate.clientId;
  const candidateNif = normalizeTaxId(candidate.clientNif);
  const candidateName = normalize(candidate.clientName);
  const candidateNum = normalize(candidate.invoiceNumber || candidate.number);
  const candidateTotal = round2(Number(candidate.totalAmount ?? candidate.total) || 0);

  for (const existing of existingInvoices) {
    if (excludeId && existing.id === excludeId) continue;

    const existingNif = normalizeTaxId(existing.clientNif);
    const existingName = normalize(existing.clientName);
    const existingNum = normalize(existing.number);
    const existingTotal = round2(Number(existing.totalAmount ?? (existing as any).total) || 0);

    // 1. Exact same invoice number
    if (candidateNum && existingNum && candidateNum === existingNum) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        clientName: existing.clientName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo número de factura ("${existing.number}") ya registrado`,
        duplicateInvoice: existing,
      });
      continue;
    }

    // 2. Same client + exact same issue date + exact same total amount (+- 0.02 €)
    const isSameClient =
      (candidateClientId && existing.clientId && candidateClientId === existing.clientId) ||
      (candidateNif && existingNif && candidateNif === existingNif) ||
      (candidateName && existingName && candidateName === existingName);

    const isSameDate = candidate.issueDate && existing.issueDate && candidate.issueDate === existing.issueDate;
    const isSameTotal = Math.abs(candidateTotal - existingTotal) <= 0.05 && candidateTotal > 0;

    if (isSameClient && isSameDate && isSameTotal) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        clientName: existing.clientName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo cliente en la misma fecha (${candidate.issueDate}) con el mismo importe (${formatCurrency(candidateTotal)})`,
        duplicateInvoice: existing,
      });
      continue;
    }
  }

  if (matches.length === 0) {
    return isSingleArg ? null : [];
  }

  const first = matches[0];
  const result: any = matches;
  result.reason = first.reason;
  result.duplicateInvoice = first.duplicateInvoice;
  result.existingId = first.existingId;

  return isSingleArg ? Object.assign(first, { matches }) : result;
}

export interface CrossJournalDuplicateMatch {
  entryId: string;
  date: string;
  documentNumber: string;
  concept: string;
  amount: number;
  confidence: 'high' | 'medium';
  reason: string;
}

function getManualEntryTotalDebit(entry: ManualJournalEntry): number {
  const rawLines = Array.isArray(entry.lines) ? entry.lines : [];
  if (rawLines.length > 0) {
    const sum = rawLines.reduce((acc, l) => acc + (Number(l.debit ?? l.debe) || 0), 0);
    return round2(sum);
  }
  return round2(Number(entry.totalDebit ?? entry.totalDebe) || 0);
}

function getManualEntryAccounts(entry: ManualJournalEntry): string[] {
  const rawLines = Array.isArray(entry.lines) ? entry.lines : [];
  return rawLines
    .map((l) => String(l.accountCode ?? l.account_code ?? '').trim())
    .filter(Boolean);
}

function getManualEntryDate(entry: ManualJournalEntry): string {
  return String(entry.date || entry.entryDate || '').slice(0, 10);
}

function normalizeDocToken(val?: string | null): string {
  return String(val ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s._/-]/g, '');
}

function conceptContainsDocumentNumber(concept: string, docNumber: string): boolean {
  const cleanDoc = String(docNumber ?? '').trim().toUpperCase();
  if (cleanDoc.length < 3) return false;
  const upperConcept = String(concept ?? '').toUpperCase();
  if (upperConcept.includes(cleanDoc)) return true;

  const compactDoc = normalizeDocToken(cleanDoc);
  if (compactDoc.length < 4) return false;
  const compactConcept = normalizeDocToken(upperConcept);
  return compactConcept.includes(compactDoc);
}

/**
 * Checks whether an issued invoice duplicates a prior manual or imported journal entry.
 */
export function findCrossDuplicateJournalForIssued(
  candidate: {
    invoiceNumber?: string;
    issueDate: string;
    totalAmount: number;
    clientName?: string;
  },
  manualEntries: ManualJournalEntry[]
): CrossJournalDuplicateMatch[] {
  if (!Array.isArray(manualEntries) || manualEntries.length === 0) return [];

  const candNum = normalizeDocToken(candidate.invoiceNumber);
  const candDate = String(candidate.issueDate || '').slice(0, 10);
  const candTotal = round2(Number(candidate.totalAmount || 0));

  const matches: CrossJournalDuplicateMatch[] = [];

  for (const entry of manualEntries) {
    const entryDate = getManualEntryDate(entry);
    const entryDoc = normalizeDocToken(entry.documentNumber);
    const entryConcept = String(entry.concept ?? '').trim();
    const entryTotal = getManualEntryTotalDebit(entry);
    const accounts = getManualEntryAccounts(entry);

    const hasIssuedAccount = accounts.some(
      (c) => c.startsWith('430') || c.startsWith('7')
    );

    const sameDocNumber = Boolean(candNum && entryDoc && candNum === entryDoc);
    const docInConcept = Boolean(
      candidate.invoiceNumber && conceptContainsDocumentNumber(entryConcept, candidate.invoiceNumber)
    );
    const sameDate = Boolean(candDate && entryDate && candDate === entryDate);
    const sameAmount = candTotal > 0 && Math.abs(entryTotal - candTotal) <= 0.05;

    if (sameDocNumber || (docInConcept && (sameAmount || hasIssuedAccount))) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConcept,
        amount: entryTotal,
        confidence: 'high',
        reason: `Existe un asiento contable previo (${entryDate}) con el mismo nº de factura (${entry.documentNumber || candidate.invoiceNumber}).`,
      });
    } else if (sameDate && sameAmount && hasIssuedAccount) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConcept,
        amount: entryTotal,
        confidence: 'medium',
        reason: `Existe un asiento contable previo en la misma fecha (${entryDate}) con importe idéntico (${formatCurrency(entryTotal)}) en cuentas de clientes/ingresos.`,
      });
    }
  }

  return matches;
}

/**
 * Checks whether a received expense invoice duplicates a prior manual or imported journal entry.
 */
export function findCrossDuplicateJournalForReceived(
  candidate: {
    invoiceNumber?: string;
    issueDate: string;
    accountingDate?: string;
    totalAmount: number;
    supplierName?: string;
  },
  manualEntries: ManualJournalEntry[]
): CrossJournalDuplicateMatch[] {
  if (!Array.isArray(manualEntries) || manualEntries.length === 0) return [];

  const candNum = normalizeDocToken(candidate.invoiceNumber);
  const candIssueDate = String(candidate.issueDate || '').slice(0, 10);
  const candAccDate = String(candidate.accountingDate || candidate.issueDate || '').slice(0, 10);
  const candTotal = round2(Number(candidate.totalAmount || 0));

  const matches: CrossJournalDuplicateMatch[] = [];

  for (const entry of manualEntries) {
    const entryDate = getManualEntryDate(entry);
    const entryDoc = normalizeDocToken(entry.documentNumber);
    const entryConcept = String(entry.concept ?? '').trim();
    const entryTotal = getManualEntryTotalDebit(entry);
    const accounts = getManualEntryAccounts(entry);

    const hasReceivedAccount = accounts.some(
      (c) => c.startsWith('410') || c.startsWith('400') || c.startsWith('6')
    );

    const sameDocNumber = Boolean(candNum && entryDoc && candNum === entryDoc);
    const docInConcept = Boolean(
      candidate.invoiceNumber && conceptContainsDocumentNumber(entryConcept, candidate.invoiceNumber)
    );
    const sameDate = Boolean(
      entryDate && (entryDate === candIssueDate || entryDate === candAccDate)
    );
    const sameAmount = candTotal > 0 && Math.abs(entryTotal - candTotal) <= 0.05;

    if (sameDocNumber || (docInConcept && (sameAmount || hasReceivedAccount))) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConcept,
        amount: entryTotal,
        confidence: 'high',
        reason: `Existe un asiento contable previo (${entryDate}) con el mismo nº de documento (${entry.documentNumber || candidate.invoiceNumber}).`,
      });
    } else if (sameDate && sameAmount && hasReceivedAccount) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConcept,
        amount: entryTotal,
        confidence: 'medium',
        reason: `Existe un asiento contable previo en la misma fecha (${entryDate}) con importe idéntico (${formatCurrency(entryTotal)}) en cuentas de proveedores/gastos.`,
      });
    }
  }

  return matches;
}

export interface DuplicateFlagsResult {
  /** Map of IssuedInvoice.id -> explanatory duplicate reason */
  issued: Record<string, string>;
  /** Map of ReceivedInvoice.id -> explanatory duplicate reason */
  received: Record<string, string>;
  /** Map of journal entry id (ManualJournalEntry.id or auto-generated `entry-iss-*`/`entry-exp-*`) -> reason */
  journal: Record<string, string>;
}

/**
 * Pure scanner across issued invoices, received expenses, and manual/imported journal entries.
 * Flags all suspicious duplicates (same-type and cross-duplicates with manual entries).
 */
export function detectDuplicateFlags(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  manualEntries: ManualJournalEntry[] = []
): DuplicateFlagsResult {
  const safeIssued = Array.isArray(issuedInvoices) ? issuedInvoices : [];
  const safeReceived = Array.isArray(receivedInvoices) ? receivedInvoices : [];
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];

  const issued: Record<string, string> = {};
  const received: Record<string, string> = {};
  const journal: Record<string, string> = {};

  // 1. Issued invoices vs issued invoices & manual entries
  for (const inv of safeIssued) {
    const totals = getIssuedInvoiceTotals(inv);
    const invDups = findDuplicateIssuedInvoice(
      {
        clientId: inv.clientId,
        clientNif: inv.clientNif,
        clientName: inv.clientName,
        invoiceNumber: inv.number,
        issueDate: inv.issueDate,
        totalAmount: totals.total,
        currentInvoiceId: inv.id,
      },
      safeIssued
    );
    if (Array.isArray(invDups) && invDups.length > 0) {
      const reason = `Duplicada con factura ${invDups[0].number} (${invDups[0].reason})`;
      issued[inv.id] = reason;
      journal[`entry-inv-${inv.id}`] = reason;
    }

    const crossDups = findCrossDuplicateJournalForIssued(
      {
        invoiceNumber: inv.number,
        issueDate: inv.issueDate,
        totalAmount: totals.total,
        clientName: inv.clientName,
      },
      safeManual
    );
    if (crossDups.length > 0) {
      const reason = crossDups[0].reason;
      if (!issued[inv.id]) issued[inv.id] = reason;
      journal[`entry-inv-${inv.id}`] = reason;
      for (const m of crossDups) {
        journal[m.entryId] = `Posible duplicado con la factura emitida ${inv.number} (${inv.clientName}).`;
      }
    }
  }

  // 2. Received expenses vs received expenses & manual entries
  for (const exp of safeReceived) {
    const expTotal =
      exp.totalAmount != null
        ? round2(exp.totalAmount)
        : round2(
            Number(exp.baseAmount || 0) *
              (1 + Number(exp.ivaRate || 0) / 100 - Number(exp.irpfRetainedRate || 0) / 100)
          );

    const expDups = findDuplicateReceivedInvoice(
      {
        supplierNif: exp.supplierNif,
        supplierName: exp.supplierName,
        invoiceNumber: exp.number,
        issueDate: exp.issueDate,
        totalAmount: expTotal,
        currentInvoiceId: exp.id,
      },
      safeReceived
    );
    if (Array.isArray(expDups) && expDups.length > 0) {
      const reason = `Duplicado con gasto ${expDups[0].number} (${expDups[0].reason})`;
      received[exp.id] = reason;
      journal[`entry-exp-${exp.id}`] = reason;
    }

    const crossDups = findCrossDuplicateJournalForReceived(
      {
        invoiceNumber: exp.number,
        issueDate: exp.issueDate,
        accountingDate: exp.accountingDate,
        totalAmount: expTotal,
        supplierName: exp.supplierName,
      },
      safeManual
    );
    if (crossDups.length > 0) {
      const reason = crossDups[0].reason;
      if (!received[exp.id]) received[exp.id] = reason;
      journal[`entry-exp-${exp.id}`] = reason;
      for (const m of crossDups) {
        journal[m.entryId] = `Posible duplicado con la factura recibida ${exp.number} (${exp.supplierName}).`;
      }
    }
  }

  // 3. Manual entries vs manual entries
  for (const entry of safeManual) {
    if (journal[entry.id]) continue;
    const entryDups = findDuplicateJournalEntries(
      {
        date: getManualEntryDate(entry),
        concept: entry.concept,
        documentNumber: entry.documentNumber,
        lines: entry.lines || [],
        currentEntryId: entry.id,
      },
      safeManual
    );
    if (entryDups.length > 0) {
      journal[entry.id] = entryDups[0].reason;
    }
  }

  return { issued, received, journal };
}
