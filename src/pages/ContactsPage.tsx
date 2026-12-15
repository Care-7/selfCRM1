import { useMemo, useState } from 'react';
import {
  Search,
  Plus,
  ChevronRight,
  Users,
  Loader2,
  BookOpen,
  FileText,
  LayoutDashboard,
  Upload,
  RefreshCw,
} from 'lucide-react';
import type {
  ActivityFilter,
  Contact,
  ContactKind,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import {
  formatCurrency,
  matchesActivity,
} from '../utils/finance';
import { generatePgcJournalEntries } from '../utils/pgcAccounting';
import {
  buildContact360Summary,
  detectMissingContactsFromAccounting,
  type Contact360Summary,
  type MissingAccountingContact,
} from '../utils/clientReports';
import {
  resolvePilotoClient430Code,
  type OrganizationCustomRules,
} from '../utils/tenantCustomizations';
import type { ReportOrganizationInfo } from '../services/reportsPdfService';
import { StatusBadge } from '../components/StatusBadge';
import { ClientsReportPdfModal } from '../components/ReportExportModals';

interface ContactsPageProps {
  kind: ContactKind;
  contacts: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  globalActivityFilter: ActivityFilter;
  activityOptions?: ActivityFilter[];
  isLoading?: boolean;
  organizationInfo?: ReportOrganizationInfo;
  customRules?: OrganizationCustomRules;
  onOpenContact: (contact: Contact) => void;
  onCreateContact: () => void;
  onOpenLedger?: (contact: Contact) => void;
  onOpenClientDashboard?: (contact: Contact) => void;
  onOpenImportCsv?: () => void;
  onSyncMissingContacts?: (missing: MissingAccountingContact[]) => Promise<void> | void;
  onAutoAssignPiloto430Codes?: (updates: Array<{ contact: Contact; accountCode: string }>) => Promise<void> | void;
}

export function ContactsPage({
  kind,
  contacts,
  issuedInvoices,
  receivedInvoices,
  manualEntries = [],
  globalActivityFilter,
  activityOptions,
  isLoading = false,
  organizationInfo,
  customRules,
  onOpenContact,
  onCreateContact,
  onOpenLedger,
  onOpenClientDashboard,
  onOpenImportCsv,
  onSyncMissingContacts,
  onAutoAssignPiloto430Codes,
}: ContactsPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [localActivity, setLocalActivity] = useState<ActivityFilter>('Todas las actividades');
  const [isClientsPdfModalOpen, setIsClientsPdfModalOpen] = useState(false);
  const [isSyncingContacts, setIsSyncingContacts] = useState(false);
  const [isAssigning430, setIsAssigning430] = useState(false);

  const isClient = kind === 'cliente';
  const title = isClient ? 'Clientes' : 'Proveedores';
  const singular = isClient ? 'Cliente' : 'Proveedor';

  const effectiveActivity: ActivityFilter =
    globalActivityFilter !== 'Todas las actividades' ? globalActivityFilter : localActivity;

  const filteredContacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return contacts.filter((contact) => {
      if (!matchesActivity(contact.activity, effectiveActivity)) return false;
      if (!q) return true;
      return (
        contact.name.toLowerCase().includes(q) ||
        contact.nif.toLowerCase().includes(q) ||
        contact.email.toLowerCase().includes(q) ||
        (Boolean(contact.accountCode) && contact.accountCode!.toLowerCase().includes(q))
      );
    });
  }, [contacts, effectiveActivity, searchQuery]);

  // Precompute journal entries once for all contact 360° summaries
  const allJournalEntries = useMemo(
    () =>
      generatePgcJournalEntries(
        issuedInvoices,
        receivedInvoices,
        'Todas las actividades',
        isClient ? contacts : [],
        isClient ? [] : contacts,
        manualEntries
      ),
    [issuedInvoices, receivedInvoices, isClient, contacts, manualEntries]
  );

  const contactSummaryMap = useMemo(() => {
    const map = new Map<string, Contact360Summary>();
    for (const c of filteredContacts) {
      map.set(
        c.id,
        buildContact360Summary({
          contact: c,
          issuedInvoices,
          receivedInvoices,
          manualEntries,
          journalEntries: allJournalEntries,
          customRules,
        })
      );
    }
    return map;
  }, [filteredContacts, issuedInvoices, receivedInvoices, manualEntries, allJournalEntries, customRules]);

  const pendingPiloto430Assignments = useMemo(() => {
    if (!isClient || !customRules?.client430LeadingNumberMapping) return [];
    const results: Array<{ contact: Contact; accountCode: string }> = [];
    for (const c of contacts) {
      if (c.accountCode && c.accountCode.trim()) continue;
      const resolved = resolvePilotoClient430Code(c.name);
      if (resolved) {
        results.push({ contact: c, accountCode: resolved });
      }
    }
    return results;
  }, [isClient, customRules?.client430LeadingNumberMapping, contacts]);

  const handleAutoAssign430 = async () => {
    if (!onAutoAssignPiloto430Codes || pendingPiloto430Assignments.length === 0) return;
    try {
      setIsAssigning430(true);
      await onAutoAssignPiloto430Codes(pendingPiloto430Assignments);
    } finally {
      setIsAssigning430(false);
    }
  };

  const missingAccountingContacts = useMemo(() => {
    const detected = detectMissingContactsFromAccounting({
      clients: isClient ? contacts : [],
      suppliers: isClient ? [] : contacts,
      manualEntries,
    });
    return isClient ? detected.missingClients : detected.missingSuppliers;
  }, [isClient, contacts, manualEntries]);

  const totalVolumeSum = useMemo(
    () =>
      filteredContacts.reduce((sum, c) => {
        const s = contactSummaryMap.get(c.id);
        return sum + (s ? s.totalBilledOrPurchased : 0);
      }, 0),
    [filteredContacts, contactSummaryMap]
  );

  const handleSyncMissing = async () => {
    if (!onSyncMissingContacts || missingAccountingContacts.length === 0) return;
    try {
      setIsSyncingContacts(true);
      await onSyncMissingContacts(missingAccountingContacts);
    } finally {
      setIsSyncingContacts(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[13px] font-medium text-[#6E6E73] tabular-nums">
            {filteredContacts.length} {isClient ? 'clientes registrados' : 'proveedores registrados'} ·{' '}
            {isClient ? 'Volumen facturado' : 'Volumen de compras/gastos'} {formatCurrency(totalVolumeSum)}
          </p>
          <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.03em] text-[#1D1D1F] leading-tight">
            {title}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isClient && (
            <button
              type="button"
              onClick={() => setIsClientsPdfModalOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-[#F5F5F7]"
            >
              <FileText className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
              <span>Informe PDF</span>
            </button>
          )}

          {onOpenImportCsv && (
            <button
              type="button"
              onClick={onOpenImportCsv}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-white border border-black/[0.08] px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-[#F5F5F7]"
            >
              <Upload className="h-4 w-4 text-[#0071E3]" aria-hidden="true" />
              <span>Importar CSV</span>
            </button>
          )}

          {isClient &&
            customRules?.client430LeadingNumberMapping &&
            pendingPiloto430Assignments.length > 0 &&
            onAutoAssignPiloto430Codes && (
              <button
                type="button"
                disabled={isAssigning430}
                onClick={handleAutoAssign430}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-[#EEF6FF] border border-[#0071E3]/25 px-3.5 py-2.5 text-[13px] font-medium text-[#0071E3] shadow-[0_1px_2px_rgba(0,113,227,0.06)] transition-colors hover:bg-[#E1EFFE] disabled:opacity-50"
              >
                {isAssigning430 ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  Asignar subcuentas 4300XXX automáticamente ({pendingPiloto430Assignments.length})
                </span>
              </button>
            )}

          <button
            type="button"
            onClick={onCreateContact}
            className="inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.22)] transition-colors hover:bg-[#0077ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nuevo {singular}
          </button>
        </div>
      </div>

      {/* Accounting Sync Banner for Missing 430x, 410x and 400x Contacts */}
      {missingAccountingContacts.length > 0 && onSyncMissingContacts && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-2xl bg-[#F5FAFF] border border-[#0071E3]/20 px-5 py-4 shadow-[0_1px_3px_rgba(0,113,227,0.06)]">
          <div className="space-y-0.5">
            <p className="text-[14px] font-semibold text-[#1D1D1F]">
              {missingAccountingContacts.length}{' '}
              {missingAccountingContacts.length === 1
                ? isClient
                  ? 'subcuenta de cliente en Contabilidad sin ficha'
                  : 'subcuenta de proveedor en Contabilidad sin ficha'
                : isClient
                ? 'subcuentas de clientes en Contabilidad sin ficha'
                : 'subcuentas de proveedores en Contabilidad sin ficha'}
            </p>
            <p className="text-[12.5px] text-[#6E6E73]">
              Detectadas subcuentas{' '}
              <span className="font-mono text-[#0071E3]">
                {missingAccountingContacts
                  .slice(0, 4)
                  .map((m) => m.accountCode)
                  .join(', ')}
                {missingAccountingContacts.length > 4
                  ? ` y ${missingAccountingContacts.length - 4} más`
                  : ''}
              </span>{' '}
              con movimientos contables importados o manuales.
            </p>
          </div>
          <button
            type="button"
            disabled={isSyncingContacts}
            onClick={handleSyncMissing}
            className="inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
          >
            {isSyncingContacts ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              Sincronizar {missingAccountingContacts.length}{' '}
              {missingAccountingContacts.length === 1 ? 'contacto' : 'contactos'} desde Contabilidad
            </span>
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86868B]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={`Buscar ${title.toLowerCase()} por nombre, NIF, subcuenta o correo`}
            placeholder={`Buscar ${title.toLowerCase()} por nombre, NIF, subcuenta…`}
            className="w-full rounded-xl bg-white py-2.5 pl-10 pr-4 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] transition-all focus:border-[#0071E3] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/15"
          />
        </div>

        <div className="flex items-center gap-3">
          {globalActivityFilter === 'Todas las actividades' ? (
            <select
              aria-label={`Filtrar ${title.toLowerCase()} por actividad`}
              value={localActivity}
              onChange={(e) => setLocalActivity(e.target.value as ActivityFilter)}
              className="rounded-xl bg-white px-3.5 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none"
            >
              {(
                activityOptions || [
                  'Todas las actividades',
                  'Contabilidad Comunidades',
                  'Actividad Artística',
                ]
              ).map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-[13px] text-[#6E6E73]">
              Filtro global activo: <strong className="font-medium text-[#1D1D1F]">{globalActivityFilter}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Clean Borderless-Column Table */}
      <div className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-[#0071E3]" aria-hidden="true" />
            <p className="mt-3 text-[14px] font-medium text-[#1D1D1F]">
              Cargando {title.toLowerCase()}…
            </p>
            <p className="mt-1 text-[12px] text-[#6E6E73]">
              Sincronizando registros con Supabase
            </p>
          </div>
        ) : filteredContacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#86868B]">
              <Users className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
              No se encontraron {title.toLowerCase()}
            </p>
            <p className="mt-1 text-[13px] text-[#6E6E73] max-w-sm">
              Prueba con otro término de búsqueda o registra un nuevo {singular.toLowerCase()} para comenzar a facturar.
            </p>
            <button
              type="button"
              onClick={onCreateContact}
              className="mt-5 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#0077ED]"
            >
              + Nuevo {singular}
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black/[0.05] text-[12px] font-medium text-[#6E6E73]">
                  <th className="py-3.5 pl-6 pr-4 font-medium">Nombre / Razón social</th>
                  <th className="py-3.5 px-4 font-medium">NIF / Subcuenta</th>
                  <th className="py-3.5 px-4 font-medium">Actividad</th>
                  <th className="py-3.5 px-4 font-medium text-right">
                    {isClient ? 'Facturado / Saldo' : 'Compras / Saldo'}
                  </th>
                  <th className="py-3.5 px-4 font-medium">Estado</th>
                  <th className="py-3.5 pl-2 pr-6 font-medium text-right">
                    <span className="sr-only">Detalle</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.04] text-[14px]">
                {filteredContacts.map((contact) => {
                  const summary = contactSummaryMap.get(contact.id);
                  const totalVolume = summary?.totalBilledOrPurchased ?? 0;
                  const pendingBalance = summary?.pendingBalance ?? 0;
                  return (
                    <tr
                      key={contact.id}
                      className="group transition-colors hover:bg-[#F5F5F7]/70"
                    >
                      <td className="py-4 pl-6 pr-4">
                        <button
                          type="button"
                          onClick={() =>
                            isClient && onOpenClientDashboard
                              ? onOpenClientDashboard(contact)
                              : onOpenContact(contact)
                          }
                          className="text-left focus-visible:outline-none focus-visible:underline"
                        >
                          <p className="font-medium text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors">
                            {contact.name}
                          </p>
                          <p className="text-[12px] text-[#6E6E73] mt-0.5">{contact.email || '—'}</p>
                        </button>
                      </td>
                      <td className="py-4 px-4 font-mono text-[13px] tabular-nums text-[#1D1D1F] whitespace-nowrap">
                        <div>{contact.nif || '—'}</div>
                        {contact.accountCode && (
                          <div className="text-[11px] font-mono text-[#0071E3] mt-0.5">
                            Cta: {contact.accountCode}
                          </div>
                        )}
                      </td>
                      <td className="py-4 px-4 text-[13px] text-[#6E6E73] whitespace-nowrap">
                        {contact.activity}
                      </td>
                      <td className="py-4 px-4 text-right tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-[#1D1D1F]">
                          {formatCurrency(totalVolume)}
                        </div>
                        {Math.abs(pendingBalance) > 0.005 ? (
                          <div
                            className={`text-[11px] font-medium mt-0.5 ${
                              pendingBalance > 0 ? 'text-[#B25E09]' : 'text-[#1D7A3F]'
                            }`}
                          >
                            {isClient ? 'Pend. cobro:' : 'Pend. pago:'} {formatCurrency(pendingBalance)}
                          </div>
                        ) : summary && summary.journalMovementsCount > 0 ? (
                          <div className="text-[11px] text-[#1D7A3F] mt-0.5">Saldado</div>
                        ) : null}
                      </td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        <StatusBadge
                          label={contact.status}
                          tone={contact.status === 'Activo' ? 'success' : 'neutral'}
                        />
                      </td>
                      <td className="py-4 pl-2 pr-6 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {isClient && onOpenClientDashboard && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenClientDashboard(contact);
                              }}
                              title="Abrir Dashboard 360º del cliente"
                              aria-label={`Abrir Ficha 360º de ${contact.name}`}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.09] px-2.5 py-1.5 text-[12px] font-medium text-[#0071E3] transition-colors hover:bg-[#0071E3]/[0.16]"
                            >
                              <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Ficha 360º</span>
                            </button>
                          )}
                          {onOpenLedger && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenLedger(contact);
                              }}
                              title="Ver Libro Mayor contable"
                              aria-label={`Ver Libro Mayor contable de ${contact.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#0071E3] transition-colors hover:bg-[#EBF5FF]"
                            >
                              <BookOpen className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenContact(contact)}
                            title="Editar datos del contacto"
                            aria-label={`Editar datos de ${contact.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#86868B] transition-colors hover:bg-white hover:text-[#1D1D1F]"
                          >
                            <ChevronRight className="h-4 w-4" />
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

      {isClient && (
        <ClientsReportPdfModal
          isOpen={isClientsPdfModalOpen}
          onClose={() => setIsClientsPdfModalOpen(false)}
          clients={contacts}
          issuedInvoices={issuedInvoices}
          organization={organizationInfo}
        />
      )}
    </div>
  );
}
