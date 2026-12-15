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

export interface ClientsPageProps {
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  globalActivityFilter: ActivityFilter;
  activityOptions?: ActivityFilter[];
  isLoading?: boolean;
  customRules?: OrganizationCustomRules;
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
      onOpenContact={onOpenClient}
      onCreateContact={onCreateClient}
      onSyncMissingContacts={onSyncMissingContacts}
      onAutoAssignPiloto430Codes={onAutoAssignPiloto430Codes}
    />
  );
}
