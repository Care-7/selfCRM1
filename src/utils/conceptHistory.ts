import type { IssuedInvoice, ReceivedInvoice } from '../types';

export const CONCEPT_HISTORY_STORAGE_KEY = 'selfsme_concept_history';
const MAX_HISTORY_ITEMS = 100;

export interface SavedConceptSuggestion {
  description: string;
  unitPrice?: number;
  ivaRate?: number;
  source: 'invoice' | 'expense' | 'history';
  lastUsedAt?: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function getSafeLocalStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) return override;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore private browsing / SSR restrictions
  }
  return null;
}

function normalizeDescriptionKey(description: string): string {
  return description.trim().toLowerCase().replace(/\s+/g, ' ');
}

function readStoredHistory(storage?: StorageLike | null): SavedConceptSuggestion[] {
  const store = getSafeLocalStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(CONCEPT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: SavedConceptSuggestion[] = [];
    for (const item of parsed) {
      if (!item || typeof item.description !== 'string' || !item.description.trim()) continue;
      result.push({
        description: item.description.trim(),
        unitPrice:
          typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice)
            ? item.unitPrice
            : undefined,
        ivaRate:
          typeof item.ivaRate === 'number' && Number.isFinite(item.ivaRate)
            ? item.ivaRate
            : undefined,
        source:
          item.source === 'invoice' || item.source === 'expense' ? item.source : 'history',
        lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : undefined,
      });
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Extracts unique line/expense concept descriptions from issued and received invoices,
 * retaining the most recent unitPrice and ivaRate per concept.
 */
export function extractSavedConcepts(
  issuedInvoices: IssuedInvoice[] = [],
  receivedInvoices: ReceivedInvoice[] = []
): SavedConceptSuggestion[] {
  const safeIssued = Array.isArray(issuedInvoices) ? issuedInvoices : [];
  const safeReceived = Array.isArray(receivedInvoices) ? receivedInvoices : [];

  const byKey = new Map<string, SavedConceptSuggestion>();

  // Sort descending by issueDate so the latest price/IVA wins
  const sortedIssued = [...safeIssued].sort((a, b) =>
    String(b?.issueDate ?? '').localeCompare(String(a?.issueDate ?? ''))
  );

  for (const inv of sortedIssued) {
    const lines = Array.isArray(inv?.lines) ? inv.lines : [];
    for (const line of lines) {
      const desc = String(line?.description ?? line?.concept ?? '').trim();
      if (!desc) continue;
      const key = normalizeDescriptionKey(desc);
      if (byKey.has(key)) continue;

      const price = Number(line?.unitPrice);
      byKey.set(key, {
        description: desc,
        unitPrice: Number.isFinite(price) && price !== 0 ? price : undefined,
        ivaRate: typeof inv.ivaRate === 'number' ? inv.ivaRate : undefined,
        source: 'invoice',
        lastUsedAt: inv.issueDate || undefined,
      });
    }
  }

  const sortedReceived = [...safeReceived].sort((a, b) =>
    String(b?.issueDate ?? '').localeCompare(String(a?.issueDate ?? ''))
  );

  for (const rec of sortedReceived) {
    const desc = String(rec?.concept ?? '').trim();
    if (!desc) continue;
    const key = normalizeDescriptionKey(desc);
    if (byKey.has(key)) continue;

    const price = Number(rec?.baseAmount);
    byKey.set(key, {
      description: desc,
      unitPrice: Number.isFinite(price) && price !== 0 ? price : undefined,
      ivaRate: typeof rec.ivaRate === 'number' ? rec.ivaRate : undefined,
      source: 'expense',
      lastUsedAt: rec.issueDate || undefined,
    });
  }

  return Array.from(byKey.values());
}

/**
 * Persists a concept into localStorage history (deduplicating case-insensitively, most recent first).
 */
export function saveConceptToHistory(
  concept: {
    description: string;
    unitPrice?: number;
    ivaRate?: number;
    source?: 'invoice' | 'expense' | 'history';
  },
  storage?: StorageLike | null
): SavedConceptSuggestion[] {
  const cleanDesc = String(concept?.description ?? '').trim();
  const current = readStoredHistory(storage);
  if (!cleanDesc) return current;

  const targetKey = normalizeDescriptionKey(cleanDesc);
  const filtered = current.filter(
    (item) => normalizeDescriptionKey(item.description) !== targetKey
  );

  const nextItem: SavedConceptSuggestion = {
    description: cleanDesc,
    unitPrice:
      typeof concept.unitPrice === 'number' && Number.isFinite(concept.unitPrice)
        ? concept.unitPrice
        : undefined,
    ivaRate:
      typeof concept.ivaRate === 'number' && Number.isFinite(concept.ivaRate)
        ? concept.ivaRate
        : undefined,
    source: concept.source || 'history',
    lastUsedAt: new Date().toISOString().slice(0, 10),
  };

  const next = [nextItem, ...filtered].slice(0, MAX_HISTORY_ITEMS);
  const store = getSafeLocalStorage(storage);
  if (store) {
    try {
      store.setItem(CONCEPT_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / restricted storage errors
    }
  }
  return next;
}

/**
 * Combines localStorage concept history with concepts extracted from issued and received invoices,
 * deduplicated case-insensitively with recent history prioritized first.
 */
export function getMergedConceptSuggestions(
  issuedInvoices: IssuedInvoice[] = [],
  receivedInvoices: ReceivedInvoice[] = [],
  storage?: StorageLike | null
): SavedConceptSuggestion[] {
  const stored = readStoredHistory(storage);
  const extracted = extractSavedConcepts(issuedInvoices, receivedInvoices);

  const merged: SavedConceptSuggestion[] = [];
  const seen = new Set<string>();

  for (const item of [...stored, ...extracted]) {
    const key = normalizeDescriptionKey(item.description);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }

  return merged;
}
