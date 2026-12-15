import type {
  ActivityFilter,
  Contact,
  ContactKind,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import { getIssuedInvoiceTotals, getReceivedInvoiceTotals, round2 } from './finance';
import {
  generateGeneralLedger,
  generatePgcJournalEntries,
  type PgcGeneralLedger,
  type PgcJournalEntry,
  type PgcLedgerAccount,
  type PgcLedgerMovement,
  type PgcTrialBalance,
  type PgcTrialBalanceRow,
} from './pgcAccounting';
import {
  matchesClient430TrailingDigits,
  resolvePilotoClient430Code,
  type OrganizationCustomRules,
} from './tenantCustomizations';

function normalizeText(value?: string | null): string {
  return (value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeTaxIdValue(value?: string | null): string {
  return (value || '').trim().toUpperCase().replace(/[\s\-_.]/g, '');
}

/**
 * Strips dots and whitespace from PGC account codes so dotted ContaSol/A3 formats
 * match plain numeric subaccounts seamlessly ("430.0.1.06" -> "4300106", "410.0.0.11" -> "4100011").
 */
export function normalizePgcAccountCode(raw?: string | null): string {
  return String(raw ?? '').replace(/[\s.]/g, '').trim().toUpperCase();
}

/**
 * Checks whether an issued invoice belongs to a given client (by ID, normalized NIF, or normalized name).
 */
export function invoiceMatchesClient(invoice: IssuedInvoice, client: Contact): boolean {
  if (invoice.clientId && invoice.clientId === client.id) return true;
  const invNif = normalizeTaxIdValue(invoice.clientNif);
  const cliNif = normalizeTaxIdValue(client.nif);
  if (invNif && cliNif && invNif === cliNif) return true;
  const invName = normalizeText(invoice.clientName);
  const cliName = normalizeText(client.name);
  if (invName && cliName && invName === cliName) return true;
  return false;
}

/**
 * Checks whether a received expense invoice belongs to a given supplier (by ID, normalized NIF, or normalized name).
 */
export function expenseMatchesSupplier(expense: ReceivedInvoice, supplier: Contact): boolean {
  if (expense.supplierId && expense.supplierId === supplier.id) return true;
  const expNif = normalizeTaxIdValue(expense.supplierNif);
  const supNif = normalizeTaxIdValue(supplier.nif);
  if (expNif && supNif && expNif === supNif) return true;
  const expName = normalizeText(expense.supplierName);
  const supName = normalizeText(supplier.name);
  if (expName && supName && expName === supName) return true;
  return false;
}

/**
 * Finds the matching client contact for an issued invoice.
 */
export function matchClientForInvoice(
  invoice: IssuedInvoice,
  clients: Contact[]
): Contact | undefined {
  if (!clients || clients.length === 0) return undefined;
  return clients.find((c) => invoiceMatchesClient(invoice, c));
}

function matchContactByNameOrNif(
  textSources: string[],
  candidates: Contact[]
): Contact | undefined {
  const combinedNormText = textSources.map(normalizeText).filter(Boolean).join(' ');
  const combinedNormTax = textSources.map(normalizeTaxIdValue).filter(Boolean).join(' ');

  // 1. NIF match inside text
  for (const c of candidates) {
    const nif = normalizeTaxIdValue(c.nif);
    if (nif.length >= 8 && combinedNormTax.includes(nif)) {
      return c;
    }
  }

  // 2. Name match (prefer longer names first to avoid partial collisions)
  if (combinedNormText) {
    const sorted = [...candidates].sort((a, b) => (b.name?.length || 0) - (a.name?.length || 0));
    for (const c of sorted) {
      const cName = normalizeText(c.name);
      if (cName.length >= 3 && combinedNormText.includes(cName)) {
        return c;
      }
    }
  }

  return undefined;
}

/**
 * Finds the matching client contact for an accounting account code/name (e.g., 4300002 or "430.0.0.02 - CLIENTE").
 */
export function matchClientForAccount(
  accountCode: string,
  accountName: string,
  clients: Contact[],
  concept?: string,
  customRules?: OrganizationCustomRules
): Contact | undefined {
  if (!clients || clients.length === 0) return undefined;
  const normCode = normalizePgcAccountCode(accountCode);
  if (!normCode) return undefined;

  // 1. Exact normalized subaccount match (highest priority)
  const byCode = clients.find(
    (c) => c.accountCode && normalizePgcAccountCode(c.accountCode) === normCode
  );
  if (byCode) return byCode;

  // 2. Opt-in tenant customization: match 430* ending in the 3-digit client leading number (e.g. "46 C ..." -> 4300046)
  if (customRules?.client430LeadingNumberMapping && normCode.startsWith('430')) {
    const byLeadingNumber = clients.find((c) => matchesClient430TrailingDigits(normCode, c.name));
    if (byLeadingNumber) return byLeadingNumber;
  }

  // 3. Match by client name or NIF inside accountName / concept for 430* accounts
  if (normCode.startsWith('430')) {
    return matchContactByNameOrNif([accountName, concept || ''], clients);
  }

  return undefined;
}

/**
 * Finds the matching supplier contact for an accounting account code/name (410* or 400*).
 */
export function matchSupplierForAccount(
  accountCode: string,
  accountName: string,
  suppliers: Contact[],
  concept?: string
): Contact | undefined {
  if (!suppliers || suppliers.length === 0) return undefined;
  const normCode = normalizePgcAccountCode(accountCode);
  if (!normCode) return undefined;

  // 1. Exact normalized subaccount match
  const byCode = suppliers.find(
    (s) => s.accountCode && normalizePgcAccountCode(s.accountCode) === normCode
  );
  if (byCode) return byCode;

  // 2. Match by supplier name or NIF inside accountName / concept for 410* / 400* accounts
  if (normCode.startsWith('410') || normCode.startsWith('400')) {
    return matchContactByNameOrNif([accountName, concept || ''], suppliers);
  }

  return undefined;
}

/**
 * Unified contact matcher for any accounting line (430x -> Client; 410x or 400x -> Supplier).
 */
export function matchContactForAccount(
  accountCode: string,
  accountName: string,
  contacts: Contact[],
  concept?: string
): Contact | undefined {
  if (!contacts || contacts.length === 0) return undefined;
  const normCode = normalizePgcAccountCode(accountCode);
  if (!normCode) return undefined;

  // 1. Exact normalized subaccount match across all contacts
  const byCode = contacts.find(
    (c) => c.accountCode && normalizePgcAccountCode(c.accountCode) === normCode
  );
  if (byCode) return byCode;

  if (normCode.startsWith('430')) {
    const clientsOnly = contacts.filter((c) => c.kind === 'cliente');
    return matchContactByNameOrNif(
      [accountName, concept || ''],
      clientsOnly.length > 0 ? clientsOnly : contacts
    );
  }

  if (normCode.startsWith('410') || normCode.startsWith('400')) {
    const suppliersOnly = contacts.filter((c) => c.kind === 'proveedor');
    return matchContactByNameOrNif(
      [accountName, concept || ''],
      suppliersOnly.length > 0 ? suppliersOnly : contacts
    );
  }

  return undefined;
}

// ============================================================================
// UNIFIED 360° CONTACT ENGINE (CLIENTS 430* & SUPPLIERS 410*/400*)
// ============================================================================

export interface Contact360TimelineItem {
  id: string;
  date: string;
  kind: 'invoice' | 'expense' | 'journal';
  sourceLabel: string;
  documentNumber: string;
  concept: string;
  debit: number;
  credit: number;
  runningBalance: number;
  balanceType: 'D' | 'H' | 'C';
  status?: string;
  sourceRecordId?: string;
  entryId?: string;
  entryNumber?: number;
  isOpening?: boolean;
}

export interface Contact360Summary {
  contact: Contact;
  kind: ContactKind;
  accountCode: string;
  accountName: string;
  /** Opening balance from opening journal entries ("Asiento de apertura") */
  openingBalance: number;
  /** Total billed (clients) or total purchased/expenses (suppliers), excluding opening */
  totalBilledOrPurchased: number;
  /** Total collected (clients) or total paid (suppliers) */
  totalSettled: number;
  /** Live pending balance: Debe - Haber (clients) or Haber - Debe (suppliers) */
  pendingBalance: number;
  ledgerTotalDebit: number;
  ledgerTotalCredit: number;
  ledgerClosingBalance: number;
  ledgerClosingBalanceType: 'D' | 'H' | 'C';
  documentsCount: number;
  journalMovementsCount: number;
  invoices: IssuedInvoice[];
  expenses: ReceivedInvoice[];
  ledgerMovements: PgcLedgerMovement[];
  timeline: Contact360TimelineItem[];
}

function isOpeningJournalConcept(concept?: string | null): boolean {
  const norm = normalizeText(concept);
  return (
    norm.includes('apertura') ||
    norm.includes('saldo inicial') ||
    norm.includes('asiento inicial')
  );
}

function normalizeDocKey(docNum?: string | null): string {
  return String(docNum ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s._/-]/g, '');
}

/**
 * Unified 360° engine for both Clients (430x) and Suppliers (410x and 400x).
 * Seamlessly merges native invoices/expenses with imported/manual accounting entries (e.g. ContaSol F_APU)
 * without double-counting, computing opening balance, total billed/purchased, settled, live pending balance,
 * and unified chronological timeline.
 */
export function buildContact360Summary(params: {
  contact: Contact;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries: ManualJournalEntry[];
  journalEntries?: PgcJournalEntry[];
  year?: number;
  customRules?: OrganizationCustomRules;
}): Contact360Summary {
  const {
    contact,
    issuedInvoices = [],
    receivedInvoices = [],
    manualEntries = [],
    journalEntries,
    year,
    customRules,
  } = params;

  const isClient = contact.kind === 'cliente';
  const yearPrefix = year ? `${year}-` : null;
  const contactNormCode = normalizePgcAccountCode(contact.accountCode);
  const contactNormName = normalizeText(contact.name);
  const contactNormNif = normalizeTaxIdValue(contact.nif);

  const clientInvoices = isClient
    ? issuedInvoices
        .filter((inv) => {
          if (!invoiceMatchesClient(inv, contact)) return false;
          if (yearPrefix && inv.issueDate && !inv.issueDate.startsWith(yearPrefix)) return false;
          return true;
        })
        .sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''))
    : [];

  const supplierExpenses = !isClient
    ? receivedInvoices
        .filter((rec) => {
          if (!expenseMatchesSupplier(rec, contact)) return false;
          const dateRef = rec.accountingDate || rec.issueDate || '';
          if (yearPrefix && dateRef && !dateRef.startsWith(yearPrefix)) return false;
          return true;
        })
        .sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''))
    : [];

  const nativeDocIds = new Set<string>([
    ...clientInvoices.map((i) => i.id),
    ...supplierExpenses.map((e) => e.id),
  ]);

  // Native document fingerprints to avoid double counting when imported journal entries overlap native docs
  const nativeBillingFingerprints = new Set<string>();
  const nativeSettledFingerprints = new Set<string>();

  let nativeBilledOrPurchased = 0;
  let nativeSettled = 0;

  if (isClient) {
    for (const inv of clientInvoices) {
      const docType = inv.documentType ?? 'normal';
      if (docType === 'proforma' || docType === 'albaran' || inv.status === 'Borrador') continue;
      const totals = getIssuedInvoiceTotals(inv);
      nativeBilledOrPurchased = round2(nativeBilledOrPurchased + totals.total);
      const docKey = normalizeDocKey(inv.number);
      if (docKey) {
        nativeBillingFingerprints.add(`${docKey}:${round2(Math.abs(totals.total)).toFixed(2)}`);
      }
      if (inv.status === 'Cobrada') {
        nativeSettled = round2(nativeSettled + totals.total);
        if (docKey) {
          nativeSettledFingerprints.add(`${docKey}:${round2(Math.abs(totals.total)).toFixed(2)}`);
        }
      }
    }
  } else {
    for (const exp of supplierExpenses) {
      const totals = getReceivedInvoiceTotals(exp);
      nativeBilledOrPurchased = round2(nativeBilledOrPurchased + totals.total);
      const docKey = normalizeDocKey(exp.number);
      if (docKey) {
        nativeBillingFingerprints.add(`${docKey}:${round2(Math.abs(totals.total)).toFixed(2)}`);
      }
      const isPaid = exp.paymentStatus === 'paid' || exp.status === 'Contabilizada';
      if (isPaid) {
        nativeSettled = round2(nativeSettled + totals.total);
        if (docKey) {
          nativeSettledFingerprints.add(`${docKey}:${round2(Math.abs(totals.total)).toFixed(2)}`);
        }
      }
    }
  }

  const allEntries = journalEntries
    ? journalEntries.filter((e) => !yearPrefix || (e.date || '').startsWith(yearPrefix))
    : generatePgcJournalEntries(
        issuedInvoices,
        receivedInvoices,
        'Todas las actividades',
        isClient ? [contact] : [],
        isClient ? [] : [contact],
        manualEntries
      ).filter((e) => !yearPrefix || (e.date || '').startsWith(yearPrefix));

  const lineMatchesContact = (
    entry: PgcJournalEntry,
    line: { accountCode: string; accountName: string }
  ): boolean => {
    const lineCodeNorm = normalizePgcAccountCode(line.accountCode);
    if (!lineCodeNorm) return false;

    const isExpectedPrefix = isClient
      ? lineCodeNorm.startsWith('430')
      : lineCodeNorm.startsWith('410') || lineCodeNorm.startsWith('400');

    // 1. Exact normalized subaccount match
    if (contactNormCode && lineCodeNorm === contactNormCode) {
      return true;
    }

    // 1b. Opt-in tenant customization: 430* ending in 3-digit leading client number (even if contact.accountCode is empty)
    if (
      isClient &&
      customRules?.client430LeadingNumberMapping &&
      matchesClient430TrailingDigits(lineCodeNorm, contact.name)
    ) {
      return true;
    }

    // 2. Source record ID matches a native invoice/expense of this contact (on commercial account)
    if (isExpectedPrefix && entry.sourceRecordId && nativeDocIds.has(entry.sourceRecordId)) {
      return true;
    }

    // 3. Name / NIF match on commercial account prefix (430* for client, 410*/400* for supplier)
    if (isExpectedPrefix) {
      const accNameNorm = normalizeText(line.accountName);
      const conceptNorm = normalizeText(entry.concept);
      if (contactNormNif.length >= 8) {
        const combinedTax = normalizeTaxIdValue(`${line.accountName} ${entry.concept}`);
        if (combinedTax.includes(contactNormNif)) return true;
      }
      if (
        contactNormName.length >= 3 &&
        (accNameNorm.includes(contactNormName) || conceptNorm.includes(contactNormName))
      ) {
        return true;
      }
    }

    return false;
  };

  interface RawMatchedMovement {
    entry: PgcJournalEntry;
    accountCode: string;
    accountName: string;
    debe: number;
    haber: number;
    lineIdx: number;
    isOpening: boolean;
  }

  const rawMatched: RawMatchedMovement[] = [];

  for (const entry of allEntries) {
    const safeLines = Array.isArray(entry.lines) ? entry.lines : [];
    const opening = isOpeningJournalConcept(entry.concept);
    safeLines.forEach((line, lineIdx) => {
      if (!lineMatchesContact(entry, line)) return;
      const d = round2(Number(line.debe) || 0);
      const h = round2(Number(line.haber) || 0);
      if (d === 0 && h === 0) return;

      // Avoid double-counting imported/manual line if it duplicates an already-linked native invoice/expense
      const isManualOrImported =
        entry.isManual || entry.sourceType === 'manual' || entry.sourceType === 'imported';
      if (isManualOrImported && !opening) {
        const docKey = normalizeDocKey(entry.documentNumber);
        if (docKey) {
          const fpDebit = `${docKey}:${d.toFixed(2)}`;
          const fpCredit = `${docKey}:${h.toFixed(2)}`;
          if (isClient) {
            if (d > 0 && nativeBillingFingerprints.has(fpDebit)) return;
            if (h > 0 && nativeSettledFingerprints.has(fpCredit)) return;
          } else {
            if (h > 0 && nativeBillingFingerprints.has(fpCredit)) return;
            if (d > 0 && nativeSettledFingerprints.has(fpDebit)) return;
          }
        }
      }

      rawMatched.push({
        entry,
        accountCode: line.accountCode,
        accountName: line.accountName,
        debe: d,
        haber: h,
        lineIdx,
        isOpening: opening,
      });
    });
  }

  // Chronological sort (opening entries first on the same date)
  rawMatched.sort((a, b) => {
    const dateDiff = (a.entry.date || '').localeCompare(b.entry.date || '');
    if (dateDiff !== 0) return dateDiff;
    if (a.isOpening !== b.isOpening) return a.isOpening ? -1 : 1;
    if (a.entry.entryNumber !== b.entry.entryNumber) {
      return a.entry.entryNumber - b.entry.entryNumber;
    }
    return a.lineIdx - b.lineIdx;
  });

  let openingBalance = 0;
  let manualBilledOrPurchased = 0;
  let manualSettled = 0;
  let runningSigned = 0;
  let ledgerTotalDebit = 0;
  let ledgerTotalCredit = 0;

  const ledgerMovements: PgcLedgerMovement[] = [];
  const timeline: Contact360TimelineItem[] = [];

  for (const item of rawMatched) {
    ledgerTotalDebit = round2(ledgerTotalDebit + item.debe);
    ledgerTotalCredit = round2(ledgerTotalCredit + item.haber);
    runningSigned = round2(runningSigned + item.debe - item.haber);

    const balanceType: 'D' | 'H' | 'C' =
      runningSigned > 0.005 ? 'D' : runningSigned < -0.005 ? 'H' : 'C';

    const isManualOrImported =
      item.entry.isManual ||
      item.entry.sourceType === 'manual' ||
      item.entry.sourceType === 'imported';

    if (item.isOpening) {
      openingBalance = round2(
        openingBalance + (isClient ? item.debe - item.haber : item.haber - item.debe)
      );
    } else if (isManualOrImported) {
      if (isClient) {
        if (item.debe > 0) manualBilledOrPurchased = round2(manualBilledOrPurchased + item.debe);
        if (item.haber > 0) manualSettled = round2(manualSettled + item.haber);
      } else {
        if (item.haber > 0) manualBilledOrPurchased = round2(manualBilledOrPurchased + item.haber);
        if (item.debe > 0) manualSettled = round2(manualSettled + item.debe);
      }
    }

    const movId = `c360-${item.entry.id}-${item.lineIdx}`;
    ledgerMovements.push({
      id: movId,
      entryId: item.entry.id,
      entryNumber: item.entry.entryNumber,
      date: item.entry.date,
      concept: item.entry.concept,
      documentNumber: item.entry.documentNumber,
      sourceType: item.entry.sourceType,
      sourceRecordId: item.entry.sourceRecordId,
      isManual: item.entry.isManual,
      debe: item.debe,
      haber: item.haber,
      runningBalance: Math.abs(runningSigned),
      balanceType,
      signedBalance: runningSigned,
    });

    const sourceLabel = item.isOpening
      ? 'Apertura'
      : item.entry.sourceType === 'emitida'
      ? 'Factura emitida'
      : item.entry.sourceType === 'cobro'
      ? 'Cobro'
      : item.entry.sourceType === 'recibida'
      ? 'Gasto recibido'
      : item.entry.sourceType === 'pago'
      ? 'Pago'
      : item.entry.sourceType === 'imported'
      ? 'Asiento importado'
      : 'Asiento manual';

    const itemKind: 'invoice' | 'expense' | 'journal' =
      item.entry.sourceType === 'emitida' || item.entry.sourceType === 'cobro'
        ? 'invoice'
        : item.entry.sourceType === 'recibida' || item.entry.sourceType === 'pago'
        ? 'expense'
        : 'journal';

    timeline.push({
      id: movId,
      date: item.entry.date,
      kind: itemKind,
      sourceLabel,
      documentNumber: item.entry.documentNumber || `#${item.entry.entryNumber}`,
      concept: item.entry.concept,
      debit: item.debe,
      credit: item.haber,
      runningBalance: Math.abs(runningSigned),
      balanceType,
      sourceRecordId: item.entry.sourceRecordId,
      entryId: item.entry.id,
      entryNumber: item.entry.entryNumber,
      isOpening: item.isOpening,
    });
  }

  const totalBilledOrPurchased = round2(nativeBilledOrPurchased + manualBilledOrPurchased);
  const totalSettled = round2(nativeSettled + manualSettled);

  // Live pending balance strictly follows the General Ledger:
  // Clients (430*): Total Debe - Total Haber
  // Suppliers (410*/400*): Total Haber - Total Debe
  const pendingBalance = isClient
    ? round2(ledgerTotalDebit - ledgerTotalCredit)
    : round2(ledgerTotalCredit - ledgerTotalDebit);

  const netSigned = round2(ledgerTotalDebit - ledgerTotalCredit);
  const ledgerClosingBalance = Math.abs(netSigned);
  const ledgerClosingBalanceType: 'D' | 'H' | 'C' =
    netSigned > 0.005 ? 'D' : netSigned < -0.005 ? 'H' : 'C';

  const resolvedAccountCode =
    contact.accountCode?.trim() ||
    rawMatched[0]?.accountCode ||
    (isClient && customRules?.client430LeadingNumberMapping
      ? resolvePilotoClient430Code(contact.name) || undefined
      : undefined) ||
    (isClient ? '430' : '410');
  const resolvedAccountName = `${resolvedAccountCode} - ${contact.name}`;

  return {
    contact,
    kind: contact.kind,
    accountCode: resolvedAccountCode,
    accountName: resolvedAccountName,
    openingBalance,
    totalBilledOrPurchased,
    totalSettled,
    pendingBalance,
    ledgerTotalDebit,
    ledgerTotalCredit,
    ledgerClosingBalance,
    ledgerClosingBalanceType,
    documentsCount: isClient ? clientInvoices.length : supplierExpenses.length,
    journalMovementsCount: ledgerMovements.length,
    invoices: clientInvoices,
    expenses: supplierExpenses,
    ledgerMovements,
    timeline,
  };
}

export interface MissingAccountingContact {
  kind: ContactKind;
  accountCode: string;
  suggestedName: string;
  movementCount: number;
  totalDebit: number;
  totalCredit: number;
}

export interface MissingContactsDetectionResult {
  missingClients: MissingAccountingContact[];
  missingSuppliers: MissingAccountingContact[];
  all: MissingAccountingContact[];
}

function cleanSuggestedContactName(accountCode: string, rawAccountName: string, kind: ContactKind): string {
  const cleanCode = accountCode.trim();
  const stripped = String(rawAccountName ?? '')
    .trim()
    .replace(new RegExp(`^${cleanCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-·:]\\s*`, 'i'), '')
    .replace(/^\d{3,12}\s*[-·:]\s*/, '')
    .trim();

  const lower = normalizeText(stripped);
  const isGeneric =
    !stripped ||
    lower === 'clientes' ||
    lower === 'proveedores' ||
    lower.startsWith('acreedores por prestaciones') ||
    lower.startsWith('cuenta ') ||
    lower === `clientes (${cleanCode.toLowerCase()})` ||
    lower === `proveedores (${cleanCode.toLowerCase()})` ||
    lower.includes(`(${cleanCode.toLowerCase()})`);

  if (!isGeneric) {
    return stripped;
  }

  return `${kind === 'cliente' ? 'Cliente' : 'Proveedor'} ${cleanCode}`;
}

/**
 * Scans manual/imported accounting entries (e.g. ContaSol F_APU) to detect 430xxxx (Clients)
 * and 410xxxx/400xxxx (Suppliers) subaccounts with movements that do not yet exist in `clients`/`suppliers`.
 */
export function detectMissingContactsFromAccounting(params: {
  clients: Contact[];
  suppliers: Contact[];
  manualEntries: ManualJournalEntry[];
}): MissingContactsDetectionResult {
  const safeClients = Array.isArray(params.clients) ? params.clients : [];
  const safeSuppliers = Array.isArray(params.suppliers) ? params.suppliers : [];
  const safeManual = Array.isArray(params.manualEntries) ? params.manualEntries : [];

  const existingClientCodes = new Set(
    safeClients.map((c) => normalizePgcAccountCode(c?.accountCode)).filter(Boolean)
  );
  const existingSupplierCodes = new Set(
    safeSuppliers.map((s) => normalizePgcAccountCode(s?.accountCode)).filter(Boolean)
  );

  const clientMap = new Map<string, MissingAccountingContact>();
  const supplierMap = new Map<string, MissingAccountingContact>();

  for (const entry of safeManual) {
    if (!entry || !Array.isArray(entry.lines)) continue;
    for (const line of entry.lines) {
      if (!line) continue;
      const rawCode = String(line.accountCode ?? line.account_code ?? '').trim();
      const normCode = normalizePgcAccountCode(rawCode);
      // Skip generic 3-digit root accounts (430, 410, 400)
      if (!normCode || normCode.length < 4) continue;

      const d = round2(Number(line.debit ?? line.debe) || 0);
      const h = round2(Number(line.credit ?? line.haber) || 0);
      if (d === 0 && h === 0) continue;

      const rawName = String(line.accountName ?? line.account_name ?? '').trim();

      if (normCode.startsWith('430')) {
        if (existingClientCodes.has(normCode)) continue;
        // Also skip if already matched by name
        const byName = matchClientForAccount(normCode, rawName, safeClients, entry.concept);
        if (byName) continue;

        const existing = clientMap.get(normCode);
        const suggestedName = cleanSuggestedContactName(normCode, rawName, 'cliente');
        if (!existing) {
          clientMap.set(normCode, {
            kind: 'cliente',
            accountCode: normCode,
            suggestedName,
            movementCount: 1,
            totalDebit: d,
            totalCredit: h,
          });
        } else {
          existing.movementCount += 1;
          existing.totalDebit = round2(existing.totalDebit + d);
          existing.totalCredit = round2(existing.totalCredit + h);
          if (
            existing.suggestedName.startsWith('Cliente ') &&
            !suggestedName.startsWith('Cliente ')
          ) {
            existing.suggestedName = suggestedName;
          }
        }
      } else if (normCode.startsWith('410') || normCode.startsWith('400')) {
        if (existingSupplierCodes.has(normCode)) continue;
        const byName = matchSupplierForAccount(normCode, rawName, safeSuppliers, entry.concept);
        if (byName) continue;

        const existing = supplierMap.get(normCode);
        const suggestedName = cleanSuggestedContactName(normCode, rawName, 'proveedor');
        if (!existing) {
          supplierMap.set(normCode, {
            kind: 'proveedor',
            accountCode: normCode,
            suggestedName,
            movementCount: 1,
            totalDebit: d,
            totalCredit: h,
          });
        } else {
          existing.movementCount += 1;
          existing.totalDebit = round2(existing.totalDebit + d);
          existing.totalCredit = round2(existing.totalCredit + h);
          if (
            existing.suggestedName.startsWith('Proveedor ') &&
            !suggestedName.startsWith('Proveedor ')
          ) {
            existing.suggestedName = suggestedName;
          }
        }
      }
    }
  }

  const missingClients = Array.from(clientMap.values()).sort((a, b) =>
    a.accountCode.localeCompare(b.accountCode)
  );
  const missingSuppliers = Array.from(supplierMap.values()).sort((a, b) =>
    a.accountCode.localeCompare(b.accountCode)
  );

  return {
    missingClients,
    missingSuppliers,
    all: [...missingClients, ...missingSuppliers],
  };
}

export interface ClientDashboardMetrics {
  client: Contact;
  /** All invoices/documents associated with this client (sorted newest first) */
  invoices: IssuedInvoice[];
  /** Total fiscal billed (normal + rectificativa, excluding drafts/proformas/albaranes) */
  totalBilled: number;
  /** Total collected (status === 'Cobrada' on fiscal invoices) */
  totalCollected: number;
  /** Pending receivable balance (totalBilled - totalCollected) */
  pendingBalance: number;
  /** Number of fiscal emitted invoices (excluding proformas/albaranes/drafts) */
  fiscalInvoiceCount: number;
  /** Total number of documents (including drafts, proformas, albaranes) */
  totalDocumentsCount: number;
  /** Chronological general ledger movements associated with this client */
  ledgerMovements: PgcLedgerMovement[];
  /** Ledger summary totals for this client */
  ledgerAccountCode: string;
  ledgerAccountName: string;
  ledgerTotalDebit: number;
  ledgerTotalCredit: number;
  ledgerClosingBalance: number;
  ledgerClosingBalanceType: 'D' | 'H' | 'C';
}

export interface ComputeClientDashboardParams {
  client: Contact;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  clients?: Contact[];
  suppliers?: Contact[];
}

/**
 * Pure computation engine for the 360° Client Dashboard:
 * calculates fiscal KPIs, associated invoices, and chronological client General Ledger.
 */
export function computeClientDashboardMetrics(
  params: ComputeClientDashboardParams
): ClientDashboardMetrics {
  const {
    client,
    issuedInvoices,
    receivedInvoices,
    manualEntries = [],
    clients = [client],
    suppliers = [],
  } = params;

  const clientInvoices = issuedInvoices
    .filter((inv) => invoiceMatchesClient(inv, client))
    .sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''));

  const clientInvoiceIds = new Set(clientInvoices.map((i) => i.id));
  const clientInvoiceNumbers = new Set(
    clientInvoices.map((i) => (i.number || '').trim().toLowerCase()).filter(Boolean)
  );

  let totalBilled = 0;
  let totalCollected = 0;
  let fiscalInvoiceCount = 0;

  for (const inv of clientInvoices) {
    const docType = inv.documentType ?? 'normal';
    if (docType === 'proforma' || docType === 'albaran') continue;
    if (inv.status === 'Borrador') continue;

    const totals = getIssuedInvoiceTotals(inv);
    totalBilled = round2(totalBilled + totals.total);
    fiscalInvoiceCount += 1;

    if (inv.status === 'Cobrada') {
      totalCollected = round2(totalCollected + totals.total);
    }
  }

  const pendingBalance = round2(totalBilled - totalCollected);

  // Build full accounting entries (across all dates) to extract client's General Ledger
  const allEntries = generatePgcJournalEntries(
    issuedInvoices,
    receivedInvoices,
    'Todas las actividades',
    clients,
    suppliers,
    manualEntries
  );

  const fullLedger = generateGeneralLedger(allEntries);
  const cleanAccountCode = client.accountCode?.trim() || '';

  let ledgerAccountCode = cleanAccountCode || '430';
  let ledgerAccountName = cleanAccountCode
    ? `${cleanAccountCode} - ${client.name}`
    : `430 - ${client.name}`;
  let rawClientMovements: PgcLedgerMovement[] = [];

  if (cleanAccountCode && fullLedger.accountMap[cleanAccountCode]) {
    const exactAcc = fullLedger.accountMap[cleanAccountCode];
    ledgerAccountCode = exactAcc.accountCode;
    ledgerAccountName = exactAcc.accountName;
    rawClientMovements = exactAcc.movements;
  } else {
    // Fallback: gather movements in 430* accounts referencing this client's invoices or client name
    const cliNameNorm = normalizeText(client.name);
    const matchedMovements: PgcLedgerMovement[] = [];

    for (const acc of fullLedger.accounts) {
      if (!acc.accountCode.startsWith('430')) continue;
      for (const m of acc.movements) {
        const matchesInvoiceId = Boolean(m.sourceRecordId && clientInvoiceIds.has(m.sourceRecordId));
        const matchesDocNumber = Boolean(
          m.documentNumber && clientInvoiceNumbers.has(m.documentNumber.trim().toLowerCase())
        );
        const matchesName =
          cliNameNorm.length >= 3 &&
          (normalizeText(m.concept).includes(cliNameNorm) ||
            normalizeText(acc.accountName).includes(cliNameNorm));

        if (matchesInvoiceId || matchesDocNumber || matchesName) {
          matchedMovements.push(m);
        }
      }
    }

    // Recompute running balance chronologically for this client's filtered movements
    matchedMovements.sort((a, b) => {
      const d = a.date.localeCompare(b.date);
      if (d !== 0) return d;
      return a.entryNumber - b.entryNumber;
    });

    let runningSigned = 0;
    rawClientMovements = matchedMovements.map((m) => {
      runningSigned = round2(runningSigned + m.debe - m.haber);
      const balanceType: 'D' | 'H' | 'C' =
        runningSigned > 0.005 ? 'D' : runningSigned < -0.005 ? 'H' : 'C';
      return {
        ...m,
        runningBalance: Math.abs(runningSigned),
        balanceType,
        signedBalance: runningSigned,
      };
    });
  }

  const ledgerTotalDebit = round2(rawClientMovements.reduce((s, m) => s + m.debe, 0));
  const ledgerTotalCredit = round2(rawClientMovements.reduce((s, m) => s + m.haber, 0));
  const netLedger = round2(ledgerTotalDebit - ledgerTotalCredit);
  const ledgerClosingBalance = Math.abs(netLedger);
  const ledgerClosingBalanceType: 'D' | 'H' | 'C' =
    netLedger > 0.005 ? 'D' : netLedger < -0.005 ? 'H' : 'C';

  return {
    client,
    invoices: clientInvoices,
    totalBilled,
    totalCollected,
    pendingBalance,
    fiscalInvoiceCount,
    totalDocumentsCount: clientInvoices.length,
    ledgerMovements: rawClientMovements,
    ledgerAccountCode,
    ledgerAccountName,
    ledgerTotalDebit,
    ledgerTotalCredit,
    ledgerClosingBalance,
    ledgerClosingBalanceType,
  };
}

// ============================================================================
// REPORT DATASET BUILDERS (PURE FUNCTIONS FOR PDF REPORTS & TESTING)
// ============================================================================

export interface ClientsReportRow {
  clientId: string;
  accountCode: string;
  name: string;
  nif: string;
  contactInfo: string;
  city: string;
  totalBilled: number;
  totalCollected: number;
  pendingBalance: number;
  invoiceCount: number;
}

export interface ClientsReportDataset {
  rows: ClientsReportRow[];
  totals: {
    clientCount: number;
    totalBilled: number;
    totalCollected: number;
    totalPending: number;
  };
  onlyWithPendingBalance: boolean;
}

export function buildClientsReportDataset(params: {
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  onlyWithPendingBalance?: boolean;
}): ClientsReportDataset {
  const { clients, issuedInvoices, onlyWithPendingBalance = false } = params;

  const allRows: ClientsReportRow[] = clients
    .filter((c) => c.kind === 'cliente')
    .map((client) => {
      let totalBilled = 0;
      let totalCollected = 0;
      let invoiceCount = 0;

      for (const inv of issuedInvoices) {
        if (!invoiceMatchesClient(inv, client)) continue;
        const docType = inv.documentType ?? 'normal';
        if (docType === 'proforma' || docType === 'albaran') continue;
        if (inv.status === 'Borrador') continue;

        const totals = getIssuedInvoiceTotals(inv);
        totalBilled = round2(totalBilled + totals.total);
        invoiceCount += 1;
        if (inv.status === 'Cobrada') {
          totalCollected = round2(totalCollected + totals.total);
        }
      }

      const pendingBalance = round2(totalBilled - totalCollected);
      const contactParts = [client.phone, client.email].filter(Boolean);
      const locationParts = [client.city, client.address].filter(Boolean);

      return {
        clientId: client.id,
        accountCode: client.accountCode?.trim() || '430',
        name: client.name,
        nif: client.nif || '—',
        contactInfo: contactParts[0] || locationParts[0] || '—',
        city: client.city || '',
        totalBilled,
        totalCollected,
        pendingBalance,
        invoiceCount,
      };
    })
    .filter((row) => (!onlyWithPendingBalance ? true : row.pendingBalance > 0.005))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

  const totalBilled = round2(allRows.reduce((s, r) => s + r.totalBilled, 0));
  const totalCollected = round2(allRows.reduce((s, r) => s + r.totalCollected, 0));
  const totalPending = round2(allRows.reduce((s, r) => s + r.pendingBalance, 0));

  return {
    rows: allRows,
    totals: {
      clientCount: allRows.length,
      totalBilled,
      totalCollected,
      totalPending,
    },
    onlyWithPendingBalance,
  };
}

export type InvoicesReportStatusFilter =
  | 'all'
  | 'Pendiente'
  | 'Cobrada'
  | 'Borrador'
  | 'rectificativa';

export interface InvoicesReportRow {
  id: string;
  number: string;
  issueDate: string;
  clientName: string;
  clientNif: string;
  documentType: IssuedInvoice['documentType'];
  status: IssuedInvoice['status'];
  taxBase: number;
  vatTotal: number;
  irpfTotal: number;
  totalAmount: number;
}

export interface InvoicesReportDataset {
  rows: InvoicesReportRow[];
  summary: {
    invoiceCount: number;
    totalBase: number;
    totalVat: number;
    totalIrpf: number;
    totalBilled: number;
    totalCollected: number;
    totalPending: number;
  };
  filters: {
    dateFrom?: string;
    dateTo?: string;
    statusFilter: InvoicesReportStatusFilter;
    clientId?: string;
    clientName?: string;
  };
}

export function buildInvoicesReportDataset(params: {
  issuedInvoices: IssuedInvoice[];
  dateFrom?: string;
  dateTo?: string;
  statusFilter?: InvoicesReportStatusFilter;
  clientId?: string;
  clients?: Contact[];
}): InvoicesReportDataset {
  const {
    issuedInvoices,
    dateFrom,
    dateTo,
    statusFilter = 'all',
    clientId,
    clients = [],
  } = params;

  const targetClient = clientId ? clients.find((c) => c.id === clientId) : undefined;

  const filtered = issuedInvoices
    .filter((inv) => {
      const docType = inv.documentType ?? 'normal';
      // Exclude non-fiscal proformas & albaranes from fiscal invoice report
      if (docType === 'proforma' || docType === 'albaran') return false;

      if (dateFrom && inv.issueDate < dateFrom) return false;
      if (dateTo && inv.issueDate > dateTo) return false;

      if (statusFilter === 'rectificativa') {
        if (docType !== 'rectificativa') return false;
      } else if (statusFilter !== 'all') {
        if (inv.status !== statusFilter) return false;
      }

      if (clientId) {
        if (targetClient) {
          if (!invoiceMatchesClient(inv, targetClient)) return false;
        } else if (inv.clientId !== clientId) {
          return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      const d = (a.issueDate || '').localeCompare(b.issueDate || '');
      if (d !== 0) return d;
      return (a.number || '').localeCompare(b.number || '');
    });

  let totalBase = 0;
  let totalVat = 0;
  let totalIrpf = 0;
  let totalBilled = 0;
  let totalCollected = 0;
  let totalPending = 0;

  const rows: InvoicesReportRow[] = filtered.map((inv) => {
    const totals = getIssuedInvoiceTotals(inv);
    totalBase = round2(totalBase + totals.baseImponible);
    totalVat = round2(totalVat + totals.ivaAmount);
    totalIrpf = round2(totalIrpf + totals.irpfAmount);
    totalBilled = round2(totalBilled + totals.total);
    if (inv.status === 'Cobrada') {
      totalCollected = round2(totalCollected + totals.total);
    } else if (inv.status === 'Pendiente') {
      totalPending = round2(totalPending + totals.total);
    }

    return {
      id: inv.id,
      number: inv.number,
      issueDate: inv.issueDate,
      clientName: inv.clientName || 'Sin cliente',
      clientNif: inv.clientNif || '—',
      documentType: inv.documentType ?? 'normal',
      status: inv.status,
      taxBase: totals.baseImponible,
      vatTotal: totals.ivaAmount,
      irpfTotal: totals.irpfAmount,
      totalAmount: totals.total,
    };
  });

  return {
    rows,
    summary: {
      invoiceCount: rows.length,
      totalBase,
      totalVat,
      totalIrpf,
      totalBilled,
      totalCollected,
      totalPending,
    },
    filters: {
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      statusFilter,
      clientId: clientId || undefined,
      clientName: targetClient?.name,
    },
  };
}

export type AccountingReportMode = 'mayor' | 'sumas_saldos';

export interface AccountingReportDataset {
  mode: AccountingReportMode;
  dateFrom?: string;
  dateTo?: string;
  selectedAccountCodes: string[];
  journalEntries: PgcJournalEntry[];
  ledgerAccounts: PgcLedgerAccount[];
  trialBalance: PgcTrialBalance;
  generalLedger: PgcGeneralLedger;
}

export function buildAccountingReportDataset(params: {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  clients?: Contact[];
  suppliers?: Contact[];
  activityFilter?: ActivityFilter;
  dateFrom?: string;
  dateTo?: string;
  mode: AccountingReportMode;
  selectedAccountCodes?: string[];
  groupByParent3?: boolean;
}): AccountingReportDataset {
  const {
    issuedInvoices,
    receivedInvoices,
    manualEntries = [],
    clients,
    suppliers,
    activityFilter = 'Todas las actividades',
    dateFrom,
    dateTo,
    mode,
    selectedAccountCodes = [],
    groupByParent3 = false,
  } = params;

  // Generate complete chronological journal entries across all dates
  const allEntries = generatePgcJournalEntries(
    issuedInvoices,
    receivedInvoices,
    activityFilter,
    clients,
    suppliers,
    manualEntries
  );

  // Filter entries by exact date range [dateFrom, dateTo]
  const periodEntries = allEntries
    .filter((entry) => {
      if (dateFrom && entry.date < dateFrom) return false;
      if (dateTo && entry.date > dateTo) return false;
      return true;
    })
    .map((entry, idx) => ({
      ...entry,
      entryNumber: idx + 1,
    }));

  const fullLedger = generateGeneralLedger(periodEntries, { groupByParent3 });

  const normalizedSelected = selectedAccountCodes
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);

  const matchesAccountSelection = (accountCode: string): boolean => {
    if (normalizedSelected.length === 0) return true;
    const codeLower = accountCode.trim().toLowerCase();
    return normalizedSelected.some((sel) => codeLower === sel || codeLower.startsWith(sel));
  };

  const ledgerAccounts = fullLedger.accounts.filter((acc) =>
    matchesAccountSelection(acc.accountCode)
  );

  // Build Trial Balance rows from the filtered accounts
  const rows: PgcTrialBalanceRow[] = ledgerAccounts.map((acc) => {
    const diff = round2(acc.totalDebit - acc.totalCredit);
    return {
      accountCode: acc.accountCode,
      accountName: acc.accountName,
      sumDebit: acc.totalDebit,
      sumCredit: acc.totalCredit,
      debitBalance: diff > 0 ? diff : 0,
      creditBalance: diff < 0 ? Math.abs(diff) : 0,
    };
  });

  const totalDebit = round2(rows.reduce((s, r) => s + r.sumDebit, 0));
  const totalCredit = round2(rows.reduce((s, r) => s + r.sumCredit, 0));
  const totalDebitBalance = round2(rows.reduce((s, r) => s + r.debitBalance, 0));
  const totalCreditBalance = round2(rows.reduce((s, r) => s + r.creditBalance, 0));

  const trialBalance: PgcTrialBalance = {
    rows,
    totalDebit,
    totalCredit,
    totalDebitBalance,
    totalCreditBalance,
    isBalanced:
      Math.abs(totalDebit - totalCredit) < 0.02 &&
      Math.abs(totalDebitBalance - totalCreditBalance) < 0.02,
  };

  return {
    mode,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    selectedAccountCodes: selectedAccountCodes.filter(Boolean),
    journalEntries: periodEntries,
    ledgerAccounts,
    trialBalance,
    generalLedger: fullLedger,
  };
}
