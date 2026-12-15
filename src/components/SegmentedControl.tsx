interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  badge?: number;
  badgeTone?: 'critical' | 'warning';
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-xl bg-black/[0.045] p-1 select-none"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={`whitespace-nowrap shrink-0 rounded-[10px] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40 ${
              size === 'sm' ? 'px-3 py-1.5 text-[13px]' : 'px-4 py-1.5 text-[13px]'
            } ${
              active
                ? 'bg-white text-[#1D1D1F] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                : 'text-[#6E6E73] hover:text-[#1D1D1F]'
            }`}
          >
            {option.label}
            {typeof option.badge === 'number' && option.badge > 0 && (
              <span
                className={`ml-1.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10.5px] font-semibold tabular-nums text-white ${
                  option.badgeTone === 'critical' ? 'bg-[#D32F2F]' : 'bg-[#D97706]'
                }`}
              >
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
