import { ContactsPage } from './ContactsPage';
import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { MissingAccountingContact } from '../utils/clientReports';

export interface ClientsPageProps {
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  globalActivityFilter: ActivityFilter;
  activityOptions?: ActivityFilter[];
  isLoading?: boolean;
  onOpenClient: (client: Contact) => void;
  onCreateClient: () => void;
  onSyncMissingContacts?: (missing: MissingAccountingContact[]) => Promise<void> | void;
}

export function ClientsPage({
  clients,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  globalActivityFilter,
  activityOptions,
  isLoading,
  onOpenClient,
  onCreateClient,
  onSyncMissingContacts,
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
      onOpenContact={onOpenClient}
      onCreateContact={onCreateClient}
      onSyncMissingContacts={onSyncMissingContacts}
    />
  );
}
