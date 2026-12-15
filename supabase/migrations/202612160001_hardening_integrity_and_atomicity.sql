-- ==============================================================================
-- Migration: 202612160001_hardening_integrity_and_atomicity.sql
-- Description:
--   1. Irreversible cryptographic immutability for any issued invoice that
--      already has a non-null verifactu_hash (with is_migrated = false), even if
--      organizations.verifactu_enabled is later toggled to false.
--   2. Database-level double-entry validation trigger on public.manual_journal_entries
--      (>= 2 lines, non-empty account codes, ABS(total_debit - total_credit) < 0.01).
--   3. Atomic transactional RPC public.replace_imported_journal_entries_rpc
--      for replacing imported journal entries of a given year in a single transaction.
-- Target: PostgreSQL 15+ / Supabase
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Hardened VeriFactu Immutability Trigger Function
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_verifactu_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_vf_enabled BOOLEAN := false;
  v_must_lock BOOLEAN := false;
BEGIN
  -- Irreversible cryptographic protection: any non-migrated invoice already
  -- stamped with a VeriFactu SHA-256 hash can NEVER be altered or deleted,
  -- regardless of subsequent changes to organizations.verifactu_enabled.
  IF COALESCE(OLD.is_migrated, false) = false AND OLD.verifactu_hash IS NOT NULL THEN
    v_must_lock := true;
  ELSE
    SELECT COALESCE(verifactu_enabled, false)
    INTO v_vf_enabled
    FROM public.organizations
    WHERE id = OLD.organization_id;

    IF COALESCE(v_vf_enabled, false) AND COALESCE(OLD.verifactu_locked, false) = true AND COALESCE(OLD.is_migrated, false) = false THEN
      v_must_lock := true;
    END IF;
  END IF;

  IF NOT v_must_lock THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'VERIFACTU_IMMUTABLE: Las facturas emitidas selladas con VeriFactu no pueden eliminarse. Emita una factura rectificativa.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (OLD.invoice_number IS DISTINCT FROM NEW.invoice_number)
       OR (OLD.series IS DISTINCT FROM NEW.series)
       OR (OLD.sequence_number IS DISTINCT FROM NEW.sequence_number)
       OR (OLD.document_type IS DISTINCT FROM NEW.document_type)
       OR (OLD.issue_date IS DISTINCT FROM NEW.issue_date)
       OR (OLD.issuer_snapshot IS DISTINCT FROM NEW.issuer_snapshot)
       OR (OLD.client_snapshot IS DISTINCT FROM NEW.client_snapshot)
       OR (OLD.lines IS DISTINCT FROM NEW.lines)
       OR (OLD.tax_base IS DISTINCT FROM NEW.tax_base)
       OR (OLD.vat_total IS DISTINCT FROM NEW.vat_total)
       OR (OLD.irpf_total IS DISTINCT FROM NEW.irpf_total)
       OR (OLD.total_amount IS DISTINCT FROM NEW.total_amount)
       OR (OLD.verifactu_hash IS DISTINCT FROM NEW.verifactu_hash)
       OR (OLD.verifactu_prev_hash IS DISTINCT FROM NEW.verifactu_prev_hash)
       OR (OLD.verifactu_timestamp IS DISTINCT FROM NEW.verifactu_timestamp)
       OR (OLD.is_migrated IS DISTINCT FROM NEW.is_migrated)
       OR (OLD.verifactu_locked IS DISTINCT FROM NEW.verifactu_locked)
    THEN
      RAISE EXCEPTION 'VERIFACTU_IMMUTABLE: No está permitido modificar el contenido fiscal de una factura emitida sellada con VeriFactu. Emita una factura rectificativa.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. Double-Entry Validation Trigger on public.manual_journal_entries
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_manual_journal_double_entry()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_line JSONB;
  v_code TEXT;
  v_debit NUMERIC := 0;
  v_credit NUMERIC := 0;
  v_total_debit NUMERIC := 0;
  v_total_credit NUMERIC := 0;
  v_line_count INTEGER := 0;
BEGIN
  IF NEW.lines IS NULL OR jsonb_typeof(NEW.lines) <> 'array' THEN
    RAISE EXCEPTION 'MANUAL_JOURNAL_INVALID_LINES: El asiento contable debe contener un array de apuntes.'
      USING ERRCODE = '23514';
  END IF;

  v_line_count := jsonb_array_length(NEW.lines);
  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'MANUAL_JOURNAL_MIN_LINES: El asiento contable debe tener al menos 2 líneas para cumplir la partida doble.'
      USING ERRCODE = '23514';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(NEW.lines)
  LOOP
    v_code := COALESCE(
      NULLIF(trim(v_line->>'accountCode'), ''),
      NULLIF(trim(v_line->>'account_code'), '')
    );
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'MANUAL_JOURNAL_EMPTY_ACCOUNT: Todas las líneas del asiento deben tener un código de cuenta PGC.'
        USING ERRCODE = '23514';
    END IF;

    v_debit := COALESCE(
      NULLIF(trim(v_line->>'debit'), '')::numeric,
      NULLIF(trim(v_line->>'debe'), '')::numeric,
      0
    );
    v_credit := COALESCE(
      NULLIF(trim(v_line->>'credit'), '')::numeric,
      NULLIF(trim(v_line->>'haber'), '')::numeric,
      0
    );

    IF v_debit < 0 OR v_credit < 0 THEN
      RAISE EXCEPTION 'MANUAL_JOURNAL_NEGATIVE_AMOUNT: Los importes de Debe y Haber no pueden ser negativos.'
        USING ERRCODE = '23514';
    END IF;

    v_total_debit := v_total_debit + v_debit;
    v_total_credit := v_total_credit + v_credit;
  END LOOP;

  IF v_total_debit <= 0 OR ABS(v_total_debit - v_total_credit) >= 0.01 THEN
    RAISE EXCEPTION 'MANUAL_JOURNAL_UNBALANCED: Asiento descuadrado (Debe = %, Haber = %). La diferencia debe ser < 0.01.',
      v_total_debit, v_total_credit
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_manual_journal_double_entry ON public.manual_journal_entries;
CREATE TRIGGER trg_enforce_manual_journal_double_entry
  BEFORE INSERT OR UPDATE ON public.manual_journal_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_manual_journal_double_entry();

-- ------------------------------------------------------------------------------
-- 3. Atomic Transactional Replacement of Imported Journal Entries by Year
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_imported_journal_entries_rpc(
  p_organization_id UUID,
  p_year INTEGER,
  p_entries JSONB
)
RETURNS SETOF public.manual_journal_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_entry JSONB;
  v_inserted public.manual_journal_entries;
  v_start_date DATE;
  v_end_date DATE;
  v_activity_id UUID;
BEGIN
  IF p_organization_id IS NULL OR NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'ACCESS_DENIED: No tienes permisos sobre la organización especificada.'
      USING ERRCODE = '42501';
  END IF;

  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_YEAR: Ejercicio contable no válido (%).', p_year
      USING ERRCODE = '22023';
  END IF;

  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'EMPTY_IMPORT: No hay asientos válidos para reemplazar el ejercicio %.', p_year
      USING ERRCODE = '22023';
  END IF;

  v_start_date := make_date(p_year, 1, 1);
  v_end_date := make_date(p_year, 12, 31);

  -- Delete ONLY source = 'imported' rows for this organization & year atomically
  DELETE FROM public.manual_journal_entries
  WHERE organization_id = p_organization_id
    AND source = 'imported'
    AND entry_date >= v_start_date
    AND entry_date <= v_end_date;

  -- Insert all replacement rows inside the same PostgreSQL transaction
  -- (trg_enforce_manual_journal_double_entry validates each row; any error rolls back DELETE too)
  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    v_activity_id := NULLIF(trim(v_entry->>'activity_id'), '')::uuid;

    INSERT INTO public.manual_journal_entries (
      organization_id,
      activity_id,
      entry_date,
      document_number,
      concept,
      source,
      lines
    )
    VALUES (
      p_organization_id,
      v_activity_id,
      (v_entry->>'entry_date')::date,
      NULLIF(trim(v_entry->>'document_number'), ''),
      trim(v_entry->>'concept'),
      'imported',
      COALESCE(v_entry->'lines', '[]'::jsonb)
    )
    RETURNING * INTO v_inserted;

    RETURN NEXT v_inserted;
  END LOOP;

  RETURN;
END;
$$;

GRANT EXECUTE ON FUNCTION public.replace_imported_journal_entries_rpc(UUID, INTEGER, JSONB) TO authenticated;
