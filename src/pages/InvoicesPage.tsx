import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  UploadCloud,
  ChevronRight,
  FileText,
  Lock,
  CheckCircle2,
  Clock,
  ShieldCheck,
  AlertTriangle,
  FileCheck2,
  Download,
  Loader2,
  Copy,
  Pencil,
  ArrowUpDown,
  Trash2,
  Eye,
  X,
} from 'lucide-react';
import { downloadInvoicePdf, generateInvoicePdf } from '../services/invoicePdfService';
import type {
  ActivityFilter,
  Contact,
  DocumentType,
  IssuedInvoice,
  IssuedInvoiceStatus,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import {
  formatCurrency,
  formatDateES,
  getIssuedInvoiceTotals,
  getReceivedInvoiceTotals,
  matchesActivity,
} from '../utils/finance';
import {
  verifyInvoiceChain,
  type MinimalVerifactuInvoice,
  type ChainVerificationResult,
} from '../utils/verifactu';
import {
  detectDuplicateFlags,
  isDuplicateClusterDismissed,
  type DuplicateEntityType,
} from '../utils/duplicateDetector';
import { matchClientForInvoice } from '../utils/clientReports';
import type { ReportOrganizationInfo } from '../services/reportsPdfService';
import { SegmentedControl } from '../components/SegmentedControl';
import { StatusBadge, VeriFactuBadge } from '../components/StatusBadge';
import { InvoicesReportPdfModal } from '../components/ReportExportModals';

export type InvoicesTab = 'emitidas' | 'recibidas';
export type DocTypeFilter = 'all' | 'normal' | 'proforma' | 'albaran' | 'rectificativa';
export type InvoiceSortField = 'number' | 'issueDate' | 'clientName' | 'total' | 'status';

interface InvoicesPageProps {
  activeTab: InvoicesTab;
  onChangeTab: (tab: InvoicesTab) => void;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  clients?: Contact[];
  activityFilter: ActivityFilter;
  veriFactuEnabled?: boolean;
  organizationInfo?: ReportOrganizationInfo;
  externalDateFilter?: { dateFrom: string; dateTo: string; label: string } | null;
  onClearExternalDateFilter?: () => void;
  dismissedDuplicateKeys?: Set<string>;
  onDismissDuplicateAlert?: (entityType: DuplicateEntityType, ids: string[]) => void;
  onRestoreDismissedDuplicates?: (entityType?: DuplicateEntityType) => void;
  onOpenNewInvoice: () => void;
  onSelectIssuedInvoice: (invoice: IssuedInvoice) => void;
  onOpenAiExpenseModal: () => void;
  onConvertToInvoice?: (doc: IssuedInvoice) => void;
  onSelectReceivedInvoice?: (invoice: ReceivedInvoice) => void;
  onDuplicateInvoice?: (invoice: IssuedInvoice) => void;
  onDeleteIssuedInvoice?: (invoice: IssuedInvoice) => Promise<void> | void;
  onDeleteReceivedInvoice?: (expense: ReceivedInvoice) => Promise<void> | void;
  onOpenClientDashboard?: (client: Contact) => void;
}

const TAB_OPTIONS: { value: InvoicesTab; label: string }[] = [
  { value: 'emitidas', label: 'Emitidas' },
  { value: 'recibidas', label: 'Recibidas (Gastos)' },
];

const DOC_TYPE_FILTER_OPTIONS: { value: DocTypeFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'normal', label: 'Facturas' },
  { value: 'proforma', label: 'Proformas' },
  { value: 'albaran', label: 'Albaranes' },
  { value: 'rectificativa', label: 'Rectificativas' },
];

export function InvoicesPage({
  activeTab,
  onChangeTab,
  issuedInvoices,
  receivedInvoices,
  manualEntries = [],
  clients = [],
  activityFilter,
  veriFactuEnabled = false,
  organizationInfo,
  externalDateFilter,
  onClearExternalDateFilter,
  dismissedDuplicateKeys,
  onDismissDuplicateAlert,
  onRestoreDismissedDuplicates,
  onOpenNewInvoice,
  onSelectIssuedInvoice,
  onOpenAiExpenseModal,
  onConvertToInvoice,
  onSelectReceivedInvoice,
  onDuplicateInvoice,
  onDeleteIssuedInvoice,
  onDeleteReceivedInvoice,
  onOpenClientDashboard,
}: InvoicesPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'Todas' | IssuedInvoiceStatus>('Todas');
  const [docTypeFilter, setDocTypeFilter] = useState<DocTypeFilter>('all');
  const [dateFrom, setDateFrom] = useState<string>(externalDateFilter?.dateFrom || '');
  const [dateTo, setDateTo] = useState<string>(externalDateFilter?.dateTo || '');
  const [sortField, setSortField] = useState<InvoiceSortField>('issueDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [chainStatus, setChainStatus] = useState<ChainVerificationResult | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [deletingInvoiceId, setDeletingInvoiceId] = useState<string | null>(null);
  const [deletingReceivedId, setDeletingReceivedId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isInvoicesPdfModalOpen, setIsInvoicesPdfModalOpen] = useState(false);
  const [invoiceDuplicateCompare, setInvoiceDuplicateCompare] = useState<{
    kind: 'issued' | 'received';
    focusId: string;
    ids: string[];
    reason: string;
  } | null>(null);
  const duplicateCompareRef = useRef<HTMLDivElement | null>(null);
  const [pdfPreviewState, setPdfPreviewState] = useState<{
    invoice: IssuedInvoice;
    blobUrl: string;
  } | null>(null);

  const duplicateFlags = useMemo(
    () => detectDuplicateFlags(issuedInvoices, receivedInvoices, manualEntries),
    [issuedInvoices, receivedInvoices, manualEntries]
  );

  const visibleIssuedDuplicateMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [id, reason] of Object.entries(duplicateFlags.issued)) {
      const ids = duplicateFlags.issuedDetails[id]?.matchedIds ?? [id];
      if (!isDuplicateClusterDismissed('issued', ids, dismissedDuplicateKeys)) {
        out[id] = reason;
      }
    }
    return out;
  }, [duplicateFlags, dismissedDuplicateKeys]);

  const visibleReceivedDuplicateMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [id, reason] of Object.entries(duplicateFlags.received)) {
      const ids = duplicateFlags.receivedDetails[id]?.matchedIds ?? [id];
      if (!isDuplicateClusterDismissed('received', ids, dismissedDuplicateKeys)) {
        out[id] = reason;
      }
    }
    return out;
  }, [duplicateFlags, dismissedDuplicateKeys]);

  const dismissedInvoicesCount = useMemo(() => {
    if (!dismissedDuplicateKeys) return 0;
    const prefix = activeTab === 'emitidas' ? 'issued:' : 'received:';
    let count = 0;
    for (const k of dismissedDuplicateKeys) {
      if (k.startsWith(prefix)) count += 1;
    }
    return count;
  }, [dismissedDuplicateKeys, activeTab]);

  useEffect(() => {
    if (externalDateFilter) {
      setDateFrom(externalDateFilter.dateFrom);
      setDateTo(externalDateFilter.dateTo);
    }
  }, [externalDateFilter]);

  // Revoke PDF blob URL cleanly on change/unmount
  useEffect(() => {
    return () => {
      if (pdfPreviewState?.blobUrl) {
        URL.revokeObjectURL(pdfPreviewState.blobUrl);
      }
    };
  }, [pdfPreviewState]);

  const handleClosePdfPreview = () => {
    setPdfPreviewState((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
  };

  const handlePreviewInvoicePdf = (inv: IssuedInvoice) => {
    const doc = generateInvoicePdf(inv, {
      verifactuEnabled: veriFactuEnabled,
      organizationName: organizationInfo?.name,
      organizationTaxId: organizationInfo?.taxId,
      organizationAddress: organizationInfo?.address,
      organizationEmail: organizationInfo?.email,
    });
    const pdfBlob = doc.output('blob');
    const blobUrl = URL.createObjectURL(pdfBlob);
    setPdfPreviewState((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return { invoice: inv, blobUrl };
    });
  };

  const handleOpenIssuedDuplicateCompare = (inv: IssuedInvoice) => {
    const detail = duplicateFlags.issuedDetails[inv.id];
    const reason = detail?.reason || duplicateFlags.issued[inv.id] || 'Posible factura duplicada.';
    const rawIds = detail?.matchedIds ?? [inv.id];
    const orderedIds = [inv.id, ...rawIds.filter((id) => id !== inv.id)];
    setInvoiceDuplicateCompare({
      kind: 'issued',
      focusId: inv.id,
      ids: orderedIds,
      reason,
    });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        duplicateCompareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
  };

  const handleOpenReceivedDuplicateCompare = (rec: ReceivedInvoice) => {
    const detail = duplicateFlags.receivedDetails[rec.id];
    const reason = detail?.reason || duplicateFlags.received[rec.id] || 'Posible gasto duplicado.';
    const rawIds = detail?.matchedIds ?? [rec.id];
    const orderedIds = [rec.id, ...rawIds.filter((id) => id !== rec.id)];
    setInvoiceDuplicateCompare({
      kind: 'received',
      focusId: rec.id,
      ids: orderedIds,
      reason,
    });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        duplicateCompareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
  };

  const comparedIssuedInvoices = useMemo(() => {
    if (!invoiceDuplicateCompare || invoiceDuplicateCompare.kind !== 'issued') return [];
    const byId = new Map(issuedInvoices.map((i) => [i.id, i]));
    return invoiceDuplicateCompare.ids
      .map((id) => byId.get(id))
      .filter((i): i is IssuedInvoice => Boolean(i));
  }, [invoiceDuplicateCompare, issuedInvoices]);

  const comparedReceivedInvoices = useMemo(() => {
    if (!invoiceDuplicateCompare || invoiceDuplicateCompare.kind !== 'received') return [];
    const byId = new Map(receivedInvoices.map((r) => [r.id, r]));
    return invoiceDuplicateCompare.ids
      .map((id) => byId.get(id))
      .filter((r): r is ReceivedInvoice => Boolean(r));
  }, [invoiceDuplicateCompare, receivedInvoices]);

  useEffect(() => {
    if (!invoiceDuplicateCompare) return;
    if (
      invoiceDuplicateCompare.kind === 'issued' &&
      comparedIssuedInvoices.length === 0
    ) {
      setInvoiceDuplicateCompare(null);
    }
    if (
      invoiceDuplicateCompare.kind === 'received' &&
      comparedReceivedInvoices.length === 0
    ) {
      setInvoiceDuplicateCompare(null);
    }
  }, [invoiceDuplicateCompare, comparedIssuedInvoices.length, comparedReceivedInvoices.length]);

  const handleQuickDeleteReceived = async (rec: ReceivedInvoice) => {
    if (!onDeleteReceivedInvoice) return;
    const totals = getReceivedInvoiceTotals(rec);
    const confirmed = window.confirm(
      `¿Estás seguro de eliminar el gasto ${rec.number} (${rec.supplierName}) por importe de ${formatCurrency(totals.total)}?\n\nEsta acción actualizará automáticamente Contabilidad, Ficha 360º e Impuestos.`
    );
    if (!confirmed) return;

    try {
      setDeleteError(null);
      setDeletingReceivedId(rec.id);
      await onDeleteReceivedInvoice(rec);
      setInvoiceDuplicateCompare((prev) => {
        if (!prev || prev.kind !== 'received') return prev;
        const remaining = prev.ids.filter((id) => id !== rec.id);
        return remaining.length >= 2 ? { ...prev, ids: remaining } : null;
      });
    } catch (err: any) {
      setDeleteError(err?.message || 'No se pudo eliminar el gasto.');
    } finally {
      setDeletingReceivedId(null);
    }
  };

  const handleSort = (field: InvoiceSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'issueDate' || field === 'total' ? 'desc' : 'asc');
    }
  };

  const handleQuickDownloadPdf = async (inv: IssuedInvoice) => {
    try {
      setDownloadingInvoiceId(inv.id);
      await new Promise((resolve) => setTimeout(resolve, 150));
      downloadInvoicePdf(inv, {
        verifactuEnabled: veriFactuEnabled,
        organizationName: organizationInfo?.name,
        organizationTaxId: organizationInfo?.taxId,
        organizationAddress: organizationInfo?.address,
        organizationEmail: organizationInfo?.email,
      });
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const handleQuickDeleteIssued = async (inv: IssuedInvoice) => {
    if (!onDeleteIssuedInvoice) return;
    const totals = getIssuedInvoiceTotals(inv);
    const docLabel =
      inv.documentType === 'proforma'
        ? 'la proforma'
        : inv.documentType === 'albaran'
        ? 'el albarán'
        : inv.documentType === 'rectificativa'
        ? 'la factura rectificativa'
        : 'la factura';
    const confirmed = window.confirm(
      `¿Estás seguro de eliminar ${docLabel} ${inv.number} (${inv.clientName}) por importe de ${formatCurrency(totals.total)}?\n\nEsta acción actualizará automáticamente Contabilidad, Ficha 360º e Impuestos.`
    );
    if (!confirmed) return;

    try {
      setDeleteError(null);
      setDeletingInvoiceId(inv.id);
      await onDeleteIssuedInvoice(inv);
      setInvoiceDuplicateCompare((prev) => {
        if (!prev || prev.kind !== 'issued') return prev;
        const remaining = prev.ids.filter((id) => id !== inv.id);
        return remaining.length >= 2 ? { ...prev, ids: remaining } : null;
      });
    } catch (err: any) {
      setDeleteError(err?.message || 'No se pudo eliminar el documento.');
    } finally {
      setDeletingInvoiceId(null);
    }
  };

  useEffect(() => {
    let active = true;
    const minimalInvoices: MinimalVerifactuInvoice[] = issuedInvoices.map((inv) => ({
      id: inv.id,
      invoice_number: inv.number,
      series: inv.series,
      sequence_number: inv.sequenceNumber ?? 0,
      document_type: inv.documentType,
      issue_date: inv.issueDate,
      issuer_snapshot: inv.issuerSnapshot ?? {},
      tax_base: inv.taxBase ?? 0,
      vat_total: inv.vatTotal ?? 0,
      total_amount: inv.totalAmount ?? 0,
      verifactu_locked: inv.veriFactuLocked,
      verifactu_hash: inv.veriFactuHash ?? null,
      verifactu_prev_hash: inv.verifactuPrevHash ?? null,
      verifactu_timestamp: inv.veriFactuTimestamp ?? null,
      is_migrated: inv.isMigrated ?? false,
    }));

    verifyInvoiceChain(minimalInvoices)
      .then((res) => {
        if (active) setChainStatus(res);
      })
      .catch((err) => {
        console.warn('Error al verificar cadena VeriFactu:', err);
      });

    return () => {
      active = false;
    };
  }, [issuedInvoices]);

  const filteredIssued = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...issuedInvoices]
      .filter((inv) => {
        if (!matchesActivity(inv.activity, activityFilter)) return false;
        if (docTypeFilter !== 'all') {
          const type = inv.documentType ?? 'normal';
          if (type !== docTypeFilter) return false;
        }
        if (statusFilter !== 'Todas' && inv.status !== statusFilter) return false;
        if (dateFrom && (inv.issueDate || '') < dateFrom) return false;
        if (dateTo && (inv.issueDate || '') > dateTo) return false;
        if (!q) return true;
        return (
          inv.number.toLowerCase().includes(q) ||
          inv.clientName.toLowerCase().includes(q) ||
          inv.clientNif.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        switch (sortField) {
          case 'number':
            return mult * (a.number || '').localeCompare(b.number || '', 'es', { numeric: true });
          case 'clientName':
            return mult * (a.clientName || '').localeCompare(b.clientName || '', 'es');
          case 'total':
            return mult * (getIssuedInvoiceTotals(a).total - getIssuedInvoiceTotals(b).total);
          case 'status':
            return mult * (a.status || '').localeCompare(b.status || '', 'es');
          case 'issueDate':
          default:
            return mult * (a.issueDate || '').localeCompare(b.issueDate || '');
        }
      });
  }, [issuedInvoices, activityFilter, docTypeFilter, statusFilter, dateFrom, dateTo, searchQuery, sortField, sortDir]);

  const filteredReceived = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...receivedInvoices]
      .filter((rec) => {
        if (!matchesActivity(rec.activity, activityFilter)) return false;
        const fiscalDate = rec.accountingDate || rec.issueDate || '';
        if (dateFrom && fiscalDate < dateFrom) return false;
        if (dateTo && fiscalDate > dateTo) return false;
        if (!q) return true;
        return (
          rec.number.toLowerCase().includes(q) ||
          rec.supplierName.toLowerCase().includes(q) ||
          rec.concept.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        switch (sortField) {
          case 'number':
            return mult * (a.number || '').localeCompare(b.number || '', 'es', { numeric: true });
          case 'clientName':
            return mult * (a.supplierName || '').localeCompare(b.supplierName || '', 'es');
          case 'total':
            return mult * (getReceivedInvoiceTotals(a).total - getReceivedInvoiceTotals(b).total);
          case 'status':
            return mult * (a.status || '').localeCompare(b.status || '', 'es');
          case 'issueDate':
          default:
            return mult * (a.issueDate || '').localeCompare(b.issueDate || '');
        }
      });
  }, [receivedInvoices, activityFilter, dateFrom, dateTo, searchQuery, sortField, sortDir]);

  const issuedSummary = useMemo(() => {
    let totalBilled = 0;
    let pendingAmount = 0;
    for (const inv of filteredIssued) {
      if (inv.status === 'Borrador') continue;
      // Proformas and Albaranes have no fiscal validity, exclude from fiscal totals
      if (inv.documentType === 'proforma' || inv.documentType === 'albaran') continue;
      const t = getIssuedInvoiceTotals(inv);
      totalBilled += t.total;
      if (inv.status === 'Pendiente') pendingAmount += t.total;
    }
    return { totalBilled, pendingAmount };
  }, [filteredIssued]);

  const receivedSummary = useMemo(() => {
    let totalBase = 0;
    let totalIva = 0;
    for (const rec of filteredReceived) {
      const t = getReceivedInvoiceTotals(rec);
      totalBase += t.baseImponible;
      totalIva += t.ivaAmount;
    }
    return { totalBase, totalIva };
  }, [filteredReceived]);

  return (
    <div className="space-y-6">
      {/* Header + Segmented Control + Single Primary Action */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-[13px] font-medium text-[#6E6E73]">
              {activityFilter} · {veriFactuEnabled ? 'Registro conforme a VeriFactu' : 'Edición libre activada'}
            </p>
            {!veriFactuEnabled ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#6E6E73]">
                <Pencil className="h-3 w-3 shrink-0" />
                <span>VeriFactu en pausa (On-Hold)</span>
              </span>
            ) : chainStatus && chainStatus.verifiedCount > 0 ? (
              chainStatus.isValid ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F8EE] px-2.5 py-0.5 text-[11px] font-medium text-[#1D7A3F]">
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                  <span>Cadena VeriFactu íntegra ({chainStatus.verifiedCount})</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FDECEC] px-2.5 py-0.5 text-[11px] font-medium text-[#C92A2A]">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>Alteración de cadena ({chainStatus.brokenInvoiceNumber || 'error'})</span>
                </span>
              )
            ) : null}
          </div>
          <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.03em] text-[#1D1D1F] leading-tight">
            Facturas y Documentos
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            options={TAB_OPTIONS}
            value={activeTab}
            onChange={(next) => {
              onChangeTab(next);
              setSearchQuery('');
            }}
            ariaLabel="Tipo de facturas"
          />

          <button
            type="button"
            onClick={() => setIsInvoicesPdfModalOpen(true)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-[#F5F5F7]"
          >
            <FileText className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
            <span>Informe PDF</span>
          </button>

          {activeTab === 'emitidas' ? (
            <button
              type="button"
              onClick={onOpenNewInvoice}
              className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-xl bg-[#0071E3] px-4 py-2 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.22)] transition-colors hover:bg-[#0077ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nuevo Documento
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAiExpenseModal}
              className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-xl bg-[#0071E3] px-4 py-2 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.22)] transition-colors hover:bg-[#0077ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
            >
              <UploadCloud className="h-4 w-4" aria-hidden="true" />
              Subir factura (Lectura IA)
            </button>
          )}
        </div>
      </div>

      {/* Filter Row + Document Type Filter + Quiet Totals Summary */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86868B]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Buscar documentos"
              placeholder={
                activeTab === 'emitidas'
                  ? 'Buscar por número, cliente o NIF…'
                  : 'Buscar por proveedor, número o concepto…'
              }
              className="w-full rounded-xl bg-white py-2 pl-10 pr-4 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/15"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#6E6E73] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
              <span>Desde</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  onClearExternalDateFilter?.();
                }}
                aria-label="Fecha desde"
                className="bg-transparent text-[12.5px] font-medium text-[#1D1D1F] focus:outline-none"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#6E6E73] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
              <span>Hasta</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  onClearExternalDateFilter?.();
                }}
                aria-label="Fecha hasta"
                className="bg-transparent text-[12.5px] font-medium text-[#1D1D1F] focus:outline-none"
              />
            </label>
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  onClearExternalDateFilter?.();
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#6E6E73] hover:text-[#1D1D1F] border border-black/[0.06] shadow-xs transition-colors"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Limpiar fechas
              </button>
            )}
            {externalDateFilter && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#0071E3]/10 px-3 py-1 text-[12px] font-medium text-[#0071E3]">
                Mes seleccionado: {externalDateFilter.label}
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                    onClearExternalDateFilter?.();
                  }}
                  aria-label="Quitar filtro de mes seleccionado"
                  className="rounded-full hover:bg-[#0071E3]/20 p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {dismissedInvoicesCount > 0 && onRestoreDismissedDuplicates && (
              <button
                type="button"
                onClick={() =>
                  onRestoreDismissedDuplicates(activeTab === 'emitidas' ? 'issued' : 'received')
                }
                className="inline-flex items-center gap-1 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[12px] font-medium text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors"
              >
                Ver {dismissedInvoicesCount} {dismissedInvoicesCount === 1 ? 'aviso omitido' : 'avisos omitidos'}
              </button>
            )}
          </div>

          {activeTab === 'emitidas' && (
            <>
              {/* iOS-style Document Type segmented control */}
              <SegmentedControl<DocTypeFilter>
                options={DOC_TYPE_FILTER_OPTIONS}
                value={docTypeFilter}
                onChange={setDocTypeFilter}
                ariaLabel="Filtrar por tipo de documento emitido"
                size="sm"
              />

              <select
                aria-label="Filtrar por estado"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'Todas' | IssuedInvoiceStatus)}
                className="rounded-xl bg-white px-3 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none"
              >
                <option value="Todas">Todos los estados</option>
                <option value="Cobrada">Cobrada</option>
                <option value="Pendiente">Pendiente</option>
                <option value="Borrador">Borrador</option>
                <option value="Facturado">Facturado</option>
                <option value="Convertida">Convertida</option>
              </select>
            </>
          )}

          {/* Compact mobile quick-sort selector */}
          <div className="flex items-center gap-1.5 sm:hidden">
            <select
              aria-label="Ordenar documentos por"
              value={sortField}
              onChange={(e) => handleSort(e.target.value as InvoiceSortField)}
              className="rounded-xl bg-white px-3 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none"
            >
              <option value="issueDate">Orden: Fecha</option>
              <option value="number">Orden: Nº Factura</option>
              <option value="clientName">
                Orden: {activeTab === 'emitidas' ? 'Cliente' : 'Proveedor'}
              </option>
              <option value="total">Orden: Importe</option>
              <option value="status">Orden: Estado</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              aria-label="Cambiar dirección de orden"
              className="inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]"
            >
              <ArrowUpDown className="h-3.5 w-3.5 text-[#0071E3]" />
              <span>{sortDir === 'asc' ? '↑' : '↓'}</span>
            </button>
          </div>
        </div>

        {/* Clean inline metrics */}
        <div className="flex items-center gap-4 text-[13px] text-[#6E6E73] tabular-nums shrink-0">
          {activeTab === 'emitidas' ? (
            <>
              <span>
                Total facturado:{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(issuedSummary.totalBilled)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Pendiente cobro:{' '}
                <strong className="font-semibold text-[#B25E09]">
                  {formatCurrency(issuedSummary.pendingAmount)}
                </strong>
              </span>
            </>
          ) : (
            <>
              <span>
                Base deducible:{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(receivedSummary.totalBase)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                IVA soportado:{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(receivedSummary.totalIva)}
                </strong>
              </span>
            </>
          )}
        </div>
      </div>

      {deleteError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-2xl bg-[#FFF2F2] border border-[#FFB8B8] px-4 py-3 text-[13px] text-[#9B1C1C]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#D32F2F] mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">{deleteError}</p>
          </div>
          <button
            type="button"
            onClick={() => setDeleteError(null)}
            className="text-[12px] font-medium text-[#7F1D1D] hover:underline shrink-0"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Side-by-Side Duplicate Comparison Panel */}
      {invoiceDuplicateCompare &&
        ((invoiceDuplicateCompare.kind === 'issued' && comparedIssuedInvoices.length > 0) ||
          (invoiceDuplicateCompare.kind === 'received' && comparedReceivedInvoices.length > 0)) && (
          <section
            ref={duplicateCompareRef}
            aria-label="Comparación en paralelo de documentos duplicados"
            className="rounded-2xl border-2 border-[#F59E0B]/60 bg-[#FFFDF5] p-5 shadow-[0_6px_24px_rgba(245,158,11,0.10)] space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold text-[#92400E]">
                    Comparativa en paralelo ·{' '}
                    {invoiceDuplicateCompare.kind === 'issued'
                      ? `${comparedIssuedInvoices.length} ${comparedIssuedInvoices.length === 1 ? 'factura emitida' : 'facturas emitidas'}`
                      : `${comparedReceivedInvoices.length} ${comparedReceivedInvoices.length === 1 ? 'gasto recibido' : 'gastos recibidos'}`}
                  </h2>
                  <p className="text-[12.5px] text-[#78350F] mt-0.5 leading-relaxed">
                    {invoiceDuplicateCompare.reason}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onDismissDuplicateAlert && (
                  <button
                    type="button"
                    onClick={() => {
                      onDismissDuplicateAlert(
                        invoiceDuplicateCompare.kind === 'issued' ? 'issued' : 'received',
                        invoiceDuplicateCompare.ids
                      );
                      setInvoiceDuplicateCompare(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl bg-amber-100/80 border border-amber-300/80 px-3 py-1.5 text-[12px] font-semibold text-amber-900 hover:bg-amber-200/80 transition-colors"
                  >
                    Omitir aviso
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInvoiceDuplicateCompare(null)}
                  className="inline-flex items-center gap-1 rounded-xl bg-white border border-black/[0.08] px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.04] transition-colors shrink-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cerrar comparativa</span>
                </button>
              </div>
            </div>

            {invoiceDuplicateCompare.kind === 'issued' ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {comparedIssuedInvoices.map((inv, idx) => {
                  const totals = getIssuedInvoiceTotals(inv);
                  const isFocus = inv.id === invoiceDuplicateCompare.focusId;
                  const cardLabel = `Factura ${String.fromCharCode(65 + idx)}`;
                  return (
                    <div
                      key={inv.id}
                      className={`rounded-2xl bg-white p-4 border shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col justify-between gap-4 ${
                        isFocus ? 'border-[#F59E0B] ring-1 ring-[#F59E0B]/30' : 'border-black/[0.07]'
                      }`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-black/[0.05]">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center rounded-md bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#92400E]">
                                {cardLabel}
                              </span>
                              <span className="font-mono text-[14px] font-semibold text-[#1D1D1F]">
                                {inv.number}
                              </span>
                              {isFocus && (
                                <span className="text-[11px] font-medium text-[#6E6E73]">
                                  (Seleccionada)
                                </span>
                              )}
                            </div>
                            <p className="text-[12px] text-[#6E6E73] mt-1 tabular-nums">
                              Emisión: <strong className="text-[#1D1D1F]">{formatDateES(inv.issueDate)}</strong>
                              {inv.dueDate ? ` · Vencimiento: ${formatDateES(inv.dueDate)}` : ''}
                            </p>
                          </div>
                          <StatusBadge
                            label={inv.status}
                            tone={
                              inv.status === 'Cobrada'
                                ? 'success'
                                : inv.status === 'Pendiente'
                                ? 'warning'
                                : 'neutral'
                            }
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[12.5px]">
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Cliente</span>
                            <span className="font-medium text-[#1D1D1F]">{inv.clientName || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">NIF / CIF</span>
                            <span className="font-mono text-[#1D1D1F]">{inv.clientNif || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Actividad</span>
                            <span className="text-[#1D1D1F]">{inv.activity || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Método de pago</span>
                            <span className="text-[#1D1D1F]">{inv.paymentMethod || 'Sin especificar'}</span>
                          </div>
                        </div>

                        {/* Lines / Concepts */}
                        <div className="rounded-xl bg-[#F5F5F7]/80 p-3 space-y-1.5 border border-black/[0.04]">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                            Conceptos ({inv.lines?.length || 0})
                          </p>
                          {inv.lines && inv.lines.length > 0 ? (
                            <ul className="space-y-1 text-[12px] text-[#1D1D1F]">
                              {inv.lines.slice(0, 4).map((line, lIdx) => (
                                <li
                                  key={line.id || lIdx}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate">
                                    {line.quantity} × {line.description || line.concept || 'Concepto'}
                                  </span>
                                  <span className="tabular-nums font-medium shrink-0">
                                    {formatCurrency(
                                      line.taxBase != null
                                        ? line.taxBase
                                        : Number(line.quantity || 0) * Number(line.unitPrice || 0)
                                    )}
                                  </span>
                                </li>
                              ))}
                              {inv.lines.length > 4 && (
                                <li className="text-[11px] text-[#6E6E73]">
                                  +{inv.lines.length - 4} líneas adicionales
                                </li>
                              )}
                            </ul>
                          ) : (
                            <p className="text-[12px] text-[#6E6E73] italic">
                              {inv.notes || 'Sin desglose de líneas'}
                            </p>
                          )}
                        </div>

                        {/* Fiscal Totals */}
                        <div className="grid grid-cols-4 gap-2 rounded-xl bg-[#FBFBFD] px-3 py-2.5 border border-black/[0.04] text-[12px] tabular-nums">
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">Base</span>
                            <span className="font-medium text-[#1D1D1F]">
                              {formatCurrency(totals.baseImponible)}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">IVA ({inv.ivaRate}%)</span>
                            <span className="font-medium text-[#1D1D1F]">
                              {formatCurrency(totals.ivaAmount)}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">IRPF ({inv.irpfRate}%)</span>
                            <span className="font-medium text-[#1D1D1F]">
                              {totals.irpfAmount !== 0 ? `-${formatCurrency(Math.abs(totals.irpfAmount))}` : '0,00 €'}
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="block text-[10.5px] text-[#86868B]">Total</span>
                            <span className="font-semibold text-[#1D1D1F]">
                              {formatCurrency(totals.total)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-black/[0.05]">
                        <button
                          type="button"
                          onClick={() => onSelectIssuedInvoice(inv)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.07] transition-colors"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePreviewInvoicePdf(inv)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3]/[0.09] px-3 py-1.5 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.18] transition-colors"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Previsualizar PDF</span>
                        </button>
                        {onDeleteIssuedInvoice && (
                          <button
                            type="button"
                            disabled={deletingInvoiceId === inv.id}
                            onClick={() => handleQuickDeleteIssued(inv)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFF2F2] border border-[#FFB8B8] px-3 py-1.5 text-[12px] font-semibold text-[#C92A2A] hover:bg-[#FFE3E3] transition-colors disabled:opacity-50"
                          >
                            {deletingInvoiceId === inv.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Eliminar duplicado</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {comparedReceivedInvoices.map((rec, idx) => {
                  const totals = getReceivedInvoiceTotals(rec);
                  const isFocus = rec.id === invoiceDuplicateCompare.focusId;
                  const cardLabel = `Gasto ${String.fromCharCode(65 + idx)}`;
                  return (
                    <div
                      key={rec.id}
                      className={`rounded-2xl bg-white p-4 border shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col justify-between gap-4 ${
                        isFocus ? 'border-[#F59E0B] ring-1 ring-[#F59E0B]/30' : 'border-black/[0.07]'
                      }`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-black/[0.05]">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center rounded-md bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#92400E]">
                                {cardLabel}
                              </span>
                              <span className="font-mono text-[14px] font-semibold text-[#1D1D1F]">
                                {rec.number}
                              </span>
                              {isFocus && (
                                <span className="text-[11px] font-medium text-[#6E6E73]">
                                  (Seleccionado)
                                </span>
                              )}
                            </div>
                            <p className="text-[12px] text-[#6E6E73] mt-1 tabular-nums">
                              Emisión: <strong className="text-[#1D1D1F]">{formatDateES(rec.issueDate)}</strong>
                              {rec.accountingDate && rec.accountingDate !== rec.issueDate
                                ? ` · Contable: ${formatDateES(rec.accountingDate)}`
                                : ''}
                            </p>
                          </div>
                          <StatusBadge
                            label={rec.paymentStatus === 'paid' ? 'Pagado' : rec.status}
                            tone={
                              rec.paymentStatus === 'paid' || rec.status === 'Contabilizada'
                                ? 'success'
                                : 'warning'
                            }
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[12.5px]">
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Proveedor</span>
                            <span className="font-medium text-[#1D1D1F]">{rec.supplierName || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">NIF / CIF</span>
                            <span className="font-mono text-[#1D1D1F]">{rec.supplierNif || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Cuenta PGC</span>
                            <span className="font-mono text-[#1D1D1F]">
                              {rec.pgcAccountCode} · {rec.pgcAccountName}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-[#86868B]">Método de pago</span>
                            <span className="text-[#1D1D1F]">{rec.paymentMethod || 'Sin especificar'}</span>
                          </div>
                        </div>

                        <div className="rounded-xl bg-[#F5F5F7]/80 p-3 border border-black/[0.04]">
                          <span className="block text-[11px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-1">
                            Concepto
                          </span>
                          <p className="text-[12.5px] text-[#1D1D1F]">{rec.concept || 'Sin concepto'}</p>
                        </div>

                        <div className="grid grid-cols-4 gap-2 rounded-xl bg-[#FBFBFD] px-3 py-2.5 border border-black/[0.04] text-[12px] tabular-nums">
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">Base</span>
                            <span className="font-medium text-[#1D1D1F]">
                              {formatCurrency(totals.baseImponible)}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">IVA ({rec.ivaRate}%)</span>
                            <span className="font-medium text-[#1D1D1F]">
                              {formatCurrency(totals.ivaAmount)}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[10.5px] text-[#86868B]">
                              IRPF ({rec.irpfRetainedRate ?? 0}%)
                            </span>
                            <span className="font-medium text-[#1D1D1F]">
                              {totals.irpfAmount > 0 ? `-${formatCurrency(totals.irpfAmount)}` : '0,00 €'}
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="block text-[10.5px] text-[#86868B]">Total</span>
                            <span className="font-semibold text-[#1D1D1F]">
                              {formatCurrency(totals.total)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-black/[0.05]">
                        {onSelectReceivedInvoice && (
                          <button
                            type="button"
                            onClick={() => onSelectReceivedInvoice(rec)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.07] transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Editar</span>
                          </button>
                        )}
                        {onDeleteReceivedInvoice && (
                          <button
                            type="button"
                            disabled={deletingReceivedId === rec.id}
                            onClick={() => handleQuickDeleteReceived(rec)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFF2F2] border border-[#FFB8B8] px-3 py-1.5 text-[12px] font-semibold text-[#C92A2A] hover:bg-[#FFE3E3] transition-colors disabled:opacity-50"
                          >
                            {deletingReceivedId === rec.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Eliminar duplicado</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

      {/* Table Surface */}
      <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
        {activeTab === 'emitidas' ? (
          filteredIssued.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#86868B]">
                <FileText className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
                No hay documentos emitidos que coincidan
              </p>
              <p className="mt-1 text-[13px] text-[#6E6E73]">
                Ajusta los filtros o crea una Factura Normal, Proforma o Albarán.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.05] text-[12px] font-medium text-[#6E6E73]">
                    <th className="py-3.5 pl-6 pr-4 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('number')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'number' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Número</span>
                        {sortField === 'number' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('clientName')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'clientName' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Cliente</span>
                        {sortField === 'clientName' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('issueDate')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'issueDate' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Fecha</span>
                        {sortField === 'issueDate' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 font-medium text-right">Base</th>
                    <th className="py-3.5 px-4 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('total')}
                        className={`inline-flex items-center gap-1 ml-auto hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'total' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Total</span>
                        {sortField === 'total' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('status')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'status' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Estado</span>
                        {sortField === 'status' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-3.5 px-4 font-medium">VeriFactu</th>
                    <th className="py-3.5 px-4 font-medium text-center">Acción rápida</th>
                    <th className="py-3.5 pl-2 pr-6 font-medium text-right">
                      <span className="sr-only">Abrir</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.04] text-[14px]">
                  {filteredIssued.map((inv) => {
                    const totals = getIssuedInvoiceTotals(inv);
                    const docType = inv.documentType ?? 'normal';
                    const isValued = inv.isValued !== false;

                    return (
                      <tr
                        key={inv.id}
                        className="group transition-colors hover:bg-[#F5F5F7]/70"
                      >
                        {/* Number */}
                        <td className="py-4 pl-6 pr-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <button
                              type="button"
                              onClick={() => onSelectIssuedInvoice(inv)}
                              className="font-mono text-[13px] font-semibold text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors"
                            >
                              {inv.number}
                            </button>
                            {visibleIssuedDuplicateMap[inv.id] && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenIssuedDuplicateCompare(inv);
                                }}
                                title={visibleIssuedDuplicateMap[inv.id]}
                                className="inline-flex items-center gap-1 rounded-full bg-[#FFF2F2] border border-[#FFB8B8] px-2 py-0.5 text-[10.5px] font-semibold text-[#C92A2A] hover:bg-[#FFE3E3] transition-colors cursor-pointer"
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>Posible duplicado · Comparar</span>
                              </button>
                            )}
                          </div>
                        </td>

                        {/* Client & Activity */}
                        <td className="py-4 px-4">
                          {(() => {
                            const matchedClient = matchClientForInvoice(inv, clients);
                            if (matchedClient && onOpenClientDashboard) {
                              return (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenClientDashboard(matchedClient);
                                  }}
                                  title={`Abrir Ficha 360º de ${matchedClient.name}`}
                                  className="block font-medium text-[#1D1D1F] hover:text-[#0071E3] hover:underline truncate max-w-[220px] text-left transition-colors"
                                >
                                  {inv.clientName}
                                </button>
                              );
                            }
                            return (
                              <p className="font-medium text-[#1D1D1F] truncate max-w-[220px]">
                                {inv.clientName}
                              </p>
                            );
                          })()}
                          <p className="text-[12px] text-[#6E6E73] mt-0.5">
                            {inv.activity}
                            {docType === 'rectificativa' && ' · Factura Rectificativa'}
                            {docType === 'proforma' && ' · Proforma'}
                            {docType === 'albaran' && (!isValued ? ' · Albarán (Sin valorar)' : ' · Albarán')}
                          </p>
                        </td>

                        {/* Date */}
                        <td className="py-4 px-4 text-[13px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                          {formatDateES(inv.issueDate)}
                        </td>

                        {/* Base */}
                        <td className={`py-4 px-4 text-right text-[13px] tabular-nums whitespace-nowrap ${
                          totals.baseImponible < 0 ? 'text-[#D32F2F] font-medium' : 'text-[#6E6E73]'
                        }`}>
                          {docType === 'albaran' && !isValued ? (
                            <span className="text-[12px] text-[#86868B] italic">Sin valorar</span>
                          ) : (
                            formatCurrency(totals.baseImponible)
                          )}
                        </td>

                        {/* Total */}
                        <td className={`py-4 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                          totals.total < 0 ? 'text-[#D32F2F]' : 'text-[#1D1D1F]'
                        }`}>
                          {docType === 'albaran' && !isValued ? (
                            <span className="text-[12px] text-[#86868B] italic font-normal">Sin valorar</span>
                          ) : (
                            formatCurrency(totals.total)
                          )}
                        </td>

                        {/* Visual Badge by Document Type */}
                        <td className="py-4 px-4 whitespace-nowrap">
                          {docType === 'normal' ? (
                            inv.status === 'Borrador' ? (
                              <StatusBadge label="Borrador" tone="neutral" icon="draft" />
                            ) : inv.status === 'Cobrada' ? (
                              <StatusBadge label="Cobrada" tone="success" icon="check" />
                            ) : (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#E8F8EE] text-[#1D7A3F] px-2.5 py-1 text-[12px] font-medium leading-none">
                                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>Emitida</span>
                              </span>
                            )
                          ) : docType === 'rectificativa' ? (
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#FFF0F0] text-[#D32F2F] px-2.5 py-1 text-[12px] font-medium leading-none">
                              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>Rectificativa</span>
                            </span>
                          ) : docType === 'proforma' ? (
                            inv.status === 'Convertida' ? (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-black/[0.05] text-[#6E6E73] px-2.5 py-1 text-[12px] font-medium leading-none">
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Proforma · Convertida</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#0071E3]/[0.08] text-[#0071E3] px-2.5 py-1 text-[12px] font-medium leading-none">
                                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Proforma · Sin validez fiscal</span>
                              </span>
                            )
                          ) : (
                            /* Albarán */
                            inv.status === 'Facturado' ? (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-black/[0.05] text-[#6E6E73] px-2.5 py-1 text-[12px] font-medium leading-none">
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Albarán · Facturado</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#FFF4E5] text-[#B25E09] px-2.5 py-1 text-[12px] font-medium leading-none">
                                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Albarán · Pendiente</span>
                              </span>
                            )
                          )}
                        </td>

                        {/* VeriFactu seal: Shown for Normal and Rectificativa */}
                        <td className="py-4 px-4 whitespace-nowrap">
                          {docType === 'normal' || docType === 'rectificativa' ? (
                            veriFactuEnabled ? (
                              <VeriFactuBadge locked={inv.veriFactuLocked} />
                            ) : (
                              <span className="inline-flex items-center rounded-lg bg-black/[0.04] px-2 py-1 text-[11px] font-medium text-[#6E6E73]">
                                En pausa
                              </span>
                            )
                          ) : (
                            <span className="text-[12px] text-[#86868B] font-medium pl-2">—</span>
                          )}
                        </td>

                        {/* Quick 1-Click Conversion Actions, Edit & Download PDF */}
                        <td className="py-4 px-4 whitespace-nowrap text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {(!veriFactuEnabled || !inv.veriFactuLocked) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectIssuedInvoice(inv);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2 py-1 text-[11px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                                title="Editar documento"
                                aria-label={`Editar documento ${inv.number}`}
                              >
                                <Pencil className="h-3 w-3 text-[#0071E3]" />
                                Editar
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQuickDownloadPdf(inv);
                              }}
                              disabled={downloadingInvoiceId === inv.id}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#0071E3] bg-[#0071E3]/[0.08] hover:bg-[#0071E3]/[0.18] transition-colors disabled:opacity-50"
                              title="Descargar PDF (1 clic)"
                              aria-label={`Descargar PDF de ${inv.number}`}
                            >
                              {downloadingInvoiceId === inv.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                            </button>

                            {onDuplicateInvoice && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDuplicateInvoice(inv);
                                }}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#1D1D1F] bg-black/[0.05] hover:bg-black/[0.1] transition-colors"
                                title="Duplicar factura en 1 clic (clonando conceptos)"
                                aria-label={`Duplicar documento ${inv.number}`}
                              >
                                <Copy className="h-3.5 w-3.5 text-[#6E6E73]" />
                              </button>
                            )}

                            {docType === 'proforma' ? (
                              inv.status !== 'Convertida' ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onConvertToInvoice?.(inv);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.09] px-2 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.18] transition-colors"
                                  title="Crear Factura Normal en borrador a partir de esta proforma"
                                >
                                  <FileText className="h-3 w-3" aria-hidden="true" />
                                  Convertir
                                </button>
                              ) : (
                                <span className="text-[11px] text-[#86868B] font-medium">Convertida</span>
                              )
                            ) : docType === 'albaran' ? (
                              inv.status !== 'Facturado' ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onConvertToInvoice?.(inv);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.09] px-2 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.18] transition-colors"
                                  title="Crear Factura Normal en borrador a partir de este albarán"
                                >
                                  <FileText className="h-3 w-3" aria-hidden="true" />
                                  Facturar
                                </button>
                              ) : (
                                <span className="text-[11px] text-[#86868B] font-medium">Facturado</span>
                              )
                            ) : null}

                            {onDeleteIssuedInvoice && (
                              <button
                                type="button"
                                disabled={deletingInvoiceId === inv.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleQuickDeleteIssued(inv);
                                }}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#C92A2A] bg-[#FFF2F2] hover:bg-[#FFE3E3] transition-colors disabled:opacity-50"
                                title="Eliminar documento"
                                aria-label={`Eliminar documento ${inv.number}`}
                              >
                                {deletingInvoiceId === inv.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </td>

                        {/* Open Details Chevron */}
                        <td className="py-4 pl-2 pr-6 text-right">
                          <button
                            type="button"
                            onClick={() => onSelectIssuedInvoice(inv)}
                            aria-label={`Ver documento ${inv.number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#86868B] hover:bg-white hover:text-[#1D1D1F]"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : filteredReceived.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#86868B]">
              <UploadCloud className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
              No hay gastos registrados con estos filtros
            </p>
            <button
              type="button"
              onClick={onOpenAiExpenseModal}
              className="mt-4 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#0077ED]"
            >
              Subir factura (Lectura IA)
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black/[0.05] text-[12px] font-medium text-[#6E6E73]">
                  <th className="py-3.5 pl-6 pr-4 font-medium">
                    <button
                      type="button"
                      onClick={() => handleSort('number')}
                      className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                        sortField === 'number' ? 'text-[#0071E3] font-semibold' : ''
                      }`}
                    >
                      <span>Nº Factura</span>
                      {sortField === 'number' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 font-medium">
                    <button
                      type="button"
                      onClick={() => handleSort('clientName')}
                      className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                        sortField === 'clientName' ? 'text-[#0071E3] font-semibold' : ''
                      }`}
                    >
                      <span>Proveedor y concepto</span>
                      {sortField === 'clientName' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 font-medium">Cuenta PGC</th>
                  <th className="py-3.5 px-4 font-medium">
                    <button
                      type="button"
                      onClick={() => handleSort('issueDate')}
                      className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                        sortField === 'issueDate' ? 'text-[#0071E3] font-semibold' : ''
                      }`}
                    >
                      <span>Fecha</span>
                      {sortField === 'issueDate' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                  <th className="py-3.5 px-4 font-medium text-right">Base</th>
                  <th className="py-3.5 px-4 font-medium text-right">IVA</th>
                  <th className="py-3.5 px-4 font-medium text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('total')}
                      className={`inline-flex items-center gap-1 ml-auto hover:text-[#1D1D1F] transition-colors ${
                        sortField === 'total' ? 'text-[#0071E3] font-semibold' : ''
                      }`}
                    >
                      <span>Total</span>
                      {sortField === 'total' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                  <th className="py-3.5 pl-4 pr-3 font-medium">
                    <button
                      type="button"
                      onClick={() => handleSort('status')}
                      className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                        sortField === 'status' ? 'text-[#0071E3] font-semibold' : ''
                      }`}
                    >
                      <span>Estado</span>
                      {sortField === 'status' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                  <th className="py-3.5 pl-2 pr-6 font-medium text-right"><span className="sr-only">Ver / Editar</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.04] text-[14px]">
                {filteredReceived.map((rec) => {
                  const totals = getReceivedInvoiceTotals(rec);
                  return (
                    <tr
                      key={rec.id}
                      onClick={() => onSelectReceivedInvoice?.(rec)}
                      className={`transition-colors hover:bg-[#F5F5F7]/70 ${
                        onSelectReceivedInvoice ? 'cursor-pointer' : ''
                      }`}
                    >
                      <td className="py-4 pl-6 pr-4 font-mono text-[13px] font-medium text-[#1D1D1F] whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <div className="flex items-center gap-2">
                            <span>{rec.number}</span>
                            {rec.attachmentPath && (
                              <span
                                title="Justificante adjunto en almacenamiento privado"
                                className="inline-flex items-center rounded-md bg-[#0071E3]/[0.08] p-1 text-[#0071E3]"
                              >
                                <FileCheck2 className="h-3 w-3" />
                              </span>
                            )}
                          </div>
                          {visibleReceivedDuplicateMap[rec.id] && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenReceivedDuplicateCompare(rec);
                              }}
                              title={visibleReceivedDuplicateMap[rec.id]}
                              className="inline-flex items-center gap-1 rounded-full bg-[#FFF2F2] border border-[#FFB8B8] px-2 py-0.5 font-sans text-[10.5px] font-semibold text-[#C92A2A] hover:bg-[#FFE3E3] transition-colors cursor-pointer"
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>Posible duplicado · Comparar</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-4 px-4">
                        <p className="font-medium text-[#1D1D1F] truncate max-w-[260px]">
                          {rec.supplierName}
                        </p>
                        <p className="text-[12px] text-[#6E6E73] truncate max-w-[280px] mt-0.5">
                          {rec.concept} · {rec.activity}
                        </p>
                      </td>
                      <td className="py-4 px-4 text-[12px] text-[#6E6E73] whitespace-nowrap">
                        <span className="font-mono font-medium text-[#1D1D1F] mr-1.5">
                          {rec.pgcAccountCode}
                        </span>
                        <span className="hidden xl:inline">{rec.pgcAccountName}</span>
                      </td>
                      <td className="py-4 px-4 text-[13px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                        {formatDateES(rec.issueDate)}
                      </td>
                      <td className="py-4 px-4 text-right text-[13px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                        {formatCurrency(totals.baseImponible)}
                      </td>
                      <td className="py-4 px-4 text-right text-[13px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                        {formatCurrency(totals.ivaAmount)}
                      </td>
                      <td className="py-4 px-4 text-right font-semibold tabular-nums text-[#1D1D1F] whitespace-nowrap">
                        {formatCurrency(totals.total)}
                      </td>
                      <td className="py-4 pl-4 pr-3 whitespace-nowrap">
                        <StatusBadge
                          label={rec.status}
                          tone={rec.status === 'Contabilizada' ? 'success' : 'warning'}
                        />
                      </td>
                      <td className="py-4 pl-2 pr-6 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectReceivedInvoice?.(rec);
                          }}
                          aria-label={`Ver o editar gasto ${rec.number}`}
                          className="flex h-8 w-8 ml-auto items-center justify-center rounded-xl text-[#86868B] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <InvoicesReportPdfModal
        isOpen={isInvoicesPdfModalOpen}
        onClose={() => setIsInvoicesPdfModalOpen(false)}
        issuedInvoices={issuedInvoices}
        clients={clients}
        organization={organizationInfo}
      />

      {/* Inline PDF Preview Modal for Duplicate Comparison */}
      {pdfPreviewState && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Vista previa PDF factura ${pdfPreviewState.invoice.number}`}
        >
          <div className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-[0_24px_60px_rgba(0,0,0,0.28)] border border-black/[0.08]">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-black/[0.06] bg-[#FBFBFD]">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#1D1D1F] truncate">
                  Vista previa · {pdfPreviewState.invoice.number} ({pdfPreviewState.invoice.clientName})
                </h3>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleQuickDownloadPdf(pdfPreviewState.invoice)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-[#0077ED] transition-colors"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Descargar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleClosePdfPreview}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3.5 py-2 text-[12.5px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cerrar vista previa</span>
                </button>
              </div>
            </div>
            <iframe
              src={pdfPreviewState.blobUrl}
              title={`Vista previa PDF ${pdfPreviewState.invoice.number}`}
              className="flex-1 w-full bg-[#525659]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
