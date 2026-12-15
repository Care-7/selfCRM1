export type AppLanguage = 'es' | 'en';

export const TRANSLATIONS = {
  es: {
    // Navigation & Sidebar
    nav_inicio: 'Inicio',
    nav_clientes: 'Clientes',
    nav_proveedores: 'Proveedores',
    nav_facturas: 'Facturas',
    nav_contabilidad: 'Contabilidad',
    nav_impuestos: 'Impuestos',
    nav_ajustes: 'Ajustes',
    nav_importar: 'Importar datos',
    nav_cerrar_sesion: 'Cerrar sesión',
    nav_actividad_activa: 'Actividad activa',
    nav_todas_actividades: 'Todas las actividades',
    nav_idioma: 'Idioma',

    // Period & Common Actions
    period_month: 'Mes',
    period_quarter: 'Trimestre',
    period_year: 'Año',
    action_new_invoice: '+ Nueva factura',
    action_new_entry: 'Nuevo Asiento',
    action_new_expense: '+ Gasto',
    action_pdf_report: 'Informe PDF',
    action_import_csv: 'Importar Histórico (CSV)',
    action_save_settings: 'Guardar ajustes',
    action_cancel: 'Cancelar',

    // Dashboard
    dash_title: 'Resumen financiero',
    dash_kpi_revenue: 'Facturación neta',
    dash_kpi_expenses: 'Gastos deducibles',
    dash_kpi_profit: 'Beneficio neto',
    dash_kpi_taxes: 'Previsión impuestos',
    dash_kpi_trend_prev: 'frente al periodo anterior',
    dash_kpi_expenses_sub: 'Base imponible 100% deducible',
    dash_kpi_margin: 'Margen operativo del',
    dash_kpi_treasury: 'Tesorería (570+572):',

    // Dashboard Month Split View
    dash_month_due_title: 'Vencimientos del Mes (Pendiente de cobro y pago)',
    dash_month_due_subtitle: 'Ingresos por cobrar frente a gastos por pagar en el mes',
    dash_month_due_income: 'Ingresos por vencer',
    dash_month_due_expense: 'Gastos por vencer',
    dash_month_due_net: 'Saldo neto previsto',
    dash_month_due_empty: 'Sin vencimientos pendientes en este mes',
    dash_month_evo_title: 'Evolución del Mes (Ingresos y gastos ocurridos)',
    dash_month_evo_subtitle: 'Devengo semanal de ingresos y gastos registrados',
    dash_month_evo_result: 'Resultado acumulado del mes:',

    // Dashboard Quarter View
    dash_q_collection_rate: 'Tasa de Cobro del Trimestre',
    dash_q_payment_rate: 'Tasa de Pago del Trimestre',
    dash_q_pmp_pmc: 'PMP / PMC del Trimestre',
    dash_q_net_cashflow: 'Flujo Neto de Caja Trimestral',
    dash_q_pending_collection: 'Pendiente cobro:',
    dash_q_pending_payment: 'Pendiente pago:',
    dash_q_chart_title: 'Evolución del Trimestre (3 meses)',
    dash_q_chart_subtitle: 'Ingresos, gastos y pagos realizados por mes del trimestre',
    dash_q_payments_series: 'Pagos realizados',

    // Dashboard Year View (12 months)
    dash_y_chart_title: 'Evolución Anual Completa (Enero a Diciembre)',
    dash_y_chart_subtitle: 'Ingresos facturados frente a gastos deducibles en los 12 meses del ejercicio',
    dash_income: 'Ingresos',
    dash_expenses: 'Gastos',

    // Accounting Subviews
    acc_title: 'Contabilidad',
    acc_tab_balance: 'Balance de Situación',
    acc_tab_pyg: 'Pérdidas y Ganancias',
    acc_tab_trial: 'Sumas y Saldos',
    acc_tab_mayor: 'Libro Mayor',
    acc_tab_diario: 'Libro Diario',
    acc_tab_avisos: 'Avisos',
    acc_tab_ratios: 'Ratios',

    // Settings
    settings_title: 'Ajustes y Configuración',
    settings_subtitle: 'Identidad fiscal, series de facturación y actividades IAE.',
    settings_tab_profile: 'Perfil y Fiscalidad',
    settings_tab_activities: 'Actividades IAE',
    settings_language_label: 'Idioma de la aplicación',
  },
  en: {
    // Navigation & Sidebar
    nav_inicio: 'Dashboard',
    nav_clientes: 'Clients',
    nav_proveedores: 'Suppliers',
    nav_facturas: 'Invoices',
    nav_contabilidad: 'Accounting',
    nav_impuestos: 'Taxes',
    nav_ajustes: 'Settings',
    nav_importar: 'Import data',
    nav_cerrar_sesion: 'Sign out',
    nav_actividad_activa: 'Active activity',
    nav_todas_actividades: 'All activities',
    nav_idioma: 'Language',

    // Period & Common Actions
    period_month: 'Month',
    period_quarter: 'Quarter',
    period_year: 'Year',
    action_new_invoice: '+ New invoice',
    action_new_entry: 'New Journal Entry',
    action_new_expense: '+ Expense',
    action_pdf_report: 'PDF Report',
    action_import_csv: 'Import History (CSV)',
    action_save_settings: 'Save settings',
    action_cancel: 'Cancel',

    // Dashboard
    dash_title: 'Financial overview',
    dash_kpi_revenue: 'Net revenue',
    dash_kpi_expenses: 'Deductible expenses',
    dash_kpi_profit: 'Net profit',
    dash_kpi_taxes: 'Tax forecast',
    dash_kpi_trend_prev: 'vs. previous period',
    dash_kpi_expenses_sub: '100% deductible tax base',
    dash_kpi_margin: 'Operating margin of',
    dash_kpi_treasury: 'Treasury (570+572):',

    // Dashboard Month Split View
    dash_month_due_title: 'Monthly Maturities (Pending Receivables & Payables)',
    dash_month_due_subtitle: 'Expected receivables vs. payables due this month',
    dash_month_due_income: 'Receivables due',
    dash_month_due_expense: 'Payables due',
    dash_month_due_net: 'Projected net balance',
    dash_month_due_empty: 'No pending maturities for this month',
    dash_month_evo_title: 'Monthly Evolution (Occurred Income & Expenses)',
    dash_month_evo_subtitle: 'Weekly breakdown of recorded income and expenses',
    dash_month_evo_result: 'Accumulated monthly result:',

    // Dashboard Quarter View
    dash_q_collection_rate: 'Quarter Collection Rate',
    dash_q_payment_rate: 'Quarter Payment Rate',
    dash_q_pmp_pmc: 'Quarter DPO / DSO',
    dash_q_net_cashflow: 'Quarter Net Cashflow',
    dash_q_pending_collection: 'Pending collection:',
    dash_q_pending_payment: 'Pending payment:',
    dash_q_chart_title: 'Quarterly Evolution (3 months)',
    dash_q_chart_subtitle: 'Income, expenses, and payments made per month in quarter',
    dash_q_payments_series: 'Payments made',

    // Dashboard Year View (12 months)
    dash_y_chart_title: 'Full Annual Evolution (January to December)',
    dash_y_chart_subtitle: 'Billed income vs. deductible expenses across all 12 months',
    dash_income: 'Income',
    dash_expenses: 'Expenses',

    // Accounting Subviews
    acc_title: 'Accounting',
    acc_tab_balance: 'Balance Sheet',
    acc_tab_pyg: 'P&L',
    acc_tab_trial: 'Trial Balance',
    acc_tab_mayor: 'General Ledger',
    acc_tab_diario: 'Journal',
    acc_tab_avisos: 'Alerts',
    acc_tab_ratios: 'Ratios',

    // Settings
    settings_title: 'Settings & Preferences',
    settings_subtitle: 'Fiscal identity, invoice series, and economic activities.',
    settings_tab_profile: 'Profile & Tax',
    settings_tab_activities: 'Activities',
    settings_language_label: 'Application language',
  },
} as const;

export type TranslationKey = keyof typeof TRANSLATIONS.es;
