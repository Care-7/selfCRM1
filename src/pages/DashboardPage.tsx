import { useEffect, useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { ArrowUpRight, CalendarClock, ChevronRight, ArrowUpDown } from 'lucide-react';
import type {
  ActivityFilter,
  IssuedInvoice,
  ManualJournalEntry,
  NavSection,
  PeriodFilter,
  ReceivedInvoice,
  TaxRegime,
} from '../types';
import {
  SPANISH_FULL_MONTHS,
  calculateDashboardKPIs,
  calculateMonthlySeries,
  calculateTaxSummary,
  formatCompactCurrency,
  formatCurrency,
  formatDateES,
  formatDecimalES,
  getIssuedInvoiceTotals,
  getQuarterOptionFromIsoDate,
  matchesActivity,
  resolveDashboardReferenceDate,
} from '../utils/finance';
import { SegmentedControl } from '../components/SegmentedControl';
import { StatusBadge, VeriFactuBadge } from '../components/StatusBadge';
import { CashflowTaxForecastCard } from '../components/CashflowTaxForecastCard';

type DashboardInvoiceSortField = 'number' | 'issueDate' | 'clientName' | 'total' | 'status';

interface DashboardPageProps {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  activityFilter: ActivityFilter;
  period: PeriodFilter;
  onChangePeriod: (period: PeriodFilter) => void;
  taxRegime: TaxRegime;
  onNavigate: (section: NavSection) => void;
  onSelectInvoice: (invoice: IssuedInvoice) => void;
  onNewInvoice: () => void;
}

const PERIOD_OPTIONS: { value: PeriodFilter; label: string }[] = [
  { value: 'month', label: 'Mes actual' },
  { value: 'quarter', label: 'Trimestre' },
  { value: 'year', label: 'Acumulado Ejercicio' },
];

interface CustomTooltipProps {
  active?: boolean;
  payload?: { name: string; value: number; color: string; payload?: { monthKey?: string } }[];
  label?: string;
}

function RevenueChartTooltip({ active, payload, label }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const tooltipYear = payload[0]?.payload?.monthKey?.slice(0, 4) || new Date().getFullYear();
  return (
    <div className="rounded-xl bg-white/95 backdrop-blur-md px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] border border-black/[0.06] text-[12px]">
      <p className="font-semibold text-[#1D1D1F] mb-1.5">
        {label} {tooltipYear}
      </p>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div key={entry.name} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-[#6E6E73]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: entry.color }}
                aria-hidden="true"
              />
              {entry.name}
            </span>
            <span className="font-semibold tabular-nums text-[#1D1D1F]">
              {formatCurrency(entry.value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardPage({
  issuedInvoices,
  receivedInvoices,
  manualEntries = [],
  activityFilter,
  period,
  onChangePeriod,
  taxRegime,
  onNavigate,
  onSelectInvoice,
  onNewInvoice,
}: DashboardPageProps) {
  const [sortField, setSortField] = useState<DashboardInvoiceSortField>('issueDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const handleSort = (field: DashboardInvoiceSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'issueDate' || field === 'total' ? 'desc' : 'asc');
    }
  };

  // Detect available years with activity (invoices, expenses, or manual/imported accounting entries)
  const availableYears = useMemo(() => {
    const years = new Set<number>();
    const addYear = (rawDate?: string | null) => {
      if (!rawDate) return;
      const y = parseInt(String(rawDate).slice(0, 4), 10);
      if (Number.isInteger(y) && y >= 2000 && y <= 2100) {
        years.add(y);
      }
    };
    for (const inv of issuedInvoices || []) addYear(inv?.issueDate);
    for (const rec of receivedInvoices || []) addYear(rec?.accountingDate || rec?.issueDate);
    for (const me of manualEntries || []) addYear(me?.date || me?.entryDate);
    if (years.size === 0) {
      years.add(new Date().getFullYear());
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [issuedInvoices, receivedInvoices, manualEntries]);

  const [selectedYear, setSelectedYear] = useState<number>(() => availableYears[0] ?? new Date().getFullYear());
  const [hasManualYearSelection, setHasManualYearSelection] = useState(false);

  useEffect(() => {
    if (!hasManualYearSelection && availableYears.length > 0 && !availableYears.includes(selectedYear)) {
      setSelectedYear(availableYears[0]);
    }
  }, [availableYears, selectedYear, hasManualYearSelection]);

  const referenceDate = useMemo(() => {
    const yearPrefix = `${selectedYear}-`;
    const yearIssued = (issuedInvoices || []).filter((i) => i?.issueDate?.startsWith(yearPrefix));
    const yearReceived = (receivedInvoices || []).filter((r) => r?.issueDate?.startsWith(yearPrefix));
    const yearManual = (manualEntries || []).filter((m) =>
      String(m?.date || m?.entryDate || '').startsWith(yearPrefix)
    );
    const todayIso = new Date().toISOString().slice(0, 10);
    const todayForYear = todayIso.startsWith(yearPrefix) ? todayIso : `${selectedYear}-12-31`;
    return resolveDashboardReferenceDate(yearIssued, yearReceived, todayForYear, yearManual);
  }, [issuedInvoices, receivedInvoices, manualEntries, selectedYear]);

  const periodSubtitle = useMemo(() => {
    const [yStr, mStr] = referenceDate.split('-');
    const year = parseInt(yStr || String(selectedYear), 10);
    const month = parseInt(mStr || String(new Date().getMonth() + 1), 10);
    const quarterNum = Math.ceil(Math.max(1, Math.min(12, month)) / 3);
    if (period === 'month') {
      const monthName = SPANISH_FULL_MONTHS[Math.max(0, Math.min(11, month - 1))];
      return `${monthName} ${year}`;
    }
    if (period === 'quarter') {
      return `${quarterNum}º Trimestre ${year}`;
    }
    return `Ejercicio ${year}`;
  }, [referenceDate, period, selectedYear]);

  const kpis = useMemo(
    () =>
      calculateDashboardKPIs(
        issuedInvoices,
        receivedInvoices,
        activityFilter,
        period,
        referenceDate,
        manualEntries
      ),
    [issuedInvoices, receivedInvoices, activityFilter, period, referenceDate, manualEntries]
  );

  const monthlySeries = useMemo(
    () =>
      calculateMonthlySeries(
        issuedInvoices,
        receivedInvoices,
        activityFilter,
        referenceDate,
        manualEntries
      ),
    [issuedInvoices, receivedInvoices, activityFilter, referenceDate, manualEntries]
  );

  const taxSummary = useMemo(
    () =>
      calculateTaxSummary(
        issuedInvoices,
        receivedInvoices,
        activityFilter,
        taxRegime,
        getQuarterOptionFromIsoDate(referenceDate)
      ),
    [issuedInvoices, receivedInvoices, activityFilter, taxRegime, referenceDate]
  );

  const recentInvoices = useMemo(() => {
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...issuedInvoices]
      .filter((inv) => matchesActivity(inv.activity, activityFilter))
      .sort((a, b) => {
        switch (sortField) {
          case 'number':
            return mult * (a.number || '').localeCompare(b.number || '', 'es', { numeric: true });
          case 'clientName':
            return mult * (a.clientName || '').localeCompare(b.clientName || '', 'es');
          case 'total':
            return mult * (getIssuedInvoiceTotals(a).total - getIssuedInvoiceTotals(b).total);
          case 'status':
            return mult * (a.status || '').localeCompare(b.status || '', 'es');
          case 'issueDate':
          default:
            return mult * (a.issueDate || '').localeCompare(b.issueDate || '');
        }
      })
      .slice(0, 6);
  }, [issuedInvoices, activityFilter, sortField, sortDir]);

  const obligations = useMemo(() => {
    const items = [
      {
        id: 'mod-303',
        model: 'Modelo 303',
        title: 'Autoliquidación IVA',
        period: taxSummary.periodLabel,
        dueDate: taxSummary.dueDateLabel.replace('Vencimiento ', ''),
        amount: taxSummary.mod303.resultado,
        isPositive: taxSummary.mod303.resultado >= 0,
      },
    ];

    if (taxRegime === 'autonomo') {
      items.push({
        id: 'mod-130',
        model: 'Modelo 130',
        title: 'Pago fraccionado IRPF',
        period: taxSummary.periodLabel,
        dueDate: taxSummary.dueDateLabel.replace('Vencimiento ', ''),
        amount: taxSummary.mod130.resultado,
        isPositive: true,
      });
    }

    items.push({
      id: 'mod-111',
      model: 'Modelo 111',
      title: 'Retenciones practicadas',
      period: taxSummary.periodLabel,
      dueDate: taxSummary.dueDateLabel.replace('Vencimiento ', ''),
      amount: taxSummary.mod111.cuotaIngresar,
      isPositive: true,
    });

    return items;
  }, [taxSummary, taxRegime]);

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[13px] font-medium text-[#6E6E73]">
            {periodSubtitle} · {activityFilter}
          </p>
          <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.03em] text-[#1D1D1F] leading-tight">
            Resumen financiero
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Discreet Fiscal Year Selector */}
          <div className="flex items-center gap-1.5 bg-black/[0.045] rounded-xl p-1 text-[13px]">
            <label htmlFor="dashboard-year" className="sr-only">
              Ejercicio Fiscal
            </label>
            <select
              id="dashboard-year"
              value={selectedYear}
              onChange={(e) => {
                setHasManualYearSelection(true);
                setSelectedYear(Number(e.target.value));
              }}
              aria-label="Seleccionar ejercicio fiscal del Dashboard"
              className="bg-transparent font-medium text-[#1D1D1F] px-2.5 py-1 focus:outline-none cursor-pointer tabular-nums"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
          <SegmentedControl
            options={PERIOD_OPTIONS}
            value={period}
            onChange={onChangePeriod}
            ariaLabel="Selector de periodo"
          />
          <button
            type="button"
            onClick={onNewInvoice}
            className="whitespace-nowrap shrink-0 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,113,227,0.22)] transition-colors hover:bg-[#0077ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]/40"
          >
            + Nueva factura
          </button>
        </div>
      </div>

      {/* 4 KPI Cards */}
      <section aria-label="Indicadores clave" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
          <p className="text-[13px] font-medium text-[#6E6E73]">Facturación neta</p>
          <p
            data-testid="kpi-net-revenue"
            className="mt-2.5 text-[28px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F] leading-none"
          >
            {formatCurrency(kpis.netRevenue)}
          </p>
          <p className="mt-3 text-[12px] text-[#1D7A3F] font-medium tabular-nums">
            +{formatDecimalES(kpis.revenueTrendPct, 1)}% frente al periodo anterior
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
          <p className="text-[13px] font-medium text-[#6E6E73]">Gastos deducibles</p>
          <p
            data-testid="kpi-expenses"
            className="mt-2.5 text-[28px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F] leading-none"
          >
            {formatCurrency(kpis.deductibleExpenses)}
          </p>
          <p className="mt-3 text-[12px] text-[#6E6E73]">
            Base imponible 100% deducible
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
          <p className="text-[13px] font-medium text-[#6E6E73]">Beneficio neto</p>
          <p
            data-testid="kpi-net-profit"
            className="mt-2.5 text-[28px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F] leading-none"
          >
            {formatCurrency(kpis.netProfit)}
          </p>
          <p className="mt-3 text-[12px] text-[#6E6E73] tabular-nums">
            Margen operativo del <span className="font-medium text-[#1D1D1F]">{formatDecimalES(kpis.profitMarginPct, 1)}%</span>
            {typeof kpis.availableTreasury === 'number' && kpis.availableTreasury !== 0 && (
              <span className="block mt-1 text-[11.5px] text-[#6E6E73]">
                Tesorería (570+572):{' '}
                <strong className="font-semibold text-[#1D1D1F]">
                  {formatCurrency(kpis.availableTreasury)}
                </strong>
              </span>
            )}
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
          <p className="text-[13px] font-medium text-[#6E6E73]">Previsión impuestos</p>
          <p
            data-testid="kpi-tax-forecast"
            className="mt-2.5 text-[28px] font-semibold tracking-[-0.03em] tabular-nums text-[#1D1D1F] leading-none"
          >
            {formatCurrency(kpis.taxForecastTotal)}
          </p>
          <p className="mt-3 text-[12px] text-[#6E6E73] tabular-nums">
            IVA {formatCompactCurrency(Math.max(0, kpis.ivaForecast))} · IRPF{' '}
            {formatCompactCurrency(kpis.irpfForecast)}
          </p>
        </div>
      </section>

      {/* Monthly Evolution Chart (Ingresos vs Gastos) */}
      <section className="rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-6">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
              Evolución mensual
            </h2>
            <p className="text-[13px] text-[#6E6E73] mt-0.5">
              Ingresos facturados frente a gastos deducibles (últimos 6 meses)
            </p>
          </div>
          <div className="flex items-center gap-5 text-[12px] font-medium text-[#6E6E73]">
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-[3px] bg-[#0071E3]" aria-hidden="true" />
              Ingresos
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-[3px] bg-[#D2D2D7]" aria-hidden="true" />
              Gastos
            </span>
          </div>
        </div>

        <div className="h-[268px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={monthlySeries}
              margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              barGap={8}
            >
              <CartesianGrid
                vertical={false}
                stroke="rgba(29,29,31,0.06)"
                strokeDasharray="0"
              />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#6E6E73', fontSize: 12 }}
                dy={8}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#86868B', fontSize: 12 }}
                tickFormatter={(v) => `${v === 0 ? '0' : `${(v / 1000).toFixed(1)}k`}€`}
              />
              <Tooltip
                cursor={{ fill: 'rgba(0, 113, 227, 0.04)', radius: 8 }}
                content={<RevenueChartTooltip />}
              />
              <Bar
                dataKey="ingresos"
                name="Ingresos"
                fill="#0071E3"
                radius={[6, 6, 0, 0]}
                maxBarSize={28}
              />
              <Bar
                dataKey="gastos"
                name="Gastos"
                fill="#D2D2D7"
                radius={[6, 6, 0, 0]}
                maxBarSize={28}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Cashflow & Tax Reserve Forecast Card */}
      <CashflowTaxForecastCard
        key={`cashflow-${selectedYear}`}
        issuedInvoices={issuedInvoices}
        receivedInvoices={receivedInvoices}
        activityFilter={activityFilter}
        defaultYear={selectedYear}
      />

      {/* Lower Two-Column Grid: Próximas obligaciones fiscales + Últimas facturas */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Próximas obligaciones fiscales */}
        <section className="lg:col-span-5 rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03] flex flex-col">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                Próximas obligaciones fiscales
              </h2>
              <p className="text-[13px] text-[#6E6E73] mt-0.5">
                Previsión en tiempo real · AEAT
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('impuestos')}
              className="inline-flex items-center gap-1 text-[13px] font-medium text-[#0071E3] hover:text-[#0077ED] whitespace-nowrap"
            >
              Ver modelos
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="divide-y divide-black/[0.05] flex-1">
            {obligations.map((ob) => (
              <div key={ob.id} className="flex items-center justify-between gap-4 py-4 first:pt-1 last:pb-1">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-semibold text-[#1D1D1F]">{ob.model}</span>
                    <span className="text-[12px] text-[#6E6E73]">· {ob.period}</span>
                  </div>
                  <p className="text-[13px] text-[#6E6E73] mt-0.5 truncate">{ob.title}</p>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-[12px] text-[#86868B]">
                    <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                    Hasta el {ob.dueDate}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[15px] font-semibold tabular-nums text-[#1D1D1F]">
                    {formatCurrency(Math.abs(ob.amount))}
                  </p>
                  <div className="mt-1">
                    <StatusBadge
                      label={
                        ob.amount === 0
                          ? 'Sin cuota'
                          : ob.isPositive
                          ? 'A ingresar'
                          : 'A compensar'
                      }
                      tone={ob.amount === 0 || !ob.isPositive ? 'success' : 'warning'}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Últimas facturas */}
        <section className="lg:col-span-7 rounded-2xl bg-white p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.03] flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                Últimas facturas emitidas
              </h2>
              <p className="text-[13px] text-[#6E6E73] mt-0.5">
                Control de cobros y ordenación rápida
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              {/* Compact sort control for mobile / narrow viewports */}
              <div className="flex items-center gap-1.5 sm:hidden">
                <select
                  aria-label="Ordenar facturas por"
                  value={sortField}
                  onChange={(e) => handleSort(e.target.value as DashboardInvoiceSortField)}
                  className="rounded-lg bg-[#F5F5F7] px-2.5 py-1.5 text-[12px] font-medium text-[#1D1D1F] border border-transparent focus:border-[#0071E3] focus:outline-none"
                >
                  <option value="issueDate">Fecha</option>
                  <option value="number">Nº Factura</option>
                  <option value="clientName">Cliente</option>
                  <option value="total">Importe</option>
                  <option value="status">Estado</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  aria-label="Invertir orden"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#F5F5F7] px-2 py-1.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-black/[0.06]"
                >
                  <ArrowUpDown className="h-3.5 w-3.5 text-[#0071E3]" />
                  <span>{sortDir === 'asc' ? '↑' : '↓'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('facturas')}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-[#0071E3] hover:text-[#0077ED] whitespace-nowrap"
              >
                Ver todas
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {recentInvoices.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-[#6E6E73]">
              No hay facturas emitidas para esta actividad todavía.
            </div>
          ) : (
            <div className="overflow-x-auto flex-1 -mx-2 px-2">
              <table className="w-full text-left border-collapse">
                <thead className="hidden sm:table-header-group">
                  <tr className="border-b border-black/[0.05] text-[11px] font-medium text-[#6E6E73]">
                    <th className="py-2 pr-2 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('number')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'number' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Nº Factura</span>
                        {sortField === 'number' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-2 px-2 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('clientName')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'clientName' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Cliente</span>
                        {sortField === 'clientName' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-2 px-2 font-medium">
                      <button
                        type="button"
                        onClick={() => handleSort('issueDate')}
                        className={`inline-flex items-center gap-1 hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'issueDate' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Fecha</span>
                        {sortField === 'issueDate' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-2 px-2 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('total')}
                        className={`inline-flex items-center gap-1 ml-auto hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'total' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Importe</span>
                        {sortField === 'total' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th className="py-2 pl-2 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('status')}
                        className={`inline-flex items-center gap-1 ml-auto hover:text-[#1D1D1F] transition-colors ${
                          sortField === 'status' ? 'text-[#0071E3] font-semibold' : ''
                        }`}
                      >
                        <span>Estado</span>
                        {sortField === 'status' && <span>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {recentInvoices.map((inv) => {
                    const totals = getIssuedInvoiceTotals(inv);
                    return (
                      <tr
                        key={inv.id}
                        onClick={() => onSelectInvoice(inv)}
                        className="group cursor-pointer transition-colors hover:bg-[#F5F5F7]/60"
                      >
                        <td className="py-3 pr-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[13px] font-semibold text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors">
                              {inv.number}
                            </span>
                            <VeriFactuBadge locked={inv.veriFactuLocked} compact />
                          </div>
                        </td>
                        <td className="py-3 px-2 max-w-[160px]">
                          <p className="truncate text-[13px] font-medium text-[#1D1D1F]">
                            {inv.clientName}
                          </p>
                          <p className="truncate text-[11px] text-[#6E6E73] sm:hidden">
                            {formatDateES(inv.issueDate)}
                          </p>
                        </td>
                        <td className="hidden sm:table-cell py-3 px-2 text-[12px] tabular-nums text-[#6E6E73] whitespace-nowrap">
                          {formatDateES(inv.issueDate)}
                        </td>
                        <td className="py-3 px-2 text-right text-[13px] font-semibold tabular-nums text-[#1D1D1F] whitespace-nowrap">
                          {formatCurrency(totals.total)}
                        </td>
                        <td className="py-3 pl-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <StatusBadge
                              label={inv.status}
                              tone={
                                inv.status === 'Cobrada'
                                  ? 'success'
                                  : inv.status === 'Pendiente'
                                  ? 'warning'
                                  : 'neutral'
                              }
                            />
                            <ChevronRight
                              className="h-4 w-4 text-[#C7C7CC] transition-transform group-hover:translate-x-0.5 group-hover:text-[#6E6E73]"
                              aria-hidden="true"
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
