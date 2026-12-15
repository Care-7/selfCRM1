import { useMemo, useState } from 'react';
import { Download, FileText, Loader2, X } from 'lucide-react';
import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import { formatCurrency } from '../utils/finance';
import {
  buildAccountingReportDataset,
  buildClientsReportDataset,
  buildInvoicesReportDataset,
  type AccountingReportMode,
  type InvoicesReportStatusFilter,
} from '../utils/clientReports';
import {
  downloadAccountingReportPdf,
  downloadClientsReportPdf,
  downloadInvoicesReportPdf,
  type ReportOrganizationInfo,
} from '../services/reportsPdfService';
import { AccountSearchCombobox } from './AccountSearchCombobox';

// ============================================================================
// 1. CLIENTS PDF REPORT MODAL
// ============================================================================

interface ClientsReportPdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  organization?: ReportOrganizationInfo;
}

export function ClientsReportPdfModal({
  isOpen,
  onClose,
  clients,
  issuedInvoices,
  organization,
}: ClientsReportPdfModalProps) {
  const [onlyPending, setOnlyPending] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);

  const preview = useMemo(
    () =>
      buildClientsReportDataset({
        clients,
        issuedInvoices,
        onlyWithPendingBalance: onlyPending,
      }),
    [clients, issuedInvoices, onlyPending]
  );

  if (!isOpen) return null;

  const handleDownload = async () => {
    try {
      setIsGenerating(true);
      await new Promise((r) => setTimeout(r, 80));
      downloadClientsReportPdf({
        clients,
        issuedInvoices,
        onlyWithPendingBalance: onlyPending,
        organization,
      });
      onClose();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Generar Informe PDF de Clientes"
    >
      <div className="w-full max-w-md rounded-2xl bg-white shadow-[0_24px_60px_rgba(0,0,0,0.18)] border border-black/[0.06] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/[0.05]">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#0071E3]/[0.1] text-[#0071E3]">
              <FileText className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[16px] font-semibold text-[#1D1D1F]">Informe PDF de Clientes</h2>
              <p className="text-[12px] text-[#6E6E73]">Listado con facturación, cobros y saldo vivo</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6E73] hover:bg-black/[0.05]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="space-y-2">
            <label className="text-[12px] font-semibold text-[#6E6E73] uppercase tracking-wider">
              Alcance del listado
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setOnlyPending(false)}
                className={`rounded-xl px-3.5 py-2.5 text-[13px] font-medium border transition-colors text-left ${
                  !onlyPending
                    ? 'bg-[#0071E3]/[0.08] border-[#0071E3] text-[#0071E3]'
                    : 'bg-[#F5F5F7] border-transparent text-[#1D1D1F] hover:bg-black/[0.06]'
                }`}
              >
                Todos los clientes
              </button>
              <button
                type="button"
                onClick={() => setOnlyPending(true)}
                className={`rounded-xl px-3.5 py-2.5 text-[13px] font-medium border transition-colors text-left ${
                  onlyPending
                    ? 'bg-[#0071E3]/[0.08] border-[#0071E3] text-[#0071E3]'
                    : 'bg-[#F5F5F7] border-transparent text-[#1D1D1F] hover:bg-black/[0.06]'
                }`}
              >
                Solo saldo pendiente
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-[#F5F5F7] p-4 grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-[11px] text-[#6E6E73]">Clientes</p>
              <p className="text-[15px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {preview.totals.clientCount}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Facturado</p>
              <p className="text-[14px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {formatCurrency(preview.totals.totalBilled)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Pendiente</p>
              <p className="text-[14px] font-semibold text-[#B25E09] tabular-nums mt-0.5">
                {formatCurrency(preview.totals.totalPending)}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 px-6 py-4 bg-[#FBFBFD] border-t border-black/[0.05]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-[13px] font-medium text-[#6E6E73] hover:bg-black/[0.05]"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={isGenerating}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] disabled:opacity-50"
          >
            {isGenerating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>Descargar PDF</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 2. INVOICES PDF REPORT MODAL
// ============================================================================

interface InvoicesReportPdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  issuedInvoices: IssuedInvoice[];
  clients: Contact[];
  organization?: ReportOrganizationInfo;
}

export function InvoicesReportPdfModal({
  isOpen,
  onClose,
  issuedInvoices,
  clients,
  organization,
}: InvoicesReportPdfModalProps) {
  const currentYear = new Date().getFullYear();
  const [dateFrom, setDateFrom] = useState(`${currentYear}-01-01`);
  const [dateTo, setDateTo] = useState(`${currentYear}-12-31`);
  const [statusFilter, setStatusFilter] = useState<InvoicesReportStatusFilter>('all');
  const [clientId, setClientId] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);

  const preview = useMemo(
    () =>
      buildInvoicesReportDataset({
        issuedInvoices,
        clients,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        statusFilter,
        clientId: clientId || undefined,
      }),
    [issuedInvoices, clients, dateFrom, dateTo, statusFilter, clientId]
  );

  if (!isOpen) return null;

  const handleDownload = async () => {
    try {
      setIsGenerating(true);
      await new Promise((r) => setTimeout(r, 80));
      downloadInvoicesReportPdf({
        issuedInvoices,
        clients,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        statusFilter,
        clientId: clientId || undefined,
        organization,
      });
      onClose();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Generar Informe PDF de Facturas"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-[0_24px_60px_rgba(0,0,0,0.18)] border border-black/[0.06] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/[0.05]">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#0071E3]/[0.1] text-[#0071E3]">
              <FileText className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[16px] font-semibold text-[#1D1D1F]">Informe PDF de Facturas</h2>
              <p className="text-[12px] text-[#6E6E73]">Desglose fiscal por fechas, estado y cliente</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6E73] hover:bg-black/[0.05]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="inv-report-from"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Fecha Desde
              </label>
              <input
                id="inv-report-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="inv-report-to"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Fecha Hasta
              </label>
              <input
                id="inv-report-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="inv-report-status"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Estado
              </label>
              <select
                id="inv-report-status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as InvoicesReportStatusFilter)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
              >
                <option value="all">Todas</option>
                <option value="Pendiente">Pendientes</option>
                <option value="Cobrada">Cobradas</option>
                <option value="Borrador">Borradores</option>
                <option value="rectificativa">Rectificativas</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="inv-report-client"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Cliente
              </label>
              <select
                id="inv-report-client"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
              >
                <option value="">Todos los clientes</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.accountCode ? `${c.accountCode} · ` : ''}
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl bg-[#F5F5F7] p-4 grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-[11px] text-[#6E6E73]">Facturas</p>
              <p className="text-[15px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {preview.summary.invoiceCount}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Base Imponible</p>
              <p className="text-[14px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {formatCurrency(preview.summary.totalBase)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Total Facturado</p>
              <p className="text-[14px] font-semibold text-[#0071E3] tabular-nums mt-0.5">
                {formatCurrency(preview.summary.totalBilled)}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 px-6 py-4 bg-[#FBFBFD] border-t border-black/[0.05]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-[13px] font-medium text-[#6E6E73] hover:bg-black/[0.05]"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={isGenerating}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] disabled:opacity-50"
          >
            {isGenerating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>Descargar PDF</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 3. ACCOUNTING PDF REPORT MODAL
// ============================================================================

interface AccountingReportPdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries: ManualJournalEntry[];
  clients?: Contact[];
  suppliers?: Contact[];
  activityFilter: ActivityFilter;
  defaultYear: number;
  ledgerAccounts: Array<{ accountCode: string; accountName: string; movementCount?: number }>;
  organization?: ReportOrganizationInfo;
}

export function AccountingReportPdfModal({
  isOpen,
  onClose,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  clients = [],
  suppliers = [],
  activityFilter,
  defaultYear,
  ledgerAccounts,
  organization,
}: AccountingReportPdfModalProps) {
  const [dateFrom, setDateFrom] = useState(`${defaultYear}-01-01`);
  const [dateTo, setDateTo] = useState(`${defaultYear}-12-31`);
  const [mode, setMode] = useState<AccountingReportMode>('mayor');
  const [selectedAccounts, setSelectedAccounts] = useState<Array<{ code: string; name: string }>>([]);
  const [groupByParent3, setGroupByParent3] = useState(true);
  const [comboboxKey, setComboboxKey] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);

  const selectedCodes = useMemo(() => selectedAccounts.map((a) => a.code), [selectedAccounts]);

  const preview = useMemo(
    () =>
      buildAccountingReportDataset({
        issuedInvoices,
        receivedInvoices,
        manualEntries,
        clients,
        suppliers,
        activityFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        mode,
        selectedAccountCodes: selectedCodes,
        groupByParent3,
      }),
    [
      issuedInvoices,
      receivedInvoices,
      manualEntries,
      clients,
      suppliers,
      activityFilter,
      dateFrom,
      dateTo,
      mode,
      selectedCodes,
      groupByParent3,
    ]
  );

  if (!isOpen) return null;

  const handleAddAccount = (code: string, name: string) => {
    const clean = code.trim();
    if (!clean) return;
    if (clean.length > 3) {
      setGroupByParent3(false);
    }
    setSelectedAccounts((prev) => {
      if (prev.some((a) => a.code.toLowerCase() === clean.toLowerCase())) return prev;
      return [...prev, { code: clean, name: name || clean }];
    });
    setComboboxKey((k) => k + 1);
  };

  const handleRemoveAccount = (code: string) => {
    setSelectedAccounts((prev) => prev.filter((a) => a.code !== code));
  };

  const handleDownload = async () => {
    try {
      setIsGenerating(true);
      await new Promise((r) => setTimeout(r, 80));
      downloadAccountingReportPdf({
        issuedInvoices,
        receivedInvoices,
        manualEntries,
        clients,
        suppliers,
        activityFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        mode,
        selectedAccountCodes: selectedCodes,
        groupByParent3,
        organization,
      });
      onClose();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Generar Informe PDF de Contabilidad"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-[0_24px_60px_rgba(0,0,0,0.18)] border border-black/[0.06] overflow-visible">
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/[0.05]">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#0071E3]/[0.1] text-[#0071E3]">
              <FileText className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[16px] font-semibold text-[#1D1D1F]">Informe PDF de Contabilidad</h2>
              <p className="text-[12px] text-[#6E6E73]">Libro Mayor o Balance de Sumas y Saldos por periodo y cuentas</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6E73] hover:bg-black/[0.05]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="acc-report-from"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Fecha Desde
              </label>
              <input
                id="acc-report-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="acc-report-to"
                className="block text-[12px] font-medium text-[#6E6E73] mb-1"
              >
                Fecha Hasta
              </label>
              <input
                id="acc-report-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#6E6E73] mb-1.5">
              Modalidad de informe
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode('mayor')}
                className={`rounded-xl px-3.5 py-2.5 text-[13px] font-medium border transition-colors text-left ${
                  mode === 'mayor'
                    ? 'bg-[#0071E3]/[0.08] border-[#0071E3] text-[#0071E3]'
                    : 'bg-[#F5F5F7] border-transparent text-[#1D1D1F] hover:bg-black/[0.06]'
                }`}
              >
                Extracto de Libro Mayor
              </button>
              <button
                type="button"
                onClick={() => setMode('sumas_saldos')}
                className={`rounded-xl px-3.5 py-2.5 text-[13px] font-medium border transition-colors text-left ${
                  mode === 'sumas_saldos'
                    ? 'bg-[#0071E3]/[0.08] border-[#0071E3] text-[#0071E3]'
                    : 'bg-[#F5F5F7] border-transparent text-[#1D1D1F] hover:bg-black/[0.06]'
                }`}
              >
                Balance Sumas y Saldos
              </button>
            </div>
            <label className="mt-2.5 inline-flex items-center gap-2 text-[12.5px] font-medium text-[#1D1D1F] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={groupByParent3}
                onChange={(e) => setGroupByParent3(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[#0071E3] cursor-pointer"
              />
              <span>Agrupar cuentas PGC por cuenta padre (3 dígitos)</span>
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium text-[#6E6E73]">
                Cuentas PGC (vacío = todas las cuentas con movimiento)
              </label>
              {selectedAccounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedAccounts([])}
                  className="text-[11px] font-medium text-[#0071E3] hover:underline"
                >
                  Limpiar selección
                </button>
              )}
            </div>

            <AccountSearchCombobox
              key={comboboxKey}
              value=""
              onChange={(code, name) => handleAddAccount(code, name || code)}
              accounts={ledgerAccounts}
              clients={clients}
              suppliers={suppliers}
              includeStandardPgc={true}
              allowCustomCode={true}
              placeholder="Añadir cuenta PGC (430, 572, 623…) o cliente…"
              ariaLabel="Añadir cuenta PGC al informe PDF"
            />

            {selectedAccounts.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {selectedAccounts.map((acc) => (
                  <span
                    key={acc.code}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3]/[0.09] px-2.5 py-1 text-[12px] font-medium text-[#0071E3]"
                  >
                    <span className="font-mono font-semibold">{acc.code}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveAccount(acc.code)}
                      aria-label={`Quitar cuenta ${acc.code}`}
                      className="hover:text-[#1D1D1F]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-[#86868B]">
                Se incluirán todas las cuentas con movimientos en el rango de fechas seleccionado.
              </p>
            )}
          </div>

          <div className="rounded-xl bg-[#F5F5F7] p-4 grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-[11px] text-[#6E6E73]">Cuentas</p>
              <p className="text-[15px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {preview.ledgerAccounts.length}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Sumas Debe</p>
              <p className="text-[14px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {formatCurrency(preview.trialBalance.totalDebit)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6E6E73]">Sumas Haber</p>
              <p className="text-[14px] font-semibold text-[#1D1D1F] tabular-nums mt-0.5">
                {formatCurrency(preview.trialBalance.totalCredit)}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 px-6 py-4 bg-[#FBFBFD] border-t border-black/[0.05] rounded-b-2xl">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-[13px] font-medium text-[#6E6E73] hover:bg-black/[0.05]"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={isGenerating}
            className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED] disabled:opacity-50"
          >
            {isGenerating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>Descargar PDF</span>
          </button>
        </div>
      </div>
    </div>
  );
}
