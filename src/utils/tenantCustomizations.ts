/**
 * Isolated per-tenant customization rules.
 * Base SaaS behavior remains untouched unless an organization explicitly enables a rule
 * in `organizations.custom_rules` (or matches a designated pilot tenant).
 */

export interface OrganizationCustomRules {
  client430LeadingNumberMapping?: boolean;
  dismissedDuplicates?: string[];
  customAccountNames?: Record<string, string>;
}

export interface OrganizationRuleSource {
  name?: string | null;
  custom_rules?: Record<string, unknown> | null;
}

function normalizeOrgName(name?: string | null): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Checks whether the `4300XXX` leading client-number association rule is enabled for this tenant.
 * Strictly opt-in via `custom_rules.client430LeadingNumberMapping === true`, pilot tenant match,
 * or auto-detected when the tenant has numbered clients (`^\s*\d{1,3}\b`) and 430xxxx journal lines
 * (unless explicitly disabled with `client430LeadingNumberMapping === false`).
 */
export function isClient430LeadingNumberEnabled(
  org?: OrganizationRuleSource | null,
  clients?: Array<{ name?: string | null }>,
  manualEntries?: Array<{ lines?: Array<{ accountCode?: string; account_code?: string }> }>
): boolean {
  if (!org || typeof org !== 'object') return false;
  const rules = org.custom_rules && typeof org.custom_rules === 'object' ? org.custom_rules : null;
  if (rules && rules.client430LeadingNumberMapping === true) {
    return true;
  }
  if (rules && rules.client430LeadingNumberMapping === false) {
    return false;
  }
  const normName = normalizeOrgName(org.name);
  if (normName.includes('playa paraiso')) {
    return true;
  }
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeEntries = Array.isArray(manualEntries) ? manualEntries : [];
  if (safeClients.length > 0 && safeEntries.length > 0) {
    const hasNumberedClients = safeClients.some(
      (c) => extractLeadingClientNumber(c?.name) !== null
    );
    if (hasNumberedClients) {
      const has430Subaccounts = safeEntries.some((entry) =>
        Array.isArray(entry?.lines) &&
        entry.lines.some((line) => {
          const code = String(line?.accountCode ?? line?.account_code ?? '')
            .replace(/[\s.]/g, '')
            .trim();
          return code.startsWith('430') && code.length > 3;
        })
      );
      if (has430Subaccounts) return true;
    }
  }
  return false;
}

export function getOrganizationCustomRules(
  org?: OrganizationRuleSource | null,
  clients?: Array<{ name?: string | null }>,
  manualEntries?: Array<{ lines?: Array<{ accountCode?: string; account_code?: string }> }>
): OrganizationCustomRules {
  const rules = org?.custom_rules && typeof org.custom_rules === 'object' ? org.custom_rules : null;
  const dismissedDuplicates = Array.isArray(rules?.dismissedDuplicates)
    ? rules!.dismissedDuplicates.filter((k): k is string => typeof k === 'string')
    : undefined;
  let customAccountNames: Record<string, string> | undefined;
  if (rules?.customAccountNames && typeof rules.customAccountNames === 'object' && !Array.isArray(rules.customAccountNames)) {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(rules.customAccountNames as Record<string, unknown>)) {
      const code = String(k ?? '').replace(/[\s.]/g, '').trim();
      const name = typeof v === 'string' ? v.trim() : '';
      if (code && name) cleaned[code] = name;
    }
    if (Object.keys(cleaned).length > 0) {
      customAccountNames = cleaned;
    }
  }
  return {
    client430LeadingNumberMapping: isClient430LeadingNumberEnabled(org, clients, manualEntries),
    ...(dismissedDuplicates ? { dismissedDuplicates } : {}),
    ...(customAccountNames ? { customAccountNames } : {}),
  };
}

/**
 * Extracts a 1-to-3 digit leading number from a client name:
 * - "46 C Juan Mateo Ordoñez" -> 46
 * - "106 B Sara García" -> 106
 * - "5 C Peter Forten" -> 5
 * Returns null if the name does not start with a 1-3 digit number.
 */
export function extractLeadingClientNumber(clientName?: string | null): number | null {
  const raw = String(clientName ?? '');
  const match = raw.match(/^\s*(\d{1,3})(?:\b|[^0-9])/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  if (!Number.isInteger(num) || num < 0 || num > 999) return null;
  return num;
}

/**
 * Builds the 7-digit PGC client subaccount code (`430` + 4-digit zero-padded client number):
 * - 46 -> "4300046"
 * - 106 -> "4300106"
 * - 5 -> "4300005"
 */
export function buildPiloto430AccountCode(clientNumber: number): string {
  const safeNum = Math.max(0, Math.min(999, Math.trunc(Number(clientNumber) || 0)));
  return `430${String(safeNum).padStart(4, '0')}`;
}

/**
 * Resolves the `4300XXX` subaccount code directly from a client name if it begins with a 1-3 digit number.
 */
export function resolvePilotoClient430Code(clientName?: string | null): string | null {
  const num = extractLeadingClientNumber(clientName);
  if (num === null) return null;
  return buildPiloto430AccountCode(num);
}

/**
 * Checks whether a normalized accounting code (`430...`) matches the 3-digit trailing client number
 * derived from `clientName` (e.g. `4300046` or `430.0.0.46` -> ends with `046` for "46 C Juan...").
 */
export function matchesClient430TrailingDigits(
  accountCode: string,
  clientName?: string | null
): boolean {
  const cleanCode = String(accountCode ?? '').replace(/[\s.]/g, '').trim();
  if (!cleanCode.startsWith('430') || cleanCode.length < 6) return false;
  const num = extractLeadingClientNumber(clientName);
  if (num === null) return false;
  const suffix3 = String(num).padStart(3, '0');
  return cleanCode.endsWith(suffix3);
}
