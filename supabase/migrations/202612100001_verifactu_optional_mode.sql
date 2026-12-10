-- ==============================================================================
-- Migration: 202612100001_verifactu_optional_mode.sql
-- Description:
--   1. Add verifactu_enabled (DEFAULT false) to public.organizations so VeriFactu
--      can remain on-hold by default and allow free editing of issued invoices.
--   2. Ensure email is nullable (optional) in public.clients and public.suppliers.
--   3. Update enforce_verifactu_immutability() trigger to allow UPDATE/DELETE
--      whenever organization.verifactu_enabled = false.
--   4. Update issue_invoice_atomic() RPC to preserve manual invoice_number,
--      advance business_activities.next_invoice_number when appropriate,
--      and honor organization.verifactu_enabled.
-- Target: PostgreSQL 15+ / Supabase
-- ==============================================================================

-- 1. Optional VeriFactu toggle on organizations (default false = On-Hold)
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS verifactu_enabled BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.organizations.verifactu_enabled IS
  'When false (on-hold), issued invoices can be freely edited without VeriFactu cryptographic locking or AEAT QR stamping.';

-- 2. Ensure email is optional (nullable) on clients and suppliers
ALTER TABLE public.clients
  ALTER COLUMN email DROP NOT NULL;

ALTER TABLE public.suppliers
  ALTER COLUMN email DROP NOT NULL;

-- 3. Drop rigid (organization_id, series, sequence_number) unique constraint so
--    manual/edited invoice numbers never collide unexpectedly on sequence_number,
--    while keeping (organization_id, invoice_number) strictly unique.
ALTER TABLE public.issued_invoices
  DROP CONSTRAINT IF EXISTS issued_invoices_org_series_seq_unique;

-- 4. Update VeriFactu Immutability Trigger to respect organizations.verifactu_enabled
CREATE OR REPLACE FUNCTION public.enforce_verifactu_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_vf_enabled BOOLEAN := false;
BEGIN
  -- Check whether VeriFactu enforcement is enabled for this organization
  SELECT COALESCE(verifactu_enabled, false)
  INTO v_vf_enabled
  FROM public.organizations
  WHERE id = OLD.organization_id;

  -- When VeriFactu is on-hold (false), allow free editing and deletion
  IF NOT COALESCE(v_vf_enabled, false) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  -- When VeriFactu is enabled, strictly enforce RD 1007/2023 immutability
  IF TG_OP = 'DELETE' THEN
    IF OLD.verifactu_locked = true AND OLD.is_migrated = false THEN
      RAISE EXCEPTION 'VERIFACTU_IMMUTABLE: Las facturas emitidas sujetas a VeriFactu no pueden eliminarse. Emita una factura rectificativa.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.verifactu_locked = true AND OLD.is_migrated = false THEN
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
        RAISE EXCEPTION 'VERIFACTU_IMMUTABLE: No está permitido modificar el contenido fiscal de una factura emitida sujeta a VeriFactu. Emita una factura rectificativa.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

-- 5. Replace public.issue_invoice_atomic to support manual invoice_number & optional VeriFactu
DROP FUNCTION IF EXISTS public.issue_invoice_atomic(
  UUID, TEXT, TEXT, JSONB, JSONB, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  UUID, UUID, DATE, DATE, TEXT, TEXT, TEXT, UUID, TEXT, UUID, BOOLEAN
);

CREATE OR REPLACE FUNCTION public.issue_invoice_atomic(
  p_organization_id UUID,
  p_series TEXT,
  p_document_type TEXT,
  p_issuer_snapshot JSONB,
  p_client_snapshot JSONB,
  p_lines JSONB,
  p_tax_base NUMERIC,
  p_vat_total NUMERIC,
  p_irpf_total NUMERIC,
  p_total_amount NUMERIC,
  p_activity_id UUID DEFAULT NULL,
  p_client_id UUID DEFAULT NULL,
  p_issue_date DATE DEFAULT CURRENT_DATE,
  p_due_date DATE DEFAULT NULL,
  p_payment_status TEXT DEFAULT 'pending',
  p_payment_method TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_rectified_invoice_id UUID DEFAULT NULL,
  p_rectification_reason TEXT DEFAULT NULL,
  p_converted_from_id UUID DEFAULT NULL,
  p_is_migrated BOOLEAN DEFAULT FALSE,
  p_invoice_number TEXT DEFAULT NULL,
  p_sequence_number INTEGER DEFAULT NULL,
  p_verifactu_enabled BOOLEAN DEFAULT NULL
)
RETURNS public.issued_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_org_vf_enabled BOOLEAN := false;
  v_effective_vf BOOLEAN := false;
  v_act_next_num INTEGER := 1;
  v_max_seq INTEGER := 0;
  v_next_seq INTEGER;
  v_invoice_number TEXT;
  v_trailing_match TEXT[];
  v_emitted_num INTEGER := NULL;
  v_prev_hash TEXT := '';
  v_ts TIMESTAMPTZ;
  v_ts_iso TEXT;
  v_date_str TEXT;
  v_type_code TEXT;
  v_issuer_nif TEXT;
  v_vat_str TEXT;
  v_total_str TEXT;
  v_canonical TEXT;
  v_hash TEXT := NULL;
  v_qr_url TEXT := NULL;
  v_locked BOOLEAN := false;
  v_status TEXT := 'not_applicable';
  v_result public.issued_invoices;
BEGIN
  -- 1. Security Check: Caller must belong to the active tenant organization
  IF NOT public.is_org_member(p_organization_id) THEN
    RAISE EXCEPTION 'Acceso denegado: no tiene permisos sobre la organización especificada.'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Lock organization record and read VeriFactu setting
  SELECT COALESCE(verifactu_enabled, false)
  INTO v_org_vf_enabled
  FROM public.organizations
  WHERE id = p_organization_id
  FOR UPDATE;

  v_effective_vf := COALESCE(p_verifactu_enabled, v_org_vf_enabled, false);

  -- 3. Read activity's next_invoice_number if applicable
  IF p_activity_id IS NOT NULL THEN
    SELECT COALESCE(next_invoice_number, 1)
    INTO v_act_next_num
    FROM public.business_activities
    WHERE id = p_activity_id
      AND organization_id = p_organization_id;
  END IF;

  SELECT COALESCE(MAX(sequence_number), 0) + 1
  INTO v_max_seq
  FROM public.issued_invoices
  WHERE organization_id = p_organization_id
    AND series = p_series;

  -- 4. Resolve invoice_number strictly honoring manual input if provided
  IF p_invoice_number IS NOT NULL AND TRIM(p_invoice_number) <> '' THEN
    v_invoice_number := TRIM(p_invoice_number);
    v_trailing_match := regexp_match(v_invoice_number, '([0-9]+)$');
    IF v_trailing_match IS NOT NULL AND array_length(v_trailing_match, 1) >= 1 THEN
      v_emitted_num := v_trailing_match[1]::INTEGER;
    END IF;
    v_next_seq := COALESCE(p_sequence_number, v_emitted_num, v_max_seq);
  ELSE
    v_next_seq := COALESCE(
      p_sequence_number,
      CASE
        WHEN p_document_type = 'normal' THEN GREATEST(v_max_seq, COALESCE(v_act_next_num, 1))
        ELSE v_max_seq
      END
    );
    v_invoice_number := p_series || '-' || LPAD(v_next_seq::text, 4, '0');
    v_emitted_num := v_next_seq;
  END IF;

  -- 5. Cryptographic chaining ONLY when VeriFactu is enabled for fiscal documents
  IF v_effective_vf AND p_document_type IN ('normal', 'rectificativa') AND NOT p_is_migrated THEN
    SELECT verifactu_hash
    INTO v_prev_hash
    FROM public.issued_invoices
    WHERE organization_id = p_organization_id
      AND verifactu_hash IS NOT NULL
    ORDER BY verifactu_timestamp DESC, created_at DESC
    LIMIT 1;

    v_prev_hash := COALESCE(v_prev_hash, '');
    v_ts := clock_timestamp();
    v_ts_iso := to_char(v_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    v_date_str := to_char(p_issue_date, 'DD-MM-YYYY');
    v_type_code := CASE WHEN p_document_type = 'rectificativa' THEN 'R1' ELSE 'F1' END;
    v_issuer_nif := UPPER(TRIM(COALESCE(p_issuer_snapshot->>'tax_id', '')));
    v_vat_str := trim(to_char(p_vat_total, 'FM999999999990.00'));
    v_total_str := trim(to_char(p_total_amount, 'FM999999999990.00'));

    v_canonical := 'IDEmisorFactura=' || v_issuer_nif ||
                   '&NumSerieFactura=' || v_invoice_number ||
                   '&FechaExpedicionFactura=' || v_date_str ||
                   '&TipoFactura=' || v_type_code ||
                   '&CuotaTotal=' || v_vat_str ||
                   '&ImporteTotal=' || v_total_str ||
                   '&HuellaAnterior=' || v_prev_hash ||
                   '&FechaHoraHusoGenRegistro=' || v_ts_iso;

    v_hash := UPPER(encode(extensions.digest(convert_to(v_canonical, 'UTF8'), 'sha256'), 'hex'));

    v_qr_url := 'https://sede.agenciatributaria.gob.es/Sede/procedimientoini/ZZ01.shtml?nif=' ||
                v_issuer_nif ||
                '&numserie=' || v_invoice_number ||
                '&fecha=' || v_date_str ||
                '&importe=' || v_total_str;

    v_locked := true;
    v_status := 'generated';
  ELSE
    v_ts := NULL;
    v_hash := NULL;
    v_prev_hash := NULL;
    v_qr_url := NULL;
    v_locked := false;
    v_status := 'not_applicable';
  END IF;

  -- 6. Insert invoice record
  INSERT INTO public.issued_invoices (
    organization_id,
    activity_id,
    client_id,
    document_type,
    series,
    sequence_number,
    invoice_number,
    issue_date,
    due_date,
    issuer_snapshot,
    client_snapshot,
    lines,
    tax_base,
    vat_total,
    irpf_total,
    total_amount,
    payment_status,
    paid_at,
    payment_method,
    notes,
    rectified_invoice_id,
    rectification_reason,
    converted_from_id,
    is_migrated,
    verifactu_locked,
    verifactu_hash,
    verifactu_prev_hash,
    verifactu_timestamp,
    verifactu_qr_url,
    verifactu_status
  ) VALUES (
    p_organization_id,
    p_activity_id,
    p_client_id,
    p_document_type,
    p_series,
    v_next_seq,
    v_invoice_number,
    p_issue_date,
    p_due_date,
    p_issuer_snapshot,
    p_client_snapshot,
    p_lines,
    p_tax_base,
    p_vat_total,
    p_irpf_total,
    p_total_amount,
    p_payment_status,
    CASE WHEN p_payment_status = 'paid' THEN COALESCE(v_ts, clock_timestamp()) ELSE NULL END,
    p_payment_method,
    p_notes,
    p_rectified_invoice_id,
    p_rectification_reason,
    p_converted_from_id,
    p_is_migrated,
    v_locked,
    v_hash,
    v_prev_hash,
    v_ts,
    v_qr_url,
    v_status
  ) RETURNING * INTO v_result;

  -- 7. Advance next_invoice_number on activity if emitted number is numeric and >= current next_invoice_number
  IF p_activity_id IS NOT NULL
     AND p_document_type = 'normal'
     AND v_emitted_num IS NOT NULL
     AND v_emitted_num >= COALESCE(v_act_next_num, 1)
  THEN
    UPDATE public.business_activities
    SET next_invoice_number = v_emitted_num + 1
    WHERE id = p_activity_id
      AND organization_id = p_organization_id;
  END IF;

  -- 8. If converting from proforma/albaran, mark source document as converted
  IF p_converted_from_id IS NOT NULL THEN
    UPDATE public.issued_invoices
    SET notes = COALESCE(notes, '') || ' [Convertida a factura ' || v_invoice_number || ']'
    WHERE id = p_converted_from_id
      AND organization_id = p_organization_id;
  END IF;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.issue_invoice_atomic TO authenticated;
