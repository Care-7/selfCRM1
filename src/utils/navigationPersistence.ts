import type { ActivityFilter, NavSection, PeriodFilter } from '../types';
import type { AccountingSubView } from '../pages/AccountingPage';
import type { InvoicesTab } from '../pages/InvoicesPage';

export const NAV_STORAGE_KEY = 'selfsme_navigation_state_v1';

export function getNavigationStorageKey(organizationId?: string | null): string {
  const cleanOrg = typeof organizationId === 'string' ? organizationId.trim() : '';
  return cleanOrg ? `${NAV_STORAGE_KEY}_${cleanOrg}` : NAV_STORAGE_KEY;
}

export interface PersistedNavigationState {
  activeSection: NavSection;
  accountingSubView: AccountingSubView;
  accountingAccountFilter?: string;
  accountingSearchFilter?: string;
  invoicesTab: InvoicesTab;
  selectedClientDashboardId: string | null;
  activityFilter: ActivityFilter;
  periodFilter: PeriodFilter;
}

export const DEFAULT_NAVIGATION_STATE: PersistedNavigationState = {
  activeSection: 'inicio',
  accountingSubView: 'balance',
  invoicesTab: 'emitidas',
  selectedClientDashboardId: null,
  activityFilter: 'Todas las actividades',
  periodFilter: 'quarter',
};

const VALID_NAV_SECTIONS: ReadonlySet<NavSection> = new Set([
  'inicio',
  'clientes',
  'proveedores',
  'facturas',
  'contabilidad',
  'impuestos',
]);

const VALID_INVOICES_TABS: ReadonlySet<InvoicesTab> = new Set(['emitidas', 'recibidas']);

const VALID_PERIOD_FILTERS: ReadonlySet<PeriodFilter> = new Set(['month', 'quarter', 'year']);

/**
 * Normalizes an accounting subview token from URL hash or storage.
 * Accepts both the canonical internal key ('trial') and the URL-friendly alias ('sumas_saldos').
 */
export function normalizeAccountingSubView(raw: unknown): AccountingSubView | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'sumas_saldos' || normalized === 'trial') return 'trial';
  if (
    normalized === 'balance' ||
    normalized === 'pyg' ||
    normalized === 'mayor' ||
    normalized === 'diario' ||
    normalized === 'avisos' ||
    normalized === 'ratios'
  ) {
    return normalized;
  }
  return null;
}

/**
 * Converts an internal AccountingSubView to its human-readable hash segment.
 */
export function accountingSubViewToHashSegment(subView: AccountingSubView): string {
  return subView === 'trial' ? 'sumas_saldos' : subView;
}

/**
 * Builds the canonical URL hash string for a given navigation state.
 */
export function buildNavigationHash(
  state: Pick<
    PersistedNavigationState,
    'activeSection' | 'accountingSubView' | 'invoicesTab' | 'selectedClientDashboardId'
  >
): string {
  switch (state.activeSection) {
    case 'contabilidad':
      return `#/contabilidad/${accountingSubViewToHashSegment(state.accountingSubView)}`;
    case 'facturas':
      return `#/facturas/${state.invoicesTab}`;
    case 'clientes':
      if (state.selectedClientDashboardId && state.selectedClientDashboardId.trim()) {
        return `#/clientes/${encodeURIComponent(state.selectedClientDashboardId.trim())}`;
      }
      return '#/clientes';
    default:
      return `#/${state.activeSection}`;
  }
}

/**
 * Parses a URL hash (e.g. "#/contabilidad/diario", "#/facturas/recibidas", "#/clientes/abc")
 * into a partial PersistedNavigationState. Returns an empty object if the hash is empty or unrecognized.
 */
export function parseNavigationHash(hash: string): Partial<PersistedNavigationState> {
  if (!hash || typeof hash !== 'string') return {};
  const cleaned = hash.replace(/^#\/?/, '').replace(/\/+$/, '').trim();
  if (!cleaned) return {};

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return {};

  const sectionCandidate = segments[0].toLowerCase() as NavSection;
  if (!VALID_NAV_SECTIONS.has(sectionCandidate)) {
    return {};
  }

  const parsed: Partial<PersistedNavigationState> = {
    activeSection: sectionCandidate,
  };

  const subSegment = segments[1];
  if (sectionCandidate === 'contabilidad') {
    const subView = normalizeAccountingSubView(subSegment);
    if (subView) {
      parsed.accountingSubView = subView;
    }
    parsed.selectedClientDashboardId = null;
  } else if (sectionCandidate === 'facturas') {
    if (subSegment && VALID_INVOICES_TABS.has(subSegment.toLowerCase() as InvoicesTab)) {
      parsed.invoicesTab = subSegment.toLowerCase() as InvoicesTab;
    }
    parsed.selectedClientDashboardId = null;
  } else if (sectionCandidate === 'clientes') {
    if (subSegment) {
      try {
        parsed.selectedClientDashboardId = decodeURIComponent(subSegment);
      } catch {
        parsed.selectedClientDashboardId = subSegment;
      }
    } else {
      parsed.selectedClientDashboardId = null;
    }
  } else {
    parsed.selectedClientDashboardId = null;
  }

  return parsed;
}

function getSafeSessionStorage(
  override?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (override !== undefined) return override;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore restricted/private mode storage access errors
  }
  return null;
}

function getSafeWindowHash(override?: string): string {
  if (override !== undefined) return override;
  try {
    if (typeof window !== 'undefined' && window.location) {
      return window.location.hash || '';
    }
  } catch {
    // Ignore non-browser environments
  }
  return '';
}

function setSafeWindowHash(nextHash: string, updateHash?: (hash: string) => void): void {
  if (updateHash) {
    try {
      updateHash(nextHash);
    } catch {
      // Ignore callback failure
    }
    return;
  }

  try {
    if (typeof window === 'undefined' || !window.location) return;
    if (window.location.hash === nextHash) return;
    if (window.history && typeof window.history.replaceState === 'function') {
      const base = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', `${base}${nextHash}`);
    } else {
      window.location.hash = nextHash;
    }
  } catch {
    // Ignore history/location errors in restricted environments
  }
}

export interface ReadNavigationOptions {
  hash?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  organizationId?: string | null;
}

/**
 * Safely reads persisted navigation state from sessionStorage and URL hash.
 * URL hash takes precedence for active section / sub-tab / client dashboard when present,
 * while sessionStorage restores filters and secondary state.
 */
export function readPersistedNavigationState(
  options?: ReadNavigationOptions
): PersistedNavigationState {
  const result: PersistedNavigationState = { ...DEFAULT_NAVIGATION_STATE };

  // 1. Read from sessionStorage (scoped by organizationId when provided)
  const storage = getSafeSessionStorage(options?.storage);
  const storageKey = getNavigationStorageKey(options?.organizationId);
  if (storage) {
    try {
      const raw = storage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Record<keyof PersistedNavigationState, unknown>>;
        if (parsed && typeof parsed === 'object') {
          if (
            typeof parsed.activeSection === 'string' &&
            VALID_NAV_SECTIONS.has(parsed.activeSection as NavSection)
          ) {
            result.activeSection = parsed.activeSection as NavSection;
          }

          const subView = normalizeAccountingSubView(parsed.accountingSubView);
          if (subView) {
            result.accountingSubView = subView;
          }

          if (typeof parsed.accountingAccountFilter === 'string') {
            result.accountingAccountFilter = parsed.accountingAccountFilter;
          }

          if (typeof parsed.accountingSearchFilter === 'string') {
            result.accountingSearchFilter = parsed.accountingSearchFilter;
          }

          if (
            typeof parsed.invoicesTab === 'string' &&
            VALID_INVOICES_TABS.has(parsed.invoicesTab as InvoicesTab)
          ) {
            result.invoicesTab = parsed.invoicesTab as InvoicesTab;
          }

          if (typeof parsed.selectedClientDashboardId === 'string' && parsed.selectedClientDashboardId.trim()) {
            result.selectedClientDashboardId = parsed.selectedClientDashboardId;
          } else if (parsed.selectedClientDashboardId === null) {
            result.selectedClientDashboardId = null;
          }

          if (typeof parsed.activityFilter === 'string' && parsed.activityFilter.trim()) {
            result.activityFilter = parsed.activityFilter as ActivityFilter;
          }

          if (
            typeof parsed.periodFilter === 'string' &&
            VALID_PERIOD_FILTERS.has(parsed.periodFilter as PeriodFilter)
          ) {
            result.periodFilter = parsed.periodFilter as PeriodFilter;
          }
        }
      }
    } catch {
      // Ignore malformed JSON or storage errors
    }
  }

  // 2. Apply URL hash overrides if present and valid
  try {
    const hashState = parseNavigationHash(getSafeWindowHash(options?.hash));
    if (hashState.activeSection) {
      result.activeSection = hashState.activeSection;
    }
    if (hashState.accountingSubView) {
      result.accountingSubView = hashState.accountingSubView;
    }
    if (hashState.invoicesTab) {
      result.invoicesTab = hashState.invoicesTab;
    }
    if ('selectedClientDashboardId' in hashState) {
      result.selectedClientDashboardId = hashState.selectedClientDashboardId ?? null;
    }
  } catch {
    // Ignore hash parse errors
  }

  return result;
}

export interface WriteNavigationOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  updateHash?: (hash: string) => void;
  organizationId?: string | null;
}

/**
 * Safely persists navigation state to sessionStorage and updates URL hash.
 */
export function writePersistedNavigationState(
  state: PersistedNavigationState,
  options?: WriteNavigationOptions
): string {
  const sanitized: PersistedNavigationState = {
    activeSection: VALID_NAV_SECTIONS.has(state.activeSection) ? state.activeSection : 'inicio',
    accountingSubView: normalizeAccountingSubView(state.accountingSubView) ?? 'balance',
    accountingAccountFilter: state.accountingAccountFilter || undefined,
    accountingSearchFilter: state.accountingSearchFilter || undefined,
    invoicesTab: VALID_INVOICES_TABS.has(state.invoicesTab) ? state.invoicesTab : 'emitidas',
    selectedClientDashboardId:
      typeof state.selectedClientDashboardId === 'string' && state.selectedClientDashboardId.trim()
        ? state.selectedClientDashboardId.trim()
        : null,
    activityFilter:
      typeof state.activityFilter === 'string' && state.activityFilter.trim()
        ? state.activityFilter
        : 'Todas las actividades',
    periodFilter: VALID_PERIOD_FILTERS.has(state.periodFilter) ? state.periodFilter : 'quarter',
  };

  const storage = getSafeSessionStorage(options?.storage);
  const storageKey = getNavigationStorageKey(options?.organizationId);
  if (storage) {
    try {
      storage.setItem(storageKey, JSON.stringify(sanitized));
    } catch {
      // Ignore quota / private browsing errors
    }
  }

  const nextHash = buildNavigationHash(sanitized);
  setSafeWindowHash(nextHash, options?.updateHash);
  return nextHash;
}

/**
 * Clears persisted navigation state (e.g. on explicit sign-out) and resets hash to #/inicio.
 */
export function clearPersistedNavigationState(options?: WriteNavigationOptions): void {
  const storage = getSafeSessionStorage(options?.storage);
  const storageKey = getNavigationStorageKey(options?.organizationId);
  if (storage) {
    try {
      storage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
  }

  setSafeWindowHash('#/inicio', options?.updateHash);
}
