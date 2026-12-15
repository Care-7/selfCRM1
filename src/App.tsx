import { useState, useEffect, useMemo, useRef } from 'react';
import { Menu, CheckCircle2 } from 'lucide-react';
import type {
  ActivityFilter,
  ActivityType,
  Contact,
  ContactKind,
  IssuedInvoice,
  IssuedInvoiceStatus,
  IvaRate,
  IrpfRate,
  NavSection,
  PeriodFilter,
  ReceivedInvoice,
  ReceivedInvoiceStatus,
  TaxRegime,
  UserProfile,
  ManualJournalEntry,
  ManualJournalLine,
} from './types';
import {
  INITIAL_CLIENTS,
  INITIAL_ISSUED_INVOICES,
  INITIAL_RECEIVED_INVOICES,
  INITIAL_SUPPLIERS,
  INITIAL_USER_PROFILE,
  REFERENCE_DATE,
} from './data/mockData';
import {
  getNextInvoiceNumber,
  computeNextInvoiceSequence,
  extractTrailingInvoiceNumber,
} from './utils/finance';
import { generateNextSupplierAccountCode } from './utils/pgcAccounting';
import { useLanguage } from './context/LanguageContext';
import {
  getOrganizationCustomRules,
  resolvePilotoClient430Code,
  type OrganizationCustomRules,
} from './utils/tenantCustomizations';
import {
  buildDuplicatePairKey,
  readDismissedDuplicateKeys,
  writeDismissedDuplicateKeys,
  type DuplicateEntityType,
} from './utils/duplicateDetector';
import { normalizePgcAccountCode } from './utils/clientReports';
import type { ContactMergePayload } from './components/ContactMergeModal';
import { Sidebar } from './components/Sidebar';
import { ContactSlideOver } from './components/ContactSlideOver';
import { InvoiceEditorModal } from './components/InvoiceEditorModal';
import { AiExpenseModal } from './components/AiExpenseModal';
import { SettingsModal } from './components/SettingsModal';
import { MigrationWizardModal } from './components/MigrationWizardModal';
import type { HistoricalImportTab, JournalImportOptions } from './components/HistoricalImportModal';
import { ClientDashboardView } from './components/ClientDashboardView';
import { ManualJournalModal } from './components/ManualJournalModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { ReportOrganizationInfo } from './services/reportsPdfService';
import type { ParsedContactRow } from './utils/csvImport';
import { DashboardPage } from './pages/DashboardPage';
import { ContactsPage } from './pages/ContactsPage';
import { InvoicesPage, type InvoicesTab } from './pages/InvoicesPage';
import { AccountingPage, type AccountingSubView } from './pages/AccountingPage';
import { TaxesPage } from './pages/TaxesPage';
import { TenantProvider, useTenant } from './context/TenantContext';
import { AuthPage } from './pages/AuthPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { Loader2 } from 'lucide-react';
import {
  listClients,
  createClient,
  updateClient,
  deleteClient,
  archiveClient,
} from './services/clientsService';
import {
  listSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  archiveSupplier,
} from './services/suppliersService';
import {
  listIssuedInvoices,
  issueInvoice,
  updateIssuedInvoice,
  updateInvoicePaymentStatus,
  convertDraftDocumentToNormal,
  canDeleteIssuedInvoice,
  deleteIssuedInvoice,
} from './services/issuedInvoicesService';
import type { MissingAccountingContact } from './utils/clientReports';
import { updateActivity } from './services/activitiesService';
import {
  clientRowToContact,
  supplierRowToContact,
} from './services/contactMappers';
import {
  invoiceRowToIssuedInvoice,
  createIssuerSnapshot,
  createClientSnapshot,
  convertInvoiceLinesToDbItems,
} from './services/invoiceMappers';
import {
  listReceivedInvoices,
  createReceivedInvoice,
  updateReceivedInvoice,
  deleteReceivedInvoice,
  updateReceivedInvoicePaymentStatus,
  uploadExpenseDocument,
} from './services/receivedInvoicesService';
import {
  receivedInvoiceRowToReceivedInvoice,
  receivedInvoiceToCreateInput,
} from './services/receivedInvoiceMappers';
import {
  fetchManualJournalEntries,
  createManualJournalEntry,
  updateManualJournalEntry,
  deleteManualJournalEntry,
  bulkImportManualJournalEntries,
  replaceImportedJournalEntriesForYear,
} from './services/manualJournalService';
import {
  filterNewContaSolEntries,
  detectPrimaryYearFromEntries,
} from './utils/historicalImport';
import type { CreateManualJournalEntryInput } from './types/database';
import { supabase } from './lib/supabase';
import { isValidUuid, normalizeTaxId } from './services/databaseErrors';
import {
  readPersistedNavigationState,
  writePersistedNavigationState,
  clearPersistedNavigationState,
  type PersistedNavigationState,
} from './utils/navigationPersistence';

function MainApp() {
  const { lang, setLang } = useLanguage();
  const {
    isConfigured,
    session,
    loading,
    needsOnboarding,
    organization,
    activities,
    profile,
    signOut,
    refreshTenant,
  } = useTenant();

  const isDemo = !isConfigured;

  const [clients, setClients] = useState<Contact[]>(() => (isDemo ? INITIAL_CLIENTS : []));
  const [suppliers, setSuppliers] = useState<Contact[]>(() => (isDemo ? INITIAL_SUPPLIERS : []));
  const [issuedInvoices, setIssuedInvoices] = useState<IssuedInvoice[]>(() => (isDemo ? INITIAL_ISSUED_INVOICES : []));
  const [receivedInvoices, setReceivedInvoices] = useState<ReceivedInvoice[]>(() => (isDemo ? INITIAL_RECEIVED_INVOICES : []));
  const [manualEntries, setManualEntries] = useState<ManualJournalEntry[]>([]);

  const usedAccountCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const entry of manualEntries ?? []) {
      if (!Array.isArray(entry?.lines)) continue;
      for (const line of entry.lines) {
        const code = String(line?.accountCode ?? line?.account_code ?? '').trim();
        if (code) codes.add(code);
      }
    }
    return Array.from(codes);
  }, [manualEntries]);

  const [demoCustomAccountNames, setDemoCustomAccountNames] = useState<Record<string, string>>({});

  const customRules = useMemo(() => {
    const base = getOrganizationCustomRules(organization ?? null, clients, manualEntries);
    if (!isConfigured && Object.keys(demoCustomAccountNames).length > 0) {
      return {
        ...base,
        customAccountNames: {
          ...(base.customAccountNames || {}),
          ...demoCustomAccountNames,
        },
      };
    }
    return base;
  }, [organization, clients, manualEntries, isConfigured, demoCustomAccountNames]);

  const [dismissedDuplicateKeys, setDismissedDuplicateKeys] = useState<string[]>(() =>
    Array.from(readDismissedDuplicateKeys(organization?.id, organization?.custom_rules))
  );

  useEffect(() => {
    setDismissedDuplicateKeys(
      Array.from(readDismissedDuplicateKeys(organization?.id, organization?.custom_rules))
    );
  }, [organization?.id, organization?.custom_rules]);

  const dismissedDuplicateSet = useMemo(
    () => new Set(dismissedDuplicateKeys),
    [dismissedDuplicateKeys]
  );

  const [invoiceExternalFilter, setInvoiceExternalFilter] = useState<{
    dateFrom: string;
    dateTo: string;
    label: string;
  } | null>(null);

  const auto430SyncRef = useRef<string>('');
  useEffect(() => {
    if (!customRules.client430LeadingNumberMapping) return;
    if (!Array.isArray(clients) || clients.length === 0) return;

    const pending = clients
      .map((c) => {
        const current = String(c.accountCode ?? '').trim();
        if (current && current !== '430') return null;
        const resolved = resolvePilotoClient430Code(c.name);
        if (!resolved) return null;
        return { contact: c, accountCode: resolved };
      })
      .filter((x): x is { contact: Contact; accountCode: string } => x !== null);

    if (pending.length === 0) return;
    const batchKey = `${organization?.id ?? 'demo'}:${pending
      .map((p) => `${p.contact.id}=${p.accountCode}`)
      .join(',')}`;
    if (auto430SyncRef.current === batchKey) return;
    auto430SyncRef.current = batchKey;

    const codeById = new Map(pending.map((p) => [p.contact.id, p.accountCode]));
    setClients((prev) =>
      prev.map((c) => {
        const nextCode = codeById.get(c.id);
        return nextCode ? { ...c, accountCode: nextCode } : c;
      })
    );

    if (isConfigured && organization?.id) {
      void (async () => {
        for (const { contact, accountCode } of pending) {
          try {
            await updateClient(contact.id, organization.id, { account_code: accountCode });
          } catch (err) {
            console.warn(`Auto-asignación 4300XXX omitida para ${contact.name}:`, err);
          }
        }
      })();
    }
  }, [customRules.client430LeadingNumberMapping, clients, isConfigured, organization?.id]);

  const initialNavRef = useRef<PersistedNavigationState | null>(null);
  if (initialNavRef.current === null) {
    initialNavRef.current = readPersistedNavigationState();
  }
  const initialNav = initialNavRef.current;

  const [activeSection, setActiveSection] = useState<NavSection>(initialNav.activeSection);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>(initialNav.activityFilter);
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>(initialNav.periodFilter);
  const [invoicesTab, setInvoicesTab] = useState<InvoicesTab>(initialNav.invoicesTab);
  const [taxRegime, setTaxRegime] = useState<TaxRegime>('autonomo');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // In-memory stateful domain collections (Strictly empty in live mode)
  const [userProfile, setUserProfile] = useState<UserProfile>(INITIAL_USER_PROFILE);
  const effectiveVeriFactuEnabled =
    isConfigured && organization
      ? Boolean(organization.verifactu_enabled)
      : Boolean(userProfile.veriFactuEnabled);

  // Reset in-memory state on sign-out / session loss in live mode (only after initial auth loading completes)
  useEffect(() => {
    if (isConfigured && !loading && !session) {
      setClients([]);
      setSuppliers([]);
      setIssuedInvoices([]);
      setReceivedInvoices([]);
      setManualEntries([]);
    }
  }, [isConfigured, loading, session]);

  // Slide-over & modal state
  const [contactModal, setContactModal] = useState<{
    open: boolean;
    kind: ContactKind;
    contact: Contact | null;
  }>({ open: false, kind: 'cliente', contact: null });

  const [invoiceModal, setInvoiceModal] = useState<{
    open: boolean;
    invoice: IssuedInvoice | null;
    initialClientId?: string;
  }>({ open: false, invoice: null });

  const [rectifyingInvoice, setRectifyingInvoice] = useState<IssuedInvoice | null>(null);
  const [expenseModal, setExpenseModal] = useState<{
    open: boolean;
    expense: ReceivedInvoice | null;
  }>({ open: false, expense: null });

  const [selectedClientDashboardId, setSelectedClientDashboardId] = useState<string | null>(
    initialNav.selectedClientDashboardId
  );
  const [clientDashboardReturnSection, setClientDashboardReturnSection] =
    useState<NavSection>('clientes');
  const [editingManualEntryFromClient, setEditingManualEntryFromClient] =
    useState<ManualJournalEntry | null>(null);

  const [accountingNav, setAccountingNav] = useState<{
    subView: AccountingSubView;
    accountFilter?: string;
    searchFilter?: string;
  }>({
    subView: initialNav.accountingSubView,
    accountFilter: initialNav.accountingAccountFilter,
    searchFilter: initialNav.accountingSearchFilter,
  });

  // Persist navigation state to URL hash + sessionStorage whenever section/subtabs/filters change
  useEffect(() => {
    if (isConfigured && !session) return;
    writePersistedNavigationState({
      activeSection,
      accountingSubView: accountingNav.subView,
      accountingAccountFilter: accountingNav.accountFilter,
      accountingSearchFilter: accountingNav.searchFilter,
      invoicesTab,
      selectedClientDashboardId,
      activityFilter,
      periodFilter,
    });
  }, [
    isConfigured,
    session,
    activeSection,
    accountingNav.subView,
    accountingNav.accountFilter,
    accountingNav.searchFilter,
    invoicesTab,
    selectedClientDashboardId,
    activityFilter,
    periodFilter,
  ]);

  const handleSelectSection = (section: NavSection) => {
    setSelectedClientDashboardId(null);
    setActiveSection(section);
  };

  const handleOpenClientDashboard = (client: Contact) => {
    setClientDashboardReturnSection(activeSection);
    setSelectedClientDashboardId(client.id);
    setContactModal((prev) => ({ ...prev, open: false }));
    setActiveSection('clientes');
  };

  const handleBackFromClientDashboard = () => {
    setSelectedClientDashboardId(null);
    setActiveSection(clientDashboardReturnSection || 'clientes');
  };

  const handleOpenLedgerForContact = (contact: Contact) => {
    const targetAccountCode = contact.accountCode || (contact.kind === 'cliente' ? '430' : '410');
    setAccountingNav({
      subView: 'mayor',
      accountFilter: targetAccountCode,
      searchFilter: contact.accountCode ? '' : contact.name,
    });
    setSelectedClientDashboardId(null);
    setContactModal((prev) => ({ ...prev, open: false }));
    setActiveSection('contabilidad');
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [migrationModalOpen, setMigrationModalOpen] = useState(false);
  const [pendingHistoricalImportTab, setPendingHistoricalImportTab] =
    useState<HistoricalImportTab | null>(null);

  // Subtle loading state for Supabase data
  const [isContactsLoading, setIsContactsLoading] = useState(false);
  const [isInvoicesLoading, setIsInvoicesLoading] = useState(false);

  // Subtle confirmation feedback toast
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3400);
  };

  // Keep latest activities in a ref so silent token refreshes never re-trigger full data reloads
  const activitiesRef = useRef(activities);
  useEffect(() => {
    activitiesRef.current = activities;
  }, [activities]);

  // Load real clients, suppliers, issued invoices, and received expenses from Supabase
  const activeUserId = session?.user?.id ?? null;
  const activeOrgId = organization?.id ?? null;

  useEffect(() => {
    if (isConfigured && activeUserId && activeOrgId) {
      let isMounted = true;
      setIsContactsLoading(true);
      setIsInvoicesLoading(true);

      Promise.all([
        listClients(activeOrgId),
        listSuppliers(activeOrgId),
        listIssuedInvoices(activeOrgId),
        listReceivedInvoices(activeOrgId),
        fetchManualJournalEntries(activeOrgId).catch(() => []),
      ])
        .then(([clientsRows, suppliersRows, invoicesRows, receivedRows, manualRows]) => {
          if (!isMounted) return;
          const currentActivities = activitiesRef.current;
          setClients(clientsRows.map((r) => clientRowToContact(r, currentActivities)));
          setSuppliers(suppliersRows.map((r) => supplierRowToContact(r, currentActivities)));
          setIssuedInvoices(invoicesRows.map((r) => invoiceRowToIssuedInvoice(r, currentActivities)));
          setReceivedInvoices(receivedRows.map((r) => receivedInvoiceRowToReceivedInvoice(r, currentActivities)));
          setManualEntries(manualRows);
        })
        .catch((err) => {
          console.error('Error al sincronizar datos desde Supabase:', err);
          showToast(
            err instanceof Error
              ? err.message
              : 'Error al sincronizar los datos de Supabase. Revisa tu conexión.'
          );
        })
        .finally(() => {
          if (isMounted) {
            setIsContactsLoading(false);
            setIsInvoicesLoading(false);
          }
        });

      return () => {
        isMounted = false;
      };
    }
  }, [isConfigured, activeUserId, activeOrgId]);

  const defaultActivity: ActivityType =
    activityFilter === 'Todas las actividades'
      ? (activities[0]?.name || (isDemo ? 'Contabilidad Comunidades' : 'Actividad Principal'))
      : activityFilter;

  const handleSaveContact = async (saved: Contact, isNew: boolean) => {
    const customRules = getOrganizationCustomRules(organization);
    const autoAccountCode =
      saved.kind === 'cliente' &&
      !saved.accountCode?.trim() &&
      customRules.client430LeadingNumberMapping
        ? resolvePilotoClient430Code(saved.name) || undefined
        : undefined;
    const savedWithCode: Contact = autoAccountCode
      ? { ...saved, accountCode: autoAccountCode }
      : saved;

    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa o sesión válida en Supabase. Espera o recarga la página.');
      }

      const matchedActivity = activities.find(
        (a) => a.id === savedWithCode.activityId || a.name === savedWithCode.activity
      );
      const targetActivityId =
        matchedActivity && isValidUuid(matchedActivity.id)
          ? matchedActivity.id
          : isValidUuid(savedWithCode.activityId)
          ? savedWithCode.activityId!
          : null;

      if (savedWithCode.kind === 'cliente') {
        if (isNew) {
          const row = await createClient({
            organization_id: organization.id,
            activity_id: targetActivityId,
            name: savedWithCode.name,
            tax_id: savedWithCode.nif,
            account_code: savedWithCode.accountCode || null,
            email: savedWithCode.email || null,
            phone: savedWithCode.phone || null,
            address: savedWithCode.address || null,
            default_vat_rate: savedWithCode.defaultIva,
            default_irpf_rate: savedWithCode.defaultIrpf,
            notes: savedWithCode.notes || null,
            is_active: savedWithCode.status === 'Activo',
          });
          // ONLY mutate local state on confirmed database persistence
          const mapped = clientRowToContact(row, activities);
          setClients((prev) => [mapped, ...prev]);
          showToast(`Cliente «${mapped.name}» guardado en Supabase.`);
          return mapped;
        } else {
          const row = await updateClient(savedWithCode.id, organization.id, {
            activity_id: targetActivityId,
            name: savedWithCode.name,
            tax_id: savedWithCode.nif,
            account_code: savedWithCode.accountCode || null,
            email: savedWithCode.email || null,
            phone: savedWithCode.phone || null,
            address: savedWithCode.address || null,
            default_vat_rate: savedWithCode.defaultIva,
            default_irpf_rate: savedWithCode.defaultIrpf,
            notes: savedWithCode.notes || null,
            is_active: savedWithCode.status === 'Activo',
          });
          // ONLY mutate local state on confirmed database persistence
          const mapped = clientRowToContact(row, activities);
          setClients((prev) => prev.map((c) => (c.id === savedWithCode.id ? mapped : c)));
          showToast(`Ficha de «${mapped.name}» actualizada en Supabase.`);
          return mapped;
        }
      } else {
        if (isNew) {
          const row = await createSupplier({
            organization_id: organization.id,
            activity_id: targetActivityId,
            name: savedWithCode.name,
            tax_id: savedWithCode.nif,
            account_code: savedWithCode.accountCode || null,
            email: savedWithCode.email || null,
            phone: savedWithCode.phone || null,
            address: savedWithCode.address || null,
            default_vat_rate: savedWithCode.defaultIva,
            default_irpf_rate: savedWithCode.defaultIrpf,
            notes: savedWithCode.notes || null,
            is_active: savedWithCode.status === 'Activo',
          });
          // ONLY mutate local state on confirmed database persistence
          const mapped = supplierRowToContact(row, activities);
          setSuppliers((prev) => [mapped, ...prev]);
          showToast(`Proveedor «${mapped.name}» guardado en Supabase.`);
          return mapped;
        } else {
          const row = await updateSupplier(savedWithCode.id, organization.id, {
            activity_id: targetActivityId,
            name: savedWithCode.name,
            tax_id: savedWithCode.nif,
            account_code: savedWithCode.accountCode || null,
            email: savedWithCode.email || null,
            phone: savedWithCode.phone || null,
            address: savedWithCode.address || null,
            default_vat_rate: savedWithCode.defaultIva,
            default_irpf_rate: savedWithCode.defaultIrpf,
            notes: savedWithCode.notes || null,
            is_active: savedWithCode.status === 'Activo',
          });
          // ONLY mutate local state on confirmed database persistence
          const mapped = supplierRowToContact(row, activities);
          setSuppliers((prev) => prev.map((s) => (s.id === savedWithCode.id ? mapped : s)));
          showToast(`Ficha de «${mapped.name}» actualizada en Supabase.`);
          return mapped;
        }
      }
    } else {
      // In-memory demo mode fallback (strictly when isSupabaseConfigured === false)
      if (savedWithCode.kind === 'cliente') {
        setClients((prev) =>
          isNew ? [savedWithCode, ...prev] : prev.map((c) => (c.id === savedWithCode.id ? savedWithCode : c))
        );
        showToast(isNew ? `Cliente «${savedWithCode.name}» añadido.` : `Ficha de «${savedWithCode.name}» actualizada.`);
      } else {
        setSuppliers((prev) =>
          isNew ? [savedWithCode, ...prev] : prev.map((s) => (s.id === savedWithCode.id ? savedWithCode : s))
        );
        showToast(isNew ? `Proveedor «${savedWithCode.name}» añadido.` : `Ficha de «${savedWithCode.name}» actualizada.`);
      }
      return savedWithCode;
    }
  };

  const handleDeleteContact = async (id: string, kind: ContactKind) => {
    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa en Supabase.');
      }
      if (kind === 'cliente') {
        await deleteClient(id, organization.id);
        setClients((prev) => prev.filter((c) => c.id !== id));
        showToast('Cliente eliminado de Supabase.');
      } else {
        await deleteSupplier(id, organization.id);
        setSuppliers((prev) => prev.filter((s) => s.id !== id));
        showToast('Proveedor eliminado de Supabase.');
      }
    } else {
      if (kind === 'cliente') {
        setClients((prev) => prev.filter((c) => c.id !== id));
      } else {
        setSuppliers((prev) => prev.filter((s) => s.id !== id));
      }
      showToast('Registro eliminado de la memoria.');
    }
  };

  const handleArchiveContact = async (id: string, kind: ContactKind, nextActive: boolean) => {
    const statusLabel = nextActive ? 'Activo' : 'Inactivo';
    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa en Supabase.');
      }
      if (kind === 'cliente') {
        const updated = await archiveClient(id, organization.id, nextActive);
        const mapped = clientRowToContact(updated, activities);
        setClients((prev) => prev.map((c) => (c.id === id ? mapped : c)));
      } else {
        const updated = await archiveSupplier(id, organization.id, nextActive);
        const mapped = supplierRowToContact(updated, activities);
        setSuppliers((prev) => prev.map((s) => (s.id === id ? mapped : s)));
      }
    } else {
      if (kind === 'cliente') {
        setClients((prev) =>
          prev.map((c) => (c.id === id ? { ...c, status: statusLabel } : c))
        );
      } else {
        setSuppliers((prev) =>
          prev.map((s) => (s.id === id ? { ...s, status: statusLabel } : s))
        );
      }
    }
    showToast(nextActive ? 'Contacto reactivado.' : 'Contacto archivado.');
  };

  const handleSaveInvoice = async (
    saved: IssuedInvoice,
    isNew: boolean,
    rectifiedInvoiceId?: string,
    rectificationReason?: string
  ) => {
    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa o sesión válida en Supabase.');
      }

      const matchedActivity = activities.find(
        (a) => a.id === saved.activityId || a.name === saved.activity
      );
      const targetActivityId =
        matchedActivity && isValidUuid(matchedActivity.id)
          ? matchedActivity.id
          : isValidUuid(saved.activityId)
          ? saved.activityId!
          : null;

      const targetClientId = isValidUuid(saved.clientId) ? saved.clientId : null;
      const matchedClient = clients.find((c) => c.id === saved.clientId);

      const issuerSnapshot = createIssuerSnapshot(organization, profile);
      const clientSnapshot = createClientSnapshot({
        name: saved.clientName,
        nif: saved.clientNif,
        address: matchedClient?.address || saved.clientSnapshot?.address,
        postal_code: matchedClient?.postalCode || saved.clientSnapshot?.postal_code,
        city: matchedClient?.city || saved.clientSnapshot?.city,
        email: matchedClient?.email || saved.clientSnapshot?.email,
        phone: matchedClient?.phone || saved.clientSnapshot?.phone,
        iban: saved.clientIban || matchedClient?.iban || saved.clientSnapshot?.iban,
      });

      const dbLines = convertInvoiceLinesToDbItems(
        saved.lines,
        saved.ivaRate,
        saved.irpfRate
      );

      let taxBase = 0;
      let vatTotal = 0;
      let irpfTotal = 0;
      let totalAmount = 0;
      for (const l of dbLines) {
        taxBase += l.tax_base;
        vatTotal += l.vat_amount;
        irpfTotal += l.irpf_amount;
        totalAmount += l.total;
      }

      // Round to 2 decimals
      taxBase = Math.round(taxBase * 100) / 100;
      vatTotal = Math.round(vatTotal * 100) / 100;
      irpfTotal = Math.round(irpfTotal * 100) / 100;
      totalAmount = Math.round(totalAmount * 100) / 100;

      const cleanInvoiceNumber = saved.number.trim();
      const extractedSeq = extractTrailingInvoiceNumber(cleanInvoiceNumber);

      if (!isNew && isValidUuid(saved.id)) {
        const previousInvoice = issuedInvoices.find((inv) => inv.id === saved.id);
        const numberChanged =
          !previousInvoice || previousInvoice.number.trim() !== cleanInvoiceNumber;

        // Update existing invoice cleanly (allowed when VeriFactu is off or invoice unlocked)
        const row = await updateIssuedInvoice(
          saved.id,
          organization.id,
          {
            invoice_number: cleanInvoiceNumber,
            sequence_number: numberChanged ? (extractedSeq ?? undefined) : undefined,
            series: saved.series,
            document_type: saved.documentType,
            activity_id: targetActivityId,
            client_id: targetClientId,
            issuer_snapshot: issuerSnapshot,
            client_snapshot: clientSnapshot,
            lines: dbLines,
            tax_base: taxBase,
            vat_total: vatTotal,
            irpf_total: irpfTotal,
            total_amount: totalAmount,
            issue_date: saved.issueDate,
            due_date: saved.dueDate || null,
            payment_status: saved.status === 'Cobrada' ? 'paid' : 'pending',
            payment_method: saved.paymentMethod?.trim() || null,
            notes: saved.notes || null,
            rectified_invoice_id: rectifiedInvoiceId || saved.rectifiedInvoiceId || null,
            rectification_reason: rectificationReason || saved.rectificationReason || null,
            verifactu_locked: effectiveVeriFactuEnabled ? saved.veriFactuLocked : false,
          },
          effectiveVeriFactuEnabled
        );

        const mapped = invoiceRowToIssuedInvoice(row, activities);
        setIssuedInvoices((prev) => prev.map((inv) => (inv.id === saved.id ? mapped : inv)));

        if (numberChanged && matchedActivity && saved.documentType === 'normal') {
          const nextSeq = computeNextInvoiceSequence(
            matchedActivity.next_invoice_number,
            mapped.number
          );
          if (nextSeq !== null) {
            try {
              await updateActivity(matchedActivity.id, organization.id, {
                next_invoice_number: nextSeq,
              });
              await refreshTenant();
            } catch (err) {
              console.warn('No se pudo actualizar el contador de serie:', err);
            }
          }
        }

        showToast(`Factura ${mapped.number} actualizada correctamente.`);
      } else {
        // Issue new document preserving exact manual invoice_number
        const row = await issueInvoice({
          organization_id: organization.id,
          series: saved.series,
          invoice_number: cleanInvoiceNumber,
          sequence_number: extractedSeq,
          verifactu_enabled: effectiveVeriFactuEnabled,
          document_type: saved.documentType,
          activity_id: targetActivityId,
          client_id: targetClientId,
          issuer_snapshot: issuerSnapshot,
          client_snapshot: clientSnapshot,
          lines: dbLines,
          tax_base: taxBase,
          vat_total: vatTotal,
          irpf_total: irpfTotal,
          total_amount: totalAmount,
          issue_date: saved.issueDate,
          due_date: saved.dueDate || null,
          payment_status: saved.status === 'Cobrada' ? 'paid' : 'pending',
          payment_method: saved.paymentMethod?.trim() || null,
          notes: saved.notes || null,
          rectified_invoice_id: rectifiedInvoiceId || saved.rectifiedInvoiceId || null,
          rectification_reason: rectificationReason || saved.rectificationReason || null,
          converted_from_id: saved.convertedFromId || null,
          is_migrated: saved.isMigrated ?? false,
        });

        // ONLY mutate state on confirmed database persistence
        const mapped = invoiceRowToIssuedInvoice(row, activities);
        setIssuedInvoices((prev) => [mapped, ...prev]);

        // Refresh activity counter if emitted number advanced next_invoice_number
        if (matchedActivity && saved.documentType === 'normal') {
          const nextSeq = computeNextInvoiceSequence(
            matchedActivity.next_invoice_number,
            mapped.number
          );
          if (nextSeq !== null) {
            refreshTenant().catch(() => {});
          }
        }

        showToast(
          mapped.veriFactuLocked
            ? `Factura ${mapped.number} emitida y sellada en VeriFactu.`
            : `${
                mapped.documentType === 'proforma'
                  ? 'Proforma'
                  : mapped.documentType === 'albaran'
                  ? 'Albarán'
                  : 'Factura'
              } ${mapped.number} guardada.`
        );
      }
    } else {
      const normalizedSaved: IssuedInvoice = {
        ...saved,
        id: isNew && saved.id.startsWith('inv-dup-') ? `inv-${Date.now()}` : saved.id,
        veriFactuLocked: effectiveVeriFactuEnabled ? saved.veriFactuLocked : false,
      };
      setIssuedInvoices((prev) =>
        isNew
          ? [normalizedSaved, ...prev]
          : prev.map((inv) => (inv.id === saved.id ? normalizedSaved : inv))
      );
      showToast(
        normalizedSaved.veriFactuLocked
          ? `Factura ${normalizedSaved.number} emitida, sellada en VeriFactu y contabilizada.`
          : isNew
          ? `Factura ${normalizedSaved.number} guardada.`
          : `Factura ${normalizedSaved.number} actualizada.`
      );
    }
  };

  const handleMarkInvoicePaid = async (
    invoiceId: string,
    paidDate?: string,
    paymentMethod?: string
  ) => {
    const cleanDate = paidDate && /^\d{4}-\d{2}-\d{2}$/.test(paidDate) ? paidDate : undefined;
    const paidAtIso = cleanDate ? `${cleanDate}T12:00:00.000Z` : new Date().toISOString();
    const cleanMethod = paymentMethod !== undefined ? paymentMethod.trim() || null : undefined;

    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa en Supabase.');
      }
      const row = await updateInvoicePaymentStatus(
        invoiceId,
        organization.id,
        'paid',
        paidAtIso,
        cleanMethod
      );
      const mapped = invoiceRowToIssuedInvoice(row, activities);
      setIssuedInvoices((prev) =>
        prev.map((inv) => (inv.id === invoiceId ? mapped : inv))
      );
      showToast(
        `Cobro de ${mapped.number} registrado (${cleanDate || paidAtIso.slice(0, 10)}) y asiento contable generado (572 → 430).`
      );
    } else {
      const target = issuedInvoices.find((inv) => inv.id === invoiceId);
      setIssuedInvoices((prev) =>
        prev.map((inv) =>
          inv.id === invoiceId
            ? {
                ...inv,
                status: 'Cobrada',
                paidAt: paidAtIso,
                paymentMethod: cleanMethod !== undefined ? cleanMethod || undefined : inv.paymentMethod,
              }
            : inv
        )
      );
      showToast(
        `Cobro de ${target?.number || 'factura'} registrado (${cleanDate || paidAtIso.slice(0, 10)}) y asiento contable generado (572 → 430).`
      );
    }
  };

  const handleConvertDocumentToInvoice = async (doc: IssuedInvoice) => {
    if (isConfigured && organization) {
      const matchedActivity = activities.find(
        (a) => a.id === doc.activityId || a.name === doc.activity
      );
      const prefix = matchedActivity?.invoice_series_prefix || 'F';
      const normalSeries = `${prefix}-2026`;
      const row = await convertDraftDocumentToNormal(
        doc.id,
        organization.id,
        normalSeries,
        matchedActivity?.id
      );
      const mapped = invoiceRowToIssuedInvoice(row, activities);
      setIssuedInvoices((prev) => [
        mapped,
        ...prev.map((inv) =>
          inv.id === doc.id
            ? {
                ...inv,
                status: (doc.documentType === 'albaran' ? 'Facturado' : 'Convertida') as IssuedInvoiceStatus,
                convertedToInvoiceId: mapped.id,
              }
            : inv
        ),
      ]);
      showToast(
        `${doc.documentType === 'albaran' ? 'Albarán' : 'Proforma'} ${doc.number} convertido a Factura ${mapped.number} (VeriFactu).`
      );
    } else {
      const numInfo = getNextInvoiceNumber(issuedInvoices, doc.activity, 'normal');

      const newInvoice: IssuedInvoice = {
        id: `inv-${Date.now()}`,
        number: numInfo.number,
        series: numInfo.series,
        documentType: 'normal',
        clientId: doc.clientId,
        clientName: doc.clientName,
        clientNif: doc.clientNif,
        activity: doc.activity,
        issueDate: REFERENCE_DATE,
        dueDate: doc.dueDate || '2026-12-24',
        lines: doc.lines.map((l, idx) => ({
          ...l,
          id: `line-${Date.now()}-${idx}`,
        })),
        ivaRate: doc.ivaRate,
        irpfRate: doc.irpfRate,
        status: 'Borrador',
        veriFactuLocked: false,
      };

      const updatedStatus: IssuedInvoiceStatus =
        doc.documentType === 'albaran' ? 'Facturado' : 'Convertida';

      setIssuedInvoices((prev) => [
        newInvoice,
        ...prev.map((inv) =>
          inv.id === doc.id
            ? {
                ...inv,
                status: updatedStatus,
                convertedToInvoiceId: newInvoice.id,
              }
            : inv
        ),
      ]);

      if (doc.documentType === 'albaran') {
        showToast(`Albarán ${doc.number} facturado. Se ha creado el borrador ${newInvoice.number}.`);
      } else {
        showToast(`Proforma ${doc.number} convertida. Se ha creado el borrador ${newInvoice.number}.`);
      }
    }
  };

  const handleDeleteIssuedInvoice = async (doc: IssuedInvoice) => {
    const check = canDeleteIssuedInvoice(doc, effectiveVeriFactuEnabled);
    if (!check.allowed) {
      const msg =
        check.reason ||
        'Normativa VeriFactu (RD 1007/2023): No se puede eliminar una factura emitida con huella encadenada. Emite una Factura Rectificativa.';
      showToast(msg);
      throw new Error(msg);
    }

    if (isConfigured && organization && isValidUuid(doc.id)) {
      await deleteIssuedInvoice(organization.id, doc.id);
    }

    setIssuedInvoices((prev) => prev.filter((inv) => inv.id !== doc.id));
    const docLabel =
      doc.documentType === 'proforma'
        ? 'Proforma'
        : doc.documentType === 'albaran'
        ? 'Albarán'
        : doc.documentType === 'rectificativa'
        ? 'Factura rectificativa'
        : 'Factura';
    showToast(`${docLabel} ${doc.number} eliminada correctamente.`);
  };

  const handleSyncMissingContactsFromAccounting = async (
    missing: MissingAccountingContact[]
  ) => {
    if (!Array.isArray(missing) || missing.length === 0) return;

    const missingClients = missing.filter((m) => m.kind === 'cliente');
    const missingSuppliers = missing.filter((m) => m.kind === 'proveedor');

    if (isConfigured && organization) {
      let createdCount = 0;

      for (const item of missingClients) {
        try {
          const autoCode =
            !item.accountCode?.trim() && getOrganizationCustomRules(organization).client430LeadingNumberMapping
              ? resolvePilotoClient430Code(item.suggestedName) || item.accountCode
              : item.accountCode;
          await createClient({
            organization_id: organization.id,
            name: item.suggestedName,
            tax_id: null,
            account_code: autoCode,
            default_vat_rate: 21,
            default_irpf_rate: 0,
            notes: 'Sincronizado automáticamente desde Contabilidad',
            is_active: true,
          });
          createdCount += 1;
        } catch (err) {
          console.warn(`No se pudo sincronizar cliente ${item.accountCode}:`, err);
        }
      }

      for (const item of missingSuppliers) {
        try {
          await createSupplier({
            organization_id: organization.id,
            name: item.suggestedName,
            tax_id: null,
            account_code: item.accountCode,
            default_vat_rate: 21,
            default_irpf_rate: 0,
            notes: 'Sincronizado automáticamente desde Contabilidad',
            is_active: true,
          });
          createdCount += 1;
        } catch (err) {
          console.warn(`No se pudo sincronizar proveedor ${item.accountCode}:`, err);
        }
      }

      if (missingClients.length > 0) {
        const freshClients = await listClients(organization.id);
        setClients(freshClients.map((r) => clientRowToContact(r, activities)));
      }
      if (missingSuppliers.length > 0) {
        const freshSuppliers = await listSuppliers(organization.id);
        setSuppliers(freshSuppliers.map((r) => supplierRowToContact(r, activities)));
      }

      showToast(
        `Se han sincronizado ${createdCount} ${
          createdCount === 1 ? 'contacto' : 'contactos'
        } desde Contabilidad.`
      );
    } else {
      const now = Date.now();
      if (missingClients.length > 0) {
        const createdClients: Contact[] = missingClients.map((item, idx) => ({
          id: `cli-sync-${now}-${idx}`,
          kind: 'cliente',
          name: item.suggestedName,
          nif: '',
          accountCode: item.accountCode,
          email: '',
          address: '',
          activity: defaultActivity,
          defaultIva: 21,
          defaultIrpf: 0,
          status: 'Activo',
          historicalVolume: 0,
          notes: 'Sincronizado automáticamente desde Contabilidad',
        }));
        setClients((prev) => [...createdClients, ...prev]);
      }
      if (missingSuppliers.length > 0) {
        const createdSuppliers: Contact[] = missingSuppliers.map((item, idx) => ({
          id: `sup-sync-${now}-${idx}`,
          kind: 'proveedor',
          name: item.suggestedName,
          nif: '',
          accountCode: item.accountCode,
          email: '',
          address: '',
          activity: defaultActivity,
          defaultIva: 21,
          defaultIrpf: 0,
          status: 'Activo',
          historicalVolume: 0,
          notes: 'Sincronizado automáticamente desde Contabilidad',
        }));
        setSuppliers((prev) => [...createdSuppliers, ...prev]);
      }
      showToast(
        `Se han sincronizado ${missing.length} ${
          missing.length === 1 ? 'contacto' : 'contactos'
        } desde Contabilidad.`
      );
    }
  };

  const handleOpenRectificativa = (inv: IssuedInvoice) => {
    setRectifyingInvoice(inv);
    setInvoiceModal({ open: true, invoice: null });
  };

  const handleCloseInvoiceModal = () => {
    setInvoiceModal({ open: false, invoice: null });
    setRectifyingInvoice(null);
  };

  const handleDuplicateInvoice = (source: IssuedInvoice) => {
    const act = activities.find((a) => a.name === source.activity);
    const nextNumberInfo = getNextInvoiceNumber(
      issuedInvoices,
      source.activity,
      source.documentType ?? 'normal',
      act?.next_invoice_number
    );
    const duplicated: IssuedInvoice = {
      ...source,
      id: `inv-dup-${Date.now()}`,
      number: nextNumberInfo.number,
      series: nextNumberInfo.series,
      status: 'Borrador',
      issueDate: REFERENCE_DATE,
      dueDate: '2026-12-24',
      veriFactuLocked: false,
      veriFactuHash: undefined,
      veriFactuTimestamp: undefined,
      verifactuPrevHash: undefined,
      isMigrated: false,
      lines: source.lines.map((line, idx) => ({
        ...line,
        id: `line-dup-${Date.now()}-${idx}`,
      })),
    };
    setInvoiceModal({ open: true, invoice: duplicated });
    showToast(`Borrador duplicado a partir de ${source.number}.`);
  };

  const handleSaveReceivedExpense = async (expense: ReceivedInvoice, file?: File | null) => {
    const isNew = !expenseModal.expense;

    const normNif = normalizeTaxId(expense.supplierNif || '');
    const normName = (expense.supplierName || '').trim().toLowerCase();
    const matchedSupplier = suppliers.find(
      (s) =>
        (expense.supplierId && s.id === expense.supplierId) ||
        (normNif && normalizeTaxId(s.nif || '') === normNif) ||
        (!normNif && normName && (s.name || '').trim().toLowerCase() === normName)
    );

    // Validate edited supplierAccountCode is not duplicated on another supplier
    const desiredAccountCode = expense.supplierAccountCode?.trim() || '';
    if (desiredAccountCode) {
      const conflictingSupplier = suppliers.find(
        (s) =>
          s.id !== matchedSupplier?.id &&
          s.accountCode?.trim() === desiredAccountCode
      );
      if (conflictingSupplier) {
        throw new Error(
          `La subcuenta PGC ${desiredAccountCode} ya está asignada al proveedor «${conflictingSupplier.name}». Introduce otra subcuenta libre.`
        );
      }
    }

    const matchedAct = activities.find(
      (a) => a.id === expense.activityId || a.name === expense.activity
    );
    const supplierActivityId =
      matchedAct && isValidUuid(matchedAct.id)
        ? matchedAct.id
        : isValidUuid(expense.activityId)
        ? expense.activityId!
        : null;

    let resolvedSupplierId = matchedSupplier?.id || expense.supplierId || '';
    let createdSupplierForToast: Contact | null = null;
    let assignedAccountSupplierForToast: Contact | null = null;

    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa o sesión válida en Supabase.');
      }

      // Case A: Supplier does not exist yet -> auto-create with edited or next free PGC subaccount + OCR details
      if (!matchedSupplier && (expense.supplierName || '').trim()) {
        const nextAccountCode =
          desiredAccountCode ||
          generateNextSupplierAccountCode(suppliers, expense.pgcAccountCode, usedAccountCodes);
        const createdRow = await createSupplier({
          organization_id: organization.id,
          activity_id: supplierActivityId,
          name: expense.supplierName.trim(),
          tax_id: normNif || null,
          account_code: nextAccountCode,
          address: expense.supplierAddress?.trim() || null,
          postal_code: expense.supplierPostalCode?.trim() || null,
          city: expense.supplierCity?.trim() || null,
          email: expense.supplierEmail?.trim() || null,
          phone: expense.supplierPhone?.trim() || null,
          iban: expense.supplierIban?.trim().toUpperCase() || null,
          default_vat_rate: expense.ivaRate ?? 21,
          default_irpf_rate: expense.irpfRetainedRate ?? 0,
          default_expense_category: expense.pgcAccountCode || '629',
          is_active: true,
        });
        const mappedSupplier = supplierRowToContact(createdRow, activities);
        setSuppliers((prev) => [mappedSupplier, ...prev]);
        resolvedSupplierId = mappedSupplier.id;
        createdSupplierForToast = mappedSupplier;
      } else if (matchedSupplier) {
        // Case B: Existing supplier -> update subaccount (if missing or user edited it) and fill missing OCR details
        const supplierPatch: Record<string, any> = {};
        let assignedAccountCode = false;

        if (desiredAccountCode && desiredAccountCode !== (matchedSupplier.accountCode?.trim() || '')) {
          supplierPatch.account_code = desiredAccountCode;
          assignedAccountCode = true;
        } else if (!matchedSupplier.accountCode?.trim()) {
          supplierPatch.account_code = generateNextSupplierAccountCode(
            suppliers,
            expense.pgcAccountCode,
            usedAccountCodes
          );
          assignedAccountCode = true;
        }

        if (!matchedSupplier.address?.trim() && expense.supplierAddress?.trim()) {
          supplierPatch.address = expense.supplierAddress.trim();
        }
        if (!matchedSupplier.postalCode?.trim() && expense.supplierPostalCode?.trim()) {
          supplierPatch.postal_code = expense.supplierPostalCode.trim();
        }
        if (!matchedSupplier.city?.trim() && expense.supplierCity?.trim()) {
          supplierPatch.city = expense.supplierCity.trim();
        }
        if (!matchedSupplier.email?.trim() && expense.supplierEmail?.trim()) {
          supplierPatch.email = expense.supplierEmail.trim();
        }
        if (!matchedSupplier.phone?.trim() && expense.supplierPhone?.trim()) {
          supplierPatch.phone = expense.supplierPhone.trim();
        }
        if (!matchedSupplier.iban?.trim() && expense.supplierIban?.trim()) {
          supplierPatch.iban = expense.supplierIban.trim().toUpperCase();
        }

        if (Object.keys(supplierPatch).length > 0) {
          const updatedRow = await updateSupplier(matchedSupplier.id, organization.id, supplierPatch);
          const mappedSupplier = supplierRowToContact(updatedRow, activities);
          setSuppliers((prev) =>
            prev.map((s) => (s.id === matchedSupplier.id ? mappedSupplier : s))
          );
          if (assignedAccountCode) {
            assignedAccountSupplierForToast = mappedSupplier;
          }
        }
        resolvedSupplierId = matchedSupplier.id;
      }

      let attachmentPath = expense.attachmentPath || null;
      let attachmentName = expense.attachmentName || null;

      if (file) {
        const uploaded = await uploadExpenseDocument(organization.id, file);
        attachmentPath = uploaded.path;
        attachmentName = uploaded.name;
      }

      const input = receivedInvoiceToCreateInput(
        { ...expense, supplierId: resolvedSupplierId, attachmentPath, attachmentName },
        organization.id
      );

      if (isNew) {
        const row = await createReceivedInvoice(input);
        const mapped = receivedInvoiceRowToReceivedInvoice(row, activities);
        // Only mutate state on confirmed database persistence
        setReceivedInvoices((prev) => [mapped, ...prev]);
        if (createdSupplierForToast) {
          showToast(
            `Gasto «${mapped.number}» guardado · Proveedor «${createdSupplierForToast.name}» creado (${createdSupplierForToast.accountCode}).`
          );
        } else if (assignedAccountSupplierForToast) {
          showToast(
            `Gasto «${mapped.number}» guardado · Subcuenta ${assignedAccountSupplierForToast.accountCode} asignada a «${assignedAccountSupplierForToast.name}».`
          );
        } else {
          showToast(`Gasto «${mapped.number}» guardado en Supabase.`);
        }
      } else {
        const row = await updateReceivedInvoice(expense.id, organization.id, input);
        const mapped = receivedInvoiceRowToReceivedInvoice(row, activities);
        setReceivedInvoices((prev) => prev.map((r) => (r.id === expense.id ? mapped : r)));
        if (createdSupplierForToast) {
          showToast(
            `Gasto «${mapped.number}» actualizado · Proveedor «${createdSupplierForToast.name}» creado (${createdSupplierForToast.accountCode}).`
          );
        } else if (assignedAccountSupplierForToast) {
          showToast(
            `Gasto «${mapped.number}» actualizado · Subcuenta ${assignedAccountSupplierForToast.accountCode} asignada a «${assignedAccountSupplierForToast.name}».`
          );
        } else {
          showToast(`Gasto «${mapped.number}» actualizado en Supabase.`);
        }
      }
    } else {
      // In-memory demo mode fallback
      if (!matchedSupplier && (expense.supplierName || '').trim()) {
        const nextAccountCode =
          desiredAccountCode ||
          generateNextSupplierAccountCode(suppliers, expense.pgcAccountCode, usedAccountCodes);
        const createdDemoSupplier: Contact = {
          id: `sup-${Date.now()}`,
          kind: 'proveedor',
          name: expense.supplierName.trim(),
          nif: normNif || (expense.supplierNif || '').trim().toUpperCase(),
          accountCode: nextAccountCode,
          address: expense.supplierAddress?.trim() || '',
          postalCode: expense.supplierPostalCode?.trim() || undefined,
          city: expense.supplierCity?.trim() || undefined,
          email: expense.supplierEmail?.trim() || '',
          phone: expense.supplierPhone?.trim() || undefined,
          iban: expense.supplierIban?.trim().toUpperCase() || undefined,
          activity: expense.activity || defaultActivity,
          activityId: expense.activityId,
          defaultIva: expense.ivaRate ?? 21,
          defaultIrpf: expense.irpfRetainedRate ?? 0,
          status: 'Activo',
          historicalVolume: 0,
        };
        setSuppliers((prev) => [createdDemoSupplier, ...prev]);
        resolvedSupplierId = createdDemoSupplier.id;
        createdSupplierForToast = createdDemoSupplier;
      } else if (matchedSupplier) {
        const nextAccountCode =
          desiredAccountCode ||
          matchedSupplier.accountCode?.trim() ||
          generateNextSupplierAccountCode(suppliers, expense.pgcAccountCode, usedAccountCodes);
        const accountChanged = nextAccountCode !== (matchedSupplier.accountCode?.trim() || '');
        const updatedDemoSupplier: Contact = {
          ...matchedSupplier,
          accountCode: nextAccountCode,
          address: matchedSupplier.address?.trim() || expense.supplierAddress?.trim() || '',
          postalCode: matchedSupplier.postalCode?.trim() || expense.supplierPostalCode?.trim(),
          city: matchedSupplier.city?.trim() || expense.supplierCity?.trim(),
          email: matchedSupplier.email?.trim() || expense.supplierEmail?.trim() || '',
          phone: matchedSupplier.phone?.trim() || expense.supplierPhone?.trim(),
          iban: matchedSupplier.iban?.trim() || expense.supplierIban?.trim().toUpperCase(),
        };
        setSuppliers((prev) =>
          prev.map((s) => (s.id === matchedSupplier.id ? updatedDemoSupplier : s))
        );
        resolvedSupplierId = matchedSupplier.id;
        if (accountChanged) {
          assignedAccountSupplierForToast = updatedDemoSupplier;
        }
      }

      const linkedExpense: ReceivedInvoice = {
        ...expense,
        supplierId: resolvedSupplierId,
      };

      if (isNew) {
        setReceivedInvoices((prev) => [linkedExpense, ...prev]);
        if (createdSupplierForToast) {
          showToast(
            `Gasto «${linkedExpense.number}» guardado · Proveedor «${createdSupplierForToast.name}» creado (${createdSupplierForToast.accountCode}).`
          );
        } else if (assignedAccountSupplierForToast) {
          showToast(
            `Gasto «${linkedExpense.number}» guardado · Subcuenta ${assignedAccountSupplierForToast.accountCode} asignada a «${assignedAccountSupplierForToast.name}».`
          );
        } else {
          showToast(`Gasto «${linkedExpense.number}» añadido.`);
        }
      } else {
        setReceivedInvoices((prev) =>
          prev.map((r) => (r.id === linkedExpense.id ? linkedExpense : r))
        );
        if (createdSupplierForToast) {
          showToast(
            `Gasto «${linkedExpense.number}» actualizado · Proveedor «${createdSupplierForToast.name}» creado (${createdSupplierForToast.accountCode}).`
          );
        } else if (assignedAccountSupplierForToast) {
          showToast(
            `Gasto «${linkedExpense.number}» actualizado · Subcuenta ${assignedAccountSupplierForToast.accountCode} asignada a «${assignedAccountSupplierForToast.name}».`
          );
        } else {
          showToast(`Gasto «${linkedExpense.number}» actualizado.`);
        }
      }
    }
  };

  const handleDeleteReceivedExpense = async (expense: ReceivedInvoice) => {
    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa en Supabase.');
      }
      await deleteReceivedInvoice(expense.id, organization.id);
    }
    setReceivedInvoices((prev) => prev.filter((r) => r.id !== expense.id));
    showToast(`Gasto «${expense.number}» eliminado.`);
  };

  const handleToggleReceivedPaymentStatus = async (
    expense: ReceivedInvoice,
    paidDate?: string,
    paymentMethod?: string
  ) => {
    const nextPaymentStatus = expense.paymentStatus === 'paid' ? 'pending' : 'paid';
    const nextStatusLabel: ReceivedInvoiceStatus =
      nextPaymentStatus === 'paid' ? 'Contabilizada' : 'Pendiente';
    const cleanDate = paidDate && /^\d{4}-\d{2}-\d{2}$/.test(paidDate) ? paidDate : undefined;
    const paidAtIso =
      nextPaymentStatus === 'paid'
        ? cleanDate
          ? `${cleanDate}T12:00:00.000Z`
          : new Date().toISOString()
        : null;
    const cleanMethod = paymentMethod !== undefined ? paymentMethod.trim() || null : undefined;
    let savedNumber = expense.number;

    if (isConfigured) {
      if (!session || !organization?.id) {
        throw new Error('No hay una organización activa en Supabase.');
      }
      const row = await updateReceivedInvoicePaymentStatus(
        expense.id,
        organization.id,
        nextPaymentStatus,
        paidAtIso,
        cleanMethod
      );
      const mapped = receivedInvoiceRowToReceivedInvoice(row, activities);
      savedNumber = mapped.number;
      setReceivedInvoices((prev) => prev.map((r) => (r.id === expense.id ? mapped : r)));
    } else {
      setReceivedInvoices((prev) =>
        prev.map((r) =>
          r.id === expense.id
            ? {
                ...r,
                status: nextStatusLabel,
                paymentStatus: nextPaymentStatus,
                paidAt: paidAtIso,
                paymentMethod: cleanMethod !== undefined ? cleanMethod : r.paymentMethod,
              }
            : r
        )
      );
    }
    showToast(
      nextPaymentStatus === 'paid'
        ? `Gasto «${savedNumber}» marcado como pagado (${cleanDate || paidAtIso?.slice(0, 10)}) y asiento registrado (410 → 572).`
        : `Gasto «${savedNumber}» marcado como pendiente.`
    );
  };

  const handleImportClients = async (newClients: ParsedContactRow[]) => {
    if (isConfigured && organization) {
      let imported = 0;
      let skipped = 0;

      const existingNifs = new Set(clients.map((c) => normalizeTaxId(c.nif)).filter(Boolean));
      const existingNamesWithoutNif = new Set(
        clients.filter((c) => !normalizeTaxId(c.nif)).map((c) => c.name.trim().toLowerCase())
      );

      for (const row of newClients) {
        const rowNormNif = normalizeTaxId(row.tax_id || '');
        const rowNormName = row.name.trim().toLowerCase();

        if (rowNormNif && existingNifs.has(rowNormNif)) {
          skipped++;
          console.warn(`Omitido cliente ${row.name} (${row.tax_id}): NIF duplicado.`);
          continue;
        }
        if (!rowNormNif && existingNamesWithoutNif.has(rowNormName)) {
          skipped++;
          console.warn(`Omitido cliente ${row.name} (Sin NIF): Nombre duplicado.`);
          continue;
        }

        try {
          const autoClient430 =
            !row.account_code?.trim() && getOrganizationCustomRules(organization).client430LeadingNumberMapping
              ? resolvePilotoClient430Code(row.name) || null
              : row.account_code || null;
          await createClient({
            organization_id: organization.id,
            name: row.name,
            tax_id: row.tax_id || null,
            account_code: autoClient430,
            email: row.email || null,
            phone: row.phone || null,
            address: row.address || null,
            city: row.city || null,
            postal_code: row.postal_code || null,
            country: row.country || 'ES',
            default_vat_rate: row.default_vat_rate,
            default_irpf_rate: row.default_irpf_rate,
            iban: row.iban || null,
            payment_terms: row.payment_terms || null,
            notes: row.notes || 'Importado vía Asistente de Migración',
            is_active: true,
          });
          imported++;
          if (rowNormNif) existingNifs.add(rowNormNif);
          else existingNamesWithoutNif.add(rowNormName);
        } catch (err: any) {
          skipped++;
          console.warn(`Omitido cliente ${row.name} (${row.tax_id}):`, err.message);
        }
      }

      // Reload fresh list from Supabase
      const freshRows = await listClients(organization.id);
      setClients(freshRows.map((r) => clientRowToContact(r, activities)));

      showToast(
        `Se han importado ${imported} clientes en Supabase${
          skipped > 0 ? ` (${skipped} omitidos por duplicado)` : ''
        }.`
      );
      return { imported, skipped };
    } else {
      const defaultActivity = (activities[0]?.name as ActivityType) || 'Contabilidad Comunidades';
      const existingNifs = new Set(clients.map((c) => normalizeTaxId(c.nif)).filter(Boolean));
      const existingNamesWithoutNif = new Set(
        clients.filter((c) => !normalizeTaxId(c.nif)).map((c) => c.name.trim().toLowerCase())
      );

      const toAdd: ParsedContactRow[] = [];
      let skipped = 0;

      for (const row of newClients) {
        const rowNormNif = normalizeTaxId(row.tax_id || '');
        const rowNormName = row.name.trim().toLowerCase();

        if (rowNormNif && existingNifs.has(rowNormNif)) {
          skipped++;
          continue;
        }
        if (!rowNormNif && existingNamesWithoutNif.has(rowNormName)) {
          skipped++;
          continue;
        }

        toAdd.push(row);
        if (rowNormNif) existingNifs.add(rowNormNif);
        else existingNamesWithoutNif.add(rowNormName);
      }

      const mappedContacts: Contact[] = toAdd.map((row, idx) => {
        const autoClient430 =
          !row.account_code?.trim() && getOrganizationCustomRules(organization).client430LeadingNumberMapping
            ? resolvePilotoClient430Code(row.name) || undefined
            : row.account_code || undefined;
        return {
          id: `cli-mig-${Date.now()}-${idx}`,
          kind: 'cliente',
          name: row.name,
          nif: row.tax_id || '',
          email: row.email || '',
          phone: row.phone || undefined,
          address: row.address || '',
          city: row.city || undefined,
          postalCode: row.postal_code || undefined,
          activity: defaultActivity,
          defaultIva: (row.default_vat_rate != null ? Number(row.default_vat_rate) : 21) as IvaRate,
          defaultIrpf: (row.default_irpf_rate != null ? Number(row.default_irpf_rate) : 0) as IrpfRate,
          iban: row.iban || undefined,
          paymentTerms: row.payment_terms || undefined,
          accountCode: autoClient430,
          notes: row.notes || 'Importado vía Asistente de Migración',
          historicalVolume: 0,
          status: 'Activo',
        };
      });
      setClients((prev) => [...mappedContacts, ...prev]);
      showToast(
        `Se han importado ${mappedContacts.length} clientes en modo demo${
          skipped > 0 ? ` (${skipped} omitidos por duplicado)` : ''
        }.`
      );
      return { imported: mappedContacts.length, skipped };
    }
  };

  const handleImportSuppliers = async (newSuppliers: ParsedContactRow[]) => {
    if (isConfigured && organization) {
      let imported = 0;
      let skipped = 0;

      const existingNifs = new Set(suppliers.map((s) => normalizeTaxId(s.nif)).filter(Boolean));
      const existingNamesWithoutNif = new Set(
        suppliers.filter((s) => !normalizeTaxId(s.nif)).map((s) => s.name.trim().toLowerCase())
      );

      for (const row of newSuppliers) {
        const rowNormNif = normalizeTaxId(row.tax_id || '');
        const rowNormName = row.name.trim().toLowerCase();

        if (rowNormNif && existingNifs.has(rowNormNif)) {
          skipped++;
          console.warn(`Omitido proveedor ${row.name} (${row.tax_id}): NIF duplicado.`);
          continue;
        }
        if (!rowNormNif && existingNamesWithoutNif.has(rowNormName)) {
          skipped++;
          console.warn(`Omitido proveedor ${row.name} (Sin NIF): Nombre duplicado.`);
          continue;
        }

        try {
          await createSupplier({
            organization_id: organization.id,
            name: row.name,
            tax_id: row.tax_id || null,
            account_code: row.account_code || null,
            email: row.email || null,
            phone: row.phone || null,
            address: row.address || null,
            city: row.city || null,
            postal_code: row.postal_code || null,
            country: row.country || 'ES',
            default_vat_rate: row.default_vat_rate,
            default_irpf_rate: row.default_irpf_rate,
            iban: row.iban || null,
            notes: row.notes || 'Importado vía Asistente de Migración',
            is_active: true,
          });
          imported++;
          if (rowNormNif) existingNifs.add(rowNormNif);
          else existingNamesWithoutNif.add(rowNormName);
        } catch (err: any) {
          skipped++;
          console.warn(`Omitido proveedor ${row.name} (${row.tax_id}):`, err.message);
        }
      }

      // Reload fresh list from Supabase
      const freshRows = await listSuppliers(organization.id);
      setSuppliers(freshRows.map((r) => supplierRowToContact(r, activities)));

      showToast(
        `Se han importado ${imported} proveedores en Supabase${
          skipped > 0 ? ` (${skipped} omitidos por duplicado)` : ''
        }.`
      );
      return { imported, skipped };
    } else {
      const defaultActivity = (activities[0]?.name as ActivityType) || 'Contabilidad Comunidades';
      const existingNifs = new Set(suppliers.map((s) => normalizeTaxId(s.nif)).filter(Boolean));
      const existingNamesWithoutNif = new Set(
        suppliers.filter((s) => !normalizeTaxId(s.nif)).map((s) => s.name.trim().toLowerCase())
      );

      const toAdd: ParsedContactRow[] = [];
      let skipped = 0;

      for (const row of newSuppliers) {
        const rowNormNif = normalizeTaxId(row.tax_id || '');
        const rowNormName = row.name.trim().toLowerCase();

        if (rowNormNif && existingNifs.has(rowNormNif)) {
          skipped++;
          continue;
        }
        if (!rowNormNif && existingNamesWithoutNif.has(rowNormName)) {
          skipped++;
          continue;
        }

        toAdd.push(row);
        if (rowNormNif) existingNifs.add(rowNormNif);
        else existingNamesWithoutNif.add(rowNormName);
      }

      const mappedContacts: Contact[] = toAdd.map((row, idx) => ({
        id: `sup-mig-${Date.now()}-${idx}`,
        kind: 'proveedor',
        name: row.name,
        nif: row.tax_id || '',
        email: row.email || '',
        phone: row.phone || undefined,
        address: row.address || '',
        city: row.city || undefined,
        postalCode: row.postal_code || undefined,
        activity: defaultActivity,
        defaultIva: (row.default_vat_rate != null ? Number(row.default_vat_rate) : 21) as IvaRate,
        defaultIrpf: (row.default_irpf_rate != null ? Number(row.default_irpf_rate) : 0) as IrpfRate,
        iban: row.iban || undefined,
        paymentTerms: row.payment_terms || undefined,
        accountCode: row.account_code || undefined,
        notes: row.notes || 'Importado vía Asistente de Migración',
        historicalVolume: 0,
        status: 'Activo',
      }));
      setSuppliers((prev) => [...mappedContacts, ...prev]);
      showToast(
        `Se han importado ${mappedContacts.length} proveedores en modo demo${
          skipped > 0 ? ` (${skipped} omitidos por duplicado)` : ''
        }.`
      );
      return { imported: mappedContacts.length, skipped };
    }
  };

  const handleImportInvoices = (newInvoices: IssuedInvoice[]) => {
    setIssuedInvoices((prev) => [...newInvoices, ...prev]);
    showToast(`${newInvoices.length} facturas históricas importadas correctamente.`);
  };

  const handleCreateManualEntry = async (entryInput: {
    date: string;
    documentNumber?: string;
    concept: string;
    activityId?: string;
    lines: ManualJournalLine[];
  }) => {
    if (isConfigured && organization) {
      const created = await createManualJournalEntry({
        organization_id: organization.id,
        activity_id: entryInput.activityId,
        entry_date: entryInput.date,
        document_number: entryInput.documentNumber || null,
        concept: entryInput.concept,
        source: 'manual',
        lines: entryInput.lines.map((l) => ({
          accountCode: l.accountCode || l.account_code || '',
          accountName: l.accountName || l.account_name || '',
          debit: l.debit ?? l.debe ?? 0,
          credit: l.credit ?? l.haber ?? 0,
          concept: l.concept,
        })),
      });
      setManualEntries((prev) => [created, ...prev]);
      showToast(`Asiento #${created.entryNumber || created.id} registrado en contabilidad.`);
    } else {
      const mockRow: ManualJournalEntry = {
        id: `man-${Date.now()}`,
        organizationId: 'demo-org',
        entryNumber: String(manualEntries.length + 1),
        entryDate: entryInput.date,
        concept: entryInput.concept,
        documentNumber: entryInput.documentNumber || undefined,
        sourceType: 'manual',
        isManual: true,
        lines: entryInput.lines.map((l) => ({
          accountCode: l.accountCode || l.account_code || '',
          accountName: l.accountName || l.account_name || '',
          concept: l.concept,
          debe: l.debe ?? l.debit ?? 0,
          haber: l.haber ?? l.credit ?? 0,
          debit: l.debit ?? l.debe ?? 0,
          credit: l.credit ?? l.haber ?? 0,
        })),
        totalDebe: entryInput.lines.reduce((s, l) => s + (l.debe ?? l.debit ?? 0), 0),
        totalHaber: entryInput.lines.reduce((s, l) => s + (l.haber ?? l.credit ?? 0), 0),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setManualEntries((prev) => [mockRow, ...prev]);
      showToast(`Asiento #${mockRow.entryNumber} registrado en contabilidad.`);
    }
  };

  const handleUpdateManualEntry = async (
    id: string,
    entryInput: {
      date: string;
      documentNumber?: string;
      concept: string;
      activityId?: string;
      lines: ManualJournalLine[];
    }
  ) => {
    if (isConfigured && organization) {
      const updated = await updateManualJournalEntry(id, {
        organization_id: organization.id,
        activity_id: entryInput.activityId,
        entry_date: entryInput.date,
        document_number: entryInput.documentNumber || null,
        concept: entryInput.concept,
        lines: entryInput.lines.map((l) => ({
          accountCode: l.accountCode || l.account_code || '',
          accountName: l.accountName || l.account_name || '',
          debit: l.debit ?? l.debe ?? 0,
          credit: l.credit ?? l.haber ?? 0,
          concept: l.concept,
        })),
      });
      setManualEntries((prev) => prev.map((m) => (m.id === id ? updated : m)));
      showToast('Asiento contable actualizado correctamente.');
    } else {
      setManualEntries((prev) =>
        prev.map((m) =>
          m.id === id
            ? {
                ...m,
                date: entryInput.date,
                entryDate: entryInput.date,
                concept: entryInput.concept,
                documentNumber: entryInput.documentNumber || undefined,
                activityId: entryInput.activityId,
                lines: entryInput.lines.map((l) => ({
                  accountCode: l.accountCode || l.account_code || '',
                  accountName: l.accountName || l.account_name || '',
                  concept: l.concept,
                  debe: l.debe ?? l.debit ?? 0,
                  haber: l.haber ?? l.credit ?? 0,
                  debit: l.debit ?? l.debe ?? 0,
                  credit: l.credit ?? l.haber ?? 0,
                })),
                totalDebe: entryInput.lines.reduce((s, l) => s + (l.debe ?? l.debit ?? 0), 0),
                totalHaber: entryInput.lines.reduce((s, l) => s + (l.haber ?? l.credit ?? 0), 0),
                updatedAt: new Date().toISOString(),
              }
            : m
        )
      );
      showToast('Asiento contable actualizado correctamente.');
    }
  };

  const handleDeleteManualEntry = async (id: string) => {
    if (isConfigured && organization) {
      await deleteManualJournalEntry(id, organization.id);
      setManualEntries((prev) => prev.filter((m) => m.id !== id));
      showToast('Asiento contable eliminado.');
    } else {
      setManualEntries((prev) => prev.filter((m) => m.id !== id));
      showToast('Asiento contable eliminado.');
    }
  };

  const handleHistoricalImportIssued = async (invoices: IssuedInvoice[]) => {
    if (isConfigured && organization) {
      // Pre-compute max existing sequence_number per series to avoid unique index collisions
      const maxSeqBySeries = new Map<string, number>();
      for (const existing of issuedInvoices) {
        const seriesKey = (existing.series || 'HIST').trim().toUpperCase();
        const existingSeq =
          typeof existing.sequenceNumber === 'number' && Number.isFinite(existing.sequenceNumber)
            ? existing.sequenceNumber
            : extractTrailingInvoiceNumber(existing.number) ?? 0;
        const prevMax = maxSeqBySeries.get(seriesKey) ?? 0;
        if (existingSeq > prevMax) {
          maxSeqBySeries.set(seriesKey, existingSeq);
        }
      }

      let importedCount = 0;
      let failedCount = 0;

      for (const inv of invoices) {
        try {
          const seriesKey = (inv.series || 'HIST').trim().toUpperCase();
          const nextSeq = (maxSeqBySeries.get(seriesKey) ?? 0) + 1;
          maxSeqBySeries.set(seriesKey, nextSeq);

          const { error } = await (supabase.from('issued_invoices') as any).insert({
            organization_id: organization.id,
            client_id: isValidUuid(inv.clientId) ? inv.clientId : null,
            series: seriesKey,
            sequence_number: nextSeq,
            invoice_number: inv.number,
            document_type: inv.documentType === 'rectificativa' ? 'rectificativa' : 'normal',
            issuer_snapshot: createIssuerSnapshot(organization, userProfile as any),
            client_snapshot: createClientSnapshot(
              clients.find((c) => c.id === inv.clientId) || ({
                id: inv.clientId,
                name: inv.clientName,
                tax_id: inv.clientNif,
                address: '',
                email: '',
              } as any)
            ),
            lines: convertInvoiceLinesToDbItems(inv.lines, inv.ivaRate ?? 21, inv.irpfRate ?? 0),
            tax_base: inv.taxBase ?? inv.lines.reduce((s, l) => s + (l.taxBase || 0), 0),
            vat_total: inv.vatTotal ?? inv.lines.reduce((s, l) => s + (l.ivaAmount || 0), 0),
            irpf_total: inv.irpfTotal ?? inv.lines.reduce((s, l) => s + (l.irpfAmount || 0), 0),
            total_amount: inv.totalAmount ?? inv.lines.reduce((s, l) => s + (l.total || 0), 0),
            issue_date: inv.issueDate,
            due_date: inv.dueDate,
            payment_status: 'paid',
            is_migrated: true,
            verifactu_locked: true,
            verifactu_hash: inv.veriFactuHash || `HIST-${inv.number}`,
            verifactu_status: 'accepted',
          });

          if (error) {
            failedCount += 1;
            console.warn(`Factura histórica omitida (${inv.number}):`, error.message);
          } else {
            importedCount += 1;
          }
        } catch (err: any) {
          failedCount += 1;
          console.warn(`Error al insertar factura histórica ${inv.number}:`, err);
        }
      }

      const fresh = await listIssuedInvoices(organization.id);
      setIssuedInvoices(fresh.map((r) => invoiceRowToIssuedInvoice(r, activities)));

      if (failedCount > 0) {
        showToast(
          `Importadas ${importedCount} facturas históricas (${failedCount} omitidas por duplicado o error).`
        );
      } else {
        showToast(`Se han importado ${importedCount} facturas emitidas históricas.`);
      }
    } else {
      setIssuedInvoices((prev) => [...invoices, ...prev]);
      showToast(`Se han importado ${invoices.length} facturas emitidas históricas.`);
    }
  };

  const handleHistoricalImportReceived = async (invoices: ReceivedInvoice[]) => {
    if (isConfigured && organization) {
      for (const rec of invoices) {
        try {
          await createReceivedInvoice(receivedInvoiceToCreateInput(rec, organization.id));
        } catch (err: any) {
          console.warn(`Error al insertar gasto histórico ${rec.number}:`, err);
        }
      }
      const fresh = await listReceivedInvoices(organization.id);
      setReceivedInvoices(fresh.map((r) => receivedInvoiceRowToReceivedInvoice(r, activities)));
      showToast(`Se han importado ${invoices.length} facturas recibidas históricas.`);
    } else {
      setReceivedInvoices((prev) => [...invoices, ...prev]);
      showToast(`Se han importado ${invoices.length} facturas recibidas históricas.`);
    }
  };

  const handleHistoricalImportManualEntries = async (
    entries: CreateManualJournalEntryInput[],
    options?: JournalImportOptions
  ) => {
    const mode = options?.mode ?? 'append_new';
    const targetYear = options?.targetYear ?? detectPrimaryYearFromEntries(entries);

    const toMockEntries = (list: CreateManualJournalEntryInput[]): ManualJournalEntry[] =>
      list.map((e, idx) => ({
        id: `man-mig-${Date.now()}-${idx}`,
        organizationId: 'demo-org',
        entryNumber: e.entry_number || String(manualEntries.length + idx + 1),
        date: e.entry_date,
        entryDate: e.entry_date,
        concept: e.concept,
        documentNumber: e.document_number || undefined,
        source: 'imported',
        sourceType: 'imported',
        isManual: true,
        lines: e.lines.map((l) => ({
          accountCode: l.accountCode || l.account_code || '',
          accountName: l.accountName || l.account_name || '',
          concept: l.concept,
          debe: l.debe ?? l.debit ?? 0,
          haber: l.haber ?? l.credit ?? 0,
          debit: l.debit ?? l.debe ?? 0,
          credit: l.credit ?? l.haber ?? 0,
        })),
        totalDebe: e.lines.reduce((s, l) => s + (l.debe ?? l.debit ?? 0), 0),
        totalHaber: e.lines.reduce((s, l) => s + (l.haber ?? l.credit ?? 0), 0),
        totalDebit: e.lines.reduce((s, l) => s + (l.debit ?? l.debe ?? 0), 0),
        totalCredit: e.lines.reduce((s, l) => s + (l.credit ?? l.haber ?? 0), 0),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));

    if (mode === 'replace_year' && targetYear) {
      if (isConfigured && organization) {
        await replaceImportedJournalEntriesForYear(
          organization.id,
          targetYear,
          entries.map((e) => ({ ...e, organization_id: organization.id }))
        );
        const fresh = await fetchManualJournalEntries(organization.id);
        setManualEntries(fresh);
        showToast(
          `Reemplazados los asientos importados de ${targetYear} por ${entries.length} asientos exactos.`
        );
      } else {
        const yearPrefix = `${targetYear}-`;
        const mockEntries = toMockEntries(entries);
        setManualEntries((prev) => [
          ...mockEntries,
          ...prev.filter((m) => {
            const isImported = m.source === 'imported' || m.sourceType === 'imported';
            const dateStr = String(m.entryDate || m.date || '');
            return !(isImported && dateStr.startsWith(yearPrefix));
          }),
        ]);
        showToast(
          `Reemplazados los asientos importados de ${targetYear} por ${entries.length} asientos exactos.`
        );
      }
      return;
    }

    // Mode 'append_new': strictly filter out entries already present in Contabilidad
    const { newEntries, skippedDuplicatesCount } = filterNewContaSolEntries(entries, manualEntries);
    if (newEntries.length === 0) {
      showToast(
        `No había asientos nuevos por importar (${skippedDuplicatesCount} duplicados omitidos).`
      );
      return;
    }

    if (isConfigured && organization) {
      await bulkImportManualJournalEntries(
        organization.id,
        newEntries.map((e) => ({ ...e, organization_id: organization.id }))
      );
      const fresh = await fetchManualJournalEntries(organization.id);
      setManualEntries(fresh);
    } else {
      const mockEntries = toMockEntries(newEntries);
      setManualEntries((prev) => [...mockEntries, ...prev]);
    }

    if (skippedDuplicatesCount > 0) {
      showToast(
        `Se han añadido ${newEntries.length} asientos nuevos (${skippedDuplicatesCount} duplicados omitidos).`
      );
    } else {
      showToast(`Se han importado ${newEntries.length} asientos contables históricos.`);
    }
  };

  const handleSaveCustomAccountName = async (accountCode: string, accountName: string) => {
    const cleanCode = accountCode.replace(/[\s.]/g, '').trim();
    const cleanName = accountName.trim();
    if (!cleanCode || !cleanName) return;

    if (isConfigured && organization) {
      const nextCustomAccountNames = {
        ...(customRules.customAccountNames || {}),
        [cleanCode]: cleanName,
      };
      const mergedCustomRules = {
        ...(organization.custom_rules || {}),
        customAccountNames: nextCustomAccountNames,
      };
      const { error } = await (supabase.from('organizations') as any)
        .update({ custom_rules: mergedCustomRules })
        .eq('id', organization.id);
      if (error) {
        console.error('Error guardando cuenta personalizada:', error);
        showToast('Error al guardar la cuenta personalizada en Supabase.');
        return;
      }
      await refreshTenant();
    } else {
      setDemoCustomAccountNames((prev) => ({
        ...prev,
        [cleanCode]: cleanName,
      }));
    }
    showToast(`Cuenta ${cleanCode} · «${cleanName}» guardada correctamente.`);
  };

  const handleReclassifyLedgerMovements = async (opts: {
    fromCode: string;
    toCode: string;
    toName: string;
    entryIds?: string[];
  }) => {
    const fromClean = opts.fromCode.replace(/[\s.]/g, '').trim();
    const toClean = opts.toCode.replace(/[\s.]/g, '').trim();
    const toName = opts.toName.trim() || toClean;
    if (!fromClean || !toClean || fromClean === toClean) return;

    const targetEntryIdSet = opts.entryIds?.length
      ? new Set(
          opts.entryIds.map((id) => (id.startsWith('man-') ? id.slice(4) : id))
        )
      : null;

    const changedIds = new Set<string>();
    const updatedList = manualEntries.map((me) => {
      const meCleanId = me.id.startsWith('man-') ? me.id.slice(4) : me.id;
      if (targetEntryIdSet && !targetEntryIdSet.has(me.id) && !targetEntryIdSet.has(meCleanId)) {
        return me;
      }
      let modified = false;
      const nextLines = (me.lines || []).map((line) => {
        const lineCode = normalizePgcAccountCode(line.accountCode || line.account_code);
        if (lineCode === fromClean) {
          modified = true;
          return {
            ...line,
            accountCode: toClean,
            account_code: toClean,
            accountName: toName,
            account_name: toName,
          };
        }
        return line;
      });
      if (modified) {
        changedIds.add(me.id);
        return { ...me, lines: nextLines };
      }
      return me;
    });

    if (isConfigured && organization) {
      for (const me of updatedList) {
        if (!changedIds.has(me.id)) continue;
        await updateManualJournalEntry(me.id, {
          entry_date: me.date || me.entryDate || '',
          concept: me.concept,
          document_number: me.documentNumber || null,
          activity_id: me.activityId || null,
          lines: (me.lines || []).map((l) => ({
            accountCode: l.accountCode || l.account_code || '',
            accountName: l.accountName || l.account_name || '',
            debit: Number(l.debe ?? l.debit ?? 0),
            credit: Number(l.haber ?? l.credit ?? 0),
          })),
        });
      }
    }

    setManualEntries(updatedList);
    showToast(
      `Reclasificados ${changedIds.size} asientos de ${fromClean} a ${toClean} (${toName}).`
    );
  };

  const handleAutoAssignPiloto430Codes = async (
    updates: Array<{ contact: Contact; accountCode: string }>
  ) => {
    if (!Array.isArray(updates) || updates.length === 0) return;
    if (isConfigured && organization) {
      let updatedCount = 0;
      for (const { contact, accountCode } of updates) {
        try {
          await updateClient(contact.id, organization.id, {
            account_code: accountCode,
          });
          updatedCount += 1;
        } catch (err) {
          console.warn(`No se pudo asignar subcuenta ${accountCode} a ${contact.name}:`, err);
        }
      }
      const freshRows = await listClients(organization.id);
      setClients(freshRows.map((r) => clientRowToContact(r, activities)));
      showToast(`Subcuentas 4300XXX asignadas automáticamente a ${updatedCount} clientes.`);
    } else {
      const codeById = new Map(updates.map((u) => [u.contact.id, u.accountCode]));
      setClients((prev) =>
        prev.map((c) => {
          const code = codeById.get(c.id);
          return code ? { ...c, accountCode: code } : c;
        })
      );
      showToast(`Subcuentas 4300XXX asignadas automáticamente a ${updates.length} clientes.`);
    }
  };

  const handleDismissDuplicateAlert = async (
    entityType: DuplicateEntityType,
    ids: string[]
  ) => {
    const key = buildDuplicatePairKey(entityType, ids);
    const nextList = writeDismissedDuplicateKeys(organization?.id, [
      ...dismissedDuplicateKeys,
      key,
    ]);
    setDismissedDuplicateKeys(nextList);
    if (isConfigured && organization?.id) {
      try {
        const mergedCustomRules = {
          ...(organization.custom_rules || {}),
          dismissedDuplicates: nextList,
        };
        await (supabase.from('organizations') as any)
          .update({ custom_rules: mergedCustomRules })
          .eq('id', organization.id);
      } catch (err) {
        console.warn('No se pudo persistir aviso omitido en Supabase:', err);
      }
    }
    showToast('Aviso de duplicado omitido.');
  };

  const handleRestoreDismissedDuplicates = async (entityType?: DuplicateEntityType) => {
    const nextKeys = entityType
      ? dismissedDuplicateKeys.filter((k) => !k.startsWith(`${entityType}:`))
      : [];
    const savedList = writeDismissedDuplicateKeys(organization?.id, nextKeys);
    setDismissedDuplicateKeys(savedList);
    if (isConfigured && organization?.id) {
      try {
        const mergedCustomRules = {
          ...(organization.custom_rules || {}),
          dismissedDuplicates: savedList,
        };
        await (supabase.from('organizations') as any)
          .update({ custom_rules: mergedCustomRules })
          .eq('id', organization.id);
      } catch (err) {
        console.warn('No se pudieron restaurar los avisos omitidos en Supabase:', err);
      }
    }
    showToast('Avisos omitidos restaurados.');
  };

  const handleNavigateToInvoicesWithFilter = (opts: {
    tab: InvoicesTab;
    dateFrom: string;
    dateTo: string;
    label: string;
  }) => {
    setInvoicesTab(opts.tab);
    setInvoiceExternalFilter({
      dateFrom: opts.dateFrom,
      dateTo: opts.dateTo,
      label: opts.label,
    });
    setActiveSection('facturas');
  };

  const handleMergeContacts = async ({
    primaryContact,
    secondaryContact,
    targetAccountCode,
  }: ContactMergePayload) => {
    const cleanCode = targetAccountCode.replace(/[\s.]/g, '').trim();
    const mergedNif = primaryContact.nif?.trim() || secondaryContact.nif?.trim() || '';
    const mergedEmail = primaryContact.email?.trim() || secondaryContact.email?.trim() || '';
    const mergedPhone = primaryContact.phone?.trim() || secondaryContact.phone?.trim() || '';
    const mergedAddress = primaryContact.address?.trim() || secondaryContact.address?.trim() || '';
    const mergedNotes = primaryContact.notes?.trim() || secondaryContact.notes?.trim() || '';

    const updatedPrimary: Contact = {
      ...primaryContact,
      nif: mergedNif,
      email: mergedEmail,
      phone: mergedPhone,
      address: mergedAddress,
      notes: mergedNotes,
      accountCode: cleanCode,
    };

    const secNormCode = normalizePgcAccountCode(secondaryContact.accountCode);
    const secNormName = String(secondaryContact.name || '').trim().toLowerCase();

    const updatedManualEntries: ManualJournalEntry[] = [];
    const changedEntryIds = new Set<string>();
    for (const me of manualEntries) {
      let modified = false;
      const nextLines = (me.lines || []).map((line) => {
        const lineCode = normalizePgcAccountCode(line.accountCode || line.account_code);
        const lineName = String(line.accountName || line.account_name || '');
        const lineNameLower = lineName.trim().toLowerCase();
        const matchesSecCode = secNormCode.length > 3 && lineCode === secNormCode;
        const matchesSecName = secNormName.length >= 4 && lineNameLower.includes(secNormName);
        if (matchesSecCode || matchesSecName) {
          modified = true;
          return {
            ...line,
            accountCode: cleanCode,
            account_code: cleanCode,
            accountName: `${cleanCode} - ${updatedPrimary.name}`,
            account_name: `${cleanCode} - ${updatedPrimary.name}`,
          };
        }
        return line;
      });
      if (modified) {
        changedEntryIds.add(me.id);
        updatedManualEntries.push({ ...me, lines: nextLines });
      } else {
        updatedManualEntries.push(me);
      }
    }

    if (isConfigured && organization?.id) {
      // 1. Update primary contact
      const contactPatch = {
        tax_id: mergedNif || null,
        email: mergedEmail || null,
        phone: mergedPhone || null,
        address: mergedAddress || null,
        notes: mergedNotes || null,
        account_code: cleanCode || null,
      };
      if (primaryContact.kind === 'cliente') {
        await updateClient(primaryContact.id, organization.id, contactPatch);
      } else {
        await updateSupplier(primaryContact.id, organization.id, contactPatch);
      }

      // 2. Migrate affected manual journal entries
      for (const me of updatedManualEntries) {
        if (!changedEntryIds.has(me.id)) continue;
        await updateManualJournalEntry(me.id, {
          entry_date: me.date || me.entryDate || '',
          concept: me.concept,
          document_number: me.documentNumber || null,
          activity_id: me.activityId || null,
          lines: (me.lines || []).map((l) => ({
            accountCode: l.accountCode || l.account_code || '',
            accountName: l.accountName || l.account_name || '',
            debit: Number(l.debe ?? l.debit ?? 0),
            credit: Number(l.haber ?? l.credit ?? 0),
          })),
        });
      }

      // 3. Migrate invoices or expenses
      if (primaryContact.kind === 'cliente') {
        const affectedInvoices = issuedInvoices.filter(
          (inv) => inv.clientId === secondaryContact.id
        );
        const snapshot = createClientSnapshot(updatedPrimary);
        for (const inv of affectedInvoices) {
          await updateIssuedInvoice(
            inv.id,
            organization.id,
            {
              client_id: updatedPrimary.id,
              client_snapshot: snapshot,
            },
            effectiveVeriFactuEnabled
          );
        }
      } else {
        const affectedExpenses = receivedInvoices.filter(
          (exp) => exp.supplierId === secondaryContact.id
        );
        for (const exp of affectedExpenses) {
          await updateReceivedInvoice(exp.id, organization.id, {
            supplier_id: updatedPrimary.id,
            supplier_snapshot: {
              name: updatedPrimary.name,
              tax_id: mergedNif || '',
              address: mergedAddress || undefined,
              email: mergedEmail || undefined,
              phone: mergedPhone || undefined,
            },
          });
        }
      }

      // 4. Delete secondary contact
      if (primaryContact.kind === 'cliente') {
        await deleteClient(secondaryContact.id, organization.id);
      } else {
        await deleteSupplier(secondaryContact.id, organization.id);
      }
    }

    // Update local state
    if (primaryContact.kind === 'cliente') {
      setClients((prev) =>
        prev
          .filter((c) => c.id !== secondaryContact.id)
          .map((c) => (c.id === updatedPrimary.id ? updatedPrimary : c))
      );
      setIssuedInvoices((prev) =>
        prev.map((inv) =>
          inv.clientId === secondaryContact.id
            ? {
                ...inv,
                clientId: updatedPrimary.id,
                clientName: updatedPrimary.name,
                clientNif: updatedPrimary.nif,
              }
            : inv
        )
      );
    } else {
      setSuppliers((prev) =>
        prev
          .filter((s) => s.id !== secondaryContact.id)
          .map((s) => (s.id === updatedPrimary.id ? updatedPrimary : s))
      );
      setReceivedInvoices((prev) =>
        prev.map((exp) =>
          exp.supplierId === secondaryContact.id
            ? {
                ...exp,
                supplierId: updatedPrimary.id,
                supplierName: updatedPrimary.name,
                supplierNif: updatedPrimary.nif,
              }
            : exp
        )
      );
    }
    setManualEntries(updatedManualEntries);

    showToast(
      `«${secondaryContact.name}» fusionado en «${updatedPrimary.name}» (${changedEntryIds.size} asientos actualizados).`
    );
  };

  const handleSaveProfile = async (
    next: UserProfile,
    nextCustomRules?: OrganizationCustomRules
  ) => {
    setUserProfile(next);
    setTaxRegime(next.regime);
    if (isConfigured && organization) {
      try {
        const mergedCustomRules = {
          ...(organization.custom_rules || {}),
          ...(nextCustomRules || {}),
        };
        const { error } = await (supabase.from('organizations') as any)
          .update({
            name: next.fullName.trim() || organization.name,
            tax_id: next.nif.trim().toUpperCase() || null,
            address: next.address.trim() || null,
            legal_form: next.regime === 'empresa' ? 'sl' : 'autonomo',
            verifactu_enabled: Boolean(next.veriFactuEnabled),
            ...(nextCustomRules ? { custom_rules: mergedCustomRules } : {}),
          })
          .eq('id', organization.id);
        if (error) {
          console.error('Error al actualizar organización:', error);
          showToast('Error al guardar ajustes en Supabase.');
          return;
        }
        await refreshTenant();
      } catch (err) {
        console.error('Error guardando ajustes fiscales:', err);
        showToast('Error al guardar ajustes en Supabase.');
        return;
      }
    }
    showToast(
      next.veriFactuEnabled
        ? 'Ajustes fiscales actualizados (Modo VeriFactu activado).'
        : 'Ajustes fiscales actualizados (VeriFactu en pausa · Edición libre).'
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] flex flex-col items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#0071E3] mb-3" />
        <p className="text-[13px] text-[#6E6E73] font-medium">Cargando espacio de trabajo...</p>
      </div>
    );
  }

  if (isConfigured && !session) {
    return <AuthPage />;
  }

  if (isConfigured && session && needsOnboarding) {
    return <OnboardingPage />;
  }

  const handleSignOut = async () => {
    setClients([]);
    setSuppliers([]);
    setIssuedInvoices([]);
    setReceivedInvoices([]);
    setManualEntries([]);
    setActiveSection('inicio');
    setSelectedClientDashboardId(null);
    setAccountingNav({ subView: 'balance' });
    setInvoicesTab('emitidas');
    setActivityFilter('Todas las actividades');
    setPeriodFilter('quarter');
    await signOut();
    clearPersistedNavigationState();
  };

  const effectiveUserProfile: UserProfile = {
    fullName: organization?.name || profile?.full_name || (isDemo ? userProfile.fullName : 'Mi Empresa'),
    nif: organization?.tax_id || (isDemo ? userProfile.nif : ''),
    roleLabel: organization?.legal_form === 'sl' ? 'Sociedad Limitada' : 'Autónomo',
    email: profile?.email || session?.user?.email || (isDemo ? userProfile.email : ''),
    address: organization?.address || (isDemo ? userProfile.address : ''),
    regime: organization?.legal_form === 'sl' ? 'empresa' : 'autonomo',
    veriFactuEnabled: effectiveVeriFactuEnabled,
    avatarUrl: undefined,
  };

  const organizationInfo: ReportOrganizationInfo = {
    name: effectiveUserProfile.fullName,
    taxId: effectiveUserProfile.nif,
    address: effectiveUserProfile.address,
    email: effectiveUserProfile.email,
  };

  const activeClientDashboard = selectedClientDashboardId
    ? clients.find((c) => c.id === selectedClientDashboardId) || null
    : null;

  const activityOptions: ActivityFilter[] = [
    'Todas las actividades',
    ...(activities.length > 0
      ? activities.map((a) => a.name as ActivityFilter)
      : ['Contabilidad Comunidades', 'Actividad Artística']),
  ];

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F]">
      {/* Mobile Header (< lg) — kept compact (56px, well under 15% mobile viewport cap) */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between bg-[#FBFBFD]/90 backdrop-blur-md px-4 border-b border-black/[0.05] lg:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Abrir menú de navegación"
          className="flex h-10 w-10 items-center justify-center rounded-xl text-[#1D1D1F] hover:bg-black/[0.05]"
        >
          <Menu className="h-5 w-5" />
        </button>
        <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
          SelfSME
        </span>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-black/[0.05] p-0.5">
            <button
              type="button"
              onClick={() => setLang('es')}
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                lang === 'es' ? 'bg-white text-[#0071E3] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              ES
            </button>
            <button
              type="button"
              onClick={() => setLang('en')}
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                lang === 'en' ? 'bg-white text-[#0071E3] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              EN
            </button>
          </div>
          <button
            type="button"
            onClick={() => setInvoiceModal({ open: true, invoice: null })}
            className="rounded-xl bg-[#0071E3] px-3 py-1.5 text-[12px] font-medium text-white"
          >
            + Factura
          </button>
        </div>
      </header>

      {/* Fixed Sidebar */}
      <Sidebar
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        activityFilter={activityFilter}
        onChangeActivity={setActivityFilter}
        activityOptions={activityOptions}
        userProfile={effectiveUserProfile}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenMigration={() => setMigrationModalOpen(true)}
        onSignOut={isConfigured && session ? handleSignOut : undefined}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Main Content Canvas */}
      <main className="lg:pl-[264px]">
        <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-8 sm:py-9 lg:px-10 lg:py-10">
          {activeSection === 'inicio' && (
            <DashboardPage
              issuedInvoices={issuedInvoices}
              receivedInvoices={receivedInvoices}
              manualEntries={manualEntries}
              activityFilter={activityFilter}
              period={periodFilter}
              onChangePeriod={setPeriodFilter}
              taxRegime={taxRegime}
              onNavigate={handleSelectSection}
              onNavigateToInvoicesWithFilter={handleNavigateToInvoicesWithFilter}
              onSelectInvoice={(invoice) => setInvoiceModal({ open: true, invoice })}
              onNewInvoice={() => setInvoiceModal({ open: true, invoice: null })}
            />
          )}

          {activeSection === 'clientes' && (
            activeClientDashboard ? (
              <ClientDashboardView
                client={activeClientDashboard}
                clients={clients}
                suppliers={suppliers}
                issuedInvoices={issuedInvoices}
                receivedInvoices={receivedInvoices}
                manualEntries={manualEntries}
                veriFactuEnabled={effectiveVeriFactuEnabled}
                organizationInfo={organizationInfo}
                customRules={customRules}
                onBack={handleBackFromClientDashboard}
                onEditClient={(client) =>
                  setContactModal({ open: true, kind: 'cliente', contact: client })
                }
                onCreateInvoiceForClient={(client) =>
                  setInvoiceModal({ open: true, invoice: null, initialClientId: client.id })
                }
                onOpenInvoice={(invoice) => setInvoiceModal({ open: true, invoice })}
                onOpenLedgerInAccounting={handleOpenLedgerForContact}
                onEditManualEntry={(entry) => setEditingManualEntryFromClient(entry)}
              />
            ) : (
              <ContactsPage
                kind="cliente"
                contacts={clients}
                issuedInvoices={issuedInvoices}
                receivedInvoices={receivedInvoices}
                manualEntries={manualEntries}
                globalActivityFilter={activityFilter}
                activityOptions={activityOptions}
                isLoading={isContactsLoading}
                organizationInfo={organizationInfo}
                customRules={customRules}
                dismissedDuplicateKeys={dismissedDuplicateSet}
                onDismissDuplicateAlert={handleDismissDuplicateAlert}
                onRestoreDismissedDuplicates={handleRestoreDismissedDuplicates}
                onMergeContacts={handleMergeContacts}
                onOpenContact={(contact) =>
                  setContactModal({ open: true, kind: 'cliente', contact })
                }
                onCreateContact={() =>
                  setContactModal({ open: true, kind: 'cliente', contact: null })
                }
                onOpenLedger={handleOpenLedgerForContact}
                onOpenClientDashboard={handleOpenClientDashboard}
                onOpenImportCsv={() => setMigrationModalOpen(true)}
                onSyncMissingContacts={handleSyncMissingContactsFromAccounting}
                onAutoAssignPiloto430Codes={handleAutoAssignPiloto430Codes}
              />
            )
          )}

          {activeSection === 'proveedores' && (
            <ContactsPage
              kind="proveedor"
              contacts={suppliers}
              issuedInvoices={issuedInvoices}
              receivedInvoices={receivedInvoices}
              manualEntries={manualEntries}
              globalActivityFilter={activityFilter}
              activityOptions={activityOptions}
              isLoading={isContactsLoading}
              organizationInfo={organizationInfo}
              customRules={customRules}
              dismissedDuplicateKeys={dismissedDuplicateSet}
              onDismissDuplicateAlert={handleDismissDuplicateAlert}
              onRestoreDismissedDuplicates={handleRestoreDismissedDuplicates}
              onMergeContacts={handleMergeContacts}
              onOpenContact={(contact) =>
                setContactModal({ open: true, kind: 'proveedor', contact })
              }
              onCreateContact={() =>
                setContactModal({ open: true, kind: 'proveedor', contact: null })
              }
              onOpenLedger={handleOpenLedgerForContact}
              onOpenImportCsv={() => setMigrationModalOpen(true)}
              onSyncMissingContacts={handleSyncMissingContactsFromAccounting}
            />
          )}

          {activeSection === 'facturas' && (
            <InvoicesPage
              activeTab={invoicesTab}
              onChangeTab={setInvoicesTab}
              issuedInvoices={issuedInvoices}
              receivedInvoices={receivedInvoices}
              manualEntries={manualEntries}
              clients={clients}
              activityFilter={activityFilter}
              veriFactuEnabled={effectiveVeriFactuEnabled}
              organizationInfo={organizationInfo}
              externalDateFilter={invoiceExternalFilter}
              onClearExternalDateFilter={() => setInvoiceExternalFilter(null)}
              dismissedDuplicateKeys={dismissedDuplicateSet}
              onDismissDuplicateAlert={handleDismissDuplicateAlert}
              onRestoreDismissedDuplicates={handleRestoreDismissedDuplicates}
              onOpenNewInvoice={() => setInvoiceModal({ open: true, invoice: null })}
              onSelectIssuedInvoice={(invoice) => setInvoiceModal({ open: true, invoice })}
              onOpenAiExpenseModal={() => setExpenseModal({ open: true, expense: null })}
              onSelectReceivedInvoice={(invoice) => setExpenseModal({ open: true, expense: invoice })}
              onConvertToInvoice={handleConvertDocumentToInvoice}
              onDuplicateInvoice={handleDuplicateInvoice}
              onDeleteIssuedInvoice={handleDeleteIssuedInvoice}
              onDeleteReceivedInvoice={handleDeleteReceivedExpense}
              onOpenClientDashboard={handleOpenClientDashboard}
            />
          )}

          {activeSection === 'contabilidad' && (
            <ErrorBoundary
              title="Error al cargar la vista de Contabilidad"
              resetKey={`${activeSection}-${activityFilter}-${accountingNav.subView}`}
            >
              <AccountingPage
                issuedInvoices={issuedInvoices}
                receivedInvoices={receivedInvoices}
                activityFilter={activityFilter}
                clients={clients}
                suppliers={suppliers}
                activities={activities.map((a) => ({ id: a.id, name: a.name }))}
                manualEntries={manualEntries}
                organizationInfo={organizationInfo}
                customRules={customRules}
                dismissedDuplicateKeys={dismissedDuplicateSet}
                onDismissDuplicateAlert={handleDismissDuplicateAlert}
                onRestoreDismissedDuplicates={handleRestoreDismissedDuplicates}
                initialSubView={accountingNav.subView}
                initialAccountFilter={accountingNav.accountFilter}
                initialSearchFilter={accountingNav.searchFilter}
                onSubViewChange={(nextSubView) =>
                  setAccountingNav((prev) =>
                    prev.subView === nextSubView ? prev : { ...prev, subView: nextSubView }
                  )
                }
                onNavigateToContacts={(kind) =>
                  handleSelectSection(kind === 'proveedor' ? 'proveedores' : 'clientes')
                }
                onCreateManualEntry={handleCreateManualEntry}
                onUpdateManualEntry={handleUpdateManualEntry}
                onDeleteManualEntry={handleDeleteManualEntry}
                onEditIssuedInvoice={(invoice) => setInvoiceModal({ open: true, invoice })}
                onEditReceivedInvoice={(expense) => setExpenseModal({ open: true, expense })}
                onOpenNewExpense={() => setExpenseModal({ open: true, expense: null })}
                onOpenClientDashboard={handleOpenClientDashboard}
                onHistoricalImportIssued={handleHistoricalImportIssued}
                onHistoricalImportReceived={handleHistoricalImportReceived}
                onHistoricalImportManualEntries={handleHistoricalImportManualEntries}
                onSaveCustomAccountName={handleSaveCustomAccountName}
                onReclassifyLedgerMovements={handleReclassifyLedgerMovements}
                autoOpenHistoricalImportTab={pendingHistoricalImportTab}
                onConsumeAutoOpenHistoricalImport={() => setPendingHistoricalImportTab(null)}
              />
            </ErrorBoundary>
          )}

          {activeSection === 'impuestos' && (
            <TaxesPage
              issuedInvoices={issuedInvoices}
              receivedInvoices={receivedInvoices}
              activityFilter={activityFilter}
              regime={taxRegime}
              onChangeRegime={setTaxRegime}
            />
          )}
        </div>
      </main>

      {/* Interactive Modals & Slide-overs */}
      <ContactSlideOver
        isOpen={contactModal.open}
        kind={contactModal.kind}
        contact={contactModal.contact}
        defaultActivity={defaultActivity}
        availableActivities={activities.map((a) => ({ id: a.id, name: a.name }))}
        existingContacts={contactModal.kind === 'cliente' ? clients : suppliers}
        usedAccountCodes={usedAccountCodes}
        issuedInvoices={issuedInvoices}
        receivedInvoices={receivedInvoices}
        manualEntries={manualEntries}
        organizationInfo={organizationInfo}
        customRules={customRules}
        onClose={() => setContactModal((prev) => ({ ...prev, open: false }))}
        onSave={async (contact, isNewContact) => {
          await handleSaveContact(contact, isNewContact);
        }}
        onDelete={handleDeleteContact}
        onArchive={handleArchiveContact}
        onOpenLedger={handleOpenLedgerForContact}
      />

      <ErrorBoundary
        compact
        title="Error al abrir el editor de factura"
        resetKey={`${invoiceModal.open}-${invoiceModal.invoice?.id || 'new'}`}
        onClose={handleCloseInvoiceModal}
      >
        <InvoiceEditorModal
          isOpen={invoiceModal.open}
          invoice={invoiceModal.invoice}
          initialClientId={invoiceModal.initialClientId}
          clients={clients}
          allIssuedInvoices={issuedInvoices}
          allReceivedInvoices={receivedInvoices}
          manualEntries={manualEntries}
          usedAccountCodes={usedAccountCodes}
          activities={activities}
          defaultActivity={defaultActivity}
          veriFactuEnabled={effectiveVeriFactuEnabled}
          organizationInfo={organizationInfo}
          initialRectifiedInvoice={rectifyingInvoice}
          onClose={handleCloseInvoiceModal}
          onSaveInvoice={handleSaveInvoice}
          onMarkPaid={handleMarkInvoicePaid}
          onConvertToInvoice={handleConvertDocumentToInvoice}
          onDeleteDocument={handleDeleteIssuedInvoice}
          onEmitRectificativa={handleOpenRectificativa}
          onDuplicateInvoice={handleDuplicateInvoice}
          onQuickCreateClient={(contact) => handleSaveContact(contact, true)}
          onOpenClientDashboard={handleOpenClientDashboard}
        />
      </ErrorBoundary>

      <ErrorBoundary
        compact
        title="Error al abrir el editor de gasto"
        resetKey={`${expenseModal.open}-${expenseModal.expense?.id || 'new'}`}
        onClose={() => setExpenseModal({ open: false, expense: null })}
      >
        <AiExpenseModal
          isOpen={expenseModal.open}
          expense={expenseModal.expense}
          suppliers={suppliers}
          allReceivedInvoices={receivedInvoices}
          allIssuedInvoices={issuedInvoices}
          manualEntries={manualEntries}
          usedAccountCodes={usedAccountCodes}
          activities={activities}
          defaultActivity={defaultActivity}
          onClose={() => setExpenseModal({ open: false, expense: null })}
          onSaveExpense={handleSaveReceivedExpense}
          onDeleteExpense={handleDeleteReceivedExpense}
          onTogglePaymentStatus={handleToggleReceivedPaymentStatus}
          onQuickCreateSupplier={(contact) => handleSaveContact(contact, true)}
        />
      </ErrorBoundary>

      <ErrorBoundary
        compact
        title="Error al abrir el editor de asiento"
        resetKey={editingManualEntryFromClient?.id || 'closed'}
        onClose={() => setEditingManualEntryFromClient(null)}
      >
        <ManualJournalModal
          isOpen={Boolean(editingManualEntryFromClient)}
          initialEntry={editingManualEntryFromClient}
          clients={clients}
          suppliers={suppliers}
          activities={activities.map((a) => ({ id: a.id, name: a.name }))}
          existingEntries={manualEntries}
          onClose={() => setEditingManualEntryFromClient(null)}
          onSave={async (entry) => {
            if (entry.id) {
              await handleUpdateManualEntry(entry.id, entry);
            } else {
              await handleCreateManualEntry(entry);
            }
            setEditingManualEntryFromClient(null);
          }}
        />
      </ErrorBoundary>

      <SettingsModal
        isOpen={settingsOpen}
        profile={effectiveUserProfile}
        activities={activities}
        onClose={() => setSettingsOpen(false)}
        onSaveProfile={handleSaveProfile}
        onOpenMigration={() => setMigrationModalOpen(true)}
      />

      <MigrationWizardModal
        isOpen={migrationModalOpen}
        onClose={() => setMigrationModalOpen(false)}
        onImportClients={handleImportClients}
        onImportSuppliers={handleImportSuppliers}
        onImportInvoices={handleImportInvoices}
        onNavigateSection={handleSelectSection}
        onOpenJournalImport={() => {
          setMigrationModalOpen(false);
          setSelectedClientDashboardId(null);
          setActiveSection('contabilidad');
          setAccountingNav((prev) => ({ ...prev, subView: 'diario' }));
          setPendingHistoricalImportTab('journal');
        }}
      />

      {/* Quiet Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 flex items-center gap-2.5 rounded-2xl bg-[#1D1D1F] px-4 py-3 text-[13px] font-medium text-white shadow-[0_12px_32px_rgba(0,0,0,0.18)]"
        >
          <CheckCircle2 className="h-4 w-4 text-[#34C759] shrink-0" aria-hidden="true" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <TenantProvider>
      <MainApp />
    </TenantProvider>
  );
}
