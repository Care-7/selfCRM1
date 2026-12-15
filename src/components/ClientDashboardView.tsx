import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Building2,
  Download,
  ExternalLink,
  FileText,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Receipt,
  CreditCard,
  Loader2,
} from 'lucide-react';
import type {
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import {
  formatCurrency,
  formatDateES,
  getIssuedInvoiceTotals,
} from '../utils/finance';
import {
  buildContact360Summary,
  computeClientDashboardMetrics,
} from '../utils/clientReports';
import type { OrganizationCustomRules } from '../utils/tenantCustomizations';
import { downloadInvoicePdf } from '../services/invoicePdfService';
import {
  downloadClientDossierPdf,
  type ReportOrganizationInfo,
} from '../services/reportsPdfService';
import { SegmentedControl } from './SegmentedControl';
import { StatusBadge } from './StatusBadge';

type ClientDashboardTab = 'facturas' | 'contabilidad' | 'ficha';

interface ClientDashboardViewProps {
  client: Contact;
  clients: Contact[];
  suppliers: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries: ManualJournalEntry[];
  veriFactuEnabled?: boolean;
  organizationInfo?: ReportOrganizationInfo;
  customRules?: OrganizationCustomRules;
  onBack: () => void;
  onEditClient: (client: Contact) => void;
  onCreateInvoiceForClient: (client: Contact) => void;
  onOpenInvoice: (invoice: IssuedInvoice) => void;
  onOpenLedgerInAccounting?: (client: Contact) => void;
  onEditManualEntry?: (entry: ManualJournalEntry) => void;
}

export function ClientDashboardView({
  client,
  clients,
  suppliers,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  veriFactuEnabled = false,
  organizationInfo,
  customRules,
  onBack,
  onEditClient,
  onCreateInvoiceForClient,
  onOpenInvoice,
  onOpenLedgerInAccounting,
  onEditManualEntry,
}: ClientDashboardViewProps) {
  const [activeTab, setActiveTab] = useState<ClientDashboardTab>('facturas');
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [isDownloadingDossier, setIsDownloadingDossier] = useState(false);

  const metrics = useMemo(
    () =>
      computeClientDashboardMetrics({
        client,
        issuedInvoices,
        receivedInvoices,
        manualEntries,
        clients,
        suppliers,
      }),
    [client, issuedInvoices, receivedInvoices, manualEntries, clients, suppliers]
  );

  const summary360 = useMemo(
    () =>
      buildContact360Summary({
        contact: client,
        issuedInvoices,
        receivedInvoices,
        manualEntries,
        customRules,
      }),
    [client, issuedInvoices, receivedInvoices, manualEntries, customRules]
  );

  const tabOptions: { value: ClientDashboardTab; label: string }[] = [
    { value: 'facturas', label: `Facturas Asociadas (${metrics.totalDocumentsCount})` },
    { value: 'contabilidad', label: `Contabilidad Asociada (${summary360.ledgerMovements.length})` },
    { value: 'ficha', label: 'Ficha Fiscal y Contacto' },
  ];

  const handleDownloadInvoicePdf = async (inv: IssuedInvoice) => {
    try {
      setDownloadingInvoiceId(inv.id);
      await new Promise((resolve) => setTimeout(resolve, 100));
      downloadInvoicePdf(inv, {
        organizationName: organizationInfo?.name,
        organizationTaxId: organizationInfo?.taxId,
        organizationAddress: organizationInfo?.address,
        organizationEmail: organizationInfo?.email,
        verifactuEnabled: veriFactuEnabled,
      });
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const handleDownloadClientPdf = async () => {
    try {
      setIsDownloadingDossier(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      downloadClientDossierPdf({
        client,
        issuedInvoices,
        receivedInvoices,
        manualEntries,
        clients,
        suppliers,
        organization: organizationInfo,
      });
    } finally {
      setIsDownloadingDossier(false);
    }
  };

  const handleOpenLedgerEntrySource = (
    sourceType: string,
    sourceRecordId?: string,
    entryId?: string,
    isManual?: boolean
  ) => {
    if ((isManual || sourceType === 'manual' || sourceType === 'imported') && entryId && onEditManualEntry) {
      const cleanId = entryId.startsWith('man-') ? entryId.replace(/^man-/, '') : entryId;
      const found = manualEntries.find((m) => m.id === cleanId || m.id === entryId);
      if (found) {
        onEditManualEntry(found);
        return;
      }
    }
    if ((sourceType === 'emitida' || sourceType === 'cobro') && sourceRecordId) {
      const foundInv = issuedInvoices.find((i) => i.id === sourceRecordId);
      if (foundInv) {
        onOpenInvoice(foundInv);
        return;
      }
    }
    if (onOpenLedgerInAccounting) {
      onOpenLedgerInAccounting(client);
    }
  };

  return (
    <div className="space-y-6">
      {/* Clean iOS White Header Card */}
      <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-3">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 -ml-2.5 text-[13px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.08] transition-colors"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Volver</span>
            </button>

            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-[#1D1D1F] leading-tight">
                  {client.name}
                </h1>
                <StatusBadge
                  label={client.status}
                  tone={client.status === 'Activo' ? 'success' : 'neutral'}
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5F5F7] px-2.5 py-1 font-mono text-[12px] font-medium text-[#1D1D1F] tabular-nums">
                  <span className="text-[#86868B] font-sans font-normal">NIF/CIF</span>
                  <span>{client.nif || 'Sin NIF'}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1 font-mono text-[12px] font-semibold text-[#0071E3] tabular-nums">
                  <span className="font-sans font-medium text-[#0071E3]/80">Subcuenta PGC</span>
                  <span>{client.accountCode?.trim() || '430'}</span>
                </span>

                {client.activity && (
                  <span className="inline-flex items-center rounded-lg bg-black/[0.04] px-2.5 py-1 text-[12px] font-medium text-[#6E6E73]">
                    {client.activity}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2.5 lg:pt-7">
            <button
              type="button"
              onClick={() => onCreateInvoiceForClient(client)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.22)] hover:bg-[#0077ED] transition-colors"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Nueva Factura</span>
            </button>

            <button
              type="button"
              onClick={() => onEditClient(client)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
            >
              <Pencil className="h-3.5 w-3.5 text-[#0071E3]" aria-hidden="true" />
              <span>Editar Datos</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadClientPdf}
              disabled={isDownloadingDossier}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:bg-[#F5F5F7] transition-colors disabled:opacity-50"
            >
              {isDownloadingDossier ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#0071E3]" aria-hidden="true" />
              ) : (
                <Download className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
              )}
              <span>Descargar Informe PDF del Cliente</span>
            </button>
          </div>
        </div>
      </div>

      {/* 4 Top KPI Cards (Unified 360°: Facturación + Contabilidad 430*) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
          <p className="text-[12px] font-medium text-[#6E6E73]">Saldo Inicial (Apertura)</p>
          <p className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-[#1D1D1F] tabular-nums">
            {formatCurrency(summary360.openingBalance)}
          </p>
          <p className="mt-1 text-[12px] text-[#86868B]">
            Cuenta {summary360.accountCode} · {summary360.journalMovementsCount} apuntes
          </p>
        </div>

        <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
          <p className="text-[12px] font-medium text-[#6E6E73]">Total Facturado / Devengado</p>
          <p className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-[#1D1D1F] tabular-nums">
            {formatCurrency(summary360.totalBilledOrPurchased)}
          </p>
          <p className="mt-1 text-[12px] text-[#86868B]">
            {metrics.fiscalInvoiceCount} facturas emitidas + cargos 430*
          </p>
        </div>

        <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
          <p className="text-[12px] font-medium text-[#6E6E73]">Total Cobrado</p>
          <p className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-[#1D7A3F] tabular-nums">
            {formatCurrency(summary360.totalSettled)}
          </p>
          <p className="mt-1 text-[12px] text-[#86868B]">
            Ingresos liquidados en tesorería / Haber 430*
          </p>
        </div>

        <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
          <p className="text-[12px] font-medium text-[#6E6E73]">Saldo Vivo Pendiente</p>
          <p
            className={`mt-2 text-[26px] font-semibold tracking-[-0.025em] tabular-nums ${
              Math.abs(summary360.pendingBalance) > 0.005 ? 'text-[#B25E09]' : 'text-[#1D7A3F]'
            }`}
          >
            {formatCurrency(summary360.pendingBalance)}
          </p>
          <p className="mt-1 text-[12px] text-[#86868B]">
            {Math.abs(summary360.pendingBalance) > 0.005
              ? 'Debe − Haber en Libro Mayor'
              : 'Al corriente de pago'}
          </p>
        </div>
      </div>

      {/* Internal Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={tabOptions}
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="Secciones de la ficha del cliente"
        />

        {activeTab === 'contabilidad' && onOpenLedgerInAccounting && (
          <button
            type="button"
            onClick={() => onOpenLedgerInAccounting(client)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.06] px-3.5 py-2 text-[13px] font-medium text-[#0071E3] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:bg-[#0071E3]/[0.06] transition-colors"
          >
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            <span>Abrir en Contabilidad completa</span>
          </button>
        )}
      </div>

      {/* TAB 1: Facturas Asociadas */}
      {activeTab === 'facturas' && (
        <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
          {metrics.invoices.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#86868B]">
                <Receipt className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
                No hay facturas asociadas a este cliente
              </p>
              <p className="mt-1 text-[13px] text-[#6E6E73] max-w-sm">
                Emite tu primera factura para {client.name} y se reflejará automáticamente en su resumen y contabilidad.
              </p>
              <button
                type="button"
                onClick={() => onCreateInvoiceForClient(client)}
                className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#0077ED]"
              >
                <Plus className="h-4 w-4" />
                Nueva Factura
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.05] text-[12px] font-medium text-[#6E6E73]">
                    <th className="py-3.5 pl-6 pr-4 font-medium">Nº Factura</th>
                    <th className="py-3.5 px-4 font-medium">Fecha</th>
                    <th className="py-3.5 px-4 font-medium text-right">Base</th>
                    <th className="py-3.5 px-4 font-medium text-right">Total</th>
                    <th className="py-3.5 px-4 font-medium">Estado</th>
                    <th className="py-3.5 pl-4 pr-6 font-medium text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.04] text-[14px]">
                  {metrics.invoices.map((inv) => {
                    const totals = getIssuedInvoiceTotals(inv);
                    const docType = inv.documentType ?? 'normal';
                    const tone =
                      docType === 'rectificativa'
                        ? 'error'
                        : inv.status === 'Cobrada'
                        ? 'success'
                        : inv.status === 'Pendiente'
                        ? 'warning'
                        : 'neutral';
                    const statusLabel =
                      docType === 'rectificativa'
                        ? 'Rectificativa'
                        : docType === 'proforma'
                        ? `Proforma · ${inv.status}`
                        : docType === 'albaran'
                        ? `Albarán · ${inv.status}`
                        : inv.status;

                    return (
                      <tr key={inv.id} className="hover:bg-[#F5F5F7]/70 transition-colors">
                        <td className="py-3.5 pl-6 pr-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenInvoice(inv)}
                            className="font-mono text-[13px] font-semibold text-[#1D1D1F] hover:text-[#0071E3] transition-colors"
                          >
                            {inv.number}
                          </button>
                        </td>
                        <td className="py-3.5 px-4 text-[13px] text-[#6E6E73] tabular-nums whitespace-nowrap">
                          {formatDateES(inv.issueDate)}
                        </td>
                        <td className="py-3.5 px-4 text-right text-[13px] text-[#6E6E73] tabular-nums whitespace-nowrap">
                          {formatCurrency(totals.baseImponible)}
                        </td>
                        <td
                          className={`py-3.5 px-4 text-right font-semibold tabular-nums whitespace-nowrap ${
                            totals.total < 0 ? 'text-[#D32F2F]' : 'text-[#1D1D1F]'
                          }`}
                        >
                          {formatCurrency(totals.total)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <StatusBadge label={statusLabel} tone={tone} />
                        </td>
                        <td className="py-3.5 pl-4 pr-6 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenInvoice(inv)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.08] transition-colors"
                            >
                              <Pencil className="h-3 w-3 text-[#0071E3]" aria-hidden="true" />
                              <span>Ver / Editar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadInvoicePdf(inv)}
                              disabled={downloadingInvoiceId === inv.id}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1.5 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors disabled:opacity-50"
                              title={`Descargar PDF de ${inv.number}`}
                            >
                              {downloadingInvoiceId === inv.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>PDF</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Contabilidad Asociada (Libro Mayor) */}
      {activeTab === 'contabilidad' && (
        <div className="space-y-4">
          {/* Account Summary Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#6E6E73]">
                Sumas Debe ({summary360.accountCode})
              </p>
              <p className="mt-1.5 text-[20px] font-semibold text-[#1D1D1F] tabular-nums">
                {formatCurrency(summary360.ledgerTotalDebit)}
              </p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#6E6E73]">
                Sumas Haber ({summary360.accountCode})
              </p>
              <p className="mt-1.5 text-[20px] font-semibold text-[#1D1D1F] tabular-nums">
                {formatCurrency(summary360.ledgerTotalCredit)}
              </p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-medium uppercase tracking-wider text-[#6E6E73]">
                  Saldo Mayor Actual
                </p>
                <StatusBadge
                  label={
                    summary360.ledgerClosingBalanceType === 'D'
                      ? 'Deudor (D)'
                      : summary360.ledgerClosingBalanceType === 'H'
                      ? 'Acreedor (H)'
                      : 'Saldada'
                  }
                  tone={
                    summary360.ledgerClosingBalanceType === 'D'
                      ? 'accent'
                      : summary360.ledgerClosingBalanceType === 'H'
                      ? 'warning'
                      : 'success'
                  }
                />
              </div>
              <p className="mt-1.5 text-[20px] font-semibold text-[#0071E3] tabular-nums">
                {formatCurrency(summary360.ledgerClosingBalance)}
              </p>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04]">
            <div className="px-6 py-4 border-b border-black/[0.05] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-semibold text-[#1D1D1F]">
                  Extracto de Libro Mayor · {summary360.accountName}
                </h2>
                <p className="text-[12px] text-[#6E6E73] mt-0.5">
                  Movimientos cronológicos con saldo acumulado línea a línea
                </p>
              </div>
            </div>

            {summary360.ledgerMovements.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
                <BookOpen className="h-7 w-7 text-[#86868B] mb-2" aria-hidden="true" />
                <p className="text-[14px] font-semibold text-[#1D1D1F]">
                  Sin movimientos contables registrados
                </p>
                <p className="mt-1 text-[13px] text-[#6E6E73] max-w-md">
                  Al emitir facturas o registrar asientos manuales en la cuenta{' '}
                  <span className="font-mono">{summary360.accountCode}</span>, aparecerán aquí automáticamente.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-black/[0.02] border-b border-black/[0.05] text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
                      <th className="py-3 px-4 w-28">Fecha</th>
                      <th className="py-3 px-3 w-20">Asiento</th>
                      <th className="py-3 px-3 w-32">Documento</th>
                      <th className="py-3 px-4">Concepto</th>
                      <th className="py-3 px-4 text-right w-28">Debe</th>
                      <th className="py-3 px-4 text-right w-28">Haber</th>
                      <th className="py-3 px-4 text-right w-32">Saldo Acum.</th>
                      <th className="py-3 px-3 text-center w-14">D/H</th>
                      <th className="py-3 px-4 text-right w-28">Origen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.03]">
                    {summary360.ledgerMovements.map((m) => {
                      const isManualMovement =
                        m.isManual || m.sourceType === 'manual' || m.sourceType === 'imported';
                      return (
                        <tr key={m.id} className="hover:bg-[#F5F5F7]/60 transition-colors">
                          <td className="py-2.5 px-4 text-[#6E6E73] tabular-nums whitespace-nowrap">
                            {formatDateES(m.date)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[12px] font-semibold text-[#0071E3] whitespace-nowrap">
                            #{m.entryNumber}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[12px] text-[#1D1D1F] whitespace-nowrap">
                            {m.documentNumber || '—'}
                          </td>
                          <td className="py-2.5 px-4 text-[#1D1D1F] max-w-xs truncate">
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
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                handleOpenLedgerEntrySource(
                                  m.sourceType,
                                  m.sourceRecordId,
                                  m.entryId,
                                  m.isManual
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.16] transition-colors"
                            >
                              {isManualMovement ? (
                                <>
                                  <Pencil className="h-3 w-3" aria-hidden="true" />
                                  <span>Asiento</span>
                                </>
                              ) : (
                                <>
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  <span>Factura</span>
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-black/[0.025] border-t border-black/[0.06] font-semibold text-[#1D1D1F]">
                      <td colSpan={4} className="py-3 px-4 text-[13px]">
                        Totales cuenta {summary360.accountCode}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        {formatCurrency(summary360.ledgerTotalDebit)}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        {formatCurrency(summary360.ledgerTotalCredit)}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums text-[#0071E3]">
                        {formatCurrency(summary360.ledgerClosingBalance)}
                      </td>
                      <td className="py-3 px-3 text-center font-mono text-[12px] font-bold text-[#0071E3]">
                        {summary360.ledgerClosingBalanceType}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Ficha Fiscal y Contacto */}
      {activeTab === 'ficha' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[#1D1D1F] flex items-center gap-2">
                <Building2 className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
                <span>Identificación Fiscal y Contable</span>
              </h2>
              <button
                type="button"
                onClick={() => onEditClient(client)}
                className="text-[12px] font-medium text-[#0071E3] hover:underline"
              >
                Editar
              </button>
            </div>

            <dl className="divide-y divide-black/[0.04] text-[13px]">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Razón social / Nombre</dt>
                <dd className="font-medium text-[#1D1D1F] text-right">{client.name}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">NIF / CIF / NIE</dt>
                <dd className="font-mono font-medium text-[#1D1D1F] tabular-nums">{client.nif || '—'}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Subcuenta PGC</dt>
                <dd className="font-mono font-semibold text-[#0071E3] tabular-nums">
                  {client.accountCode?.trim() || '430 (genérica)'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Actividad asociada</dt>
                <dd className="font-medium text-[#1D1D1F] text-right">{client.activity || '—'}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Impuestos por defecto</dt>
                <dd className="font-medium text-[#1D1D1F] tabular-nums">
                  IVA {client.defaultIva}% · IRPF {client.defaultIrpf}%
                </dd>
              </div>
              {client.paymentTerms && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#6E6E73]">Condiciones de cobro</dt>
                  <dd className="font-medium text-[#1D1D1F] text-right">{client.paymentTerms}</dd>
                </div>
              )}
              {client.iban && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#6E6E73] flex items-center gap-1.5">
                    <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>IBAN</span>
                  </dt>
                  <dd className="font-mono text-[#1D1D1F] tabular-nums">{client.iban}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] space-y-4">
            <h2 className="text-[15px] font-semibold text-[#1D1D1F] flex items-center gap-2">
              <MapPin className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
              <span>Dirección y Datos de Contacto</span>
            </h2>

            <dl className="divide-y divide-black/[0.04] text-[13px]">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Dirección</dt>
                <dd className="font-medium text-[#1D1D1F] text-right">{client.address || '—'}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Población</dt>
                <dd className="font-medium text-[#1D1D1F] text-right">{client.city || '—'}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73]">Código Postal</dt>
                <dd className="font-mono font-medium text-[#1D1D1F] tabular-nums">
                  {client.postalCode || '—'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73] flex items-center gap-1.5">
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Teléfono</span>
                </dt>
                <dd className="font-medium text-[#1D1D1F] tabular-nums">{client.phone || '—'}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[#6E6E73] flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Correo electrónico</span>
                </dt>
                <dd className="font-medium text-[#1D1D1F] text-right">{client.email || '—'}</dd>
              </div>
              {client.notes && (
                <div className="py-3 space-y-1">
                  <dt className="text-[#6E6E73] flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Notas internas</span>
                  </dt>
                  <dd className="text-[#1D1D1F] whitespace-pre-line">{client.notes}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
