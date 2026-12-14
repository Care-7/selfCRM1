import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { Contact } from '../types';
import { getPgcAccountName, PGC_ACCOUNT_NAMES } from '../utils/pgcAccounting';

export interface AccountSearchOption {
  id: string;
  accountCode: string;
  accountName: string;
  badge?: string;
  badgeTone?: 'client' | 'supplier' | 'ledger' | 'pgc';
  contactName?: string;
  contactNif?: string;
  movementCount?: number;
}

export interface BuildAccountSearchOptionsParams {
  accounts?: Array<{ accountCode: string; accountName: string; movementCount?: number }>;
  clients?: Contact[];
  suppliers?: Contact[];
  includeStandardPgc?: boolean;
}

function normalizeSearchText(str?: string | number | null): string {
  return String(str ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Pure builder combining ledger accounts, clients, suppliers, and standard PGC accounts
 * into a deduplicated, prioritized list of searchable account options.
 */
export function buildAccountSearchOptions({
  accounts = [],
  clients = [],
  suppliers = [],
  includeStandardPgc = true,
}: BuildAccountSearchOptionsParams): AccountSearchOption[] {
  const safeAccounts = Array.isArray(accounts) ? accounts : [];
  const safeClients = Array.isArray(clients) ? clients : [];
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];
  const options: AccountSearchOption[] = [];
  const seenKey = new Set<string>();

  // 1. Active ledger accounts (highest priority when viewing accounting reports)
  for (const acc of safeAccounts) {
    if (!acc) continue;
    const code = String(acc.accountCode ?? '').trim();
    if (!code) continue;
    const key = `acc:${code.toLowerCase()}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);

    // Enrich with contact NIF if matched by subaccount code
    const matchedClient = safeClients.find(
      (c) => String(c?.accountCode ?? '').trim().toLowerCase() === code.toLowerCase()
    );
    const matchedSupplier = !matchedClient
      ? safeSuppliers.find(
          (s) => String(s?.accountCode ?? '').trim().toLowerCase() === code.toLowerCase()
        )
      : undefined;
    const matchedContact = matchedClient || matchedSupplier;

    options.push({
      id: `ledger-${code}`,
      accountCode: code,
      accountName: String(acc.accountName ?? '').trim() || getPgcAccountName(code),
      badge: matchedClient
        ? 'Cliente'
        : matchedSupplier
        ? 'Proveedor'
        : acc.movementCount != null
        ? `${acc.movementCount} mov.`
        : 'PGC',
      badgeTone: matchedClient
        ? 'client'
        : matchedSupplier
        ? 'supplier'
        : 'ledger',
      contactName: matchedContact?.name,
      contactNif: matchedContact?.nif || undefined,
      movementCount: acc.movementCount,
    });
  }

  // 2. Clients (with their subaccount or default 430)
  for (const c of safeClients) {
    if (!c) continue;
    const cleanSub = String(c.accountCode ?? '').trim();
    const code = cleanSub || '430';
    const key = `cli:${c.id}`;
    if (seenKey.has(key)) continue;
    if (cleanSub && seenKey.has(`acc:${cleanSub.toLowerCase()}`)) {
      continue;
    }
    seenKey.add(key);
    const cliName = String(c.name ?? 'Cliente').trim() || 'Cliente';
    options.push({
      id: `client-${c.id}`,
      accountCode: code,
      accountName: `${code} - ${cliName}`,
      badge: 'Cliente',
      badgeTone: 'client',
      contactName: cliName,
      contactNif: c.nif ? String(c.nif) : undefined,
    });
  }

  // 3. Suppliers (with their subaccount or default 410)
  for (const s of safeSuppliers) {
    if (!s) continue;
    const cleanSub = String(s.accountCode ?? '').trim();
    const code = cleanSub || '410';
    const key = `sup:${s.id}`;
    if (seenKey.has(key)) continue;
    if (cleanSub && seenKey.has(`acc:${cleanSub.toLowerCase()}`)) {
      continue;
    }
    seenKey.add(key);
    const supName = String(s.name ?? 'Proveedor').trim() || 'Proveedor';
    options.push({
      id: `supplier-${s.id}`,
      accountCode: code,
      accountName: `${code} - ${supName}`,
      badge: 'Proveedor',
      badgeTone: 'supplier',
      contactName: supName,
      contactNif: s.nif ? String(s.nif) : undefined,
    });
  }

  // 4. Standard PGC accounts
  if (includeStandardPgc) {
    const sortedPgcCodes = Object.keys(PGC_ACCOUNT_NAMES).sort();
    for (const code of sortedPgcCodes) {
      const key = `acc:${code.toLowerCase()}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      options.push({
        id: `pgc-${code}`,
        accountCode: code,
        accountName: PGC_ACCOUNT_NAMES[code],
        badge: 'PGC',
        badgeTone: 'pgc',
      });
    }
  }

  return options;
}

/**
 * Instant search filter across account code, PGC name, contact name, and contact NIF.
 * Prioritizes:
 * 1) Exact code match on a real company subaccount (ledger/client/supplier).
 * 2) Real company subaccounts starting with the query (e.g. 4650000 before generic 465).
 * 3) Exact code match on standard PGC accounts.
 * 4) Remaining real company subaccounts before generic PGC accounts.
 */
export function filterAccountSearchOptions(
  options: AccountSearchOption[],
  query: string
): AccountSearchOption[] {
  const safeOptions = Array.isArray(options) ? options : [];
  const q = normalizeSearchText(query);
  if (!q) return safeOptions;

  const rawTrimmedLower = String(query ?? '').trim().toLowerCase();
  const compactQuery = rawTrimmedLower.replace(/[\s.]/g, '');
  const tokens = q.split(/\s+/).filter(Boolean);

  const matched = safeOptions.filter((opt) => {
    const cleanCode = String(opt.accountCode ?? '').replace(/[\s.]/g, '');
    const haystack = normalizeSearchText(
      `${opt.accountCode ?? ''} ${cleanCode} ${opt.accountName ?? ''} ${opt.contactName ?? ''} ${opt.contactNif ?? ''} ${opt.badge ?? ''}`
    );
    return tokens.every((token) => haystack.includes(token));
  });

  const isRealCompanyAccount = (opt: AccountSearchOption): boolean =>
    opt.badgeTone === 'ledger' || opt.badgeTone === 'client' || opt.badgeTone === 'supplier';

  const getRank = (opt: AccountSearchOption): number => {
    const codeLower = String(opt.accountCode ?? '').trim().toLowerCase();
    const codeCompact = codeLower.replace(/[\s.]/g, '');
    const isExact =
      codeLower === rawTrimmedLower || (compactQuery.length > 0 && codeCompact === compactQuery);
    const isPrefix =
      codeLower.startsWith(rawTrimmedLower) ||
      (compactQuery.length > 0 && codeCompact.startsWith(compactQuery));
    const isReal = isRealCompanyAccount(opt);

    if (isReal && isExact) return 0;
    if (isReal && isPrefix) return 1;
    if (!isReal && isExact) return 2;
    if (isReal) return 3;
    if (isPrefix) return 4;
    return 5;
  };

  return [...matched].sort((a, b) => {
    const rankDiff = getRank(a) - getRank(b);
    if (rankDiff !== 0) return rankDiff;
    const movDiff = (b.movementCount ?? 0) - (a.movementCount ?? 0);
    if (movDiff !== 0) return movDiff;
    return String(a.accountCode ?? '').localeCompare(String(b.accountCode ?? ''));
  });
}

interface AccountSearchComboboxProps {
  value: string;
  selectedLabel?: string;
  onChange: (accountCode: string, accountName?: string) => void;
  accounts?: Array<{ accountCode: string; accountName: string; movementCount?: number }>;
  clients?: Contact[];
  suppliers?: Contact[];
  includeStandardPgc?: boolean;
  allowClear?: boolean;
  allowCustomCode?: boolean;
  placeholder?: string;
  emptyOptionLabel?: string;
  compact?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function AccountSearchCombobox({
  value,
  selectedLabel,
  onChange,
  accounts = [],
  clients = [],
  suppliers = [],
  includeStandardPgc = true,
  allowClear = false,
  allowCustomCode = false,
  placeholder = 'Buscar cuenta PGC, subcuenta, cliente o NIF…',
  emptyOptionLabel = 'Todas las cuentas',
  compact = false,
  ariaLabel = 'Buscar cuenta contable o contacto',
  className = '',
}: AccountSearchComboboxProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const allOptions = useMemo(
    () =>
      buildAccountSearchOptions({
        accounts,
        clients,
        suppliers,
        includeStandardPgc,
      }),
    [accounts, clients, suppliers, includeStandardPgc]
  );

  const filteredOptions = useMemo(
    () => filterAccountSearchOptions(allOptions, query).slice(0, 40),
    [allOptions, query]
  );

  const safeValue = String(value ?? '').trim();
  const safeSelectedLabel = String(selectedLabel ?? '').trim();

  const currentOption = useMemo(() => {
    if (!safeValue) return null;
    const lowerVal = safeValue.toLowerCase();
    return (
      allOptions.find(
        (o) =>
          o.accountCode.toLowerCase() === lowerVal &&
          (!safeSelectedLabel || o.accountName === safeSelectedLabel)
      ) ||
      allOptions.find((o) => o.accountCode.toLowerCase() === lowerVal) ||
      null
    );
  }, [allOptions, safeValue, safeSelectedLabel]);

  // Display label when closed
  const closedDisplayValue = useMemo(() => {
    if (!safeValue) return '';
    if (safeSelectedLabel && safeSelectedLabel.startsWith(safeValue)) return safeSelectedLabel;
    if (currentOption) {
      const optName = String(currentOption.accountName ?? '');
      const optCode = String(currentOption.accountCode ?? '');
      return optName.startsWith(optCode) ? optName : `${optCode} · ${optName}`;
    }
    return `${safeValue} · ${safeSelectedLabel || getPgcAccountName(safeValue)}`;
  }, [safeValue, safeSelectedLabel, currentOption]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        if (isOpen && allowCustomCode && query.trim()) {
          const cleanCode = query.trim().split(/\s+/)[0];
          if (/^\d{3,12}$/.test(cleanCode)) {
            onChange(cleanCode, getPgcAccountName(cleanCode));
          }
        }
        setIsOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isOpen, allowCustomCode, query, onChange]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query, isOpen]);

  const handleSelectOption = (option: AccountSearchOption) => {
    onChange(option.accountCode, option.accountName);
    setIsOpen(false);
    setQuery('');
  };

  const handleUseCustomCode = (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean) return;
    onChange(clean, getPgcAccountName(clean));
    setIsOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      setIsOpen(true);
      return;
    }

    if (e.key === 'Escape') {
      setIsOpen(false);
      setQuery('');
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) =>
        filteredOptions.length > 0 ? Math.min(prev + 1, filteredOptions.length - 1) : 0
      );
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredOptions[highlightedIndex]) {
        handleSelectOption(filteredOptions[highlightedIndex]);
      } else if (allowCustomCode && query.trim()) {
        handleUseCustomCode(query.trim());
      }
    }
  };

  const showCustomCodeOption =
    allowCustomCode &&
    query.trim().length >= 3 &&
    /^[0-9A-Za-z._-]+$/.test(query.trim()) &&
    !filteredOptions.some(
      (opt) => opt.accountCode.toLowerCase() === query.trim().toLowerCase()
    );

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="relative flex items-center">
        <Search
          className={`pointer-events-none absolute text-[#86868B] ${
            compact ? 'left-2.5 h-3.5 w-3.5' : 'left-3.5 h-4 w-4'
          }`}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          value={isOpen ? query : closedDisplayValue}
          placeholder={value ? closedDisplayValue : placeholder}
          onFocus={() => {
            setIsOpen(true);
            setQuery('');
          }}
          onChange={(e) => {
            if (!isOpen) setIsOpen(true);
            setQuery(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          className={
            compact
              ? 'w-full rounded-lg bg-[#F5F5F7] pl-8 pr-12 py-1.5 text-[13px] text-[#1D1D1F] placeholder:text-[#86868B] border border-transparent focus:bg-white focus:border-[#0071E3] focus:outline-none truncate'
              : 'w-full rounded-xl bg-white pl-10 pr-14 py-2.5 text-[14px] font-medium text-[#1D1D1F] placeholder:text-[#86868B] placeholder:font-normal shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.06] focus:border-[#0071E3] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/15 truncate'
          }
        />

        <div className="absolute right-2 flex items-center gap-0.5">
          {allowClear && value && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange('', '');
                setQuery('');
                setIsOpen(false);
              }}
              aria-label="Limpiar filtro de cuenta"
              className="flex h-6 w-6 items-center justify-center rounded-md text-[#86868B] hover:bg-black/[0.06] hover:text-[#1D1D1F] transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            onClick={() => {
              if (isOpen) {
                setIsOpen(false);
                setQuery('');
              } else {
                setIsOpen(true);
                inputRef.current?.focus();
              }
            }}
            aria-label="Desplegar cuentas"
            className="flex h-6 w-6 items-center justify-center rounded-md text-[#86868B] hover:text-[#1D1D1F]"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                isOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {isOpen && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1.5 max-h-72 overflow-y-auto rounded-2xl bg-white p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.12)] border border-black/[0.08]"
        >
          {allowClear && !query.trim() && (
            <button
              type="button"
              role="option"
              aria-selected={!value}
              onClick={() => {
                onChange('', '');
                setIsOpen(false);
                setQuery('');
              }}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                !value
                  ? 'bg-[#0071E3]/[0.08] font-medium text-[#0071E3]'
                  : 'text-[#6E6E73] hover:bg-[#F5F5F7]'
              }`}
            >
              <span>{emptyOptionLabel}</span>
              {!value && <Check className="h-3.5 w-3.5 text-[#0071E3]" />}
            </button>
          )}

          {filteredOptions.length === 0 && !showCustomCodeOption ? (
            <div className="px-3 py-4 text-center text-[12px] text-[#86868B]">
              Sin cuentas ni contactos que coincidan con «{query}».
            </div>
          ) : (
            filteredOptions.map((opt, index) => {
              const isSelected =
                value.trim().toLowerCase() === opt.accountCode.toLowerCase() &&
                (!selectedLabel || opt.accountName === selectedLabel);
              const isHighlighted = index === highlightedIndex;

              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectOption(opt);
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
                      <span className="font-mono text-[12px] font-semibold text-[#0071E3] tabular-nums shrink-0">
                        {opt.accountCode}
                      </span>
                      <span className="text-[13px] font-medium text-[#1D1D1F] truncate">
                        {opt.contactName || opt.accountName}
                      </span>
                    </div>
                    {(opt.contactNif || (opt.contactName && opt.accountName !== opt.contactName)) && (
                      <p className="mt-0.5 text-[11px] text-[#6E6E73] truncate">
                        {opt.contactNif ? `NIF: ${opt.contactNif}` : ''}
                        {opt.contactNif && opt.accountName ? ' · ' : ''}
                        {opt.accountName}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {opt.badge && (
                      <span
                        className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                          opt.badgeTone === 'client'
                            ? 'bg-[#E8F8EE] text-[#1D7A3F]'
                            : opt.badgeTone === 'supplier'
                            ? 'bg-[#FFF4E5] text-[#B25E09]'
                            : opt.badgeTone === 'ledger'
                            ? 'bg-[#0071E3]/10 text-[#0071E3]'
                            : 'bg-black/[0.05] text-[#6E6E73]'
                        }`}
                      >
                        {opt.badge}
                      </span>
                    )}
                    {isSelected && <Check className="h-3.5 w-3.5 text-[#0071E3]" />}
                  </div>
                </button>
              );
            })
          )}

          {showCustomCodeOption && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleUseCustomCode(query.trim());
              }}
              className="mt-1 flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-[#0071E3]/40 bg-[#0071E3]/[0.05] px-3 py-2 text-left text-[12px] text-[#0071E3] hover:bg-[#0071E3]/[0.1] transition-colors"
            >
              <span>
                Usar subcuenta <strong className="font-mono">{query.trim()}</strong> ({getPgcAccountName(query.trim())})
              </span>
              <span className="text-[11px] font-semibold">Aplicar</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
