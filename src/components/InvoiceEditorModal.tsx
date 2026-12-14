import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  Lock,
  ShieldCheck,
  FileEdit,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Download,
  Copy,
  AlertTriangle,
  Sparkles,
  RotateCcw,
  Eye,
} from 'lucide-react';
import { ContactSearchCombobox } from './ContactSearchCombobox';
import {
  findCrossDuplicateJournalForIssued,
  findDuplicateIssuedInvoice,
  type CrossJournalDuplicateMatch,
  type DuplicateInvoiceResult,
} from '../utils/duplicateDetector';
import {
  downloadInvoicePdf,
  generateInvoicePdf,
  sanitizePdfFileName,
} from '../services/invoicePdfService';
import type { ReportOrganizationInfo } from '../services/reportsPdfService';
import { validateOptionalEmail } from '../utils/validators';
import { matchClientForInvoice } from '../utils/clientReports';
import { generateNextClientAccountCode } from '../utils/pgcAccounting';
import {
  getMergedConceptSuggestions,
  saveConceptToHistory,
  type SavedConceptSuggestion,
} from '../utils/conceptHistory';
import type {
  ActivityType,
  Contact,
  DocumentType,
  InvoiceLine,
  IrpfRate,
  IvaRate,
  IssuedInvoice,
  IssuedInvoiceStatus,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { BusinessActivity } from '../types/database';
import {
  calculateInvoiceTotals,
  formatCurrency,
  formatDateES,
  generateVeriFactuHash,
  getNextClientInvoiceNumber,
  getNextInvoiceNumber,
} from '../utils/finance';
import { VerifactuBadgeCard } from './VerifactuBadgeCard';
import { StatusBadge } from './StatusBadge';
import { SegmentedControl } from './SegmentedControl';
import { PAYMENT_METHOD_SUGGESTIONS, PaymentDateModal } from './PaymentDateModal';

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function isDomiciliacionPayment(method?: string | null): boolean {
  return String(method ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .includes('domiciliacion');
}

function toValidIvaRate(rate?: number | null): IvaRate | null {
  if (rate === 21 || rate === 10 || rate === 4 || rate === 0) return rate;
  return null;
}

function toValidIrpfRate(rate?: number | null): IrpfRate | null {
  if (rate === 15 || rate === 7 || rate === 0) return rate;
  return null;
}

interface InvoiceEditorModalProps {
  isOpen: boolean;
  invoice: IssuedInvoice | null; // null = create new
  clients: Contact[];
  allIssuedInvoices: IssuedInvoice[];
  allReceivedInvoices?: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  usedAccountCodes?: string[];
  activities?: BusinessActivity[];
  defaultActivity: ActivityType;
  veriFactuEnabled?: boolean;
  organizationInfo?: ReportOrganizationInfo;
  initialRectifiedInvoice?: IssuedInvoice | null;
  onClose: () => void;
  onSaveInvoice: (
    invoice: IssuedInvoice,
    isNew: boolean,
    rectifiedInvoiceId?: string,
    rectificationReason?: string
  ) => Promise<void> | void;
  onMarkPaid: (
    invoiceId: string,
    paidDate?: string,
    paymentMethod?: string
  ) => Promise<void> | void;
  onConvertToInvoice?: (doc: IssuedInvoice) => Promise<void> | void;
  onDeleteDocument?: (doc: IssuedInvoice) => Promise<void> | void;
  onEmitRectificativa?: (invoice: IssuedInvoice) => void;
  onDuplicateInvoice?: (invoice: IssuedInvoice) => void;
  onQuickCreateClient?: (contact: Contact) => Promise<Contact | void> | void;
  initialClientId?: string;
  onOpenClientDashboard?: (client: Contact) => void;
}

const DOC_TYPE_OPTIONS: { value: DocumentType; label: string }[] = [
  { value: 'normal', label: 'Factura Normal' },
  { value: 'proforma', label: 'Proforma' },
  { value: 'albaran', label: 'Albarán' },
  { value: 'rectificativa', label: 'Rectificativa' },
];

export function InvoiceEditorModal({
  isOpen,
  invoice,
  clients = [],
  allIssuedInvoices = [],
  allReceivedInvoices = [],
  manualEntries = [],
  usedAccountCodes = [],
  activities = [],
  defaultActivity,
  veriFactuEnabled = false,
  organizationInfo,
  initialRectifiedInvoice,
  onClose,
  onSaveInvoice,
  onMarkPaid,
  onConvertToInvoice,
  onDeleteDocument,
  onEmitRectificativa,
  onDuplicateInvoice,
  onQuickCreateClient,
  initialClientId,
  onOpenClientDashboard,
}: InvoiceEditorModalProps) {
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeAllIssuedInvoices = Array.isArray(allIssuedInvoices) ? allIssuedInvoices : [];
  const safeAllReceivedInvoices = Array.isArray(allReceivedInvoices) ? allReceivedInvoices : [];
  const safeManualEntries = Array.isArray(manualEntries) ? manualEntries : [];
  const safeUsedAccountCodes = Array.isArray(usedAccountCodes) ? usedAccountCodes : [];
  const safeActivities = Array.isArray(activities) ? activities : [];

  // When VeriFactu is on-hold (false), ALL invoices can be edited freely
  const isLocked = Boolean(veriFactuEnabled && invoice?.veriFactuLocked);
  const isNew = !invoice || String(invoice.id ?? '').startsWith('inv-dup-');

  const [documentType, setDocumentType] = useState<DocumentType>('normal');
  const [isValued, setIsValued] = useState<boolean>(true);
  const [clientId, setClientId] = useState('');
  const [clientNameInput, setClientNameInput] = useState('');
  const [clientNifInput, setClientNifInput] = useState('');
  const [clientIban, setClientIban] = useState('');
  const [customInvoiceNumber, setCustomInvoiceNumber] = useState<string>('');
  const [isCustomNumberDirty, setIsCustomNumberDirty] = useState<boolean>(false);
  const [activity, setActivity] = useState<ActivityType>(defaultActivity);
  const [issueDate, setIssueDate] = useState(() => getTodayIsoDate());
  const [dueDate, setDueDate] = useState(() => addDaysToIsoDate(getTodayIsoDate(), 30));
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [ivaRate, setIvaRate] = useState<IvaRate>(21);
  const [irpfRate, setIrpfRate] = useState<IrpfRate>(15);
  const [statusValue, setStatusValue] = useState<IssuedInvoiceStatus>('Pendiente');
  const [notes, setNotes] = useState<string>('');
  const [lines, setLines] = useState<InvoiceLine[]>([]);
  const [activeConceptLineId, setActiveConceptLineId] = useState<string | null>(null);
  const [rectifiedInvoiceId, setRectifiedInvoiceId] = useState<string>('');
  const [rectificationReason, setRectificationReason] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfPreviewFileName, setPdfPreviewFileName] = useState<string>('');
  const [showPaymentDateModal, setShowPaymentDateModal] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<{
    result?: DuplicateInvoiceResult;
    crossJournal?: CrossJournalDuplicateMatch;
    pendingEmit: boolean;
  } | null>(null);

  // Quick inline client creation states
  const [showInlineNewClient, setShowInlineNewClient] = useState(false);
  const [newCliName, setNewCliName] = useState('');
  const [newCliNif, setNewCliNif] = useState('');
  const [newCliAccountCode, setNewCliAccountCode] = useState('');
  const [newCliEmail, setNewCliEmail] = useState('');
  const [isSavingQuickClient, setIsSavingQuickClient] = useState(false);

  const activityOptions = useMemo(() => {
    const names = new Set<string>();
    if (safeActivities.length > 0) {
      safeActivities.forEach((a) => names.add(a.name));
    } else {
      names.add('Contabilidad Comunidades');
      names.add('Actividad Artística');
    }
    if (activity) names.add(activity);
    return Array.from(names);
  }, [safeActivities, activity]);

  const matchedActivity = useMemo(
    () => safeActivities.find((a) => a.name === activity || a.id === invoice?.activityId),
    [safeActivities, activity, invoice?.activityId]
  );

  const selectedClient = useMemo(
    () => safeClients.find((c) => c.id === clientId),
    [safeClients, clientId]
  );

  // Always computes the next available series correlative number for the selected activity & document type
  const suggestedCorrelativeInfo = useMemo(() => {
    const act = safeActivities.find((a) => a.name === activity);
    return getNextInvoiceNumber(
      safeAllIssuedInvoices,
      activity,
      documentType,
      documentType === 'normal' ? act?.next_invoice_number : undefined,
      documentType === 'normal' ? act?.invoice_series_prefix : undefined
    );
  }, [safeAllIssuedInvoices, activity, documentType, safeActivities]);

  // Client-specific correlative number (e.g., CEM-18-02 -> CEM-18-03), falling back to series correlative
  const effectiveCorrelativeNumber = useMemo(
    () =>
      getNextClientInvoiceNumber(
        safeAllIssuedInvoices,
        selectedClient,
        suggestedCorrelativeInfo.number,
        documentType
      ),
    [safeAllIssuedInvoices, selectedClient, suggestedCorrelativeInfo.number, documentType]
  );

  const invoiceNumberInfo = useMemo(() => {
    const act = safeActivities.find((a) => a.name === activity);
    if (invoice && !String(invoice.id ?? '').startsWith('inv-dup-')) {
      return {
        series: act?.invoice_series_prefix?.trim().toUpperCase() || invoice.series || 'F',
        number: invoice.number || '',
      };
    }
    return {
      series: suggestedCorrelativeInfo.series,
      number: effectiveCorrelativeNumber,
    };
  }, [invoice, activity, safeActivities, suggestedCorrelativeInfo.series, effectiveCorrelativeNumber]);

  const conceptSuggestions = useMemo<SavedConceptSuggestion[]>(
    () => getMergedConceptSuggestions(safeAllIssuedInvoices, safeAllReceivedInvoices),
    [safeAllIssuedInvoices, safeAllReceivedInvoices, isOpen]
  );

  const totals = useMemo(
    () => calculateInvoiceTotals(lines, ivaRate, irpfRate),
    [lines, ivaRate, irpfRate]
  );

  // Instant duplicate detection on invoice number (same client OR different client with exact same total)
  const liveDuplicateError = useMemo<string | null>(() => {
    if (!isOpen || isLocked) return null;
    const cleanNum = customInvoiceNumber.trim();
    if (!cleanNum) return null;

    const dup = findDuplicateIssuedInvoice({
      clientId: selectedClient?.id || invoice?.clientId || undefined,
      clientNif: clientNifInput.trim() || selectedClient?.nif || undefined,
      clientName: clientNameInput.trim() || selectedClient?.name || undefined,
      invoiceNumber: cleanNum,
      issueDate,
      total: totals.total,
      existingInvoices: safeAllIssuedInvoices,
      currentInvoiceId: !isNew ? invoice?.id : undefined,
    });

    if (!dup) return null;
    // Trigger instant live alert specifically when the invoice number collides
    const dupNumNorm = String(dup.duplicateInvoice.number ?? '').trim().toLowerCase();
    if (dupNumNorm && dupNumNorm === cleanNum.toLowerCase()) {
      return `Error: ${dup.reason}.`;
    }
    return null;
  }, [
    isOpen,
    isLocked,
    isNew,
    invoice?.id,
    invoice?.clientId,
    customInvoiceNumber,
    selectedClient?.id,
    selectedClient?.nif,
    selectedClient?.name,
    clientNifInput,
    clientNameInput,
    issueDate,
    totals.total,
    safeAllIssuedInvoices,
  ]);

  // Revoke any active PDF preview blob URL on change or unmount
  useEffect(() => {
    return () => {
      if (pdfPreviewUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(pdfPreviewUrl);
      }
    };
  }, [pdfPreviewUrl]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setDuplicateWarning(null);
    setIsSubmitting(false);
    setShowPaymentDateModal(false);
    setShowInlineNewClient(false);
    setPdfPreviewUrl(null);
    setPdfPreviewFileName('');
    setActiveConceptLineId(null);

    const today = getTodayIsoDate();

    if (invoice) {
      const safeInvLines =
        Array.isArray(invoice.lines) && invoice.lines.length > 0
          ? invoice.lines.map((l, idx) => ({
              id: l?.id || `line-${Date.now()}-${idx}`,
              description: String(l?.description ?? l?.concept ?? ''),
              quantity: Number(l?.quantity ?? 1) || 1,
              unitPrice: Number(l?.unitPrice ?? 0) || 0,
            }))
          : [
              {
                id: `line-${Date.now()}`,
                description: invoice.notes || 'Servicios facturados',
                quantity: 1,
                unitPrice: Number(invoice.taxBase ?? 0) || 0,
              },
            ];

      const hasExactClientMatch = Boolean(
        invoice.clientId && safeClients.some((c) => c.id === invoice.clientId)
      );
      const resolvedClient = hasExactClientMatch
        ? safeClients.find((c) => c.id === invoice.clientId)
        : matchClientForInvoice(invoice, safeClients);

      setCustomInvoiceNumber(String(invoice.number ?? ''));
      setIsCustomNumberDirty(true);
      setDocumentType(invoice.documentType ?? 'normal');
      setIsValued(invoice.isValued !== false);
      setClientId(resolvedClient?.id ?? String(invoice.clientId ?? ''));
      setClientNameInput(
        String(invoice.clientSnapshot?.name || invoice.clientName || resolvedClient?.name || '')
      );
      setClientNifInput(
        String(invoice.clientSnapshot?.tax_id || invoice.clientNif || resolvedClient?.nif || '')
      );
      setClientIban(
        String(invoice.clientIban || invoice.clientSnapshot?.iban || resolvedClient?.iban || '').trim()
      );
      setActivity(invoice.activity || defaultActivity);
      setIssueDate(invoice.issueDate || today);
      setDueDate(invoice.dueDate || invoice.issueDate || today);
      setPaymentMethod(String(invoice.paymentMethod ?? '').trim());
      setIvaRate((Number(invoice.ivaRate ?? 21) as IvaRate));
      setIrpfRate((Number(invoice.irpfRate ?? 0) as IrpfRate));
      setStatusValue(invoice.status || 'Pendiente');
      setNotes(String(invoice.notes ?? ''));
      setLines(safeInvLines);
      setRectifiedInvoiceId(String(invoice.rectifiedInvoiceId ?? ''));
      setRectificationReason(String(invoice.rectificationReason ?? ''));
    } else if (initialRectifiedInvoice) {
      const nextRect = getNextInvoiceNumber(
        safeAllIssuedInvoices,
        initialRectifiedInvoice.activity || defaultActivity,
        'rectificativa'
      );
      const rectLines = Array.isArray(initialRectifiedInvoice.lines)
        ? initialRectifiedInvoice.lines
        : [];
      const resolvedClient =
        safeClients.find((c) => c.id === initialRectifiedInvoice.clientId) ||
        matchClientForInvoice(initialRectifiedInvoice, safeClients);
      const clientRectNum = getNextClientInvoiceNumber(
        safeAllIssuedInvoices,
        resolvedClient,
        nextRect.number,
        'rectificativa'
      );
      setCustomInvoiceNumber(clientRectNum);
      setIsCustomNumberDirty(false);
      setDocumentType('rectificativa');
      setIsValued(true);
      setClientId(resolvedClient?.id ?? String(initialRectifiedInvoice.clientId ?? ''));
      setClientNameInput(
        String(
          initialRectifiedInvoice.clientSnapshot?.name ||
            initialRectifiedInvoice.clientName ||
            resolvedClient?.name ||
            ''
        )
      );
      setClientNifInput(
        String(
          initialRectifiedInvoice.clientSnapshot?.tax_id ||
            initialRectifiedInvoice.clientNif ||
            resolvedClient?.nif ||
            ''
        )
      );
      setClientIban(
        String(
          initialRectifiedInvoice.clientIban ||
            initialRectifiedInvoice.clientSnapshot?.iban ||
            resolvedClient?.iban ||
            ''
        ).trim()
      );
      setActivity(initialRectifiedInvoice.activity || defaultActivity);
      setIssueDate(today);
      setDueDate(today);
      setPaymentMethod(String(initialRectifiedInvoice.paymentMethod ?? '').trim());
      setIvaRate((Number(initialRectifiedInvoice.ivaRate ?? 21) as IvaRate));
      setIrpfRate((Number(initialRectifiedInvoice.irpfRate ?? 0) as IrpfRate));
      setStatusValue('Pendiente');
      setNotes('');
      setRectifiedInvoiceId(initialRectifiedInvoice.id);
      setRectificationReason(`Rectificación de la factura ${initialRectifiedInvoice.number}`);
      setLines(
        rectLines.length > 0
          ? rectLines.map((l, idx) => ({
              id: `line-rect-${Date.now()}-${idx}`,
              description: `Abono: ${l.description}`,
              quantity: -Math.abs(l.quantity || 1),
              unitPrice: l.unitPrice,
            }))
          : [
              {
                id: `line-rect-${Date.now()}-0`,
                description: `Abono factura ${initialRectifiedInvoice.number}`,
                quantity: -1,
                unitPrice: Number(initialRectifiedInvoice.taxBase ?? 0) || 0,
              },
            ]
      );
    } else {
      const initialClient =
        (initialClientId ? safeClients.find((c) => c.id === initialClientId) : undefined) ??
        safeClients.find((c) => c.activity === defaultActivity && c.status === 'Activo') ??
        safeClients[0];
      const act = initialClient ? initialClient.activity : defaultActivity;
      const actObj = safeActivities.find((a) => a.name === act);
      const nextSeriesNum = getNextInvoiceNumber(
        safeAllIssuedInvoices,
        act,
        'normal',
        actObj?.next_invoice_number,
        actObj?.invoice_series_prefix
      );
      const nextClientNum = getNextClientInvoiceNumber(
        safeAllIssuedInvoices,
        initialClient,
        nextSeriesNum.number,
        'normal'
      );

      setDocumentType('normal');
      setIsValued(true);
      setRectifiedInvoiceId('');
      setRectificationReason('');
      setClientId(initialClient?.id ?? '');
      setClientNameInput(initialClient?.name ?? '');
      setClientNifInput(initialClient?.nif ?? '');
      setClientIban(initialClient?.iban?.trim() ?? '');
      setActivity(act);
      setCustomInvoiceNumber(nextClientNum);
      setIsCustomNumberDirty(false);
      setIssueDate(today);
      setDueDate(addDaysToIsoDate(today, 30));
      setPaymentMethod('');
      setStatusValue('Pendiente');
      setNotes('');

      // Priority: Activity's configured default_vat_rate / default_irpf_rate -> client defaults -> fallback
      const actDefaultVat = toValidIvaRate(actObj?.default_vat_rate);
      const actDefaultIrpf = toValidIrpfRate(actObj?.default_irpf_rate);
      const cliDefaultVat = toValidIvaRate(initialClient?.defaultIva);
      const cliDefaultIrpf = toValidIrpfRate(initialClient?.defaultIrpf);

      setIvaRate(
        actDefaultVat ?? cliDefaultVat ?? (act === 'Actividad Artística' ? 10 : 21)
      );
      setIrpfRate(actDefaultIrpf ?? cliDefaultIrpf ?? 15);
      setLines([
        {
          id: `line-${Date.now()}`,
          description: '',
          quantity: 1,
          unitPrice: 0,
        },
      ]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, invoice, initialRectifiedInvoice, defaultActivity, initialClientId]);

  // Keep preloaded next number synced with client/activity/documentType ONLY while creating new and user hasn't typed a manual number
  useEffect(() => {
    if (!isOpen || isCustomNumberDirty || !isNew) return;
    setCustomInvoiceNumber(effectiveCorrelativeNumber);
  }, [isOpen, isCustomNumberDirty, isNew, effectiveCorrelativeNumber]);

  if (!isOpen) return null;

  const handleClientChange = (nextClientId: string, directContact?: Contact | null) => {
    const found =
      directContact !== undefined
        ? directContact
        : safeClients.find((c) => c.id === nextClientId) ?? null;

    setClientId(found ? found.id : nextClientId);

    if (found) {
      // Immediately populate Razón social, NIF and IBAN from selected client
      setClientNameInput(found.name || '');
      setClientNifInput(found.nif || '');
      if (isDomiciliacionPayment(paymentMethod) || found.iban?.trim()) {
        setClientIban(found.iban?.trim() || '');
      } else {
        setClientIban('');
      }
      if (isNew) {
        const nextAct = found.activity || activity;
        setActivity(nextAct);
        const actObj = safeActivities.find((a) => a.name === nextAct);
        const actDefaultVat = toValidIvaRate(actObj?.default_vat_rate);
        const actDefaultIrpf = toValidIrpfRate(actObj?.default_irpf_rate);
        const cliDefaultVat = toValidIvaRate(found.defaultIva);
        const cliDefaultIrpf = toValidIrpfRate(found.defaultIrpf);

        if (actDefaultVat !== null) {
          setIvaRate(actDefaultVat);
        } else if (cliDefaultVat !== null) {
          setIvaRate(cliDefaultVat);
        }
        if (actDefaultIrpf !== null) {
          setIrpfRate(actDefaultIrpf);
        } else if (cliDefaultIrpf !== null) {
          setIrpfRate(cliDefaultIrpf);
        }

        if (!isCustomNumberDirty) {
          const fallbackForAct = getNextInvoiceNumber(
            safeAllIssuedInvoices,
            nextAct,
            documentType,
            documentType === 'normal' ? actObj?.next_invoice_number : undefined,
            documentType === 'normal' ? actObj?.invoice_series_prefix : undefined
          ).number;
          setCustomInvoiceNumber(
            getNextClientInvoiceNumber(safeAllIssuedInvoices, found, fallbackForAct, documentType)
          );
        }
      }
    } else {
      setClientNameInput('');
      setClientNifInput('');
      setClientIban('');
    }
  };

  const handleActivityChange = (nextActivity: ActivityType) => {
    setActivity(nextActivity);
    if (isNew) {
      const actObj = safeActivities.find((a) => a.name === nextActivity);
      const actDefaultVat = toValidIvaRate(actObj?.default_vat_rate);
      const actDefaultIrpf = toValidIrpfRate(actObj?.default_irpf_rate);
      if (actDefaultVat !== null) {
        setIvaRate(actDefaultVat);
      }
      if (actDefaultIrpf !== null) {
        setIrpfRate(actDefaultIrpf);
      }
    }
  };

  const handlePaymentMethodChange = (nextMethod: string) => {
    setPaymentMethod(nextMethod);
    if (isDomiciliacionPayment(nextMethod) && !clientIban.trim() && selectedClient?.iban?.trim()) {
      setClientIban(selectedClient.iban.trim());
    }
  };

  const handleAddLine = () => {
    setLines((prev) => [
      ...prev,
      { id: `line-${Date.now()}-${prev.length}`, description: '', quantity: 1, unitPrice: 0 },
    ]);
  };

  const handleUpdateLine = (id: string, field: keyof InvoiceLine, value: string | number) => {
    setLines((prev) =>
      prev.map((line) => (line.id === id ? { ...line, [field]: value } : line))
    );
  };

  const handleRemoveLine = (id: string) => {
    if (lines.length <= 1) return;
    setLines((prev) => prev.filter((l) => l.id !== id));
  };

  const handleApplyConceptSuggestion = (lineId: string, suggestion: SavedConceptSuggestion) => {
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        const shouldFillPrice =
          (Number(line.unitPrice) || 0) === 0 &&
          suggestion.unitPrice != null &&
          Number.isFinite(suggestion.unitPrice);
        return {
          ...line,
          description: suggestion.description,
          unitPrice: shouldFillPrice ? suggestion.unitPrice! : line.unitPrice,
        };
      })
    );
    setActiveConceptLineId(null);
  };

  const validateAndBuild = (emitAction: boolean): IssuedInvoice | null => {
    const finalClientName = clientNameInput.trim() || selectedClient?.name?.trim() || '';
    const finalClientNif = (clientNifInput.trim() || selectedClient?.nif?.trim() || '').toUpperCase();

    if (!finalClientName) {
      setErrorMsg('Indica el nombre o razón social del cliente antes de guardar el documento.');
      return null;
    }
    const cleanLines = lines.filter((l) => l.description.trim().length > 0);
    if (cleanLines.length === 0) {
      setErrorMsg('Añade al menos una línea de concepto con descripción.');
      return null;
    }
    if (documentType === 'normal' && totals.baseImponible <= 0) {
      setErrorMsg('El importe de la base imponible debe ser superior a 0 €.');
      return null;
    }
    if (documentType === 'rectificativa') {
      if (totals.baseImponible === 0) {
        setErrorMsg('El importe de la factura rectificativa no puede ser 0 €.');
        return null;
      }
      if (!rectificationReason.trim()) {
        setErrorMsg('Especifica el motivo de la rectificación.');
        return null;
      }
    }

    const finalNumber = customInvoiceNumber.trim() || invoiceNumberInfo.number;
    if (!finalNumber) {
      setErrorMsg('El número de factura es obligatorio.');
      return null;
    }

    // Lock with VeriFactu ONLY when VeriFactu mode is enabled AND user triggers emit
    const shouldLock =
      Boolean(veriFactuEnabled) &&
      emitAction &&
      (documentType === 'normal' || documentType === 'rectificativa');

    const hash = shouldLock
      ? generateVeriFactuHash(
          finalNumber,
          finalClientNif,
          issueDate,
          totals.total
        )
      : veriFactuEnabled
      ? invoice?.veriFactuHash
      : undefined;

    let resolvedStatus: IssuedInvoiceStatus;
    if (emitAction) {
      resolvedStatus = statusValue === 'Cobrada' ? 'Cobrada' : 'Pendiente';
    } else if (!isNew && invoice) {
      resolvedStatus = statusValue;
    } else {
      resolvedStatus =
        documentType === 'normal' || documentType === 'rectificativa'
          ? 'Borrador'
          : 'Pendiente';
    }

    const trimmedClientIban = clientIban.trim() || undefined;
    const resolvedSnapshotIban =
      trimmedClientIban || selectedClient?.iban || invoice?.clientSnapshot?.iban;

    return {
      id: invoice ? invoice.id : `inv-${Date.now()}`,
      number: finalNumber,
      series: invoiceNumberInfo.series,
      documentType,
      isValued: documentType === 'albaran' ? isValued : undefined,
      clientId: selectedClient?.id || invoice?.clientId || '',
      clientName: finalClientName,
      clientNif: finalClientNif,
      clientIban: trimmedClientIban,
      clientSnapshot: {
        ...(invoice?.clientSnapshot || {}),
        name: finalClientName,
        tax_id: finalClientNif,
        address: selectedClient?.address || invoice?.clientSnapshot?.address,
        postal_code: selectedClient?.postalCode || invoice?.clientSnapshot?.postal_code,
        city: selectedClient?.city || invoice?.clientSnapshot?.city,
        email: selectedClient?.email || invoice?.clientSnapshot?.email,
        phone: selectedClient?.phone || invoice?.clientSnapshot?.phone,
        iban: resolvedSnapshotIban,
      },
      issuerSnapshot: invoice?.issuerSnapshot,
      activity,
      activityId: matchedActivity?.id || invoice?.activityId,
      issueDate,
      dueDate,
      paidAt:
        resolvedStatus === 'Cobrada'
          ? invoice?.paidAt || new Date().toISOString()
          : undefined,
      paymentMethod: paymentMethod.trim() || undefined,
      lines: cleanLines,
      ivaRate,
      irpfRate,
      taxBase: totals.baseImponible,
      vatTotal: totals.ivaAmount,
      irpfTotal: totals.irpfAmount,
      totalAmount: totals.total,
      notes: notes.trim() || undefined,
      status: resolvedStatus,
      veriFactuLocked: shouldLock,
      veriFactuHash: hash,
      veriFactuTimestamp: shouldLock ? new Date().toISOString() : undefined,
      rectifiedInvoiceId: documentType === 'rectificativa' ? (rectifiedInvoiceId || undefined) : undefined,
      rectificationReason: documentType === 'rectificativa' ? (rectificationReason || undefined) : undefined,
    };
  };

  const doSaveInvoice = async (shouldEmit: boolean) => {
    const built = validateAndBuild(shouldEmit);
    if (!built) return;
    try {
      setIsSubmitting(true);
      setErrorMsg('');
      setDuplicateWarning(null);
      await onSaveInvoice(built, isNew, rectifiedInvoiceId, rectificationReason);
      // Persist used line concepts to history for quick reuse
      for (const l of built.lines) {
        if (l.description.trim()) {
          saveConceptToHistory({
            description: l.description.trim(),
            unitPrice: l.unitPrice,
            ivaRate: built.ivaRate,
            source: 'invoice',
          });
        }
      }
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al guardar el documento.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const checkForDuplicates = (built: IssuedInvoice, pendingEmit: boolean): boolean => {
    const combinedConcept = built.lines
      .map((l) => l.description.trim())
      .filter(Boolean)
      .join(' · ');

    const dup = findDuplicateIssuedInvoice({
      invoiceNumber: built.number,
      clientId: built.clientId || undefined,
      clientNif: built.clientNif || undefined,
      clientName: built.clientName,
      issueDate: built.issueDate,
      total: built.totalAmount ?? totals.total,
      lines: built.lines,
      concept: combinedConcept,
      existingInvoices: safeAllIssuedInvoices,
      currentInvoiceId: !isNew ? invoice?.id : undefined,
    });
    if (dup) {
      setDuplicateWarning({ result: dup, pendingEmit });
      return true;
    }

    const crossDups = findCrossDuplicateJournalForIssued(
      {
        invoiceNumber: built.number,
        issueDate: built.issueDate,
        totalAmount: built.totalAmount ?? totals.total,
        clientName: built.clientName,
        lines: built.lines,
        concept: combinedConcept,
      },
      safeManualEntries
    );
    if (crossDups.length > 0) {
      setDuplicateWarning({ crossJournal: crossDups[0], pendingEmit });
      return true;
    }

    return false;
  };

  const handleSaveDraft = async () => {
    const built = validateAndBuild(false);
    if (!built) return;
    if (!duplicateWarning && checkForDuplicates(built, false)) {
      return;
    }
    await doSaveInvoice(false);
  };

  const handleEmitInvoice = async () => {
    const built = validateAndBuild(true);
    if (!built) return;
    if (!duplicateWarning && checkForDuplicates(built, true)) {
      return;
    }
    await doSaveInvoice(true);
  };

  const buildPdfOptions = () => ({
    verifactuEnabled: veriFactuEnabled,
    organizationName: organizationInfo?.name,
    organizationTaxId: organizationInfo?.taxId,
    organizationAddress: organizationInfo?.address,
    organizationEmail: organizationInfo?.email,
  });

  const buildTargetInvoiceForPdf = (): IssuedInvoice | null => {
    if (isLocked && invoice) {
      return invoice;
    }
    const validated = validateAndBuild(Boolean(invoice && invoice.status !== 'Borrador'));
    if (validated) return validated;
    if (invoice) return invoice;
    return null;
  };

  const handleDownloadPdf = async () => {
    try {
      setIsGeneratingPdf(true);
      setErrorMsg('');
      const targetInvoice = buildTargetInvoiceForPdf();
      if (!targetInvoice) return;

      await new Promise((resolve) => setTimeout(resolve, 120));
      downloadInvoicePdf(targetInvoice, buildPdfOptions());
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al generar o descargar el PDF de la factura.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handlePreviewPdf = async () => {
    try {
      setIsGeneratingPdf(true);
      setErrorMsg('');
      const targetInvoice = buildTargetInvoiceForPdf();
      if (!targetInvoice) return;

      const doc = generateInvoicePdf(targetInvoice, buildPdfOptions());
      const blob = doc.output('blob');
      const url = URL.createObjectURL(blob);
      const prefix =
        targetInvoice.documentType === 'proforma'
          ? 'Proforma'
          : targetInvoice.documentType === 'albaran'
          ? 'Albaran'
          : targetInvoice.documentType === 'rectificativa'
          ? 'Factura_Rectificativa'
          : 'Factura';
      setPdfPreviewFileName(`${prefix}_${sanitizePdfFileName(targetInvoice.number)}.pdf`);
      setPdfPreviewUrl(url);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al generar la vista previa del PDF.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invoice-editor-title"
    >
      <div
        className="fixed inset-0 bg-black/25 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex max-h-[92vh] w-full max-w-[1040px] flex-col overflow-hidden rounded-2xl bg-white shadow-[0_24px_64px_rgba(0,0,0,0.14)]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-black/[0.05]">
          <div className="flex items-center gap-3 min-w-0">
            <h2
              id="invoice-editor-title"
              className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F] truncate"
            >
              {isNew ? (
                documentType === 'normal'
                  ? 'Nueva Factura emitida'
                  : documentType === 'rectificativa'
                  ? 'Nueva Factura Rectificativa'
                  : documentType === 'proforma'
                  ? 'Nueva Factura Proforma'
                  : 'Nuevo Albarán'
              ) : (
                `${invoice.documentType === 'proforma' ? 'Proforma' : invoice.documentType === 'albaran' ? 'Albarán' : invoice.documentType === 'rectificativa' ? 'Rectificativa' : 'Factura'} ${invoice.number}`
              )}
            </h2>

            {invoice && (
              invoice.documentType === 'proforma' ? (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#0071E3]/[0.08] text-[#0071E3] px-2.5 py-1 text-[12px] font-medium leading-none">
                  <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{invoice.status === 'Convertida' ? 'Proforma · Convertida' : 'Proforma · Sin validez fiscal'}</span>
                </span>
              ) : invoice.documentType === 'albaran' ? (
                <span className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[12px] font-medium leading-none ${
                  invoice.status === 'Facturado' ? 'bg-black/[0.05] text-[#6E6E73]' : 'bg-[#FFF4E5] text-[#B25E09]'
                }`}>
                  {invoice.status === 'Facturado' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{invoice.status === 'Facturado' ? 'Albarán · Facturado' : 'Albarán · Pendiente'}</span>
                </span>
              ) : invoice.documentType === 'rectificativa' ? (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#FFF0F0] text-[#D32F2F] px-2.5 py-1 text-[12px] font-medium leading-none">
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Rectificativa · {invoice.status}</span>
                </span>
              ) : (
                <StatusBadge
                  label={invoice.status}
                  tone={
                    invoice.status === 'Cobrada'
                      ? 'success'
                      : invoice.status === 'Pendiente'
                      ? 'warning'
                      : 'neutral'
                  }
                  icon={
                    invoice.status === 'Cobrada'
                      ? 'check'
                      : invoice.status === 'Pendiente'
                      ? 'clock'
                      : 'draft'
                  }
                />
              )
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isGeneratingPdf}
              onClick={handlePreviewPdf}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3 py-1.5 text-[13px] font-medium text-[#1D1D1F] transition-colors hover:bg-black/[0.06] disabled:opacity-50"
              title="Previsualizar documento PDF antes de descargar"
            >
              {isGeneratingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye className="h-3.5 w-3.5 text-[#0071E3]" />
              )}
              <span className="hidden sm:inline">Previsualizar PDF</span>
            </button>
            <button
              type="button"
              disabled={isGeneratingPdf}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3 py-1.5 text-[13px] font-medium text-[#1D1D1F] transition-colors hover:bg-black/[0.06] disabled:opacity-50"
              title="Descargar documento PDF"
            >
              {isGeneratingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5 text-[#0071E3]" />
              )}
              <span className="hidden sm:inline">Descargar PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar editor"
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[#6E6E73] transition-colors hover:bg-[#F5F5F7] hover:text-[#1D1D1F]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Two-column body: Editor + Status Preview */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12">
          {/* Left: Form & Lines */}
          <div className="lg:col-span-8 p-6 space-y-6">
            {/* Top iOS Segmented Control for Document Type */}
            <div className="space-y-2">
              <label className="block text-[13px] font-medium text-[#1D1D1F]">
                Tipo de documento
              </label>
              <SegmentedControl<DocumentType>
                options={DOC_TYPE_OPTIONS}
                value={documentType}
                onChange={(next) => {
                  if (!isLocked && isNew) {
                    setDocumentType(next);
                  }
                }}
                ariaLabel="Tipo de documento emitido"
              />

              {/* Discreet explanation of fiscal validity */}
              <div className="text-[12px] text-[#6E6E73] bg-[#F5F5F7] rounded-xl px-3.5 py-2.5 flex items-start gap-2 border border-black/[0.03]">
                {documentType === 'normal' && (
                  <>
                    <ShieldCheck className="h-4 w-4 text-[#0071E3] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">
                      <strong>Validez fiscal plena:</strong> Factura tributaria vinculante conforme al sistema VeriFactu (AEAT). Genera asiento contable y liquidación de impuestos.
                    </span>
                  </>
                )}
                {documentType === 'rectificativa' && (
                  <>
                    <ShieldCheck className="h-4 w-4 text-[#D32F2F] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">
                      <strong>Factura Rectificativa:</strong> Modifica o anula una factura anterior. Sujeta a encadenamiento VeriFactu y requiere consignar el motivo fiscal.
                    </span>
                  </>
                )}
                {documentType === 'proforma' && (
                  <>
                    <FileEdit className="h-4 w-4 text-[#0071E3] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">
                      <strong>Sin validez fiscal:</strong> Documento preliminar o presupuesto comercial. No computa en IVA ni IRPF; convertible a Factura Normal en 1 clic.
                    </span>
                  </>
                )}
                {documentType === 'albaran' && (
                  <>
                    <FileText className="h-4 w-4 text-[#B25E09] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">
                      <strong>Documento de entrega:</strong> Acredita la entrega física o servicio prestado. Sin devengo tributario directo hasta su facturación.
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Motivo de rectificación si es rectificativa */}
            {documentType === 'rectificativa' && (
              <div className="rounded-xl bg-[#F5F5F7] p-4 border border-black/[0.04] space-y-2">
                <label htmlFor="inv-rectification-reason" className="block text-[13px] font-semibold text-[#1D1D1F]">
                  Motivo de rectificación (requerido por AEAT / VeriFactu)
                </label>
                <input
                  id="inv-rectification-reason"
                  type="text"
                  disabled={isLocked}
                  value={rectificationReason}
                  onChange={(e) => setRectificationReason(e.target.value)}
                  placeholder="Ej. Devolución de mercancía, corrección de tipo impositivo, abono..."
                  className="w-full rounded-lg bg-white px-3.5 py-2 text-[13px] text-[#1D1D1F] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent"
                />
                {initialRectifiedInvoice && (
                  <p className="text-[12px] text-[#6E6E73]">
                    Factura de origen a rectificar: <span className="font-mono font-medium text-[#1D1D1F]">{initialRectifiedInvoice.number}</span>
                  </p>
                )}
              </div>
            )}

            {/* Albarán sin valorar toggle if type is albaran */}
            {documentType === 'albaran' && (
              <div className="flex items-center justify-between rounded-xl bg-[#F5F5F7] px-4 py-3 border border-black/[0.03]">
                <div>
                  <p className="text-[13px] font-medium text-[#1D1D1F]">Albarán sin valorar</p>
                  <p className="text-[12px] text-[#6E6E73] mt-0.5">
                    Oculta precios e importes económicos en el documento de entrega
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={!isValued}
                  disabled={isLocked}
                  onClick={() => setIsValued((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out focus:outline-none ${
                    !isValued ? 'bg-[#0071E3]' : 'bg-black/15'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                      !isValued ? 'translate-x-5' : 'translate-x-0.5'
                    } mt-0.5`}
                  />
                </button>
              </div>
            )}

            {isLocked && (
              <div className="flex items-start gap-3 rounded-2xl bg-[#F5F5F7] px-4 py-3.5 text-[13px] text-[#1D1D1F]">
                <Lock className="h-4 w-4 shrink-0 text-[#0071E3] mt-0.5" aria-hidden="true" />
                <p className="leading-relaxed">
                  Esta factura está <strong>emitida y bloqueada conforme a VeriFactu</strong>. Sus datos fiscales no pueden alterarse; puedes registrar su cobro o emitir una factura rectificativa si fuera necesario.
                </p>
              </div>
            )}

            {liveDuplicateError && !duplicateWarning && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl bg-[#FFF2F2] px-4 py-3 text-[13px] border border-[#FFB8B8] text-[#9B1C1C]"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#D32F2F] mt-0.5" />
                <p className="font-medium leading-relaxed">{liveDuplicateError}</p>
              </div>
            )}

            {duplicateWarning && (
              <div
                role="alert"
                className="rounded-xl bg-[#FFF2F2] p-4 text-[13px] border border-[#FFB8B8] space-y-3"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-[#D32F2F] mt-0.5" />
                  <div>
                    <p className="font-semibold text-[#9B1C1C]">
                      Error: Posible duplicado detectado
                    </p>
                    {duplicateWarning.result ? (
                      <p className="mt-1 text-[#7F1D1D] leading-relaxed">
                        {duplicateWarning.result.reason}. Ya existe la factura{' '}
                        <strong>{duplicateWarning.result.duplicateInvoice.number}</strong> (
                        {duplicateWarning.result.duplicateInvoice.clientName}) de fecha{' '}
                        {formatDateES(duplicateWarning.result.duplicateInvoice.issueDate)}.
                      </p>
                    ) : duplicateWarning.crossJournal ? (
                      <p className="mt-1 text-[#7F1D1D] leading-relaxed">
                        {duplicateWarning.crossJournal.reason} Asiento coincidente:{' '}
                        <strong>{duplicateWarning.crossJournal.concept}</strong> (
                        {formatCurrency(duplicateWarning.crossJournal.amount)}).
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1 justify-end">
                  <button
                    type="button"
                    onClick={() => setDuplicateWarning(null)}
                    className="rounded-lg bg-white border border-black/[0.1] px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.04]"
                  >
                    Cancelar y revisar
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const emit = duplicateWarning.pendingEmit;
                      setDuplicateWarning(null);
                      await doSaveInvoice(emit);
                    }}
                    className="rounded-lg bg-[#D32F2F] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#B71C1C]"
                  >
                    Guardar de todas formas
                  </button>
                </div>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-[#FDECEC] px-4 py-3 text-[13px] font-medium text-[#C92A2A]"
              >
                {errorMsg}
              </div>
            )}

            {/* Client + Series + Activity */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1.5 gap-2">
                  <div className="flex items-center gap-2">
                    <label htmlFor="inv-client" className="block text-[13px] font-medium text-[#1D1D1F]">
                      Cliente
                    </label>
                    {selectedClient && onOpenClientDashboard && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenClientDashboard(selectedClient);
                        }}
                        className="text-[11px] font-medium text-[#0071E3] hover:underline"
                      >
                        Ver ficha 360º →
                      </button>
                    )}
                  </div>
                  {!isLocked && onQuickCreateClient && !showInlineNewClient && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewCliAccountCode(
                          generateNextClientAccountCode(safeClients, safeUsedAccountCodes)
                        );
                        setShowInlineNewClient(true);
                      }}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0071E3] hover:underline"
                    >
                      <Plus className="h-3 w-3" />
                      Nuevo cliente
                    </button>
                  )}
                </div>

                {showInlineNewClient ? (
                  <div className="rounded-xl border border-[#0071E3]/20 bg-[#F5F5F7] p-3 mb-2 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#1D1D1F]">Alta rápida de cliente</span>
                      <button
                        type="button"
                        onClick={() => setShowInlineNewClient(false)}
                        className="text-[11px] text-[#6E6E73] hover:text-[#1D1D1F]"
                      >
                        Cancelar
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Nombre o razón social *"
                        value={newCliName}
                        onChange={(e) => setNewCliName(e.target.value)}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                      <input
                        type="text"
                        placeholder="NIF / CIF (opcional)"
                        value={newCliNif}
                        onChange={(e) => setNewCliNif(e.target.value.toUpperCase())}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Subcuenta PGC (ej. 43000001)"
                        value={newCliAccountCode}
                        onChange={(e) => setNewCliAccountCode(e.target.value.trim())}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                      <input
                        type="email"
                        placeholder="Email (opcional)"
                        value={newCliEmail}
                        onChange={(e) => setNewCliEmail(e.target.value)}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                    </div>
                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        disabled={isSavingQuickClient || !newCliName.trim()}
                        onClick={async () => {
                          if (!newCliName.trim()) return;
                          const emailCheck = validateOptionalEmail(newCliEmail);
                          if (!emailCheck.isValid) {
                            setErrorMsg(emailCheck.errorMessage || 'Introduce un correo electrónico válido.');
                            return;
                          }
                          try {
                            setIsSavingQuickClient(true);
                            setErrorMsg('');
                            const newContact: Contact = {
                              id: `cli-${Date.now()}`,
                              kind: 'cliente',
                              name: newCliName.trim(),
                              nif: newCliNif.trim().toUpperCase(),
                              accountCode: newCliAccountCode.trim() || undefined,
                              email: emailCheck.formatted || '',
                              address: '',
                              activity,
                              defaultIva: ivaRate,
                              defaultIrpf: irpfRate,
                              status: 'Activo',
                              historicalVolume: 0,
                            };
                            let persistedId = newContact.id;
                            if (onQuickCreateClient) {
                              const created = await onQuickCreateClient(newContact);
                              if (created && created.id) {
                                persistedId = created.id;
                              }
                            }
                            setClientId(persistedId);
                            setClientNameInput(newContact.name);
                            setClientNifInput(newContact.nif);
                            setClientIban('');
                            if (isNew && !isCustomNumberDirty) {
                              setCustomInvoiceNumber(
                                getNextClientInvoiceNumber(
                                  safeAllIssuedInvoices,
                                  { id: persistedId, name: newContact.name, nif: newContact.nif },
                                  suggestedCorrelativeInfo.number,
                                  documentType
                                )
                              );
                            }
                            setShowInlineNewClient(false);
                            setNewCliName('');
                            setNewCliNif('');
                            setNewCliAccountCode('');
                            setNewCliEmail('');
                          } catch (err: any) {
                            setErrorMsg(err.message || 'Error al crear cliente rápido.');
                          } finally {
                            setIsSavingQuickClient(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3] px-3 py-1 text-[12px] font-medium text-white hover:bg-[#0077ED] disabled:opacity-50"
                      >
                        {isSavingQuickClient && <Loader2 className="h-3 w-3 animate-spin" />}
                        Crear y seleccionar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <ContactSearchCombobox
                      id="inv-client"
                      contacts={safeClients}
                      selectedId={clientId}
                      disabled={isLocked}
                      onSelect={(contact) => {
                        if (contact) {
                          handleClientChange(contact.id, contact);
                        } else {
                          handleClientChange('', null);
                        }
                      }}
                      placeholder="Buscar cliente por nombre, NIF, subcuenta o actividad…"
                      ariaLabel="Seleccionar cliente"
                    />

                    {/* Editable Client Name & NIF overrides persisted into client_snapshot */}
                    <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <div className="sm:col-span-8">
                        <label
                          htmlFor="inv-client-name-override"
                          className="block text-[11px] font-medium text-[#6E6E73] mb-1"
                        >
                          Razón social / Nombre del cliente *
                        </label>
                        <input
                          id="inv-client-name-override"
                          type="text"
                          disabled={isLocked}
                          value={clientNameInput}
                          onChange={(e) => setClientNameInput(e.target.value)}
                          placeholder="Razón social o nombre del cliente"
                          className="w-full rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <label
                          htmlFor="inv-client-nif-override"
                          className="block text-[11px] font-medium text-[#6E6E73] mb-1"
                        >
                          NIF / CIF en factura
                        </label>
                        <input
                          id="inv-client-nif-override"
                          type="text"
                          disabled={isLocked}
                          value={clientNifInput}
                          onChange={(e) => setClientNifInput(e.target.value.toUpperCase())}
                          placeholder="NIF / CIF"
                          className="w-full rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 font-mono text-[12px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                        />
                      </div>
                    </div>

                    {selectedClient && (
                      <p className="mt-1.5 text-[11px] text-[#6E6E73]">
                        {selectedClient.accountCode && (
                          <span className="font-mono text-[#0071E3] mr-2">Cta: {selectedClient.accountCode}</span>
                        )}
                        {selectedClient.activity}
                      </p>
                    )}
                  </>
                )}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="inv-number-preview" className="block text-[13px] font-medium text-[#1D1D1F]">
                    Número {isLocked ? 'bloqueado (VeriFactu)' : 'de factura (editable)'}
                  </label>
                  {!isLocked && isNew && customInvoiceNumber.trim() !== effectiveCorrelativeNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomInvoiceNumber(effectiveCorrelativeNumber);
                        setIsCustomNumberDirty(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2 py-0.5 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.15] transition-colors"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Usar correlativo ({effectiveCorrelativeNumber})</span>
                    </button>
                  )}
                  {!isLocked && !isNew && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomInvoiceNumber(effectiveCorrelativeNumber);
                        setIsCustomNumberDirty(true);
                      }}
                      title={`Aplicar siguiente número disponible: ${effectiveCorrelativeNumber}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3]/[0.08] px-2 py-0.5 text-[11px] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.15] transition-colors"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Sugerir siguiente correlativo</span>
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="inv-number-preview"
                    type="text"
                    disabled={isLocked}
                    value={customInvoiceNumber}
                    onChange={(e) => {
                      setIsCustomNumberDirty(true);
                      setCustomInvoiceNumber(e.target.value);
                    }}
                    placeholder={effectiveCorrelativeNumber}
                    className={`w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 font-mono text-[14px] text-[#1D1D1F] border focus:bg-white focus:outline-none disabled:opacity-85 ${
                      liveDuplicateError
                        ? 'border-[#D32F2F] bg-[#FFF5F5] focus:border-[#D32F2F]'
                        : 'border-transparent focus:border-[#0071E3]'
                    }`}
                  />
                  {isLocked && (
                    <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#86868B]" />
                  )}
                </div>
                {liveDuplicateError && (
                  <p
                    role="alert"
                    className="mt-1.5 flex items-start gap-1.5 text-[12px] font-medium text-[#C92A2A]"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#D32F2F]" />
                    <span>{liveDuplicateError}</span>
                  </p>
                )}
                <p className="mt-1.5 text-[12px] text-[#6E6E73]">
                  Serie: <span className="font-mono font-medium text-[#1D1D1F]">{invoiceNumberInfo.series}</span> ·{' '}
                  {isLocked
                    ? 'Sellado legal e inmutable'
                    : veriFactuEnabled
                    ? 'Modificable antes de sellar'
                    : 'Se conservará exactamente este número'}
                </p>
              </div>
            </div>

            {/* Activity / Series + Payment Status */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="inv-activity" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                  Actividad / Serie
                </label>
                <select
                  id="inv-activity"
                  disabled={isLocked}
                  value={activity}
                  onChange={(e) => handleActivityChange(e.target.value as ActivityType)}
                  className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                >
                  {activityOptions.map((actName) => (
                    <option key={actName} value={actName}>
                      {actName}
                    </option>
                  ))}
                </select>
              </div>

              {(documentType === 'normal' || documentType === 'rectificativa') && (
                <div>
                  <label htmlFor="inv-status-select" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                    Estado de cobro
                  </label>
                  <select
                    id="inv-status-select"
                    disabled={isLocked}
                    value={statusValue}
                    onChange={(e) => setStatusValue(e.target.value as IssuedInvoiceStatus)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                  >
                    <option value="Pendiente">Pendiente de cobro</option>
                    <option value="Cobrada">Cobrada</option>
                    <option value="Borrador">Borrador</option>
                  </select>
                </div>
              )}
            </div>

            {/* Dates + Taxes */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              <div>
                <label htmlFor="inv-issue-date" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                  Fecha emisión
                </label>
                <input
                  id="inv-issue-date"
                  type="date"
                  disabled={isLocked}
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                  className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                />
              </div>

              <div>
                <label htmlFor="inv-due-date" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                  Vencimiento
                </label>
                <input
                  id="inv-due-date"
                  type="date"
                  disabled={isLocked}
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                />
              </div>

              {!(documentType === 'albaran' && !isValued) && (
                <>
                  <div>
                    <label htmlFor="inv-iva" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                      Tipo IVA
                    </label>
                    <select
                      id="inv-iva"
                      disabled={isLocked}
                      value={ivaRate}
                      onChange={(e) => setIvaRate(Number(e.target.value) as IvaRate)}
                      className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                    >
                      <option value={21}>21% General</option>
                      <option value={10}>10% Reducido (Arte)</option>
                      <option value={4}>4% Superreducido</option>
                      <option value={0}>0% Exento</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="inv-irpf" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                      Retención IRPF
                    </label>
                    <select
                      id="inv-irpf"
                      disabled={isLocked}
                      value={irpfRate}
                      onChange={(e) => setIrpfRate(Number(e.target.value) as IrpfRate)}
                      className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                    >
                      <option value={15}>15% IRPF</option>
                      <option value={7}>7% IRPF</option>
                      <option value={0}>0% Sin ret.</option>
                    </select>
                  </div>
                </>
              )}
            </div>

            {/* Line Items */}
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-[13px] font-semibold text-[#1D1D1F]">
                  Líneas del documento
                </span>
                {!isLocked && (
                  <button
                    type="button"
                    onClick={handleAddLine}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[13px] font-medium text-[#0071E3] transition-colors hover:bg-[#0071E3]/[0.08]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Añadir línea
                  </button>
                )}
              </div>

              {documentType === 'albaran' && !isValued ? (
                <div className="hidden sm:grid sm:grid-cols-12 gap-2.5 px-2.5 pb-1.5 text-[11px] font-medium text-[#86868B]">
                  <span className="col-span-9">Concepto / Mercancía entregada</span>
                  <span className="col-span-2 text-right">Cantidad</span>
                  <span className="col-span-1 text-right"></span>
                </div>
              ) : (
                <div className="hidden sm:grid sm:grid-cols-12 gap-2.5 px-2.5 pb-1.5 text-[11px] font-medium text-[#86868B]">
                  <span className="col-span-6">Concepto</span>
                  <span className="col-span-2 text-right">Ud.</span>
                  <span className="col-span-2 text-right">Precio (€)</span>
                  <span className="col-span-2 text-right">Importe</span>
                </div>
              )}

              <div className="space-y-2.5">
                {lines.map((line, index) => {
                  const subtotal = (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0);
                  const lineQuery = line.description.trim().toLowerCase();
                  const filteredLineConcepts =
                    activeConceptLineId === line.id && !isLocked
                      ? conceptSuggestions
                          .filter(
                            (s) =>
                              !lineQuery ||
                              s.description.toLowerCase().includes(lineQuery)
                          )
                          .slice(0, 8)
                      : [];

                  if (documentType === 'albaran' && !isValued) {
                    return (
                      <div
                        key={line.id}
                        className="grid grid-cols-12 gap-2.5 items-center rounded-xl bg-[#F5F5F7]/75 p-2.5"
                      >
                        <div className="col-span-12 sm:col-span-9 relative">
                          <label htmlFor={`line-desc-${line.id}`} className="sr-only">
                            Descripción línea {index + 1}
                          </label>
                          <input
                            id={`line-desc-${line.id}`}
                            type="text"
                            disabled={isLocked}
                            value={line.description}
                            onFocus={() => setActiveConceptLineId(line.id)}
                            onBlur={() =>
                              setActiveConceptLineId((prev) => (prev === line.id ? null : prev))
                            }
                            onChange={(e) => handleUpdateLine(line.id, 'description', e.target.value)}
                            placeholder="Ej. Entrega de libros contables o depósito de obra"
                            className="w-full rounded-lg bg-white px-3 py-2 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent disabled:border-transparent"
                          />
                          {filteredLineConcepts.length > 0 && (
                            <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-xl bg-white shadow-[0_8px_24px_rgba(0,0,0,0.12)] border border-black/[0.06] py-1">
                              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#86868B] flex items-center gap-1">
                                <Sparkles className="h-3 w-3 text-[#0071E3]" />
                                <span>Conceptos previos</span>
                              </div>
                              {filteredLineConcepts.map((s) => (
                                <button
                                  key={s.description}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    handleApplyConceptSuggestion(line.id, s);
                                  }}
                                  className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] text-[#1D1D1F] hover:bg-[#F5F5F7] transition-colors"
                                >
                                  <span className="truncate">{s.description}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="col-span-9 sm:col-span-2">
                          <label htmlFor={`line-qty-${line.id}`} className="sr-only">
                            Cantidad línea {index + 1}
                          </label>
                          <input
                            id={`line-qty-${line.id}`}
                            type="number"
                            min={0.5}
                            step={0.5}
                            disabled={isLocked}
                            value={line.quantity}
                            onChange={(e) =>
                              handleUpdateLine(line.id, 'quantity', Math.max(0, Number(e.target.value)))
                            }
                            aria-label={`Cantidad línea ${index + 1}`}
                            className="w-full rounded-lg bg-white px-2.5 py-2 text-right text-[13px] tabular-nums text-[#1D1D1F] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent disabled:border-transparent"
                          />
                        </div>

                        <div className="col-span-3 sm:col-span-1 flex items-center justify-end">
                          {!isLocked && lines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveLine(line.id)}
                              aria-label={`Eliminar línea ${index + 1}`}
                              className="rounded-lg p-1 text-[#86868B] hover:bg-[#FDECEC] hover:text-[#C92A2A]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={line.id}
                      className="grid grid-cols-12 gap-2.5 items-center rounded-xl bg-[#F5F5F7]/75 p-2.5"
                    >
                      <div className="col-span-12 sm:col-span-6 relative">
                        <label htmlFor={`line-desc-${line.id}`} className="sr-only">
                          Descripción línea {index + 1}
                        </label>
                        <input
                          id={`line-desc-${line.id}`}
                          type="text"
                          disabled={isLocked}
                          value={line.description}
                          onFocus={() => setActiveConceptLineId(line.id)}
                          onBlur={() =>
                            setActiveConceptLineId((prev) => (prev === line.id ? null : prev))
                          }
                          onChange={(e) => handleUpdateLine(line.id, 'description', e.target.value)}
                          placeholder="Ej. Gestión contable mensual o encargo artístico"
                          className="w-full rounded-lg bg-white px-3 py-2 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent disabled:border-transparent"
                        />
                        {filteredLineConcepts.length > 0 && (
                          <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-xl bg-white shadow-[0_8px_24px_rgba(0,0,0,0.12)] border border-black/[0.06] py-1">
                            <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#86868B] flex items-center gap-1">
                              <Sparkles className="h-3 w-3 text-[#0071E3]" />
                              <span>Conceptos previos</span>
                            </div>
                            {filteredLineConcepts.map((s) => (
                              <button
                                key={s.description}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  handleApplyConceptSuggestion(line.id, s);
                                }}
                                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] text-[#1D1D1F] hover:bg-[#F5F5F7] transition-colors"
                              >
                                <span className="truncate">{s.description}</span>
                                {s.unitPrice != null && (
                                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#6E6E73]">
                                    {formatCurrency(s.unitPrice)}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="col-span-4 sm:col-span-2">
                        <label htmlFor={`line-qty-${line.id}`} className="sr-only">
                          Cantidad línea {index + 1}
                        </label>
                        <input
                          id={`line-qty-${line.id}`}
                          type="number"
                          step={documentType === 'rectificativa' ? 1 : 0.5}
                          disabled={isLocked}
                          value={line.quantity}
                          onChange={(e) =>
                            handleUpdateLine(
                              line.id,
                              'quantity',
                              documentType === 'rectificativa'
                                ? Number(e.target.value)
                                : Math.max(0, Number(e.target.value))
                            )
                          }
                          aria-label={`Cantidad línea ${index + 1}`}
                          className="w-full rounded-lg bg-white px-2.5 py-2 text-right text-[13px] tabular-nums text-[#1D1D1F] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent disabled:border-transparent"
                        />
                      </div>

                      <div className="col-span-5 sm:col-span-2">
                        <label htmlFor={`line-price-${line.id}`} className="sr-only">
                          Precio unitario línea {index + 1}
                        </label>
                        <input
                          id={`line-price-${line.id}`}
                          type="number"
                          step={10}
                          disabled={isLocked}
                          value={line.unitPrice}
                          onChange={(e) =>
                            handleUpdateLine(
                              line.id,
                              'unitPrice',
                              documentType === 'rectificativa'
                                ? Number(e.target.value)
                                : Math.max(0, Number(e.target.value))
                            )
                          }
                          aria-label={`Precio unitario línea ${index + 1}`}
                          className="w-full rounded-lg bg-white px-2.5 py-2 text-right text-[13px] tabular-nums text-[#1D1D1F] border border-black/[0.04] focus:border-[#0071E3] focus:outline-none disabled:bg-transparent disabled:border-transparent"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-2 flex items-center justify-end gap-1.5">
                        <span className="text-[13px] font-medium tabular-nums text-[#1D1D1F]">
                          {formatCurrency(subtotal)}
                        </span>
                        {!isLocked && lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveLine(line.id)}
                            aria-label={`Eliminar línea ${index + 1}`}
                            className="rounded-lg p-1 text-[#86868B] hover:bg-[#FDECEC] hover:text-[#C92A2A]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Payment Method (Optional, blank by default) & Editable Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
              <div className="sm:col-span-5 space-y-2.5">
                <div>
                  <label htmlFor="inv-payment-method" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                    Método de pago <span className="font-normal text-[#86868B]">(opcional)</span>
                  </label>
                  <input
                    id="inv-payment-method"
                    type="text"
                    list="inv-payment-method-options"
                    disabled={isLocked}
                    value={paymentMethod}
                    onChange={(e) => handlePaymentMethodChange(e.target.value)}
                    placeholder="Sin especificar (en blanco)"
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                  />
                  <datalist id="inv-payment-method-options">
                    {PAYMENT_METHOD_SUGGESTIONS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>

                {isDomiciliacionPayment(paymentMethod) && (
                  <div>
                    <label
                      htmlFor="inv-client-iban"
                      className="block text-[12px] font-medium text-[#1D1D1F] mb-1"
                    >
                      Número de cuenta bancaria (IBAN)
                    </label>
                    <input
                      id="inv-client-iban"
                      type="text"
                      disabled={isLocked}
                      value={clientIban}
                      onChange={(e) => setClientIban(e.target.value.toUpperCase())}
                      placeholder="ES00 0000 0000 00 0000000000"
                      className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2 font-mono text-[12px] text-[#1D1D1F] placeholder:text-[#86868B] border border-[#0071E3]/25 focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65"
                    />
                  </div>
                )}
              </div>
              <div className="sm:col-span-7">
                <label htmlFor="inv-notes" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                  Notas u observaciones <span className="font-normal text-[#86868B]">(opcional)</span>
                </label>
                <textarea
                  id="inv-notes"
                  rows={2}
                  disabled={isLocked}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Condiciones de pago, cuenta bancaria o aclaraciones…"
                  className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none disabled:opacity-65 resize-none"
                />
              </div>
            </div>

            {/* Real-time Totals Breakdown */}
            <div className="flex justify-end pt-2">
              {documentType === 'albaran' && !isValued ? (
                <div className="w-full sm:w-80 rounded-xl bg-[#F5F5F7] p-3 text-center text-[13px] text-[#6E6E73] border border-black/[0.03]">
                  Albarán sin valorar · Sin desglose de importes económicos
                </div>
              ) : (
                <div className="w-full sm:w-80 space-y-2 text-[14px]">
                  <div className="flex justify-between text-[#6E6E73]">
                    <span>Base imponible</span>
                    <span className="tabular-nums font-medium text-[#1D1D1F]">
                      {formatCurrency(totals.baseImponible)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#6E6E73]">
                    <span>IVA ({ivaRate}%)</span>
                    <span className="tabular-nums text-[#1D1D1F]">
                      + {formatCurrency(totals.ivaAmount)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#6E6E73]">
                    <span>Retención IRPF ({irpfRate}%)</span>
                    <span className="tabular-nums text-[#1D1D1F]">
                      − {formatCurrency(totals.irpfAmount)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-3 border-t border-black/[0.06] text-[16px] font-semibold text-[#1D1D1F]">
                    <span>Total {documentType === 'proforma' ? 'proforma' : documentType === 'albaran' ? 'albarán' : 'factura'}</span>
                    <span className="tabular-nums" data-testid="invoice-editor-total">
                      {formatCurrency(totals.total)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Status / VeriFactu Preview */}
          <div className="lg:col-span-4 bg-[#F5F5F7] p-6 flex flex-col justify-between border-t lg:border-t-0 lg:border-l border-black/[0.05]">
            {documentType === 'normal' || documentType === 'rectificativa' ? (
              <div className="space-y-5">
                <div>
                  <p className="text-[12px] font-medium text-[#6E6E73]">
                    {documentType === 'rectificativa' ? 'Estado Fiscal Rectificativa' : 'Estado VeriFactu (AEAT)'}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    {isLocked ? (
                      <>
                        <ShieldCheck className="h-5 w-5 text-[#0071E3]" aria-hidden="true" />
                        <span className="text-[15px] font-semibold text-[#1D1D1F]">
                          Emitida y sellada
                        </span>
                      </>
                    ) : !veriFactuEnabled ? (
                      <>
                        <FileEdit className="h-5 w-5 text-[#0071E3]" aria-hidden="true" />
                        <span className="text-[15px] font-semibold text-[#1D1D1F]">
                          Edición libre (VeriFactu en pausa)
                        </span>
                      </>
                    ) : (
                      <>
                        <FileEdit className="h-5 w-5 text-[#6E6E73]" aria-hidden="true" />
                        <span className="text-[15px] font-semibold text-[#1D1D1F]">
                          Borrador editable
                        </span>
                      </>
                    )}
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#6E6E73]">
                    {isLocked
                      ? 'Registro encadenado inmutable listo para verificación tributaria mediante código QR.'
                      : !veriFactuEnabled
                      ? 'Modo VeriFactu desactivado en Ajustes. Puedes editar número, fechas, importes y estado libremente con sincronización contable inmediata.'
                      : 'Al emitir, SelfSME generará la huella encadenada SHA-256, bloqueará la factura y creará el asiento contable.'}
                  </p>
                </div>

                {/* VeriFactu Badge Card or On-Hold / Pending Placeholder */}
                {veriFactuEnabled && isLocked && invoice?.veriFactuHash ? (
                  <VerifactuBadgeCard
                    invoiceNumber={invoice.number}
                    hash={invoice.veriFactuHash}
                    prevHash={invoice.verifactuPrevHash}
                    timestamp={invoice.veriFactuTimestamp}
                    qrUrl={invoice.verifactuQrUrl}
                  />
                ) : !veriFactuEnabled ? (
                  <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col items-center text-center">
                    <div className="py-4 px-2 flex flex-col items-center">
                      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#0071E3]/[0.08] text-[#0071E3]">
                        <FileEdit className="h-7 w-7" aria-hidden="true" />
                      </div>
                      <p className="mt-3 text-[13px] font-semibold text-[#1D1D1F]">
                        VeriFactu en pausa (On-Hold)
                      </p>
                      <p className="mt-1 text-[12px] text-[#6E6E73] leading-relaxed">
                        Sin bloqueo criptográfico ni código QR en PDF. Actívalo en Ajustes cuando desees habilitar el sellado AEAT.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col items-center text-center">
                    <div className="py-5 px-2 flex flex-col items-center">
                      <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-[#F5F5F7] text-[#86868B]">
                        <Lock className="h-7 w-7 opacity-60" aria-hidden="true" />
                      </div>
                      <p className="mt-3 text-[13px] font-medium text-[#1D1D1F]">
                        Código QR pendiente de emisión
                      </p>
                      <p className="mt-1 text-[12px] text-[#6E6E73] leading-relaxed">
                        Se generará automáticamente al pulsar «Emitir y bloquear».
                      </p>
                    </div>
                  </div>
                )}

                {/* Summary metadata */}
                <div className="space-y-2 text-[12px] text-[#6E6E73]">
                  <div className="flex justify-between">
                    <span>Número de factura</span>
                    <span className="font-mono font-medium text-[#1D1D1F]">
                      {customInvoiceNumber.trim() || invoiceNumberInfo.number}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Asiento automático PGC</span>
                    <span className="font-medium text-[#1D1D1F]">
                      {activity === 'Contabilidad Comunidades' ? '430 → 705 / 477' : '430 → 705 / 477'}
                    </span>
                  </div>
                </div>
              </div>
            ) : documentType === 'proforma' ? (
              <div className="space-y-5">
                <div>
                  <p className="text-[12px] font-medium text-[#6E6E73]">Régimen documental</p>
                  <div className="mt-2 flex items-center gap-2">
                    <FileText className="h-5 w-5 text-[#0071E3]" aria-hidden="true" />
                    <span className="text-[15px] font-semibold text-[#1D1D1F]">
                      Factura Proforma
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#6E6E73]">
                    Documento informativo de cortesía sin trascendencia contable ni tributaria ante la AEAT. No incluye sello VeriFactu.
                  </p>
                </div>

                {/* Info preview card */}
                <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col items-center text-center">
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#0071E3]/[0.08] text-[#0071E3]">
                    <FileText className="h-7 w-7" aria-hidden="true" />
                  </div>
                  <p className="mt-3 text-[13px] font-semibold text-[#1D1D1F]">
                    Sin validez fiscal · Sin VeriFactu
                  </p>
                  <p className="mt-1 text-[12px] text-[#6E6E73] leading-relaxed">
                    Al ser aceptada por el cliente, pulsa «Convertir a Factura» para generar la factura ordinaria y sellarla.
                  </p>
                </div>

                {/* Summary metadata */}
                <div className="space-y-2 text-[12px] text-[#6E6E73]">
                  <div className="flex justify-between">
                    <span>Serie documental</span>
                    <span className="font-mono font-medium text-[#1D1D1F]">
                      {invoiceNumberInfo.number}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Efecto contable</span>
                    <span className="font-medium text-[#86868B]">
                      No genera asiento
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                <div>
                  <p className="text-[12px] font-medium text-[#6E6E73]">Régimen documental</p>
                  <div className="mt-2 flex items-center gap-2">
                    <FileText className="h-5 w-5 text-[#B25E09]" aria-hidden="true" />
                    <span className="text-[15px] font-semibold text-[#1D1D1F]">
                      Albarán de entrega
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#6E6E73]">
                    Justificante de entrega de material o prestación de servicios. No devenga IVA ni impuestos hasta su facturación.
                  </p>
                </div>

                {/* Info preview card */}
                <div className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col items-center text-center">
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#FFF4E5] text-[#B25E09]">
                    <FileText className="h-7 w-7" aria-hidden="true" />
                  </div>
                  <p className="mt-3 text-[13px] font-semibold text-[#1D1D1F]">
                    {isValued ? 'Albarán Valorado' : 'Albarán Sin Valorar'}
                  </p>
                  <p className="mt-1 text-[12px] text-[#6E6E73] leading-relaxed">
                    {!isValued
                      ? 'Los importes económicos están ocultos para uso exclusivo de expedición o depósito físico.'
                      : 'Incluye importes orientativos sin registro en VeriFactu hasta su facturación.'}
                  </p>
                </div>

                {/* Summary metadata */}
                <div className="space-y-2 text-[12px] text-[#6E6E73]">
                  <div className="flex justify-between">
                    <span>Serie de expedición</span>
                    <span className="font-mono font-medium text-[#1D1D1F]">
                      {invoiceNumberInfo.number}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Efecto contable</span>
                    <span className="font-medium text-[#86868B]">
                      Pendiente de facturación
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Action buttons inside sidebar or footer */}
            <div className="mt-6 pt-4 border-t border-black/[0.06] space-y-2.5">
              {documentType === 'normal' || documentType === 'rectificativa' ? (
                isLocked ? (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={handlePreviewPdf}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                      >
                        {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4 text-[#0071E3]" />}
                        Previsualizar PDF
                      </button>
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={handleDownloadPdf}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-[#0071E3] px-3 py-2.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
                      >
                        {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                        Descargar PDF
                      </button>
                    </div>
                    {invoice?.status === 'Pendiente' && (
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={() => setShowPaymentDateModal(true)}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                      >
                        {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4 text-[#1D7A3F]" />}
                        Marcar como cobrada
                      </button>
                    )}
                    {documentType === 'normal' && onEmitRectificativa && invoice && (
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={() => {
                          onEmitRectificativa(invoice);
                          onClose();
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.06] px-4 py-2.5 text-[14px] font-medium text-[#D32F2F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-[#FFF0F0] disabled:opacity-50"
                      >
                        <FileEdit className="h-4 w-4" />
                        Emitir factura rectificativa
                      </button>
                    )}
                    {invoice && onDuplicateInvoice && (
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={() => {
                          onDuplicateInvoice(invoice);
                          onClose();
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                      >
                        <Copy className="h-4 w-4 text-[#0071E3]" />
                        Duplicar factura
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={onClose}
                      className="w-full rounded-xl bg-white px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03]"
                    >
                      Cerrar vista previa
                    </button>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={handlePreviewPdf}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                      >
                        {isGeneratingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5 text-[#0071E3]" />}
                        Previsualizar PDF
                      </button>
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={handleDownloadPdf}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3 py-2 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                      >
                        {isGeneratingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5 text-[#0071E3]" />}
                        Descargar PDF
                      </button>
                    </div>
                    {!isNew && invoice?.status === 'Pendiente' && (
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={() => setShowPaymentDateModal(true)}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#E8F8EE] border border-[#1D7A3F]/20 px-4 py-2.5 text-[14px] font-semibold text-[#1D7A3F] shadow-[0_1px_2px_rgba(29,122,63,0.1)] transition-colors hover:bg-[#D5F3E0] disabled:opacity-50"
                      >
                        {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4 text-[#1D7A3F]" />}
                        Marcar como cobrada
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={!isNew && !veriFactuEnabled ? handleSaveDraft : handleEmitInvoice}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : veriFactuEnabled ? (
                        <Lock className="h-4 w-4" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                      {veriFactuEnabled
                        ? 'Emitir y bloquear (VeriFactu)'
                        : !isNew
                        ? 'Guardar cambios'
                        : 'Emitir factura'}
                    </button>
                    {(isNew || veriFactuEnabled) && (
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={handleSaveDraft}
                        className="w-full rounded-xl bg-white px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.04] disabled:opacity-50"
                      >
                        Guardar como borrador
                      </button>
                    )}
                    {!isNew && documentType === 'normal' && onEmitRectificativa && invoice && (
                      <button
                        type="button"
                        disabled={isSubmitting || isGeneratingPdf}
                        onClick={() => {
                          onEmitRectificativa(invoice);
                          onClose();
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.06] px-4 py-2.5 text-[14px] font-medium text-[#D32F2F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-[#FFF0F0] disabled:opacity-50"
                      >
                        <FileEdit className="h-4 w-4" />
                        Crear Rectificativa
                      </button>
                    )}
                    {invoice && onDuplicateInvoice && (
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          onDuplicateInvoice(invoice);
                          onClose();
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.04] disabled:opacity-50"
                      >
                        <Copy className="h-4 w-4 text-[#0071E3]" />
                        Duplicar factura
                      </button>
                    )}
                    {!isNew && invoice && onDeleteDocument && (
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={async () => {
                          const confirmed = window.confirm(
                            `¿Estás seguro de eliminar la factura ${invoice.number} (${invoice.clientName}) por importe de ${formatCurrency(totals.total)}?\n\nSe actualizarán automáticamente Contabilidad, Libros e Impuestos.`
                          );
                          if (!confirmed) return;
                          try {
                            setIsSubmitting(true);
                            setErrorMsg('');
                            await onDeleteDocument(invoice);
                            onClose();
                          } catch (err: any) {
                            setErrorMsg(err?.message || 'Error al eliminar la factura.');
                          } finally {
                            setIsSubmitting(false);
                          }
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13px] font-medium text-[#C92A2A] hover:bg-[#FDECEC] transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Eliminar factura
                      </button>
                    )}
                  </>
                )
              ) : documentType === 'proforma' ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isSubmitting || isGeneratingPdf}
                      onClick={handlePreviewPdf}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                    >
                      {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4 text-[#0071E3]" />}
                      Previsualizar PDF
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || isGeneratingPdf}
                      onClick={handleDownloadPdf}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-[#0071E3] px-3 py-2.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
                    >
                      {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      Descargar PDF
                    </button>
                  </div>
                  {invoice && invoice.status !== 'Convertida' && onConvertToInvoice && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={async () => {
                        try {
                          setIsSubmitting(true);
                          setErrorMsg('');
                          await onConvertToInvoice(invoice);
                          onClose();
                        } catch (err: any) {
                          setErrorMsg(err.message || 'Error al convertir la proforma.');
                        } finally {
                          setIsSubmitting(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#0071E3] shadow-[0_1px_2px_rgba(0,113,227,0.1)] transition-colors hover:bg-[#0071E3]/[0.06] disabled:opacity-50"
                    >
                      {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                      Convertir a Factura
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleSaveDraft}
                    className="w-full rounded-xl bg-white px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.04] disabled:opacity-50"
                  >
                    {isNew ? 'Guardar Proforma' : 'Guardar cambios'}
                  </button>
                  {invoice && onDeleteDocument && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={async () => {
                        if (window.confirm('¿Estás seguro de eliminar esta proforma?')) {
                          try {
                            setIsSubmitting(true);
                            setErrorMsg('');
                            await onDeleteDocument(invoice);
                            onClose();
                          } catch (err: any) {
                            setErrorMsg(err.message || 'Error al eliminar la proforma.');
                          } finally {
                            setIsSubmitting(false);
                          }
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13px] font-medium text-[#C92A2A] hover:bg-[#FDECEC] transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Eliminar proforma
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isSubmitting || isGeneratingPdf}
                      onClick={handlePreviewPdf}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-black/[0.08] px-3 py-2.5 text-[13px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.03] disabled:opacity-50"
                    >
                      {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4 text-[#0071E3]" />}
                      Previsualizar PDF
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting || isGeneratingPdf}
                      onClick={handleDownloadPdf}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-[#0071E3] px-3 py-2.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
                    >
                      {isGeneratingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      Descargar PDF
                    </button>
                  </div>
                  {invoice && invoice.status !== 'Facturado' && onConvertToInvoice && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={async () => {
                        try {
                          setIsSubmitting(true);
                          setErrorMsg('');
                          await onConvertToInvoice(invoice);
                          onClose();
                        } catch (err: any) {
                          setErrorMsg(err.message || 'Error al facturar el albarán.');
                        } finally {
                          setIsSubmitting(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#0071E3] shadow-[0_1px_2px_rgba(0,113,227,0.1)] transition-colors hover:bg-[#0077ED]/[0.06] disabled:opacity-50"
                    >
                      {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                      Facturar albarán
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleSaveDraft}
                    className="w-full rounded-xl bg-white px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.04] disabled:opacity-50"
                  >
                    {isNew ? 'Guardar Albarán' : 'Guardar cambios'}
                  </button>
                  {invoice && onDeleteDocument && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={async () => {
                        if (window.confirm('¿Estás seguro de eliminar este albarán?')) {
                          try {
                            setIsSubmitting(true);
                            setErrorMsg('');
                            await onDeleteDocument(invoice);
                            onClose();
                          } catch (err: any) {
                            setErrorMsg(err.message || 'Error al eliminar el albarán.');
                          } finally {
                            setIsSubmitting(false);
                          }
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13px] font-medium text-[#C92A2A] hover:bg-[#FDECEC] transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Eliminar albarán
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* PDF Preview Overlay Modal (z-[60]) */}
      {pdfPreviewUrl && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Vista previa de PDF"
        >
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setPdfPreviewUrl(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 flex h-[92vh] w-full max-w-[1000px] flex-col overflow-hidden rounded-2xl bg-white shadow-[0_24px_64px_rgba(0,0,0,0.28)]">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-black/[0.06] bg-white">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className="h-4 w-4 text-[#0071E3] shrink-0" aria-hidden="true" />
                <span className="text-[14px] font-semibold text-[#1D1D1F] truncate">
                  Vista previa · {pdfPreviewFileName || 'Documento.pdf'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isGeneratingPdf}
                  onClick={handleDownloadPdf}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-1.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Descargar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPdfPreviewUrl(null)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5F5F7] px-3.5 py-1.5 text-[13px] font-medium text-[#1D1D1F] transition-colors hover:bg-black/[0.08]"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Cerrar vista previa</span>
                </button>
              </div>
            </div>
            <div className="flex-1 bg-[#F5F5F7]">
              <iframe
                src={pdfPreviewUrl}
                title="Vista previa PDF de la factura"
                className="h-full w-full border-0"
              />
            </div>
          </div>
        </div>
      )}

      {invoice && (
        <PaymentDateModal
          isOpen={showPaymentDateModal}
          mode="cobro"
          documentNumber={invoice.number}
          counterpartyName={clientNameInput || invoice.clientName}
          counterpartyAccountCode={selectedClient?.accountCode}
          amount={totals.total}
          initialPaymentMethod={paymentMethod || invoice.paymentMethod}
          onClose={() => setShowPaymentDateModal(false)}
          onConfirm={async (paidDate, selectedMethod) => {
            try {
              setIsSubmitting(true);
              setErrorMsg('');
              await onMarkPaid(invoice.id, paidDate, selectedMethod);
              setShowPaymentDateModal(false);
              onClose();
            } catch (err: any) {
              setErrorMsg(err.message || 'Error al registrar el cobro.');
              throw err;
            } finally {
              setIsSubmitting(false);
            }
          }}
        />
      )}
    </div>
  );
}
