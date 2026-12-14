import { useEffect, useMemo, useState } from 'react';
import {
  X,
  UploadCloud,
  FileCheck2,
  Loader2,
  CheckCircle2,
  Trash2,
  FileText,
  ExternalLink,
  Percent,
  FileUp,
  Sparkles,
  AlertTriangle,
  RefreshCw,
  Plus,
  Search,
} from 'lucide-react';
import type {
  ActivityType,
  Contact,
  IrpfRate,
  IvaRate,
  IssuedInvoice,
  ManualJournalEntry,
  OcrSampleInvoice,
  ReceivedInvoice,
  ReceivedInvoiceStatus,
} from '../types';
import type { BusinessActivity } from '../types/database';
import { OCR_SAMPLE_INVOICES } from '../data/mockData';
import { formatCurrency, formatDateES, round2 } from '../utils/finance';
import {
  PGC_EXPENSE_ACCOUNTS,
  calculateDeductibleAmounts,
} from '../services/receivedInvoiceMappers';
import { getExpenseDocumentSignedUrl } from '../services/receivedInvoicesService';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  parseExpenseDocument,
  validateExtractedAmounts,
  matchSupplierByTaxId,
  type ExtractedExpenseLine,
} from '../services/invoiceOcrService';
import {
  findCrossDuplicateJournalForReceived,
  findDuplicateReceivedInvoice,
  type CrossJournalDuplicateMatch,
  type DuplicateReceivedInvoiceResult,
} from '../utils/duplicateDetector';
import { generateNextSupplierAccountCode } from '../utils/pgcAccounting';
import { normalizeTaxId } from '../services/databaseErrors';
import {
  getMergedConceptSuggestions,
  saveConceptToHistory,
  type SavedConceptSuggestion,
} from '../utils/conceptHistory';
import { PAYMENT_METHOD_SUGGESTIONS, PaymentDateModal } from './PaymentDateModal';

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

interface AiExpenseModalProps {
  isOpen: boolean;
  expense?: ReceivedInvoice | null;
  suppliers: Contact[];
  allReceivedInvoices?: ReceivedInvoice[];
  allIssuedInvoices?: IssuedInvoice[];
  manualEntries?: ManualJournalEntry[];
  usedAccountCodes?: string[];
  activities?: BusinessActivity[];
  defaultActivity?: ActivityType;
  onClose: () => void;
  onSaveExpense: (expense: ReceivedInvoice, file?: File | null) => Promise<void>;
  onDeleteExpense?: (expense: ReceivedInvoice) => Promise<void>;
  onTogglePaymentStatus?: (
    expense: ReceivedInvoice,
    paidDate?: string,
    paymentMethod?: string
  ) => Promise<void>;
  onQuickCreateSupplier?: (contact: Contact) => Promise<Contact | void> | void;
}

export function AiExpenseModal({
  isOpen,
  expense,
  suppliers = [],
  allReceivedInvoices = [],
  allIssuedInvoices = [],
  manualEntries = [],
  usedAccountCodes = [],
  activities = [],
  defaultActivity = 'Actividad Principal',
  onClose,
  onSaveExpense,
  onDeleteExpense,
  onTogglePaymentStatus,
  onQuickCreateSupplier,
}: AiExpenseModalProps) {
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];
  const safeActivities = Array.isArray(activities) ? activities : [];
  const safeReceivedInvoices = Array.isArray(allReceivedInvoices) ? allReceivedInvoices : [];
  const safeIssuedInvoices = Array.isArray(allIssuedInvoices) ? allIssuedInvoices : [];
  const safeManualEntries = Array.isArray(manualEntries) ? manualEntries : [];
  const safeUsedAccountCodes = Array.isArray(usedAccountCodes) ? usedAccountCodes : [];
  const isEditing = Boolean(expense);

  const [step, setStep] = useState<'upload' | 'scanning' | 'review'>(() =>
    expense ? 'review' : 'upload'
  );
  const [selectedFileName, setSelectedFileName] = useState('');
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [hasAnalyzed, setHasAnalyzed] = useState(false);
  const [analysisWarnings, setAnalysisWarnings] = useState<string[]>([]);
  const [isLoadingSignedUrl, setIsLoadingSignedUrl] = useState(false);

  // Form fields
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierNif, setSupplierNif] = useState('');
  const [supplierAccountCode, setSupplierAccountCode] = useState('');
  const [isSupplierAccountCodeDirty, setIsSupplierAccountCodeDirty] = useState(false);
  const [supplierAddress, setSupplierAddress] = useState('');
  const [supplierPostalCode, setSupplierPostalCode] = useState('');
  const [supplierCity, setSupplierCity] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierIban, setSupplierIban] = useState('');
  const [showSupplierDetails, setShowSupplierDetails] = useState(false);
  const [extractedLines, setExtractedLines] = useState<ExtractedExpenseLine[]>([]);
  const [number, setNumber] = useState('');
  const [issueDate, setIssueDate] = useState(() => getTodayIsoDate());
  const [dueDate, setDueDate] = useState('');
  const [accountingDate, setAccountingDate] = useState(() => getTodayIsoDate());
  const [paymentMethod, setPaymentMethod] = useState('');
  const [activity, setActivity] = useState<ActivityType>(defaultActivity);
  const [conceptSuggestionsOpen, setConceptSuggestionsOpen] = useState(false);
  const [activityId, setActivityId] = useState<string | undefined>(undefined);
  const [concept, setConcept] = useState('');
  const [baseAmount, setBaseAmount] = useState<number>(0);
  const [ivaRate, setIvaRate] = useState<IvaRate>(21);
  const [irpfRate, setIrpfRate] = useState<IrpfRate>(0);
  const [pgcCode, setPgcCode] = useState('629');
  const [deductibleVatPct, setDeductibleVatPct] = useState<number>(100);
  const [deductibleExpensePct, setDeductibleExpensePct] = useState<number>(100);
  const [paymentStatus, setPaymentStatus] = useState<'pending' | 'paid' | 'overdue'>('pending');
  const [existingAttachmentPath, setExistingAttachmentPath] = useState<string | null>(null);
  const [existingAttachmentName, setExistingAttachmentName] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [showPaymentDateModal, setShowPaymentDateModal] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<{
    result?: DuplicateReceivedInvoiceResult;
    crossJournal?: CrossJournalDuplicateMatch;
    pendingInvoice: ReceivedInvoice;
  } | null>(null);

  // Quick supplier search & creation
  const [supplierSearch, setSupplierSearch] = useState('');
  const [showInlineNewSupplier, setShowInlineNewSupplier] = useState(false);
  const [newSupName, setNewSupName] = useState('');
  const [newSupNif, setNewSupNif] = useState('');
  const [newSupAccountCode, setNewSupAccountCode] = useState('');
  const [newSupEmail, setNewSupEmail] = useState('');
  const [isSavingQuickSupplier, setIsSavingQuickSupplier] = useState(false);

  // Rehydrate form when opening or changing expense
  useEffect(() => {
    if (!isOpen) return;

    setErrorMsg('');
    setInfoMsg('');
    setDuplicateWarning(null);
    setAttachedFile(null);
    setIsSubmitting(false);
    setIsAnalyzing(false);
    setHasAnalyzed(false);
    setAnalysisWarnings([]);
    setShowInlineNewSupplier(false);
    setShowPaymentDateModal(false);
    setSupplierSearch('');
    setConceptSuggestionsOpen(false);
    const today = getTodayIsoDate();

    if (expense) {
      // Editing existing expense
      const matched = safeSuppliers.find(
        (s) =>
          (expense.supplierId && s.id === expense.supplierId) ||
          (expense.supplierNif &&
            s.nif &&
            normalizeTaxId(s.nif) === normalizeTaxId(expense.supplierNif))
      );
      setStep('review');
      setSelectedSupplierId(expense.supplierId || matched?.id || '__custom__');
      setSupplierName(String(expense.supplierName ?? ''));
      setSupplierNif(String(expense.supplierNif ?? ''));
      setSupplierAccountCode(
        String(expense.supplierAccountCode || matched?.accountCode || '').trim()
      );
      setIsSupplierAccountCodeDirty(Boolean(expense.supplierAccountCode || matched?.accountCode));
      setSupplierAddress(
        String(expense.supplierAddress || expense.supplierSnapshot?.address || matched?.address || '')
      );
      setSupplierPostalCode(
        String(
          expense.supplierPostalCode || expense.supplierSnapshot?.postal_code || matched?.postalCode || ''
        )
      );
      setSupplierCity(
        String(expense.supplierCity || expense.supplierSnapshot?.city || matched?.city || '')
      );
      setSupplierEmail(
        String(expense.supplierEmail || expense.supplierSnapshot?.email || matched?.email || '')
      );
      setSupplierPhone(
        String(expense.supplierPhone || expense.supplierSnapshot?.phone || matched?.phone || '')
      );
      setSupplierIban(
        String(expense.supplierIban || expense.supplierSnapshot?.iban || matched?.iban || '')
      );
      setShowSupplierDetails(
        Boolean(
          expense.supplierAddress ||
            expense.supplierCity ||
            expense.supplierIban ||
            expense.supplierEmail ||
            expense.supplierPhone
        )
      );
      setExtractedLines(Array.isArray(expense.lines) ? expense.lines : []);
      setNumber(String(expense.number ?? ''));
      setIssueDate(expense.issueDate || today);
      setDueDate(expense.dueDate || '');
      setAccountingDate(expense.accountingDate || expense.issueDate || today);
      setPaymentMethod(String(expense.paymentMethod ?? '').trim());
      setActivity(expense.activity || defaultActivity);
      setActivityId(expense.activityId);
      setConcept(String(expense.concept ?? ''));
      setBaseAmount(Number(expense.baseAmount) || 0);
      setIvaRate((Number(expense.ivaRate ?? 21) as IvaRate));
      setIrpfRate((Number(expense.irpfRetainedRate ?? 0) as IrpfRate));
      setPgcCode(expense.pgcAccountCode || '629');
      setDeductibleVatPct(expense.deductibleVatPct ?? 100);
      setDeductibleExpensePct(expense.deductibleExpensePct ?? 100);
      setPaymentStatus(expense.paymentStatus || (expense.status === 'Contabilizada' ? 'paid' : 'pending'));
      setExistingAttachmentPath(expense.attachmentPath || null);
      setExistingAttachmentName(expense.attachmentName || null);
      setSelectedFileName(expense.attachmentName || '');
    } else {
      // New expense
      setStep('upload');
      setSelectedSupplierId('');
      setSupplierName('');
      setSupplierNif('');
      setSupplierAccountCode('');
      setIsSupplierAccountCodeDirty(false);
      setSupplierAddress('');
      setSupplierPostalCode('');
      setSupplierCity('');
      setSupplierEmail('');
      setSupplierPhone('');
      setSupplierIban('');
      setShowSupplierDetails(false);
      setExtractedLines([]);
      setNumber('');
      setIssueDate(today);
      setDueDate('');
      setAccountingDate(today);
      setPaymentMethod('');
      setActivity(defaultActivity);
      const matchedAct = safeActivities.find((a) => a.name === defaultActivity) || safeActivities[0];
      setActivityId(matchedAct?.id);
      setConcept('');
      setBaseAmount(0);
      setIvaRate(21);
      setIrpfRate(0);
      setPgcCode('629');
      setDeductibleVatPct(100);
      setDeductibleExpensePct(100);
      setPaymentStatus('pending');
      setExistingAttachmentPath(null);
      setExistingAttachmentName(null);
      setSelectedFileName('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, expense, defaultActivity]);

  // IMPORTANT: All hooks MUST execute unconditionally before any early return
  const filteredSuppliers = useMemo(() => {
    const q = supplierSearch.trim().toLowerCase();
    if (!q) return safeSuppliers;
    return safeSuppliers.filter(
      (s) =>
        String(s.name ?? '').toLowerCase().includes(q) ||
        String(s.nif ?? '').toLowerCase().includes(q) ||
        String(s.accountCode ?? '').toLowerCase().includes(q)
    );
  }, [safeSuppliers, supplierSearch]);

  const matchedSupplier = useMemo(() => {
    if (selectedSupplierId && selectedSupplierId !== '__custom__') {
      const byId = safeSuppliers.find((s) => s.id === selectedSupplierId);
      if (byId) return byId;
    }
    const normNif = normalizeTaxId(supplierNif);
    const normName = supplierName.trim().toLowerCase();
    return safeSuppliers.find(
      (s) =>
        (normNif && normalizeTaxId(s.nif || '') === normNif) ||
        (!normNif && normName && String(s.name ?? '').trim().toLowerCase() === normName)
    );
  }, [safeSuppliers, selectedSupplierId, supplierNif, supplierName]);

  const suggestedSupplierAccountCode = useMemo(() => {
    if (matchedSupplier?.accountCode?.trim()) {
      return matchedSupplier.accountCode.trim();
    }
    return generateNextSupplierAccountCode(safeSuppliers, pgcCode, safeUsedAccountCodes);
  }, [matchedSupplier, safeSuppliers, pgcCode, safeUsedAccountCodes]);

  // Keep editable supplierAccountCode pre-filled with the next free correlative unless user manually edited it
  useEffect(() => {
    if (!isOpen || isSupplierAccountCodeDirty) return;
    setSupplierAccountCode(suggestedSupplierAccountCode);
  }, [isOpen, isSupplierAccountCodeDirty, suggestedSupplierAccountCode]);

  const projectedSupplierAccountCode =
    supplierAccountCode.trim() || suggestedSupplierAccountCode;

  const conceptSuggestions = useMemo<SavedConceptSuggestion[]>(
    () => getMergedConceptSuggestions(safeIssuedInvoices, safeReceivedInvoices),
    [safeIssuedInvoices, safeReceivedInvoices, isOpen]
  );

  const filteredExpenseConcepts = useMemo(() => {
    const q = concept.trim().toLowerCase();
    return conceptSuggestions
      .filter((s) => !q || s.description.toLowerCase().includes(q))
      .slice(0, 8);
  }, [conceptSuggestions, concept]);

  const isAutoCreatedSupplier = Boolean(supplierName.trim()) && !matchedSupplier;

  if (!isOpen) return null;

  // Supplier selection pre-fills
  const handleSupplierSelect = (supId: string) => {
    setSelectedSupplierId(supId);
    if (!supId || supId === '__custom__') {
      setIsSupplierAccountCodeDirty(false);
      return;
    }
    const sup = safeSuppliers.find((s) => s.id === supId);
    if (sup) {
      setSupplierName(String(sup.name ?? ''));
      setSupplierNif(String(sup.nif ?? ''));
      if (sup.accountCode?.trim()) {
        setSupplierAccountCode(sup.accountCode.trim());
        setIsSupplierAccountCodeDirty(true);
      } else {
        setIsSupplierAccountCodeDirty(false);
      }
      if (sup.address) setSupplierAddress(sup.address);
      if (sup.postalCode) setSupplierPostalCode(sup.postalCode);
      if (sup.city) setSupplierCity(sup.city);
      if (sup.email) setSupplierEmail(sup.email);
      if (sup.phone) setSupplierPhone(sup.phone);
      if (sup.iban) setSupplierIban(sup.iban);
      if (sup.defaultIva === 21 || sup.defaultIva === 10 || sup.defaultIva === 4 || sup.defaultIva === 0) {
        setIvaRate(sup.defaultIva as IvaRate);
      }
      if (sup.defaultIrpf === 15 || sup.defaultIrpf === 7 || sup.defaultIrpf === 0) {
        setIrpfRate(sup.defaultIrpf as IrpfRate);
      }
      if (sup.activity) {
        setActivity(sup.activity);
        const act = safeActivities.find((a) => a.name === sup.activity);
        if (act) setActivityId(act.id);
      }
    }
  };

  const handleActivitySelect = (actName: string) => {
    setActivity(actName as ActivityType);
    const act = safeActivities.find((a) => a.name === actName);
    setActivityId(act?.id);
  };

  /**
   * Real AI extraction using Supabase Edge Function parse-expense-document (or mock fallback).
   */
  const handleAnalyzeDocument = async (fileToAnalyze: File) => {
    try {
      setIsAnalyzing(true);
      setErrorMsg('');
      setInfoMsg('');
      setAnalysisWarnings([]);
      setStep('scanning');

      if (isSupabaseConfigured) {
        // Real extraction via Supabase Edge Function (Gemini Flash on server)
        const extracted = await parseExpenseDocument(fileToAnalyze);
        const validation = validateExtractedAmounts(extracted);
        setAnalysisWarnings(validation.warnings);

        // Try matching supplier by extracted tax ID
        const matched = matchSupplierByTaxId(extracted.supplier_tax_id, safeSuppliers);
        if (matched) {
          setSelectedSupplierId(matched.id);
          setSupplierName(matched.name);
          setSupplierNif(matched.nif);
          if (matched.accountCode?.trim()) {
            setSupplierAccountCode(matched.accountCode.trim());
            setIsSupplierAccountCodeDirty(true);
          } else {
            setIsSupplierAccountCodeDirty(false);
          }
          if (matched.activity) {
            setActivity(matched.activity);
            const act = safeActivities.find((a) => a.name === matched.activity);
            if (act) setActivityId(act.id);
          }
        } else {
          setSelectedSupplierId('__custom__');
          setSupplierName(extracted.supplier_name || '');
          setSupplierNif(extracted.supplier_tax_id || '');
          setIsSupplierAccountCodeDirty(false);
        }

        // Load all extracted supplier metadata & extended invoice fields
        const nextAddr = extracted.supplier_address || matched?.address || '';
        const nextCp = extracted.supplier_postal_code || matched?.postalCode || '';
        const nextCity = extracted.supplier_city || matched?.city || '';
        const nextEmail = extracted.supplier_email || matched?.email || '';
        const nextPhone = extracted.supplier_phone || matched?.phone || '';
        const nextIban = extracted.supplier_iban || matched?.iban || '';
        setSupplierAddress(nextAddr);
        setSupplierPostalCode(nextCp);
        setSupplierCity(nextCity);
        setSupplierEmail(nextEmail);
        setSupplierPhone(nextPhone);
        setSupplierIban(nextIban);
        if (nextAddr || nextCp || nextCity || nextEmail || nextPhone || nextIban) {
          setShowSupplierDetails(true);
        }

        setNumber(extracted.supplier_invoice_number || '');
        if (extracted.issue_date) {
          setIssueDate(extracted.issue_date);
          setAccountingDate(extracted.issue_date);
        }
        setDueDate(extracted.due_date || '');
        // Payment method strictly blank unless explicitly extracted from document
        setPaymentMethod(extracted.payment_method || '');
        setExtractedLines(Array.isArray(extracted.lines) ? extracted.lines : []);

        setBaseAmount(extracted.tax_base);
        if (
          extracted.vat_rate === 21 ||
          extracted.vat_rate === 10 ||
          extracted.vat_rate === 4 ||
          extracted.vat_rate === 0
        ) {
          setIvaRate(extracted.vat_rate as IvaRate);
        }
        if (
          extracted.irpf_rate === 15 ||
          extracted.irpf_rate === 7 ||
          extracted.irpf_rate === 0
        ) {
          setIrpfRate(extracted.irpf_rate as IrpfRate);
        }
        if (
          extracted.suggested_pgc_category &&
          PGC_EXPENSE_ACCOUNTS[extracted.suggested_pgc_category]
        ) {
          setPgcCode(extracted.suggested_pgc_category);
        }
        if (extracted.description) {
          setConcept(extracted.description);
        }

        setHasAnalyzed(true);
        setInfoMsg('Datos fiscales y de proveedor extraídos con IA. Revisa y confirma antes de guardar.');
      } else {
        // In-memory demo simulation
        const sample = OCR_SAMPLE_INVOICES[0];
        setSupplierName(sample.supplierName);
        setSupplierNif(sample.supplierNif);
        setNumber(sample.number);
        setIssueDate(sample.issueDate);
        setAccountingDate(sample.issueDate);
        setDueDate('');
        setPaymentMethod('');
        setActivity(sample.activity);
        setConcept(sample.concept);
        setBaseAmount(sample.baseAmount);
        setIvaRate(sample.ivaRate);
        setIrpfRate(sample.irpfRetainedRate);
        setPgcCode(sample.pgcAccountCode);
        setHasAnalyzed(true);
        setInfoMsg('Simulación de lectura completada. Revisa los datos.');
      }

      setStep('review');
    } catch (err: any) {
      console.error('Error during AI expense extraction:', err);
      setErrorMsg(err.message || 'Error al extraer los datos de la factura con IA.');
      setStep('review');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const triggerSimulatedExtraction = (sample: OcrSampleInvoice) => {
    setSelectedFileName(sample.fileName);
    setAttachedFile(null);
    setStep('scanning');
    setErrorMsg('');
    setInfoMsg('');

    window.setTimeout(() => {
      setSupplierName(sample.supplierName);
      setSupplierNif(sample.supplierNif);
      setNumber(sample.number);
      setIssueDate(sample.issueDate);
      setAccountingDate(sample.issueDate);
      setDueDate('');
      setPaymentMethod('');
      setActivity(sample.activity);
      const act = safeActivities.find((a) => a.name === sample.activity);
      if (act) setActivityId(act.id);
      setConcept(sample.concept);
      setBaseAmount(sample.baseAmount);
      setIvaRate(sample.ivaRate);
      setIrpfRate(sample.irpfRetainedRate);
      setPgcCode(sample.pgcAccountCode);
      setDeductibleVatPct(100);
      setDeductibleExpensePct(100);
      setHasAnalyzed(true);
      setStep('review');
    }, 520);
  };

  const handleFileDropOrSelect = (file: File) => {
    setSelectedFileName(file.name);
    setAttachedFile(file);
    handleAnalyzeDocument(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileDropOrSelect(e.dataTransfer.files[0]);
    } else {
      triggerSimulatedExtraction(OCR_SAMPLE_INVOICES[0]);
    }
  };

  const handleOpenExistingAttachment = async () => {
    if (!existingAttachmentPath) return;
    try {
      setIsLoadingSignedUrl(true);
      const url = await getExpenseDocumentSignedUrl(existingAttachmentPath, 3600);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al obtener el documento adjunto.');
    } finally {
      setIsLoadingSignedUrl(false);
    }
  };

  // Calculations in real time
  const cleanBase = round2(Number(baseAmount) || 0);
  const ivaAmount = round2(cleanBase * (ivaRate / 100));
  const irpfAmount = round2(cleanBase * (irpfRate / 100));
  const totalAmount = round2(cleanBase + ivaAmount - irpfAmount);

  const { deductibleExpense, deductibleVat } = calculateDeductibleAmounts(
    cleanBase,
    ivaAmount,
    deductibleExpensePct,
    deductibleVatPct
  );

  const pgcName = PGC_EXPENSE_ACCOUNTS[pgcCode] || 'Otros servicios';

  const handleConfirmSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplierName.trim() || !supplierNif.trim() || !number.trim() || cleanBase <= 0) {
      setErrorMsg('Revisa que proveedor, NIF, número de factura y base imponible (> 0 €) sean correctos.');
      return;
    }

    const normInputNif = normalizeTaxId(supplierNif);
    const matchingSupplier =
      matchedSupplier ||
      safeSuppliers.find(
        (s) =>
          (normInputNif && normalizeTaxId(s.nif || '') === normInputNif) ||
          String(s.name ?? '').trim().toLowerCase() === supplierName.trim().toLowerCase()
      );

    const targetSupplierId =
      selectedSupplierId && selectedSupplierId !== '__custom__'
        ? selectedSupplierId
        : matchingSupplier
        ? matchingSupplier.id
        : undefined;

    const invoiceStatus: ReceivedInvoiceStatus =
      paymentStatus === 'paid' ? 'Contabilizada' : 'Pendiente';

    const cleanSubaccount = supplierAccountCode.trim() || projectedSupplierAccountCode;

    const built: ReceivedInvoice = {
      id: expense ? expense.id : `rec-${Date.now()}`,
      number: number.trim(),
      supplierId: targetSupplierId || (expense?.supplierId ?? ''),
      supplierName: supplierName.trim(),
      supplierNif: supplierNif.trim().toUpperCase(),
      supplierAccountCode: cleanSubaccount || undefined,
      supplierAddress: supplierAddress.trim() || undefined,
      supplierPostalCode: supplierPostalCode.trim() || undefined,
      supplierCity: supplierCity.trim() || undefined,
      supplierEmail: supplierEmail.trim() || undefined,
      supplierPhone: supplierPhone.trim() || undefined,
      supplierIban: supplierIban.trim().toUpperCase() || undefined,
      activity,
      activityId,
      issueDate,
      dueDate: dueDate.trim() || undefined,
      accountingDate: accountingDate || issueDate,
      concept: concept.trim() || pgcName,
      pgcAccountCode: pgcCode,
      pgcAccountName: pgcName,
      baseAmount: cleanBase,
      ivaRate,
      irpfRetainedRate: irpfRate,
      status: invoiceStatus,
      deductible: deductibleExpensePct > 0 || deductibleVatPct > 0,
      deductibleVatPct,
      deductibleExpensePct,
      deductibleVatAmount: deductibleVat,
      deductibleExpenseAmount: deductibleExpense,
      paymentStatus,
      paymentMethod: paymentMethod.trim() || null,
      lines: extractedLines,
      attachmentPath: existingAttachmentPath || undefined,
      attachmentName: attachedFile ? attachedFile.name : existingAttachmentName || undefined,
    };

    if (!duplicateWarning) {
      const dup = findDuplicateReceivedInvoice({
        supplierId: built.supplierId,
        supplierNif: supplierNif.trim(),
        supplierName: supplierName.trim(),
        invoiceNumber: number.trim(),
        concept: built.concept,
        issueDate,
        total: totalAmount,
        existingInvoices: safeReceivedInvoices,
        currentInvoiceId: expense?.id,
      });
      if (dup) {
        setDuplicateWarning({ result: dup, pendingInvoice: built });
        return;
      }

      const crossDups = findCrossDuplicateJournalForReceived(
        {
          invoiceNumber: built.number,
          issueDate: built.issueDate,
          accountingDate: built.accountingDate,
          totalAmount,
          supplierName: built.supplierName,
          concept: built.concept,
        },
        safeManualEntries
      );
      if (crossDups.length > 0) {
        setDuplicateWarning({ crossJournal: crossDups[0], pendingInvoice: built });
        return;
      }
    }

    await executeSaveExpense(built);
  };

  const executeSaveExpense = async (targetExpense: ReceivedInvoice) => {
    try {
      setIsSubmitting(true);
      setErrorMsg('');
      setDuplicateWarning(null);
      await onSaveExpense(targetExpense, attachedFile);
      if (targetExpense.concept?.trim()) {
        saveConceptToHistory({
          description: targetExpense.concept.trim(),
          unitPrice: targetExpense.baseAmount,
          ivaRate: targetExpense.ivaRate,
          source: 'expense',
        });
      }
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al guardar la factura recibida.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!expense || !onDeleteExpense) return;
    if (!window.confirm(`¿Estás seguro de eliminar el gasto ${expense.number} de ${expense.supplierName}?`)) {
      return;
    }
    try {
      setIsSubmitting(true);
      setErrorMsg('');
      await onDeleteExpense(expense);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al eliminar el gasto.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTogglePaid = async () => {
    if (!expense || !onTogglePaymentStatus) return;
    // When transitioning Pending -> Paid, open PaymentDateModal so user chooses exact payment date
    if (expense.status !== 'Contabilizada') {
      setShowPaymentDateModal(true);
      return;
    }
    try {
      setIsSubmitting(true);
      setErrorMsg('');
      await onTogglePaymentStatus(expense);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al actualizar el estado de pago.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-expense-title"
    >
      <div
        className="fixed inset-0 bg-black/25 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex max-h-[92vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl bg-white shadow-[0_24px_64px_rgba(0,0,0,0.14)]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-black/[0.05]">
          <div>
            <h2
              id="ai-expense-title"
              className="text-[18px] font-semibold tracking-[-0.02em] text-[#1D1D1F]"
            >
              {isEditing && expense ? `Gasto / Factura ${expense.number}` : 'Registrar Factura Recibida o Gasto'}
            </h2>
            <p className="text-[13px] text-[#6E6E73] mt-0.5">
              {isEditing
                ? 'Edición de datos fiscales, deducibilidad por actividad y justificante.'
                : 'Lectura inteligente con IA, vinculación con proveedor y asignación a epígrafe IAE.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal de gasto"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[#6E6E73] transition-colors hover:bg-[#F5F5F7] hover:text-[#1D1D1F]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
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
                      {duplicateWarning.result.reason}. Ya existe el gasto{' '}
                      <strong>{duplicateWarning.result.duplicateInvoice.number}</strong> (
                      {duplicateWarning.result.duplicateInvoice.supplierName}) de fecha{' '}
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
                    const inv = duplicateWarning.pendingInvoice;
                    setDuplicateWarning(null);
                    await executeSaveExpense(inv);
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

          {infoMsg && (
            <div
              role="status"
              className="rounded-xl bg-[#E8F8EE] px-4 py-3 text-[13px] font-medium text-[#1D7A3F] flex items-center gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{infoMsg}</span>
            </div>
          )}

          {step === 'upload' && !isEditing && (
            <div className="space-y-6">
              {/* Drag & Drop zone with prominent AI action */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`relative flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-9 text-center transition-all ${
                  isDragging
                    ? 'border-[#0071E3] bg-[#0071E3]/[0.05]'
                    : 'border-black/[0.12] bg-[#F5F5F7]/70 hover:border-[#0071E3]/60 hover:bg-[#F5F5F7]'
                }`}
              >
                <input
                  type="file"
                  id="expense-file-input"
                  accept=".pdf,image/jpeg,image/png,image/webp"
                  className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleFileDropOrSelect(e.target.files[0]);
                    }
                  }}
                />
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.06)] text-[#0071E3]">
                  <UploadCloud className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
                  Arrastra tu factura (PDF, JPG, PNG, WebP) o haz clic para subir
                </p>
                <p className="mt-1 text-[13px] text-[#6E6E73]">
                  La IA de Gemini extraerá automáticamente proveedor, NIF, importes e IVA.
                </p>
              </div>

              {/* Fast track: Manual entry or Simulated receipt */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setStep('review')}
                  className="w-full sm:w-auto text-[13px] font-medium text-[#0071E3] hover:underline flex items-center justify-center gap-1.5 py-1"
                >
                  <FileText className="h-4 w-4" />
                  Introducir datos manualmente sin archivo
                </button>
                <span className="text-[12px] text-[#86868B] hidden sm:inline">· o prueba un ejemplo ·</span>
                <button
                  type="button"
                  onClick={() => triggerSimulatedExtraction(OCR_SAMPLE_INVOICES[0])}
                  className="w-full sm:w-auto text-[13px] font-medium text-[#6E6E73] hover:text-[#1D1D1F] flex items-center justify-center gap-1.5 py-1"
                >
                  Simular lectura OCR (Ejemplo)
                </button>
              </div>
            </div>
          )}

          {step === 'scanning' && (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <Loader2 className="h-9 w-9 animate-spin text-[#0071E3]" aria-hidden="true" />
              <p className="mt-4 text-[15px] font-semibold text-[#1D1D1F]">
                Extrayendo datos fiscales con IA...
              </p>
              <p className="mt-1 text-[13px] text-[#6E6E73]">
                {selectedFileName || 'Procesando documento...'}
              </p>
            </div>
          )}

          {step === 'review' && (
            <form id="ai-expense-form" onSubmit={handleConfirmSave} className="space-y-6">
              {/* Attachment banner with prominent AI Action button */}
              {(attachedFile || existingAttachmentPath) && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-[#F5F5F7] px-4 py-3 text-[13px] text-[#1D1D1F] border border-black/[0.04]">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCheck2 className="h-4 w-4 shrink-0 text-[#0071E3]" aria-hidden="true" />
                    <span className="truncate font-medium">
                      Justificante: {attachedFile ? attachedFile.name : existingAttachmentName || 'Documento adjunto'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {attachedFile && (
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => handleAnalyzeDocument(attachedFile)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3 py-1.5 text-[12px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.2)] hover:bg-[#0077ED] transition-colors disabled:opacity-50"
                      >
                        {isAnalyzing ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Extrayendo datos fiscales...
                          </>
                        ) : hasAnalyzed ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5" />
                            Volver a analizar con IA
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            Leer datos con IA
                          </>
                        )}
                      </button>
                    )}

                    {existingAttachmentPath && !attachedFile && (
                      <button
                        type="button"
                        disabled={isLoadingSignedUrl}
                        onClick={handleOpenExistingAttachment}
                        className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#0071E3] hover:underline"
                      >
                        {isLoadingSignedUrl ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ExternalLink className="h-3.5 w-3.5" />
                        )}
                        Ver archivo
                      </button>
                    )}

                    {!isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setStep('upload');
                          setAttachedFile(null);
                        }}
                        className="text-[12px] text-[#6E6E73] hover:underline ml-1"
                      >
                        Cambiar
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Mathematical / Multi-VAT Warning Banner */}
              {analysisWarnings.length > 0 && (
                <div className="rounded-xl bg-[#FFF9E6] border border-[#F59E0B]/25 p-3.5 text-[12px] text-[#92400E] space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-[#B45309]">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>Aviso de revisión contable</span>
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-[#78350F]">
                    {analysisWarnings.map((warning, idx) => (
                      <li key={idx}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 1. Supplier Selection */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label htmlFor="expense-supplier-select" className="block text-[13px] font-medium text-[#1D1D1F]">
                    Proveedor
                  </label>
                  {!isEditing && onQuickCreateSupplier && !showInlineNewSupplier && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewSupAccountCode(
                          generateNextSupplierAccountCode(safeSuppliers, pgcCode, safeUsedAccountCodes)
                        );
                        setShowInlineNewSupplier(true);
                      }}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0071E3] hover:underline"
                    >
                      <Plus className="h-3 w-3" />
                      Nuevo proveedor
                    </button>
                  )}
                </div>

                {showInlineNewSupplier ? (
                  <div className="rounded-xl border border-[#0071E3]/20 bg-[#F5F5F7] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#1D1D1F]">Alta rápida de proveedor</span>
                      <button
                        type="button"
                        onClick={() => setShowInlineNewSupplier(false)}
                        className="text-[11px] text-[#6E6E73] hover:text-[#1D1D1F]"
                      >
                        Cancelar
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Razón social / Nombre *"
                        value={newSupName}
                        onChange={(e) => setNewSupName(e.target.value)}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                      <input
                        type="text"
                        placeholder="NIF / CIF (opcional)"
                        value={newSupNif}
                        onChange={(e) => setNewSupNif(e.target.value.toUpperCase())}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Subcuenta PGC (ej. 41000001)"
                        value={newSupAccountCode}
                        onChange={(e) => setNewSupAccountCode(e.target.value.trim())}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                      <input
                        type="email"
                        placeholder="Email (opcional)"
                        value={newSupEmail}
                        onChange={(e) => setNewSupEmail(e.target.value)}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                      />
                    </div>
                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        disabled={isSavingQuickSupplier || !newSupName.trim()}
                        onClick={async () => {
                          if (!newSupName.trim()) return;
                          try {
                            setIsSavingQuickSupplier(true);
                            const newContact: Contact = {
                              id: `sup-${Date.now()}`,
                              kind: 'proveedor',
                              name: newSupName.trim(),
                              nif: newSupNif.trim().toUpperCase(),
                              accountCode: newSupAccountCode.trim() || undefined,
                              email: newSupEmail.trim(),
                              address: '',
                              activity,
                              defaultIva: ivaRate,
                              defaultIrpf: irpfRate,
                              status: 'Activo',
                              historicalVolume: 0,
                            };
                            let persistedId = newContact.id;
                            if (onQuickCreateSupplier) {
                              const created = await onQuickCreateSupplier(newContact);
                              if (created && created.id) {
                                persistedId = created.id;
                              }
                            }
                            setSelectedSupplierId(persistedId);
                            setSupplierName(newContact.name);
                            setSupplierNif(newContact.nif);
                            if (newContact.accountCode) {
                              setSupplierAccountCode(newContact.accountCode);
                              setIsSupplierAccountCodeDirty(true);
                            }
                            setShowInlineNewSupplier(false);
                            setNewSupName('');
                            setNewSupNif('');
                            setNewSupAccountCode('');
                            setNewSupEmail('');
                          } catch (err: any) {
                            setErrorMsg(err.message || 'Error al crear proveedor rápido.');
                          } finally {
                            setIsSavingQuickSupplier(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3] px-3 py-1 text-[12px] font-medium text-white hover:bg-[#0077ED] disabled:opacity-50"
                      >
                        {isSavingQuickSupplier && <Loader2 className="h-3 w-3 animate-spin" />}
                        Crear y seleccionar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {safeSuppliers.length > 5 && (
                      <div className="relative mb-1">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#86868B]" />
                        <input
                          type="text"
                          placeholder="Buscar por nombre, NIF o subcuenta..."
                          value={supplierSearch}
                          onChange={(e) => setSupplierSearch(e.target.value)}
                          className="w-full rounded-lg bg-[#F5F5F7] pl-8 pr-2.5 py-1 text-[12px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                    )}
                    <select
                      id="expense-supplier-select"
                      value={selectedSupplierId}
                      onChange={(e) => handleSupplierSelect(e.target.value)}
                      className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                    >
                      <option value="">— Seleccionar proveedor existente —</option>
                      <option value="__custom__">✎ Escribir proveedor manualmente (ticket / puntual)</option>
                      {filteredSuppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.accountCode ? `[${s.accountCode}] ` : ''}{s.name} ({s.nif || 'Sin NIF'}) {s.activity ? `· ${s.activity}` : ''}
                        </option>
                      ))}
                    </select>
                  </>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-5">
                    <label htmlFor="expense-supplier-name" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                      Razón social / Nombre del proveedor *
                    </label>
                    <input
                      id="expense-supplier-name"
                      type="text"
                      required
                      value={supplierName}
                      onChange={(e) => setSupplierName(e.target.value)}
                      placeholder="Ej. Vodafone España SAU"
                      className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label htmlFor="expense-supplier-nif" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                      NIF / CIF del proveedor *
                    </label>
                    <input
                      id="expense-supplier-nif"
                      type="text"
                      required
                      value={supplierNif}
                      onChange={(e) => setSupplierNif(e.target.value.toUpperCase())}
                      placeholder="Ej. A82009865"
                      className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2 text-[14px] font-mono text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="expense-supplier-account" className="block text-[12px] font-medium text-[#6E6E73] mb-1">
                      Subcuenta PGC del proveedor
                    </label>
                    <input
                      id="expense-supplier-account"
                      type="text"
                      value={supplierAccountCode}
                      onChange={(e) => {
                        setSupplierAccountCode(e.target.value.replace(/\s+/g, ''));
                        setIsSupplierAccountCodeDirty(true);
                      }}
                      placeholder={suggestedSupplierAccountCode}
                      className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2 text-[13px] font-mono tabular-nums text-[#0071E3] font-medium border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Collapsible OCR-extracted Supplier Contact, Address & IBAN Details */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowSupplierDetails((prev) => !prev)}
                    className="text-[12px] font-medium text-[#0071E3] hover:underline"
                  >
                    {showSupplierDetails
                      ? '▾ Ocultar dirección, contacto e IBAN del proveedor'
                      : '▸ Ver / completar dirección, contacto e IBAN del proveedor'}
                  </button>
                  {showSupplierDetails && (
                    <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-6 gap-2.5 rounded-xl border border-black/[0.05] bg-[#FBFBFD] p-3">
                      <div className="sm:col-span-4">
                        <label htmlFor="expense-sup-address" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Dirección fiscal
                        </label>
                        <input
                          id="expense-sup-address"
                          type="text"
                          value={supplierAddress}
                          onChange={(e) => setSupplierAddress(e.target.value)}
                          placeholder="Calle, número, piso"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="expense-sup-cp" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Código postal
                        </label>
                        <input
                          id="expense-sup-cp"
                          type="text"
                          value={supplierPostalCode}
                          onChange={(e) => setSupplierPostalCode(e.target.value)}
                          placeholder="28001"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="expense-sup-city" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Población
                        </label>
                        <input
                          id="expense-sup-city"
                          type="text"
                          value={supplierCity}
                          onChange={(e) => setSupplierCity(e.target.value)}
                          placeholder="Madrid"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="expense-sup-email" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Correo electrónico
                        </label>
                        <input
                          id="expense-sup-email"
                          type="email"
                          value={supplierEmail}
                          onChange={(e) => setSupplierEmail(e.target.value)}
                          placeholder="facturacion@proveedor.es"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="expense-sup-phone" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Teléfono
                        </label>
                        <input
                          id="expense-sup-phone"
                          type="text"
                          value={supplierPhone}
                          onChange={(e) => setSupplierPhone(e.target.value)}
                          placeholder="+34 910 000 000"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-6">
                        <label htmlFor="expense-sup-iban" className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          IBAN del proveedor
                        </label>
                        <input
                          id="expense-sup-iban"
                          type="text"
                          value={supplierIban}
                          onChange={(e) => setSupplierIban(e.target.value.toUpperCase())}
                          placeholder="ES00 0000 0000 0000 0000 0000"
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-[12.5px] font-mono text-[#1D1D1F] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Document Number, Dates & Payment Method */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="expense-number" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Nº Factura proveedor *
                  </label>
                  <input
                    id="expense-number"
                    type="text"
                    required
                    value={number}
                    onChange={(e) => setNumber(e.target.value)}
                    placeholder="Ej. FT-2026-091"
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] font-mono text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="expense-issue-date" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Fecha de emisión *
                  </label>
                  <input
                    id="expense-issue-date"
                    type="date"
                    required
                    value={issueDate}
                    onChange={(e) => {
                      setIssueDate(e.target.value);
                      if (!accountingDate || accountingDate === issueDate) {
                        setAccountingDate(e.target.value);
                      }
                    }}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="expense-accounting-date" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Fecha registro contable
                  </label>
                  <input
                    id="expense-accounting-date"
                    type="date"
                    value={accountingDate}
                    onChange={(e) => setAccountingDate(e.target.value)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
              </div>

              {/* Due date & Payment Method (blank by default) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="expense-due-date" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Fecha de vencimiento <span className="text-[12px] font-normal text-[#86868B]">(opcional)</span>
                  </label>
                  <input
                    id="expense-due-date"
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="expense-payment-method" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Método de pago <span className="text-[12px] font-normal text-[#86868B]">(opcional)</span>
                  </label>
                  <input
                    id="expense-payment-method"
                    type="text"
                    list="expense-payment-method-options"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    placeholder="Sin especificar (en blanco)"
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  />
                  <datalist id="expense-payment-method-options">
                    {PAYMENT_METHOD_SUGGESTIONS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Extracted Detail Lines from OCR (when present) */}
              {extractedLines.length > 0 && (
                <div className="rounded-xl border border-black/[0.05] bg-[#FBFBFD] p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#1D1D1F]">
                      Líneas extraídas de la factura ({extractedLines.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setExtractedLines([])}
                      className="text-[11px] text-[#6E6E73] hover:text-[#C92A2A]"
                    >
                      Limpiar desglose
                    </button>
                  </div>
                  <div className="divide-y divide-black/[0.04] text-[12px]">
                    {extractedLines.map((ln, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 py-1.5">
                        <span className="truncate text-[#1D1D1F]">
                          {ln.quantity !== 1 ? `${ln.quantity} × ` : ''}{ln.description}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-[#6E6E73]">
                          {formatCurrency(ln.tax_base || ln.unit_price)} ({ln.vat_rate}% IVA)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Activity & PGC Account */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="expense-activity" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Actividad IAE imputada
                  </label>
                  <select
                    id="expense-activity"
                    value={activity}
                    onChange={(e) => handleActivitySelect(e.target.value)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  >
                    {safeActivities.length > 0 ? (
                      safeActivities.map((act) => (
                        <option key={act.id} value={act.name}>
                          {act.name} {act.iae_code ? `(Epígrafe ${act.iae_code})` : ''}
                        </option>
                      ))
                    ) : (
                      <>
                        <option value="Contabilidad Comunidades">Contabilidad Comunidades</option>
                        <option value="Actividad Artística">Actividad Artística</option>
                        <option value="Actividad Principal">Actividad Principal</option>
                      </>
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="expense-pgc" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Categoría contable (PGC)
                  </label>
                  <select
                    id="expense-pgc"
                    value={pgcCode}
                    onChange={(e) => setPgcCode(e.target.value)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3 py-2.5 text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  >
                    {Object.entries(PGC_EXPENSE_ACCOUNTS).map(([code, name]) => (
                      <option key={code} value={code}>
                        {code} · {name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Concept description with reusable previous concepts */}
              <div className="relative">
                <label htmlFor="expense-concept" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Concepto / Descripción del gasto
                </label>
                <input
                  id="expense-concept"
                  type="text"
                  value={concept}
                  onFocus={() => setConceptSuggestionsOpen(true)}
                  onBlur={() => setConceptSuggestionsOpen(false)}
                  onChange={(e) => setConcept(e.target.value)}
                  placeholder="Ej. Cuota mensual fibra y líneas móviles profesionales"
                  className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                />
                {conceptSuggestionsOpen && filteredExpenseConcepts.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-xl bg-white shadow-[0_8px_24px_rgba(0,0,0,0.12)] border border-black/[0.06] py-1">
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#86868B] flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-[#0071E3]" />
                      <span>Conceptos previos</span>
                    </div>
                    {filteredExpenseConcepts.map((s) => (
                      <button
                        key={s.description}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setConcept(s.description);
                          setConceptSuggestionsOpen(false);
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

              {/* Amounts & Taxes */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="expense-base" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Base imponible (€) *
                  </label>
                  <input
                    id="expense-base"
                    type="number"
                    min={0.01}
                    step={0.01}
                    required
                    value={baseAmount || ''}
                    onChange={(e) => setBaseAmount(Math.max(0, Number(e.target.value)))}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-right text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none font-medium"
                  />
                </div>
                <div>
                  <label htmlFor="expense-iva" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    IVA soportado
                  </label>
                  <select
                    id="expense-iva"
                    value={ivaRate}
                    onChange={(e) => setIvaRate(Number(e.target.value) as IvaRate)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  >
                    <option value={21}>21% ({formatCurrency(round2(cleanBase * 0.21))})</option>
                    <option value={10}>10% ({formatCurrency(round2(cleanBase * 0.1))})</option>
                    <option value={4}>4% ({formatCurrency(round2(cleanBase * 0.04))})</option>
                    <option value={0}>0% Exento</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="expense-irpf" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                    Retención IRPF (Mod. 111)
                  </label>
                  <select
                    id="expense-irpf"
                    value={irpfRate}
                    onChange={(e) => setIrpfRate(Number(e.target.value) as IrpfRate)}
                    className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                  >
                    <option value={0}>Sin retención (0%)</option>
                    <option value={15}>15% Profesional ({formatCurrency(round2(cleanBase * 0.15))})</option>
                    <option value={7}>7% Nuevos autónomos ({formatCurrency(round2(cleanBase * 0.07))})</option>
                  </select>
                </div>
              </div>

              {/* 3. Real-Time Fiscal Deductibility Controls */}
              <div className="rounded-2xl bg-[#F5F5F7] p-4.5 space-y-4 border border-black/[0.04]">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Percent className="h-4 w-4 text-[#0071E3]" />
                    <span className="text-[13px] font-semibold text-[#1D1D1F]">
                      Reglas de Deducibilidad Fiscal
                    </span>
                  </div>
                  <span className="text-[12px] text-[#6E6E73]">
                    Ley 37/1992 (IVA) y Ley 35/2006 (IRPF)
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* % IVA deducible */}
                  <div className="bg-white rounded-xl p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-black/[0.04]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[12px] font-medium text-[#1D1D1F]">
                        % IVA deducible
                      </span>
                      <div className="flex gap-1">
                        {[100, 50, 0].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setDeductibleVatPct(pct)}
                            className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              deductibleVatPct === pct
                                ? 'bg-[#0071E3] text-white'
                                : 'bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F]'
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={deductibleVatPct}
                        onChange={(e) => setDeductibleVatPct(Math.min(100, Math.max(0, Number(e.target.value))))}
                        className="w-16 rounded-lg bg-[#F5F5F7] px-2 py-1 text-right text-[13px] tabular-nums font-medium text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                      />
                      <span className="text-[12px] text-[#6E6E73]">
                        Cuota deducible:{' '}
                        <strong className="text-[#1D1D1F] tabular-nums">
                          {formatCurrency(deductibleVat)}
                        </strong>{' '}
                        de {formatCurrency(ivaAmount)}
                      </span>
                    </div>
                  </div>

                  {/* % Gasto deducible IRPF/IS */}
                  <div className="bg-white rounded-xl p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)] border border-black/[0.04]">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[12px] font-medium text-[#1D1D1F]">
                        % Gasto computable (IRPF / IS)
                      </span>
                      <div className="flex gap-1">
                        {[100, 50, 0].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setDeductibleExpensePct(pct)}
                            className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              deductibleExpensePct === pct
                                ? 'bg-[#0071E3] text-white'
                                : 'bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F]'
                            }`}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={deductibleExpensePct}
                        onChange={(e) => setDeductibleExpensePct(Math.min(100, Math.max(0, Number(e.target.value))))}
                        className="w-16 rounded-lg bg-[#F5F5F7] px-2 py-1 text-right text-[13px] tabular-nums font-medium text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                      />
                      <span className="text-[12px] text-[#6E6E73]">
                        Base computable:{' '}
                        <strong className="text-[#1D1D1F] tabular-nums">
                          {formatCurrency(deductibleExpense)}
                        </strong>{' '}
                        de {formatCurrency(cleanBase)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 4. Attachment input if not yet selected */}
              {!attachedFile && !existingAttachmentPath && (
                <div className="flex items-center justify-between rounded-xl border border-dashed border-black/[0.12] p-3 text-[13px]">
                  <div className="flex items-center gap-2 text-[#6E6E73]">
                    <FileUp className="h-4 w-4 text-[#0071E3]" />
                    <span>Adjuntar justificante (PDF, JPG, PNG, WebP)</span>
                  </div>
                  <label
                    htmlFor="file-upload-review"
                    className="cursor-pointer rounded-lg bg-black/[0.04] px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.08]"
                  >
                    Seleccionar archivo
                    <input
                      id="file-upload-review"
                      type="file"
                      accept=".pdf,image/jpeg,image/png,image/webp"
                      className="sr-only"
                      onChange={(e) => {
                        if (e.target.files && e.target.files[0]) {
                          handleFileDropOrSelect(e.target.files[0]);
                        }
                      }}
                    />
                  </label>
                </div>
              )}

              {/* Accounting Preview */}
              <div className="rounded-2xl bg-[#F5F5F7] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#1D1D1F]">
                    Asiento contable PGC proyectado
                  </span>
                  <span className="text-[13px] font-semibold tabular-nums text-[#1D1D1F]">
                    Total factura: {formatCurrency(totalAmount)}
                  </span>
                </div>
                <div className="divide-y divide-black/[0.05] text-[12px]">
                  <div className="grid grid-cols-12 py-1 text-[#6E6E73]">
                    <span className="col-span-6">Cuenta</span>
                    <span className="col-span-3 text-right">Debe</span>
                    <span className="col-span-3 text-right">Haber</span>
                  </div>
                  <div className="grid grid-cols-12 py-1 text-[#1D1D1F]">
                    <span className="col-span-6 truncate font-medium">
                      <span className="font-mono text-[#6E6E73] mr-1.5">{pgcCode}</span>
                      {pgcName}
                    </span>
                    <span className="col-span-3 text-right tabular-nums font-medium">
                      {formatCurrency(cleanBase)}
                    </span>
                    <span className="col-span-3 text-right tabular-nums text-[#86868B]">—</span>
                  </div>
                  {ivaAmount > 0 && (
                    <div className="grid grid-cols-12 py-1 text-[#1D1D1F]">
                      <span className="col-span-6 truncate font-medium">
                        <span className="font-mono text-[#6E6E73] mr-1.5">472</span>
                        H.P. IVA soportado ({ivaRate}%)
                      </span>
                      <span className="col-span-3 text-right tabular-nums font-medium">
                        {formatCurrency(ivaAmount)}
                      </span>
                      <span className="col-span-3 text-right tabular-nums text-[#86868B]">—</span>
                    </div>
                  )}
                  {irpfAmount > 0 && (
                    <div className="grid grid-cols-12 py-1 text-[#1D1D1F]">
                      <span className="col-span-6 truncate font-medium">
                        <span className="font-mono text-[#6E6E73] mr-1.5">4751</span>
                        H.P. acreedora por retenciones ({irpfRate}%)
                      </span>
                      <span className="col-span-3 text-right tabular-nums text-[#86868B]">—</span>
                      <span className="col-span-3 text-right tabular-nums font-medium">
                        {formatCurrency(irpfAmount)}
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-12 py-1 text-[#1D1D1F] items-center">
                    <span className="col-span-6 truncate font-medium flex items-center gap-1.5 min-w-0">
                      <span className="font-mono tabular-nums text-[#6E6E73] shrink-0">
                        {projectedSupplierAccountCode}
                      </span>
                      <span className="truncate">
                        {pgcCode === '600' ? 'Proveedores' : 'Acreedores'} ({supplierName || 'Proveedor'})
                      </span>
                      {isAutoCreatedSupplier && (
                        <span className="shrink-0 rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-medium text-[#0071E3]">
                          Alta automática de proveedor
                        </span>
                      )}
                    </span>
                    <span className="col-span-3 text-right tabular-nums text-[#86868B]">—</span>
                    <span className="col-span-3 text-right tabular-nums font-semibold text-[#1D1D1F]">
                      {formatCurrency(totalAmount)}
                    </span>
                  </div>
                </div>
              </div>
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-black/[0.05] bg-[#FBFBFD]">
          <div>
            {isEditing && onDeleteExpense && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium text-[#C92A2A] hover:bg-[#FDECEC] transition-colors disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                Eliminar gasto
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="rounded-xl px-4 py-2.5 text-[14px] font-medium text-[#6E6E73] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F] disabled:opacity-50"
            >
              Cancelar
            </button>
            {isEditing && expense && onTogglePaymentStatus && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleTogglePaid}
                className="rounded-xl bg-white border border-black/[0.08] px-4 py-2.5 text-[14px] font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors hover:bg-black/[0.04] disabled:opacity-50"
              >
                {expense.status === 'Contabilizada' ? 'Marcar como Pendiente' : 'Marcar como Pagada'}
              </button>
            )}
            {step === 'review' && (
              <button
                type="submit"
                form="ai-expense-form"
                disabled={isSubmitting || isAnalyzing}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-5 py-2.5 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50"
              >
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {isEditing ? 'Guardar cambios' : 'Contabilizar gasto'}
              </button>
            )}
          </div>
        </div>
      </div>

      {expense && onTogglePaymentStatus && (
        <PaymentDateModal
          isOpen={showPaymentDateModal}
          mode="pago"
          documentNumber={expense.number}
          counterpartyName={supplierName || expense.supplierName}
          counterpartyAccountCode={projectedSupplierAccountCode}
          amount={totalAmount}
          initialPaymentMethod={paymentMethod || expense.paymentMethod}
          onClose={() => setShowPaymentDateModal(false)}
          onConfirm={async (paidDate, selectedMethod) => {
            try {
              setIsSubmitting(true);
              setErrorMsg('');
              await onTogglePaymentStatus(expense, paidDate, selectedMethod);
              setShowPaymentDateModal(false);
              onClose();
            } catch (err: any) {
              setErrorMsg(err.message || 'Error al registrar el pago.');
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
