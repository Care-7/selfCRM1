import { ContactsPage } from './ContactsPage';
import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import type { MissingAccountingContact } from '../utils/clientReports';

export interface SuppliersPageProps {
  suppliers: Contact[];
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  globalActivityFilter: ActivityFilter;
  activityOptions?: ActivityFilter[];
  isLoading?: boolean;
  onOpenSupplier: (supplier: Contact) => void;
  onCreateSupplier: () => void;
  onSyncMissingContacts?: (missing: MissingAccountingContact[]) => Promise<void> | void;
}

export function SuppliersPage({
  suppliers,
  issuedInvoices,
  receivedInvoices,
  manualEntries,
  globalActivityFilter,
  activityOptions,
  isLoading,
  onOpenSupplier,
  onCreateSupplier,
  onSyncMissingContacts,
}: SuppliersPageProps) {
  return (
    <ContactsPage
      kind="proveedor"
      contacts={suppliers}
      issuedInvoices={issuedInvoices}
      receivedInvoices={receivedInvoices}
      manualEntries={manualEntries}
      globalActivityFilter={globalActivityFilter}
      activityOptions={activityOptions}
      isLoading={isLoading}
      onOpenContact={onOpenSupplier}
      onCreateContact={onCreateSupplier}
      onSyncMissingContacts={onSyncMissingContacts}
    />
  );
}
