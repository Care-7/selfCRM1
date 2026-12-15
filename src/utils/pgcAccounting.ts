import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import { round2, getIssuedInvoiceTotals } from './finance';
import { getQuarterFromIsoDate, formatAeatDate, formatAeatAmount, escapeCsvCell } from '../services/aeatBooksExportService';
import { matchesClient430TrailingDigits, type OrganizationCustomRules } from './tenantCustomizations';

export const PGC_ACCOUNT_NAMES: Record<string, string> = {
  '100': 'Capital social',
  '102': 'Capital',
  '110': 'Prima de emisión o asunción',
  '112': 'Reserva legal',
  '113': 'Reservas voluntarias',
  '118': 'Aportaciones de socios o propietarios',
  '120': 'Remanente',
  '121': 'Resultados negativos de ejercicios anteriores',
  '129': 'Resultado del ejercicio',
  '170': 'Deudas a largo plazo con entidades de crédito',
  '206': 'Aplicaciones informáticas',
  '210': 'Terrenos y bienes naturales',
  '211': 'Construcciones',
  '213': 'Maquinaria',
  '216': 'Mobiliario',
  '217': 'Equipos para procesos de información',
  '218': 'Elementos de transporte',
  '220': 'Inversiones en terrenos y bienes naturales',
  '221': 'Inversiones en construcciones',
  '230': 'Adaptación de terrenos y bienes naturales',
  '280': 'Amortización acumulada del inmovilizado intangible',
  '281': 'Amortización acumulada del inmovilizado material',
  '282': 'Amortización acumulada de las inversiones inmobiliarias',
  '290': 'Deterioro de valor del inmovilizado intangible',
  '291': 'Deterioro de valor del inmovilizado material',
  '292': 'Deterioro de valor de las inversiones inmobiliarias',
  '300': 'Mercaderías',
  '400': 'Proveedores',
  '407': 'Anticipos a proveedores',
  '410': 'Acreedores por prestaciones de servicios',
  '430': 'Clientes',
  '438': 'Anticipos de clientes',
  '440': 'Deudores',
  '460': 'Anticipos de remuneraciones',
  '465': 'Remuneraciones pendientes de pago',
  '470': 'Hacienda Pública, deudora por diversos conceptos',
  '4700': 'H.P., deudora por IVA a compensar',
  '4709': 'H.P., deudora por devolución de impuestos',
  '472': 'H.P., IVA soportado',
  '473': 'H.P., retenciones y pagos a cuenta',
  '475': 'Hacienda Pública, acreedora por conceptos fiscales',
  '4750': 'H.P., acreedora por IVA (Mod. 303)',
  '4751': 'H.P., acreedora por retenciones practicadas (Mod. 111)',
  '4752': 'H.P., acreedora por impuesto sobre sociedades',
  '476': 'Organismos de la Seguridad Social acreedores',
  '477': 'H.P., IVA repercutido',
  '520': 'Deudas a corto plazo con entidades de crédito',
  '5201': 'Deudas a corto plazo con entidades de crédito',
  '551': 'Cuenta corriente con socios y administradores',
  '570': 'Caja, euros',
  '572': 'Bancos e instituciones de crédito c/c',
  '600': 'Compras de mercaderías',
  '602': 'Compras de otros aprovisionamientos',
  '608': 'Devoluciones de compras y operaciones similares',
  '609': 'Rappels por compras',
  '621': 'Arrendamientos y cánones',
  '622': 'Reparaciones y conservación',
  '623': 'Servicios de profesionales independientes',
  '624': 'Transportes',
  '625': 'Primas de seguros',
  '626': 'Servicios bancarios y similares',
  '627': 'Publicidad, propaganda y relaciones públicas',
  '628': 'Suministros (electricidad, agua, telecomunicaciones)',
  '629': 'Otros servicios',
  '631': 'Otros tributos',
  '640': 'Sueldos y salarios',
  '642': 'Seguridad Social a cargo de la empresa',
  '649': 'Otros gastos sociales',
  '669': 'Otros gastos financieros',
  '700': 'Ventas de mercaderías',
  '705': 'Prestaciones de servicios',
  '708': 'Devoluciones de ventas y operaciones similares',
  '709': 'Rappels sobre ventas',
};

/**
 * Returns the 3-digit official PGC parent account code (stripping dots and spaces).
 * Example: '4300106' -> '430', '572.0.0.01' -> '572', '6220002' -> '622'.
 */
export function getParent3AccountCode(code: string): string {
  const clean = String(code ?? '').replace(/[\s.]+/g, '').trim();
  if (!clean) return '';
  return clean.length >= 3 ? clean.slice(0, 3) : clean;
}

/**
 * Normalizes ContaSol / legacy 7+ digit subaccounts into official Spanish PGC accounts:
 * - Strips dots and spaces ("570.0.0.00" -> "5700000").
 * - Preserves individualized contact/personnel subaccounts intact: clients (430*),
 *   suppliers/creditors (400*, 410*), and personnel (465*) with length > 3.
 * - For all other general PGC accounts, preserves official 4-digit accounts in PGC_ACCOUNT_NAMES
 *   (e.g. 4700, 4709, 4750, 4751, 4752, 5201) and otherwise normalizes to the 3-digit parent
 *   (e.g. 5700000 -> 570, 5720001 -> 572, 6220002 -> 622, 7000002 -> 700, 2210000 -> 221).
 */
export function normalizeToOfficialPgcAccount(rawCode: string): string {
  const clean = String(rawCode ?? '').replace(/[\s.]+/g, '').trim();
  if (!clean || clean.length <= 3) return clean;

  if (
    clean.startsWith('430') ||
    clean.startsWith('400') ||
    clean.startsWith('410') ||
    clean.startsWith('465')
  ) {
    return clean;
  }

  const prefix4 = clean.slice(0, 4);
  if (PGC_ACCOUNT_NAMES[prefix4]) {
    return prefix4;
  }

  return clean.slice(0, 3);
}

export function getPgcAccountName(
  code: string,
  customAccountNames?: Record<string, string>
): string {
  const clean = String(code ?? '').trim();
  if (!clean) return 'Cuenta sin código';
  if (customAccountNames?.[clean]) return customAccountNames[clean];

  if (clean.length > 4) {
    const prefix4 = clean.slice(0, 4);
    if (customAccountNames?.[prefix4]) {
      return `${customAccountNames[prefix4]} (${clean})`;
    }
    const prefix3 = clean.slice(0, 3);
    if (customAccountNames?.[prefix3]) {
      return `${customAccountNames[prefix3]} (${clean})`;
    }
  } else if (clean.length === 4) {
    const prefix3 = clean.slice(0, 3);
    if (customAccountNames?.[prefix3]) {
      return `${customAccountNames[prefix3]} (${clean})`;
    }
  }

  if (PGC_ACCOUNT_NAMES[clean]) return PGC_ACCOUNT_NAMES[clean];

  if (clean.length > 4) {
    const prefix4 = clean.slice(0, 4);
    if (PGC_ACCOUNT_NAMES[prefix4]) {
      return `${PGC_ACCOUNT_NAMES[prefix4]} (${clean})`;
    }
    const prefix3 = clean.slice(0, 3);
    if (PGC_ACCOUNT_NAMES[prefix3]) {
      return `${PGC_ACCOUNT_NAMES[prefix3]} (${clean})`;
    }
  } else if (clean.length === 4) {
    const prefix3 = clean.slice(0, 3);
    if (PGC_ACCOUNT_NAMES[prefix3]) {
      return `${PGC_ACCOUNT_NAMES[prefix3]} (${clean})`;
    }
  }

  if (clean.startsWith('430') || clean.startsWith('43')) return `Clientes (${clean})`;
  if (clean.startsWith('410') || clean.startsWith('400') || clean.startsWith('41') || clean.startsWith('40')) {
    return `Proveedores / Acreedores (${clean})`;
  }
  if (clean.startsWith('6')) return `Gastos (${clean})`;
  if (clean.startsWith('7')) return `Ingresos (${clean})`;
  if (clean.startsWith('4')) return `Cuentas a cobrar / pagar (${clean})`;
  return `Cuenta ${clean}`;
}

/**
 * Internal helper to compute the next free sequential PGC subaccount code for a given prefix
 * (e.g., '410', '400', '430'), inspecting both existing contacts and any extra used account codes
 * from the General Ledger or manual journal entries.
 */
function generateNextSequentialSubaccount(
  prefix: string,
  existingContacts: Contact[],
  extraUsedAccountCodes: string[] = []
): string {
  const safeContacts = Array.isArray(existingContacts) ? existingContacts : [];
  const safeExtra = Array.isArray(extraUsedAccountCodes) ? extraUsedAccountCodes : [];

  const existingCodeSet = new Set<string>();
  const lengthCounts = new Map<number, number>();
  let maxSuffix = 0;

  const inspectCode = (raw?: string | null) => {
    const cleanCode = String(raw ?? '').trim();
    if (!cleanCode) return;
    existingCodeSet.add(cleanCode);

    if (
      cleanCode.startsWith(prefix) &&
      cleanCode.length > prefix.length &&
      /^\d+$/.test(cleanCode)
    ) {
      const suffixStr = cleanCode.slice(prefix.length);
      const suffixVal = parseInt(suffixStr, 10);
      if (Number.isFinite(suffixVal) && suffixVal > maxSuffix) {
        maxSuffix = suffixVal;
      }
      lengthCounts.set(cleanCode.length, (lengthCounts.get(cleanCode.length) ?? 0) + 1);
    }
  };

  for (const contact of safeContacts) {
    inspectCode(contact?.accountCode);
  }
  for (const extra of safeExtra) {
    inspectCode(extra);
  }

  // Detect modal digit length for this prefix (tie-break to larger length); default to 8 digits
  let totalLength = 8;
  let bestCount = 0;
  for (const [len, count] of lengthCounts.entries()) {
    if (count > bestCount || (count === bestCount && len > totalLength)) {
      bestCount = count;
      totalLength = len;
    }
  }

  const suffixLength = Math.max(1, totalLength - prefix.length);
  let nextNum = maxSuffix + 1;
  let candidate = `${prefix}${String(nextNum).padStart(suffixLength, '0')}`;

  while (existingCodeSet.has(candidate)) {
    nextNum += 1;
    candidate = `${prefix}${String(nextNum).padStart(suffixLength, '0')}`;
  }

  return candidate;
}

/**
 * Deterministically generates the next free PGC supplier/creditor subaccount code.
 * Uses prefix '400' for merchandise purchases (pgcExpenseCode === '600') and '410' otherwise.
 * Preserves the digit length of existing subaccounts under that prefix (defaulting to 8 digits, e.g. 41000001)
 * and avoids collisions with both existing suppliers and any codes already used in manual journal entries.
 */
export function generateNextSupplierAccountCode(
  existingSuppliers: Contact[],
  pgcExpenseCode?: string,
  extraUsedAccountCodes: string[] = []
): string {
  const prefix = String(pgcExpenseCode ?? '').trim() === '600' ? '400' : '410';
  return generateNextSequentialSubaccount(prefix, existingSuppliers, extraUsedAccountCodes);
}

/**
 * Deterministically generates the next free PGC client subaccount code (prefix '430').
 * Preserves the digit length of existing 430* subaccounts (defaulting to 8 digits, e.g. 43000001)
 * and avoids collisions with existing clients and manual journal entries.
 */
export function generateNextClientAccountCode(
  existingClients: Contact[],
  extraUsedAccountCodes: string[] = []
): string {
  return generateNextSequentialSubaccount('430', existingClients, extraUsedAccountCodes);
}

export interface PgcJournalLine {
  accountCode: string;
  accountName: string;
  debe: number;
  haber: number;
}

export interface PgcJournalEntry {
  id: string;
  entryNumber: number;
  date: string; // YYYY-MM-DD
  concept: string;
  documentNumber: string;
  sourceType: 'emitida' | 'cobro' | 'recibida' | 'pago' | 'manual' | 'imported';
  sourceRecordId?: string;
  activity: string;
  activityId?: string;
  lines: PgcJournalLine[];
  totalDebe: number;
  totalHaber: number;
  isBalanced: boolean;
  isManual?: boolean;
}

export interface PgcTrialBalanceRow {
  accountCode: string;
  accountName: string;
  sumDebit: number;
  sumCredit: number;
  debitBalance: number;
  creditBalance: number;
}

export interface PgcTrialBalance {
  rows: PgcTrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  totalDebitBalance: number;
  totalCreditBalance: number;
  isBalanced: boolean;
}

export interface PgcProfitAndLossBreakdownItem {
  code: string;
  name: string;
  amount: number;
  subAccounts?: Array<{ code: string; name: string; amount: number }>;
}

export interface PgcProfitAndLoss {
  operatingRevenue: number;
  operatingExpenses: number;
  netOperatingProfit: number;
  netMarginPct: number;
  revenueBreakdown: PgcProfitAndLossBreakdownItem[];
  expenseBreakdown: PgcProfitAndLossBreakdownItem[];
}

export interface PgcBalanceSheetSubAccount {
  accountCode: string;
  accountName: string;
  amount: number;
}

export interface PgcBalanceSheetItem {
  code: string; // Código de epígrafe PGC (ej. 'ANC-III', 'AC-III', 'PN-V', 'PC-V') o cuenta principal
  epigrafe: string; // Numeración romana oficial PGC (ej. 'I.', 'II.', 'III.', 'V.', 'VII.')
  label: string; // Denominación oficial del epígrafe PGC
  amount: number;
  accounts?: PgcBalanceSheetSubAccount[]; // Desglose de cuentas PGC agrupadas en este epígrafe
}

export interface PgcBalanceSheet {
  activoNoCorriente: PgcBalanceSheetItem[];
  totalActivoNoCorriente: number;
  activoCorriente: PgcBalanceSheetItem[];
  totalActivoCorriente: number;
  totalActivo: number;
  patrimonioNeto: PgcBalanceSheetItem[];
  totalPatrimonioNeto: number;
  pasivoNoCorriente: PgcBalanceSheetItem[];
  totalPasivoNoCorriente: number;
  pasivoCorriente: PgcBalanceSheetItem[];
  totalPasivoCorriente: number;
  totalPasivoYPatrimonio: number;
  isBalanced: boolean;
}

export interface PgcFinancialRatios {
  liquidezGeneral: number; // Activo Corriente / Pasivo Corriente
  margenNetoPct: number; // Beneficio neto / Ingresos * 100
  periodoMedioCobroDias: number; // (Clientes / FacturacionTotal) * 365
  periodoMedioPagoDias: number; // (Proveedores / GastosTotal) * 365
  endeudamientoPct: number; // Total Pasivo / Total Activo * 100
}

export type PgcAccountingPeriod = 'ALL' | '1T' | '2T' | '3T' | '4T';

export interface PgcAccountingSnapshot {
  year: number;
  period: PgcAccountingPeriod;
  activityFilter: ActivityFilter;
  journalEntries: PgcJournalEntry[];
  allYearJournalEntries?: PgcJournalEntry[];
  trialBalance: PgcTrialBalance;
  profitAndLoss: PgcProfitAndLoss;
  balanceSheet: PgcBalanceSheet;
  financialRatios: PgcFinancialRatios;
}

export interface GenerateAccountingParams {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  year?: number;
  period?: 'ALL' | '1T' | '2T' | '3T' | '4T';
  activityFilter?: ActivityFilter;
  clients?: Contact[];
  suppliers?: Contact[];
  manualEntries?: ManualJournalEntry[];
  groupByParent3?: boolean;
  customRules?: OrganizationCustomRules;
}

export interface PgcLedgerMovement {
  id: string;
  entryId: string;
  entryNumber: number;
  date: string;
  concept: string;
  documentNumber: string;
  sourceType: 'emitida' | 'cobro' | 'recibida' | 'pago' | 'manual' | 'imported';
  sourceRecordId?: string;
  isManual?: boolean;
  debe: number;
  haber: number;
  runningBalance: number;
  balanceType: 'D' | 'H' | 'C';
  signedBalance: number;
}

export interface PgcLedgerAccount {
  accountCode: string;
  accountName: string;
  movements: PgcLedgerMovement[];
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  closingBalanceType: 'D' | 'H' | 'C';
}

export interface PgcGeneralLedger {
  accounts: PgcLedgerAccount[];
  accountMap: Record<string, PgcLedgerAccount>;
  totalDebitAll: number;
  totalCreditAll: number;
}

export interface GenerateLedgerOptions {
  accountCode?: string;
  search?: string;
  groupByParent3?: boolean;
  customAccountNames?: Record<string, string>;
}

/**
 * Deterministically generates all PGC double-entry journal entries from issued and received invoices.
 * Strictly excludes proformas and albaranes.
 * Implements NRV 12ª (non-deductible VAT as greater expense in group 6).
 */
export function generatePgcJournalEntries(
  issuedInvoices: IssuedInvoice[],
  receivedInvoices: ReceivedInvoice[],
  activityFilter: ActivityFilter = 'Todas las actividades',
  clients?: Contact[],
  suppliers?: Contact[],
  manualEntries?: ManualJournalEntry[],
  customRules?: OrganizationCustomRules
): PgcJournalEntry[] {
  const rawEntries: Omit<PgcJournalEntry, 'entryNumber'>[] = [];

  // 1. Process Issued Invoices (only normal and rectificativa, strictly excluding drafts/Borrador)
  const fiscalIssued = issuedInvoices.filter((inv) => {
    if (inv.documentType === 'proforma' || inv.documentType === 'albaran') return false;
    if (inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') return false;
    if (inv.status === 'Borrador') return false;
    if (activityFilter !== 'Todas las actividades' && inv.activity !== activityFilter && inv.activityId !== activityFilter) {
      return false;
    }
    return true;
  });

  for (const inv of fiscalIssued) {
    const computedTotals =
      inv.taxBase == null || inv.totalAmount == null
        ? getIssuedInvoiceTotals(inv)
        : null;
    const taxBase = inv.taxBase != null ? Number(inv.taxBase) : (computedTotals?.baseImponible ?? 0);
    const vatTotal = inv.vatTotal != null ? Number(inv.vatTotal) : (computedTotals?.ivaAmount ?? 0);
    const irpfTotal = inv.irpfTotal != null ? Number(inv.irpfTotal) : (computedTotals?.irpfAmount ?? 0);
    const totalAmount = inv.totalAmount != null ? Number(inv.totalAmount) : (computedTotals?.total ?? 0);

    let clientAccountCode = '430';
    let clientAccountName = getPgcAccountName('430');
    if (clients && clients.length > 0) {
      const matchedClient = clients.find(
        (c) =>
          (inv.clientId && c.id === inv.clientId) ||
          (inv.clientNif && c.nif && c.nif.trim().toUpperCase() === inv.clientNif.trim().toUpperCase()) ||
          (inv.clientName && c.name.trim().toLowerCase() === inv.clientName.trim().toLowerCase())
      );
      if (matchedClient?.accountCode) {
        clientAccountCode = matchedClient.accountCode.trim();
        clientAccountName = `${clientAccountCode} - ${inv.clientName || matchedClient.name}`;
      }
    }

    const lines: PgcJournalLine[] = [];

    if (totalAmount >= 0) {
      // Normal positive invoice
      lines.push({
        accountCode: clientAccountCode,
        accountName: clientAccountName,
        debe: round2(totalAmount),
        haber: 0,
      });

      if (irpfTotal > 0) {
        lines.push({
          accountCode: '473',
          accountName: getPgcAccountName('473'),
          debe: round2(irpfTotal),
          haber: 0,
        });
      }

      const salesAccount = inv.activity?.toLowerCase().includes('comunidades') ? '705' : '705';
      lines.push({
        accountCode: salesAccount,
        accountName: getPgcAccountName(salesAccount),
        debe: 0,
        haber: round2(taxBase),
      });

      if (vatTotal > 0) {
        lines.push({
          accountCode: '477',
          accountName: getPgcAccountName('477'),
          debe: 0,
          haber: round2(vatTotal),
        });
      }
    } else {
      // Rectificativa / Negative credit note
      // Invert entries to keep positive values and perfect balance
      const absBase = round2(Math.abs(taxBase));
      const absVat = round2(Math.abs(vatTotal));
      const absTotal = round2(Math.abs(totalAmount));
      const absIrpf = round2(Math.abs(irpfTotal));

      const salesAccount = '705';
      lines.push({
        accountCode: salesAccount,
        accountName: getPgcAccountName(salesAccount),
        debe: absBase,
        haber: 0,
      });

      if (absVat > 0) {
        lines.push({
          accountCode: '477',
          accountName: getPgcAccountName('477'),
          debe: absVat,
          haber: 0,
        });
      }

      lines.push({
        accountCode: clientAccountCode,
        accountName: clientAccountName,
        debe: 0,
        haber: absTotal,
      });

      if (absIrpf > 0) {
        lines.push({
          accountCode: '473',
          accountName: getPgcAccountName('473'),
          debe: 0,
          haber: absIrpf,
        });
      }
    }

    const totalDebe = round2(lines.reduce((s, l) => s + l.debe, 0));
    const totalHaber = round2(lines.reduce((s, l) => s + l.haber, 0));

    rawEntries.push({
      id: `entry-inv-${inv.id}`,
      date: inv.issueDate,
      concept: `Emisión ${inv.documentType === 'rectificativa' ? 'Factura Rectificativa' : 'Factura'} ${inv.number}`,
      documentNumber: inv.number,
      sourceType: 'emitida',
      sourceRecordId: inv.id,
      activity: inv.activity,
      activityId: inv.activityId,
      lines,
      totalDebe,
      totalHaber,
      isBalanced: Math.abs(totalDebe - totalHaber) < 0.01,
    });

    // Collection entry if paid
    if (inv.status === 'Cobrada') {
      const isNegative = totalAmount < 0;
      const amount = round2(Math.abs(totalAmount));

      const cobroLines: PgcJournalLine[] = !isNegative
        ? [
            {
              accountCode: '572',
              accountName: getPgcAccountName('572'),
              debe: amount,
              haber: 0,
            },
            {
              accountCode: clientAccountCode,
              accountName: clientAccountName,
              debe: 0,
              haber: amount,
            },
          ]
        : [
            {
              accountCode: clientAccountCode,
              accountName: clientAccountName,
              debe: amount,
              haber: 0,
            },
            {
              accountCode: '572',
              accountName: getPgcAccountName('572'),
              debe: 0,
              haber: amount,
            },
          ];

      rawEntries.push({
        id: `entry-pay-${inv.id}`,
        date: inv.paidAt ? inv.paidAt.slice(0, 10) : inv.issueDate,
        concept: `Cobro ${inv.number} en cuenta bancaria`,
        documentNumber: inv.number,
        sourceType: 'cobro',
        sourceRecordId: inv.id,
        activity: inv.activity,
        activityId: inv.activityId,
        lines: cobroLines,
        totalDebe: amount,
        totalHaber: amount,
        isBalanced: true,
      });
    }
  }

  // 2. Process Received Invoices / Expenses
  const fiscalReceived = receivedInvoices.filter((exp) => {
    if (activityFilter !== 'Todas las actividades' && exp.activity !== activityFilter && exp.activityId !== activityFilter) {
      return false;
    }
    return true;
  });

  for (const exp of fiscalReceived) {
    const fiscalDate = exp.accountingDate || exp.issueDate || '';
    const base = Number(exp.baseAmount ?? 0);
    const vatRate = Number(exp.ivaRate ?? 21);
    const rawVat = round2((base * vatRate) / 100);

    const deductibleVatPct = exp.deductibleVatPct != null ? Number(exp.deductibleVatPct) : 100;
    const deductibleVat = round2((rawVat * deductibleVatPct) / 100);
    // NRV 12ª PGC: Non-deductible VAT is recognized as higher expense in group 6
    const nonDeductibleVat = round2(rawVat - deductibleVat);
    const expenseAmount = round2(base + nonDeductibleVat);

    const irpfRate = Number(exp.irpfRetainedRate ?? 0);
    const irpfAmount = round2((base * irpfRate) / 100);
    const totalPayable = round2(base + rawVat - irpfAmount);

    let supplierAccountCode = '410';
    let supplierAccountName = getPgcAccountName('410');
    if (suppliers && suppliers.length > 0) {
      const matchedSupplier = suppliers.find(
        (s) =>
          (exp.supplierId && s.id === exp.supplierId) ||
          (exp.supplierNif && s.nif && s.nif.trim().toUpperCase() === exp.supplierNif.trim().toUpperCase()) ||
          (exp.supplierName && s.name.trim().toLowerCase() === exp.supplierName.trim().toLowerCase())
      );
      if (matchedSupplier?.accountCode) {
        supplierAccountCode = matchedSupplier.accountCode.trim();
        supplierAccountName = `${supplierAccountCode} - ${exp.supplierName || matchedSupplier.name}`;
      }
    }

    const expenseCategory = exp.pgcAccountCode || '629';
    const lines: PgcJournalLine[] = [];

    lines.push({
      accountCode: expenseCategory,
      accountName: getPgcAccountName(expenseCategory),
      debe: expenseAmount,
      haber: 0,
    });

    if (deductibleVat > 0) {
      lines.push({
        accountCode: '472',
        accountName: getPgcAccountName('472'),
        debe: deductibleVat,
        haber: 0,
      });
    }

    lines.push({
      accountCode: supplierAccountCode,
      accountName: supplierAccountName,
      debe: 0,
      haber: totalPayable,
    });

    if (irpfAmount > 0) {
      lines.push({
        accountCode: '4751',
        accountName: getPgcAccountName('4751'),
        debe: 0,
        haber: irpfAmount,
      });
    }

    const totalDebe = round2(lines.reduce((s, l) => s + l.debe, 0));
    const totalHaber = round2(lines.reduce((s, l) => s + l.haber, 0));

    rawEntries.push({
      id: `entry-exp-${exp.id}`,
      date: fiscalDate,
      concept: `Registro gasto ${exp.number} · ${exp.concept || exp.supplierName}`,
      documentNumber: exp.number,
      sourceType: 'recibida',
      sourceRecordId: exp.id,
      activity: exp.activity,
      activityId: exp.activityId,
      lines,
      totalDebe,
      totalHaber,
      isBalanced: Math.abs(totalDebe - totalHaber) < 0.01,
    });

    // Payment entry if paid
    if (exp.paymentStatus === 'paid') {
      const paymentDate = exp.paidAt ? exp.paidAt.slice(0, 10) : fiscalDate;
      const pagoLines: PgcJournalLine[] = [
        {
          accountCode: supplierAccountCode,
          accountName: supplierAccountName,
          debe: totalPayable,
          haber: 0,
        },
        {
          accountCode: '572',
          accountName: getPgcAccountName('572'),
          debe: 0,
          haber: totalPayable,
        },
      ];

      rawEntries.push({
        id: `entry-exppay-${exp.id}`,
        date: paymentDate,
        concept: `Pago gasto ${exp.number} por banco`,
        documentNumber: exp.number,
        sourceType: 'pago',
        sourceRecordId: exp.id,
        activity: exp.activity,
        activityId: exp.activityId,
        lines: pagoLines,
        totalDebe: totalPayable,
        totalHaber: totalPayable,
        isBalanced: true,
      });
    }
  }

  // 3. Process Manual and Imported Journal Entries
  if (manualEntries && manualEntries.length > 0) {
    for (const me of manualEntries) {
      if (activityFilter !== 'Todas las actividades') {
        if (me.activity && me.activity !== activityFilter && me.activityId !== activityFilter) {
          continue;
        }
      }

      const safeRawLines = Array.isArray(me.lines) ? me.lines : [];
      const safeClients = Array.isArray(clients) ? clients : [];
      const customNames = customRules?.customAccountNames;
      const lines: PgcJournalLine[] = safeRawLines.map((l) => {
        const rawCode = String(l?.accountCode ?? l?.account_code ?? '').trim();
        const cleanRaw = rawCode.replace(/[\s.]/g, '');
        const code = rawCode
          ? customNames?.[cleanRaw]
            ? cleanRaw
            : normalizeToOfficialPgcAccount(rawCode)
          : '';
        const rawName = String(l?.accountName ?? l?.account_name ?? '').trim();
        let resolvedName =
          (code && customNames?.[code]) ||
          (code && code !== rawCode && PGC_ACCOUNT_NAMES[code]
            ? PGC_ACCOUNT_NAMES[code]
            : rawName || (code ? getPgcAccountName(code, customNames) : ''));

        if (customRules?.client430LeadingNumberMapping && code.startsWith('430') && code.length > 3 && safeClients.length > 0) {
          const matchedClient =
            safeClients.find(
              (c) => String(c.accountCode ?? '').replace(/[\s.]/g, '').trim() === code
            ) || safeClients.find((c) => matchesClient430TrailingDigits(code, c.name));
          if (matchedClient) {
            resolvedName = `${code} · ${matchedClient.name}`;
          }
        }

        return {
          accountCode: code,
          accountName: resolvedName,
          debe: round2(Number(l?.debe ?? l?.debit) || 0),
          haber: round2(Number(l?.haber ?? l?.credit) || 0),
        };
      });

      const totalDebe = round2(lines.reduce((s, l) => s + l.debe, 0));
      const totalHaber = round2(lines.reduce((s, l) => s + l.haber, 0));

      rawEntries.push({
        id: me.id,
        date: me.date || me.entryDate || '',
        concept: me.concept,
        documentNumber: me.documentNumber || '',
        sourceType: me.source || me.sourceType || 'manual',
        sourceRecordId: me.id,
        activity: me.activity || '',
        activityId: me.activityId,
        lines,
        totalDebe,
        totalHaber,
        isBalanced: Math.abs(totalDebe - totalHaber) < 0.01,
        isManual: true,
      });
    }
  }

  // Sort chronologically ascending and assign entry numbers
  rawEntries.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    return a.id.localeCompare(b.id);
  });

  return rawEntries.map((entry, idx) => ({
    ...entry,
    entryNumber: idx + 1,
  }));
}

function getYtdQuartersForPeriod(period: PgcAccountingPeriod): Array<'1T' | '2T' | '3T' | '4T'> {
  if (period === '1T') return ['1T'];
  if (period === '2T') return ['1T', '2T'];
  if (period === '3T') return ['1T', '2T', '3T'];
  return ['1T', '2T', '3T', '4T'];
}

function buildTrialBalanceRows(
  entries: PgcJournalEntry[],
  groupByParent3 = false,
  customAccountNames?: Record<string, string>
): PgcTrialBalanceRow[] {
  const accountMap = new Map<string, { sumDebit: number; sumCredit: number; richName?: string }>();

  for (const entry of entries) {
    for (const line of entry.lines) {
      const rawCode = String(line.accountCode ?? '').trim();
      if (!rawCode) continue;
      const code = groupByParent3 ? getParent3AccountCode(rawCode) : rawCode;
      if (!code) continue;
      const current = accountMap.get(code) || { sumDebit: 0, sumCredit: 0 };
      current.sumDebit = round2(current.sumDebit + line.debe);
      current.sumCredit = round2(current.sumCredit + line.haber);
      // Preserve enriched contact subaccount label (e.g. "4300001 - Comunidad Alcalá") when not grouped by 3 digits
      if (!groupByParent3) {
        const lineName = String(line.accountName ?? '').trim();
        if (!current.richName && lineName && lineName.includes(' - ')) {
          current.richName = lineName;
        }
      }
      accountMap.set(code, current);
    }
  }

  const sortedCodes = Array.from(accountMap.keys()).sort();
  return sortedCodes.map((code) => {
    const acc = accountMap.get(code)!;
    const debitBalance = acc.sumDebit > acc.sumCredit ? round2(acc.sumDebit - acc.sumCredit) : 0;
    const creditBalance = acc.sumCredit > acc.sumDebit ? round2(acc.sumCredit - acc.sumDebit) : 0;

    return {
      accountCode: code,
      accountName:
        customAccountNames?.[code] ||
        (groupByParent3
          ? getPgcAccountName(code, customAccountNames)
          : acc.richName || getPgcAccountName(code, customAccountNames)),
      sumDebit: acc.sumDebit,
      sumCredit: acc.sumCredit,
      debitBalance,
      creditBalance,
    };
  });
}

/**
 * Groups an existing Trial Balance into official 3-digit parent PGC accounts, preserving strict balance.
 */
export function groupTrialBalanceByParent3(trialBalance: PgcTrialBalance): PgcTrialBalance {
  const grouped = new Map<string, { sumDebit: number; sumCredit: number }>();

  for (const row of trialBalance.rows) {
    const parent3 = getParent3AccountCode(row.accountCode);
    if (!parent3) continue;
    const cur = grouped.get(parent3) || { sumDebit: 0, sumCredit: 0 };
    cur.sumDebit = round2(cur.sumDebit + row.sumDebit);
    cur.sumCredit = round2(cur.sumCredit + row.sumCredit);
    grouped.set(parent3, cur);
  }

  const rows: PgcTrialBalanceRow[] = Array.from(grouped.keys())
    .sort()
    .map((code) => {
      const acc = grouped.get(code)!;
      const debitBalance = acc.sumDebit > acc.sumCredit ? round2(acc.sumDebit - acc.sumCredit) : 0;
      const creditBalance = acc.sumCredit > acc.sumDebit ? round2(acc.sumCredit - acc.sumDebit) : 0;
      return {
        accountCode: code,
        accountName: getPgcAccountName(code),
        sumDebit: acc.sumDebit,
        sumCredit: acc.sumCredit,
        debitBalance,
        creditBalance,
      };
    });

  const totalDebit = round2(rows.reduce((s, r) => s + r.sumDebit, 0));
  const totalCredit = round2(rows.reduce((s, r) => s + r.sumCredit, 0));
  const totalDebitBalance = round2(rows.reduce((s, r) => s + r.debitBalance, 0));
  const totalCreditBalance = round2(rows.reduce((s, r) => s + r.creditBalance, 0));

  return {
    rows,
    totalDebit,
    totalCredit,
    totalDebitBalance,
    totalCreditBalance,
    isBalanced:
      Math.abs(totalDebit - totalCredit) < 0.02 &&
      Math.abs(totalDebitBalance - totalCreditBalance) < 0.02,
  };
}

interface EpigrafeDef {
  code: string;
  epigrafe: string;
  label: string;
}

const ANC_EPIGRAFES: EpigrafeDef[] = [
  { code: 'ANC-I', epigrafe: 'I.', label: 'Inmovilizado intangible' },
  { code: 'ANC-II', epigrafe: 'II.', label: 'Inmovilizado material' },
  { code: 'ANC-III', epigrafe: 'III.', label: 'Inversiones inmobiliarias' },
  { code: 'ANC-IV', epigrafe: 'IV.', label: 'Inversiones en empresas del grupo y asociadas a largo plazo' },
  { code: 'ANC-V', epigrafe: 'V.', label: 'Inversiones financieras a largo plazo' },
  { code: 'ANC-VI', epigrafe: 'VI.', label: 'Activos por impuesto diferido' },
];

const AC_EPIGRAFES: EpigrafeDef[] = [
  { code: 'AC-I', epigrafe: 'I.', label: 'Activos no corrientes mantenidos para la venta' },
  { code: 'AC-II', epigrafe: 'II.', label: 'Existencias' },
  { code: 'AC-III', epigrafe: 'III.', label: 'Deudores comerciales y otras cuentas a cobrar' },
  { code: 'AC-IV', epigrafe: 'IV.', label: 'Inversiones en empresas del grupo y asociadas a corto plazo' },
  { code: 'AC-V', epigrafe: 'V.', label: 'Inversiones financieras a corto plazo' },
  { code: 'AC-VI', epigrafe: 'VI.', label: 'Periodificaciones a corto plazo' },
  { code: 'AC-VII', epigrafe: 'VII.', label: 'Efectivo y otros activos líquidos equivalentes' },
];

const PN_EPIGRAFES: EpigrafeDef[] = [
  { code: 'PN-I', epigrafe: 'I.', label: 'Capital' },
  { code: 'PN-II', epigrafe: 'II.', label: 'Prima de emisión' },
  { code: 'PN-III', epigrafe: 'III.', label: 'Reservas' },
  { code: 'PN-IV', epigrafe: 'IV.', label: '(Acciones y participaciones en patrimonio propias)' },
  { code: 'PN-V', epigrafe: 'V.', label: 'Resultados de ejercicios anteriores' },
  { code: 'PN-VI', epigrafe: 'VI.', label: 'Otras aportaciones de socios' },
  { code: 'PN-VII', epigrafe: 'VII.', label: 'Resultado del ejercicio' },
  { code: 'PN-VIII', epigrafe: 'VIII.', label: '(Dividendo a cuenta)' },
  { code: 'PN-IX', epigrafe: 'IX.', label: 'Ajustes por cambios de valor y subvenciones' },
];

const PNC_EPIGRAFES: EpigrafeDef[] = [
  { code: 'PNC-I', epigrafe: 'I.', label: 'Provisiones a largo plazo' },
  { code: 'PNC-II', epigrafe: 'II.', label: 'Deudas a largo plazo' },
  { code: 'PNC-III', epigrafe: 'III.', label: 'Deudas con empresas del grupo y asociadas a largo plazo' },
  { code: 'PNC-IV', epigrafe: 'IV.', label: 'Pasivos por impuesto diferido' },
  { code: 'PNC-V', epigrafe: 'V.', label: 'Periodificaciones a largo plazo' },
];

const PC_EPIGRAFES: EpigrafeDef[] = [
  { code: 'PC-I', epigrafe: 'I.', label: 'Pasivos vinculados con activos no corrientes mantenidos para la venta' },
  { code: 'PC-II', epigrafe: 'II.', label: 'Provisiones a corto plazo' },
  { code: 'PC-III', epigrafe: 'III.', label: 'Deudas a corto plazo' },
  { code: 'PC-IV', epigrafe: 'IV.', label: 'Deudas con empresas del grupo y asociadas a corto plazo' },
  { code: 'PC-V', epigrafe: 'V.', label: 'Acreedores comerciales y otras cuentas a pagar' },
  { code: 'PC-VI', epigrafe: 'VI.', label: 'Periodificaciones a corto plazo' },
];

function startsWithAny(code: string, prefixes: string[]): boolean {
  return prefixes.some((p) => code.startsWith(p));
}

/**
 * Builds an official Spanish PGC Balance Sheet (RD 1514/2007 & RD 1515/2007)
 * from YTD cumulative trial balance rows, guaranteeing Activo === Patrimonio Neto + Pasivo.
 */
function buildPgcBalanceSheet(ytdTrialRows: PgcTrialBalanceRow[]): {
  balanceSheet: PgcBalanceSheet;
  totalClientDebitYtd: number;
  totalProvCreditYtd: number;
} {
  const buckets = new Map<string, Map<string, PgcBalanceSheetSubAccount>>();

  const addToBucket = (
    epigrafeCode: string,
    accountCode: string,
    accountName: string,
    amount: number
  ) => {
    const cleanAmt = round2(amount);
    if (cleanAmt === 0) return;
    let map = buckets.get(epigrafeCode);
    if (!map) {
      map = new Map<string, PgcBalanceSheetSubAccount>();
      buckets.set(epigrafeCode, map);
    }
    const existing = map.get(accountCode);
    if (existing) {
      const merged = round2(existing.amount + cleanAmt);
      if (merged === 0) {
        map.delete(accountCode);
      } else {
        existing.amount = merged;
      }
    } else {
      map.set(accountCode, { accountCode, accountName, amount: cleanAmt });
    }
  };

  // Compute YTD net operating profit from Groups 6 & 7 (using net balances so returns/rappels 608/609/708/709 are exact)
  const ytdRevenue = round2(
    ytdTrialRows
      .filter((r) => r.accountCode.startsWith('7'))
      .reduce((s, r) => s + (r.creditBalance - r.debitBalance), 0)
  );
  const ytdExpenses = round2(
    ytdTrialRows
      .filter((r) => r.accountCode.startsWith('6'))
      .reduce((s, r) => s + (r.debitBalance - r.creditBalance), 0)
  );
  const ytdNetProfit = round2(ytdRevenue - ytdExpenses);
  if (ytdNetProfit !== 0) {
    addToBucket('PN-VII', '129', getPgcAccountName('129'), ytdNetProfit);
  }

  // Group all Balance Sheet accounts (excluding Groups 6 & 7) by 3-digit parent PGC account BEFORE classifying.
  // This ensures subaccounts (e.g. 430xxxx, 410xxxx, 400xxxx, 570xxxx, 572xxxx) consolidate cleanly into
  // one parent line and 410/400 never split across Activo Corriente and Pasivo Corriente.
  const parentAggMap = new Map<string, { sumDebit: number; sumCredit: number }>();
  for (const r of ytdTrialRows) {
    const parent3 = getParent3AccountCode(r.accountCode);
    if (!parent3 || parent3.startsWith('6') || parent3.startsWith('7')) continue;
    const cur = parentAggMap.get(parent3) || { sumDebit: 0, sumCredit: 0 };
    cur.sumDebit = round2(cur.sumDebit + r.sumDebit);
    cur.sumCredit = round2(cur.sumCredit + r.sumCredit);
    parentAggMap.set(parent3, cur);
  }

  // Track net VAT (472 vs 477) and commercial balances for ratios
  let sum472Net = 0;
  let sum477Net = 0;
  let totalClientDebitYtd = 0;
  let totalProvCreditYtd = 0;

  const sortedParentCodes = Array.from(parentAggMap.keys()).sort();
  for (const code of sortedParentCodes) {
    const agg = parentAggMap.get(code)!;
    const netDebit = round2(agg.sumDebit - agg.sumCredit);
    const netCredit = round2(agg.sumCredit - agg.sumDebit);
    if (netDebit === 0 && netCredit === 0) continue;

    const debitBalance = netDebit > 0 ? netDebit : 0;
    const creditBalance = netCredit > 0 ? netCredit : 0;
    const accountName = getPgcAccountName(code);

    // Net VAT accounts (472 and 477) are offset into 470 (AC-III) or 475 (PC-V)
    if (code === '472') {
      sum472Net = round2(sum472Net + netDebit);
      continue;
    }
    if (code === '477') {
      sum477Net = round2(sum477Net + netCredit);
      continue;
    }

    // Account 410 (Acreedores por prestaciones de servicios) & 400 (Proveedores):
    // Classify in Pasivo Corriente (PC-V) when net credit; ONLY if aggregated net balance is strictly debit,
    // reclassify into Activo Corriente -> II. Existencias / Anticipos a proveedores (407) — never into AC-III.
    if (code === '410' || code === '400') {
      if (creditBalance > 0) {
        addToBucket('PC-V', code, accountName, creditBalance);
        totalProvCreditYtd = round2(totalProvCreditYtd + creditBalance);
      } else if (debitBalance > 0) {
        addToBucket('AC-II', '407', getPgcAccountName('407'), debitBalance);
      }
      continue;
    }

    // Track 430-436 client debit & other 40/41 (excl. 407) supplier credit for PMC/PMP ratios
    if (startsWithAny(code, ['430', '431', '432', '433', '434', '435', '436']) && debitBalance > 0) {
      totalClientDebitYtd = round2(totalClientDebitYtd + debitBalance);
    }
    if ((code.startsWith('40') || code.startsWith('41')) && code !== '407' && creditBalance > 0) {
      totalProvCreditYtd = round2(totalProvCreditYtd + creditBalance);
    }

    // --- ACTIVO NO CORRIENTE (A) ---
    if (startsWithAny(code, ['20', '280', '290'])) {
      addToBucket('ANC-I', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['21', '23', '281', '291'])) {
      addToBucket('ANC-II', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['22', '282', '292'])) {
      addToBucket('ANC-III', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['24', '293', '294', '295'])) {
      addToBucket('ANC-IV', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['25', '26', '296', '297', '298'])) {
      addToBucket('ANC-V', code, accountName, netDebit);
      continue;
    }
    if (code.startsWith('2')) {
      addToBucket('ANC-II', code, accountName, netDebit);
      continue;
    }
    if (code === '474') {
      if (debitBalance > 0) addToBucket('ANC-VI', code, accountName, debitBalance);
      if (creditBalance > 0) addToBucket('PNC-IV', code, accountName, creditBalance);
      continue;
    }

    // --- PATRIMONIO NETO (A) & PASIVO NO CORRIENTE (B) ---
    if (startsWithAny(code, ['100', '101', '102', '103', '104'])) {
      addToBucket('PN-I', code, accountName, netCredit);
      continue;
    }
    if (startsWithAny(code, ['108', '109'])) {
      addToBucket('PN-IV', code, accountName, netCredit);
      continue;
    }
    if (code === '110') {
      addToBucket('PN-II', code, accountName, netCredit);
      continue;
    }
    if (code === '118') {
      addToBucket('PN-VI', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('11')) {
      addToBucket('PN-III', code, accountName, netCredit);
      continue;
    }
    if (code === '120' || code === '121') {
      addToBucket('PN-V', code, accountName, netCredit);
      continue;
    }
    if (code === '129') {
      addToBucket('PN-VII', code, accountName, netCredit);
      continue;
    }
    if (code === '557') {
      addToBucket('PN-VIII', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('13')) {
      addToBucket('PN-IX', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('14')) {
      addToBucket('PNC-I', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('16')) {
      addToBucket('PNC-III', code, accountName, netCredit);
      continue;
    }
    if (code === '181') {
      addToBucket('PNC-V', code, accountName, netCredit);
      continue;
    }
    if (startsWithAny(code, ['15', '17', '18'])) {
      addToBucket('PNC-II', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('1')) {
      addToBucket('PN-III', code, accountName, netCredit);
      continue;
    }
    if (code === '479') {
      addToBucket('PNC-IV', code, accountName, netCredit);
      continue;
    }

    // --- ACTIVO CORRIENTE (B) & PASIVO CORRIENTE (C) ---
    if (startsWithAny(code, ['580', '581', '582', '583', '584', '599'])) {
      addToBucket('AC-I', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['585', '586', '587', '588', '589'])) {
      addToBucket('PC-I', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('3') || code === '407') {
      addToBucket('AC-II', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['437', '490', '493'])) {
      addToBucket('AC-III', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['499', '529'])) {
      addToBucket('PC-II', code, accountName, netCredit);
      continue;
    }
    if (code === '480' || code === '567') {
      addToBucket('AC-VI', code, accountName, netDebit);
      continue;
    }
    if (code === '485' || code === '568') {
      addToBucket('PC-VI', code, accountName, netCredit);
      continue;
    }
    if (code.startsWith('53') || startsWithAny(code, ['593', '594', '595'])) {
      addToBucket('AC-IV', code, accountName, netDebit);
      continue;
    }
    if (code.startsWith('51')) {
      addToBucket('PC-IV', code, accountName, netCredit);
      continue;
    }
    if (code === '544') {
      if (debitBalance > 0) addToBucket('AC-III', code, accountName, debitBalance);
      if (creditBalance > 0) addToBucket('PC-V', code, accountName, creditBalance);
      continue;
    }
    if (startsWithAny(code, ['54', '559', '565', '566', '596', '597', '598'])) {
      addToBucket('AC-V', code, accountName, netDebit);
      continue;
    }
    if (startsWithAny(code, ['50', '52', '560', '561', '569'])) {
      if (creditBalance > 0) addToBucket('PC-III', code, accountName, creditBalance);
      if (debitBalance > 0) addToBucket('AC-V', code, accountName, debitBalance);
      continue;
    }
    if (startsWithAny(code, ['550', '551', '552', '554', '555', '556', '558'])) {
      if (debitBalance > 0) addToBucket('AC-V', code, accountName, debitBalance);
      if (creditBalance > 0) addToBucket('PC-III', code, accountName, creditBalance);
      continue;
    }
    if (code.startsWith('57')) {
      if (debitBalance > 0) addToBucket('AC-VII', code, accountName, debitBalance);
      if (creditBalance > 0) addToBucket('PC-III', code, accountName, creditBalance);
      continue;
    }
    // Commercial debtors/creditors, personnel & Public Administrations (Group 4)
    if (
      code.startsWith('40') ||
      code.startsWith('41') ||
      code.startsWith('43') ||
      code.startsWith('44') ||
      code.startsWith('46') ||
      code.startsWith('47')
    ) {
      if (debitBalance > 0) addToBucket('AC-III', code, accountName, debitBalance);
      if (creditBalance > 0) addToBucket('PC-V', code, accountName, creditBalance);
      continue;
    }

    // Fallback for any non-standard account outside Groups 6 & 7
    if (debitBalance > 0) addToBucket('AC-V', code, accountName, debitBalance);
    if (creditBalance > 0) addToBucket('PC-III', code, accountName, creditBalance);
  }

  // Offset VAT (472 vs 477) into AC-III (470) or PC-V (475)
  const netVatDiff = round2(sum472Net - sum477Net);
  if (netVatDiff > 0) {
    addToBucket('AC-III', '470', getPgcAccountName('470'), netVatDiff);
  } else if (netVatDiff < 0) {
    addToBucket('PC-V', '475', getPgcAccountName('475'), round2(Math.abs(netVatDiff)));
  }

  const materializeMass = (defs: EpigrafeDef[]): PgcBalanceSheetItem[] => {
    const items: PgcBalanceSheetItem[] = [];
    for (const def of defs) {
      const subMap = buckets.get(def.code);
      if (!subMap || subMap.size === 0) continue;
      const subAccounts = Array.from(subMap.values()).sort((a, b) =>
        a.accountCode.localeCompare(b.accountCode)
      );
      const total = round2(subAccounts.reduce((s, a) => s + a.amount, 0));
      if (total === 0) continue;
      items.push({
        code: def.code,
        epigrafe: def.epigrafe,
        label: def.label,
        amount: total,
        accounts: subAccounts,
      });
    }
    return items;
  };

  let activoNoCorriente = materializeMass(ANC_EPIGRAFES);
  let activoCorriente = materializeMass(AC_EPIGRAFES);
  let patrimonioNeto = materializeMass(PN_EPIGRAFES);
  const pasivoNoCorriente = materializeMass(PNC_EPIGRAFES);
  let pasivoCorriente = materializeMass(PC_EPIGRAFES);

  // When completely empty (no accounting movements), show base official PGC structure at 0,00 €
  if (ytdTrialRows.length === 0) {
    activoNoCorriente = [
      { code: 'ANC-II', epigrafe: 'II.', label: 'Inmovilizado material', amount: 0, accounts: [] },
    ];
    activoCorriente = [
      {
        code: 'AC-III',
        epigrafe: 'III.',
        label: 'Deudores comerciales y otras cuentas a cobrar',
        amount: 0,
        accounts: [],
      },
      {
        code: 'AC-VII',
        epigrafe: 'VII.',
        label: 'Efectivo y otros activos líquidos equivalentes',
        amount: 0,
        accounts: [],
      },
    ];
    patrimonioNeto = [
      { code: 'PN-I', epigrafe: 'I.', label: 'Capital', amount: 0, accounts: [] },
      { code: 'PN-VII', epigrafe: 'VII.', label: 'Resultado del ejercicio', amount: 0, accounts: [] },
    ];
    pasivoCorriente = [
      {
        code: 'PC-V',
        epigrafe: 'V.',
        label: 'Acreedores comerciales y otras cuentas a pagar',
        amount: 0,
        accounts: [],
      },
    ];
  }

  const totalActivoNoCorriente = round2(activoNoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalActivoCorriente = round2(activoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalActivo = round2(totalActivoNoCorriente + totalActivoCorriente);

  const totalPatrimonioNeto = round2(patrimonioNeto.reduce((s, i) => s + i.amount, 0));
  const totalPasivoNoCorriente = round2(pasivoNoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalPasivoCorriente = round2(pasivoCorriente.reduce((s, i) => s + i.amount, 0));
  const totalPasivoYPatrimonio = round2(
    totalPatrimonioNeto + totalPasivoNoCorriente + totalPasivoCorriente
  );

  return {
    balanceSheet: {
      activoNoCorriente,
      totalActivoNoCorriente,
      activoCorriente,
      totalActivoCorriente,
      totalActivo,
      patrimonioNeto,
      totalPatrimonioNeto,
      pasivoNoCorriente,
      totalPasivoNoCorriente,
      pasivoCorriente,
      totalPasivoCorriente,
      totalPasivoYPatrimonio,
      isBalanced: Math.abs(totalActivo - totalPasivoYPatrimonio) < 0.02,
    },
    totalClientDebitYtd,
    totalProvCreditYtd,
  };
}

/**
 * Computes complete PGC Trial Balance (Sumas y Saldos), P&L, Balance Sheet (YTD cumulative per Spanish PGC)
 * and Financial Ratios.
 */
export function generateAccountingSnapshot(params: GenerateAccountingParams): PgcAccountingSnapshot {
  const {
    issuedInvoices,
    receivedInvoices,
    year = 2026,
    period = 'ALL',
    activityFilter = 'Todas las actividades',
    clients,
    suppliers,
    manualEntries = [],
    groupByParent3 = false,
    customRules,
  } = params;

  const ytdQuarters = getYtdQuartersForPeriod(period);

  const matchesActivity = (act?: string, actId?: string) => {
    if (activityFilter === 'Todas las actividades') return true;
    return act === activityFilter || actId === activityFilter;
  };

  const filterInputsByQuarters = (allowedQuarters: Array<'1T' | '2T' | '3T' | '4T'> | null) => {
    const issued = issuedInvoices.filter((inv) => {
      if (inv.documentType === 'proforma' || inv.documentType === 'albaran') return false;
      if (inv.documentType !== 'normal' && inv.documentType !== 'rectificativa') return false;
      if (inv.status === 'Borrador') return false;

      const invYear = parseInt((inv.issueDate || '').slice(0, 4), 10);
      if (year !== undefined && invYear !== year) return false;

      if (allowedQuarters && !allowedQuarters.includes(getQuarterFromIsoDate(inv.issueDate))) {
        return false;
      }

      return matchesActivity(inv.activity, inv.activityId);
    });

    const received = receivedInvoices.filter((exp) => {
      const fiscalDate = exp.accountingDate || exp.issueDate || '';
      const expYear = parseInt(fiscalDate.slice(0, 4), 10);
      if (year !== undefined && expYear !== year) return false;

      if (allowedQuarters && !allowedQuarters.includes(getQuarterFromIsoDate(fiscalDate))) {
        return false;
      }

      return matchesActivity(exp.activity, exp.activityId);
    });

    const manual = (manualEntries || []).filter((me) => {
      const entryDate = me.date || me.entryDate || '';
      const entryYear = parseInt(entryDate.slice(0, 4), 10);
      if (year !== undefined && entryYear !== year) return false;

      if (allowedQuarters && !allowedQuarters.includes(getQuarterFromIsoDate(entryDate))) {
        return false;
      }

      if (activityFilter !== 'Todas las actividades') {
        if (me.activity && me.activity !== activityFilter && me.activityId !== activityFilter) {
          return false;
        }
      }
      return true;
    });

    return { issued, received, manual };
  };

  // Generate full-year entries FIRST so entryNumber (1..N) is immutable across annual & quarterly views
  const allYearInputs = filterInputsByQuarters(null);
  const allYearJournalEntries = generatePgcJournalEntries(
    allYearInputs.issued,
    allYearInputs.received,
    activityFilter,
    clients,
    suppliers,
    allYearInputs.manual,
    customRules
  );

  // Period-specific slice preserving immutable annual entry numbers
  const journalEntries =
    period === 'ALL'
      ? allYearJournalEntries
      : allYearJournalEntries.filter((e) => getQuarterFromIsoDate(e.date) === period);

  const customAccountNames = customRules?.customAccountNames;

  // 1. Build Trial Balance (Sumas y Saldos) for selected period
  const detailedTrialRows = buildTrialBalanceRows(journalEntries, false, customAccountNames);
  const trialRows = groupByParent3
    ? buildTrialBalanceRows(journalEntries, true, customAccountNames)
    : detailedTrialRows;

  const totalDebit = round2(trialRows.reduce((s, r) => s + r.sumDebit, 0));
  const totalCredit = round2(trialRows.reduce((s, r) => s + r.sumCredit, 0));
  const totalDebitBalance = round2(trialRows.reduce((s, r) => s + r.debitBalance, 0));
  const totalCreditBalance = round2(trialRows.reduce((s, r) => s + r.creditBalance, 0));

  const trialBalance: PgcTrialBalance = {
    rows: trialRows,
    totalDebit,
    totalCredit,
    totalDebitBalance,
    totalCreditBalance,
    isBalanced:
      Math.abs(totalDebit - totalCredit) < 0.02 &&
      Math.abs(totalDebitBalance - totalCreditBalance) < 0.02,
  };

  // 2. Build Profit and Loss (Pérdidas y Ganancias) grouped cleanly by 3-digit parent PGC account
  const revenueRows = detailedTrialRows.filter((r) => r.accountCode.startsWith('7'));
  const expenseRows = detailedTrialRows.filter((r) => r.accountCode.startsWith('6'));

  const groupPnlRowsByParent3 = (
    rows: PgcTrialBalanceRow[],
    isRevenue: boolean
  ): PgcProfitAndLossBreakdownItem[] => {
    const grouped = new Map<
      string,
      { amount: number; subAccounts: Array<{ code: string; name: string; amount: number }> }
    >();

    for (const r of rows) {
      const amount = round2(
        isRevenue ? r.creditBalance - r.debitBalance : r.debitBalance - r.creditBalance
      );
      if (amount === 0) continue;
      const parent3 = getParent3AccountCode(r.accountCode);
      const cur = grouped.get(parent3) || { amount: 0, subAccounts: [] };
      cur.amount = round2(cur.amount + amount);
      if (r.accountCode !== parent3) {
        cur.subAccounts.push({
          code: r.accountCode,
          name: r.accountName,
          amount,
        });
      }
      grouped.set(parent3, cur);
    }

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([parent3, info]) => ({
        code: parent3,
        name: getPgcAccountName(parent3, customAccountNames),
        amount: info.amount,
        ...(info.subAccounts.length > 0
          ? { subAccounts: info.subAccounts.sort((a, b) => a.code.localeCompare(b.code)) }
          : {}),
      }))
      .filter((item) => item.amount !== 0);
  };

  const operatingRevenue = round2(
    revenueRows.reduce((s, r) => s + (r.creditBalance - r.debitBalance), 0)
  );
  const operatingExpenses = round2(
    expenseRows.reduce((s, r) => s + (r.debitBalance - r.creditBalance), 0)
  );
  const netOperatingProfit = round2(operatingRevenue - operatingExpenses);
  const netMarginPct =
    operatingRevenue > 0 ? round2((netOperatingProfit / operatingRevenue) * 100) : 0;

  const profitAndLoss: PgcProfitAndLoss = {
    operatingRevenue,
    operatingExpenses,
    netOperatingProfit,
    netMarginPct,
    revenueBreakdown: groupPnlRowsByParent3(revenueRows, true),
    expenseBreakdown: groupPnlRowsByParent3(expenseRows, false),
  };

  // 3. Build Balance Sheet (Balance de Situación) on YTD cumulative entries through selected quarter
  let ytdTrialRows: PgcTrialBalanceRow[];
  if (period === 'ALL' || period === '1T') {
    ytdTrialRows = detailedTrialRows;
  } else {
    const ytdEntries = allYearJournalEntries.filter((e) =>
      ytdQuarters.includes(getQuarterFromIsoDate(e.date))
    );
    ytdTrialRows = buildTrialBalanceRows(ytdEntries, false);
  }

  const { balanceSheet, totalClientDebitYtd, totalProvCreditYtd } =
    buildPgcBalanceSheet(ytdTrialRows);

  // 4. Financial Ratios using official PGC masses and real VAT totals (no hardcoded 1.21)
  const { totalActivoCorriente, totalActivo, totalPasivoNoCorriente, totalPasivoCorriente } =
    balanceSheet;

  const liquidezGeneral =
    totalPasivoCorriente > 0
      ? round2(totalActivoCorriente / totalPasivoCorriente)
      : totalActivoCorriente > 0
      ? 9.99
      : 0;

  const totalPasivo = round2(totalPasivoNoCorriente + totalPasivoCorriente);
  const endeudamientoPct =
    totalActivo > 0 ? round2((totalPasivo / totalActivo) * 100) : 0;

  const vatRepSum = round2(
    Math.max(
      0,
      trialRows
        .filter((r) => r.accountCode.startsWith('477'))
        .reduce((s, r) => s + (r.sumCredit - r.sumDebit), 0)
    )
  );
  const vatSopSum = round2(
    Math.max(
      0,
      trialRows
        .filter((r) => r.accountCode.startsWith('472'))
        .reduce((s, r) => s + (r.sumDebit - r.sumCredit), 0)
    )
  );

  const billedWithVat = round2(operatingRevenue + vatRepSum);
  const purchasesWithVat = round2(operatingExpenses + vatSopSum);

  const periodoMedioCobroDias =
    billedWithVat > 0 ? round2((totalClientDebitYtd / billedWithVat) * 365) : 0;

  const periodoMedioPagoDias =
    purchasesWithVat > 0 ? round2((totalProvCreditYtd / purchasesWithVat) * 365) : 0;

  const financialRatios: PgcFinancialRatios = {
    liquidezGeneral,
    margenNetoPct: netMarginPct,
    periodoMedioCobroDias,
    periodoMedioPagoDias,
    endeudamientoPct,
  };

  return {
    year,
    period,
    activityFilter,
    journalEntries,
    allYearJournalEntries,
    trialBalance,
    profitAndLoss,
    balanceSheet,
    financialRatios,
  };
}

/**
 * Generates an official UTF-8 BOM CSV export of the Libro Diario for accounting software imports.
 */
export function exportJournalCsv(entries: PgcJournalEntry[]): string {
  const headers = [
    'Asiento',
    'Fecha',
    'Cuenta',
    'Descripcion_Cuenta',
    'Concepto',
    'Documento',
    'Debe',
    'Haber',
  ];

  const rows: string[] = [];

  for (const entry of entries) {
    for (const line of entry.lines) {
      rows.push(
        [
          escapeCsvCell(String(entry.entryNumber)),
          escapeCsvCell(formatAeatDate(entry.date)),
          escapeCsvCell(line.accountCode),
          escapeCsvCell(line.accountName),
          escapeCsvCell(entry.concept),
          escapeCsvCell(entry.documentNumber),
          formatAeatAmount(line.debe),
          formatAeatAmount(line.haber),
        ].join(';')
      );
    }
  }

  return '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
}

/**
 * Triggers downloading the Journal CSV file in browser environment.
 */
export function downloadJournalCsv(
  entries: PgcJournalEntry[],
  fileName = 'Libro_Diario_PGC.csv'
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  const csvContent = exportJournalCsv(entries);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', fileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}

/**
 * Generates the General Ledger (Libro Mayor) from a PGC snapshot or journal entries.
 * Calculates line-by-line chronological running balances and closing balances per account.
 */
export function generateGeneralLedger(
  snapshotOrEntries: PgcAccountingSnapshot | PgcJournalEntry[],
  options?: GenerateLedgerOptions
): PgcGeneralLedger {
  const entries: PgcJournalEntry[] = Array.isArray(snapshotOrEntries)
    ? snapshotOrEntries
    : snapshotOrEntries.journalEntries;

  // Group lines by accountCode (or 3-digit parent PGC account when options.groupByParent3 is enabled)
  const groupByParent3 = Boolean(options?.groupByParent3);
  const customAccountNames = options?.customAccountNames;
  const accountLinesMap = new Map<
    string,
    { accountName: string; lines: Array<{ entry: PgcJournalEntry; line: PgcJournalLine; index: number }> }
  >();

  for (const entry of entries) {
    entry.lines.forEach((line, index) => {
      const code = groupByParent3
        ? getParent3AccountCode(line.accountCode)
        : line.accountCode;
      if (!code) return;
      if (!accountLinesMap.has(code)) {
        accountLinesMap.set(code, {
          accountName:
            customAccountNames?.[code] ||
            (groupByParent3
              ? getPgcAccountName(code, customAccountNames)
              : line.accountName || getPgcAccountName(code, customAccountNames)),
          lines: [],
        });
      }
      accountLinesMap.get(code)!.lines.push({ entry, line, index });
    });
  }

  const allAccounts: PgcLedgerAccount[] = [];
  const accountMap: Record<string, PgcLedgerAccount> = {};
  let totalDebitAll = 0;
  let totalCreditAll = 0;

  const sortedAccountCodes = Array.from(accountLinesMap.keys()).sort();

  for (const code of sortedAccountCodes) {
    const info = accountLinesMap.get(code)!;
    // Sort chronologically ascending by date, then entryNumber, then line index
    const sortedLines = [...info.lines].sort((a, b) => {
      const dateCmp = a.entry.date.localeCompare(b.entry.date);
      if (dateCmp !== 0) return dateCmp;
      const numCmp = a.entry.entryNumber - b.entry.entryNumber;
      if (numCmp !== 0) return numCmp;
      return a.index - b.index;
    });

    let runningSigned = 0;
    let accountTotalDebit = 0;
    let accountTotalCredit = 0;
    const movements: PgcLedgerMovement[] = [];

    for (let i = 0; i < sortedLines.length; i++) {
      const { entry, line, index } = sortedLines[i];
      accountTotalDebit = round2(accountTotalDebit + line.debe);
      accountTotalCredit = round2(accountTotalCredit + line.haber);
      runningSigned = round2(runningSigned + line.debe - line.haber);

      const runningBalance = Math.abs(runningSigned);
      const balanceType: 'D' | 'H' | 'C' =
        runningSigned > 0.005 ? 'D' : runningSigned < -0.005 ? 'H' : 'C';

      movements.push({
        id: `m-${entry.id}-${code}-${index}-${i}`,
        entryId: entry.id,
        entryNumber: entry.entryNumber,
        date: entry.date,
        concept: entry.concept,
        documentNumber: entry.documentNumber,
        sourceType: entry.sourceType,
        sourceRecordId: entry.sourceRecordId,
        isManual: entry.isManual,
        debe: line.debe,
        haber: line.haber,
        runningBalance,
        balanceType,
        signedBalance: runningSigned,
      });
    }

    const netClosing = round2(accountTotalDebit - accountTotalCredit);
    const closingBalance = Math.abs(netClosing);
    const closingBalanceType: 'D' | 'H' | 'C' =
      netClosing > 0.005 ? 'D' : netClosing < -0.005 ? 'H' : 'C';

    totalDebitAll = round2(totalDebitAll + accountTotalDebit);
    totalCreditAll = round2(totalCreditAll + accountTotalCredit);

    const accountObj: PgcLedgerAccount = {
      accountCode: code,
      accountName: info.accountName,
      movements,
      totalDebit: accountTotalDebit,
      totalCredit: accountTotalCredit,
      closingBalance,
      closingBalanceType,
    };

    allAccounts.push(accountObj);
    accountMap[code] = accountObj;
  }

  // Apply optional filtering
  let filteredAccounts = allAccounts;
  if (options?.accountCode) {
    const target = options.accountCode.trim().toLowerCase();
    filteredAccounts = filteredAccounts.filter(
      (a) => a.accountCode.toLowerCase() === target || a.accountCode.toLowerCase().startsWith(target)
    );
  }

  if (options?.search) {
    const q = options.search.trim().toLowerCase();
    filteredAccounts = filteredAccounts.filter(
      (a) =>
        a.accountCode.toLowerCase().includes(q) ||
        a.accountName.toLowerCase().includes(q) ||
        a.movements.some(
          (m) =>
            m.concept.toLowerCase().includes(q) ||
            m.documentNumber.toLowerCase().includes(q)
        )
    );
  }

  return {
    accounts: filteredAccounts,
    accountMap,
    totalDebitAll,
    totalCreditAll,
  };
}

/**
 * Generates an official UTF-8 BOM CSV export of the General Ledger (Libro Mayor).
 */
export function exportGeneralLedgerCsv(
  ledger: PgcGeneralLedger,
  selectedAccountCode?: string
): string {
  const headers = [
    'Cuenta',
    'Descripcion_Cuenta',
    'Fecha',
    'Asiento',
    'Documento',
    'Concepto',
    'Debe',
    'Haber',
    'Saldo',
    'D_H',
  ];

  const rows: string[] = [];
  const targetAccounts = selectedAccountCode
    ? ledger.accounts.filter(
        (a) =>
          a.accountCode === selectedAccountCode ||
          a.accountCode.startsWith(selectedAccountCode)
      )
    : ledger.accounts;

  for (const account of targetAccounts) {
    for (const m of account.movements) {
      rows.push(
        [
          escapeCsvCell(account.accountCode),
          escapeCsvCell(account.accountName),
          escapeCsvCell(formatAeatDate(m.date)),
          escapeCsvCell(String(m.entryNumber)),
          escapeCsvCell(m.documentNumber),
          escapeCsvCell(m.concept),
          formatAeatAmount(m.debe),
          formatAeatAmount(m.haber),
          formatAeatAmount(m.runningBalance),
          escapeCsvCell(m.balanceType),
        ].join(';')
      );
    }
  }

  return '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
}

/**
 * Triggers downloading the General Ledger CSV file in browser environment.
 */
export function downloadGeneralLedgerCsv(
  ledger: PgcGeneralLedger,
  selectedAccountCode?: string,
  fileName?: string
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  const finalFileName =
    fileName ||
    (selectedAccountCode
      ? `Libro_Mayor_Cuenta_${selectedAccountCode}.csv`
      : 'Libro_Mayor_PGC.csv');
  const csvContent = exportGeneralLedgerCsv(ledger, selectedAccountCode);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', finalFileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}

