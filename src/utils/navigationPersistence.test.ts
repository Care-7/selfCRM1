import test from 'node:test';
import assert from 'node:assert/strict';
import type { Session, User } from '@supabase/supabase-js';
import {
  NAV_STORAGE_KEY,
  DEFAULT_NAVIGATION_STATE,
  buildNavigationHash,
  parseNavigationHash,
  readPersistedNavigationState,
  writePersistedNavigationState,
  clearPersistedNavigationState,
  normalizeAccountingSubView,
  type PersistedNavigationState,
} from './navigationPersistence';
import {
  handleSupabaseAuthStateChange,
  mergeIfSerializedChanged,
  type AuthStateChangeDeps,
} from '../context/TenantContext';
import type { BusinessActivity, Organization } from '../types/database';

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    size: () => map.size,
  };
}

test('navigationPersistence serializes, restores, and maps URL hashes across all sections and subtabs', () => {
  const storage = createMockStorage();
  let currentHash = '';

  const stateToSave: PersistedNavigationState = {
    activeSection: 'contabilidad',
    accountingSubView: 'diario',
    accountingAccountFilter: '4300002',
    accountingSearchFilter: 'CASA 2A',
    invoicesTab: 'recibidas',
    selectedClientDashboardId: null,
    activityFilter: 'Contabilidad Comunidades',
    periodFilter: 'year',
  };

  const writtenHash = writePersistedNavigationState(stateToSave, {
    storage,
    updateHash: (h) => {
      currentHash = h;
    },
  });

  assert.equal(writtenHash, '#/contabilidad/diario');
  assert.equal(currentHash, '#/contabilidad/diario');

  // Restore from both storage + hash
  const restored = readPersistedNavigationState({ storage, hash: currentHash });
  assert.deepEqual(restored, stateToSave);

  // Sumas y Saldos maps cleanly between internal 'trial' and URL '#/contabilidad/sumas_saldos'
  const trialHash = writePersistedNavigationState(
    { ...stateToSave, accountingSubView: 'trial' },
    { storage, updateHash: (h) => (currentHash = h) }
  );
  assert.equal(trialHash, '#/contabilidad/sumas_saldos');
  assert.equal(normalizeAccountingSubView('sumas_saldos'), 'trial');
  assert.equal(normalizeAccountingSubView('trial'), 'trial');
  const restoredTrial = readPersistedNavigationState({ storage, hash: '#/contabilidad/sumas_saldos' });
  assert.equal(restoredTrial.accountingSubView, 'trial');

  // Facturas recibidas
  const invHash = buildNavigationHash({
    activeSection: 'facturas',
    accountingSubView: 'balance',
    invoicesTab: 'recibidas',
    selectedClientDashboardId: null,
  });
  assert.equal(invHash, '#/facturas/recibidas');
  const restoredInvoices = readPersistedNavigationState({ storage, hash: '#/facturas/recibidas' });
  assert.equal(restoredInvoices.activeSection, 'facturas');
  assert.equal(restoredInvoices.invoicesTab, 'recibidas');

  // Client 360 dashboard deep link
  const clientHash = writePersistedNavigationState(
    {
      ...stateToSave,
      activeSection: 'clientes',
      selectedClientDashboardId: 'cli-uuid-42',
    },
    { storage, updateHash: (h) => (currentHash = h) }
  );
  assert.equal(clientHash, '#/clientes/cli-uuid-42');
  const restoredClient = readPersistedNavigationState({ storage, hash: clientHash });
  assert.equal(restoredClient.activeSection, 'clientes');
  assert.equal(restoredClient.selectedClientDashboardId, 'cli-uuid-42');
  assert.equal(restoredClient.activityFilter, 'Contabilidad Comunidades');
  assert.equal(restoredClient.periodFilter, 'year');
});

test('clearPersistedNavigationState removes sessionStorage key and resets hash to #/inicio', () => {
  const storage = createMockStorage();
  let currentHash = '#/contabilidad/mayor';

  writePersistedNavigationState(
    {
      ...DEFAULT_NAVIGATION_STATE,
      activeSection: 'contabilidad',
      accountingSubView: 'mayor',
    },
    { storage, updateHash: (h) => (currentHash = h) }
  );
  assert.ok(storage.getItem(NAV_STORAGE_KEY));
  assert.equal(currentHash, '#/contabilidad/mayor');

  clearPersistedNavigationState({
    storage,
    updateHash: (h) => (currentHash = h),
  });

  assert.equal(storage.getItem(NAV_STORAGE_KEY), null);
  assert.equal(currentHash, '#/inicio');
  const afterClear = readPersistedNavigationState({ storage, hash: currentHash });
  assert.equal(afterClear.activeSection, 'inicio');
  assert.equal(afterClear.accountingSubView, 'balance');
});

test('navigationPersistence fails safely when storage throws or contains malformed JSON', () => {
  const brokenStorage = {
    getItem: () => {
      throw new Error('SecurityError: storage disabled');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };

  assert.doesNotThrow(() => {
    const hash = writePersistedNavigationState(
      { ...DEFAULT_NAVIGATION_STATE, activeSection: 'contabilidad', accountingSubView: 'mayor' },
      { storage: brokenStorage, updateHash: () => {} }
    );
    assert.equal(hash, '#/contabilidad/mayor');
  });

  const restoredFromHashOnly = readPersistedNavigationState({
    storage: brokenStorage,
    hash: '#/contabilidad/mayor',
  });
  assert.equal(restoredFromHashOnly.activeSection, 'contabilidad');
  assert.equal(restoredFromHashOnly.accountingSubView, 'mayor');

  const malformedStorage = createMockStorage();
  malformedStorage.setItem(NAV_STORAGE_KEY, '{not-valid-json');
  const fallback = readPersistedNavigationState({ storage: malformedStorage, hash: '#/invalid/route' });
  assert.deepEqual(fallback, DEFAULT_NAVIGATION_STATE);
  assert.deepEqual(parseNavigationHash(''), {});
});

test('TenantContext auth state handler performs silent refresh without setLoading(true) on TOKEN_REFRESHED / SIGNED_IN for same user', async () => {
  const loadingCalls: boolean[] = [];
  let loadTenantCount = 0;
  let latestSession: Session | null = null;
  let latestUser: User | null = null;

  const activeUserIdRef = { current: 'user-abc-123' as string | null };

  const deps: AuthStateChangeDeps = {
    activeUserIdRef,
    isMounted: () => true,
    setSession: (s) => {
      latestSession = s;
    },
    setUser: (u) => {
      latestUser = u;
    },
    setProfile: () => {},
    setOrganization: () => {},
    setActivities: () => {},
    setNeedsOnboarding: () => {},
    setLoading: (v) => {
      loadingCalls.push(v);
    },
    loadTenantData: async () => {
      loadTenantCount += 1;
    },
  };

  const makeSession = (userId: string, token: string): Session =>
    ({
      access_token: token,
      refresh_token: 'ref-1',
      expires_in: 3600,
      token_type: 'bearer',
      user: { id: userId, email: `${userId}@example.com` } as User,
    }) as Session;

  // 1. TOKEN_REFRESHED for same user (tab switch / background refresh)
  const r1 = await handleSupabaseAuthStateChange('TOKEN_REFRESHED', makeSession('user-abc-123', 'tok-2'), deps);
  assert.equal(r1, 'silent_refresh');
  assert.deepEqual(loadingCalls, [], 'TOKEN_REFRESHED must NEVER call setLoading(true)');
  assert.equal(loadTenantCount, 0, 'TOKEN_REFRESHED must not re-fetch tenant data');
  assert.equal((latestSession as Session | null)?.access_token, 'tok-2');
  assert.equal((latestUser as User | null)?.id, 'user-abc-123');

  // 2. SIGNED_IN emitted by Supabase on browser tab focus recovery for same user
  const r2 = await handleSupabaseAuthStateChange('SIGNED_IN', makeSession('user-abc-123', 'tok-3'), deps);
  assert.equal(r2, 'silent_refresh');
  assert.deepEqual(loadingCalls, [], 'SIGNED_IN for same user must NEVER call setLoading(true) or unmount children');
  assert.equal((latestSession as Session | null)?.access_token, 'tok-3');

  // 3. USER_UPDATED for same user refreshes tenant data silently without setLoading(true)
  const r3 = await handleSupabaseAuthStateChange('USER_UPDATED', makeSession('user-abc-123', 'tok-4'), deps);
  assert.equal(r3, 'silent_refresh');
  assert.deepEqual(loadingCalls, [], 'USER_UPDATED for same user must NEVER call setLoading(true)');
  assert.equal(loadTenantCount, 1);

  // 4. Switching to a different user DOES setLoading(true) -> loadTenantData -> setLoading(false)
  const r4 = await handleSupabaseAuthStateChange('SIGNED_IN', makeSession('user-other-999', 'tok-5'), deps);
  assert.equal(r4, 'user_switched');
  assert.deepEqual(loadingCalls, [true, false]);
  assert.equal(activeUserIdRef.current, 'user-other-999');
  assert.equal(loadTenantCount, 2);

  // 5. SIGNED_OUT resets activeUserIdRef and sets loading false
  const r5 = await handleSupabaseAuthStateChange('SIGNED_OUT', null, deps);
  assert.equal(r5, 'signed_out');
  assert.equal(activeUserIdRef.current, null);
  assert.equal(latestSession, null);
  assert.equal(loadingCalls[loadingCalls.length - 1], false);
});

test('mergeIfSerializedChanged preserves references when organization and activities are unchanged', () => {
  const org1: Organization = {
    id: 'org-1',
    name: 'Estudio Contable SL',
    tax_id: 'B12345678',
    legal_form: 'sl',
    tax_periodicity: 'quarterly',
    verifactu_enabled: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const orgClone: Organization = { ...org1 };
  const orgModified: Organization = { ...org1, verifactu_enabled: true };

  assert.equal(
    mergeIfSerializedChanged(org1, orgClone),
    org1,
    'Identical organization payload must keep the previous object reference'
  );
  assert.equal(
    mergeIfSerializedChanged(org1, orgModified),
    orgModified,
    'Modified organization payload must return the new object reference'
  );

  const acts1: BusinessActivity[] = [
    {
      id: 'act-1',
      organization_id: 'org-1',
      name: 'Contabilidad',
      iae_code: '842',
      invoice_series_prefix: 'CC',
      default_vat_rate: 21,
      default_irpf_rate: 0,
      is_active: true,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];
  const actsClone: BusinessActivity[] = [{ ...acts1[0] }];
  assert.equal(
    mergeIfSerializedChanged(acts1, actsClone),
    acts1,
    'Identical activities array must keep the previous array reference'
  );
});
