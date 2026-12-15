import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, GitMerge, Loader2, ShieldAlert, X } from 'lucide-react';
import type {
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import { normalizePgcAccountCode } from '../utils/clientReports';

export interface ContactMergePayload {
  primaryContact: Contact;
  secondaryContact: Contact;
  targetAccountCode: string;
}

interface ContactMergeModalProps {
  isOpen: boolean;
  onClose: () => void;
  candidates: Contact[];
  initialPrimaryId?: string;
  initialSecondaryId?: string;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries: ManualJournalEntry[];
  onConfirmMerge: (payload: ContactMergePayload) => Promise<void> | void;
}

function countLinkedDocsAndEntries(
  contact: Contact | undefined,
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  manualEntries: ManualJournalEntry[]
): { docCount: number; entryCount: number } {
  if (!contact) return { docCount: 0, entryCount: 0 };
  const docCount =
    contact.kind === 'cliente'
      ? issuedInvoices.filter((inv) => inv.clientId === contact.id).length
      : receivedInvoices.filter((exp) => exp.supplierId === contact.id).length;

  const normCode = normalizePgcAccountCode(contact.accountCode);
  const normName = String(contact.name || '').trim().toLowerCase();
  const entryCount = manualEntries.filter((me) =>
    (me.lines || []).some((line) => {
      const lineCode = normalizePgcAccountCode(line.accountCode || line.account_code);
      const lineName = String(line.accountName || line.account_name || '')
        .trim()
        .toLowerCase();
      if (normCode && normCode.length > 3 && lineCode === normCode) return true;
      if (normName && normName.length >= 4 && lineName.includes(normName)) return true;
      return false;
    })
  ).length;

  return { docCount, entryCount };
}

export const ContactMergeModal: React.FC<ContactMergeModalProps> = ({
  isOpen,
  onClose,
  candidates,
  initialPrimaryId,
  initialSecondaryId,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  onConfirmMerge,
}) => {
  const safeCandidates = useMemo(
    () => (Array.isArray(candidates) ? candidates : []),
    [candidates]
  );

  const [primaryId, setPrimaryId] = useState<string>('');
  const [secondaryId, setSecondaryId] = useState<string>('');
  const [targetAccountCode, setTargetAccountCode] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    if (!isOpen || safeCandidates.length < 2) return;
    const pId =
      initialPrimaryId && safeCandidates.some((c) => c.id === initialPrimaryId)
        ? initialPrimaryId
        : safeCandidates[0].id;
    const sId =
      initialSecondaryId &&
      initialSecondaryId !== pId &&
      safeCandidates.some((c) => c.id === initialSecondaryId)
        ? initialSecondaryId
        : safeCandidates.find((c) => c.id !== pId)?.id || '';
    setPrimaryId(pId);
    setSecondaryId(sId);
    const pObj = safeCandidates.find((c) => c.id === pId);
    const sObj = safeCandidates.find((c) => c.id === sId);
    setTargetAccountCode(pObj?.accountCode || sObj?.accountCode || '');
    setErrorMsg('');
    setIsSubmitting(false);
  }, [isOpen, safeCandidates, initialPrimaryId, initialSecondaryId]);

  const primaryContact = useMemo(
    () => safeCandidates.find((c) => c.id === primaryId) || safeCandidates[0],
    [safeCandidates, primaryId]
  );

  const secondaryContact = useMemo(
    () =>
      safeCandidates.find((c) => c.id === secondaryId && c.id !== primaryContact?.id) ||
      safeCandidates.find((c) => c.id !== primaryContact?.id),
    [safeCandidates, secondaryId, primaryContact]
  );

  const primaryStats = useMemo(
    () => countLinkedDocsAndEntries(primaryContact, issuedInvoices, receivedInvoices, manualEntries),
    [primaryContact, issuedInvoices, receivedInvoices, manualEntries]
  );

  const secondaryStats = useMemo(
    () =>
      countLinkedDocsAndEntries(secondaryContact, issuedInvoices, receivedInvoices, manualEntries),
    [secondaryContact, issuedInvoices, receivedInvoices, manualEntries]
  );

  if (!isOpen || !primaryContact || !secondaryContact) {
    return null;
  }

  const handleSwap = () => {
    const nextPrimary = secondaryContact.id;
    const nextSecondary = primaryContact.id;
    setPrimaryId(nextPrimary);
    setSecondaryId(nextSecondary);
    setTargetAccountCode(secondaryContact.accountCode || primaryContact.accountCode || '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const cleanCode = targetAccountCode.replace(/[\s.]/g, '').trim();
    if (!cleanCode) {
      setErrorMsg('Indica la subcuenta PGC final que conservará el contacto principal.');
      return;
    }
    setIsSubmitting(true);
    try {
      await onConfirmMerge({
        primaryContact,
        secondaryContact,
        targetAccountCode: cleanCode,
      });
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al fusionar los contactos.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const kindLabel = primaryContact.kind === 'cliente' ? 'Cliente' : 'Proveedor';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Fusionar ${kindLabel} duplicado`}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] bg-[#F5F5F7]/70 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0071E3]/10 text-[#0071E3]">
              <GitMerge className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold tracking-tight text-[#1D1D1F]">
                Fusionar {kindLabel} duplicado
              </h2>
              <p className="text-[12px] text-[#6E6E73]">
                Se migrarán todas las facturas, gastos y asientos contables hacia la ficha principal.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg p-1.5 text-[#6E6E73] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Swap & selector controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-[#F5F5F7]/60 px-4 py-3">
            <span className="text-[12px] font-medium text-[#6E6E73]">
              El registro de la izquierda se conserva; el de la derecha se absorbe y elimina.
            </span>
            <button
              type="button"
              onClick={handleSwap}
              className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#1D1D1F] shadow-sm transition hover:bg-[#F5F5F7]"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-[#0071E3]" />
              Intercambiar principal ↔ duplicado
            </button>
          </div>

          {/* Side by side cards */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Primary */}
            <div className="rounded-xl border-2 border-[#0071E3]/40 bg-[#0071E3]/[0.03] p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="inline-flex items-center rounded-full bg-[#0071E3] px-2.5 py-0.5 text-[11px] font-semibold text-white">
                  Principal (se conserva)
                </span>
                {safeCandidates.length > 2 && (
                  <select
                    value={primaryContact.id}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setPrimaryId(nextId);
                      if (nextId === secondaryContact.id) {
                        const alt = safeCandidates.find((c) => c.id !== nextId);
                        if (alt) setSecondaryId(alt.id);
                      }
                    }}
                    className="rounded-lg border border-black/10 bg-white px-2 py-1 text-[11px]"
                  >
                    {safeCandidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <p className="text-[14px] font-semibold text-[#1D1D1F]">{primaryContact.name}</p>
              <dl className="mt-3 space-y-1.5 text-[12px] text-[#6E6E73]">
                <div className="flex justify-between gap-2">
                  <dt>NIF / CIF:</dt>
                  <dd className="font-mono font-medium text-[#1D1D1F]">
                    {primaryContact.nif || '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Subcuenta PGC:</dt>
                  <dd className="font-mono font-semibold text-[#0071E3]">
                    {primaryContact.accountCode || '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Email:</dt>
                  <dd className="truncate text-[#1D1D1F]">{primaryContact.email || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Teléfono:</dt>
                  <dd className="text-[#1D1D1F]">{primaryContact.phone || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-black/[0.06] pt-1.5">
                  <dt>{primaryContact.kind === 'cliente' ? 'Facturas emitidas:' : 'Gastos:'}</dt>
                  <dd className="font-semibold tabular-nums text-[#1D1D1F]">
                    {primaryStats.docCount}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Asientos afectados:</dt>
                  <dd className="font-semibold tabular-nums text-[#1D1D1F]">
                    {primaryStats.entryCount}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Secondary */}
            <div className="rounded-xl border border-amber-300 bg-amber-50/50 p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                  Duplicado (se absorbe y elimina)
                </span>
                {safeCandidates.length > 2 && (
                  <select
                    value={secondaryContact.id}
                    onChange={(e) => setSecondaryId(e.target.value)}
                    className="rounded-lg border border-black/10 bg-white px-2 py-1 text-[11px]"
                  >
                    {safeCandidates
                      .filter((c) => c.id !== primaryContact.id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                )}
              </div>
              <p className="text-[14px] font-semibold text-[#1D1D1F]">{secondaryContact.name}</p>
              <dl className="mt-3 space-y-1.5 text-[12px] text-[#6E6E73]">
                <div className="flex justify-between gap-2">
                  <dt>NIF / CIF:</dt>
                  <dd className="font-mono font-medium text-[#1D1D1F]">
                    {secondaryContact.nif || '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Subcuenta PGC:</dt>
                  <dd className="font-mono font-semibold text-amber-800">
                    {secondaryContact.accountCode || '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Email:</dt>
                  <dd className="truncate text-[#1D1D1F]">{secondaryContact.email || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Teléfono:</dt>
                  <dd className="text-[#1D1D1F]">{secondaryContact.phone || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-amber-200/70 pt-1.5">
                  <dt>{secondaryContact.kind === 'cliente' ? 'Facturas a migrar:' : 'Gastos a migrar:'}</dt>
                  <dd className="font-semibold tabular-nums text-amber-900">
                    {secondaryStats.docCount}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Asientos a reasignar:</dt>
                  <dd className="font-semibold tabular-nums text-amber-900">
                    {secondaryStats.entryCount}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Target Account Code */}
          <div className="rounded-xl border border-black/[0.08] bg-[#F5F5F7]/50 p-4">
            <label
              htmlFor="merge-target-account-code"
              className="block text-[12px] font-semibold text-[#1D1D1F]"
            >
              Subcuenta PGC definitiva tras la fusión
            </label>
            <p className="mt-0.5 text-[11px] text-[#6E6E73]">
              Todos los apuntes del libro diario que usaban{' '}
              <span className="font-mono font-medium text-[#1D1D1F]">
                {secondaryContact.accountCode || 'la subcuenta duplicada'}
              </span>{' '}
              se actualizarán automáticamente a esta subcuenta.
            </p>
            <input
              id="merge-target-account-code"
              type="text"
              value={targetAccountCode}
              onChange={(e) => setTargetAccountCode(e.target.value)}
              placeholder={primaryContact.kind === 'cliente' ? '4300001' : '4100001'}
              className="mt-2 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2 font-mono text-[13px] font-medium text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/20"
            />
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[12px] text-red-700">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-3 border-t border-black/[0.06] pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="rounded-xl border border-black/10 bg-white px-4 py-2 text-[13px] font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#0077ED] disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Fusionando…
                </>
              ) : (
                <>
                  <GitMerge className="h-4 w-4" />
                  Confirmar fusión
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
