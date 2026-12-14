import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Contact, ManualJournalEntry, ManualJournalLine } from '../types';
import type { PgcJournalEntry } from '../utils/pgcAccounting';
import { getPgcAccountName } from '../utils/pgcAccounting';
import { formatCurrency, round2 } from '../utils/finance';
import {
  findDuplicateJournalEntries,
  type DuplicateJournalMatch,
} from '../utils/duplicateDetector';
import { validateManualJournalLines } from '../services/manualJournalService';
import {
  extractLedgerAccountsFromEntries,
  resolvePreferredAccountCode,
  suggestAccountsForConcept,
  suggestNextLineAccount,
} from '../utils/journalAccountResolver';
import { AccountSearchCombobox } from './AccountSearchCombobox';

interface ManualJournalModalProps {
  isOpen: boolean;
  initialEntry?: ManualJournalEntry | null;
  onClose: () => void;
  onSave: (entry: {
    id?: string;
    date: string;
    documentNumber?: string;
    concept: string;
    activityId?: string;
    lines: ManualJournalLine[];
  }) => Promise<void> | void;
  clients?: Contact[];
  suppliers?: Contact[];
  activities?: Array<{ id: string; name: string }>;
  existingEntries?: Array<PgcJournalEntry | ManualJournalEntry>;
  defaultDate?: string;
}

function createEmptyLines(
  preferredBankCode = '572',
  preferredBankName?: string
): ManualJournalLine[] {
  const cleanCode = preferredBankCode.trim() || '572';
  const cleanName = preferredBankName?.trim() || getPgcAccountName(cleanCode);
  return [
    {
      accountCode: cleanCode,
      accountName: cleanName,
      debit: 0,
      credit: 0,
      debe: 0,
      haber: 0,
    },
    {
      accountCode: '',
      accountName: '',
      debit: 0,
      credit: 0,
      debe: 0,
      haber: 0,
    },
  ];
}

export function normalizeManualEntryDate(raw?: string | null, fallback?: string): string {
  const clean = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    return clean.slice(0, 10);
  }
  return fallback || new Date().toISOString().slice(0, 10);
}

export function normalizeManualJournalEntryLines(rawLines: unknown): ManualJournalLine[] {
  let parsed: unknown = rawLines;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = [];
    }
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return createEmptyLines();
  }

  const normalized: ManualJournalLine[] = parsed
    .filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object'))
    .map((l) => {
      const d = round2(Number(l.debit ?? l.debe) || 0);
      const c = round2(Number(l.credit ?? l.haber) || 0);
      const code = String(l.accountCode ?? l.account_code ?? '').trim();
      const rawName = String(l.accountName ?? l.account_name ?? '').trim();
      const name = rawName || (code ? getPgcAccountName(code) : '');
      return {
        accountCode: code,
        accountName: name,
        debit: d,
        credit: c,
        debe: d,
        haber: c,
        concept: l.concept != null ? String(l.concept) : undefined,
      };
    });

  if (normalized.length === 0) {
    return createEmptyLines();
  }
  while (normalized.length < 2) {
    normalized.push({
      accountCode: '',
      accountName: '',
      debit: 0,
      credit: 0,
      debe: 0,
      haber: 0,
    });
  }
  return normalized;
}

export function ManualJournalModal({
  isOpen,
  initialEntry = null,
  onClose,
  onSave,
  clients = [],
  suppliers = [],
  activities = [],
  existingEntries = [],
  defaultDate,
}: ManualJournalModalProps) {
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];
  const safeActivities = Array.isArray(activities) ? activities : [];
  const safeExistingEntries = Array.isArray(existingEntries) ? existingEntries : [];

  const today = useMemo(() => defaultDate || new Date().toISOString().slice(0, 10), [defaultDate]);
  const isEditing = Boolean(initialEntry);

  const preferredBankAccount = useMemo(() => {
    const code = resolvePreferredAccountCode('572', safeExistingEntries);
    const ledger = extractLedgerAccountsFromEntries(safeExistingEntries);
    const found = ledger.find((a) => a.accountCode === code);
    return {
      accountCode: code || '572',
      accountName: found?.accountName || getPgcAccountName(code || '572'),
    };
  }, [safeExistingEntries]);

  const [date, setDate] = useState(() =>
    initialEntry ? normalizeManualEntryDate(initialEntry.date || initialEntry.entryDate, today) : today
  );
  const [documentNumber, setDocumentNumber] = useState(() =>
    String(initialEntry?.documentNumber ?? '')
  );
  const [concept, setConcept] = useState(() => String(initialEntry?.concept ?? ''));
  const [activityId, setActivityId] = useState<string>(() =>
    String(initialEntry?.activityId ?? '')
  );
  const [lines, setLines] = useState<ManualJournalLine[]>(() =>
    initialEntry
      ? normalizeManualJournalEntryLines(initialEntry.lines)
      : createEmptyLines(preferredBankAccount.accountCode, preferredBankAccount.accountName)
  );
  const [linesTouchedManually, setLinesTouchedManually] = useState<boolean>(() => Boolean(initialEntry));
  const [autoSuggestedReason, setAutoSuggestedReason] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<DuplicateJournalMatch[] | null>(null);

  // Deduplicated index of all real company accounts/subaccounts from ledger + modal lines
  const ledgerAccountOptions = useMemo(
    () => extractLedgerAccountsFromEntries(safeExistingEntries, lines),
    [safeExistingEntries, lines]
  );

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setDuplicateWarning(null);
    setIsSubmitting(false);
    setAutoSuggestedReason(null);

    if (initialEntry) {
      setDate(normalizeManualEntryDate(initialEntry.date || initialEntry.entryDate, today));
      setDocumentNumber(String(initialEntry.documentNumber ?? ''));
      setConcept(String(initialEntry.concept ?? ''));
      setActivityId(String(initialEntry.activityId ?? ''));
      setLines(normalizeManualJournalEntryLines(initialEntry.lines));
      setLinesTouchedManually(true);
    } else {
      setDate(today);
      setDocumentNumber('');
      setConcept('');
      setActivityId('');
      setLines(
        createEmptyLines(preferredBankAccount.accountCode, preferredBankAccount.accountName)
      );
      setLinesTouchedManually(false);
    }
  }, [isOpen, initialEntry, today, preferredBankAccount.accountCode, preferredBankAccount.accountName]);

  const applyConceptSuggestionIfEligible = (nextConcept: string) => {
    if (isEditing || linesTouchedManually) return;
    const suggestion = suggestAccountsForConcept({
      concept: nextConcept,
      existingEntries: safeExistingEntries,
      clients: safeClients,
      suppliers: safeSuppliers,
    });
    if (!suggestion) {
      setAutoSuggestedReason(null);
      return;
    }

    setAutoSuggestedReason(suggestion.reason);
    setLines((prev) => {
      const next = [...prev];
      while (next.length < 2) {
        next.push({ accountCode: '', accountName: '', debit: 0, credit: 0, debe: 0, haber: 0 });
      }
      next[0] = {
        ...next[0],
        accountCode: suggestion.primaryAccount.accountCode,
        accountName: suggestion.primaryAccount.accountName,
      };
      next[1] = {
        ...next[1],
        accountCode: suggestion.counterAccount.accountCode,
        accountName: suggestion.counterAccount.accountName,
      };
      return next;
    });
  };

  // Validation & Balances
  const validation = useMemo(() => {
    return validateManualJournalLines(lines);
  }, [lines]);

  const isBalanced = validation.isValid;

  const handleAddLine = () => {
    setLines((prev) => {
      const nextAcc = suggestNextLineAccount({
        lines: prev,
        existingEntries: safeExistingEntries,
        concept,
        clients: safeClients,
        suppliers: safeSuppliers,
      });
      return [
        ...prev,
        {
          accountCode: nextAcc.accountCode,
          accountName: nextAcc.accountName,
          debit: 0,
          credit: 0,
          debe: 0,
          haber: 0,
        },
      ];
    });
  };

  const handleRemoveLine = (index: number) => {
    if (lines.length <= 2) return;
    setLines((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleLineChange = (
    index: number,
    field: 'debit' | 'credit' | 'accountCode' | 'accountName' | 'concept',
    value: string | number
  ) => {
    setDuplicateWarning(null);
    if (field === 'accountCode' || field === 'accountName') {
      setLinesTouchedManually(true);
      setAutoSuggestedReason(null);
    }
    setLines((prev) => {
      const next = [...prev];
      const target = { ...next[index] };

      if (field === 'debit') {
        const num = round2(Number(value) || 0);
        target.debit = num;
        target.debe = num;
        if (num > 0) {
          target.credit = 0;
          target.haber = 0;
        }
      } else if (field === 'credit') {
        const num = round2(Number(value) || 0);
        target.credit = num;
        target.haber = num;
        if (num > 0) {
          target.debit = 0;
          target.debe = 0;
        }
      } else if (field === 'accountCode') {
        const code = String(value ?? '').trim();
        target.accountCode = code;
        target.accountName = code ? getPgcAccountName(code) : '';
      } else if (field === 'accountName') {
        target.accountName = String(value ?? '');
      } else if (field === 'concept') {
        target.concept = String(value ?? '');
      }

      next[index] = target;
      return next;
    });
  };

  const handleSelectAccountForLine = (index: number, accountCode: string, accountName?: string) => {
    setDuplicateWarning(null);
    setLinesTouchedManually(true);
    setAutoSuggestedReason(null);
    setLines((prev) => {
      const next = [...prev];
      const cleanCode = String(accountCode ?? '').trim();
      const cleanName = String(accountName ?? '').trim();
      next[index] = {
        ...next[index],
        accountCode: cleanCode,
        accountName: cleanName || (cleanCode ? getPgcAccountName(cleanCode) : ''),
      };
      return next;
    });
  };

  const executeSave = async () => {
    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      await onSave({
        id: initialEntry?.id,
        date,
        documentNumber: documentNumber.trim() || undefined,
        concept: concept.trim(),
        activityId: activityId || undefined,
        lines: lines.map((l) => {
          const d = round2(Number(l.debit ?? l.debe) || 0);
          const c = round2(Number(l.credit ?? l.haber) || 0);
          const code = String(l.accountCode ?? l.account_code ?? '').trim();
          const name = String(l.accountName ?? l.account_name ?? '').trim();
          return {
            accountCode: code,
            accountName: name || (code ? getPgcAccountName(code) : ''),
            debit: d,
            credit: c,
            debe: d,
            haber: c,
            concept: l.concept != null ? String(l.concept).trim() || undefined : undefined,
          };
        }),
      });
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'Error al guardar el asiento contable.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePreSaveCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!concept.trim()) {
      setErrorMessage('El concepto general del asiento es obligatorio.');
      return;
    }
    if (!date) {
      setErrorMessage('La fecha del asiento es obligatoria.');
      return;
    }
    if (!isBalanced) {
      setErrorMessage(validation.errorMessage || 'El asiento debe estar cuadrado (Debe === Haber).');
      return;
    }

    // Check duplicate (excluding current entry when editing)
    if (!duplicateWarning) {
      const duplicates = findDuplicateJournalEntries(
        {
          date,
          concept,
          documentNumber,
          lines,
          currentEntryId: initialEntry?.id,
        },
        safeExistingEntries
      );

      if (duplicates.length > 0) {
        setDuplicateWarning(duplicates);
        return;
      }
    }

    await executeSave();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-journal-title"
    >
      <div className="relative flex w-full max-w-4xl flex-col rounded-3xl bg-white shadow-2xl overflow-hidden border border-black/[0.06] animate-in fade-in zoom-in-95 duration-200 max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-5 bg-[#FBFBFD]">
          <div>
            <h2 id="manual-journal-title" className="text-[18px] font-semibold tracking-[-0.015em] text-[#1D1D1F]">
              {isEditing ? 'Editar Asiento Contable' : 'Nuevo Asiento Contable Manual'}
            </h2>
            <p className="text-[13px] text-[#6E6E73] mt-0.5">
              Partida doble según el Plan General Contable (PGC) español.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[#86868B] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
            aria-label="Cerrar modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handlePreSaveCheck} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* Error Message */}
            {errorMessage && (
              <div className="rounded-2xl bg-[#FFF5F5] border border-[#FFE3E3] p-4 text-[13px] text-[#C92A2A] flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 shrink-0 text-[#E03131] mt-0.5" />
                <div className="flex-1">
                  <p className="font-semibold">No se puede guardar el asiento</p>
                  <p className="mt-0.5">{errorMessage}</p>
                </div>
              </div>
            )}

            {/* Duplicate Error Alert */}
            {duplicateWarning && (
              <div
                role="alert"
                className="rounded-2xl bg-[#FFF2F2] border border-[#FFB8B8] p-4 text-[13px] text-[#9B1C1C] flex flex-col gap-3"
              >
                <div className="flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-[#D32F2F] mt-0.5" />
                  <div className="flex-1">
                    <p className="font-semibold text-[#9B1C1C]">
                      Error: Posible duplicado detectado en el Libro Diario
                    </p>
                    <p className="mt-0.5 text-[#7F1D1D]">
                      {duplicateWarning[0]?.reason}
                    </p>
                    <div className="mt-2 text-[12px] bg-white/80 border border-[#FFD6D6] rounded-xl p-2.5 font-mono text-[#7F1D1D]">
                      Asiento coincidente: {duplicateWarning[0]?.concept} (
                      {formatCurrency(duplicateWarning[0]?.amount || 0)}) · Fecha:{' '}
                      {duplicateWarning[0]?.date}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#FFB8B8]/50">
                  <button
                    type="button"
                    onClick={() => setDuplicateWarning(null)}
                    className="rounded-xl px-3 py-1.5 text-[12px] font-medium text-[#7F1D1D] hover:bg-black/[0.05]"
                  >
                    Cancelar y revisar
                  </button>
                  <button
                    type="button"
                    onClick={executeSave}
                    disabled={isSubmitting}
                    className="rounded-xl bg-[#D32F2F] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-sm hover:bg-[#B71C1C] transition-colors"
                  >
                    Guardar de todas formas
                  </button>
                </div>
              </div>
            )}

            {/* General Entry Details */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div>
                <label htmlFor="journal-date" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Fecha <span className="text-[#0071E3]">*</span>
                </label>
                <input
                  id="journal-date"
                  type="date"
                  required
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setDuplicateWarning(null);
                  }}
                  className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="journal-doc" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Nº Documento / Ref. <span className="text-[12px] font-normal text-[#86868B]">(opcional)</span>
                </label>
                <input
                  id="journal-doc"
                  type="text"
                  value={documentNumber}
                  onChange={(e) => {
                    setDocumentNumber(e.target.value);
                    setDuplicateWarning(null);
                  }}
                  placeholder="Ej. TRANS-2026-01"
                  className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] font-mono text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="journal-concept" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Concepto general del asiento <span className="text-[#0071E3]">*</span>
                </label>
                <input
                  id="journal-concept"
                  type="text"
                  required
                  value={concept}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setConcept(nextVal);
                    setDuplicateWarning(null);
                    applyConceptSuggestionIfEligible(nextVal);
                  }}
                  onBlur={(e) => applyConceptSuggestionIfEligible(e.target.value)}
                  placeholder="Ej. Aportación de capital social / Regularización"
                  className="w-full rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                />
                {autoSuggestedReason && !isEditing && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[#0071E3]">
                    <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{autoSuggestedReason}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Activity Selector */}
            {safeActivities.length > 0 && (
              <div>
                <label htmlFor="journal-activity" className="block text-[13px] font-medium text-[#1D1D1F] mb-1.5">
                  Actividad asignada <span className="text-[12px] font-normal text-[#86868B]">(opcional)</span>
                </label>
                <select
                  id="journal-activity"
                  value={activityId}
                  onChange={(e) => setActivityId(e.target.value)}
                  className="w-full max-w-sm rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                >
                  <option value="">Todas las actividades / General</option>
                  {safeActivities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Journal Lines Table */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-[14px] font-semibold text-[#1D1D1F]">
                  Líneas y apuntes de partida doble
                </h3>
                <button
                  type="button"
                  onClick={handleAddLine}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium text-[#0071E3] hover:bg-[#0071E3]/10 transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Añadir apunte
                </button>
              </div>

              <div className="rounded-2xl border border-black/[0.06] bg-white shadow-sm">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-black/[0.02] border-b border-black/[0.06] text-[11px] font-semibold text-[#6E6E73] uppercase tracking-wider">
                      <th className="py-2.5 px-3">Cuenta PGC / Subcuenta / Contacto</th>
                      <th className="py-2.5 px-3 w-32 text-right">Debe (€)</th>
                      <th className="py-2.5 px-3 w-32 text-right">Haber (€)</th>
                      <th className="py-2.5 px-2 w-10 text-center">
                        <span className="sr-only">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.04]">
                    {lines.map((line, idx) => {
                      const debitVal = Number(line.debit ?? line.debe) || 0;
                      const creditVal = Number(line.credit ?? line.haber) || 0;
                      return (
                        <tr key={idx} className="hover:bg-black/[0.01] transition-colors">
                          <td className="py-2 px-3">
                            <AccountSearchCombobox
                              value={line.accountCode}
                              selectedLabel={line.accountName}
                              onChange={(code, name) => handleSelectAccountForLine(idx, code, name)}
                              accounts={ledgerAccountOptions}
                              clients={safeClients}
                              suppliers={safeSuppliers}
                              includeStandardPgc={true}
                              allowCustomCode={true}
                              compact={true}
                              placeholder="Escribe código (572, 430, 623...) o nombre de cliente/proveedor…"
                              ariaLabel={`Cuenta contable línea ${idx + 1}`}
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={debitVal === 0 ? '' : debitVal}
                              onChange={(e) => handleLineChange(idx, 'debit', e.target.value)}
                              placeholder="0,00"
                              aria-label={`Debe línea ${idx + 1}`}
                              className="w-full rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 font-mono tabular-nums text-right text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={creditVal === 0 ? '' : creditVal}
                              onChange={(e) => handleLineChange(idx, 'credit', e.target.value)}
                              placeholder="0,00"
                              aria-label={`Haber línea ${idx + 1}`}
                              className="w-full rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 font-mono tabular-nums text-right text-[13px] text-[#1D1D1F] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none"
                            />
                          </td>
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              disabled={lines.length <= 2}
                              onClick={() => handleRemoveLine(idx)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#86868B] hover:text-[#E03131] hover:bg-[#FFF5F5] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                              title="Eliminar apunte"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Footer & Balancing Status Bar */}
          <div className="border-t border-black/[0.06] bg-[#FBFBFD] px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-[13px]">
              <div>
                <span className="text-[#86868B]">Total Debe:</span>{' '}
                <span className="font-semibold tabular-nums text-[#1D1D1F]">
                  {formatCurrency(validation.totalDebit)}
                </span>
              </div>
              <span className="text-black/[0.2]" aria-hidden="true">
                ·
              </span>
              <div>
                <span className="text-[#86868B]">Total Haber:</span>{' '}
                <span className="font-semibold tabular-nums text-[#1D1D1F]">
                  {formatCurrency(validation.totalCredit)}
                </span>
              </div>
              <span className="text-black/[0.2]" aria-hidden="true">
                ·
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-[#86868B]">Descuadre:</span>
                <span
                  className={`font-semibold tabular-nums ${
                    isBalanced ? 'text-[#1D7A3F]' : 'text-[#C92A2A]'
                  }`}
                >
                  {formatCurrency(validation.difference)}
                </span>
                {isBalanced ? (
                  <CheckCircle2 className="h-4 w-4 text-[#1D7A3F]" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-[#C92A2A]" />
                )}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="rounded-xl px-4 py-2.5 text-[14px] font-medium text-[#6E6E73] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!isBalanced || isSubmitting}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0071E3] px-5 py-2.5 text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.25)] transition-colors hover:bg-[#0077ED] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin text-white" />}
                <span>{isEditing ? 'Guardar cambios' : 'Guardar Asiento'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
