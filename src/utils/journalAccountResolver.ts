import type { Contact, ManualJournalEntry, ManualJournalLine } from '../types';
import { getPgcAccountName, type PgcJournalEntry } from './pgcAccounting';
import { round2 } from './finance';

export interface LedgerAccountIndexOption {
  accountCode: string;
  accountName: string;
  movementCount: number;
}

export interface ResolvedAccountChoice {
  accountCode: string;
  accountName: string;
}

export interface SuggestedAccountPair {
  primaryAccount: ResolvedAccountChoice;
  counterAccount: ResolvedAccountChoice;
  source: 'history' | 'contact' | 'pgc_rule';
  reason: string;
}

function normalizeText(value?: string | null): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCode(value?: string | null): string {
  return String(value ?? '').replace(/[\s.]/g, '').trim();
}

function normalizeTaxId(value?: string | null): string {
  return String(value ?? '').replace(/[\s\-_.]/g, '').toUpperCase();
}

function getEntryLines(entry: PgcJournalEntry | ManualJournalEntry): Array<{
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}> {
  const raw = Array.isArray((entry as any)?.lines) ? ((entry as any).lines as any[]) : [];
  return raw
    .filter((l) => l && typeof l === 'object')
    .map((l) => ({
      accountCode: String(l.accountCode ?? l.account_code ?? '').trim(),
      accountName: String(l.accountName ?? l.account_name ?? '').trim(),
      debit: round2(Number(l.debit ?? l.debe) || 0),
      credit: round2(Number(l.credit ?? l.haber) || 0),
    }))
    .filter((l) => Boolean(l.accountCode));
}

function isGenericAccountName(code: string, name: string): boolean {
  const cleanName = name.trim().toLowerCase();
  if (!cleanName) return true;
  if (cleanName === `cuenta ${code.toLowerCase()}`) return true;
  if (cleanName === `cuenta pgc ${code.toLowerCase()}`) return true;
  return false;
}

/**
 * Extracts a deduplicated index of all accounts/subaccounts present in journal entries
 * (plus any active lines in the modal), with movement counts and resolved display names.
 */
export function extractLedgerAccountsFromEntries(
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>,
  extraLines: ManualJournalLine[] = []
): LedgerAccountIndexOption[] {
  const safeEntries = Array.isArray(existingEntries) ? existingEntries : [];
  const safeExtra = Array.isArray(extraLines) ? extraLines : [];

  const map = new Map<string, LedgerAccountIndexOption>();

  const register = (rawCode: string, rawName: string, incrementMovement: boolean) => {
    const code = String(rawCode ?? '').trim();
    if (!code) return;
    const key = code.toLowerCase();
    const cleanName = String(rawName ?? '').trim();
    const existing = map.get(key);

    if (!existing) {
      map.set(key, {
        accountCode: code,
        accountName: cleanName || getPgcAccountName(code),
        movementCount: incrementMovement ? 1 : 0,
      });
      return;
    }

    if (incrementMovement) {
      existing.movementCount += 1;
    }

    if (
      cleanName &&
      !isGenericAccountName(code, cleanName) &&
      (isGenericAccountName(code, existing.accountName) ||
        cleanName.length > existing.accountName.length)
    ) {
      existing.accountName = cleanName;
    }
  };

  for (const entry of safeEntries) {
    if (!entry) continue;
    for (const line of getEntryLines(entry)) {
      register(line.accountCode, line.accountName, true);
    }
  }

  for (const line of safeExtra) {
    if (!line) continue;
    const code = String(line.accountCode ?? line.account_code ?? '').trim();
    const name = String(line.accountName ?? line.account_name ?? '').trim();
    register(code, name, false);
  }

  return Array.from(map.values()).sort((a, b) => a.accountCode.localeCompare(b.accountCode));
}

/**
 * Finds the company's most frequently used subaccount starting with `prefix`
 * (e.g. '572' -> '5720001', '570' -> '5700000', '465' -> '4650000').
 * Returns `prefix` only if no longer subaccount exists in `existingEntries`.
 */
export function resolvePreferredAccountCode(
  prefix: string,
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>
): string {
  const cleanPrefix = normalizeCode(prefix);
  if (!cleanPrefix) return '';

  const safeEntries = Array.isArray(existingEntries) ? existingEntries : [];
  const counts = new Map<string, { code: string; count: number }>();

  for (const entry of safeEntries) {
    if (!entry) continue;
    for (const line of getEntryLines(entry)) {
      const norm = normalizeCode(line.accountCode);
      if (norm.length > cleanPrefix.length && norm.startsWith(cleanPrefix)) {
        const prev = counts.get(norm);
        if (prev) {
          prev.count += 1;
        } else {
          counts.set(norm, { code: line.accountCode.trim(), count: 1 });
        }
      }
    }
  }

  if (counts.size === 0) {
    return prefix.trim();
  }

  const ranked = Array.from(counts.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.code.localeCompare(b.code);
  });

  return ranked[0].code;
}

function resolveAccountDisplay(
  accountCode: string,
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>,
  clients: Contact[],
  suppliers: Contact[]
): ResolvedAccountChoice {
  const cleanCode = accountCode.trim();
  const normTarget = normalizeCode(cleanCode);

  // Check contact names first
  for (const c of [...clients, ...suppliers]) {
    if (c?.accountCode && normalizeCode(c.accountCode) === normTarget) {
      return {
        accountCode: c.accountCode.trim(),
        accountName: `${c.accountCode.trim()} - ${c.name}`,
      };
    }
  }

  // Check ledger names
  const ledgerAccounts = extractLedgerAccountsFromEntries(existingEntries);
  const matchedLedger = ledgerAccounts.find(
    (a) => normalizeCode(a.accountCode) === normTarget
  );
  if (matchedLedger) {
    return {
      accountCode: matchedLedger.accountCode,
      accountName: matchedLedger.accountName,
    };
  }

  return {
    accountCode: cleanCode,
    accountName: cleanCode ? getPgcAccountName(cleanCode) : '',
  };
}

function resolvePreferredWithFallback(
  prefix: string,
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>,
  fallbackCode?: string
): string {
  const preferred = resolvePreferredAccountCode(prefix, existingEntries);
  if (preferred.length > prefix.length) {
    return preferred;
  }
  return fallbackCode || preferred;
}

const STOPWORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'en',
  'por',
  'para',
  'con',
  'sin',
  'una',
  'uno',
  'pago',
  'cobro',
  'factura',
  'asiento',
  'fra',
  'num',
]);

function significantTokens(normalized: string): string[] {
  return normalized
    .split(' ')
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/**
 * Suggests a coherent primary + counter account pair for a manual journal concept:
 * 1) Matches historical journal entries with an identical or very similar concept.
 * 2) Detects client/supplier mentions (by name, alias, or NIF) and pairs with treasury (572*).
 * 3) Applies Spanish PGC heuristic rules using the company's preferred subaccounts.
 */
export function suggestAccountsForConcept(params: {
  concept: string;
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>;
  clients?: Contact[];
  suppliers?: Contact[];
}): SuggestedAccountPair | null {
  const { concept, existingEntries, clients = [], suppliers = [] } = params;
  const normConcept = normalizeText(concept);
  if (normConcept.length < 3) return null;

  const safeEntries = Array.isArray(existingEntries) ? existingEntries : [];
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];

  // 1. Historical entries matching concept (exact, substring, or high token overlap)
  const queryTokens = significantTokens(normConcept);
  let bestHistorical: {
    score: number;
    date: string;
    entry: PgcJournalEntry | ManualJournalEntry;
    primary: ResolvedAccountChoice;
    counter: ResolvedAccountChoice;
  } | null = null;

  for (const entry of safeEntries) {
    if (!entry) continue;
    const entryConceptNorm = normalizeText(entry.concept);
    if (!entryConceptNorm) continue;

    const lines = getEntryLines(entry);
    if (lines.length < 2) continue;

    const distinctCodes: Array<{ code: string; name: string; debit: number; credit: number }> = [];
    for (const l of lines) {
      if (!distinctCodes.some((d) => normalizeCode(d.code) === normalizeCode(l.accountCode))) {
        distinctCodes.push({
          code: l.accountCode,
          name: l.accountName || getPgcAccountName(l.accountCode),
          debit: l.debit,
          credit: l.credit,
        });
      }
    }
    if (distinctCodes.length < 2) continue;

    let score = 0;
    if (entryConceptNorm === normConcept) {
      score = 100;
    } else if (
      normConcept.length >= 5 &&
      (entryConceptNorm.includes(normConcept) || normConcept.includes(entryConceptNorm))
    ) {
      const lenRatio =
        Math.min(normConcept.length, entryConceptNorm.length) /
        Math.max(normConcept.length, entryConceptNorm.length);
      score = 70 + Math.round(lenRatio * 20);
    } else if (queryTokens.length >= 2) {
      const entryTokens = significantTokens(entryConceptNorm);
      if (entryTokens.length > 0) {
        const entryTokenSet = new Set(entryTokens);
        const overlap = queryTokens.filter((t) => entryTokenSet.has(t)).length;
        const ratio = overlap / Math.max(queryTokens.length, entryTokens.length);
        if (overlap >= 2 && ratio >= 0.6) {
          score = Math.round(55 + ratio * 25);
        }
      }
    }

    if (score === 0) continue;

    const debitLine = distinctCodes.find((d) => d.debit > 0) || distinctCodes[0];
    const creditLine =
      distinctCodes.find((d) => d.credit > 0 && d.code !== debitLine.code) ||
      distinctCodes.find((d) => d.code !== debitLine.code) ||
      distinctCodes[1];

    const entryDate = String((entry as any).date || (entry as any).entryDate || '');
    if (
      !bestHistorical ||
      score > bestHistorical.score ||
      (score === bestHistorical.score && entryDate > bestHistorical.date)
    ) {
      bestHistorical = {
        score,
        date: entryDate,
        entry,
        primary: { accountCode: debitLine.code, accountName: debitLine.name },
        counter: { accountCode: creditLine.code, accountName: creditLine.name },
      };
    }
  }

  if (bestHistorical) {
    return {
      primaryAccount: bestHistorical.primary,
      counterAccount: bestHistorical.counter,
      source: 'history',
      reason: `Asociado desde asiento previo «${bestHistorical.entry.concept}»`,
    };
  }

  // 2. Contact mention (client or supplier by name, alias, or NIF)
  const rawUpperCompact = normalizeTaxId(concept);
  const findMentionedContact = (list: Contact[]): Contact | undefined => {
    // NIF exact inclusion
    for (const c of list) {
      const nif = normalizeTaxId(c?.nif);
      if (nif.length >= 8 && rawUpperCompact.includes(nif)) {
        return c;
      }
    }
    // Name or significant alias inclusion
    const sorted = [...list].sort((a, b) => (b?.name?.length || 0) - (a?.name?.length || 0));
    for (const c of sorted) {
      const normName = normalizeText(c?.name);
      if (normName.length >= 4 && normConcept.includes(normName)) {
        return c;
      }
      // Check distinct words of contact name (e.g. "Comunidad Alcala 42" -> "alcala 42" or single unique token >= 5 chars)
      const tokens = significantTokens(normName).filter((t) => t.length >= 5);
      if (tokens.length > 0 && tokens.every((t) => normConcept.includes(t))) {
        return c;
      }
    }
    return undefined;
  };

  const bankCode = resolvePreferredAccountCode('572', safeEntries);
  const bankChoice = resolveAccountDisplay(bankCode, safeEntries, safeClients, safeSuppliers);

  const matchedClient = findMentionedContact(safeClients);
  if (matchedClient) {
    const cliCode =
      matchedClient.accountCode?.trim() || resolvePreferredAccountCode('430', safeEntries);
    return {
      primaryAccount: bankChoice,
      counterAccount: {
        accountCode: cliCode,
        accountName: `${cliCode} - ${matchedClient.name}`,
      },
      source: 'contact',
      reason: `Cliente detectado en el concepto: ${matchedClient.name}`,
    };
  }

  const matchedSupplier = findMentionedContact(safeSuppliers);
  if (matchedSupplier) {
    const supCode =
      matchedSupplier.accountCode?.trim() || resolvePreferredAccountCode('410', safeEntries);
    return {
      primaryAccount: {
        accountCode: supCode,
        accountName: `${supCode} - ${matchedSupplier.name}`,
      },
      counterAccount: bankChoice,
      source: 'contact',
      reason: `Proveedor detectado en el concepto: ${matchedSupplier.name}`,
    };
  }

  // 3. Spanish PGC heuristic rules with company's preferred subaccounts
  const cashRequested = /\b(caja|efectivo|metalico|contado)\b/.test(normConcept);
  const cashCode = resolvePreferredWithFallback('570', safeEntries, '5700000');
  const preferredBankOrCash = cashRequested ? cashCode : bankCode;

  // 3a. Nóminas / finiquitos / liquidación personal -> 465* + 570*/572*
  if (/\b(nomina|nominas|finiquito|liquidacion|sueldo|sueldos|salario|salarios|paga extra)\b/.test(normConcept)) {
    const acc465 = resolvePreferredAccountCode('465', safeEntries);
    return {
      primaryAccount: resolveAccountDisplay(acc465, safeEntries, safeClients, safeSuppliers),
      counterAccount: resolveAccountDisplay(preferredBankOrCash, safeEntries, safeClients, safeSuppliers),
      source: 'pgc_rule',
      reason: 'Regla PGC: Remuneraciones pendientes de pago (465*)',
    };
  }

  // 3b. Seguridad Social / TGSS -> 476* + 572*
  if (/\b(seguridad social|seg soc|tgss|seguros sociales|autonomos|cuota autonomo|cuota ss)\b/.test(normConcept)) {
    const acc476 = resolvePreferredAccountCode('476', safeEntries);
    return {
      primaryAccount: resolveAccountDisplay(acc476, safeEntries, safeClients, safeSuppliers),
      counterAccount: bankChoice,
      source: 'pgc_rule',
      reason: 'Regla PGC: Organismos de la Seguridad Social acreedores (476*)',
    };
  }

  // 3c. IRPF / Hacienda / Modelos 111, 115, 130, 303 -> 4751* / 4750* + 572*
  if (/\b(modelo 303|mod 303|liquidacion iva|iva trimestral)\b/.test(normConcept)) {
    const acc4750 = resolvePreferredAccountCode('4750', safeEntries);
    const resolvedTax =
      acc4750 === '4750' ? resolvePreferredAccountCode('475', safeEntries) : acc4750;
    return {
      primaryAccount: resolveAccountDisplay(resolvedTax, safeEntries, safeClients, safeSuppliers),
      counterAccount: bankChoice,
      source: 'pgc_rule',
      reason: 'Regla PGC: Hacienda Pública acreedora por IVA (4750*)',
    };
  }

  if (/\b(irpf|hacienda|aeat|modelo 111|mod 111|modelo 115|mod 115|modelo 130|mod 130|retencion|retenciones)\b/.test(normConcept)) {
    const acc4751 = resolvePreferredAccountCode('4751', safeEntries);
    const resolvedTax =
      acc4751 === '4751' ? resolvePreferredAccountCode('475', safeEntries) : acc4751;
    return {
      primaryAccount: resolveAccountDisplay(resolvedTax, safeEntries, safeClients, safeSuppliers),
      counterAccount: bankChoice,
      source: 'pgc_rule',
      reason: 'Regla PGC: Hacienda Pública acreedora por retenciones/impuestos (4751*)',
    };
  }

  // 3d. Gasolina / viaje / desplazamiento -> 6290004 + 5700000
  if (/\b(gasolina|gasoil|combustible|carburante|viaje|viajes|desplazamiento|desplazamientos|peaje|parking|kilometraje)\b/.test(normConcept)) {
    const accGas = resolvePreferredWithFallback('6290004', safeEntries, '6290004');
    return {
      primaryAccount: resolveAccountDisplay(accGas, safeEntries, safeClients, safeSuppliers),
      counterAccount: resolveAccountDisplay(cashCode, safeEntries, safeClients, safeSuppliers),
      source: 'pgc_rule',
      reason: 'Regla PGC: Gastos de viaje y combustible (6290004) con Caja (570*)',
    };
  }

  // 3e. Comisiones bancarias -> 669* + 5720001
  if (/\b(comision|comisiones|gastos bancarios|mantenimiento cuenta|transferencia bancaria)\b/.test(normConcept)) {
    const acc669 = resolvePreferredAccountCode('669', safeEntries);
    const bankForFees = resolvePreferredWithFallback('572', safeEntries, '5720001');
    return {
      primaryAccount: resolveAccountDisplay(acc669, safeEntries, safeClients, safeSuppliers),
      counterAccount: resolveAccountDisplay(bankForFees, safeEntries, safeClients, safeSuppliers),
      source: 'pgc_rule',
      reason: 'Regla PGC: Otros gastos financieros / comisiones (669*) con Bancos (572*)',
    };
  }

  return null;
}

/**
 * Computes a coherent default subaccount when clicking "+ Añadir apunte"
 * in ManualJournalModal, avoiding leaving the new row blank.
 */
export function suggestNextLineAccount(params: {
  lines: ManualJournalLine[];
  existingEntries: Array<PgcJournalEntry | ManualJournalEntry>;
  concept?: string;
  clients?: Contact[];
  suppliers?: Contact[];
}): ResolvedAccountChoice {
  const { lines, existingEntries, concept = '', clients = [], suppliers = [] } = params;
  const safeLines = Array.isArray(lines) ? lines : [];
  const safeEntries = Array.isArray(existingEntries) ? existingEntries : [];
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];

  const presentCodes = safeLines
    .map((l) => String(l?.accountCode ?? l?.account_code ?? '').trim())
    .filter(Boolean);
  const presentNorm = new Set(presentCodes.map((c) => normalizeCode(c)));

  // 1. If concept suggests a pair and one of the two is not present yet, use it
  if (concept.trim()) {
    const suggestion = suggestAccountsForConcept({
      concept,
      existingEntries: safeEntries,
      clients: safeClients,
      suppliers: safeSuppliers,
    });
    if (suggestion) {
      if (!presentNorm.has(normalizeCode(suggestion.primaryAccount.accountCode))) {
        return suggestion.primaryAccount;
      }
      if (!presentNorm.has(normalizeCode(suggestion.counterAccount.accountCode))) {
        return suggestion.counterAccount;
      }
    }
  }

  // 2. If there are expense (6*) lines without VAT (472*), suggest preferred 472*
  const hasGroup6 = presentCodes.some((c) => normalizeCode(c).startsWith('6'));
  const has472 = presentCodes.some((c) => normalizeCode(c).startsWith('472'));
  if (hasGroup6 && !has472) {
    const code472 = resolvePreferredAccountCode('472', safeEntries);
    return resolveAccountDisplay(code472, safeEntries, safeClients, safeSuppliers);
  }

  // 3. If there are revenue (7*) lines without VAT (477*), suggest preferred 477*
  const hasGroup7 = presentCodes.some((c) => normalizeCode(c).startsWith('7'));
  const has477 = presentCodes.some((c) => normalizeCode(c).startsWith('477'));
  if (hasGroup7 && !has477) {
    const code477 = resolvePreferredAccountCode('477', safeEntries);
    return resolveAccountDisplay(code477, safeEntries, safeClients, safeSuppliers);
  }

  // 4. If there is no treasury account (572*/570*) yet, suggest preferred bank 572*
  const hasTreasury = presentCodes.some((c) => {
    const n = normalizeCode(c);
    return n.startsWith('572') || n.startsWith('570');
  });
  if (!hasTreasury) {
    const bankCode = resolvePreferredAccountCode('572', safeEntries);
    return resolveAccountDisplay(bankCode, safeEntries, safeClients, safeSuppliers);
  }

  // 5. Fallback: reuse the last non-empty account in the entry to stay coherent with the active group
  const lastNonEmpty = [...safeLines]
    .reverse()
    .find((l) => Boolean(String(l?.accountCode ?? l?.account_code ?? '').trim()));
  if (lastNonEmpty) {
    const code = String(lastNonEmpty.accountCode ?? lastNonEmpty.account_code ?? '').trim();
    const name =
      String(lastNonEmpty.accountName ?? lastNonEmpty.account_name ?? '').trim() ||
      getPgcAccountName(code);
    return { accountCode: code, accountName: name };
  }

  const fallbackBank = resolvePreferredAccountCode('572', safeEntries);
  return resolveAccountDisplay(fallbackBank, safeEntries, safeClients, safeSuppliers);
}
