import type {
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { PgcJournalEntry } from './pgcAccounting';
import { formatCurrency, getIssuedInvoiceTotals, round2 } from './finance';
import {
  extractLeadingClientNumber,
  type OrganizationCustomRules,
} from './tenantCustomizations';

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
 * Normalizes invoice/document numbers for exact comparison (trim + lowercase).
 */
function normalizeNumber(str?: string | null): string {
  return String(str ?? '').trim().toLowerCase();
}

/**
 * Normalizes descriptive text & names (trim, lowercase, strip accents, collapse whitespace).
 */
function normalizeText(str?: string | null): string {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Normalizes tax identification strings (removes hyphens, spaces, dots, uppercase).
 */
function normalizeTaxId(taxId?: string | null): string {
  return String(taxId ?? '').replace(/[\s\-_.]/g, '').toUpperCase();
}

/**
 * Extracts a normalized canonical concept string from invoice lines or explicit concept text.
 */
function extractNormalizedConcept(
  concept?: string | null,
  lines?: Array<{ description?: string | null; concept?: string | null }> | null
): string {
  if (Array.isArray(lines) && lines.length > 0) {
    const joined = lines
      .map((l) => normalizeText(l?.description || l?.concept))
      .filter(Boolean)
      .join(' | ');
    if (joined) return joined;
  }
  return normalizeText(concept);
}

/**
 * Checks exact monetary equality within 0.01 EUR tolerance.
 */
function isSameExactAmount(a: number, b: number): boolean {
  return Math.abs(round2(a) - round2(b)) <= 0.01;
}

export type JournalEntryNature = 'accrual' | 'settlement' | 'other';

/**
 * Classifies a journal entry's PGC nature:
 * - 'accrual': invoice issuance/expense accrual (emitida/recibida or touches 6x, 7x, 472, 477)
 * - 'settlement': collection/payment via treasury (cobro/pago or touches 57x against 430/410/400/465/475/476 without 6x/7x)
 * - 'other': opening, closing, equity, or other non-invoice movements
 * Accrual and settlement entries are complementary phases of the same operation and must NEVER be flagged as duplicates.
 */
export function classifyJournalEntryNature(
  entry:
    | {
        sourceType?: string | null;
        source?: string | null;
        lines?: Array<{ accountCode?: string | null; account_code?: string | null }>;
      }
    | null
    | undefined
): JournalEntryNature {
  if (!entry) return 'other';
  const st = String(entry.sourceType ?? entry.source ?? '').trim().toLowerCase();
  if (st === 'emitida' || st === 'recibida') return 'accrual';
  if (st === 'cobro' || st === 'pago') return 'settlement';

  const lines = Array.isArray(entry.lines) ? entry.lines : [];
  let hasAccrualAccount = false;
  let hasTreasuryAccount = false;
  let hasThirdPartyOrTaxSettlementAccount = false;

  for (const line of lines) {
    const code = String(line?.accountCode ?? line?.account_code ?? '')
      .replace(/[\s.]/g, '')
      .trim();
    if (!code) continue;
    if (
      code.startsWith('6') ||
      code.startsWith('7') ||
      code.startsWith('472') ||
      code.startsWith('477')
    ) {
      hasAccrualAccount = true;
    } else if (code.startsWith('57')) {
      hasTreasuryAccount = true;
    } else if (
      code.startsWith('430') ||
      code.startsWith('410') ||
      code.startsWith('400') ||
      code.startsWith('465') ||
      code.startsWith('475') ||
      code.startsWith('476')
    ) {
      hasThirdPartyOrTaxSettlementAccount = true;
    }
  }

  if (hasAccrualAccount) return 'accrual';
  if (hasTreasuryAccount && hasThirdPartyOrTaxSettlementAccount) return 'settlement';
  return 'other';
}

/**
 * Detects if a candidate journal entry duplicates an existing automatic or manual journal entry.
 * Strict zero-false-positive rules:
 * 1) Never pairs an 'accrual' entry (devengo) with a 'settlement' entry (cobro/pago).
 * 2) Same non-empty documentNumber AND matching total amount (± 0.01 €).
 * 3) Same date + exact same concept (non-empty) + exact same amount (± 0.01 €) + common account.
 */
export function findDuplicateJournalEntries(
  arg1: {
    id?: string;
    currentEntryId?: string;
    sourceType?: string;
    source?: string;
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
  const candidateDoc = normalizeNumber(candidate.documentNumber);
  const candidateConcept = normalizeText(candidate.concept);
  const candidateDate = String(candidate.date || '').slice(0, 10);
  const safeCandidateLines = Array.isArray(candidate.lines) ? candidate.lines : [];
  const candidateTotalDebe = round2(
    safeCandidateLines.reduce((s, l) => s + (Number(l?.debit ?? l?.debe) || 0), 0)
  );
  const candidateAccounts = new Set(
    safeCandidateLines.map((l) => String(l?.accountCode ?? '').trim()).filter(Boolean)
  );
  const candidateNature = classifyJournalEntryNature({
    sourceType: candidate.sourceType,
    source: candidate.source,
    lines: safeCandidateLines,
  });

  for (const existing of existingEntries) {
    if (!existing) continue;
    if (excludeId && existing.id === excludeId) continue;

    const existingNature = classifyJournalEntryNature(existing as any);
    if (
      (candidateNature === 'accrual' && existingNature === 'settlement') ||
      (candidateNature === 'settlement' && existingNature === 'accrual')
    ) {
      continue;
    }

    const existingDate = String((existing as any).date || (existing as any).entryDate || '').slice(0, 10);
    const existingDoc = normalizeNumber((existing as any).documentNumber || '');
    const existingConceptRaw = String(existing.concept || '').trim();
    const existingConcept = normalizeText(existingConceptRaw);
    const existingLines = Array.isArray((existing as any).lines) ? ((existing as any).lines as any[]) : [];
    const existingTotal = round2(
      Number(
        (existing as any).totalDebe ??
          (existing as any).totalDebit ??
          (existing as any).totalAmount ??
          existingLines.reduce((s, l) => s + (Number(l?.debit ?? l?.debe) || 0), 0)
      ) || 0
    );

    const amountMatches =
      candidateTotalDebe > 0 && existingTotal > 0 && isSameExactAmount(candidateTotalDebe, existingTotal);

    // 1. Same non-empty document number + matching amount (± 0.01 €)
    if (candidateDoc && existingDoc && candidateDoc === existingDoc && amountMatches) {
      matches.push({
        existingId: existing.id,
        entryNumber: 'entryNumber' in existing ? existing.entryNumber : undefined,
        date: existingDate,
        concept: existingConceptRaw,
        documentNumber: 'documentNumber' in existing ? existing.documentNumber : undefined,
        amount: existingTotal,
        reason: `Mismo número de documento ("${candidate.documentNumber}") e importe (${formatCurrency(candidateTotalDebe)})`,
        duplicateEntry: existing,
      });
      continue;
    }

    // 2. Exact same concept + exact same amount (± 0.01 €) + exact same date + common account
    const isSameDate = Boolean(candidateDate && existingDate && candidateDate === existingDate);
    const isSameConcept = Boolean(candidateConcept && existingConcept && candidateConcept === existingConcept);

    if (isSameDate && amountMatches && isSameConcept) {
      const existingAccounts = existingLines
        .map((l) => String(l?.accountCode ?? l?.account_code ?? '').trim())
        .filter(Boolean);
      const hasCommonAccount =
        candidateAccounts.size === 0 ||
        existingAccounts.length === 0 ||
        existingAccounts.some((acc) => candidateAccounts.has(acc));

      if (hasCommonAccount) {
        matches.push({
          existingId: existing.id,
          entryNumber: 'entryNumber' in existing ? existing.entryNumber : undefined,
          date: existingDate,
          concept: existingConceptRaw,
          documentNumber: 'documentNumber' in existing ? existing.documentNumber : undefined,
          amount: existingTotal,
          reason: `Mismo concepto, mismo importe (${formatCurrency(candidateTotalDebe)}) y misma fecha (${candidateDate})`,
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
 * Strict zero-false-positive rules:
 * 1) Same supplier + same invoice number.
 * 2) Same supplier + exact same concept (non-empty) + exact same total amount (± 0.01 €) + same issueDate.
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
    concept?: string | null;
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
  const candidateName = normalizeText(candidate.supplierName);
  const candidateNum = normalizeNumber(
    candidate.supplierInvoiceNumber || candidate.invoiceNumber || candidate.number
  );
  const candidateConcept = normalizeText(candidate.concept);
  const candidateDate = String(candidate.issueDate || '').slice(0, 10);
  const candidateTotal = round2(Number(candidate.totalAmount ?? candidate.total) || 0);

  for (const existing of existingInvoices) {
    if (excludeId && existing.id === excludeId) continue;

    const existingNif = normalizeTaxId(existing.supplierNif);
    const existingName = normalizeText(existing.supplierName);
    const existingNum = normalizeNumber(existing.number);
    const existingConcept = normalizeText(existing.concept);
    const existingDate = String(existing.issueDate || '').slice(0, 10);
    const existingTotal = round2(
      Number(
        existing.totalAmount ??
          (existing as any).total ??
          existing.baseAmount *
            (1 + (existing.ivaRate || 0) / 100 - (existing.irpfRetainedRate || 0) / 100)
      ) || 0
    );

    const isSameSupplier = Boolean(
      (candidateSupId && existing.supplierId && candidateSupId === existing.supplierId) ||
        (candidateNif && existingNif && candidateNif === existingNif) ||
        (candidateName && existingName && candidateName === existingName)
    );

    if (!isSameSupplier) continue;

    // 1. Same supplier + identical invoice number
    if (candidateNum && existingNum && candidateNum === existingNum) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        supplierName: existing.supplierName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo proveedor y mismo número de factura («${existing.number}»)`,
        duplicateInvoice: existing,
      });
      continue;
    }

    // 2. Same supplier + exact same concept + exact same total amount (± 0.01 €) + exact same date
    const isSameDate = Boolean(candidateDate && existingDate && candidateDate === existingDate);
    const isSameTotal = candidateTotal > 0 && isSameExactAmount(candidateTotal, existingTotal);
    const isSameConcept = Boolean(candidateConcept && existingConcept && candidateConcept === existingConcept);

    if (isSameConcept && isSameTotal && isSameDate) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        supplierName: existing.supplierName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo proveedor, mismo concepto, mismo importe (${formatCurrency(candidateTotal)}) y misma fecha (${candidateDate})`,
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
 * Strict zero-false-positive rules (excluding self when editing):
 * 1) Same invoice number (trim + lowercase) for the SAME client.
 * 2) Same invoice number for a DIFFERENT client when totalAmount matches (± 0.01 €).
 * 3) Same client + EXACT same normalized concept (line descriptions) + same totalAmount (± 0.01 €) + same issueDate.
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
    lines?: Array<{ description?: string | null; concept?: string | null }>;
    existingInvoices?: IssuedInvoice[];
  },
  arg2?: IssuedInvoice[]
): any {
  const isSingleArg = !arg2;
  const existingInvoices = arg2 || arg1.existingInvoices || [];
  const candidate = arg1;
  const excludeId = candidate.id || candidate.currentInvoiceId;

  const matches: DuplicateIssuedInvoiceMatch[] = [];
  const candidateClientId = String(candidate.clientId ?? '').trim();
  const candidateNif = normalizeTaxId(candidate.clientNif);
  const candidateName = normalizeText(candidate.clientName);
  const candidateNum = normalizeNumber(candidate.invoiceNumber || candidate.number);
  const candidateDate = String(candidate.issueDate || '').slice(0, 10);
  const candidateTotal = round2(Number(candidate.totalAmount ?? candidate.total) || 0);
  const candidateConcept = extractNormalizedConcept(candidate.concept, candidate.lines);

  for (const existing of existingInvoices) {
    if (excludeId && existing.id === excludeId) continue;

    const existingClientId = String(existing.clientId ?? '').trim();
    const existingNif = normalizeTaxId(existing.clientSnapshot?.tax_id || existing.clientNif);
    const existingName = normalizeText(existing.clientSnapshot?.name || existing.clientName);
    const existingNum = normalizeNumber(existing.number);
    const existingDate = String(existing.issueDate || '').slice(0, 10);
    const existingTotal = round2(getIssuedInvoiceTotals(existing).total);
    const existingConcept = extractNormalizedConcept(existing.notes, existing.lines);

    const isSameClient = Boolean(
      (candidateClientId && existingClientId && candidateClientId === existingClientId) ||
        (candidateNif && existingNif && candidateNif === existingNif) ||
        (candidateName && existingName && candidateName === existingName)
    );

    const isSameNum = Boolean(candidateNum && existingNum && candidateNum === existingNum);
    const isSameTotal = candidateTotal > 0 && isSameExactAmount(candidateTotal, existingTotal);
    const isSameDate = Boolean(candidateDate && existingDate && candidateDate === existingDate);
    const isSameConcept = Boolean(candidateConcept && existingConcept && candidateConcept === existingConcept);

    // 1. Same invoice number for the SAME client
    if (isSameNum && isSameClient) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        clientName: existing.clientName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `El número de factura «${existing.number}» ya existe para este cliente`,
        duplicateInvoice: existing,
      });
      continue;
    }

    // 2. Same invoice number for a DIFFERENT client with EXACT same total amount (± 0.01 €)
    if (isSameNum && !isSameClient && isSameTotal) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        clientName: existing.clientName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `El número de factura «${existing.number}» ya existe en otro cliente (${existing.clientName}) con el mismo importe (${formatCurrency(existingTotal)})`,
        duplicateInvoice: existing,
      });
      continue;
    }

    // 3. Same client + exact same concept + same total amount (± 0.01 €) + same issueDate
    if (isSameClient && isSameConcept && isSameTotal && isSameDate) {
      matches.push({
        existingId: existing.id,
        number: existing.number,
        clientName: existing.clientName,
        issueDate: existing.issueDate,
        totalAmount: existingTotal,
        reason: `Mismo cliente, mismo concepto, mismo importe (${formatCurrency(candidateTotal)}) y misma fecha (${candidateDate})`,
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
 * Strict zero-false-positive rules:
 * 1) Matching invoice/document number AND exact same amount (± 0.01 €).
 * 2) Exact same concept + exact same amount (± 0.01 €) + exact same date.
 */
export function findCrossDuplicateJournalForIssued(
  candidate: {
    invoiceNumber?: string;
    issueDate: string;
    totalAmount: number;
    clientName?: string;
    concept?: string;
    lines?: Array<{ description?: string | null; concept?: string | null }>;
  },
  manualEntries: ManualJournalEntry[]
): CrossJournalDuplicateMatch[] {
  if (!Array.isArray(manualEntries) || manualEntries.length === 0) return [];

  const candNum = normalizeDocToken(candidate.invoiceNumber);
  const candDate = String(candidate.issueDate || '').slice(0, 10);
  const candTotal = round2(Number(candidate.totalAmount || 0));
  const candConcept = extractNormalizedConcept(candidate.concept, candidate.lines);

  const matches: CrossJournalDuplicateMatch[] = [];

  for (const entry of manualEntries) {
    if (classifyJournalEntryNature(entry) === 'settlement') continue;
    const entryDate = getManualEntryDate(entry);
    const entryDoc = normalizeDocToken(entry.documentNumber);
    const entryConceptRaw = String(entry.concept ?? '').trim();
    const entryConcept = normalizeText(entryConceptRaw);
    const entryTotal = getManualEntryTotalDebit(entry);

    const sameAmount = candTotal > 0 && isSameExactAmount(entryTotal, candTotal);
    if (!sameAmount) continue;

    const sameDocNumber = Boolean(candNum && entryDoc && candNum === entryDoc);
    const docInConcept = Boolean(
      candidate.invoiceNumber && conceptContainsDocumentNumber(entryConceptRaw, candidate.invoiceNumber)
    );
    const sameDate = Boolean(candDate && entryDate && candDate === entryDate);
    const sameConcept = Boolean(candConcept && entryConcept && candConcept === entryConcept);

    if (sameDocNumber || docInConcept) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConceptRaw,
        amount: entryTotal,
        confidence: 'high',
        reason: `Existe un asiento contable previo (${entryDate}) con el mismo nº de factura (${entry.documentNumber || candidate.invoiceNumber}) e importe (${formatCurrency(entryTotal)}).`,
      });
    } else if (sameConcept && sameDate) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConceptRaw,
        amount: entryTotal,
        confidence: 'medium',
        reason: `Existe un asiento contable previo con el mismo concepto, importe (${formatCurrency(entryTotal)}) y fecha (${entryDate}).`,
      });
    }
  }

  return matches;
}

/**
 * Checks whether a received expense invoice duplicates a prior manual or imported journal entry.
 * Strict zero-false-positive rules:
 * 1) Matching invoice/document number AND exact same amount (± 0.01 €).
 * 2) Exact same concept + exact same amount (± 0.01 €) + exact same date.
 */
export function findCrossDuplicateJournalForReceived(
  candidate: {
    invoiceNumber?: string;
    issueDate: string;
    accountingDate?: string;
    totalAmount: number;
    supplierName?: string;
    concept?: string;
  },
  manualEntries: ManualJournalEntry[]
): CrossJournalDuplicateMatch[] {
  if (!Array.isArray(manualEntries) || manualEntries.length === 0) return [];

  const candNum = normalizeDocToken(candidate.invoiceNumber);
  const candIssueDate = String(candidate.issueDate || '').slice(0, 10);
  const candAccDate = String(candidate.accountingDate || candidate.issueDate || '').slice(0, 10);
  const candTotal = round2(Number(candidate.totalAmount || 0));
  const candConcept = normalizeText(candidate.concept);

  const matches: CrossJournalDuplicateMatch[] = [];

  for (const entry of manualEntries) {
    if (classifyJournalEntryNature(entry) === 'settlement') continue;
    const entryDate = getManualEntryDate(entry);
    const entryDoc = normalizeDocToken(entry.documentNumber);
    const entryConceptRaw = String(entry.concept ?? '').trim();
    const entryConcept = normalizeText(entryConceptRaw);
    const entryTotal = getManualEntryTotalDebit(entry);

    const sameAmount = candTotal > 0 && isSameExactAmount(entryTotal, candTotal);
    if (!sameAmount) continue;

    const sameDocNumber = Boolean(candNum && entryDoc && candNum === entryDoc);
    const docInConcept = Boolean(
      candidate.invoiceNumber && conceptContainsDocumentNumber(entryConceptRaw, candidate.invoiceNumber)
    );
    const sameDate = Boolean(
      entryDate && (entryDate === candIssueDate || entryDate === candAccDate)
    );
    const sameConcept = Boolean(candConcept && entryConcept && candConcept === entryConcept);

    if (sameDocNumber || docInConcept) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConceptRaw,
        amount: entryTotal,
        confidence: 'high',
        reason: `Existe un asiento contable previo (${entryDate}) con el mismo nº de documento (${entry.documentNumber || candidate.invoiceNumber}) e importe (${formatCurrency(entryTotal)}).`,
      });
    } else if (sameConcept && sameDate) {
      matches.push({
        entryId: entry.id,
        date: entryDate,
        documentNumber: entry.documentNumber || '',
        concept: entryConceptRaw,
        amount: entryTotal,
        confidence: 'medium',
        reason: `Existe un asiento contable previo con el mismo concepto, importe (${formatCurrency(entryTotal)}) y fecha (${entryDate}).`,
      });
    }
  }

  return matches;
}

export interface DuplicateJournalFlagDetail {
  reason: string;
  /** Exact snapshot.journalEntries IDs of all involved duplicate entries (including with/without `man-` variants) */
  matchedEntryIds: string[];
}

export interface DuplicateInvoiceFlagDetail {
  reason: string;
  /** Exact IDs of all involved issued invoices or received expenses */
  matchedIds: string[];
}

export interface DuplicateFlagsResult {
  /** Map of IssuedInvoice.id -> explanatory duplicate reason */
  issued: Record<string, string>;
  /** Map of ReceivedInvoice.id -> explanatory duplicate reason */
  received: Record<string, string>;
  /** Detailed map of IssuedInvoice.id -> { reason, matchedIds } */
  issuedDetails: Record<string, DuplicateInvoiceFlagDetail>;
  /** Detailed map of ReceivedInvoice.id -> { reason, matchedIds } */
  receivedDetails: Record<string, DuplicateInvoiceFlagDetail>;
  /** Map of journal entry id (ManualJournalEntry.id or auto-generated `entry-inv-*`/`entry-exp-*`) -> reason */
  journal: Record<string, string>;
  /** Detailed map of journal entry id (including `man-` variants) -> { reason, matchedEntryIds } */
  journalDetails: Record<string, DuplicateJournalFlagDetail>;
}

function expandJournalIdVariants(id: string): string[] {
  const clean = String(id ?? '').trim();
  if (!clean) return [];
  if (clean.startsWith('entry-inv-') || clean.startsWith('entry-exp-') || clean.startsWith('entry-')) {
    return [clean];
  }
  if (clean.startsWith('man-')) {
    const bare = clean.slice(4);
    return bare ? [clean, bare] : [clean];
  }
  return [clean, `man-${clean}`];
}

/**
 * Pure scanner across issued invoices, received expenses, and manual/imported journal entries.
 * Flags ONLY true duplicates using strict zero-false-positive criteria and returns matchedEntryIds
 * for side-by-side comparison in AccountingPage.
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
  const issuedDetails: Record<string, DuplicateInvoiceFlagDetail> = {};
  const receivedDetails: Record<string, DuplicateInvoiceFlagDetail> = {};
  const journal: Record<string, string> = {};
  const journalDetails: Record<string, DuplicateJournalFlagDetail> = {};

  const recordDocDetail = (
    target: Record<string, DuplicateInvoiceFlagDetail>,
    primaryId: string,
    reason: string,
    peerIds: string[]
  ) => {
    const cleanPrimary = String(primaryId ?? '').trim();
    if (!cleanPrimary) return;
    const allIds = new Set<string>([cleanPrimary]);
    for (const pid of peerIds) {
      const cleanPeer = String(pid ?? '').trim();
      if (cleanPeer) allIds.add(cleanPeer);
    }
    const existing = target[cleanPrimary];
    if (!existing) {
      target[cleanPrimary] = {
        reason,
        matchedIds: Array.from(allIds),
      };
    } else {
      const merged = new Set([...existing.matchedIds, ...allIds]);
      target[cleanPrimary] = {
        reason: existing.reason || reason,
        matchedIds: Array.from(merged),
      };
    }
  };

  const recordJournalFlag = (primaryId: string, reason: string, peerIds: string[]) => {
    const primaryVariants = expandJournalIdVariants(primaryId);
    const allMatchedSet = new Set<string>();
    for (const v of primaryVariants) allMatchedSet.add(v);
    for (const pid of peerIds) {
      for (const pv of expandJournalIdVariants(pid)) {
        allMatchedSet.add(pv);
      }
    }

    for (const key of primaryVariants) {
      if (!journal[key]) {
        journal[key] = reason;
      }
      const existing = journalDetails[key];
      if (!existing) {
        journalDetails[key] = {
          reason,
          matchedEntryIds: Array.from(allMatchedSet),
        };
      } else {
        const merged = new Set([...existing.matchedEntryIds, ...allMatchedSet]);
        journalDetails[key] = {
          reason: existing.reason || reason,
          matchedEntryIds: Array.from(merged),
        };
      }
    }
  };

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
        concept: inv.notes,
        lines: inv.lines,
        currentInvoiceId: inv.id,
      },
      safeIssued
    );
    if (Array.isArray(invDups) && invDups.length > 0) {
      const reason = `Duplicada con factura ${invDups[0].number} (${invDups[0].reason})`;
      issued[inv.id] = reason;
      const peerDocIds = invDups.map((d) => d.existingId);
      recordDocDetail(issuedDetails, inv.id, reason, peerDocIds);
      for (const peerId of peerDocIds) {
        recordDocDetail(issuedDetails, peerId, reason, [inv.id, ...peerDocIds]);
      }
      const peerJournalIds = invDups.map((d) => `entry-inv-${d.existingId}`);
      recordJournalFlag(`entry-inv-${inv.id}`, reason, peerJournalIds);
    }

    const crossDups = findCrossDuplicateJournalForIssued(
      {
        invoiceNumber: inv.number,
        issueDate: inv.issueDate,
        totalAmount: totals.total,
        clientName: inv.clientName,
        concept: inv.notes,
        lines: inv.lines,
      },
      safeManual
    );
    if (crossDups.length > 0) {
      const reason = crossDups[0].reason;
      if (!issued[inv.id]) issued[inv.id] = reason;
      recordDocDetail(issuedDetails, inv.id, reason, []);
      const peerManualIds = crossDups.map((m) => m.entryId);
      recordJournalFlag(`entry-inv-${inv.id}`, reason, peerManualIds);
      for (const m of crossDups) {
        recordJournalFlag(
          m.entryId,
          `Posible duplicado con la factura emitida ${inv.number} (${inv.clientName}).`,
          [`entry-inv-${inv.id}`]
        );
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
        supplierId: exp.supplierId,
        supplierNif: exp.supplierNif,
        supplierName: exp.supplierName,
        invoiceNumber: exp.number,
        concept: exp.concept,
        issueDate: exp.issueDate,
        totalAmount: expTotal,
        currentInvoiceId: exp.id,
      },
      safeReceived
    );
    if (Array.isArray(expDups) && expDups.length > 0) {
      const reason = `Duplicado con gasto ${expDups[0].number} (${expDups[0].reason})`;
      received[exp.id] = reason;
      const peerDocIds = expDups.map((d) => d.existingId);
      recordDocDetail(receivedDetails, exp.id, reason, peerDocIds);
      for (const peerId of peerDocIds) {
        recordDocDetail(receivedDetails, peerId, reason, [exp.id, ...peerDocIds]);
      }
      const peerJournalIds = expDups.map((d) => `entry-exp-${d.existingId}`);
      recordJournalFlag(`entry-exp-${exp.id}`, reason, peerJournalIds);
    }

    const crossDups = findCrossDuplicateJournalForReceived(
      {
        invoiceNumber: exp.number,
        issueDate: exp.issueDate,
        accountingDate: exp.accountingDate,
        totalAmount: expTotal,
        supplierName: exp.supplierName,
        concept: exp.concept,
      },
      safeManual
    );
    if (crossDups.length > 0) {
      const reason = crossDups[0].reason;
      if (!received[exp.id]) received[exp.id] = reason;
      recordDocDetail(receivedDetails, exp.id, reason, []);
      const peerManualIds = crossDups.map((m) => m.entryId);
      recordJournalFlag(`entry-exp-${exp.id}`, reason, peerManualIds);
      for (const m of crossDups) {
        recordJournalFlag(
          m.entryId,
          `Posible duplicado con la factura recibida ${exp.number} (${exp.supplierName}).`,
          [`entry-exp-${exp.id}`]
        );
      }
    }
  }

  // 3. Manual entries vs manual entries
  for (const entry of safeManual) {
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
    if (Array.isArray(entryDups) && entryDups.length > 0) {
      const peerIds = entryDups.map((d) => d.existingId);
      recordJournalFlag(entry.id, entryDups[0].reason, peerIds);
      for (const peerId of peerIds) {
        recordJournalFlag(peerId, entryDups[0].reason, [entry.id, ...peerIds]);
      }
    }
  }

  return { issued, received, issuedDetails, receivedDetails, journal, journalDetails };
}

export type DuplicateEntityType = 'client' | 'supplier' | 'issued' | 'received' | 'journal';

export interface DuplicateContactDetail {
  reason: string;
  matchedIds: string[];
}

export interface DuplicateContactsResult {
  contactMap: Record<string, string>;
  contactDetails: Record<string, DuplicateContactDetail>;
}

function normalizeContactTaxId(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s.-]/g, '');
}

function normalizeContactNameForDup(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,;:/\-_'"()]/g, ' ')
    .replace(/\b(s\.?l\.?u?|s\.?a\.?u?|s\.?c\.?p?|c\.?b\.?|s\.?l\.?l?|s\.?a\.?l?|coop|sociedad limitada|sociedad anonima)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeContactAccountCode(raw?: string | null): string {
  return String(raw ?? '')
    .replace(/[\s.]/g, '')
    .trim();
}

/**
 * Symmetric duplicate contact detection across NIF/CIF, normalized corporate name,
 * individualized PGC subaccount (length > 3), and optional leading client number.
 */
export function findDuplicateContacts(
  contacts: Contact[],
  customRules?: OrganizationCustomRules
): DuplicateContactsResult {
  const safeContacts = Array.isArray(contacts) ? contacts : [];
  const contactMap: Record<string, string> = {};
  const contactDetails: Record<string, DuplicateContactDetail> = {};

  if (safeContacts.length < 2) {
    return { contactMap, contactDetails };
  }

  const groupMatches = (
    keyFn: (c: Contact) => string | null,
    reasonBuilder: (key: string, group: Contact[]) => string
  ) => {
    const buckets = new Map<string, Contact[]>();
    for (const c of safeContacts) {
      if (!c || !c.id) continue;
      const key = keyFn(c);
      if (!key) continue;
      const list = buckets.get(key) || [];
      list.push(c);
      buckets.set(key, list);
    }
    for (const [key, group] of buckets.entries()) {
      if (group.length < 2) continue;
      const reason = reasonBuilder(key, group);
      const groupIds = group.map((c) => c.id);
      for (const c of group) {
        if (!contactMap[c.id]) {
          contactMap[c.id] = reason;
        }
        const existing = contactDetails[c.id];
        if (!existing) {
          contactDetails[c.id] = {
            reason,
            matchedIds: Array.from(new Set(groupIds)),
          };
        } else {
          contactDetails[c.id] = {
            reason: existing.reason || reason,
            matchedIds: Array.from(new Set([...existing.matchedIds, ...groupIds])),
          };
        }
      }
    }
  };

  // 1. Same normalized NIF/CIF
  groupMatches(
    (c) => {
      const nif = normalizeContactTaxId(c.nif);
      return nif.length >= 5 ? nif : null;
    },
    (nif) => `Mismo NIF/CIF (${nif})`
  );

  // 2. Same normalized name ignoring accents/punctuation/SL/SA
  groupMatches(
    (c) => {
      const name = normalizeContactNameForDup(c.name);
      return name.length >= 3 ? name : null;
    },
    (_name, group) => `Nombre / razón social coincidente («${group[0].name}»)`
  );

  // 3. Same individualized PGC subaccount (length > 3)
  groupMatches(
    (c) => {
      const code = normalizeContactAccountCode(c.accountCode);
      return code.length > 3 ? code : null;
    },
    (code) => `Misma subcuenta contable (${code})`
  );

  // 4. Tenant-specific leading client number when enabled
  if (customRules?.client430LeadingNumberMapping) {
    groupMatches(
      (c) => {
        if (c.kind !== 'cliente') return null;
        const num = extractLeadingClientNumber(c.name);
        return num !== null ? String(num) : null;
      },
      (num) => `Mismo nº inicial de cliente (${num})`
    );
  }

  return { contactMap, contactDetails };
}

/**
 * Builds a deterministic, order-independent key for a duplicate cluster.
 */
export function buildDuplicatePairKey(
  entityType: DuplicateEntityType,
  ids: string[]
): string {
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(ids) ? ids : [])
        .map((raw) => {
          const s = String(raw ?? '').trim();
          if (!s) return '';
          if (entityType === 'journal' && s.startsWith('man-')) {
            return s.slice(4);
          }
          return s;
        })
        .filter(Boolean)
    )
  ).sort();
  return `${entityType}:${cleanIds.join('|')}`;
}

export function getDismissedDuplicatesStorageKey(organizationId?: string | null): string {
  const cleanOrg = String(organizationId || 'demo').trim() || 'demo';
  return `selfsme_dismissed_duplicates_${cleanOrg}`;
}

export function readDismissedDuplicateKeys(
  organizationId?: string | null,
  orgCustomRules?: OrganizationCustomRules | null
): Set<string> {
  const result = new Set<string>();
  if (Array.isArray(orgCustomRules?.dismissedDuplicates)) {
    for (const k of orgCustomRules.dismissedDuplicates) {
      if (typeof k === 'string' && k.trim()) result.add(k.trim());
    }
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(getDismissedDuplicatesStorageKey(organizationId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item.trim()) {
              result.add(item.trim());
            }
          }
        }
      }
    }
  } catch {
    // Ignore storage access errors in private mode / SSR
  }
  return result;
}

export function writeDismissedDuplicateKeys(
  organizationId: string | null | undefined,
  keys: Iterable<string>
): string[] {
  const list = Array.from(
    new Set(Array.from(keys).map((k) => String(k ?? '').trim()).filter(Boolean))
  ).sort();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        getDismissedDuplicatesStorageKey(organizationId),
        JSON.stringify(list)
      );
    }
  } catch {
    // Ignore storage access errors
  }
  return list;
}

export function isDuplicateClusterDismissed(
  entityType: DuplicateEntityType,
  ids: string[],
  dismissedKeys?: Set<string> | string[] | null
): boolean {
  if (!dismissedKeys) return false;
  const set = dismissedKeys instanceof Set ? dismissedKeys : new Set(dismissedKeys);
  if (set.size === 0) return false;
  const key = buildDuplicatePairKey(entityType, ids);
  return set.has(key);
}
