/**
 * Database error handling and normalization utilities for Supabase operations.
 */

/**
 * Normalizes a Spanish or international tax ID:
 * Removes leading/trailing whitespace, converts to uppercase, and strips hyphens and internal spaces.
 */
export function normalizeTaxId(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[\s-]/g, '');
}

/**
 * Validates whether a given string is a valid UUIDv4 / UUID format.
 */
export function isValidUuid(str?: string | null): boolean {
  if (!str || typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str.trim());
}

/**
 * Translates PostgreSQL and Supabase error codes into user-friendly Spanish messages.
 */
export function mapDatabaseError(
  error: unknown,
  entity: 'cliente' | 'proveedor' | 'factura' | 'gasto' | 'registro' | 'asiento contable' = 'registro'
): string {
  if (!error) return 'Error desconocido al procesar la operación.';

  const err = error as { code?: string; message?: string; details?: string };
  const message = err.message || '';
  const code = err.code;

  if (message.includes('VERIFACTU_IMMUTABLE')) {
    return 'Inmutabilidad VeriFactu (RD 1007/2023): Las facturas emitidas y selladas no pueden eliminarse ni modificarse fiscalmente. Debe emitir una factura rectificativa.';
  }

  if (code === '23505') {
    if (entity === 'gasto') {
      return 'Ya existe una factura registrada con este mismo número y proveedor en tu organización.';
    }
    if (message.includes('account_code') || err.details?.includes('account_code')) {
      return `Ya existe un ${entity} con esta subcuenta PGC en tu organización.`;
    }
    return `Ya existe un ${entity} con este NIF/CIF en tu organización.`;
  }
  if (code === '23503') {
    const details = err.details || '';
    const isDeleteReferenceConflict =
      message.toLowerCase().includes('is still referenced') ||
      details.toLowerCase().includes('is still referenced') ||
      message.toLowerCase().includes('update or delete on table');

    if (isDeleteReferenceConflict) {
      if (entity === 'cliente') {
        return 'No se puede eliminar este cliente porque tiene facturas asociadas. Puedes archivarlo o desactivarlo para conservar su historial contable.';
      }
      if (entity === 'proveedor') {
        return 'No se puede eliminar este proveedor porque tiene gastos o facturas asociadas. Puedes archivarlo o desactivarlo para conservar su historial contable.';
      }
      return 'No se puede eliminar este registro porque tiene documentos o movimientos contables vinculados.';
    }

    return 'Referencia no válida a una actividad económica u organización.';
  }
  if (code === '42501') {
    return 'Permisos insuficientes o sesión no autorizada para esta organización.';
  }
  if (code === '23514') {
    return 'Uno de los valores proporcionados no cumple con las restricciones requeridas.';
  }
  if (code === '42P01') {
    return `La tabla de ${entity === 'cliente' ? 'clientes' : entity === 'proveedor' ? 'proveedores' : 'datos'} no existe en la base de datos. Aplica las migraciones de Supabase.`;
  }
  if (code === '22P02') {
    return 'Formato de identificador (UUID) o valor numérico no válido.';
  }

  return err.message || 'Error en la base de datos al realizar la operación.';
}
