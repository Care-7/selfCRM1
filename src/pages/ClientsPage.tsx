import { ContactsPage } from './ContactsPage';
import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { MissingAccountingContact } from '../utils/clientReports';
import type { OrganizationCustomRules } from '../utils/tenantCustomizations';
import type { DuplicateEntityType } from '../utils/duplicateDetector';
import type { ContactMergePayload } from '../components/ContactMergeModal';

export interface ClientsPageProps {
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  globalActivityFilter: ActivityFilter;
  activityOptions?: ActivityFilter[];
  isLoading?: boolean;
  customRules?: OrganizationCustomRules;
  dismissedDuplicateKeys?: Set<string>;
  onDismissDuplicateAlert?: (entityType: DuplicateEntityType, ids: string[]) => void;
  onRestoreDismissedDuplicates?: (entityType?: DuplicateEntityType) => void;
  onMergeContacts?: (payload: ContactMergePayload) => Promise<void> | void;
  onOpenClient: (client: Contact) => void;
  onCreateClient: () => void;
  onSyncMissingContacts?: (missing: MissingAccountingContact[]) => Promise<void> | void;
  onAutoAssignPiloto430Codes?: (updates: Array<{ contact: Contact; accountCode: string }>) => Promise<void> | void;
}

export function ClientsPage({
  clients,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  globalActivityFilter,
  activityOptions,
  isLoading,
  customRules,
  dismissedDuplicateKeys,
  onDismissDuplicateAlert,
  onRestoreDismissedDuplicates,
  onMergeContacts,
  onOpenClient,
  onCreateClient,
  onSyncMissingContacts,
  onAutoAssignPiloto430Codes,
}: ClientsPageProps) {
  return (
    <ContactsPage
      kind="cliente"
      contacts={clients}
      issuedInvoices={issuedInvoices}
      receivedInvoices={receivedInvoices}
      manualEntries={manualEntries}
      globalActivityFilter={globalActivityFilter}
      activityOptions={activityOptions}
      isLoading={isLoading}
      customRules={customRules}
      dismissedDuplicateKeys={dismissedDuplicateKeys}
      onDismissDuplicateAlert={onDismissDuplicateAlert}
      onRestoreDismissedDuplicates={onRestoreDismissedDuplicates}
      onMergeContacts={onMergeContacts}
      onOpenContact={onOpenClient}
      onCreateContact={onCreateClient}
      onSyncMissingContacts={onSyncMissingContacts}
      onAutoAssignPiloto430Codes={onAutoAssignPiloto430Codes}
    />
  );
}
