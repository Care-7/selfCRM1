import { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, CreditCard, Loader2, X } from 'lucide-react';
import { formatCurrency } from '../utils/finance';

export const PAYMENT_METHOD_SUGGESTIONS = [
  'Transferencia bancaria',
  'Domiciliación bancaria',
  'Tarjeta',
  'Efectivo',
  'Bizum',
  'Pagaré',
];

interface PaymentDateModalProps {
  isOpen: boolean;
  mode: 'cobro' | 'pago';
  documentNumber: string;
  counterpartyName: string;
  counterpartyAccountCode?: string;
  amount: number;
  initialPaymentMethod?: string | null;
  defaultDate?: string;
  onClose: () => void;
  onConfirm: (paidDate: string, paymentMethod?: string) => Promise<void> | void;
}

/**
 * Apple/iOS minimalist modal allowing the user to pick the exact settlement date
 * (and optional payment method) before recording a collection (572 <-> 430xxxx)
 * or supplier payment (410xxxx <-> 572) in Accounting.
 */
export function PaymentDateModal({
  isOpen,
  mode,
  documentNumber,
  counterpartyName,
  counterpartyAccountCode,
  amount,
  initialPaymentMethod,
  defaultDate,
  onClose,
  onConfirm,
}: PaymentDateModalProps) {
  const today = defaultDate || new Date().toISOString().slice(0, 10);
  const [paidDate, setPaidDate] = useState(today);
  const [paymentMethod, setPaymentMethod] = useState((initialPaymentMethod || '').trim());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setPaidDate(defaultDate || new Date().toISOString().slice(0, 10));
    setPaymentMethod((initialPaymentMethod || '').trim());
    setIsSubmitting(false);
    setErrorMessage(null);
  }, [isOpen, defaultDate, initialPaymentMethod]);

  if (!isOpen) return null;

  const isCobro = mode === 'cobro';
  const resolvedAccount =
    counterpartyAccountCode?.trim() || (isCobro ? '430' : '410');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paidDate || !/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) {
      setErrorMessage('Selecciona una fecha válida (AAAA-MM-DD).');
      return;
    }

    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      const cleanMethod = paymentMethod.trim();
      await onConfirm(paidDate, cleanMethod || undefined);
      onClose();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error al registrar la fecha de pago.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-date-modal-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-black/[0.06] bg-white shadow-2xl animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[#E8F8EE] text-[#1D7A3F]">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <h3
                id="payment-date-modal-title"
                className="text-[16px] font-semibold tracking-[-0.015em] text-[#1D1D1F]"
              >
                {isCobro ? 'Registrar Cobro de Factura' : 'Registrar Pago de Gasto'}
              </h3>
              <p className="text-[12px] text-[#6E6E73]">
                {documentNumber} · {counterpartyName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Cerrar selector de fecha"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-[#86868B] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-[#FFD6D6] bg-[#FFF2F2] px-3.5 py-2.5 text-[12.5px] font-medium text-[#C92A2A]"
            >
              {errorMessage}
            </div>
          )}

          {/* Amount banner */}
          <div className="flex items-center justify-between rounded-2xl bg-[#F5F5F7] px-4 py-3">
            <span className="text-[12.5px] font-medium text-[#6E6E73]">
              Importe {isCobro ? 'a cobrar' : 'a pagar'}
            </span>
            <span className="text-[16px] font-semibold tabular-nums text-[#1D1D1F]">
              {formatCurrency(amount)}
            </span>
          </div>

          {/* Date input */}
          <div>
            <label
              htmlFor="payment-date-input"
              className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-[#1D1D1F]"
            >
              <Calendar className="h-3.5 w-3.5 text-[#0071E3]" />
              <span>Fecha de {isCobro ? 'cobro' : 'pago'} *</span>
            </label>
            <input
              id="payment-date-input"
              type="date"
              required
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
              className="w-full rounded-xl border border-transparent bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] tabular-nums text-[#1D1D1F] transition-colors focus:border-[#0071E3] focus:bg-white focus:outline-none"
            />
          </div>

          {/* Optional Payment Method */}
          <div>
            <label
              htmlFor="payment-method-modal-input"
              className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-[#1D1D1F]"
            >
              <CreditCard className="h-3.5 w-3.5 text-[#86868B]" />
              <span>Método de pago</span>
              <span className="text-[11.5px] font-normal text-[#86868B]">(opcional)</span>
            </label>
            <input
              id="payment-method-modal-input"
              type="text"
              list="payment-date-modal-methods"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              placeholder="Sin especificar (en blanco)"
              className="w-full rounded-xl border border-transparent bg-[#F5F5F7] px-3.5 py-2.5 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] transition-colors focus:border-[#0071E3] focus:bg-white focus:outline-none"
            />
            <datalist id="payment-date-modal-methods">
              {PAYMENT_METHOD_SUGGESTIONS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>

          {/* Accounting Entry Preview */}
          <div className="rounded-2xl border border-black/[0.06] bg-[#FBFBFD] p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#86868B]">
              Asiento contable automático ({paidDate})
            </p>
            <div className="mt-2 space-y-1.5 text-[12.5px] tabular-nums">
              {isCobro ? (
                <>
                  <div className="flex items-center justify-between text-[#1D1D1F]">
                    <span>
                      <strong className="font-mono text-[#0071E3]">572</strong> Bancos c/c
                    </span>
                    <span className="font-medium">Debe {formatCurrency(amount)}</span>
                  </div>
                  <div className="flex items-center justify-between text-[#6E6E73]">
                    <span>
                      <strong className="font-mono">{resolvedAccount}</strong> {counterpartyName}
                    </span>
                    <span>Haber {formatCurrency(amount)}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between text-[#1D1D1F]">
                    <span>
                      <strong className="font-mono text-[#0071E3]">{resolvedAccount}</strong> {counterpartyName}
                    </span>
                    <span className="font-medium">Debe {formatCurrency(amount)}</span>
                  </div>
                  <div className="flex items-center justify-between text-[#6E6E73]">
                    <span>
                      <strong className="font-mono">572</strong> Bancos c/c
                    </span>
                    <span>Haber {formatCurrency(amount)}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="rounded-xl px-4 py-2 text-[13.5px] font-medium text-[#6E6E73] transition-colors hover:bg-black/[0.05] hover:text-[#1D1D1F]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-xl bg-[#1D7A3F] px-4 py-2 text-[13.5px] font-medium text-white shadow-sm transition-colors hover:bg-[#166534] disabled:opacity-50"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              <span>{isCobro ? 'Confirmar cobro' : 'Confirmar pago'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
