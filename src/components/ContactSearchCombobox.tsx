import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Edit3, Search, X } from 'lucide-react';
import type { Contact } from '../types';

function normalizeSearchText(str?: string | number | null): string {
  return String(str ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Pure filter for contacts across name/razón social, NIF/CIF, PGC subaccount, and activity.
 * Case-insensitive and accent-insensitive with multi-token matching.
 */
export function filterContactsByQuery(contacts: Contact[], query: string): Contact[] {
  const safeContacts = Array.isArray(contacts) ? contacts : [];
  const q = normalizeSearchText(query);
  if (!q) return safeContacts;

  const tokens = q.split(/\s+/).filter(Boolean);
  return safeContacts.filter((contact) => {
    if (!contact) return false;
    const haystack = normalizeSearchText(
      `${contact.accountCode ?? ''} ${contact.name ?? ''} ${contact.nif ?? ''} ${contact.activity ?? ''}`
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Formats the closed display text for a selected contact: "[subcuenta] · Nombre · NIF".
 */
export function formatContactClosedDisplay(contact: Contact | null | undefined): string {
  if (!contact) return '';
  const parts: string[] = [];
  const code = String(contact.accountCode ?? '').trim();
  const name = String(contact.name ?? '').trim();
  const nif = String(contact.nif ?? '').trim();

  if (code) parts.push(`[${code}]`);
  if (name) parts.push(name);
  if (nif) parts.push(nif);
  return parts.join(' · ');
}

export interface ContactSearchComboboxProps {
  id?: string;
  contacts: Contact[];
  selectedId: string;
  onSelect: (contact: Contact | null) => void;
  placeholder?: string;
  disabled?: boolean;
  allowCustomOption?: boolean;
  customOptionLabel?: string;
  isCustomSelected?: boolean;
  onSelectCustom?: () => void;
  ariaLabel?: string;
  className?: string;
}

export function ContactSearchCombobox({
  id,
  contacts = [],
  selectedId,
  onSelect,
  placeholder = 'Buscar por nombre, NIF, subcuenta o actividad…',
  disabled = false,
  allowCustomOption = false,
  customOptionLabel = 'Escribir manualmente (ticket / puntual)',
  isCustomSelected = false,
  onSelectCustom,
  ariaLabel = 'Buscar contacto',
  className = '',
}: ContactSearchComboboxProps) {
  const safeContacts = Array.isArray(contacts) ? contacts : [];
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const handledByMouseDownRef = useRef(false);

  const selectedContact = useMemo(() => {
    if (!selectedId || isCustomSelected) return null;
    return safeContacts.find((c) => c && c.id === selectedId) ?? null;
  }, [safeContacts, selectedId, isCustomSelected]);

  const filteredContacts = useMemo(
    () => filterContactsByQuery(safeContacts, query),
    [safeContacts, query]
  );

  // Total navigable items (optional custom entry at index 0 when shown + filtered contacts)
  const showCustomRow = allowCustomOption && Boolean(onSelectCustom);
  const totalNavigableCount = (showCustomRow ? 1 : 0) + filteredContacts.length;

  const closedDisplayValue = useMemo(() => {
    if (isCustomSelected && allowCustomOption) {
      return customOptionLabel;
    }
    return formatContactClosedDisplay(selectedContact);
  }, [isCustomSelected, allowCustomOption, customOptionLabel, selectedContact]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    // When searching, default highlight to the first matching contact (skipping custom row if contacts match)
    if (query.trim() && filteredContacts.length > 0 && showCustomRow) {
      setHighlightedIndex(1);
    } else {
      setHighlightedIndex(0);
    }
  }, [query, isOpen, filteredContacts.length, showCustomRow]);

  const commitSelectContact = (contact: Contact) => {
    onSelect(contact);
    setIsOpen(false);
    setQuery('');
  };

  const commitSelectCustom = () => {
    if (onSelectCustom) {
      onSelectCustom();
    } else {
      onSelect(null);
    }
    setIsOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;

    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      e.preventDefault();
      setIsOpen(true);
      setQuery('');
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      setQuery('');
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (totalNavigableCount > 0) {
        setHighlightedIndex((prev) => Math.min(prev + 1, totalNavigableCount - 1));
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (!isOpen) return;

      if (showCustomRow && highlightedIndex === 0) {
        commitSelectCustom();
        return;
      }

      const contactIdx = showCustomRow ? highlightedIndex - 1 : highlightedIndex;
      const target = filteredContacts[contactIdx] ?? filteredContacts[0];
      if (target) {
        commitSelectContact(target);
      }
    }
  };

  const listboxId = id ? `${id}-listbox` : undefined;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-3 h-4 w-4 text-[#86868B]"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-label={ariaLabel}
          value={isOpen ? query : closedDisplayValue}
          placeholder={closedDisplayValue || placeholder}
          onFocus={() => {
            if (disabled) return;
            setIsOpen(true);
            setQuery('');
          }}
          onClick={() => {
            if (disabled) return;
            if (!isOpen) {
              setIsOpen(true);
              setQuery('');
            }
          }}
          onChange={(e) => {
            if (disabled) return;
            if (!isOpen) setIsOpen(true);
            setQuery(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          className="w-full rounded-xl bg-[#F5F5F7] pl-9 pr-14 py-2.5 text-[14px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent transition-all focus:bg-white focus:border-[#0071E3] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/15 disabled:opacity-65 truncate"
        />

        <div className="absolute right-2 flex items-center gap-0.5">
          {isOpen && query && !disabled && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                e.preventDefault();
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Limpiar búsqueda"
              className="flex h-6 w-6 items-center justify-center rounded-md text-[#86868B] hover:bg-black/[0.06] hover:text-[#1D1D1F] transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(e) => {
              e.preventDefault();
              if (disabled) return;
              if (isOpen) {
                setIsOpen(false);
                setQuery('');
              } else {
                setIsOpen(true);
                setQuery('');
                inputRef.current?.focus();
              }
            }}
            aria-label="Desplegar lista de contactos"
            className="flex h-6 w-6 items-center justify-center rounded-md text-[#86868B] hover:text-[#1D1D1F] disabled:opacity-50"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-150 ${
                isOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {isOpen && !disabled && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 z-50 mt-1.5 max-h-64 overflow-y-auto rounded-2xl bg-white p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.12)] border border-black/[0.08]"
        >
          {showCustomRow && (
            <button
              type="button"
              role="option"
              aria-selected={isCustomSelected}
              onMouseEnter={() => setHighlightedIndex(0)}
              onMouseDown={(e) => {
                e.preventDefault();
                handledByMouseDownRef.current = true;
                commitSelectCustom();
                queueMicrotask(() => {
                  handledByMouseDownRef.current = false;
                });
              }}
              onClick={() => {
                if (handledByMouseDownRef.current) return;
                commitSelectCustom();
              }}
              className={`mb-1 flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                highlightedIndex === 0
                  ? 'bg-[#F5F5F7]'
                  : isCustomSelected
                  ? 'bg-[#0071E3]/[0.08] font-medium text-[#0071E3]'
                  : 'text-[#1D1D1F] hover:bg-[#F5F5F7]'
              }`}
            >
              <span className="flex items-center gap-2 truncate">
                <Edit3 className="h-3.5 w-3.5 shrink-0 text-[#0071E3]" aria-hidden="true" />
                <span className="truncate">{customOptionLabel}</span>
              </span>
              {isCustomSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#0071E3]" />}
            </button>
          )}

          {filteredContacts.length === 0 ? (
            <div className="px-3 py-4 text-center text-[12px] text-[#86868B]">
              {query.trim()
                ? `Sin contactos que coincidan con «${query.trim()}».`
                : 'No hay contactos disponibles.'}
            </div>
          ) : (
            filteredContacts.map((contact, idx) => {
              const navIndex = showCustomRow ? idx + 1 : idx;
              const isSelected = !isCustomSelected && contact.id === selectedId;
              const isHighlighted = navIndex === highlightedIndex;

              return (
                <button
                  key={contact.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-contact-id={contact.id}
                  onMouseEnter={() => setHighlightedIndex(navIndex)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handledByMouseDownRef.current = true;
                    commitSelectContact(contact);
                    queueMicrotask(() => {
                      handledByMouseDownRef.current = false;
                    });
                  }}
                  onClick={() => {
                    if (handledByMouseDownRef.current) return;
                    commitSelectContact(contact);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors ${
                    isHighlighted
                      ? 'bg-[#F5F5F7]'
                      : isSelected
                      ? 'bg-[#0071E3]/[0.06]'
                      : 'hover:bg-[#F5F5F7]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {contact.accountCode && (
                        <span className="font-mono text-[11.5px] font-semibold text-[#0071E3] tabular-nums shrink-0">
                          {contact.accountCode}
                        </span>
                      )}
                      <span className="text-[13px] font-medium text-[#1D1D1F] truncate">
                        {contact.name}
                      </span>
                    </div>
                    {(contact.nif || contact.activity) && (
                      <p className="mt-0.5 text-[11px] text-[#6E6E73] truncate">
                        {contact.nif ? (
                          <span className="font-mono">{contact.nif}</span>
                        ) : null}
                        {contact.nif && contact.activity ? ' · ' : ''}
                        {contact.activity || ''}
                      </p>
                    )}
                  </div>

                  {isSelected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[#0071E3]" aria-hidden="true" />
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
