-- Idempotent migration: add per-tenant custom_rules JSONB column on public.organizations
-- Ensures tenant-specific customizations (such as client430LeadingNumberMapping) are isolated per organization.

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS custom_rules JSONB NOT NULL DEFAULT '{}'::jsonb;
