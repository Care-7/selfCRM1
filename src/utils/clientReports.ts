import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import { getIssuedInvoiceTotals, round2 } from './finance';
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

function normalizeText(value?: string | null): string {
  return (value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeTaxIdValue(value?: string | null): string {
  return (value || '').trim().toUpperCase().replace(/[\s-]/g, '');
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
 * Finds the matching client contact for an issued invoice.
 */
export function matchClientForInvoice(
  invoice: IssuedInvoice,
  clients: Contact[]
): Contact | undefined {
  if (!clients || clients.length === 0) return undefined;
  return clients.find((c) => invoiceMatchesClient(invoice, c));
}

/**
 * Finds the matching client contact for an accounting account code/name (e.g., 4300002 or "4300002 - CLIENTE").
 */
export function matchClientForAccount(
  accountCode: string,
  accountName: string,
  clients: Contact[]
): Contact | undefined {
  if (!clients || clients.length === 0) return undefined;
  const cleanCode = (accountCode || '').trim().toLowerCase();
  if (!cleanCode) return undefined;

  // 1. Exact subaccount match (highest priority)
  const byCode = clients.find(
    (c) => c.accountCode && c.accountCode.trim().toLowerCase() === cleanCode
  );
  if (byCode) return byCode;

  // 2. Match by client name inside accountName for 430* accounts
  if (cleanCode.startsWith('430')) {
    const cleanAccName = normalizeText(accountName);
    if (cleanAccName) {
      const byName = clients.find((c) => {
        const cliName = normalizeText(c.name);
        return cliName.length >= 3 && cleanAccName.includes(cliName);
      });
      if (byName) return byName;
    }
  }

  return undefined;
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

  const fullLedger = generateGeneralLedger(periodEntries);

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
