import { supabase } from '../lib/supabase';
import { isValidUuid, mapDatabaseError } from './databaseErrors';

export interface UpdateOrganizationProfileInput {
  name: string;
  tax_id: string | null;
  address: string | null;
  legal_form: 'sl' | 'autonomo';
  verifactu_enabled: boolean;
  custom_rules?: Record<string, unknown>;
}

/**
 * Updates `custom_rules` JSONB on `public.organizations` strictly scoped to `organizationId`.
 */
export async function updateOrganizationCustomRules(
  organizationId: string,
  currentCustomRules: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!isValidUuid(organizationId)) {
    throw new Error('Identificador de organización no válido.');
  }

  const mergedCustomRules: Record<string, unknown> = {
    ...(currentCustomRules || {}),
    ...patch,
  };

  const { error } = await (supabase.from('organizations') as any)
    .update({ custom_rules: mergedCustomRules })
    .eq('id', organizationId);

  if (error) {
    throw new Error(mapDatabaseError(error, 'registro'));
  }

  return mergedCustomRules;
}

/**
 * Updates fiscal profile settings and optional custom rules on `public.organizations`.
 */
export async function updateOrganizationProfile(
  organizationId: string,
  input: UpdateOrganizationProfileInput
): Promise<void> {
  if (!isValidUuid(organizationId)) {
    throw new Error('Identificador de organización no válido.');
  }

  const payload: Record<string, unknown> = {
    name: input.name,
    tax_id: input.tax_id,
    address: input.address,
    legal_form: input.legal_form,
    verifactu_enabled: input.verifactu_enabled,
  };

  if (input.custom_rules !== undefined) {
    payload.custom_rules = input.custom_rules;
  }

  const { error } = await (supabase.from('organizations') as any)
    .update(payload)
    .eq('id', organizationId);

  if (error) {
    throw new Error(mapDatabaseError(error, 'registro'));
  }
}
