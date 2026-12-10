import { supabase } from '../lib/supabase';
import type { SupplierRow, CreateSupplierInput, UpdateSupplierInput } from '../types/database';
import { mapDatabaseError, normalizeTaxId, isValidUuid } from './databaseErrors';

/**
 * Fetches all suppliers belonging to the specified organization.
 * Protected by Supabase Row Level Security.
 */
export async function listSuppliers(organizationId: string): Promise<SupplierRow[]> {
  if (!organizationId) return [];

  const { data, error } = await (supabase
    .from('suppliers') as any)
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(mapDatabaseError(error, 'proveedor'));
  }

  return (data as SupplierRow[]) || [];
}

/**
 * Creates a new supplier record in Supabase with normalized tax ID.
 */
export async function createSupplier(input: CreateSupplierInput): Promise<SupplierRow> {
  const normalizedTaxId = normalizeTaxId(input.tax_id);
  if (!input.name?.trim()) {
    throw new Error('El nombre o razón social del proveedor es obligatorio.');
  }

  const sanitizedActivityId = isValidUuid(input.activity_id) ? input.activity_id : null;

  const { data, error } = await (supabase
    .from('suppliers') as any)
    .insert({
      organization_id: input.organization_id,
      activity_id: sanitizedActivityId,
      name: input.name.trim(),
      tax_id: normalizedTaxId || null,
      account_code: input.account_code?.trim() || null,
      email: input.email?.trim() || null,
      phone: input.phone?.trim() || null,
      address: input.address?.trim() || null,
      city: input.city?.trim() || null,
      postal_code: input.postal_code?.trim() || null,
      country: input.country?.trim() || 'ES',
      default_vat_rate: Number(input.default_vat_rate ?? 21.00),
      default_irpf_rate: Number(input.default_irpf_rate ?? 0.00),
      default_expense_category: input.default_expense_category?.trim() || null,
      iban: input.iban?.trim() || null,
      notes: input.notes?.trim() || null,
      is_active: input.is_active ?? true,
    })
    .select('*')
    .single();

  if (error) {
    throw new Error(mapDatabaseError(error, 'proveedor'));
  }

  return data as SupplierRow;
}

/**
 * Updates an existing supplier record in Supabase.
 */
export async function updateSupplier(
  id: string,
  organizationId: string,
  input: UpdateSupplierInput
): Promise<SupplierRow> {
  if (!id) throw new Error('Identificador de proveedor no proporcionado.');
  if (!organizationId) throw new Error('Identificador de organización no proporcionado.');

  const updatePayload: Record<string, unknown> = {};

  if (input.name !== undefined) {
    if (!input.name.trim()) throw new Error('El nombre no puede estar vacío.');
    updatePayload.name = input.name.trim();
  }
  if (input.tax_id !== undefined) {
    const norm = normalizeTaxId(input.tax_id);
    updatePayload.tax_id = norm || null;
  }
  if (input.account_code !== undefined) {
    updatePayload.account_code = input.account_code?.trim() || null;
  }
  if (input.activity_id !== undefined) {
    updatePayload.activity_id = isValidUuid(input.activity_id) ? input.activity_id : null;
  }
  if (input.email !== undefined) updatePayload.email = input.email?.trim() || null;
  if (input.phone !== undefined) updatePayload.phone = input.phone?.trim() || null;
  if (input.address !== undefined) updatePayload.address = input.address?.trim() || null;
  if (input.city !== undefined) updatePayload.city = input.city?.trim() || null;
  if (input.postal_code !== undefined) updatePayload.postal_code = input.postal_code?.trim() || null;
  if (input.country !== undefined) updatePayload.country = input.country?.trim() || 'ES';
  if (input.default_vat_rate !== undefined) updatePayload.default_vat_rate = Number(input.default_vat_rate);
  if (input.default_irpf_rate !== undefined) updatePayload.default_irpf_rate = Number(input.default_irpf_rate);
  if (input.default_expense_category !== undefined) {
    updatePayload.default_expense_category = input.default_expense_category?.trim() || null;
  }
  if (input.iban !== undefined) updatePayload.iban = input.iban?.trim() || null;
  if (input.notes !== undefined) updatePayload.notes = input.notes?.trim() || null;
  if (input.is_active !== undefined) updatePayload.is_active = input.is_active;

  const { data, error } = await (supabase
    .from('suppliers') as any)
    .update(updatePayload)
    .eq('id', id)
    .eq('organization_id', organizationId)
    .select('*')
    .single();

  if (error) {
    throw new Error(mapDatabaseError(error, 'proveedor'));
  }

  return data as SupplierRow;
}

/**
 * Permanently deletes a supplier record in Supabase.
 * Protects accounting referential integrity by blocking deletion when linked expenses exist.
 */
export async function deleteSupplier(id: string, organizationId: string): Promise<void> {
  if (!id || !organizationId) throw new Error('Identificadores no válidos para eliminar proveedor.');

  const { data: linkedExpenses, error: checkError } = await (supabase
    .from('received_invoices') as any)
    .select('id')
    .eq('supplier_id', id)
    .eq('organization_id', organizationId)
    .limit(1);

  if (checkError) {
    throw new Error(mapDatabaseError(checkError, 'proveedor'));
  }

  if (Array.isArray(linkedExpenses) && linkedExpenses.length > 0) {
    throw new Error(
      'No se puede eliminar este proveedor porque tiene gastos o facturas asociadas. Puedes archivarlo o desactivarlo para conservar su historial contable.'
    );
  }

  const { error } = await (supabase
    .from('suppliers') as any)
    .delete()
    .eq('id', id)
    .eq('organization_id', organizationId);

  if (error) {
    throw new Error(mapDatabaseError(error, 'proveedor'));
  }
}

/**
 * Toggles or sets active/archive status for a supplier.
 */
export async function archiveSupplier(
  id: string,
  organizationId: string,
  isActive = false
): Promise<SupplierRow> {
  return updateSupplier(id, organizationId, { is_active: isActive });
}
