-- ============================================================================
-- Migration: 202612140001_received_invoices_due_date.sql
-- Adds optional due_date column to public.received_invoices for OCR extraction
-- and payment maturity tracking. Strictly additive and idempotent.
-- ============================================================================

ALTER TABLE public.received_invoices
  ADD COLUMN IF NOT EXISTS due_date DATE;
