import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Receipt,
  Search,
  TrendingUp,
  Plus,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type { ActivityFilter, Contact, IssuedInvoice, ReceivedInvoice, ManualJournalEntry, ManualJournalLine } from '../types';
import type { CreateManualJournalEntryInput } from '../types/database';
import {
  downloadGeneralLedgerCsv,
  downloadJournalCsv,
  generateAccountingSnapshot,
  generateGeneralLedger,
  type PgcAccountingPeriod,
  type PgcBalanceSheetItem,
  type PgcJournalEntry,
} from '../utils/pgcAccounting';
import { formatCurrency, formatDateES, round2 } from '../utils/finance';
import { matchClientForAccount } from '../utils/clientReports';
import {
  detectDuplicateFlags,
  findDuplicateJournalEntries,
  isDuplicateClusterDismissed,
  type DuplicateEntityType,
} from '../utils/duplicateDetector';
import { buildAccountingAlerts, type AccountingAlert } from '../utils/accountingAlerts';
import type { OrganizationCustomRules } from '../utils/tenantCustomizations';
import type { ReportOrganizationInfo } from '../services/reportsPdfService';
import { REFERENCE_DATE } from '../data/mockData';
import { SegmentedControl } from '../components/SegmentedControl';
import { StatusBadge } from '../components/StatusBadge';
import {
  ManualJournalModal,
  normalizeManualEntryDate,
  normalizeManualJournalEntryLines,
} from '../components/ManualJournalModal';
import {
  HistoricalImportModal,
  type HistoricalImportTab,
  type JournalImportOptions,
} from '../components/HistoricalImportModal';
import { AccountSearchCombobox } from '../components/AccountSearchCombobox';
import { AccountingReportPdfModal } from '../components/ReportExportModals';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useLanguage } from '../context/LanguageContext';

export type AccountingSubView = 'balance' | 'pyg' | 'trial' | 'mayor' | 'diario' | 'avisos' | 'ratios';

/**
 * Pure resolver ensuring that clicking "Editar" on any manual/imported journal entry
 * always produces a strictly valid, crash-proof ManualJournalEntry (from state or snapshot fallback).
 */
export function resolveManualEntryForEdit(
  entryId: string,
  manualEntries: ManualJournalEntry[],
  snapshotEntries: PgcJournalEntry[] = []
): ManualJournalEntry | null {
  const safeId = String(entryId ?? '').trim();
  if (!safeId) return null;
  const cleanId = safeId.startsWith('man-') ? safeId.replace(/^man-/, '') : safeId;

  const safeManual = Array.isArray(manualEntries) ? manualEntries : [];
  const found = safeManual.find((m) => m && (m.id === safeId || m.id === cleanId));
  if (found) {
    const safeLines = normalizeManualJournalEntryLines(found.lines);
    const safeDate = normalizeManualEntryDate(found.date || found.entryDate);
    return {
      ...found,
      date: safeDate,
      entryDate: safeDate,
      documentNumber: found.documentNumber || undefined,
      concept: String(found.concept ?? ''),
      activityId: found.activityId || undefined,
      lines: safeLines,
      totalDebit: round2(safeLines.reduce((s, l) => s + (Number(l.debit ?? l.debe) || 0), 0)),
      totalCredit: round2(safeLines.reduce((s, l) => s + (Number(l.credit ?? l.haber) || 0), 0)),
    };
  }

  const safeSnap = Array.isArray(snapshotEntries) ? snapshotEntries : [];
  const fromSnap = safeSnap.find(
    (e) =>
      e &&
      (e.id === safeId || e.id === cleanId || e.sourceRecordId === safeId || e.sourceRecordId === cleanId)
  );
  if (!fromSnap) return null;

  const safeLines = normalizeManualJournalEntryLines(fromSnap.lines);
  const safeDate = normalizeManualEntryDate(fromSnap.date);
  return {
    id: fromSnap.sourceRecordId || fromSnap.id,
    organizationId: '',
    activityId: fromSnap.activityId || undefined,
    date: safeDate,
    entryDate: safeDate,
    documentNumber: fromSnap.documentNumber || undefined,
    concept: String(fromSnap.concept ?? ''),
    source: fromSnap.sourceType === 'imported' ? 'imported' : 'manual',
    sourceType: fromSnap.sourceType === 'imported' ? 'imported' : 'manual',
    lines: safeLines,
    totalDebit: round2(safeLines.reduce((s, l) => s + (Number(l.debit ?? l.debe) || 0), 0)),
    totalCredit: round2(safeLines.reduce((s, l) => s + (Number(l.credit ?? l.haber) || 0), 0)),
  };
}

/**
 * Pure resolver locating the exact source issued invoice or received expense for an automatic journal entry.
 */
export function resolveSourceDocumentForEntry(
  sourceType: 'emitida' | 'cobro' | 'recibida' | 'pago' | 'manual' | 'imported',
  sourceRecordId: string | undefined,
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[]
):
  | { kind: 'issued'; record: IssuedInvoice }
  | { kind: 'received'; record: ReceivedInvoice }
  | null {
  if (!sourceRecordId) return null;
  if (sourceType === 'emitida' || sourceType === 'cobro') {
    const inv = (Array.isArray(issuedInvoices) ? issuedInvoices : []).find(
      (i) => i && i.id === sourceRecordId
    );
    return inv ? { kind: 'issued', record: inv } : null;
  }
  if (sourceType === 'recibida' || sourceType === 'pago') {
    const exp = (Array.isArray(receivedInvoices) ? receivedInvoices : []).find(
      (r) => r && r.id === sourceRecordId
    );
    return exp ? { kind: 'received', record: exp } : null;
  }
  return null;
}

interface AccountingPageProps {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  activityFilter: ActivityFilter;
  clients?: Contact[];
  suppliers?: Contact[];
  activities?: Array<{ id: string; name: string }>;
  manualEntries?: ManualJournalEntry[];
  organizationInfo?: ReportOrganizationInfo;
  customRules?: OrganizationCustomRules;
  dismissedDuplicateKeys?: Set<string>;
  onDismissDuplicateAlert?: (entityType: DuplicateEntityType, ids: string[]) => void;
  onRestoreDismissedDuplicates?: (entityType?: DuplicateEntityType) => void;
  initialSubView?: AccountingSubView;
  initialAccountFilter?: string;
  initialSearchFilter?: string;
  initialGroupByParent3?: boolean;
  onSubViewChange?: (subView: AccountingSubView) => void;
  onNavigateToContacts?: (kind: 'cliente' | 'proveedor') => void;
  onCreateManualEntry?: (entry: {
    date: string;
    documentNumber?: string;
    concept: string;
    activityId?: string;
    lines: ManualJournalLine[];
  }) => Promise<void>;
  onUpdateManualEntry?: (
    id: string,
    entry: {
      date: string;
      documentNumber?: string;
      concept: string;
      activityId?: string;
      lines: ManualJournalLine[];
    }
  ) => Promise<void>;
  onDeleteManualEntry?: (id: string) => Promise<void>;
  onEditIssuedInvoice?: (invoice: IssuedInvoice) => void;
  onEditReceivedInvoice?: (expense: ReceivedInvoice) => void;
  onOpenNewExpense?: () => void;
  onOpenClientDashboard?: (client: Contact) => void;
  onHistoricalImportIssued?: (invoices: IssuedInvoice[]) => Promise<void>;
  onHistoricalImportReceived?: (invoices: ReceivedInvoice[]) => Promise<void>;
  onHistoricalImportManualEntries?: (
    entries: CreateManualJournalEntryInput[],
    options?: JournalImportOptions
  ) => Promise<void>;
  onSaveCustomAccountName?: (accountCode: string, accountName: string) => Promise<void> | void;
  onReclassifyLedgerMovements?: (opts: {
    fromCode: string;
    toCode: string;
    toName: string;
    entryIds?: string[];
  }) => Promise<void> | void;
  autoOpenHistoricalImportTab?: HistoricalImportTab | null;
  onConsumeAutoOpenHistoricalImport?: () => void;
}

const SUBVIEW_OPTIONS: { value: AccountingSubView; label: string }[] = [
  { value: 'balance', label: 'Balance de Situación' },
  { value: 'pyg', label: 'Pérdidas y Ganancias' },
  { value: 'trial', label: 'Sumas y Saldos' },
  { value: 'mayor', label: 'Libro Mayor' },
  { value: 'diario', label: 'Libro Diario' },
  { value: 'avisos', label: 'Avisos' },
  { value: 'ratios', label: 'Ratios' },
];

const PERIOD_OPTIONS: { value: PgcAccountingPeriod; label: string }[] = [
  { value: 'ALL', label: 'Año Completo' },
  { value: '1T', label: '1T' },
  { value: '2T', label: '2T' },
  { value: '3T', label: '3T' },
  { value: '4T', label: '4T' },
];

export function normalizeSearchQuery(raw?: string | number | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function matchesSearchAmount(amount: number, q: string): boolean {
  if (!amount || !q) return false;
  const dot = amount.toFixed(2);
  const comma = dot.replace('.', ',');
  return dot.includes(q) || comma.includes(q) || String(amount).includes(q);
}

export function AccountingPage({
  issuedInvoices,
  receivedInvoices,
  activityFilter,
  clients = [],
  suppliers = [],
  activities = [],
  manualEntries = [],
  organizationInfo,
  customRules,
  dismissedDuplicateKeys,
  onDismissDuplicateAlert,
  onRestoreDismissedDuplicates,
  initialSubView,
  initialAccountFilter,
  initialSearchFilter,
  initialGroupByParent3,
  onSubViewChange,
  onNavigateToContacts,
  onCreateManualEntry,
  onUpdateManualEntry,
  onDeleteManualEntry,
  onEditIssuedInvoice,
  onEditReceivedInvoice,
  onOpenNewExpense,
  onOpenClientDashboard,
  onHistoricalImportIssued,
  onHistoricalImportReceived,
  onHistoricalImportManualEntries,
  onSaveCustomAccountName,
  onReclassifyLedgerMovements,
  autoOpenHistoricalImportTab,
  onConsumeAutoOpenHistoricalImport,
}: AccountingPageProps) {
  const { t, lang } = useLanguage();
  // Query param check if props not provided
  const queryTab =
    typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('tab') as AccountingSubView | null)
      : null;
  const queryAccount =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('account') || undefined
      : undefined;

  const [subView, setSubView] = useState<AccountingSubView>(
    () => initialSubView || queryTab || 'balance'
  );

  const handleSubViewChange = (nextSubView: AccountingSubView) => {
    setSubView(nextSubView);
    onSubViewChange?.(nextSubView);
  };
  const [journalSearch, setJournalSearch] = useState('');
  const [journalAccountFilter, setJournalAccountFilter] = useState('');
  const [trialAccountFilter, setTrialAccountFilter] = useState('');
  const [ledgerAccountFilter, setLedgerAccountFilter] = useState<string>(
    () => initialAccountFilter || queryAccount || ''
  );
  const [ledgerSearch, setLedgerSearch] = useState<string>(
    () => initialSearchFilter || ''
  );
  const [selectedAccountCodeState, setSelectedAccountCodeState] = useState<string>('');
  const [groupByParent3, setGroupByParent3] = useState<boolean>(() => {
    if (typeof initialGroupByParent3 === 'boolean') return initialGroupByParent3;
    return !(initialAccountFilter && initialAccountFilter.trim().length > 3);
  });

  // Modals state
  const [isManualJournalModalOpen, setIsManualJournalModalOpen] = useState(false);
  const [editingManualEntry, setEditingManualEntry] = useState<ManualJournalEntry | null>(null);
  const [isHistoricalImportModalOpen, setIsHistoricalImportModalOpen] = useState(false);
  const [historicalImportInitialTab, setHistoricalImportInitialTab] =
    useState<HistoricalImportTab>('journal');
  const [isAccountingPdfModalOpen, setIsAccountingPdfModalOpen] = useState(false);
  const [expandedBalanceCodes, setExpandedBalanceCodes] = useState<Record<string, boolean>>({});
  const [duplicateCompareGroup, setDuplicateCompareGroup] = useState<{
    focusEntryId: string;
    entryIds: string[];
    reason: string;
  } | null>(null);
  const [journalDateSort, setJournalDateSort] = useState<'asc' | 'desc'>('asc');
  const [accountModalState, setAccountModalState] = useState<{
    mode: 'create' | 'edit';
    code: string;
    name: string;
    reclassifyToCode: string;
    reclassifyToName: string;
    selectedEntryIds: string[];
    applyReclassify: boolean;
  } | null>(null);
  const [accountModalSaving, setAccountModalSaving] = useState(false);
  const [editingMovementAccount, setEditingMovementAccount] = useState<{
    entryId: string;
    fromCode: string;
    targetCode: string;
    targetName: string;
  } | null>(null);
  const duplicateCompareRef = useRef<HTMLDivElement | null>(null);

  const toggleBalanceEpigrafe = (code: string) => {
    setExpandedBalanceCodes((prev) => ({ ...prev, [code]: !prev[code] }));
  };

  useEffect(() => {
    if (autoOpenHistoricalImportTab) {
      setHistoricalImportInitialTab(autoOpenHistoricalImportTab);
      setIsHistoricalImportModalOpen(true);
      onConsumeAutoOpenHistoricalImport?.();
    }
  }, [autoOpenHistoricalImportTab, onConsumeAutoOpenHistoricalImport]);

  useEffect(() => {
    if (initialSubView) {
      setSubView(initialSubView);
    }
  }, [initialSubView]);

  useEffect(() => {
    if (initialAccountFilter !== undefined) {
      setLedgerAccountFilter(initialAccountFilter);
      setSelectedAccountCodeState(initialAccountFilter);
      if (initialAccountFilter.trim().length > 3) {
        setGroupByParent3(false);
      }
    }
  }, [initialAccountFilter]);

  useEffect(() => {
    if (initialSearchFilter !== undefined) {
      setLedgerSearch(initialSearchFilter);
    }
  }, [initialSearchFilter]);

  // Extract available years from real invoices and manual entries or fallback to reference date
  const availableYears = useMemo(() => {
    const years = new Set<number>();
    const refYear = new Date(REFERENCE_DATE).getFullYear();
    years.add(isNaN(refYear) ? 2026 : refYear);

    for (const inv of issuedInvoices) {
      if (inv.issueDate) {
        const y = parseInt(inv.issueDate.slice(0, 4), 10);
        if (!isNaN(y)) years.add(y);
      }
    }
    for (const rec of receivedInvoices) {
      const d = rec.accountingDate || rec.issueDate;
      if (d) {
        const y = parseInt(d.slice(0, 4), 10);
        if (!isNaN(y)) years.add(y);
      }
    }
    for (const entry of manualEntries) {
      const d = entry.date || entry.entryDate;
      if (d) {
        const y = parseInt(d.slice(0, 4), 10);
        if (!isNaN(y)) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [issuedInvoices, receivedInvoices, manualEntries]);

  const [selectedYear, setSelectedYear] = useState<number>(() => availableYears[0] ?? 2026);
  const [selectedPeriod, setSelectedPeriod] = useState<PgcAccountingPeriod>('ALL');

  // Compute deterministic PGC snapshot
  const snapshot = useMemo(() => {
    return generateAccountingSnapshot({
      issuedInvoices,
      receivedInvoices,
      manualEntries,
      year: selectedYear,
      period: selectedPeriod,
      activityFilter,
      clients,
      suppliers,
      groupByParent3,
      customRules,
    });
  }, [
    issuedInvoices,
    receivedInvoices,
    manualEntries,
    selectedYear,
    selectedPeriod,
    activityFilter,
    clients,
    suppliers,
    groupByParent3,
    customRules,
  ]);

  // Generate full General Ledger (Libro Mayor)
  const generalLedger = useMemo(() => {
    return generateGeneralLedger(snapshot, {
      groupByParent3,
      customAccountNames: customRules?.customAccountNames,
    });
  }, [snapshot, groupByParent3, customRules?.customAccountNames]);

  const ledgerComboboxAccounts = useMemo(() => {
    const existing = generalLedger.accounts.map((acc) => ({
      accountCode: acc.accountCode,
      accountName: acc.accountName,
      movementCount: acc.movements.length,
    }));
    const seen = new Set(existing.map((a) => a.accountCode));
    const customEntries = Object.entries(customRules?.customAccountNames || {});
    for (const [code, name] of customEntries) {
      if (!seen.has(code)) {
        seen.add(code);
        existing.push({ accountCode: code, accountName: name, movementCount: 0 });
      }
    }
    return existing.sort((a, b) => a.accountCode.localeCompare(b.accountCode));
  }, [generalLedger.accounts, customRules?.customAccountNames]);

  // Determine active account in Libro Mayor (decoupled from ledgerSearch so filtering movements never jumps accounts)
  const currentAccountCode = useMemo(() => {
    if (selectedAccountCodeState && generalLedger.accountMap[selectedAccountCodeState]) {
      return selectedAccountCodeState;
    }
    if (selectedAccountCodeState && customRules?.customAccountNames?.[selectedAccountCodeState]) {
      return selectedAccountCodeState;
    }
    if (ledgerAccountFilter) {
      const cleanFilter = ledgerAccountFilter.trim().toLowerCase();
      const direct = generalLedger.accounts.find(
        (a) => a.accountCode.toLowerCase() === cleanFilter
      );
      if (direct) return direct.accountCode;
      const prefix = generalLedger.accounts.find(
        (a) => a.accountCode.toLowerCase().startsWith(cleanFilter)
      );
      if (prefix) return prefix.accountCode;
      if (cleanFilter.length > 3) {
        const parent3 = cleanFilter.slice(0, 3);
        const parentMatch = generalLedger.accounts.find(
          (a) => a.accountCode.toLowerCase() === parent3
        );
        if (parentMatch) return parentMatch.accountCode;
      }
    }
    return generalLedger.accounts[0]?.accountCode || '';
  }, [selectedAccountCodeState, ledgerAccountFilter, generalLedger, customRules?.customAccountNames]);

  const currentLedgerAccount = useMemo(() => {
    if (generalLedger.accountMap[currentAccountCode]) {
      return generalLedger.accountMap[currentAccountCode];
    }
    if (currentAccountCode && customRules?.customAccountNames?.[currentAccountCode]) {
      return {
        accountCode: currentAccountCode,
        accountName: customRules.customAccountNames[currentAccountCode],
        movements: [],
        totalDebit: 0,
        totalCredit: 0,
        closingBalance: 0,
        closingBalanceType: 'C' as const,
      };
    }
    return undefined;
  }, [generalLedger.accountMap, currentAccountCode, customRules?.customAccountNames]);

  const filteredLedgerMovements = useMemo(() => {
    if (!currentLedgerAccount) return [];
    const q = normalizeSearchQuery(ledgerSearch);
    if (!q) return currentLedgerAccount.movements;
    const qNum = q.startsWith('#') ? q.slice(1) : q;
    return currentLedgerAccount.movements.filter(
      (m) =>
        normalizeSearchQuery(m.concept).includes(q) ||
        normalizeSearchQuery(m.documentNumber).includes(q) ||
        normalizeSearchQuery(m.entryNumber) === qNum ||
        `#${m.entryNumber}`.includes(q) ||
        normalizeSearchQuery(formatDateES(m.date)).includes(q) ||
        normalizeSearchQuery(m.date).includes(q) ||
        matchesSearchAmount(m.debe, q) ||
        matchesSearchAmount(m.haber, q)
    );
  }, [currentLedgerAccount, ledgerSearch]);

  // Filtered Trial Balance rows by AccountSearchCombobox (supports bidirectional 3-digit <-> 7-digit matching)
  const filteredTrialBalanceRows = useMemo(() => {
    const code = normalizeSearchQuery(trialAccountFilter);
    if (!code) return snapshot.trialBalance.rows;
    return snapshot.trialBalance.rows.filter((r) => {
      const accCode = normalizeSearchQuery(r.accountCode);
      const accName = normalizeSearchQuery(r.accountName);
      return (
        accCode === code ||
        accCode.startsWith(code) ||
        (accCode.length >= 3 && code.startsWith(accCode)) ||
        accName.includes(code)
      );
    });
  }, [snapshot.trialBalance.rows, trialAccountFilter]);

  // Cross-duplicate detection across invoices, expenses, and manual entries
  const duplicateFlags = useMemo(
    () => detectDuplicateFlags(issuedInvoices, receivedInvoices, manualEntries),
    [issuedInvoices, receivedInvoices, manualEntries]
  );

  // Accounting Alerts Engine (duplicates, unbalanced entries, unlinked 430/410/400, treasury anomalies)
  const alerts = useMemo(
    () =>
      buildAccountingAlerts({
        snapshot,
        duplicateFlags,
        clients,
        suppliers,
        customRules,
        dismissedDuplicateKeys,
      }),
    [snapshot, duplicateFlags, clients, suppliers, customRules, dismissedDuplicateKeys]
  );

  const dismissedJournalCount = useMemo(() => {
    if (!dismissedDuplicateKeys) return 0;
    let count = 0;
    for (const k of dismissedDuplicateKeys) {
      if (k.startsWith('journal:')) count += 1;
    }
    return count;
  }, [dismissedDuplicateKeys]);

  const subViewOptions = useMemo(() => {
    const hasCritical = alerts.some((a) => a.severity === 'critical');
    const labelMap: Record<AccountingSubView, string> = {
      balance: t('acc_tab_balance'),
      pyg: t('acc_tab_pyg'),
      trial: t('acc_tab_trial'),
      mayor: t('acc_tab_mayor'),
      diario: t('acc_tab_diario'),
      avisos: t('acc_tab_avisos'),
      ratios: t('acc_tab_ratios'),
    };
    return SUBVIEW_OPTIONS.map((opt) => ({
      ...opt,
      label: labelMap[opt.value] || opt.label,
      ...(opt.value === 'avisos'
        ? {
            badge: alerts.length,
            badgeTone: (hasCritical ? 'critical' : 'warning') as 'critical' | 'warning',
          }
        : {}),
    }));
  }, [alerts, t]);

  const handleOpenDuplicateCompare = (
    entry: PgcJournalEntry,
    fallbackReason: string,
    shouldScroll = false
  ) => {
    const cleanId = entry.id.startsWith('man-') ? entry.id.slice(4) : entry.id;
    const detail =
      duplicateFlags.journalDetails[entry.id] || duplicateFlags.journalDetails[cleanId];

    const candidateIdSet = new Set<string>([entry.id, cleanId, `man-${cleanId}`]);
    if (detail?.matchedEntryIds) {
      for (const mid of detail.matchedEntryIds) {
        candidateIdSet.add(mid);
      }
    }

    const allJournalPool = snapshot.allYearJournalEntries ?? snapshot.journalEntries;

    // Recalibrate live matches against ALL entries in full-year snapshot (ignoring active search/quarter filters)
    const liveMatches = findDuplicateJournalEntries(
      {
        date: entry.date,
        concept: entry.concept,
        documentNumber: entry.documentNumber,
        lines: entry.lines,
        currentEntryId: entry.id,
      },
      allJournalPool
    );
    if (Array.isArray(liveMatches)) {
      for (const m of liveMatches) {
        if (m.existingId) {
          candidateIdSet.add(m.existingId);
        }
      }
    }

    // Resolve matched entries from full-year snapshot preserving focus entry first
    const peerEntries = allJournalPool.filter((e) => {
      if (e.id === entry.id) return false;
      const eClean = e.id.startsWith('man-') ? e.id.slice(4) : e.id;
      return candidateIdSet.has(e.id) || candidateIdSet.has(eClean) || candidateIdSet.has(`man-${eClean}`);
    });

    const resolvedIds = [entry.id, ...peerEntries.map((e) => e.id)];
    setDuplicateCompareGroup({
      focusEntryId: entry.id,
      entryIds: resolvedIds,
      reason: detail?.reason || fallbackReason,
    });

    if (shouldScroll && typeof window !== 'undefined') {
      window.setTimeout(() => {
        const el = document.getElementById(`journal-entry-${entry.id}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
          duplicateCompareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 40);
    }
  };

  const comparedDuplicateEntries = useMemo(() => {
    if (!duplicateCompareGroup) return [];
    const allJournalPool = snapshot.allYearJournalEntries ?? snapshot.journalEntries;
    const byId = new Map(allJournalPool.map((e) => [e.id, e]));
    return duplicateCompareGroup.entryIds
      .map((id) => byId.get(id))
      .filter((e): e is PgcJournalEntry => Boolean(e));
  }, [duplicateCompareGroup, snapshot.allYearJournalEntries, snapshot.journalEntries]);

  useEffect(() => {
    if (duplicateCompareGroup && comparedDuplicateEntries.length === 0) {
      setDuplicateCompareGroup(null);
    }
  }, [duplicateCompareGroup, comparedDuplicateEntries.length]);

  // Filter journal entries for account combobox + text search (NFD accent-insensitive, entryNumber, date & amount), then sort by date
  const filteredJournalEntries = useMemo(() => {
    const code = normalizeSearchQuery(journalAccountFilter);
    const q = normalizeSearchQuery(journalSearch);
    const qNum = q.startsWith('#') ? q.slice(1) : q;
    const filtered = snapshot.journalEntries.filter((entry) => {
      const safeLines = Array.isArray(entry.lines) ? entry.lines : [];
      if (code) {
        const hasAccount = safeLines.some((l) => {
          const accCode = normalizeSearchQuery(l.accountCode);
          const accName = normalizeSearchQuery(l.accountName);
          return (
            accCode === code ||
            accCode.startsWith(code) ||
            (accCode.length >= 3 && code.startsWith(accCode)) ||
            accName.includes(code)
          );
        });
        if (!hasAccount) return false;
      }
      if (!q) return true;
      return (
        normalizeSearchQuery(entry.concept).includes(q) ||
        normalizeSearchQuery(entry.documentNumber).includes(q) ||
        normalizeSearchQuery(entry.entryNumber) === qNum ||
        `#${entry.entryNumber}`.includes(q) ||
        normalizeSearchQuery(formatDateES(entry.date)).includes(q) ||
        normalizeSearchQuery(entry.date).includes(q) ||
        safeLines.some(
          (l) =>
            normalizeSearchQuery(l.accountCode).includes(q) ||
            normalizeSearchQuery(l.accountName).includes(q) ||
            matchesSearchAmount(l.debe, q) ||
            matchesSearchAmount(l.haber, q)
        )
      );
    });

    return [...filtered].sort((a, b) => {
      const dateCmp =
        journalDateSort === 'asc'
          ? (a.date || '').localeCompare(b.date || '')
          : (b.date || '').localeCompare(a.date || '');
      if (dateCmp !== 0) return dateCmp;
      return journalDateSort === 'asc'
        ? a.entryNumber - b.entryNumber
        : b.entryNumber - a.entryNumber;
    });
  }, [snapshot.journalEntries, journalAccountFilter, journalSearch, journalDateSort]);

  const handleOpenEditManualEntry = (entryId: string) => {
    const resolved = resolveManualEntryForEdit(entryId, manualEntries, snapshot.journalEntries);
    if (!resolved) return;
    setEditingManualEntry(resolved);
    setIsManualJournalModalOpen(true);
  };

  const handleOpenSourceDocument = (
    sourceType: 'emitida' | 'cobro' | 'recibida' | 'pago' | 'manual' | 'imported',
    sourceRecordId?: string
  ) => {
    const resolved = resolveSourceDocumentForEntry(
      sourceType,
      sourceRecordId,
      issuedInvoices,
      receivedInvoices
    );
    if (!resolved) return;
    if (resolved.kind === 'issued' && onEditIssuedInvoice) {
      onEditIssuedInvoice(resolved.record);
    } else if (resolved.kind === 'received' && onEditReceivedInvoice) {
      onEditReceivedInvoice(resolved.record);
    }
  };

  const ratiosCards = useMemo(() => {
    const { liquidezGeneral, margenNetoPct, periodoMedioCobroDias, periodoMedioPagoDias, endeudamientoPct } =
      snapshot.financialRatios;

    return [
      {
        id: 'liquidez',
        name: 'Ratio de Liquidez General',
        valueFormatted: `${liquidezGeneral.toFixed(2)}x`,
        benchmark: 'Recomendado > 1,50x',
        health: liquidezGeneral >= 1.5 ? ('Óptimo' as const) : liquidezGeneral >= 1.0 ? ('Estable' as const) : ('Atención' as const),
        tone: (liquidezGeneral >= 1.5 ? 'success' : liquidezGeneral >= 1.0 ? 'warning' : 'error') as 'success' | 'warning' | 'error',
        explanation: 'Capacidad de cubrir deudas y obligaciones inmediatas con tesorería y saldos a cobrar de clientes.',
      },
      {
        id: 'margen',
        name: 'Margen Neto de Explotación',
        valueFormatted: `${margenNetoPct.toFixed(1)}%`,
        benchmark: 'Recomendado > 15%',
        health: margenNetoPct >= 15 ? ('Óptimo' as const) : margenNetoPct >= 5 ? ('Estable' as const) : ('Atención' as const),
        tone: (margenNetoPct >= 15 ? 'success' : margenNetoPct >= 5 ? 'warning' : 'error') as 'success' | 'warning' | 'error',
        explanation: 'Porcentaje de beneficio neto operativo obtenido por cada euro de ingresos antes de impuestos personales.',
      },
      {
        id: 'pmc',
        name: 'Periodo Medio de Cobro (PMC)',
        valueFormatted: `${Math.round(periodoMedioCobroDias)} días`,
        benchmark: 'Recomendado < 60 días',
        health: periodoMedioCobroDias <= 45 ? ('Óptimo' as const) : periodoMedioCobroDias <= 60 ? ('Estable' as const) : ('Atención' as const),
        tone: (periodoMedioCobroDias <= 45 ? 'success' : periodoMedioCobroDias <= 60 ? 'warning' : 'error') as 'success' | 'warning' | 'error',
        explanation: 'Plazo medio estimado en días desde la emisión de facturas hasta el ingreso efectivo en tesorería.',
      },
      {
        id: 'pmp',
        name: 'Periodo Medio de Pago (PMP)',
        valueFormatted: `${Math.round(periodoMedioPagoDias)} días`,
        benchmark: 'Ley 3/2004 < 60 días',
        health: periodoMedioPagoDias <= 60 ? ('Óptimo' as const) : ('Atención' as const),
        tone: (periodoMedioPagoDias <= 60 ? 'success' : 'error') as 'success' | 'warning' | 'error',
        explanation: 'Plazo medio de liquidación de facturas a proveedores, cumpliendo la normativa de morosidad comercial.',
      },
      {
        id: 'endeudamiento',
        name: 'Ratio de Endeudamiento',
        valueFormatted: `${endeudamientoPct.toFixed(1)}%`,
        benchmark: 'Recomendado < 40%',
        health: endeudamientoPct < 35 ? ('Óptimo' as const) : endeudamientoPct <= 55 ? ('Estable' as const) : ('Atención' as const),
        tone: (endeudamientoPct < 35 ? 'success' : endeudamientoPct <= 55 ? 'warning' : 'error') as 'success' | 'warning' | 'error',
        explanation: 'Proporción de financiación ajena respecto al volumen total del activo de la actividad.',
      },
    ];
  }, [snapshot.financialRatios]);

  return (
    <div className="space-y-6">
      {/* Sticky Header + Filters + Subview Selector */}
      <div className="sticky top-14 lg:top-0 z-20 bg-[#F5F5F7]/95 backdrop-blur-md -mx-4 px-4 sm:-mx-8 sm:px-8 lg:-mx-10 lg:px-10 pt-2 pb-3.5 border-b border-black/[0.06]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-[13px] font-medium text-[#6E6E73]">
            {t('acc_subtitle')} · {activityFilter}
          </p>
          <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.03em] text-[#1D1D1F] leading-tight">
            {t('acc_title')}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Year selector */}
          <div className="flex items-center gap-1.5 bg-black/[0.045] rounded-xl p-1 text-[13px]">
            <label htmlFor="accounting-year" className="sr-only">
              Ejercicio Fiscal
            </label>
            <select
              id="accounting-year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              aria-label="Seleccionar ejercicio fiscal"
              className="bg-transparent font-medium text-[#1D1D1F] px-2.5 py-1 focus:outline-none cursor-pointer"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>

          {/* Period selector */}
          <SegmentedControl
            options={PERIOD_OPTIONS.map((opt) => ({
              ...opt,
              label:
                opt.value === 'ALL'
                  ? t('acc_period_all')
                  : lang === 'en'
                  ? opt.label.replace('T', 'Q')
                  : opt.label,
            }))}
            value={selectedPeriod}
            onChange={setSelectedPeriod}
            ariaLabel="Periodo contable"
            size="sm"
          />

          {/* Subview Segmented Control */}
          <div className="overflow-x-auto pb-1 sm:pb-0">
            <SegmentedControl
              options={subViewOptions}
              value={subView}
              onChange={handleSubViewChange}
              ariaLabel="Subvistas de contabilidad"
            />
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {onCreateManualEntry && (
              <button
                type="button"
                onClick={() => {
                  setEditingManualEntry(null);
                  setIsManualJournalModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-2 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] transition-colors"
              >
                <Plus className="h-4 w-4" />
                <span>{t('action_new_entry')}</span>
              </button>
            )}
            {onOpenNewExpense && (
              <button
                type="button"
                onClick={onOpenNewExpense}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:bg-black/[0.03] transition-colors"
              >
                <Receipt className="h-4 w-4 text-[#0071E3]" />
                <span>{t('action_new_expense')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsAccountingPdfModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:bg-black/[0.03] transition-colors"
            >
              <FileText className="h-4 w-4 text-[#0071E3]" />
              <span>{t('action_pdf_report')}</span>
            </button>
            {(onHistoricalImportIssued || onHistoricalImportReceived || onHistoricalImportManualEntries) && (
              <button
                type="button"
                onClick={() => setIsHistoricalImportModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:bg-black/[0.03] transition-colors"
              >
                <Upload className="h-4 w-4 text-[#0071E3]" />
                <span className="hidden sm:inline">{t('action_import_csv')}</span>
                <span className="sm:hidden">Importar</span>
              </button>
            )}
          </div>
        </div>
        </div>
      </div>

      {/* Subview 1: Balance de Situación (PGC España — RD 1514/2007 y RD 1515/2007) */}
      {subView === 'balance' && (() => {
        const renderBalanceEpigrafeItems = (
          items: PgcBalanceSheetItem[],
          emptyMessage: string
        ) => {
          if (!items || items.length === 0) {
            return (
              <p className="py-3 text-[13px] text-[#86868B] italic">
                {emptyMessage}
              </p>
            );
          }

          return (
            <div className="divide-y divide-black/[0.04]">
              {items.map((item) => {
                const subAccounts = item.accounts ?? [];
                const hasBreakdown = subAccounts.length > 0;
                const isExpanded = Boolean(expandedBalanceCodes[item.code]);

                return (
                  <div key={item.code} className="py-1">
                    {hasBreakdown ? (
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleBalanceEpigrafe(item.code)}
                        className="flex w-full items-center justify-between gap-3 rounded-xl px-1.5 py-2.5 text-left text-[14px] transition-colors hover:bg-[#F5F5F7]/80"
                      >
                        <span className="flex items-start gap-2 min-w-0 text-[#1D1D1F]">
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-[#0071E3] mt-0.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#86868B] mt-0.5" aria-hidden="true" />
                          )}
                          <span className="min-w-0">
                            <span className="font-mono text-[12px] font-semibold text-[#0071E3] mr-2">
                              {item.epigrafe}
                            </span>
                            <span className="font-medium text-[#1D1D1F]">{item.label}</span>
                            <span className="ml-2 inline-flex items-center rounded-md bg-black/[0.04] px-1.5 py-0.5 text-[10.5px] font-medium text-[#6E6E73] tabular-nums">
                              {subAccounts.length} {subAccounts.length === 1 ? 'cta.' : 'ctas.'}
                            </span>
                          </span>
                        </span>
                        <span
                          className={`tabular-nums font-medium shrink-0 ${
                            item.amount < 0 ? 'text-[#C92A2A]' : 'text-[#1D1D1F]'
                          }`}
                        >
                          {formatCurrency(item.amount)}
                        </span>
                      </button>
                    ) : (
                      <div className="flex items-center justify-between gap-4 px-1.5 py-2.5 text-[14px]">
                        <span className="text-[#1D1D1F]">
                          <span className="font-mono text-[12px] font-semibold text-[#86868B] mr-2">
                            {item.epigrafe}
                          </span>
                          {item.label}
                        </span>
                        <span className="tabular-nums font-medium text-[#1D1D1F] shrink-0">
                          {formatCurrency(item.amount)}
                        </span>
                      </div>
                    )}

                    {hasBreakdown && isExpanded && (
                      <div className="mb-2 ml-6 mt-1 rounded-xl bg-[#F5F5F7]/80 px-3 py-2 space-y-1.5 border border-black/[0.04]">
                        {subAccounts.map((sub, subIdx) => (
                          <div
                            key={`${item.code}-${sub.accountCode}-${subIdx}`}
                            className="flex items-center justify-between gap-3 text-[12.5px]"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setLedgerAccountFilter(sub.accountCode);
                                setSelectedAccountCodeState(sub.accountCode);
                                handleSubViewChange('mayor');
                              }}
                              title={`Ver Libro Mayor de la cuenta ${sub.accountCode}`}
                              className="flex items-center gap-2 min-w-0 text-left text-[#6E6E73] hover:text-[#0071E3] transition-colors"
                            >
                              <span className="font-mono text-[11.5px] font-medium text-[#0071E3] tabular-nums shrink-0">
                                {sub.accountCode}
                              </span>
                              <span className="truncate">{sub.accountName}</span>
                            </button>
                            <span
                              className={`tabular-nums font-medium shrink-0 ${
                                sub.amount < 0 ? 'text-[#C92A2A]' : 'text-[#1D1D1F]'
                              }`}
                            >
                              {formatCurrency(sub.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        };

        return (
          <div className="space-y-5">
            {/* Balance status banner */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white px-6 py-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <div className="flex items-center gap-2.5 text-[14px]">
                {snapshot.balanceSheet.isBalanced ? (
                  <CheckCircle2 className="h-4 w-4 text-[#1D7A3F] shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-[#D70015] shrink-0" aria-hidden="true" />
                )}
                <span className="font-medium text-[#1D1D1F]">
                  {snapshot.balanceSheet.isBalanced
                    ? 'Cuadre contable oficial PGC verificado'
                    : 'Descuadre contable detectado'}
                </span>
                <span className="text-[#6E6E73] hidden sm:inline">
                  · Ejercicio {selectedYear} (
                  {selectedPeriod === 'ALL' ? 'Anual' : `Acumulado hasta ${selectedPeriod}`})
                </span>
              </div>
              <p className="text-[13px] tabular-nums text-[#6E6E73]">
                Activo = Patrimonio Neto + Pasivo:{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(snapshot.balanceSheet.totalActivo)}
                </strong>
              </p>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 items-start">
              {/* TARJETA IZQUIERDA: ACTIVO */}
              <section className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                <div className="flex items-baseline justify-between pb-4 border-b border-black/[0.06]">
                  <div>
                    <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                      Activo
                    </h2>
                    <p className="text-[11.5px] text-[#86868B] mt-0.5">
                      Estructura oficial PGC · Haz clic en cada epígrafe para ver sus cuentas
                    </p>
                  </div>
                  <span className="text-[18px] font-semibold tabular-nums text-[#1D1D1F]">
                    {formatCurrency(snapshot.balanceSheet.totalActivo)}
                  </span>
                </div>

                {/* Bloque A: Activo no corriente */}
                <div className="mt-5">
                  <div className="flex items-center justify-between text-[12px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-2">
                    <span>A) Activo no corriente</span>
                    <span className="tabular-nums text-[13px] text-[#1D1D1F]">
                      {formatCurrency(snapshot.balanceSheet.totalActivoNoCorriente)}
                    </span>
                  </div>
                  {renderBalanceEpigrafeItems(
                    snapshot.balanceSheet.activoNoCorriente,
                    'Sin inmovilizado ni inversiones a largo plazo'
                  )}
                </div>

                {/* Bloque B: Activo corriente */}
                <div className="mt-6 pt-5 border-t border-black/[0.06]">
                  <div className="flex items-center justify-between text-[12px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-2">
                    <span>B) Activo corriente</span>
                    <span className="tabular-nums text-[13px] text-[#1D1D1F]">
                      {formatCurrency(snapshot.balanceSheet.totalActivoCorriente)}
                    </span>
                  </div>
                  {renderBalanceEpigrafeItems(
                    snapshot.balanceSheet.activoCorriente,
                    'Sin activos corrientes registrados'
                  )}
                </div>
              </section>

              {/* TARJETA DERECHA: PATRIMONIO NETO Y PASIVO */}
              <section className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                <div className="flex items-baseline justify-between pb-4 border-b border-black/[0.06]">
                  <div>
                    <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                      Patrimonio Neto y Pasivo
                    </h2>
                    <p className="text-[11.5px] text-[#86868B] mt-0.5">
                      Financiación propia y ajena · Real Decreto 1514/2007 y 1515/2007
                    </p>
                  </div>
                  <span className="text-[18px] font-semibold tabular-nums text-[#1D1D1F]">
                    {formatCurrency(snapshot.balanceSheet.totalPasivoYPatrimonio)}
                  </span>
                </div>

                {/* Bloque A: Patrimonio Neto */}
                <div className="mt-5">
                  <div className="flex items-center justify-between text-[12px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-2">
                    <span>A) Patrimonio Neto</span>
                    <span className="tabular-nums text-[13px] text-[#1D1D1F]">
                      {formatCurrency(snapshot.balanceSheet.totalPatrimonioNeto)}
                    </span>
                  </div>
                  {renderBalanceEpigrafeItems(
                    snapshot.balanceSheet.patrimonioNeto,
                    'Sin fondos propios ni resultados acumulados'
                  )}
                </div>

                {/* Bloque B: Pasivo no corriente (siempre visible) */}
                <div className="mt-6 pt-5 border-t border-black/[0.06]">
                  <div className="flex items-center justify-between text-[12px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-2">
                    <span>B) Pasivo no corriente</span>
                    <span className="tabular-nums text-[13px] text-[#1D1D1F]">
                      {formatCurrency(snapshot.balanceSheet.totalPasivoNoCorriente)}
                    </span>
                  </div>
                  {renderBalanceEpigrafeItems(
                    snapshot.balanceSheet.pasivoNoCorriente,
                    'Sin deudas o provisiones a largo plazo'
                  )}
                </div>

                {/* Bloque C: Pasivo corriente */}
                <div className="mt-6 pt-5 border-t border-black/[0.06]">
                  <div className="flex items-center justify-between text-[12px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-2">
                    <span>C) Pasivo corriente</span>
                    <span className="tabular-nums text-[13px] text-[#1D1D1F]">
                      {formatCurrency(snapshot.balanceSheet.totalPasivoCorriente)}
                    </span>
                  </div>
                  {renderBalanceEpigrafeItems(
                    snapshot.balanceSheet.pasivoCorriente,
                    'Sin deudas ni acreedores a corto plazo'
                  )}
                </div>
              </section>
            </div>
          </div>
        );
      })()}

      {/* Subview 2: Pérdidas y Ganancias (P&L) */}
      {subView === 'pyg' && (
        <div className="space-y-6">
          {/* Top KPIs Summary */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <span className="text-[12px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                Ingresos Explotación
              </span>
              <p className="mt-2 text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F]">
                {formatCurrency(snapshot.profitAndLoss.operatingRevenue)}
              </p>
              <p className="mt-1 text-[12px] text-[#86868B]">Cuentas Grupo 7</p>
            </div>

            <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <span className="text-[12px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                Gastos Explotación
              </span>
              <p className="mt-2 text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F]">
                {formatCurrency(snapshot.profitAndLoss.operatingExpenses)}
              </p>
              <p className="mt-1 text-[12px] text-[#86868B]">Cuentas Grupo 6 (inc. IVA no deducible)</p>
            </div>

            <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <span className="text-[12px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                Resultado Operativo
              </span>
              <p
                className={`mt-2 text-[26px] font-semibold tracking-[-0.03em] tabular-nums ${
                  snapshot.profitAndLoss.netOperatingProfit >= 0 ? 'text-[#1D7A3F]' : 'text-[#D70015]'
                }`}
              >
                {formatCurrency(snapshot.profitAndLoss.netOperatingProfit)}
              </p>
              <p className="mt-1 text-[12px] text-[#86868B]">Beneficio de Explotación</p>
            </div>

            <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <span className="text-[12px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                Margen Neto
              </span>
              <p className="mt-2 text-[26px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F]">
                {snapshot.profitAndLoss.netMarginPct.toFixed(1)}%
              </p>
              <p className="mt-1 text-[12px] text-[#86868B]">Sobre Ingresos Netos</p>
            </div>
          </div>

          {/* Breakdown columns */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Ingresos Grupo 7 */}
            <section className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <div className="flex items-center justify-between pb-4 border-b border-black/[0.06]">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-5 w-5 text-[#1D7A3F]" aria-hidden="true" />
                  <h2 className="text-[17px] font-semibold text-[#1D1D1F]">
                    Ingresos (Grupo 7 PGC)
                  </h2>
                </div>
                <span className="font-semibold tabular-nums text-[#1D1D1F]">
                  {formatCurrency(snapshot.profitAndLoss.operatingRevenue)}
                </span>
              </div>
              <div className="divide-y divide-black/[0.04] mt-3">
                {snapshot.profitAndLoss.revenueBreakdown.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[#86868B]">
                    No se han registrado facturas emitidas en este periodo.
                  </p>
                ) : (
                  snapshot.profitAndLoss.revenueBreakdown.map((row) => (
                    <div key={row.code} className="flex items-center justify-between py-3 text-[14px]">
                      <div>
                        <span className="font-mono text-[12px] text-[#86868B] mr-2">
                          {row.code}
                        </span>
                        <span className="text-[#1D1D1F] font-medium">{row.name}</span>
                      </div>
                      <span className="font-semibold tabular-nums text-[#1D1D1F]">
                        {formatCurrency(row.amount)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Gastos Grupo 6 */}
            <section className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <div className="flex items-center justify-between pb-4 border-b border-black/[0.06]">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5 text-[#0071E3]" aria-hidden="true" />
                  <h2 className="text-[17px] font-semibold text-[#1D1D1F]">
                    Gastos (Grupo 6 PGC)
                  </h2>
                </div>
                <span className="font-semibold tabular-nums text-[#1D1D1F]">
                  {formatCurrency(snapshot.profitAndLoss.operatingExpenses)}
                </span>
              </div>
              <div className="divide-y divide-black/[0.04] mt-3">
                {snapshot.profitAndLoss.expenseBreakdown.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[#86868B]">
                    No se han registrado facturas recibidas en este periodo.
                  </p>
                ) : (
                  snapshot.profitAndLoss.expenseBreakdown.map((row) => (
                    <div key={row.code} className="flex items-center justify-between py-3 text-[14px]">
                      <div>
                        <span className="font-mono text-[12px] text-[#86868B] mr-2">
                          {row.code}
                        </span>
                        <span className="text-[#1D1D1F] font-medium">{row.name}</span>
                      </div>
                      <span className="font-semibold tabular-nums text-[#1D1D1F]">
                        {formatCurrency(row.amount)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Subview 3: Sumas y Saldos (Trial Balance) */}
      {subView === 'trial' && (
        <div className="space-y-4">
          {/* Trial Balance verification banner + Account Search Filter */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between rounded-2xl bg-white px-6 py-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
            <div className="flex items-center gap-2.5 text-[14px]">
              {snapshot.trialBalance.isBalanced ? (
                <CheckCircle2 className="h-4 w-4 text-[#1D7A3F] shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="h-4 w-4 text-[#D70015] shrink-0" aria-hidden="true" />
              )}
              <span className="font-medium text-[#1D1D1F]">
                {snapshot.trialBalance.isBalanced
                  ? 'Partida doble cuadrada: Sumas y Saldos verificados según PGC (Debe = Haber)'
                  : 'Descuadre en Sumas y Saldos detectado'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 rounded-xl bg-[#F5F5F7] px-3 py-2 text-[12.5px] font-medium text-[#1D1D1F] border border-black/[0.04] cursor-pointer select-none hover:bg-black/[0.05] transition-colors">
                <input
                  type="checkbox"
                  checked={groupByParent3}
                  onChange={(e) => setGroupByParent3(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#0071E3] cursor-pointer"
                />
                <span>Agrupar por cuenta PGC (3 dígitos)</span>
              </label>
              <div className="w-full sm:w-80">
                <AccountSearchCombobox
                  value={trialAccountFilter}
                  onChange={(code) => setTrialAccountFilter(code)}
                  accounts={ledgerComboboxAccounts}
                  clients={clients}
                  suppliers={suppliers}
                  includeStandardPgc={false}
                  allowClear={true}
                  emptyOptionLabel="Todas las cuentas del balance"
                  placeholder="Filtrar por cuenta, cliente, proveedor o NIF…"
                  ariaLabel="Filtrar Sumas y Saldos por cuenta o contacto"
                />
              </div>
              <p className="text-[13px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                Total Sumas:{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(snapshot.trialBalance.totalDebit)}
                </strong>
              </p>
            </div>
          </div>

          {/* Trial Balance Table */}
          <div className="rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-black/[0.02] border-b border-black/[0.05] text-[11px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                    <th className="py-3 px-4 w-24">Cuenta</th>
                    <th className="py-3 px-4">Denominación</th>
                    <th className="py-3 px-4 text-right w-28">Sumas Debe</th>
                    <th className="py-3 px-4 text-right w-28">Sumas Haber</th>
                    <th className="py-3 px-4 text-right w-28">Saldo Deudor</th>
                    <th className="py-3 px-4 text-right w-28">Saldo Acreedor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.03]">
                  {filteredTrialBalanceRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-[#86868B]">
                        No hay movimientos registrados para el filtro seleccionado.
                      </td>
                    </tr>
                  ) : (
                    filteredTrialBalanceRows.map((row) => {
                      const matchedClient = matchClientForAccount(
                        row.accountCode,
                        row.accountName,
                        clients || [],
                        undefined,
                        customRules
                      );
                      return (
                        <tr
                          key={row.accountCode}
                          onClick={() => {
                            setSelectedAccountCodeState(row.accountCode);
                            setLedgerAccountFilter(row.accountCode);
                            handleSubViewChange('mayor');
                          }}
                          title="Abrir extracto en Libro Mayor"
                          className="hover:bg-black/[0.015] transition-colors cursor-pointer"
                        >
                          <td className="py-2.5 px-4 font-mono font-medium text-[#0071E3]">
                            {row.accountCode}
                          </td>
                          <td className="py-2.5 px-4 text-[#1D1D1F]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{row.accountName}</span>
                              {matchedClient && onOpenClientDashboard && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenClientDashboard(matchedClient);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-[#0071E3]/[0.08] px-2 py-0.5 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                                >
                                  <User className="h-3 w-3" aria-hidden="true" />
                                  <span>Ver ficha cliente</span>
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-[#1D1D1F]">
                            {row.sumDebit > 0 ? formatCurrency(row.sumDebit) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-[#1D1D1F]">
                            {row.sumCredit > 0 ? formatCurrency(row.sumCredit) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums font-medium text-[#1D7A3F]">
                            {row.debitBalance > 0 ? formatCurrency(row.debitBalance) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums font-medium text-[#0071E3]">
                            {row.creditBalance > 0 ? formatCurrency(row.creditBalance) : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-black/[0.025] border-t border-black/[0.08] font-semibold text-[#1D1D1F]">
                    <td colSpan={2} className="py-3 px-4 text-[13px]">
                      Totales del Balance de Comprobación
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {formatCurrency(snapshot.trialBalance.totalDebit)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {formatCurrency(snapshot.trialBalance.totalCredit)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#1D7A3F]">
                      {formatCurrency(snapshot.trialBalance.totalDebitBalance)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#0071E3]">
                      {formatCurrency(snapshot.trialBalance.totalCreditBalance)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Subview 4: Libro Mayor */}
      {subView === 'mayor' && (
        <div className="space-y-5">
          {/* Controls: Smart Account/Contact Combobox, Search, CSV Downloads */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-1 flex-col sm:flex-row gap-3">
              {/* Smart Account & Contact Combobox */}
              <div className="sm:w-96">
                <AccountSearchCombobox
                  value={currentAccountCode}
                  selectedLabel={currentLedgerAccount?.accountName}
                  onChange={(code) => {
                    const cleanLen = code.replace(/[\s.]/g, '').trim().length;
                    if (cleanLen > 3 && groupByParent3) {
                      setGroupByParent3(false);
                    }
                    setSelectedAccountCodeState(code);
                    setLedgerAccountFilter(code);
                  }}
                  accounts={ledgerComboboxAccounts}
                  clients={clients}
                  suppliers={suppliers}
                  includeStandardPgc={false}
                  placeholder="Buscar cuenta PGC (430, 572…), cliente, proveedor o NIF…"
                  ariaLabel="Seleccionar cuenta contable en Libro Mayor"
                />
              </div>

              {/* Text Search within Ledger */}
              <div className="relative flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86868B]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  aria-label="Buscar movimientos en el Libro Mayor"
                  placeholder="Buscar concepto o documento…"
                  className="w-full rounded-xl bg-white py-2.5 pl-10 pr-4 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none"
                />
              </div>
            </div>

            {/* Grouping toggle + New Subaccount + CSV Export Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {onSaveCustomAccountName && (
                <button
                  type="button"
                  onClick={() =>
                    setAccountModalState({
                      mode: 'create',
                      code: currentAccountCode ? currentAccountCode.slice(0, 2) : '',
                      name: '',
                      reclassifyToCode: '',
                      reclassifyToName: '',
                      selectedEntryIds: [],
                      applyReclassify: false,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2.5 text-[13px] font-medium text-[#0071E3] shadow-sm border border-[#0071E3]/25 hover:bg-[#EEF6FF] transition-colors"
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t('acc_new_subaccount')}</span>
                </button>
              )}
              <label className="inline-flex items-center gap-2 rounded-xl bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#1D1D1F] shadow-sm border border-black/[0.08] cursor-pointer select-none hover:bg-[#F5F5F7] transition-colors">
                <input
                  type="checkbox"
                  checked={groupByParent3}
                  onChange={(e) => setGroupByParent3(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#0071E3] cursor-pointer"
                />
                <span>{t('acc_group_3digits')}</span>
              </label>

              <button
                type="button"
                onClick={() =>
                  downloadGeneralLedgerCsv(
                    generalLedger,
                    currentAccountCode,
                    `Libro_Mayor_${currentAccountCode}_${selectedYear}_${selectedPeriod}.csv`
                  )
                }
                disabled={!currentLedgerAccount || currentLedgerAccount.movements.length === 0}
                className="inline-flex items-center gap-2 rounded-xl bg-white px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-sm border border-black/[0.08] hover:bg-[#F5F5F7] transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
              >
                <Download className="h-4 w-4 text-[#6E6E73]" aria-hidden="true" />
                <span>{t('acc_export_account_csv')}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadGeneralLedgerCsv(
                    generalLedger,
                    undefined,
                    `Libro_Mayor_Completo_${selectedYear}_${selectedPeriod}.csv`
                  )
                }
                disabled={generalLedger.accounts.length === 0}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('acc_export_all_ledger')}</span>
              </button>
            </div>
          </div>

          {!currentLedgerAccount ? (
            <div className="rounded-2xl bg-white p-12 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <BookOpen className="mx-auto h-8 w-8 text-[#86868B] mb-2" aria-hidden="true" />
              <p className="text-[15px] font-semibold text-[#1D1D1F]">
                No hay movimientos en el Libro Mayor
              </p>
              <p className="mt-1 text-[13px] text-[#6E6E73] max-w-md mx-auto">
                Registra facturas o gastos en el período seleccionado para consultar el extracto de cuentas contables.
              </p>
            </div>
          ) : (
            <>
              {/* Account Title & KPI Cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                  <p className="text-[12px] font-medium text-[#6E6E73] uppercase tracking-wider">
                    Total Sumas Debe
                  </p>
                  <p className="mt-2 text-[24px] font-semibold tracking-[-0.02em] tabular-nums text-[#1D1D1F]">
                    {formatCurrency(currentLedgerAccount.totalDebit)}
                  </p>
                  <p className="mt-1 text-[12px] text-[#86868B]">Cargos contabilizados</p>
                </div>

                <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                  <p className="text-[12px] font-medium text-[#6E6E73] uppercase tracking-wider">
                    Total Sumas Haber
                  </p>
                  <p className="mt-2 text-[24px] font-semibold tracking-[-0.02em] tabular-nums text-[#1D1D1F]">
                    {formatCurrency(currentLedgerAccount.totalCredit)}
                  </p>
                  <p className="mt-1 text-[12px] text-[#86868B]">Abonos contabilizados</p>
                </div>

                <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                  <div className="flex items-center justify-between">
                    <p className="text-[12px] font-medium text-[#6E6E73] uppercase tracking-wider">
                      Saldo Vivo / Final
                    </p>
                    <StatusBadge
                      label={
                        currentLedgerAccount.closingBalanceType === 'D'
                          ? 'Saldo Deudor'
                          : currentLedgerAccount.closingBalanceType === 'H'
                          ? 'Saldo Acreedor'
                          : 'Saldada / Cero'
                      }
                      tone={
                        currentLedgerAccount.closingBalanceType === 'D'
                          ? 'accent'
                          : currentLedgerAccount.closingBalanceType === 'H'
                          ? 'warning'
                          : 'success'
                      }
                    />
                  </div>
                  <p className="mt-2 text-[24px] font-semibold tracking-[-0.02em] tabular-nums text-[#1D1D1F]">
                    {formatCurrency(currentLedgerAccount.closingBalance)}
                  </p>
                  <p className="mt-1 text-[12px] text-[#86868B]">
                    Cuenta {currentLedgerAccount.accountCode} · {currentLedgerAccount.movements.length} movimientos
                  </p>
                </div>
              </div>

              {/* Movements Table */}
              <div className="rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03] overflow-hidden">
                <div className="px-5 py-4 border-b border-black/[0.05] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15px] font-semibold text-[#1D1D1F]">
                        Extracto Cronológico · {currentLedgerAccount.accountCode} - {currentLedgerAccount.accountName}
                      </h3>
                      {(onSaveCustomAccountName || onReclassifyLedgerMovements) && (
                        <button
                          type="button"
                          onClick={() =>
                            setAccountModalState({
                              mode: 'edit',
                              code: currentLedgerAccount.accountCode,
                              name: currentLedgerAccount.accountName,
                              reclassifyToCode: '',
                              reclassifyToName: '',
                              selectedEntryIds: [],
                              applyReclassify: false,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2.5 py-1 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                        >
                          <Pencil className="h-3 w-3 text-[#0071E3]" aria-hidden="true" />
                          <span>{t('acc_edit_account')}</span>
                        </button>
                      )}
                      {onSaveCustomAccountName && (
                        <button
                          type="button"
                          onClick={() =>
                            setAccountModalState({
                              mode: 'create',
                              code: currentLedgerAccount.accountCode.slice(0, 3),
                              name: '',
                              reclassifyToCode: '',
                              reclassifyToName: '',
                              selectedEntryIds: [],
                              applyReclassify: false,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-[#EEF6FF] px-2.5 py-1 text-[11.5px] font-medium text-[#0071E3] hover:bg-[#E1EFFE] transition-colors"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                          <span>Crear subcuenta en {currentLedgerAccount.accountCode}</span>
                        </button>
                      )}
                    </div>
                    <p className="text-[12px] text-[#6E6E73] mt-0.5">
                      Mostrando {filteredLedgerMovements.length} de {currentLedgerAccount.movements.length} movimientos
                    </p>
                  </div>
                  {(() => {
                    const matchedClient = matchClientForAccount(
                      currentLedgerAccount.accountCode,
                      currentLedgerAccount.accountName,
                      clients || [],
                      undefined,
                      customRules
                    );
                    if (!matchedClient || !onOpenClientDashboard) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => onOpenClientDashboard(matchedClient)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3]/[0.09] px-3 py-1.5 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                      >
                        <User className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ver ficha cliente</span>
                      </button>
                    );
                  })()}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="bg-black/[0.02] border-b border-black/[0.05] text-[11px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                        <th className="py-3 px-4 w-28">Fecha</th>
                        <th className="py-3 px-3 w-24">Asiento</th>
                        <th className="py-3 px-3 w-32">Documento</th>
                        <th className="py-3 px-4">Concepto</th>
                        <th className="py-3 px-4 text-right w-28">Debe</th>
                        <th className="py-3 px-4 text-right w-28">Haber</th>
                        <th className="py-3 px-4 text-right w-32">Saldo Acumulado</th>
                        <th className="py-3 px-3 text-center w-16">D/H</th>
                        <th className="py-3 px-3 text-right w-24">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.03]">
                      {filteredLedgerMovements.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-12 text-center text-[#86868B]">
                            No hay movimientos que coincidan con la búsqueda.
                          </td>
                        </tr>
                      ) : (
                        filteredLedgerMovements.map((m) => {
                          const isManualMovement =
                            m.isManual || m.sourceType === 'manual' || m.sourceType === 'imported';
                          const isIssuedSource = m.sourceType === 'emitida' || m.sourceType === 'cobro';
                          const isReceivedSource = m.sourceType === 'recibida' || m.sourceType === 'pago';

                          return (
                            <tr key={m.id} className="hover:bg-black/[0.01] transition-colors">
                              <td className="py-2.5 px-4 tabular-nums text-[#6E6E73] whitespace-nowrap">
                                {formatDateES(m.date)}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[12px] font-medium text-[#0071E3] whitespace-nowrap">
                                #{m.entryNumber}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[12px] text-[#1D1D1F] whitespace-nowrap">
                                {m.documentNumber || '—'}
                              </td>
                              <td className="py-2.5 px-4 text-[#1D1D1F] max-w-md truncate">
                                {m.concept}
                              </td>
                              <td className="py-2.5 px-4 text-right tabular-nums font-medium text-[#1D1D1F] whitespace-nowrap">
                                {m.debe > 0 ? formatCurrency(m.debe) : '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right tabular-nums font-medium text-[#1D1D1F] whitespace-nowrap">
                                {m.haber > 0 ? formatCurrency(m.haber) : '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-[#1D1D1F] whitespace-nowrap">
                                {formatCurrency(m.runningBalance)}
                              </td>
                              <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center justify-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                                    m.balanceType === 'D'
                                      ? 'bg-[#EBF5FF] text-[#0071E3]'
                                      : m.balanceType === 'H'
                                      ? 'bg-[#FFF8E6] text-[#B25E00]'
                                      : 'bg-black/[0.04] text-[#86868B]'
                                  }`}
                                >
                                  {m.balanceType}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  {isManualMovement && onReclassifyLedgerMovements && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingMovementAccount({
                                          entryId: m.entryId,
                                          fromCode: currentLedgerAccount.accountCode,
                                          targetCode: currentLedgerAccount.accountCode,
                                          targetName: currentLedgerAccount.accountName,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#EEF6FF] px-2 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#E1EFFE] transition-colors"
                                      title="Cambiar cuenta/subcuenta de este movimiento"
                                    >
                                      <span>Cuenta</span>
                                    </button>
                                  )}
                                  {isManualMovement && onUpdateManualEntry ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditManualEntry(m.entryId)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2 py-1 text-[11px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                                      title="Editar asiento contable"
                                    >
                                      <Pencil className="h-3 w-3 text-[#0071E3]" />
                                      Editar
                                    </button>
                                  ) : isIssuedSource && onEditIssuedInvoice && m.sourceRecordId ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenSourceDocument(m.sourceType, m.sourceRecordId)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                                      title="Editar factura origen"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      Factura
                                    </button>
                                  ) : isReceivedSource && onEditReceivedInvoice && m.sourceRecordId ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenSourceDocument(m.sourceType, m.sourceRecordId)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                                      title="Editar gasto origen"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      Gasto
                                    </button>
                                  ) : (
                                    <span className="text-[11px] text-[#86868B]">—</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="bg-black/[0.025] border-t border-black/[0.08] font-semibold text-[#1D1D1F]">
                        <td colSpan={4} className="py-3 px-4 text-[13px]">
                          Totales acumulados de la cuenta {currentLedgerAccount.accountCode}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums">
                          {formatCurrency(currentLedgerAccount.totalDebit)}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums">
                          {formatCurrency(currentLedgerAccount.totalCredit)}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums text-[#0071E3]">
                          {formatCurrency(currentLedgerAccount.closingBalance)}
                        </td>
                        <td className="py-3 px-3 text-center font-mono text-[12px] font-bold text-[#0071E3]">
                          {currentLedgerAccount.closingBalanceType}
                        </td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Subview 5: Libro Diario */}
      {subView === 'diario' && (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-1 flex-col sm:flex-row gap-3">
              {/* Smart Account / Contact Filter */}
              <div className="sm:w-80">
                <AccountSearchCombobox
                  value={journalAccountFilter}
                  onChange={(code) => setJournalAccountFilter(code)}
                  accounts={ledgerComboboxAccounts}
                  clients={clients}
                  suppliers={suppliers}
                  includeStandardPgc={false}
                  allowClear={true}
                  emptyOptionLabel="Todas las cuentas y contactos"
                  placeholder="Filtrar por cuenta, cliente, proveedor o NIF…"
                  ariaLabel="Filtrar Libro Diario por cuenta o contacto"
                />
              </div>

              <div className="relative flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86868B]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={journalSearch}
                  onChange={(e) => setJournalSearch(e.target.value)}
                  aria-label="Buscar en Libro Diario"
                  placeholder="Buscar por factura, cuenta PGC o concepto…"
                  className="w-full rounded-xl bg-white py-2.5 pl-10 pr-4 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <p className="text-[13px] text-[#6E6E73] tabular-nums hidden sm:inline">
                {filteredJournalEntries.length} {t('acc_entries_generated')}
              </p>
              <button
                type="button"
                onClick={() =>
                  setJournalDateSort((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-sm border border-black/[0.08] hover:bg-[#F5F5F7] transition-colors"
                title="Cambiar orden cronológico del Libro Diario"
              >
                <ArrowUpDown className="h-3.5 w-3.5 text-[#0071E3]" aria-hidden="true" />
                <span>
                  {journalDateSort === 'asc' ? t('acc_sort_date_asc') : t('acc_sort_date_desc')}
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadJournalCsv(
                    snapshot.journalEntries,
                    `Libro_Diario_${selectedYear}_${selectedPeriod}.csv`
                  )
                }
                disabled={snapshot.journalEntries.length === 0}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('acc_export_journal_csv')}</span>
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {filteredJournalEntries.length === 0 ? (
              <div className="rounded-2xl bg-white p-12 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                <BookOpen className="mx-auto h-8 w-8 text-[#86868B] mb-2" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-[#1D1D1F]">
                  No hay asientos contables registrados
                </p>
                <p className="mt-1 text-[13px] text-[#6E6E73] max-w-md mx-auto">
                  Los asientos del Libro Diario se generarán automáticamente conforme emitas facturas o registres gastos deducibles.
                </p>
              </div>
            ) : (
              filteredJournalEntries.map((entry) => {
                const isManualEntry =
                  entry.isManual || entry.sourceType === 'manual' || entry.sourceType === 'imported';
                const isIssuedSource = entry.sourceType === 'emitida' || entry.sourceType === 'cobro';
                const isReceivedSource = entry.sourceType === 'recibida' || entry.sourceType === 'pago';
                const cleanEntryId = entry.id.startsWith('man-') ? entry.id.slice(4) : entry.id;
                const rawDuplicateReason =
                  duplicateFlags.journal[entry.id] || duplicateFlags.journal[cleanEntryId];
                const duplicateDetail =
                  duplicateFlags.journalDetails[entry.id] || duplicateFlags.journalDetails[cleanEntryId];
                const clusterIds = duplicateDetail?.matchedEntryIds?.length
                  ? duplicateDetail.matchedEntryIds
                  : [entry.id];
                const duplicateReason =
                  rawDuplicateReason &&
                  !isDuplicateClusterDismissed('journal', clusterIds, dismissedDuplicateKeys)
                    ? rawDuplicateReason
                    : undefined;

                return (
                  <div key={entry.id} id={`journal-entry-${entry.id}`} className="space-y-3">
                  <article
                    className={`rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border ${
                      duplicateReason ? 'border-[#FFB8B8]' : 'border-black/[0.03]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-black/[0.05]">
                      <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                        <span className="font-mono font-semibold text-[#0071E3]">
                          Asiento #{entry.entryNumber}
                        </span>
                        <span className="text-[#86868B]" aria-hidden="true">
                          ·
                        </span>
                        <span className="tabular-nums text-[#6E6E73]">
                          {formatDateES(entry.date)}
                        </span>
                        <span className="text-[#86868B]" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-medium text-[#1D1D1F]">{entry.concept}</span>
                        {duplicateReason && (
                          <button
                            type="button"
                            onClick={() => handleOpenDuplicateCompare(entry, duplicateReason)}
                            title="Pulsar para ver ambos asientos duplicados a la vez en pantalla"
                            className="inline-flex items-center gap-1 rounded-full bg-[#FFF2F2] border border-[#FFB8B8] px-2.5 py-0.5 text-[11px] font-semibold text-[#C92A2A] cursor-pointer hover:bg-[#FFE3E3] hover:border-[#F08C8C] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C92A2A]/30"
                          >
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            Posible duplicado · Comparar
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {entry.sourceType === 'manual' && (
                          <span className="inline-flex items-center rounded-md bg-[#0071E3]/10 px-2 py-0.5 font-medium text-[11px] text-[#0071E3]">
                            Manual
                          </span>
                        )}
                        {entry.sourceType === 'imported' && (
                          <span className="inline-flex items-center rounded-md bg-[#FFF8E6] px-2 py-0.5 font-medium text-[11px] text-[#B25E00]">
                            Importado
                          </span>
                        )}
                        {entry.activity && (
                          <span className="text-[12px] text-[#6E6E73]">{entry.activity}</span>
                        )}

                        {isManualEntry && onUpdateManualEntry && (
                          <button
                            type="button"
                            onClick={() => handleOpenEditManualEntry(entry.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2.5 py-1 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                            title="Editar asiento contable"
                          >
                            <Pencil className="h-3.5 w-3.5 text-[#0071E3]" />
                            Editar
                          </button>
                        )}

                        {!isManualEntry && isIssuedSource && onEditIssuedInvoice && entry.sourceRecordId && (
                          <button
                            type="button"
                            onClick={() => handleOpenSourceDocument(entry.sourceType, entry.sourceRecordId)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                            title="Editar factura origen"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Editar factura origen
                          </button>
                        )}

                        {!isManualEntry && isReceivedSource && onEditReceivedInvoice && entry.sourceRecordId && (
                          <button
                            type="button"
                            onClick={() => handleOpenSourceDocument(entry.sourceType, entry.sourceRecordId)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                            title="Editar gasto origen"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Editar gasto origen
                          </button>
                        )}

                        {isManualEntry && onDeleteManualEntry && (
                          <button
                            type="button"
                            title="Eliminar asiento manual"
                            onClick={async () => {
                              if (window.confirm(`¿Estás seguro de eliminar el asiento #${entry.entryNumber} (${entry.concept})?`)) {
                                const cleanId = entry.id.startsWith('man-') ? entry.id.replace(/^man-/, '') : entry.id;
                                await onDeleteManualEntry(cleanId);
                              }
                            }}
                            className="ml-0.5 p-1 rounded-lg text-[#86868B] hover:text-[#D32F2F] hover:bg-[#FFF0F0] transition-colors"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-left border-collapse text-[13px]">
                        <thead>
                          <tr className="text-[11px] font-medium text-[#86868B]">
                            <th className="py-1.5 pr-4 font-medium w-20">Cuenta</th>
                            <th className="py-1.5 px-2 font-medium">Descripción</th>
                            <th className="py-1.5 px-2 font-medium text-right w-32">Debe</th>
                            <th className="py-1.5 pl-2 font-medium text-right w-32">Haber</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-black/[0.03]">
                          {entry.lines.map((line, idx) => {
                            const matchedClient = matchClientForAccount(
                              line.accountCode,
                              line.accountName,
                              clients || [],
                              entry.concept,
                              customRules
                            );
                            return (
                              <tr key={`${entry.id}-${idx}`}>
                                <td className="py-2 pr-4 font-mono text-[12px] text-[#6E6E73]">
                                  {line.accountCode}
                                </td>
                                <td className="py-2 px-2 text-[#1D1D1F]">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span>{line.accountName}</span>
                                    {matchedClient && onOpenClientDashboard && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenClientDashboard(matchedClient)}
                                        className="inline-flex items-center gap-1 rounded-md bg-[#0071E3]/[0.08] px-2 py-0.5 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                                      >
                                        <User className="h-3 w-3" aria-hidden="true" />
                                        <span>Ver ficha cliente</span>
                                      </button>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-right tabular-nums font-medium text-[#1D1D1F]">
                                  {line.debe > 0 ? formatCurrency(line.debe) : '—'}
                                </td>
                                <td className="py-2 pl-2 text-right tabular-nums font-medium text-[#1D1D1F]">
                                  {line.haber > 0 ? formatCurrency(line.haber) : '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="border-t border-black/[0.06] font-semibold text-[#1D1D1F]">
                            <td colSpan={2} className="pt-2.5 text-[12px] text-[#6E6E73]">
                              Totales del asiento
                            </td>
                            <td className="pt-2.5 px-2 text-right tabular-nums">
                              {formatCurrency(entry.totalDebe)}
                            </td>
                            <td className="pt-2.5 pl-2 text-right tabular-nums">
                              {formatCurrency(entry.totalHaber)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </article>
                  {duplicateCompareGroup?.focusEntryId === entry.id &&
                    comparedDuplicateEntries.length > 0 && (
                      <section
                        ref={duplicateCompareRef}
                        aria-label="Comparativa de posible duplicado contable"
                        className="rounded-2xl border-2 border-[#F59F00]/50 bg-[#FFFDF5] p-5 shadow-md space-y-4"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[#F59F00]/25 pb-3.5">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <AlertCircle className="h-5 w-5 text-[#D97706] shrink-0" aria-hidden="true" />
                              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#1D1D1F]">
                                Comparativa de Posible Duplicado Contable
                              </h2>
                            </div>
                            <p className="text-[13px] text-[#78350F] leading-relaxed">
                              {duplicateCompareGroup.reason}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {onDismissDuplicateAlert && (
                              <button
                                type="button"
                                onClick={() => {
                                  onDismissDuplicateAlert('journal', duplicateCompareGroup.entryIds);
                                  setDuplicateCompareGroup(null);
                                }}
                                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-100/80 border border-amber-300/80 px-3.5 py-2 text-[12.5px] font-semibold text-amber-900 hover:bg-amber-200/80 transition-colors"
                              >
                                Omitir aviso
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDuplicateCompareGroup(null)}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F] shadow-sm hover:bg-[#F5F5F7] transition-colors"
                            >
                              <X className="h-3.5 w-3.5 text-[#6E6E73]" aria-hidden="true" />
                              <span>Cerrar comparativa</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                          {comparedDuplicateEntries.map((cmpEntry, cmpIdx) => {
                            const cmpIsManual =
                              cmpEntry.isManual ||
                              cmpEntry.sourceType === 'manual' ||
                              cmpEntry.sourceType === 'imported';
                            const cmpIsIssued =
                              cmpEntry.sourceType === 'emitida' || cmpEntry.sourceType === 'cobro';
                            const cmpIsReceived =
                              cmpEntry.sourceType === 'recibida' || cmpEntry.sourceType === 'pago';
                            const originLabel =
                              cmpEntry.sourceType === 'manual'
                                ? 'Manual'
                                : cmpEntry.sourceType === 'imported'
                                ? 'Importado'
                                : cmpEntry.sourceType === 'emitida' || cmpEntry.sourceType === 'cobro'
                                ? 'Factura emitida'
                                : 'Gasto';

                            return (
                              <article
                                key={`cmp-${cmpEntry.id}`}
                                className={`rounded-xl bg-white p-4 border shadow-xs flex flex-col justify-between gap-3 ${
                                  cmpEntry.id === duplicateCompareGroup.focusEntryId
                                    ? 'border-[#0071E3]/40 ring-1 ring-[#0071E3]/15'
                                    : 'border-black/[0.08]'
                                }`}
                              >
                                <div className="space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.05] pb-2.5">
                                    <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                                      <span className="inline-flex items-center rounded-md bg-[#F5F5F7] px-2 py-0.5 font-mono font-semibold text-[#1D1D1F]">
                                        Asiento {String.fromCharCode(65 + cmpIdx)} · #{cmpEntry.entryNumber}
                                      </span>
                                      <span className="tabular-nums text-[#6E6E73]">
                                        {formatDateES(cmpEntry.date)}
                                      </span>
                                    </div>
                                    <span className="inline-flex items-center rounded-md bg-[#0071E3]/10 px-2 py-0.5 text-[11px] font-medium text-[#0071E3]">
                                      {originLabel}
                                    </span>
                                  </div>

                                  <div>
                                    <p className="text-[13.5px] font-semibold text-[#1D1D1F]">
                                      {cmpEntry.concept}
                                    </p>
                                    {cmpEntry.documentNumber && (
                                      <p className="text-[11.5px] font-mono text-[#6E6E73] mt-0.5">
                                        Doc: {cmpEntry.documentNumber}
                                      </p>
                                    )}
                                  </div>

                                  <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse text-[12px]">
                                      <thead>
                                        <tr className="text-[10.5px] text-[#86868B] border-b border-black/[0.05]">
                                          <th className="py-1 pr-2 font-medium">Cuenta</th>
                                          <th className="py-1 px-2 font-medium">Descripción</th>
                                          <th className="py-1 px-2 font-medium text-right">Debe</th>
                                          <th className="py-1 pl-2 font-medium text-right">Haber</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-black/[0.03]">
                                        {cmpEntry.lines.map((l, lIdx) => (
                                          <tr key={`${cmpEntry.id}-cmp-${lIdx}`}>
                                            <td className="py-1 pr-2 font-mono text-[#6E6E73]">{l.accountCode}</td>
                                            <td className="py-1 px-2 text-[#1D1D1F] truncate max-w-[170px]">
                                              {l.accountName}
                                            </td>
                                            <td className="py-1 px-2 text-right tabular-nums">
                                              {l.debe > 0 ? formatCurrency(l.debe) : '—'}
                                            </td>
                                            <td className="py-1 pl-2 text-right tabular-nums">
                                              {l.haber > 0 ? formatCurrency(l.haber) : '—'}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                      <tfoot>
                                        <tr className="border-t border-black/[0.06] font-semibold text-[#1D1D1F]">
                                          <td colSpan={2} className="pt-1.5 text-[11px] text-[#6E6E73]">
                                            Total
                                          </td>
                                          <td className="pt-1.5 px-2 text-right tabular-nums">
                                            {formatCurrency(cmpEntry.totalDebe)}
                                          </td>
                                          <td className="pt-1.5 pl-2 text-right tabular-nums">
                                            {formatCurrency(cmpEntry.totalHaber)}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-black/[0.05] pt-2.5">
                                  {cmpIsManual && onUpdateManualEntry && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditManualEntry(cmpEntry.id)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                                    >
                                      <Pencil className="h-3.5 w-3.5 text-[#0071E3]" />
                                      Editar asiento
                                    </button>
                                  )}
                                  {!cmpIsManual &&
                                    (cmpIsIssued || cmpIsReceived) &&
                                    cmpEntry.sourceRecordId && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleOpenSourceDocument(
                                            cmpEntry.sourceType,
                                            cmpEntry.sourceRecordId
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1.5 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                                      >
                                        <ExternalLink className="h-3.5 w-3.5" />
                                        Editar origen
                                      </button>
                                    )}
                                  {cmpIsManual && onDeleteManualEntry && (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const confirmed = window.confirm(
                                          `¿Estás seguro de eliminar el asiento duplicado #${cmpEntry.entryNumber} (${cmpEntry.concept}) por importe de ${formatCurrency(cmpEntry.totalDebe)}?`
                                        );
                                        if (!confirmed) return;
                                        const cleanId = cmpEntry.id.startsWith('man-')
                                          ? cmpEntry.id.replace(/^man-/, '')
                                          : cmpEntry.id;
                                        await onDeleteManualEntry(cleanId);
                                        setDuplicateCompareGroup(null);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#FFF2F2] border border-[#FFB8B8] px-2.5 py-1.5 text-[12px] font-medium text-[#C92A2A] hover:bg-[#FFE3E3] transition-colors"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      Eliminar duplicado
                                    </button>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Subview 6: Avisos Contables */}
      {subView === 'avisos' && (() => {
        const criticalCount = alerts.filter((a) => a.severity === 'critical').length;
        const warningCount = alerts.filter((a) => a.severity === 'warning').length;
        const infoCount = alerts.filter((a) => a.severity === 'info').length;

        const handleResolveAlertAction = (alert: AccountingAlert) => {
          if (alert.category === 'duplicate' && alert.entryId) {
            const allJournalPool = snapshot.allYearJournalEntries ?? snapshot.journalEntries;
            const targetEntry = allJournalPool.find((e) => e.id === alert.entryId);
            if (targetEntry) {
              handleSubViewChange('diario');
              handleOpenDuplicateCompare(targetEntry, alert.description, true);
            }
            return;
          }
          if (alert.category === 'unbalanced' && alert.entryId) {
            handleOpenEditManualEntry(alert.entryId);
            return;
          }
          if (alert.category === 'unlinked_contact' && alert.contactKind) {
            onNavigateToContacts?.(alert.contactKind);
            return;
          }
          if (alert.category === 'treasury_anomaly' && alert.accountCode) {
            setGroupByParent3(false);
            setLedgerAccountFilter(alert.accountCode);
            setSelectedAccountCodeState(alert.accountCode);
            handleSubViewChange('mayor');
          }
        };

        return (
          <div className="space-y-5">
            {/* Summary Banner */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-white px-6 py-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
              <div className="flex items-center gap-3">
                {alerts.length === 0 ? (
                  <CheckCircle2 className="h-5 w-5 text-[#1D7A3F] shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle
                    className={`h-5 w-5 shrink-0 ${
                      criticalCount > 0 ? 'text-[#D32F2F]' : 'text-[#D97706]'
                    }`}
                    aria-hidden="true"
                  />
                )}
                <div>
                  <h2 className="text-[16px] font-semibold text-[#1D1D1F]">
                    {alerts.length === 0
                      ? `Contabilidad limpia en ${selectedYear}`
                      : `${alerts.length} ${alerts.length === 1 ? 'aviso contable detectado' : 'avisos contables detectados'} (${selectedYear})`}
                  </h2>
                  <p className="text-[12.5px] text-[#6E6E73]">
                    {alerts.length === 0
                      ? 'Sin duplicados, sin descuadres, todas las subcuentas vinculadas y tesorería coherente.'
                      : `${criticalCount} críticos · ${warningCount} advertencias · ${infoCount} informativos`}
                  </p>
                </div>
              </div>
              {dismissedJournalCount > 0 && onRestoreDismissedDuplicates && (
                <button
                  type="button"
                  onClick={() => onRestoreDismissedDuplicates('journal')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 border border-amber-200 px-3 py-1.5 text-[12px] font-medium text-amber-800 hover:bg-amber-100 transition-colors"
                >
                  Ver {dismissedJournalCount} {dismissedJournalCount === 1 ? 'aviso omitido' : 'avisos omitidos'}
                </button>
              )}
            </div>

            {alerts.length === 0 ? (
              <div className="rounded-2xl bg-white p-12 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
                <CheckCircle2 className="mx-auto h-9 w-9 text-[#1D7A3F] mb-3" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-[#1D1D1F]">
                  No hay incidencias pendientes de revisar
                </p>
                <p className="mt-1 text-[13px] text-[#6E6E73]">
                  Todos los asientos del ejercicio {selectedYear} están cuadrados y correctamente asociados.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {alerts.map((alert) => {
                  const isCritical = alert.severity === 'critical';
                  const isWarning = alert.severity === 'warning';
                  const borderClass = isCritical
                    ? 'border-[#FFB8B8] bg-[#FFF8F8]'
                    : isWarning
                    ? 'border-[#FCD34D]/70 bg-[#FFFDF5]'
                    : 'border-[#BFDBFE] bg-[#F5FAFF]';
                  const badgeTone = isCritical ? 'error' : isWarning ? 'warning' : 'accent';
                  const severityLabel = isCritical
                    ? 'Crítico'
                    : isWarning
                    ? 'Advertencia'
                    : 'Informativo';

                  const actionLabel =
                    alert.category === 'duplicate'
                      ? 'Ver ambos en paralelo'
                      : alert.category === 'unbalanced'
                      ? 'Editar asiento'
                      : alert.category === 'unlinked_contact'
                      ? alert.contactKind === 'proveedor'
                        ? 'Ir a Proveedores'
                        : 'Ir a Clientes'
                      : 'Ver en Libro Mayor';

                  return (
                    <article
                      key={alert.id}
                      className={`rounded-2xl border p-5 shadow-[0_1px_3px_rgba(0,0,0,0.03)] flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${borderClass}`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge label={severityLabel} tone={badgeTone} />
                          <h3 className="text-[14.5px] font-semibold text-[#1D1D1F]">
                            {alert.title}
                          </h3>
                        </div>
                        <p className="text-[13px] text-[#1D1D1F]/85 leading-relaxed">
                          {alert.description}
                        </p>
                        {alert.detail && (
                          <p className="text-[12px] text-[#6E6E73] truncate">{alert.detail}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        {typeof alert.amount === 'number' && (
                          <span className="text-[14px] font-semibold tabular-nums text-[#1D1D1F]">
                            {formatCurrency(alert.amount)}
                          </span>
                        )}
                        {alert.category === 'duplicate' && onDismissDuplicateAlert && (
                          <button
                            type="button"
                            onClick={() =>
                              onDismissDuplicateAlert(
                                'journal',
                                alert.matchedEntryIds?.length
                                  ? alert.matchedEntryIds
                                  : alert.entryId
                                  ? [alert.entryId]
                                  : []
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-xl bg-amber-100/80 border border-amber-300/80 px-3 py-2 text-[12px] font-semibold text-amber-900 hover:bg-amber-200/80 transition-colors whitespace-nowrap"
                          >
                            Omitir aviso
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleResolveAlertAction(alert)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:bg-[#F5F5F7] transition-colors whitespace-nowrap"
                        >
                          <span>{actionLabel}</span>
                          <ChevronRight className="h-3.5 w-3.5 text-[#6E6E73]" aria-hidden="true" />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* Subview 7: Ratios Financieros */}
      {subView === 'ratios' && (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {ratiosCards.map((ratio) => (
            <article
              key={ratio.id}
              className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03] flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-4">
                  <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#1D1D1F]">
                    {ratio.name}
                  </h2>
                  <StatusBadge label={ratio.health} tone={ratio.tone} />
                </div>

                <div className="mt-4 flex items-baseline gap-3">
                  <p className="text-[36px] font-semibold tracking-[-0.035em] tabular-nums text-[#1D1D1F] leading-none">
                    {ratio.valueFormatted}
                  </p>
                  <span className="text-[13px] text-[#6E6E73]">{ratio.benchmark}</span>
                </div>
              </div>

              <p className="mt-5 pt-4 border-t border-black/[0.05] text-[13px] leading-relaxed text-[#6E6E73]">
                {ratio.explanation}
              </p>
            </article>
          ))}
        </div>
      )}

      {/* Manual Journal Entry Modal (Create & Edit) */}
      {(onCreateManualEntry || onUpdateManualEntry) && (
        <ErrorBoundary
          compact
          title="Error al abrir el editor de asiento"
          resetKey={`${isManualJournalModalOpen}-${editingManualEntry?.id || 'new'}`}
          onClose={() => {
            setIsManualJournalModalOpen(false);
            setEditingManualEntry(null);
          }}
        >
          <ManualJournalModal
            isOpen={isManualJournalModalOpen}
            initialEntry={editingManualEntry}
            clients={clients || []}
            suppliers={suppliers || []}
            activities={activities}
            existingEntries={snapshot.journalEntries}
            onClose={() => {
              setIsManualJournalModalOpen(false);
              setEditingManualEntry(null);
            }}
            onSave={async (entry) => {
              if (entry.id && onUpdateManualEntry) {
                await onUpdateManualEntry(entry.id, entry);
              } else if (onCreateManualEntry) {
                await onCreateManualEntry(entry);
              }
            }}
          />
        </ErrorBoundary>
      )}

      {/* Historical Import Modal */}
      {(onHistoricalImportIssued || onHistoricalImportReceived || onHistoricalImportManualEntries) && (
        <ErrorBoundary
          compact
          title="Error al abrir el importador histórico"
          resetKey={isHistoricalImportModalOpen}
          onClose={() => setIsHistoricalImportModalOpen(false)}
        >
          <HistoricalImportModal
            isOpen={isHistoricalImportModalOpen}
            initialTab={historicalImportInitialTab}
            clients={clients || []}
            suppliers={suppliers || []}
            existingIssuedInvoices={issuedInvoices}
            existingReceivedInvoices={receivedInvoices}
            existingJournalEntries={snapshot.journalEntries}
            existingManualEntries={manualEntries}
            defaultActivity={activityFilter === 'Todas las actividades' ? 'Actividad Principal' : activityFilter}
            onClose={() => setIsHistoricalImportModalOpen(false)}
            onImportIssuedInvoices={async (invoices) => {
              if (onHistoricalImportIssued) {
                await onHistoricalImportIssued(invoices);
              }
            }}
            onImportReceivedInvoices={async (invoices) => {
              if (onHistoricalImportReceived) {
                await onHistoricalImportReceived(invoices);
              }
            }}
            onImportJournalEntries={async (entries, options) => {
              if (onHistoricalImportManualEntries) {
                await onHistoricalImportManualEntries(entries, options);
              }
            }}
          />
        </ErrorBoundary>
      )}

      {/* Create / Edit Account & Reclassify Movements Modal (Libro Mayor) */}
      {accountModalState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={
            accountModalState.mode === 'create'
              ? 'Nueva subcuenta contable'
              : 'Editar cuenta contable'
          }
        >
          <div className="w-full max-w-lg rounded-2xl border border-black/[0.08] bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-black/[0.06] bg-[#F5F5F7]/70 px-6 py-4">
              <h2 className="text-[16px] font-semibold text-[#1D1D1F]">
                {accountModalState.mode === 'create'
                  ? 'Nueva cuenta / subcuenta PGC'
                  : `Editar cuenta ${accountModalState.code}`}
              </h2>
              <button
                type="button"
                onClick={() => setAccountModalState(null)}
                className="rounded-lg p-1.5 text-[#6E6E73] hover:bg-black/[0.05]"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const cleanCode = accountModalState.code.replace(/[\s.]/g, '').trim();
                const cleanName = accountModalState.name.trim();
                if (!cleanCode || !cleanName) return;
                setAccountModalSaving(true);
                try {
                  if (onSaveCustomAccountName) {
                    await onSaveCustomAccountName(cleanCode, cleanName);
                  }
                  if (
                    accountModalState.mode === 'edit' &&
                    accountModalState.applyReclassify &&
                    accountModalState.reclassifyToCode.trim() &&
                    onReclassifyLedgerMovements
                  ) {
                    const targetCode = accountModalState.reclassifyToCode.replace(/[\s.]/g, '').trim();
                    const targetName =
                      accountModalState.reclassifyToName.trim() ||
                      customRules?.customAccountNames?.[targetCode] ||
                      targetCode;
                    await onReclassifyLedgerMovements({
                      fromCode: cleanCode,
                      toCode: targetCode,
                      toName: targetName,
                      entryIds:
                        accountModalState.selectedEntryIds.length > 0
                          ? accountModalState.selectedEntryIds
                          : undefined,
                    });
                    setSelectedAccountCodeState(targetCode);
                    setLedgerAccountFilter(targetCode);
                  } else {
                    setSelectedAccountCodeState(cleanCode);
                    setLedgerAccountFilter(cleanCode);
                  }
                  setAccountModalState(null);
                } finally {
                  setAccountModalSaving(false);
                }
              }}
              className="space-y-4 p-6"
            >
              <div>
                <label className="block text-[12px] font-semibold text-[#1D1D1F] mb-1">
                  Código PGC (ej. 701, 7000001)
                </label>
                <input
                  type="text"
                  required
                  disabled={accountModalState.mode === 'edit'}
                  value={accountModalState.code}
                  onChange={(e) =>
                    setAccountModalState((prev) =>
                      prev ? { ...prev, code: e.target.value } : null
                    )
                  }
                  className="w-full rounded-xl border border-black/15 px-3.5 py-2 font-mono text-[13px] text-[#1D1D1F] disabled:bg-[#F5F5F7]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold text-[#1D1D1F] mb-1">
                  Denominación oficial o personalizada
                </label>
                <input
                  type="text"
                  required
                  value={accountModalState.name}
                  onChange={(e) =>
                    setAccountModalState((prev) =>
                      prev ? { ...prev, name: e.target.value } : null
                    )
                  }
                  placeholder="Ej. Venta de productos terminados"
                  className="w-full rounded-xl border border-black/15 px-3.5 py-2 text-[13px] text-[#1D1D1F]"
                />
              </div>

              {accountModalState.mode === 'edit' && onReclassifyLedgerMovements && (
                <div className="rounded-xl border border-black/[0.08] bg-[#F5F5F7]/60 p-4 space-y-3">
                  <label className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[#1D1D1F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={accountModalState.applyReclassify}
                      onChange={(e) =>
                        setAccountModalState((prev) =>
                          prev ? { ...prev, applyReclassify: e.target.checked } : null
                        )
                      }
                      className="rounded accent-[#0071E3]"
                    />
                    <span>Reclasificar / mover apuntes a otra cuenta o subcuenta</span>
                  </label>

                  {accountModalState.applyReclassify && (
                    <div className="space-y-2.5 pt-1">
                      <AccountSearchCombobox
                        value={accountModalState.reclassifyToCode}
                        onChange={(code, resolvedName) =>
                          setAccountModalState((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  reclassifyToCode: code,
                                  reclassifyToName: resolvedName || code,
                                }
                              : null
                          )
                        }
                        accounts={ledgerComboboxAccounts}
                        clients={clients}
                        suppliers={suppliers}
                        includeStandardPgc={true}
                        placeholder="Cuenta destino (ej. 701)…"
                        ariaLabel="Cuenta destino para reclasificación"
                      />
                      <p className="text-[11.5px] text-[#6E6E73]">
                        Se moverán todos los apuntes manuales/importados de {accountModalState.code} hacia la cuenta destino indicada.
                      </p>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setAccountModalState(null)}
                  className="rounded-xl border border-black/10 px-4 py-2 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={accountModalSaving}
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#0077ED] disabled:opacity-60"
                >
                  {accountModalSaving ? 'Guardando…' : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Single Movement Account Edit Modal */}
      {editingMovementAccount && onReclassifyLedgerMovements && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Cambiar cuenta del movimiento"
        >
          <div className="w-full max-w-md rounded-2xl border border-black/[0.08] bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#1D1D1F]">
                Cambiar cuenta del movimiento
              </h2>
              <button
                type="button"
                onClick={() => setEditingMovementAccount(null)}
                className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <AccountSearchCombobox
              value={editingMovementAccount.targetCode}
              onChange={(code, resolvedName) =>
                setEditingMovementAccount((prev) =>
                  prev
                    ? {
                        ...prev,
                        targetCode: code,
                        targetName: resolvedName || code,
                      }
                    : null
                )
              }
              accounts={ledgerComboboxAccounts}
              clients={clients}
              suppliers={suppliers}
              includeStandardPgc={true}
              placeholder="Selecciona nueva cuenta o subcuenta (ej. 701)…"
              ariaLabel="Nueva cuenta contable del movimiento"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingMovementAccount(null)}
                className="rounded-xl border border-black/10 px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const targetCode = editingMovementAccount.targetCode.replace(/[\s.]/g, '').trim();
                  if (!targetCode) return;
                  await onReclassifyLedgerMovements({
                    fromCode: editingMovementAccount.fromCode,
                    toCode: targetCode,
                    toName: editingMovementAccount.targetName || targetCode,
                    entryIds: [editingMovementAccount.entryId],
                  });
                  setEditingMovementAccount(null);
                }}
                className="rounded-xl bg-[#0071E3] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#0077ED]"
              >
                Aplicar cambio
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Executive Accounting PDF Report Modal */}
      <ErrorBoundary
        compact
        title="Error al abrir el generador de Informe PDF"
        resetKey={isAccountingPdfModalOpen}
        onClose={() => setIsAccountingPdfModalOpen(false)}
      >
        <AccountingReportPdfModal
          isOpen={isAccountingPdfModalOpen}
          onClose={() => setIsAccountingPdfModalOpen(false)}
          issuedInvoices={issuedInvoices}
          receivedInvoices={receivedInvoices}
          manualEntries={manualEntries}
          clients={clients}
          suppliers={suppliers}
          activityFilter={activityFilter}
          defaultYear={selectedYear}
          ledgerAccounts={ledgerComboboxAccounts}
          organization={organizationInfo}
        />
      </ErrorBoundary>
    </div>
  );
}
