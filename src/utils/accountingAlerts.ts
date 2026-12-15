import type { Contact, ContactKind } from '../types';
import {
  isDuplicateClusterDismissed,
  type DuplicateFlagsResult,
} from './duplicateDetector';
import { formatCurrency, round2 } from './finance';
import { matchClientForAccount, matchSupplierForAccount } from './clientReports';
import type { PgcAccountingSnapshot } from './pgcAccounting';
import type { OrganizationCustomRules } from './tenantCustomizations';

export type AccountingAlertSeverity = 'critical' | 'warning' | 'info';
export type AccountingAlertCategory =
  | 'duplicate'
  | 'unbalanced'
  | 'unlinked_contact'
  | 'treasury_anomaly';

export interface AccountingAlert {
  id: string;
  severity: AccountingAlertSeverity;
  category: AccountingAlertCategory;
  title: string;
  description: string;
  detail?: string;
  amount?: number;
  entryId?: string;
  matchedEntryIds?: string[];
  accountCode?: string;
  contactKind?: ContactKind;
}

export interface BuildAccountingAlertsParams {
  snapshot: PgcAccountingSnapshot;
  duplicateFlags: DuplicateFlagsResult;
  clients?: Contact[];
  suppliers?: Contact[];
  customRules?: OrganizationCustomRules;
  dismissedDuplicateKeys?: Set<string> | string[];
}

/**
 * Pure accounting audit engine that inspects the active fiscal snapshot and returns
 * prioritized actionable alerts (duplicates, unbalanced entries, unlinked 430/410/400 subaccounts,
 * and treasury/bridge account anomalies).
 */
export function buildAccountingAlerts(params: BuildAccountingAlertsParams): AccountingAlert[] {
  const {
    snapshot,
    duplicateFlags,
    clients: rawClients = [],
    suppliers: rawSuppliers = [],
    customRules,
    dismissedDuplicateKeys,
  } = params || ({} as BuildAccountingAlertsParams);

  const clients = Array.isArray(rawClients) ? rawClients : [];
  const suppliers = Array.isArray(rawSuppliers) ? rawSuppliers : [];
  const journalDupMap = duplicateFlags?.journal || {};
  const journalDetailMap = duplicateFlags?.journalDetails || {};

  const alerts: AccountingAlert[] = [];
  const entries = Array.isArray(snapshot?.journalEntries) ? snapshot.journalEntries : [];

  // 1. Duplicate journal entries (deduplicated per duplicate cluster so each pair generates 1 alert)
  const seenDupClusterKeys = new Set<string>();
  for (const entry of entries) {
    if (!entry || !entry.id) continue;
    const cleanId = entry.id.startsWith('man-') ? entry.id.slice(4) : entry.id;
    const reason = journalDupMap[entry.id] || journalDupMap[cleanId];
    if (!reason) continue;

    const detail = journalDetailMap[entry.id] || journalDetailMap[cleanId];
    const clusterKey = detail?.matchedEntryIds?.length
      ? [...detail.matchedEntryIds]
          .map((id) => (id.startsWith('man-') ? id.slice(4) : id))
          .sort()
          .join('|')
      : cleanId;

    if (seenDupClusterKeys.has(clusterKey)) continue;
    seenDupClusterKeys.add(clusterKey);

    const clusterIds = detail?.matchedEntryIds?.length ? detail.matchedEntryIds : [entry.id];
    if (isDuplicateClusterDismissed('journal', clusterIds, dismissedDuplicateKeys)) {
      continue;
    }

    alerts.push({
      id: `alert-dup-${cleanId}`,
      severity: 'warning',
      category: 'duplicate',
      title: `Posible asiento duplicado (#${entry.entryNumber} · ${entry.date})`,
      description: reason,
      detail: `${entry.concept}${entry.documentNumber ? ` · Doc: ${entry.documentNumber}` : ''}`,
      amount: entry.totalDebe,
      entryId: entry.id,
      matchedEntryIds: clusterIds,
    });
  }

  // 2. Unbalanced journal entries (Debe !== Haber >= 0.01 €)
  for (const entry of entries) {
    const diff = Math.abs(round2((entry.totalDebe || 0) - (entry.totalHaber || 0)));
    if (diff >= 0.01) {
      alerts.push({
        id: `alert-unbal-${entry.id}`,
        severity: 'critical',
        category: 'unbalanced',
        title: `Asiento descuadrado (#${entry.entryNumber} · ${entry.date})`,
        description: `Diferencia de ${formatCurrency(diff)} entre Debe (${formatCurrency(entry.totalDebe)}) y Haber (${formatCurrency(entry.totalHaber)}).`,
        detail: entry.concept,
        amount: diff,
        entryId: entry.id,
      });
    }
  }

  // 3. Individualized 430* / 410* / 400* subaccounts with movements not linked to any client/supplier
  const seenUnlinkedAccounts = new Set<string>();
  for (const entry of entries) {
    for (const line of entry.lines || []) {
      const code = String(line.accountCode ?? '').trim();
      if (!code || code.length <= 3 || seenUnlinkedAccounts.has(code)) continue;

      if (code.startsWith('430')) {
        const matched = matchClientForAccount(
          code,
          line.accountName,
          clients,
          entry.concept,
          customRules
        );
        if (!matched) {
          seenUnlinkedAccounts.add(code);
          alerts.push({
            id: `alert-unlinked-cli-${code}`,
            severity: 'warning',
            category: 'unlinked_contact',
            title: `Subcuenta de cliente ${code} sin ficha asociada`,
            description: `La subcuenta «${line.accountName || code}» tiene movimientos contables pero no está vinculada a ningún cliente.`,
            detail: `Último movimiento: ${entry.date} · ${entry.concept}`,
            accountCode: code,
            contactKind: 'cliente',
          });
        }
      } else if (code.startsWith('410') || code.startsWith('400')) {
        const matched = matchSupplierForAccount(
          code,
          line.accountName,
          suppliers,
          entry.concept
        );
        if (!matched) {
          seenUnlinkedAccounts.add(code);
          alerts.push({
            id: `alert-unlinked-sup-${code}`,
            severity: 'warning',
            category: 'unlinked_contact',
            title: `Subcuenta de proveedor ${code} sin ficha asociada`,
            description: `La subcuenta «${line.accountName || code}» tiene movimientos contables pero no está vinculada a ningún proveedor.`,
            detail: `Último movimiento: ${entry.date} · ${entry.concept}`,
            accountCode: code,
            contactKind: 'proveedor',
          });
        }
      }
    }
  }

  // 4. Anomalous balances in treasury (570 Caja with credit/negative balance) or bridge account 555
  const accountNetMap = new Map<string, { name: string; debe: number; haber: number }>();
  for (const entry of entries) {
    for (const line of entry.lines || []) {
      const code = String(line.accountCode ?? '').trim();
      if (!code.startsWith('570') && !code.startsWith('555')) continue;
      const cur = accountNetMap.get(code) || {
        name: line.accountName || code,
        debe: 0,
        haber: 0,
      };
      cur.debe = round2(cur.debe + (Number(line.debe) || 0));
      cur.haber = round2(cur.haber + (Number(line.haber) || 0));
      accountNetMap.set(code, cur);
    }
  }

  accountNetMap.forEach((info, code) => {
    const netCredit = round2(info.haber - info.debe);
    if (code.startsWith('570') && netCredit > 0.01) {
      alerts.push({
        id: `alert-cash-neg-${code}`,
        severity: 'critical',
        category: 'treasury_anomaly',
        title: `Saldo acreedor (negativo) en Caja (${code})`,
        description: `La cuenta de Caja ${info.name} presenta un saldo acreedor anómalo de ${formatCurrency(netCredit)} (Haber > Debe).`,
        detail: 'Revisa los cobros o retiradas de efectivo registrados en el Libro Mayor.',
        amount: netCredit,
        accountCode: code,
      });
    } else if (code.startsWith('555') && Math.abs(netCredit) > 0.01) {
      alerts.push({
        id: `alert-bridge-${code}`,
        severity: 'info',
        category: 'treasury_anomaly',
        title: `Partida pendiente de aplicación (${code})`,
        description: `La cuenta puente ${info.name} mantiene un saldo vivo de ${formatCurrency(Math.abs(netCredit))} pendiente de reclasificar.`,
        detail: 'Asigna la contrapartida definitiva en el Libro Mayor o mediante asiento manual.',
        amount: Math.abs(netCredit),
        accountCode: code,
      });
    }
  });

  // Sort by severity: critical -> warning -> info
  const severityRank: Record<AccountingAlertSeverity, number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };
  return alerts.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
}
