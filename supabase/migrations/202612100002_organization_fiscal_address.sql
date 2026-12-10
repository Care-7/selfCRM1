-- Migration: Add full fiscal address and contact/bank details to organizations
-- Idempotent migration for issuer data in PDFs and fiscal documents

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS postal_code TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS iban TEXT;
