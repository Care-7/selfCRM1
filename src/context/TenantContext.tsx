import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import type { AuthChangeEvent, User, Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type {
  Organization,
  OrganizationMember,
  BusinessActivity,
  Profile,
  CreateTenantWorkspaceParams,
} from '../types/database';

export interface TenantContextType {
  isConfigured: boolean;
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  organization: Organization | null;
  activities: BusinessActivity[];
  loading: boolean;
  needsOnboarding: boolean;
  signOut: () => Promise<void>;
  refreshTenant: () => Promise<void>;
  createWorkspace: (params: CreateTenantWorkspaceParams) => Promise<string>;
}

/**
 * Preserves the previous object/array reference when the serialized payload is identical,
 * avoiding unnecessary downstream re-renders or effect re-triggers on silent refreshes.
 */
export function mergeIfSerializedChanged<T>(prev: T, next: T): T {
  try {
    if (prev === next) return prev;
    if (JSON.stringify(prev) === JSON.stringify(next)) {
      return prev;
    }
  } catch {
    // Fall back to returning next if serialization fails
  }
  return next;
}

export interface AuthStateChangeDeps {
  activeUserIdRef: { current: string | null };
  isMounted: () => boolean;
  setSession: (session: Session | null) => void;
  setUser: (user: User | null) => void;
  setProfile: (profile: Profile | null) => void;
  setOrganization: (org: Organization | null) => void;
  setActivities: (activities: BusinessActivity[]) => void;
  setNeedsOnboarding: (needs: boolean) => void;
  setLoading: (loading: boolean) => void;
  loadTenantData: (userId: string) => Promise<void>;
}

/**
 * Handles Supabase auth state transitions without unmounting the UI on silent token refreshes
 * or tab-focus recovery events for the already-authenticated user.
 */
export async function handleSupabaseAuthStateChange(
  event: AuthChangeEvent | string,
  nextSession: Session | null,
  deps: AuthStateChangeDeps
): Promise<'silent_refresh' | 'user_switched' | 'signed_out' | 'unmounted'> {
  if (!deps.isMounted()) return 'unmounted';

  const nextUser = nextSession?.user ?? null;
  const nextUserId = nextUser?.id ?? null;

  if (nextUser && nextUserId) {
    deps.setSession(nextSession);
    deps.setUser(nextUser);

    // Same authenticated user (TOKEN_REFRESHED, SIGNED_IN on tab focus, USER_UPDATED, INITIAL_SESSION):
    // update session silently in background — NEVER call setLoading(true) or unmount the app.
    if (deps.activeUserIdRef.current === nextUserId) {
      if (event === 'USER_UPDATED') {
        await deps.loadTenantData(nextUserId);
      }
      return 'silent_refresh';
    }

    // Initial login or switched to a different user
    deps.activeUserIdRef.current = nextUserId;
    deps.setLoading(true);
    try {
      await deps.loadTenantData(nextUserId);
    } finally {
      if (deps.isMounted()) deps.setLoading(false);
    }
    return 'user_switched';
  }

  // Signed out / session cleared
  deps.activeUserIdRef.current = null;
  deps.setSession(null);
  deps.setUser(null);
  deps.setProfile(null);
  deps.setOrganization(null);
  deps.setActivities([]);
  deps.setNeedsOnboarding(false);
  deps.setLoading(false);
  return 'signed_out';
}

const TenantContext = createContext<TenantContextType | undefined>(undefined);

export const TenantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [activities, setActivities] = useState<BusinessActivity[]>([]);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [needsOnboarding, setNeedsOnboarding] = useState<boolean>(false);
  const activeUserIdRef = useRef<string | null>(null);

  const loadTenantData = useCallback(async (userId: string) => {
    if (!isSupabaseConfigured) return;

    try {
      // 1. Fetch user profile
      const { data: profileData } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (profileData) {
        setProfile((prev) => mergeIfSerializedChanged(prev, profileData));
      }

      // 2. Fetch memberships
      const { data: members, error: membersError } = await supabase
        .from('organization_members')
        .select('*')
        .eq('user_id', userId)
        .limit(1);

      if (membersError) {
        console.error('Error fetching organization members:', membersError.message);
      }

      const memberList = (members as unknown as OrganizationMember[]) || [];
      if (memberList.length === 0) {
        setOrganization(null);
        setActivities((prev) => (prev.length === 0 ? prev : []));
        setNeedsOnboarding(true);
        return;
      }

      const activeOrgId = memberList[0].organization_id;

      // 3. Fetch Organization details
      const { data: orgData, error: orgError } = await supabase
        .from('organizations')
        .select('*')
        .eq('id', activeOrgId)
        .single();

      if (orgError || !orgData) {
        console.error('Error fetching organization details:', orgError?.message);
        setOrganization(null);
        setActivities((prev) => (prev.length === 0 ? prev : []));
        setNeedsOnboarding(true);
        return;
      }

      setOrganization((prev) => mergeIfSerializedChanged(prev, orgData));
      setNeedsOnboarding(false);

      // 4. Fetch Business Activities
      const { data: actsData, error: actsError } = await supabase
        .from('business_activities')
        .select('*')
        .eq('organization_id', activeOrgId)
        .order('name');

      if (actsError) {
        console.error('Error fetching business activities:', actsError.message);
      }

      const nextActivities = actsData || [];
      setActivities((prev) => mergeIfSerializedChanged(prev, nextActivities));
    } catch (err) {
      console.error('Failed loading tenant data:', err);
    }
  }, []);

  const refreshTenant = useCallback(async () => {
    if (user?.id) {
      await loadTenantData(user.id);
    }
  }, [user?.id, loadTenantData]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let isMounted = true;

    const initializeAuth = async () => {
      try {
        const {
          data: { session: initialSession },
        } = await supabase.auth.getSession();
        if (!isMounted) return;

        setSession(initialSession);
        setUser(initialSession?.user ?? null);

        if (initialSession?.user) {
          activeUserIdRef.current = initialSession.user.id;
          await loadTenantData(initialSession.user.id);
        } else {
          activeUserIdRef.current = null;
          setUser(null);
          setOrganization(null);
          setActivities([]);
          setNeedsOnboarding(false);
        }
      } catch (err) {
        console.error('Supabase session initialization error:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    initializeAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, nextSession) => {
      await handleSupabaseAuthStateChange(event, nextSession, {
        activeUserIdRef,
        isMounted: () => isMounted,
        setSession,
        setUser,
        setProfile,
        setOrganization,
        setActivities,
        setNeedsOnboarding,
        setLoading,
        loadTenantData,
      });
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [loadTenantData]);

  const signOut = async () => {
    activeUserIdRef.current = null;
    if (isSupabaseConfigured) {
      await supabase.auth.signOut();
    }
    setUser(null);
    setSession(null);
    setProfile(null);
    setOrganization(null);
    setActivities([]);
    setNeedsOnboarding(false);
  };

  const createWorkspace = async (params: CreateTenantWorkspaceParams): Promise<string> => {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase no está configurado en este entorno.');
    }

    const { data, error } = await (supabase.rpc as any)('create_tenant_workspace', {
      p_org_name: params.p_org_name,
      p_tax_id: params.p_tax_id ?? null,
      p_legal_form: params.p_legal_form ?? 'autonomo',
      p_tax_periodicity: params.p_tax_periodicity ?? 'quarterly',
      p_activities: params.p_activities ?? [],
    });

    if (error) {
      throw error;
    }

    const createdOrgId = data as string;

    // Refresh context with the new organization and activities
    if (user?.id) {
      await loadTenantData(user.id);
    }

    return createdOrgId;
  };

  return (
    <TenantContext.Provider
      value={{
        isConfigured: isSupabaseConfigured,
        user,
        session,
        profile,
        organization,
        activities,
        loading,
        needsOnboarding,
        signOut,
        refreshTenant,
        createWorkspace,
      }}
    >
      {children}
    </TenantContext.Provider>
  );
};

export const useTenant = (): TenantContextType => {
  const context = useContext(TenantContext);
  if (!context) {
    throw new Error('useTenant must be used within a TenantProvider');
  }
  return context;
};
