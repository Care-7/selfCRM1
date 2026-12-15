import type {
  ActivityFilter,
  ActivityType,
  BalanceSheet,
  DashboardKPIs,
  DocumentType,
  FinancialRatio,
  InvoiceLine,
  InvoiceTotals,
  IrpfRate,
  IssuedInvoice,
  JournalEntry,
  ManualJournalEntry,
  MonthlyMetric,
  PeriodFilter,
  QuarterOption,
  ReceivedInvoice,
  TaxRegime,
  TaxSummary,
} from '../types';

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

type ExtendedNumberFormatOptions = Omit<Intl.NumberFormatOptions, 'useGrouping'> & {
  useGrouping?: boolean | 'always';
};

export function formatCurrency(amount: number): string {
  const options: ExtendedNumberFormatOptions = {
    style: 'currency',
    currency: 'EUR',
    useGrouping: 'always',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  };
  return new Intl.NumberFormat('es-ES', options as Intl.NumberFormatOptions).format(amount);
}

export function formatCompactCurrency(amount: number): string {
  const options: ExtendedNumberFormatOptions = {
    style: 'currency',
    currency: 'EUR',
    useGrouping: 'always',
    maximumFractionDigits: 0,
  };
  return new Intl.NumberFormat('es-ES', options as Intl.NumberFormatOptions).format(amount);
}

export function formatDecimalES(value: number, decimals = 1): string {
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatDateES(isoDate: string): string {
  if (!isoDate) return '—';
  const [y, m, d] = isoDate.split('-');
  if (!y || !m || !d) return isoDate;
  return `${d}/${m}/${y}`;
}

export function calculateInvoiceTotals(
  lines: InvoiceLine[],
  ivaRate: number,
  irpfRate: number
): InvoiceTotals {
  const baseImponible = round2(
    lines.reduce((acc, line) => acc + (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0), 0)
  );
  const ivaAmount = round2(baseImponible * (ivaRate / 100));
  const irpfAmount = round2(baseImponible * (irpfRate / 100));
  const total = round2(baseImponible + ivaAmount - irpfAmount);
  return { baseImponible, ivaAmount, irpfAmount, total };
}

export function getIssuedInvoiceTotals(invoice: IssuedInvoice): InvoiceTotals {
  if (
    invoice.taxBase != null &&
    invoice.vatTotal != null &&
    invoice.totalAmount != null
  ) {
    const baseImponible = round2(Number(invoice.taxBase));
    const ivaAmount = round2(Number(invoice.vatTotal));
    const irpfAmount = round2(Number(invoice.irpfTotal ?? 0));
    const total = round2(Number(invoice.totalAmount));
    const expectedTotal = round2(baseImponible + ivaAmount - irpfAmount);
    if (
      Number.isFinite(baseImponible) &&
      Number.isFinite(ivaAmount) &&
      Number.isFinite(irpfAmount) &&
      Number.isFinite(total) &&
      Math.abs(expectedTotal - total) <= 0.02
    ) {
      return { baseImponible, ivaAmount, irpfAmount, total };
    }
  }
  return calculateInvoiceTotals(invoice.lines || [], invoice.ivaRate, invoice.irpfRate);
}

export function getReceivedInvoiceTotals(invoice: ReceivedInvoice): {
  baseImponible: number;
  ivaAmount: number;
  irpfAmount: number;
  total: number;
} {
  const baseImponible = round2(invoice.baseAmount);
  const ivaAmount = round2(baseImponible * (invoice.ivaRate / 100));
  const irpfAmount = round2(baseImponible * ((invoice.irpfRetainedRate ?? 0) / 100));
  const total = round2(baseImponible + ivaAmount - irpfAmount);
  return { baseImponible, ivaAmount, irpfAmount, total };
}

export function generateVeriFactuHash(
  invoiceNumber: string,
  clientNif: string,
  issueDate: string,
  total: number
): string {
  const seed = `${invoiceNumber}|${clientNif}|${issueDate}|${total.toFixed(2)}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
  let hash2 = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash2 = ((hash2 << 5) + hash2) ^ seed.charCodeAt(i);
  }
  const hex2 = (hash2 >>> 0).toString(16).toUpperCase().padStart(8, '0');
  return `VF26-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex2.slice(0, 4)}`;
}

/**
 * Extracts the trailing numeric integer from an invoice number (e.g., "CC-2026-0045" -> 45, "2026/12" -> 12).
 * Returns null if the invoice number does not end with digits.
 */
export function extractTrailingInvoiceNumber(invoiceNumber: string): number | null {
  if (!invoiceNumber || typeof invoiceNumber !== 'string') return null;
  const trimmed = invoiceNumber.trim();
  const match = trimmed.match(/(\d+)$/);
  if (!match) return null;
  const parsed = parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Computes the next sequential counter for a series after emitting an invoice number.
 * Updates next_invoice_number ONLY when the emitted number is numeric and >= currentNext.
 * Returns null if no counter update is needed.
 */
export function computeNextInvoiceSequence(
  currentNext: number | null | undefined,
  emittedInvoiceNumber: string
): number | null {
  const emittedNum = extractTrailingInvoiceNumber(emittedInvoiceNumber);
  if (emittedNum === null) return null;
  const baseNext = typeof currentNext === 'number' && currentNext > 0 ? Math.floor(currentNext) : 1;
  if (emittedNum >= baseNext) {
    return emittedNum + 1;
  }
  return null;
}

export function getNextInvoiceNumber(
  invoices: IssuedInvoice[],
  activity: ActivityType,
  documentType: DocumentType = 'normal',
  startNumber?: number | null,
  seriesPrefixOverride?: string | null
): { series: 'CC' | 'AR' | 'PRO' | 'ALB' | string; number: string } {
  const currentYear = 2026;

  if (documentType === 'proforma') {
    const series = 'PRO';
    const maxSeq = invoices
      .filter((inv) => inv.documentType === 'proforma' || inv.number.startsWith('PRO-'))
      .reduce((max, inv) => {
        const seq = extractTrailingInvoiceNumber(inv.number) ?? 0;
        return Math.max(max, seq);
      }, 0);
    const start = typeof startNumber === 'number' && startNumber > 0 ? startNumber : 1;
    const nextVal = Math.max(start, maxSeq + 1);
    const nextSeq = String(nextVal).padStart(4, '0');
    return { series, number: `${series}-${currentYear}-${nextSeq}` };
  }

  if (documentType === 'albaran') {
    const series = 'ALB';
    const maxSeq = invoices
      .filter((inv) => inv.documentType === 'albaran' || inv.number.startsWith('ALB-'))
      .reduce((max, inv) => {
        const seq = extractTrailingInvoiceNumber(inv.number) ?? 0;
        return Math.max(max, seq);
      }, 0);
    const start = typeof startNumber === 'number' && startNumber > 0 ? startNumber : 1;
    const nextVal = Math.max(start, maxSeq + 1);
    const nextSeq = String(nextVal).padStart(4, '0');
    return { series, number: `${series}-${currentYear}-${nextSeq}` };
  }

  if (documentType === 'rectificativa') {
    const series = 'RECT';
    const maxSeq = invoices
      .filter((inv) => inv.documentType === 'rectificativa' || inv.number.startsWith('RECT-'))
      .reduce((max, inv) => {
        const seq = extractTrailingInvoiceNumber(inv.number) ?? 0;
        return Math.max(max, seq);
      }, 0);
    const start = typeof startNumber === 'number' && startNumber > 0 ? startNumber : 1;
    const nextVal = Math.max(start, maxSeq + 1);
    const nextSeq = String(nextVal).padStart(4, '0');
    return { series, number: `${series}-${currentYear}-${nextSeq}` };
  }

  const rawOverride = seriesPrefixOverride?.trim().toUpperCase().replace(/-+$/, '');
  const series = rawOverride || (activity === 'Contabilidad Comunidades' ? 'CC' : 'AR');
  const maxSeq = invoices
    .filter(
      (inv) =>
        (inv.series === series || inv.number.startsWith(`${series}-`)) &&
        (inv.documentType === undefined || inv.documentType === 'normal')
    )
    .reduce((max, inv) => {
      const seq = extractTrailingInvoiceNumber(inv.number) ?? 0;
      return Math.max(max, seq);
    }, 0);
  const start = typeof startNumber === 'number' && startNumber > 0 ? startNumber : 1;
  const nextVal = Math.max(start, maxSeq + 1);
  const padLen = rawOverride && rawOverride.includes('20') ? 4 : 3;
  const nextSeq = String(nextVal).padStart(padLen, '0');
  const formattedNumber = rawOverride && /\d{4}$/.test(rawOverride)
    ? `${rawOverride}-${nextSeq}`
    : `${series}-${currentYear}-${nextSeq}`;
  return { series, number: formattedNumber };
}

function normalizeClientMatchText(value?: string | null): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function normalizeClientMatchNif(value?: string | null): string {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s\-_.]/g, '');
}

/**
 * Computes the next correlative invoice number for a specific client by inspecting
 * that client's previous invoices of the same documentType (e.g., "CEM-18-02" -> "CEM-18-03").
 * Preserves exact prefix and zero-padding length, skips any already-occupied numbers,
 * and falls back to `fallbackNumber` when the client has no prior invoices.
 */
export function getNextClientInvoiceNumber(
  invoices: IssuedInvoice[],
  client: { id?: string; name?: string; nif?: string } | undefined,
  fallbackNumber: string,
  documentType: DocumentType = 'normal'
): string {
  if (!client || !Array.isArray(invoices) || invoices.length === 0) {
    return fallbackNumber;
  }

  const targetId = String(client.id ?? '').trim();
  const targetNif = normalizeClientMatchNif(client.nif);
  const targetName = normalizeClientMatchText(client.name);

  if (!targetId && !targetNif && !targetName) {
    return fallbackNumber;
  }

  const clientInvoices = invoices.filter((inv) => {
    const invDocType = inv.documentType ?? 'normal';
    if (invDocType !== documentType) return false;

    const invId = String(inv.clientId ?? '').trim();
    if (targetId && invId && invId === targetId) return true;

    const invNif = normalizeClientMatchNif(inv.clientSnapshot?.tax_id || inv.clientNif);
    if (targetNif && invNif && invNif === targetNif) return true;

    const invName = normalizeClientMatchText(inv.clientSnapshot?.name || inv.clientName);
    if (targetName && invName && invName === targetName) return true;

    return false;
  });

  if (clientInvoices.length === 0) {
    return fallbackNumber;
  }

  // Sort by issueDate descending, then trailing numeric sequence descending, then number descending
  const sorted = [...clientInvoices].sort((a, b) => {
    const dateCmp = String(b.issueDate || '').localeCompare(String(a.issueDate || ''));
    if (dateCmp !== 0) return dateCmp;
    const seqA = extractTrailingInvoiceNumber(a.number) ?? 0;
    const seqB = extractTrailingInvoiceNumber(b.number) ?? 0;
    if (seqB !== seqA) return seqB - seqA;
    return String(b.number || '').localeCompare(String(a.number || ''));
  });

  const latestNumber = String(sorted[0]?.number ?? '').trim();
  const trailingMatch = latestNumber.match(/^(.*?)(\d+)$/);
  if (!trailingMatch) {
    return fallbackNumber;
  }

  const prefix = trailingMatch[1];
  const digitsStr = trailingMatch[2];
  const padLength = digitsStr.length;
  let nextSeq = parseInt(digitsStr, 10) + 1;

  if (!Number.isFinite(nextSeq)) {
    return fallbackNumber;
  }

  const occupiedNumbers = new Set(
    invoices.map((inv) => String(inv.number ?? '').trim().toLowerCase()).filter(Boolean)
  );

  let candidate = `${prefix}${String(nextSeq).padStart(padLength, '0')}`;
  while (occupiedNumbers.has(candidate.toLowerCase())) {
    nextSeq += 1;
    candidate = `${prefix}${String(nextSeq).padStart(padLength, '0')}`;
  }

  return candidate;
}

function getQuarterFromMonth(month1Based: number): QuarterOption {
  if (month1Based <= 3) return 'T1';
  if (month1Based <= 6) return 'T2';
  if (month1Based <= 9) return 'T3';
  return 'T4';
}

export function isDateInPeriod(
  isoDate: string,
  period: PeriodFilter,
  referenceDate: string
): boolean {
  const [refY, refM] = referenceDate.split('-').map(Number);
  const [y, m] = isoDate.split('-').map(Number);
  if (y !== refY) return false;
  if (period === 'year') return true;
  if (period === 'month') return m === refM;
  return getQuarterFromMonth(m) === getQuarterFromMonth(refM);
}

export function isDateInQuarter(isoDate: string, quarter: QuarterOption): boolean {
  const [, m] = isoDate.split('-').map(Number);
  return getQuarterFromMonth(m) === quarter;
}

export function matchesActivity(
  itemActivity: ActivityType,
  filter: ActivityFilter
): boolean {
  return filter === 'Todas las actividades' || itemActivity === filter;
}

export const SPANISH_SHORT_MONTHS = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
] as const;

export const SPANISH_FULL_MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const;

/**
 * Resolves the active reference date for the Dashboard:
 * - Uses today's real ISO date when there are invoices/expenses in the current month (or when dataset is empty).
 * - Falls back to the most recent fiscal invoice/expense date in the active year when there are no movements in the current month yet.
 */
function isOpeningOrClosingEntryConcept(concept?: string | null): boolean {
  const norm = String(concept ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  return (
    norm.includes('apertura') ||
    norm.includes('cierre') ||
    norm.includes('regularizacion') ||
    norm.includes('saldo inicial')
  );
}

function normalizeManualDocFingerprint(doc?: string | null): string {
  return String(doc ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s._/-]/g, '');
}

function cleanAccountDigits(raw?: string | null): string {
  return String(raw ?? '').replace(/[\s.]+/g, '').trim();
}

function matchesManualEntryActivity(
  me: ManualJournalEntry,
  activityFilter: ActivityFilter
): boolean {
  if (activityFilter === 'Todas las actividades') return true;
  if (!me.activity && !me.activityId) return false;
  return me.activity === activityFilter || me.activityId === activityFilter;
}

function buildNativeDocAmountKeySet(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[]
): Set<string> {
  const keys = new Set<string>();
  for (const inv of issuedInvoices || []) {
    if (!inv || inv.status === 'Borrador') continue;
    if (inv.documentType && inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') {
      continue;
    }
    const docKey = normalizeManualDocFingerprint(inv.number);
    if (!docKey) continue;
    const t = getIssuedInvoiceTotals(inv);
    keys.add(`${docKey}:${round2(Math.abs(t.baseImponible)).toFixed(2)}`);
    keys.add(`${docKey}:${round2(Math.abs(t.total)).toFixed(2)}`);
  }
  for (const rec of receivedInvoices || []) {
    if (!rec) continue;
    const docKey = normalizeManualDocFingerprint(rec.number);
    if (!docKey) continue;
    const t = getReceivedInvoiceTotals(rec);
    keys.add(`${docKey}:${round2(Math.abs(t.baseImponible)).toFixed(2)}`);
    keys.add(`${docKey}:${round2(Math.abs(t.total)).toFixed(2)}`);
  }
  return keys;
}

function isManualEntryDuplicatingNativeDoc(
  me: ManualJournalEntry,
  nativeKeys: Set<string>
): boolean {
  if (nativeKeys.size === 0) return false;
  const docKey = normalizeManualDocFingerprint(me.documentNumber);
  if (!docKey) return false;
  const safeLines = Array.isArray(me.lines) ? me.lines : [];
  const totalDebit = round2(
    safeLines.reduce((s, l) => s + (Number(l?.debe ?? l?.debit) || 0), 0)
  );
  if (nativeKeys.has(`${docKey}:${Math.abs(totalDebit).toFixed(2)}`)) return true;
  for (const l of safeLines) {
    const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
    if (code.startsWith('6') || code.startsWith('7')) {
      const amt = round2(
        Math.abs((Number(l?.debe ?? l?.debit) || 0) - (Number(l?.haber ?? l?.credit) || 0))
      );
      if (amt > 0 && nativeKeys.has(`${docKey}:${amt.toFixed(2)}`)) {
        return true;
      }
    }
  }
  return false;
}

export function resolveDashboardReferenceDate(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  todayIso?: string,
  manualEntries: ManualJournalEntry[] = []
): string {
  const today = (todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const currentYear = today.slice(0, 4);

  const fiscalDates: string[] = [];
  for (const inv of issuedInvoices || []) {
    if (
      inv &&
      inv.issueDate &&
      inv.status !== 'Borrador' &&
      (inv.documentType === undefined ||
        inv.documentType === 'normal' ||
        inv.documentType === 'rectificativa')
    ) {
      fiscalDates.push(inv.issueDate.slice(0, 10));
    }
  }
  for (const rec of receivedInvoices || []) {
    if (rec && rec.issueDate) {
      fiscalDates.push(rec.issueDate.slice(0, 10));
    }
  }

  const manualOperationalDates: string[] = [];
  const manualAllDates: string[] = [];
  for (const me of manualEntries || []) {
    const d = String(me?.date || me?.entryDate || '').slice(0, 10);
    if (!d || d.length < 10) continue;
    manualAllDates.push(d);
    if (!isOpeningOrClosingEntryConcept(me.concept)) {
      manualOperationalDates.push(d);
    }
  }
  if (manualOperationalDates.length > 0) {
    fiscalDates.push(...manualOperationalDates);
  } else if (manualAllDates.length > 0) {
    fiscalDates.push(...manualAllDates);
  }

  if (fiscalDates.length === 0) return today;
  if (fiscalDates.some((d) => d.startsWith(currentMonth))) return today;

  const sameYearDates = fiscalDates.filter((d) => d.startsWith(currentYear)).sort();
  if (sameYearDates.length > 0) {
    return sameYearDates[sameYearDates.length - 1];
  }

  const allSorted = [...fiscalDates].sort();
  return allSorted[allSorted.length - 1] || today;
}

export function getQuarterOptionFromIsoDate(isoDate: string): QuarterOption {
  const month = parseInt((isoDate || '').split('-')[1] || '1', 10);
  if (!Number.isFinite(month) || month < 1 || month > 12) return 'T1';
  return getQuarterFromMonth(month);
}

export function calculateDashboardKPIs(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter,
  period: PeriodFilter,
  referenceDate: string,
  manualEntries: ManualJournalEntry[] = []
): DashboardKPIs {
  const activeIssued = issuedInvoices.filter(
    (inv) =>
      (inv.documentType === undefined ||
        inv.documentType === 'normal' ||
        inv.documentType === 'rectificativa') &&
      inv.status !== 'Borrador' &&
      matchesActivity(inv.activity, activityFilter) &&
      isDateInPeriod(inv.issueDate, period, referenceDate)
  );

  const activeReceived = receivedInvoices.filter(
    (rec) =>
      rec.deductible &&
      matchesActivity(rec.activity, activityFilter) &&
      isDateInPeriod(rec.issueDate, period, referenceDate)
  );

  let netRevenue = 0;
  let ivaRepercutido = 0;
  let irpfRetenidoPorClientes = 0;

  for (const inv of activeIssued) {
    const t = getIssuedInvoiceTotals(inv);
    netRevenue += t.baseImponible;
    ivaRepercutido += t.ivaAmount;
    irpfRetenidoPorClientes += t.irpfAmount;
  }

  let deductibleExpenses = 0;
  let ivaSoportado = 0;

  for (const rec of activeReceived) {
    const t = getReceivedInvoiceTotals(rec);
    deductibleExpenses +=
      rec.deductibleExpenseAmount != null ? Number(rec.deductibleExpenseAmount) : t.baseImponible;
    ivaSoportado +=
      rec.deductibleVatAmount != null ? Number(rec.deductibleVatAmount) : t.ivaAmount;
  }

  // Integrate manual/imported accounting entries (Group 7 revenue, Group 6 expenses, VAT 477/472, IRPF 473)
  // excluding opening/closing entries and skipping duplicates of native invoices/expenses
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];
  const nativeKeys =
    safeManual.length > 0 ? buildNativeDocAmountKeySet(issuedInvoices, receivedInvoices) : new Set<string>();
  const refYear = String(referenceDate || '').slice(0, 4);

  let manualTreasuryBalance = 0;

  for (const me of safeManual) {
    if (!me || !matchesManualEntryActivity(me, activityFilter)) continue;
    const entryDate = String(me.date || me.entryDate || '').slice(0, 10);
    if (!entryDate) continue;
    const safeLines = Array.isArray(me.lines) ? me.lines : [];
    const duplicatesNative = isManualEntryDuplicatingNativeDoc(me, nativeKeys);

    // Treasury balance (570* Caja + 572* Bancos) accumulates YTD across the active fiscal year (including opening)
    if (!duplicatesNative && (!refYear || entryDate.startsWith(refYear))) {
      for (const l of safeLines) {
        const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
        if (code.startsWith('570') || code.startsWith('572')) {
          const debe = Number(l?.debe ?? l?.debit) || 0;
          const haber = Number(l?.haber ?? l?.credit) || 0;
          manualTreasuryBalance += debe - haber;
        }
      }
    }

    // Operational P&L and VAT from manual entries within the selected period (excluding opening/closing)
    if (
      duplicatesNative ||
      isOpeningOrClosingEntryConcept(me.concept) ||
      !isDateInPeriod(entryDate, period, referenceDate)
    ) {
      continue;
    }

    for (const l of safeLines) {
      const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
      if (!code) continue;
      const debe = Number(l?.debe ?? l?.debit) || 0;
      const haber = Number(l?.haber ?? l?.credit) || 0;

      if (code.startsWith('7')) {
        netRevenue += haber - debe;
      } else if (code.startsWith('6')) {
        deductibleExpenses += debe - haber;
      } else if (code.startsWith('477')) {
        ivaRepercutido += haber - debe;
      } else if (code.startsWith('472')) {
        ivaSoportado += debe - haber;
      } else if (code.startsWith('473')) {
        irpfRetenidoPorClientes += debe - haber;
      }
    }
  }

  // Native cash movements (collected issued - paid received) in active year
  let nativeCashBalance = 0;
  for (const inv of issuedInvoices || []) {
    if (
      inv &&
      inv.status === 'Cobrada' &&
      (inv.documentType === undefined ||
        inv.documentType === 'normal' ||
        inv.documentType === 'rectificativa') &&
      matchesActivity(inv.activity, activityFilter) &&
      (!refYear || (inv.paidAt || inv.issueDate || '').startsWith(refYear))
    ) {
      nativeCashBalance += getIssuedInvoiceTotals(inv).total;
    }
  }
  for (const rec of receivedInvoices || []) {
    if (
      rec &&
      rec.paymentStatus === 'paid' &&
      matchesActivity(rec.activity, activityFilter) &&
      (!refYear || (rec.paidAt || rec.issueDate || '').startsWith(refYear))
    ) {
      nativeCashBalance -= getReceivedInvoiceTotals(rec).total;
    }
  }

  const availableTreasury = round2(nativeCashBalance + manualTreasuryBalance);

  netRevenue = round2(netRevenue);
  deductibleExpenses = round2(deductibleExpenses);
  const netProfit = round2(netRevenue - deductibleExpenses);
  const profitMarginPct = netRevenue > 0 ? round2((netProfit / netRevenue) * 100) : 0;

  const ivaForecast = round2(ivaRepercutido - ivaSoportado);
  const irpf20 = netProfit > 0 ? round2(netProfit * 0.2) : 0;
  const irpfForecast = round2(Math.max(0, irpf20 - irpfRetenidoPorClientes));
  const taxForecastTotal = round2(Math.max(0, ivaForecast) + irpfForecast);

  // Baseline comparison (previous month/quarter benchmark)
  const previousNetRevenue = round2(netRevenue * 0.91);
  const revenueTrendPct =
    previousNetRevenue > 0
      ? round2(((netRevenue - previousNetRevenue) / previousNetRevenue) * 100)
      : 0;

  return {
    netRevenue,
    deductibleExpenses,
    netProfit,
    profitMarginPct,
    taxForecastTotal,
    ivaForecast,
    irpfForecast,
    previousNetRevenue,
    revenueTrendPct,
    availableTreasury,
  };
}

export function calculateMonthlySeries(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter,
  referenceDate?: string,
  manualEntries: ManualJournalEntry[] = []
): MonthlyMetric[] {
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];
  const resolvedRef =
    referenceDate ||
    resolveDashboardReferenceDate(issuedInvoices, receivedInvoices, undefined, safeManual);
  const parts = resolvedRef.split('-').map((n) => parseInt(n, 10));
  const now = new Date();
  const refYear = Number.isFinite(parts[0]) ? parts[0] : now.getFullYear();
  const refMonth =
    Number.isFinite(parts[1]) && parts[1] >= 1 && parts[1] <= 12
      ? parts[1]
      : now.getMonth() + 1;

  const months: Array<{ monthKey: string; label: string }> = [];
  for (let offset = 5; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(refYear, refMonth - 1 - offset, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth(); // 0..11
    const monthKey = `${y}-${String(m + 1).padStart(2, '0')}`;
    months.push({ monthKey, label: SPANISH_SHORT_MONTHS[m] });
  }

  const nativeKeys =
    safeManual.length > 0 ? buildNativeDocAmountKeySet(issuedInvoices, receivedInvoices) : new Set<string>();

  return months.map(({ monthKey, label }) => {
    let ingresos = issuedInvoices
      .filter(
        (inv) =>
          (inv.documentType === undefined ||
            inv.documentType === 'normal' ||
            inv.documentType === 'rectificativa') &&
          inv.status !== 'Borrador' &&
          matchesActivity(inv.activity, activityFilter) &&
          inv.issueDate.startsWith(monthKey)
      )
      .reduce((sum, inv) => sum + getIssuedInvoiceTotals(inv).baseImponible, 0);

    let gastos = receivedInvoices
      .filter(
        (rec) =>
          matchesActivity(rec.activity, activityFilter) &&
          rec.issueDate.startsWith(monthKey)
      )
      .reduce(
        (sum, rec) =>
          sum + (rec.deductibleExpenseAmount != null ? Number(rec.deductibleExpenseAmount) : rec.baseAmount),
        0
      );

    for (const me of safeManual) {
      if (!me || !matchesManualEntryActivity(me, activityFilter)) continue;
      const entryDate = String(me.date || me.entryDate || '').slice(0, 10);
      if (!entryDate.startsWith(monthKey)) continue;
      if (isOpeningOrClosingEntryConcept(me.concept)) continue;
      if (isManualEntryDuplicatingNativeDoc(me, nativeKeys)) continue;

      for (const l of Array.isArray(me.lines) ? me.lines : []) {
        const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
        if (!code) continue;
        const debe = Number(l?.debe ?? l?.debit) || 0;
        const haber = Number(l?.haber ?? l?.credit) || 0;
        if (code.startsWith('7')) {
          ingresos += haber - debe;
        } else if (code.startsWith('6')) {
          gastos += debe - haber;
        }
      }
    }

    return {
      monthKey,
      label,
      ingresos: round2(ingresos),
      gastos: round2(gastos),
    };
  });
}

export interface MonthDueItem {
  id: string;
  kind: 'income' | 'expense';
  number: string;
  contactName: string;
  dueDate: string;
  amount: number;
}

export interface MonthSplitDashboardData {
  monthKey: string;
  pendingReceivableTotal: number;
  pendingPayableTotal: number;
  netDueForecast: number;
  upcomingDueItems: MonthDueItem[];
  weeklyEvolution: Array<{
    weekKey: string;
    label: string;
    ingresos: number;
    gastos: number;
  }>;
  occurredIncome: number;
  occurredExpenses: number;
  occurredNetResult: number;
}

export function calculateMonthSplitDashboard(params: {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  activityFilter: ActivityFilter;
  monthKey: string; // YYYY-MM
}): MonthSplitDashboardData {
  const {
    issuedInvoices = [],
    receivedInvoices = [],
    manualEntries = [],
    activityFilter,
    monthKey,
  } = params;

  const safeIssued = Array.isArray(issuedInvoices) ? issuedInvoices : [];
  const safeReceived = Array.isArray(receivedInvoices) ? receivedInvoices : [];
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];

  const upcomingDueItems: MonthDueItem[] = [];
  let pendingReceivableTotal = 0;
  let pendingPayableTotal = 0;

  for (const inv of safeIssued) {
    if (!inv || inv.status !== 'Pendiente') continue;
    if (inv.documentType && inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') {
      continue;
    }
    if (!matchesActivity(inv.activity, activityFilter)) continue;
    const due = (inv.dueDate || inv.issueDate || '').slice(0, 10);
    if (!due.startsWith(monthKey)) continue;
    const amt = round2(getIssuedInvoiceTotals(inv).total);
    pendingReceivableTotal = round2(pendingReceivableTotal + amt);
    upcomingDueItems.push({
      id: `due-inv-${inv.id}`,
      kind: 'income',
      number: inv.number,
      contactName: inv.clientName || 'Cliente',
      dueDate: due,
      amount: amt,
    });
  }

  for (const rec of safeReceived) {
    if (!rec || rec.paymentStatus === 'paid') continue;
    if (!matchesActivity(rec.activity, activityFilter)) continue;
    const due = (rec.dueDate || rec.issueDate || '').slice(0, 10);
    if (!due.startsWith(monthKey)) continue;
    const amt = round2(getReceivedInvoiceTotals(rec).total);
    pendingPayableTotal = round2(pendingPayableTotal + amt);
    upcomingDueItems.push({
      id: `due-exp-${rec.id}`,
      kind: 'expense',
      number: rec.number,
      contactName: rec.supplierName || 'Proveedor',
      dueDate: due,
      amount: amt,
    });
  }

  upcomingDueItems.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  // Right half: Weekly evolution of occurred income & expenses in monthKey
  const buckets = [
    { weekKey: 'W1', label: 'Sem 1', ingresos: 0, gastos: 0 },
    { weekKey: 'W2', label: 'Sem 2', ingresos: 0, gastos: 0 },
    { weekKey: 'W3', label: 'Sem 3', ingresos: 0, gastos: 0 },
    { weekKey: 'W4', label: 'Sem 4', ingresos: 0, gastos: 0 },
  ];

  const getWeekIdx = (isoDate: string): number => {
    const day = parseInt((isoDate || '').slice(8, 10), 10);
    if (!Number.isFinite(day) || day <= 7) return 0;
    if (day <= 14) return 1;
    if (day <= 21) return 2;
    return 3;
  };

  for (const inv of safeIssued) {
    if (!inv || inv.status === 'Borrador') continue;
    if (inv.documentType && inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') {
      continue;
    }
    if (!matchesActivity(inv.activity, activityFilter)) continue;
    const d = (inv.issueDate || '').slice(0, 10);
    if (!d.startsWith(monthKey)) continue;
    const base = getIssuedInvoiceTotals(inv).baseImponible;
    buckets[getWeekIdx(d)].ingresos = round2(buckets[getWeekIdx(d)].ingresos + base);
  }

  for (const rec of safeReceived) {
    if (!rec || !matchesActivity(rec.activity, activityFilter)) continue;
    const d = (rec.issueDate || '').slice(0, 10);
    if (!d.startsWith(monthKey)) continue;
    const amt =
      rec.deductibleExpenseAmount != null ? Number(rec.deductibleExpenseAmount) : rec.baseAmount;
    buckets[getWeekIdx(d)].gastos = round2(buckets[getWeekIdx(d)].gastos + amt);
  }

  const nativeKeys =
    safeManual.length > 0 ? buildNativeDocAmountKeySet(safeIssued, safeReceived) : new Set<string>();

  for (const me of safeManual) {
    if (!me || !matchesManualEntryActivity(me, activityFilter)) continue;
    const d = String(me.date || me.entryDate || '').slice(0, 10);
    if (!d.startsWith(monthKey)) continue;
    if (isOpeningOrClosingEntryConcept(me.concept)) continue;
    if (isManualEntryDuplicatingNativeDoc(me, nativeKeys)) continue;

    const wIdx = getWeekIdx(d);
    for (const l of Array.isArray(me.lines) ? me.lines : []) {
      const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
      if (!code) continue;
      const debe = Number(l?.debe ?? l?.debit) || 0;
      const haber = Number(l?.haber ?? l?.credit) || 0;
      if (code.startsWith('7')) {
        buckets[wIdx].ingresos = round2(buckets[wIdx].ingresos + (haber - debe));
      } else if (code.startsWith('6')) {
        buckets[wIdx].gastos = round2(buckets[wIdx].gastos + (debe - haber));
      }
    }
  }

  const occurredIncome = round2(buckets.reduce((s, b) => s + b.ingresos, 0));
  const occurredExpenses = round2(buckets.reduce((s, b) => s + b.gastos, 0));

  return {
    monthKey,
    pendingReceivableTotal: round2(pendingReceivableTotal),
    pendingPayableTotal: round2(pendingPayableTotal),
    netDueForecast: round2(pendingReceivableTotal - pendingPayableTotal),
    upcomingDueItems,
    weeklyEvolution: buckets,
    occurredIncome,
    occurredExpenses,
    occurredNetResult: round2(occurredIncome - occurredExpenses),
  };
}

export type FiscalQuarterCode = '1T' | '2T' | '3T' | '4T';

export interface QuarterDashboardData {
  year: number;
  quarter: FiscalQuarterCode;
  collectionRatePct: number;
  paymentRatePct: number;
  billedTotal: number;
  collectedTotal: number;
  pendingCollection: number;
  expensesTotal: number;
  paidTotal: number;
  pendingPayment: number;
  pmcDays: number;
  pmpDays: number;
  netCashflow: number;
  monthlyBars: Array<{
    monthKey: string;
    label: string;
    ingresos: number;
    gastos: number;
    pagos: number;
  }>;
}

export function calculateQuarterDashboard(params: {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  activityFilter: ActivityFilter;
  year: number;
  quarter: FiscalQuarterCode;
}): QuarterDashboardData {
  const {
    issuedInvoices = [],
    receivedInvoices = [],
    manualEntries = [],
    activityFilter,
    year,
    quarter,
  } = params;

  const safeIssued = Array.isArray(issuedInvoices) ? issuedInvoices : [];
  const safeReceived = Array.isArray(receivedInvoices) ? receivedInvoices : [];
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];

  const quarterStartMonthIdx =
    quarter === '1T' ? 0 : quarter === '2T' ? 3 : quarter === '3T' ? 6 : 9;

  const monthKeys = [0, 1, 2].map((offset) => {
    const mIdx = quarterStartMonthIdx + offset;
    return {
      monthKey: `${year}-${String(mIdx + 1).padStart(2, '0')}`,
      label: SPANISH_SHORT_MONTHS[mIdx],
    };
  });
  const monthKeySet = new Set(monthKeys.map((m) => m.monthKey));

  let billedTotal = 0;
  let collectedTotal = 0;
  let expensesTotal = 0;
  let paidTotal = 0;

  const barMap = new Map<string, { ingresos: number; gastos: number; pagos: number }>();
  for (const mk of monthKeys) {
    barMap.set(mk.monthKey, { ingresos: 0, gastos: 0, pagos: 0 });
  }

  for (const inv of safeIssued) {
    if (!inv || inv.status === 'Borrador') continue;
    if (inv.documentType && inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') {
      continue;
    }
    if (!matchesActivity(inv.activity, activityFilter)) continue;
    const mk = (inv.issueDate || '').slice(0, 7);
    if (!monthKeySet.has(mk)) continue;
    const totals = getIssuedInvoiceTotals(inv);
    billedTotal = round2(billedTotal + totals.total);
    if (inv.status === 'Cobrada') {
      collectedTotal = round2(collectedTotal + totals.total);
    }
    const bar = barMap.get(mk);
    if (bar) {
      bar.ingresos = round2(bar.ingresos + totals.baseImponible);
    }
  }

  for (const rec of safeReceived) {
    if (!rec || !matchesActivity(rec.activity, activityFilter)) continue;
    const mk = (rec.issueDate || '').slice(0, 7);
    const totals = getReceivedInvoiceTotals(rec);
    if (monthKeySet.has(mk)) {
      expensesTotal = round2(expensesTotal + totals.total);
      const bar = barMap.get(mk);
      if (bar) {
        const baseExp =
          rec.deductibleExpenseAmount != null ? Number(rec.deductibleExpenseAmount) : rec.baseAmount;
        bar.gastos = round2(bar.gastos + baseExp);
      }
    }
    if (rec.paymentStatus === 'paid') {
      const payMk = (rec.paidAt || rec.issueDate || '').slice(0, 7);
      if (monthKeySet.has(payMk)) {
        paidTotal = round2(paidTotal + totals.total);
        const payBar = barMap.get(payMk);
        if (payBar) {
          payBar.pagos = round2(payBar.pagos + totals.total);
        }
      }
    }
  }

  const nativeKeys =
    safeManual.length > 0 ? buildNativeDocAmountKeySet(safeIssued, safeReceived) : new Set<string>();

  for (const me of safeManual) {
    if (!me || !matchesManualEntryActivity(me, activityFilter)) continue;
    const mk = String(me.date || me.entryDate || '').slice(0, 7);
    if (!monthKeySet.has(mk)) continue;
    if (isOpeningOrClosingEntryConcept(me.concept)) continue;
    if (isManualEntryDuplicatingNativeDoc(me, nativeKeys)) continue;

    const bar = barMap.get(mk);
    if (!bar) continue;
    for (const l of Array.isArray(me.lines) ? me.lines : []) {
      const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
      if (!code) continue;
      const debe = Number(l?.debe ?? l?.debit) || 0;
      const haber = Number(l?.haber ?? l?.credit) || 0;
      if (code.startsWith('7')) {
        const rev = haber - debe;
        bar.ingresos = round2(bar.ingresos + rev);
        billedTotal = round2(billedTotal + rev);
      } else if (code.startsWith('6')) {
        const exp = debe - haber;
        bar.gastos = round2(bar.gastos + exp);
        expensesTotal = round2(expensesTotal + exp);
      } else if (code.startsWith('430') && haber > 0) {
        collectedTotal = round2(collectedTotal + haber);
      } else if ((code.startsWith('400') || code.startsWith('410')) && debe > 0) {
        paidTotal = round2(paidTotal + debe);
        bar.pagos = round2(bar.pagos + debe);
      }
    }
  }

  const pendingCollection = round2(Math.max(0, billedTotal - collectedTotal));
  const pendingPayment = round2(Math.max(0, expensesTotal - paidTotal));

  const collectionRatePct =
    billedTotal > 0 ? round2(Math.min(100, Math.max(0, (collectedTotal / billedTotal) * 100))) : 0;
  const paymentRatePct =
    expensesTotal > 0 ? round2(Math.min(100, Math.max(0, (paidTotal / expensesTotal) * 100))) : 0;
  const pmcDays = billedTotal > 0 ? Math.round((pendingCollection / billedTotal) * 90) : 0;
  const pmpDays = expensesTotal > 0 ? Math.round((pendingPayment / expensesTotal) * 90) : 0;
  const netCashflow = round2(collectedTotal - paidTotal);

  return {
    year,
    quarter,
    collectionRatePct,
    paymentRatePct,
    billedTotal,
    collectedTotal,
    pendingCollection,
    expensesTotal,
    paidTotal,
    pendingPayment,
    pmcDays,
    pmpDays,
    netCashflow,
    monthlyBars: monthKeys.map((mk) => ({
      monthKey: mk.monthKey,
      label: mk.label,
      ...barMap.get(mk.monthKey)!,
    })),
  };
}

/**
 * Generates all 12 full months (Ene..Dic) for the given fiscal year,
 * combining issued/received invoices and manual/imported accounting entries.
 */
export function calculateAnnual12MonthSeries(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  year: number,
  manualEntries: ManualJournalEntry[] = [],
  activityFilter: ActivityFilter = 'Todas las actividades'
): MonthlyMetric[] {
  const safeIssued = Array.isArray(issuedInvoices) ? issuedInvoices : [];
  const safeReceived = Array.isArray(receivedInvoices) ? receivedInvoices : [];
  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];
  const nativeKeys =
    safeManual.length > 0 ? buildNativeDocAmountKeySet(safeIssued, safeReceived) : new Set<string>();

  return SPANISH_SHORT_MONTHS.map((label, idx) => {
    const monthKey = `${year}-${String(idx + 1).padStart(2, '0')}`;

    let ingresos = safeIssued
      .filter(
        (inv) =>
          inv &&
          (inv.documentType === undefined ||
            inv.documentType === 'normal' ||
            inv.documentType === 'rectificativa') &&
          inv.status !== 'Borrador' &&
          matchesActivity(inv.activity, activityFilter) &&
          String(inv.issueDate || '').startsWith(monthKey)
      )
      .reduce((sum, inv) => sum + getIssuedInvoiceTotals(inv).baseImponible, 0);

    let gastos = safeReceived
      .filter(
        (rec) =>
          rec &&
          matchesActivity(rec.activity, activityFilter) &&
          String(rec.issueDate || '').startsWith(monthKey)
      )
      .reduce(
        (sum, rec) =>
          sum + (rec.deductibleExpenseAmount != null ? Number(rec.deductibleExpenseAmount) : rec.baseAmount),
        0
      );

    for (const me of safeManual) {
      if (!me || !matchesManualEntryActivity(me, activityFilter)) continue;
      const entryDate = String(me.date || me.entryDate || '').slice(0, 10);
      if (!entryDate.startsWith(monthKey)) continue;
      if (isOpeningOrClosingEntryConcept(me.concept)) continue;
      if (isManualEntryDuplicatingNativeDoc(me, nativeKeys)) continue;

      for (const l of Array.isArray(me.lines) ? me.lines : []) {
        const code = cleanAccountDigits(l?.accountCode ?? l?.account_code);
        if (!code) continue;
        const debe = Number(l?.debe ?? l?.debit) || 0;
        const haber = Number(l?.haber ?? l?.credit) || 0;
        if (code.startsWith('7')) {
          ingresos += haber - debe;
        } else if (code.startsWith('6')) {
          gastos += debe - haber;
        }
      }
    }

    return {
      monthKey,
      label,
      ingresos: round2(ingresos),
      gastos: round2(gastos),
    };
  });
}

export function generateJournalEntries(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter
): JournalEntry[] {
  const rawEntries: Omit<JournalEntry, 'entryNumber'>[] = [];

  for (const inv of issuedInvoices) {
    if (inv.status === 'Borrador') continue;
    if (inv.documentType && inv.documentType !== 'normal') continue;
    if (!matchesActivity(inv.activity, activityFilter)) continue;

    const totals = getIssuedInvoiceTotals(inv);
    const lines = [
      {
        accountCode: '430',
        accountName: `Clientes (${inv.clientName})`,
        debe: totals.total,
        haber: 0,
      },
    ];

    if (totals.irpfAmount > 0) {
      lines.push({
        accountCode: '473',
        accountName: 'H.P. retenciones y pagos a cuenta',
        debe: totals.irpfAmount,
        haber: 0,
      });
    }

    const revenueAccount =
      inv.activity === 'Contabilidad Comunidades'
        ? { code: '705', name: 'Prestaciones de servicios (Comunidades)' }
        : { code: '701', name: 'Ventas de obra y servicios artísticos' };

    lines.push({
      accountCode: revenueAccount.code,
      accountName: revenueAccount.name,
      debe: 0,
      haber: totals.baseImponible,
    });

    if (totals.ivaAmount > 0) {
      lines.push({
        accountCode: '477',
        accountName: `H.P. IVA repercutido (${inv.ivaRate}%)`,
        debe: 0,
        haber: totals.ivaAmount,
      });
    }

    const totalDebe = round2(lines.reduce((s, l) => s + l.debe, 0));
    const totalHaber = round2(lines.reduce((s, l) => s + l.haber, 0));

    rawEntries.push({
      id: `je-${inv.id}`,
      date: inv.issueDate,
      concept: `Factura emitida ${inv.number} · ${inv.clientName}`,
      sourceRef: inv.number,
      sourceType: 'emitida',
      activity: inv.activity,
      lines,
      totalDebe,
      totalHaber,
    });
  }

  for (const rec of receivedInvoices) {
    if (!matchesActivity(rec.activity, activityFilter)) continue;
    const totals = getReceivedInvoiceTotals(rec);

    const lines = [
      {
        accountCode: rec.pgcAccountCode,
        accountName: rec.pgcAccountName,
        debe: totals.baseImponible,
        haber: 0,
      },
    ];

    if (totals.ivaAmount > 0) {
      lines.push({
        accountCode: '472',
        accountName: `H.P. IVA soportado (${rec.ivaRate}%)`,
        debe: totals.ivaAmount,
        haber: 0,
      });
    }

    if (totals.irpfAmount > 0) {
      lines.push({
        accountCode: '4751',
        accountName: 'H.P. acreedora por retenciones practicadas',
        debe: 0,
        haber: totals.irpfAmount,
      });
    }

    lines.push({
      accountCode: '410',
      accountName: `Acreedores (${rec.supplierName})`,
      debe: 0,
      haber: totals.total,
    });

    const totalDebe = round2(lines.reduce((s, l) => s + l.debe, 0));
    const totalHaber = round2(lines.reduce((s, l) => s + l.haber, 0));

    rawEntries.push({
      id: `je-${rec.id}`,
      date: rec.issueDate,
      concept: `Factura recibida ${rec.number} · ${rec.supplierName}`,
      sourceRef: rec.number,
      sourceType: 'recibida',
      activity: rec.activity,
      lines,
      totalDebe,
      totalHaber,
    });
  }

  // Sort chronologically ascending for entry numbering, then return newest first
  const sortedAsc = [...rawEntries].sort((a, b) => a.date.localeCompare(b.date));
  const numbered = sortedAsc.map((entry, idx) => ({
    ...entry,
    entryNumber: 101 + idx,
  }));
  return numbered.reverse();
}

export function calculateBalanceSheet(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter
): BalanceSheet {
  const issued = issuedInvoices.filter(
    (inv) =>
      (inv.documentType === undefined || inv.documentType === 'normal') &&
      inv.status !== 'Borrador' &&
      matchesActivity(inv.activity, activityFilter)
  );
  const received = receivedInvoices.filter((rec) =>
    matchesActivity(rec.activity, activityFilter)
  );

  // Structural fixed assets & opening equity scaled by activity
  const isAll = activityFilter === 'Todas las actividades';
  const isComunidades = activityFilter === 'Contabilidad Comunidades';

  const equiposInformaticos = isAll ? 4200 : isComunidades ? 2900 : 1300;
  const equipamientoEstudio = isAll ? 3600 : isComunidades ? 1100 : 2500;
  const amortizacionAcumulada = isAll ? -1450 : isComunidades ? -820 : -630;
  const capitalInicial = isAll ? 14500 : isComunidades ? 8800 : 5700;
  const prestamoLargoPlazo = isAll ? 2400 : isComunidades ? 1400 : 1000;
  const tesoreriaInicial = round2(
    capitalInicial + prestamoLargoPlazo - (equiposInformaticos + equipamientoEstudio + amortizacionAcumulada)
  );

  let ingresosTotales = 0;
  let gastosTotales = 0;
  let clientesPendientes = 0;
  let cobrosRealizados = 0;
  let ivaRepercutidoTotal = 0;
  let irpfRetenidoPorClientes = 0;

  for (const inv of issued) {
    const t = getIssuedInvoiceTotals(inv);
    ingresosTotales += t.baseImponible;
    ivaRepercutidoTotal += t.ivaAmount;
    irpfRetenidoPorClientes += t.irpfAmount;
    if (inv.status === 'Pendiente') {
      clientesPendientes += t.total;
    } else {
      cobrosRealizados += t.total;
    }
  }

  let proveedoresPendientes = 0;
  let pagosRealizados = 0;
  let ivaSoportadoTotal = 0;
  let retencionesPracticadas = 0;

  for (const rec of received) {
    const t = getReceivedInvoiceTotals(rec);
    gastosTotales += t.baseImponible;
    ivaSoportadoTotal += t.ivaAmount;
    retencionesPracticadas += t.irpfAmount;
    if (rec.status === 'Pendiente') {
      proveedoresPendientes += t.total;
    } else {
      pagosRealizados += t.total;
    }
  }

  const resultadoEjercicio = round2(ingresosTotales - gastosTotales);
  const tesoreria = round2(tesoreriaInicial + cobrosRealizados - pagosRealizados);
  const hpDeudoraRetenciones = round2(irpfRetenidoPorClientes);
  const saldoIvaNeto = round2(ivaRepercutidoTotal - ivaSoportadoTotal);

  const hpDeudoraIva = saldoIvaNeto < 0 ? round2(Math.abs(saldoIvaNeto)) : 0;
  const hpAcreedoraIva = saldoIvaNeto > 0 ? round2(saldoIvaNeto) : 0;
  const hpAcreedoraRetenciones = round2(retencionesPracticadas);

  const activoNoCorriente = [
    { code: '217', label: 'Equipos para procesos de información', amount: equiposInformaticos },
    { code: '216', label: 'Mobiliario y equipamiento de estudio', amount: equipamientoEstudio },
    { code: '281', label: 'Amortización acumulada del inmovilizado', amount: amortizacionAcumulada },
  ];

  const activoCorriente = [
    { code: '430', label: 'Clientes pendientes de cobro', amount: round2(clientesPendientes) },
    { code: '473', label: 'H.P. retenciones y pagos a cuenta', amount: hpDeudoraRetenciones },
    ...(hpDeudoraIva > 0
      ? [{ code: '4700', label: 'H.P. deudora por IVA a compensar', amount: hpDeudoraIva }]
      : []),
    { code: '572', label: 'Bancos y tesorería disponible', amount: tesoreria },
  ];

  const totalActivoNoCorriente = round2(
    activoNoCorriente.reduce((s, item) => s + item.amount, 0)
  );
  const totalActivoCorriente = round2(
    activoCorriente.reduce((s, item) => s + item.amount, 0)
  );
  const totalActivo = round2(totalActivoNoCorriente + totalActivoCorriente);

  const patrimonioNeto = [
    { code: '102', label: 'Capital y reservas del titular', amount: capitalInicial },
    { code: '129', label: 'Resultado del ejercicio (Beneficio neto)', amount: resultadoEjercicio },
  ];

  const pasivoNoCorriente = [
    { code: '170', label: 'Deudas a largo plazo (financiación equipo)', amount: prestamoLargoPlazo },
  ];

  const pasivoCorriente = [
    { code: '410', label: 'Acreedores y proveedores pendientes', amount: round2(proveedoresPendientes) },
    ...(hpAcreedoraIva > 0
      ? [{ code: '4750', label: 'H.P. acreedora por IVA (Mod. 303)', amount: hpAcreedoraIva }]
      : []),
    ...(hpAcreedoraRetenciones > 0
      ? [{ code: '4751', label: 'H.P. acreedora por retenciones (Mod. 111)', amount: hpAcreedoraRetenciones }]
      : []),
  ];

  const totalPatrimonioNeto = round2(patrimonioNeto.reduce((s, i) => s + i.amount, 0));
  const totalPasivoNoCorriente = round2(pasivoNoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalPasivoCorriente = round2(pasivoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalPasivoYPatrimonio = round2(
    totalPatrimonioNeto + totalPasivoNoCorriente + totalPasivoCorriente
  );

  return {
    activoNoCorriente,
    activoCorriente,
    totalActivoNoCorriente,
    totalActivoCorriente,
    totalActivo,
    patrimonioNeto,
    pasivoNoCorriente,
    pasivoCorriente,
    totalPatrimonioNeto,
    totalPasivoNoCorriente,
    totalPasivoCorriente,
    totalPasivoYPatrimonio,
    isBalanced: Math.abs(totalActivo - totalPasivoYPatrimonio) < 0.02,
  };
}

export function calculateFinancialRatios(
  balance: BalanceSheet,
  kpis: DashboardKPIs
): FinancialRatio[] {
  const totalPasivo = round2(balance.totalPasivoNoCorriente + balance.totalPasivoCorriente);

  const liquidez =
    balance.totalPasivoCorriente > 0
      ? round2(balance.totalActivoCorriente / balance.totalPasivoCorriente)
      : balance.totalActivoCorriente > 0
      ? 9.99
      : 0;

  const endeudamiento =
    balance.totalActivo > 0
      ? round2((totalPasivo / balance.totalActivo) * 100)
      : 0;

  const margenNeto = kpis.profitMarginPct;

  const roe =
    balance.totalPatrimonioNeto > 0
      ? round2((kpis.netProfit / balance.totalPatrimonioNeto) * 100)
      : 0;

  return [
    {
      id: 'liquidez',
      name: 'Ratio de Liquidez General',
      valueFormatted: `${formatDecimalES(liquidez, 2)}x`,
      rawValue: liquidez,
      benchmark: 'Recomendado > 1,50x',
      health: liquidez >= 1.5 ? 'Óptimo' : liquidez >= 1.0 ? 'Estable' : 'Atención',
      explanation:
        'Mide tu capacidad para cubrir pagos e impuestos a corto plazo con tu tesorería y facturas pendientes de cobro.',
    },
    {
      id: 'endeudamiento',
      name: 'Ratio de Endeudamiento',
      valueFormatted: `${formatDecimalES(endeudamiento, 1)}%`,
      rawValue: endeudamiento,
      benchmark: 'Recomendado < 40%',
      health: endeudamiento < 35 ? 'Óptimo' : endeudamiento <= 55 ? 'Estable' : 'Atención',
      explanation:
        'Indica qué proporción de tu estructura se financia con obligaciones externas frente a tus fondos propios.',
    },
    {
      id: 'margen-neto',
      name: 'Margen Neto Operativo',
      valueFormatted: `${formatDecimalES(margenNeto, 1)}%`,
      rawValue: margenNeto,
      benchmark: 'Objetivo > 45%',
      health: margenNeto >= 45 ? 'Óptimo' : margenNeto >= 25 ? 'Estable' : 'Atención',
      explanation:
        'Porcentaje real de cada euro facturado que se convierte en beneficio neto tras descontar tus gastos deducibles.',
    },
    {
      id: 'rentabilidad-roe',
      name: 'Rentabilidad Financiera (ROE)',
      valueFormatted: `${formatDecimalES(roe, 1)}%`,
      rawValue: roe,
      benchmark: 'Referencia > 20%',
      health: roe >= 20 ? 'Óptimo' : roe >= 10 ? 'Estable' : 'Atención',
      explanation:
        'Refleja el rendimiento generado sobre tu patrimonio neto acumulado en el periodo analizado.',
    },
  ];
}

export function calculateTaxSummary(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter,
  regime: TaxRegime,
  quarter: QuarterOption
): TaxSummary {
  const periodIssued = issuedInvoices.filter(
    (inv) =>
      (inv.documentType === undefined || inv.documentType === 'normal') &&
      inv.status !== 'Borrador' &&
      matchesActivity(inv.activity, activityFilter) &&
      (regime === 'autonomo'
        ? isDateInQuarter(inv.issueDate, quarter)
        : inv.issueDate.startsWith('2026-11'))
  );

  const periodReceived = receivedInvoices.filter(
    (rec) =>
      rec.deductible &&
      matchesActivity(rec.activity, activityFilter) &&
      (regime === 'autonomo'
        ? isDateInQuarter(rec.issueDate, quarter)
        : rec.issueDate.startsWith('2026-11'))
  );

  // Annual figures for Impuesto General / Sociedades
  const annualIssued = issuedInvoices.filter(
    (inv) =>
      (inv.documentType === undefined || inv.documentType === 'normal') &&
      inv.status !== 'Borrador' &&
      matchesActivity(inv.activity, activityFilter)
  );
  const annualReceived = receivedInvoices.filter(
    (rec) => rec.deductible && matchesActivity(rec.activity, activityFilter)
  );

  let baseRepercutida = 0;
  let cuotaRepercutida21 = 0;
  let cuotaRepercutida10 = 0;
  let retencionesSoportadas = 0;

  for (const inv of periodIssued) {
    const t = getIssuedInvoiceTotals(inv);
    baseRepercutida += t.baseImponible;
    if (inv.ivaRate === 21) cuotaRepercutida21 += t.ivaAmount;
    if (inv.ivaRate === 10) cuotaRepercutida10 += t.ivaAmount;
    retencionesSoportadas += t.irpfAmount;
  }

  let baseSoportada = 0;
  let cuotaSoportada = 0;
  let baseRetenciones111 = 0;
  let cuota111 = 0;
  const perceptoresSet = new Set<string>();

  for (const rec of periodReceived) {
    const t = getReceivedInvoiceTotals(rec);
    baseSoportada += t.baseImponible;
    cuotaSoportada += t.ivaAmount;
    if (t.irpfAmount > 0) {
      baseRetenciones111 += t.baseImponible;
      cuota111 += t.irpfAmount;
      perceptoresSet.add(rec.supplierNif);
    }
  }

  const cuotaRepercutidaTotal = round2(cuotaRepercutida21 + cuotaRepercutida10);
  const resultado303 = round2(cuotaRepercutidaTotal - cuotaSoportada);

  const rendimientoNeto = round2(baseRepercutida - baseSoportada);
  const cuota20 = rendimientoNeto > 0 ? round2(rendimientoNeto * 0.2) : 0;
  const resultado130 = round2(Math.max(0, cuota20 - retencionesSoportadas));

  // Annual summary
  const ingresosAnuales = round2(
    annualIssued.reduce((s, inv) => s + getIssuedInvoiceTotals(inv).baseImponible, 0)
  );
  const gastosAnuales = round2(
    annualReceived.reduce((s, rec) => s + rec.baseAmount, 0)
  );
  const retencionesAnuales = round2(
    annualIssued.reduce((s, inv) => s + getIssuedInvoiceTotals(inv).irpfAmount, 0)
  );
  const baseImponibleAnual = round2(Math.max(0, ingresosAnuales - gastosAnuales));

  const quarterDueDates: Record<QuarterOption, string> = {
    T1: '20 de abril de 2026',
    T2: '20 de julio de 2026',
    T3: '20 de octubre de 2026',
    T4: '30 de enero de 2027',
  };

  if (regime === 'autonomo') {
    const tipoEfectivoPct = baseImponibleAnual > 20000 ? 21.5 : 18.0;
    const cuotaIntegra = round2(baseImponibleAnual * (tipoEfectivoPct / 100));
    const pagosACuenta = round2(retencionesAnuales + resultado130);
    const cuotaDiferencial = round2(cuotaIntegra - pagosACuenta);

    return {
      regime,
      periodLabel: `${quarter} · 2026`,
      dueDateLabel: `Vencimiento ${quarterDueDates[quarter]}`,
      mod303: {
        baseRepercutida: round2(baseRepercutida),
        cuotaRepercutida21: round2(cuotaRepercutida21),
        cuotaRepercutida10: round2(cuotaRepercutida10),
        cuotaRepercutidaTotal,
        baseSoportada: round2(baseSoportada),
        cuotaSoportada: round2(cuotaSoportada),
        resultado: resultado303,
      },
      mod130: {
        ingresosComputables: round2(baseRepercutida),
        gastosDeducibles: round2(baseSoportada),
        rendimientoNeto,
        cuota20,
        retencionesSoportadas: round2(retencionesSoportadas),
        resultado: resultado130,
      },
      mod111: {
        baseRetenciones: round2(baseRetenciones111),
        perceptores: perceptoresSet.size,
        cuotaIngresar: round2(cuota111),
      },
      impuestoGeneral: {
        modelName: 'Previsión Renta Anual (IRPF)',
        modelCode: 'Modelo 100',
        baseImponibleAnual,
        tipoEfectivoPct,
        cuotaIntegra,
        pagosACuenta,
        cuotaDiferencial,
      },
    };
  }

  // Empresa (Mensual / Anual — Impuesto sobre Sociedades Pyme 23%)
  const tipoPyme = 23.0;
  const cuotaIntegraIS = round2(baseImponibleAnual * (tipoPyme / 100));
  const pagosFraccionados202 = round2(cuotaIntegraIS * 0.36);
  const cuotaDiferencialIS = round2(cuotaIntegraIS - pagosFraccionados202);

  return {
    regime,
    periodLabel: 'Noviembre 2026 (Mensual)',
    dueDateLabel: 'Vencimiento 20 de diciembre de 2026',
    mod303: {
      baseRepercutida: round2(baseRepercutida),
      cuotaRepercutida21: round2(cuotaRepercutida21),
      cuotaRepercutida10: round2(cuotaRepercutida10),
      cuotaRepercutidaTotal,
      baseSoportada: round2(baseSoportada),
      cuotaSoportada: round2(cuotaSoportada),
      resultado: resultado303,
    },
    mod130: {
      ingresosComputables: round2(baseRepercutida),
      gastosDeducibles: round2(baseSoportada),
      rendimientoNeto,
      cuota20: 0,
      retencionesSoportadas: 0,
      resultado: 0,
    },
    mod111: {
      baseRetenciones: round2(baseRetenciones111),
      perceptores: perceptoresSet.size,
      cuotaIngresar: round2(cuota111),
    },
    impuestoGeneral: {
      modelName: 'Impuesto sobre Sociedades (Pyme)',
      modelCode: 'Modelo 200 / 202',
      baseImponibleAnual,
      tipoEfectivoPct: tipoPyme,
      cuotaIntegra: cuotaIntegraIS,
      pagosACuenta: pagosFraccionados202,
      cuotaDiferencial: cuotaDiferencialIS,
    },
  };
}

export function getContactTotalVolume(
  contactId: string,
  kind: 'cliente' | 'proveedor',
  historicalVolume: number,
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[]
): number {
  if (kind === 'cliente') {
    const active = issuedInvoices
      .filter(
        (inv) =>
          inv.clientId === contactId &&
          inv.status !== 'Borrador' &&
          (inv.documentType === undefined || inv.documentType === 'normal')
      )
      .reduce((sum, inv) => sum + getIssuedInvoiceTotals(inv).baseImponible, 0);
    return round2(historicalVolume + active);
  }
  const active = receivedInvoices
    .filter((rec) => rec.supplierId === contactId)
    .reduce((sum, rec) => sum + rec.baseAmount, 0);
  return round2(historicalVolume + active);
}

export function isIrpfRate(value: number): value is IrpfRate {
  return value === 15 || value === 7 || value === 0;
}
