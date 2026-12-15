import { jsPDF } from 'jspdf';
import type {
  ActivityFilter,
  Contact,
  IssuedInvoice,
  ManualJournalEntry,
  ReceivedInvoice,
} from '../types';
import {
  formatCurrency,
  formatDateES,
  getIssuedInvoiceTotals,
  getReceivedInvoiceTotals,
} from '../utils/finance';
import { installWinAnsiTextSanitizer, sanitizePdfText } from '../utils/pdfText';
import {
  buildAccountingReportDataset,
  buildClientsReportDataset,
  buildContact360Summary,
  buildInvoicesReportDataset,
  type AccountingReportMode,
  type InvoicesReportStatusFilter,
} from '../utils/clientReports';

export interface ReportOrganizationInfo {
  name?: string;
  taxId?: string;
  address?: string;
  email?: string;
}

type RgbTuple = readonly [number, number, number];

const COLOR_PRIMARY: RgbTuple = [29, 29, 31]; // #1D1D1F
const COLOR_SECONDARY: RgbTuple = [110, 110, 115]; // #6E6E73
const COLOR_MUTED: RgbTuple = [134, 134, 139]; // #86868B
const COLOR_BORDER: RgbTuple = [229, 229, 234]; // #E5E5EA
const COLOR_SURFACE: RgbTuple = [245, 245, 247]; // #F5F5F7
const COLOR_ACCENT: RgbTuple = [0, 113, 227]; // #0071E3
const COLOR_SUCCESS: RgbTuple = [29, 122, 63]; // #1D7A3F
const COLOR_WARNING: RgbTuple = [178, 94, 9]; // #B25E09
const COLOR_DANGER: RgbTuple = [211, 47, 47]; // #D32F2F

function sanitizeReportFileName(base: string): string {
  return (
    base
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[/\\?%*:|"<>]/g, '-')
      .replace(/\s+/g, '_')
      .slice(0, 80) + '.pdf'
  );
}

function triggerPdfDownload(doc: jsPDF, fileName: string): { success: boolean; fileName: string; blob: Blob } {
  const blob = doc.output('blob');
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { success: true, fileName, blob };
}

function truncateText(doc: jsPDF, text: string, maxWidth: number): string {
  const clean = sanitizePdfText(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '-';
  if (doc.getTextWidth(clean) <= maxWidth) return clean;
  let truncated = clean;
  while (truncated.length > 1 && doc.getTextWidth(`${truncated}...`) > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}...`;
}

function formatDateRangeLabel(dateFrom?: string, dateTo?: string): string {
  if (dateFrom && dateTo) {
    return `${formatDateES(dateFrom)} a ${formatDateES(dateTo)}`;
  }
  if (dateFrom) {
    return `Desde ${formatDateES(dateFrom)}`;
  }
  if (dateTo) {
    return `Hasta ${formatDateES(dateTo)}`;
  }
  return 'Todo el histórico';
}

function drawExecutiveHeader(
  doc: jsPDF,
  params: {
    title: string;
    subtitle: string;
    organization?: ReportOrganizationInfo;
    marginX: number;
    pageWidth: number;
  }
): number {
  const { title, subtitle, organization, marginX, pageWidth } = params;
  const generatedStr = new Date().toLocaleDateString('es-ES', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  let y = 16;

  // Organization identity top-left
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(organization?.name || 'SelfSME', marginX, y);

  const orgMeta = [
    organization?.taxId ? `NIF/CIF: ${organization.taxId}` : null,
    organization?.email || null,
  ]
    .filter(Boolean)
    .join(' · ');

  if (orgMeta) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text(orgMeta, marginX, y + 4);
  }

  // Right-aligned generation date
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_MUTED);
  doc.text(`Fecha de emisión: ${generatedStr}`, pageWidth - marginX, y, { align: 'right' });

  y += 11;

  // Main report title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(title, marginX, y);

  // Subtitle / filters applied
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLOR_SECONDARY);
  const subtitleLines = doc.splitTextToSize(subtitle, pageWidth - marginX * 2);
  doc.text(subtitleLines, marginX, y + 5.5);

  const nextY = y + 5.5 + subtitleLines.length * 4 + 2;

  // Crisp subtle divider
  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.35);
  doc.line(marginX, nextY, pageWidth - marginX, nextY);

  return nextY + 5;
}

function drawKpiRow(
  doc: jsPDF,
  items: Array<{ label: string; value: string; accent?: readonly [number, number, number] }>,
  startY: number,
  marginX: number,
  contentWidth: number
): number {
  const gap = 3.5;
  const cardWidth = (contentWidth - gap * (items.length - 1)) / items.length;
  const cardHeight = 16.5;

  items.forEach((item, idx) => {
    const x = marginX + idx * (cardWidth + gap);
    doc.setFillColor(...COLOR_SURFACE);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.2);
    doc.roundedRect(x, startY, cardWidth, cardHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(item.label.toUpperCase(), x + 3, startY + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...(item.accent || COLOR_PRIMARY));
    doc.text(truncateText(doc, item.value, cardWidth - 6), x + 3, startY + 12.2);
  });

  return startY + cardHeight + 6;
}

function drawGlobalFooters(doc: jsPDF, reportLabel: string, marginX: number): void {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 13, pageWidth - marginX, pageHeight - 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(`SelfSME · ${reportLabel}`, marginX, pageHeight - 8.5);
    doc.text(`Página ${p} de ${pageCount}`, pageWidth - marginX, pageHeight - 8.5, {
      align: 'right',
    });
  }
}

// ============================================================================
// 1. CLIENTS PDF REPORT
// ============================================================================

export interface GenerateClientsReportPdfParams {
  clients: Contact[];
  issuedInvoices: IssuedInvoice[];
  onlyWithPendingBalance?: boolean;
  organization?: ReportOrganizationInfo;
}

export function generateClientsReportPdf(params: GenerateClientsReportPdfParams): jsPDF {
  const dataset = buildClientsReportDataset({
    clients: params.clients,
    issuedInvoices: params.issuedInvoices,
    onlyWithPendingBalance: params.onlyWithPendingBalance,
  });

  const doc = installWinAnsiTextSanitizer(new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }));
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182 mm

  const filterSubtitle = dataset.onlyWithPendingBalance
    ? 'Filtro aplicado: Solo clientes con saldo pendiente de cobro'
    : 'Filtro aplicado: Todos los clientes registrados';

  let y = drawExecutiveHeader(doc, {
    title: 'INFORME DE CLIENTES',
    subtitle: filterSubtitle,
    organization: params.organization,
    marginX,
    pageWidth,
  });

  y = drawKpiRow(
    doc,
    [
      { label: 'Total Clientes', value: String(dataset.totals.clientCount) },
      { label: 'Facturación Acumulada', value: formatCurrency(dataset.totals.totalBilled) },
      { label: 'Total Cobrado', value: formatCurrency(dataset.totals.totalCollected), accent: COLOR_SUCCESS },
      {
        label: 'Saldo Pendiente',
        value: formatCurrency(dataset.totals.totalPending),
        accent: dataset.totals.totalPending > 0 ? COLOR_WARNING : COLOR_PRIMARY,
      },
    ],
    y,
    marginX,
    contentWidth
  );

  // Table columns (182mm total)
  const cols = {
    subcuenta: { x: marginX, w: 20 },
    cliente: { x: marginX + 20, w: 46 },
    nif: { x: marginX + 66, w: 21 },
    contacto: { x: marginX + 87, w: 33 },
    facturado: { x: marginX + 120, w: 21 },
    cobrado: { x: marginX + 141, w: 20 },
    pendiente: { x: marginX + 161, w: 21 },
  };

  const drawTableHeader = (currY: number): number => {
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, currY, contentWidth, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...COLOR_SECONDARY);

    doc.text('SUBCUENTA', cols.subcuenta.x + 1.5, currY + 4.7);
    doc.text('CLIENTE / RAZÓN SOCIAL', cols.cliente.x + 1, currY + 4.7);
    doc.text('NIF / CIF', cols.nif.x + 1, currY + 4.7);
    doc.text('CONTACTO / POBL.', cols.contacto.x + 1, currY + 4.7);
    doc.text('FACTURADO', cols.facturado.x + cols.facturado.w - 1, currY + 4.7, { align: 'right' });
    doc.text('COBRADO', cols.cobrado.x + cols.cobrado.w - 1, currY + 4.7, { align: 'right' });
    doc.text('PENDIENTE', cols.pendiente.x + cols.pendiente.w - 1.5, currY + 4.7, { align: 'right' });

    return currY + 7;
  };

  y = drawTableHeader(y);

  if (dataset.rows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(...COLOR_MUTED);
    doc.text('No hay clientes que coincidan con el filtro seleccionado.', marginX + 2, y + 7);
    y += 12;
  } else {
    for (const row of dataset.rows) {
      if (y > pageHeight - 24) {
        doc.addPage();
        y = 18;
        y = drawTableHeader(y);
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);

      doc.setTextColor(...COLOR_ACCENT);
      doc.text(truncateText(doc, row.accountCode, cols.subcuenta.w - 2), cols.subcuenta.x + 1.5, y + 4.8);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(truncateText(doc, row.name, cols.cliente.w - 2), cols.cliente.x + 1, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(truncateText(doc, row.nif, cols.nif.w - 2), cols.nif.x + 1, y + 4.8);
      doc.text(truncateText(doc, row.city || row.contactInfo, cols.contacto.w - 2), cols.contacto.x + 1, y + 4.8);

      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(formatCurrency(row.totalBilled), cols.facturado.x + cols.facturado.w - 1, y + 4.8, { align: 'right' });
      doc.setTextColor(...COLOR_SUCCESS);
      doc.text(formatCurrency(row.totalCollected), cols.cobrado.x + cols.cobrado.w - 1, y + 4.8, { align: 'right' });

      doc.setFont('helvetica', row.pendingBalance > 0.005 ? 'bold' : 'normal');
      doc.setTextColor(...(row.pendingBalance > 0.005 ? COLOR_WARNING : COLOR_MUTED));
      doc.text(formatCurrency(row.pendingBalance), cols.pendiente.x + cols.pendiente.w - 1.5, y + 4.8, { align: 'right' });

      doc.setDrawColor(...COLOR_BORDER);
      doc.setLineWidth(0.15);
      doc.line(marginX, y + 6.8, pageWidth - marginX, y + 6.8);
      y += 6.8;
    }

    // Grand totals row
    if (y > pageHeight - 22) {
      doc.addPage();
      y = 18;
    }
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, y + 1, contentWidth, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(`TOTALES (${dataset.totals.clientCount} clientes)`, marginX + 2, y + 5.8);
    doc.text(formatCurrency(dataset.totals.totalBilled), cols.facturado.x + cols.facturado.w - 1, y + 5.8, { align: 'right' });
    doc.setTextColor(...COLOR_SUCCESS);
    doc.text(formatCurrency(dataset.totals.totalCollected), cols.cobrado.x + cols.cobrado.w - 1, y + 5.8, { align: 'right' });
    doc.setTextColor(...(dataset.totals.totalPending > 0 ? COLOR_WARNING : COLOR_PRIMARY));
    doc.text(formatCurrency(dataset.totals.totalPending), cols.pendiente.x + cols.pendiente.w - 1.5, y + 5.8, { align: 'right' });
  }

  drawGlobalFooters(doc, 'Informe de Clientes', marginX);
  return doc;
}

export function downloadClientsReportPdf(params: GenerateClientsReportPdfParams) {
  const doc = generateClientsReportPdf(params);
  const suffix = params.onlyWithPendingBalance ? 'Con_Saldo_Pendiente' : 'Todos';
  const fileName = sanitizeReportFileName(`Informe_Clientes_${suffix}`);
  return triggerPdfDownload(doc, fileName);
}

// ============================================================================
// 2. INVOICES PDF REPORT
// ============================================================================

export interface GenerateInvoicesReportPdfParams {
  issuedInvoices: IssuedInvoice[];
  clients?: Contact[];
  dateFrom?: string;
  dateTo?: string;
  statusFilter?: InvoicesReportStatusFilter;
  clientId?: string;
  organization?: ReportOrganizationInfo;
}

const STATUS_LABELS: Record<InvoicesReportStatusFilter, string> = {
  all: 'Todas',
  Pendiente: 'Pendientes',
  Cobrada: 'Cobradas',
  Borrador: 'Borradores',
  rectificativa: 'Rectificativas',
};

export function generateInvoicesReportPdf(params: GenerateInvoicesReportPdfParams): jsPDF {
  const dataset = buildInvoicesReportDataset({
    issuedInvoices: params.issuedInvoices,
    clients: params.clients,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    statusFilter: params.statusFilter,
    clientId: params.clientId,
  });

  const doc = installWinAnsiTextSanitizer(new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }));
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182 mm

  const subtitleParts = [
    `Periodo: ${formatDateRangeLabel(dataset.filters.dateFrom, dataset.filters.dateTo)}`,
    `Estado: ${STATUS_LABELS[dataset.filters.statusFilter]}`,
    `Cliente: ${dataset.filters.clientName || 'Todos'}`,
  ];

  let y = drawExecutiveHeader(doc, {
    title: 'INFORME DE FACTURAS EMITIDAS',
    subtitle: subtitleParts.join('  ·  '),
    organization: params.organization,
    marginX,
    pageWidth,
  });

  y = drawKpiRow(
    doc,
    [
      { label: 'Base Imponible', value: formatCurrency(dataset.summary.totalBase) },
      { label: 'IVA Repercutido', value: formatCurrency(dataset.summary.totalVat) },
      { label: 'Retención IRPF', value: formatCurrency(dataset.summary.totalIrpf) },
      { label: 'Total Facturado', value: formatCurrency(dataset.summary.totalBilled), accent: COLOR_ACCENT },
      {
        label: 'Pendiente Cobro',
        value: formatCurrency(dataset.summary.totalPending),
        accent: dataset.summary.totalPending > 0 ? COLOR_WARNING : COLOR_SUCCESS,
      },
    ],
    y,
    marginX,
    contentWidth
  );

  // Table columns (182mm total)
  const cols = {
    numero: { x: marginX, w: 26 },
    fecha: { x: marginX + 26, w: 19 },
    cliente: { x: marginX + 45, w: 41 },
    estado: { x: marginX + 86, w: 20 },
    base: { x: marginX + 106, w: 20 },
    iva: { x: marginX + 126, w: 18 },
    irpf: { x: marginX + 144, w: 17 },
    total: { x: marginX + 161, w: 21 },
  };

  const drawTableHeader = (currY: number): number => {
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, currY, contentWidth, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...COLOR_SECONDARY);

    doc.text('Nº FACTURA', cols.numero.x + 1.5, currY + 4.7);
    doc.text('FECHA', cols.fecha.x + 1, currY + 4.7);
    doc.text('CLIENTE', cols.cliente.x + 1, currY + 4.7);
    doc.text('ESTADO', cols.estado.x + 1, currY + 4.7);
    doc.text('BASE', cols.base.x + cols.base.w - 1, currY + 4.7, { align: 'right' });
    doc.text('IVA', cols.iva.x + cols.iva.w - 1, currY + 4.7, { align: 'right' });
    doc.text('IRPF', cols.irpf.x + cols.irpf.w - 1, currY + 4.7, { align: 'right' });
    doc.text('TOTAL', cols.total.x + cols.total.w - 1.5, currY + 4.7, { align: 'right' });

    return currY + 7;
  };

  y = drawTableHeader(y);

  if (dataset.rows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(...COLOR_MUTED);
    doc.text('No hay facturas registradas en el rango y filtros seleccionados.', marginX + 2, y + 7);
  } else {
    for (const row of dataset.rows) {
      if (y > pageHeight - 24) {
        doc.addPage();
        y = 18;
        y = drawTableHeader(y);
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(truncateText(doc, row.number, cols.numero.w - 2), cols.numero.x + 1.5, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(formatDateES(row.issueDate), cols.fecha.x + 1, y + 4.8);
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(truncateText(doc, row.clientName, cols.cliente.w - 2), cols.cliente.x + 1, y + 4.8);

      const statusText = row.documentType === 'rectificativa' ? 'Rectificativa' : row.status;
      const statusColor =
        row.documentType === 'rectificativa'
          ? COLOR_DANGER
          : row.status === 'Cobrada'
          ? COLOR_SUCCESS
          : row.status === 'Pendiente'
          ? COLOR_WARNING
          : COLOR_MUTED;
      doc.setTextColor(...statusColor);
      doc.text(truncateText(doc, statusText, cols.estado.w - 1), cols.estado.x + 1, y + 4.8);

      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(formatCurrency(row.taxBase), cols.base.x + cols.base.w - 1, y + 4.8, { align: 'right' });
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(formatCurrency(row.vatTotal), cols.iva.x + cols.iva.w - 1, y + 4.8, { align: 'right' });
      doc.text(row.irpfTotal !== 0 ? formatCurrency(-Math.abs(row.irpfTotal)) : '—', cols.irpf.x + cols.irpf.w - 1, y + 4.8, { align: 'right' });

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...(row.totalAmount < 0 ? COLOR_DANGER : COLOR_PRIMARY));
      doc.text(formatCurrency(row.totalAmount), cols.total.x + cols.total.w - 1.5, y + 4.8, { align: 'right' });

      doc.setDrawColor(...COLOR_BORDER);
      doc.setLineWidth(0.15);
      doc.line(marginX, y + 6.8, pageWidth - marginX, y + 6.8);
      y += 6.8;
    }

    // Summary Totals Footer Row
    if (y > pageHeight - 22) {
      doc.addPage();
      y = 18;
    }
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, y + 1, contentWidth, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(`TOTALES (${dataset.summary.invoiceCount} facturas)`, marginX + 2, y + 5.8);
    doc.text(formatCurrency(dataset.summary.totalBase), cols.base.x + cols.base.w - 1, y + 5.8, { align: 'right' });
    doc.text(formatCurrency(dataset.summary.totalVat), cols.iva.x + cols.iva.w - 1, y + 5.8, { align: 'right' });
    doc.text(
      dataset.summary.totalIrpf !== 0 ? formatCurrency(-Math.abs(dataset.summary.totalIrpf)) : '—',
      cols.irpf.x + cols.irpf.w - 1,
      y + 5.8,
      { align: 'right' }
    );
    doc.setTextColor(...COLOR_ACCENT);
    doc.text(formatCurrency(dataset.summary.totalBilled), cols.total.x + cols.total.w - 1.5, y + 5.8, { align: 'right' });
  }

  drawGlobalFooters(doc, 'Informe de Facturas Emitidas', marginX);
  return doc;
}

export function downloadInvoicesReportPdf(params: GenerateInvoicesReportPdfParams) {
  const doc = generateInvoicesReportPdf(params);
  const rangeTag = [params.dateFrom, params.dateTo].filter(Boolean).join('_a_') || 'Completo';
  const fileName = sanitizeReportFileName(`Informe_Facturas_${rangeTag}`);
  return triggerPdfDownload(doc, fileName);
}

// ============================================================================
// 3. ACCOUNTING PDF REPORT (LIBRO MAYOR / SUMAS Y SALDOS)
// ============================================================================

export interface GenerateAccountingReportPdfParams {
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  clients?: Contact[];
  suppliers?: Contact[];
  activityFilter?: ActivityFilter;
  dateFrom?: string;
  dateTo?: string;
  mode: AccountingReportMode;
  selectedAccountCodes?: string[];
  groupByParent3?: boolean;
  organization?: ReportOrganizationInfo;
}

export function generateAccountingReportPdf(params: GenerateAccountingReportPdfParams): jsPDF {
  const selectedCodes = params.selectedAccountCodes || [];
  const defaultGroupBy3 =
    selectedCodes.length === 0 || selectedCodes.every((c) => c.trim().length <= 3);
  const effectiveGroupByParent3 = params.groupByParent3 ?? defaultGroupBy3;

  const dataset = buildAccountingReportDataset({
    issuedInvoices: params.issuedInvoices,
    receivedInvoices: params.receivedInvoices,
    manualEntries: params.manualEntries,
    clients: params.clients,
    suppliers: params.suppliers,
    activityFilter: params.activityFilter,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    mode: params.mode,
    selectedAccountCodes: params.selectedAccountCodes,
    groupByParent3: effectiveGroupByParent3,
  });

  const doc = installWinAnsiTextSanitizer(new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }));
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182 mm

  const accountsLabel =
    dataset.selectedAccountCodes.length > 0
      ? `Cuentas seleccionadas: ${dataset.selectedAccountCodes.join(', ')}`
      : 'Cuentas: Todas las cuentas con movimiento';

  const title =
    dataset.mode === 'mayor'
      ? 'EXTRACTO DE LIBRO MAYOR (PGC)'
      : 'BALANCE DE SUMAS Y SALDOS (PGC)';

  let y = drawExecutiveHeader(doc, {
    title,
    subtitle: `Periodo: ${formatDateRangeLabel(dataset.dateFrom, dataset.dateTo)}  ·  ${accountsLabel}`,
    organization: params.organization,
    marginX,
    pageWidth,
  });

  if (dataset.mode === 'sumas_saldos') {
    const tb = dataset.trialBalance;

    y = drawKpiRow(
      doc,
      [
        { label: 'Cuentas Activas', value: String(tb.rows.length) },
        { label: 'Total Sumas Debe', value: formatCurrency(tb.totalDebit) },
        { label: 'Total Sumas Haber', value: formatCurrency(tb.totalCredit) },
        {
          label: 'Cuadre Contable',
          value: tb.isBalanced ? 'Cuadrado (0,00 €)' : 'Selección parcial',
          accent: tb.isBalanced ? COLOR_SUCCESS : COLOR_ACCENT,
        },
      ],
      y,
      marginX,
      contentWidth
    );

    const cols = {
      cuenta: { x: marginX, w: 22 },
      descripcion: { x: marginX + 22, w: 68 },
      sumDebe: { x: marginX + 90, w: 23 },
      sumHaber: { x: marginX + 113, w: 23 },
      salDeudor: { x: marginX + 136, w: 23 },
      salAcreedor: { x: marginX + 159, w: 23 },
    };

    const drawTbHeader = (currY: number): number => {
      doc.setFillColor(...COLOR_SURFACE);
      doc.rect(marginX, currY, contentWidth, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(...COLOR_SECONDARY);

      doc.text('CUENTA', cols.cuenta.x + 1.5, currY + 4.7);
      doc.text('DESCRIPCIÓN', cols.descripcion.x + 1, currY + 4.7);
      doc.text('SUMAS DEBE', cols.sumDebe.x + cols.sumDebe.w - 1, currY + 4.7, { align: 'right' });
      doc.text('SUMAS HABER', cols.sumHaber.x + cols.sumHaber.w - 1, currY + 4.7, { align: 'right' });
      doc.text('SALDO DEUDOR', cols.salDeudor.x + cols.salDeudor.w - 1, currY + 4.7, { align: 'right' });
      doc.text('SALDO ACREEDOR', cols.salAcreedor.x + cols.salAcreedor.w - 1.5, currY + 4.7, { align: 'right' });

      return currY + 7;
    };

    y = drawTbHeader(y);

    if (tb.rows.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.5);
      doc.setTextColor(...COLOR_MUTED);
      doc.text('No hay movimientos contables en el periodo y cuentas seleccionados.', marginX + 2, y + 7);
    } else {
      for (const row of tb.rows) {
        if (y > pageHeight - 24) {
          doc.addPage();
          y = 18;
          y = drawTbHeader(y);
        }

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.4);
        doc.setTextColor(...COLOR_ACCENT);
        doc.text(truncateText(doc, row.accountCode, cols.cuenta.w - 2), cols.cuenta.x + 1.5, y + 4.8);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...COLOR_PRIMARY);
        doc.text(truncateText(doc, row.accountName, cols.descripcion.w - 2), cols.descripcion.x + 1, y + 4.8);

        doc.text(row.sumDebit > 0 ? formatCurrency(row.sumDebit) : '—', cols.sumDebe.x + cols.sumDebe.w - 1, y + 4.8, { align: 'right' });
        doc.text(row.sumCredit > 0 ? formatCurrency(row.sumCredit) : '—', cols.sumHaber.x + cols.sumHaber.w - 1, y + 4.8, { align: 'right' });
        doc.setTextColor(...(row.debitBalance > 0 ? COLOR_SUCCESS : COLOR_MUTED));
        doc.text(row.debitBalance > 0 ? formatCurrency(row.debitBalance) : '—', cols.salDeudor.x + cols.salDeudor.w - 1, y + 4.8, { align: 'right' });
        doc.setTextColor(...(row.creditBalance > 0 ? COLOR_ACCENT : COLOR_MUTED));
        doc.text(row.creditBalance > 0 ? formatCurrency(row.creditBalance) : '—', cols.salAcreedor.x + cols.salAcreedor.w - 1.5, y + 4.8, { align: 'right' });

        doc.setDrawColor(...COLOR_BORDER);
        doc.setLineWidth(0.15);
        doc.line(marginX, y + 6.8, pageWidth - marginX, y + 6.8);
        y += 6.8;
      }

      if (y > pageHeight - 22) {
        doc.addPage();
        y = 18;
      }

      doc.setFillColor(...COLOR_SURFACE);
      doc.rect(marginX, y + 1, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text('TOTALES BALANCE DE COMPROBACIÓN', marginX + 2, y + 5.8);
      doc.text(formatCurrency(tb.totalDebit), cols.sumDebe.x + cols.sumDebe.w - 1, y + 5.8, { align: 'right' });
      doc.text(formatCurrency(tb.totalCredit), cols.sumHaber.x + cols.sumHaber.w - 1, y + 5.8, { align: 'right' });
      doc.setTextColor(...COLOR_SUCCESS);
      doc.text(formatCurrency(tb.totalDebitBalance), cols.salDeudor.x + cols.salDeudor.w - 1, y + 5.8, { align: 'right' });
      doc.setTextColor(...COLOR_ACCENT);
      doc.text(formatCurrency(tb.totalCreditBalance), cols.salAcreedor.x + cols.salAcreedor.w - 1.5, y + 5.8, { align: 'right' });
    }
  } else {
    // MODO LIBRO MAYOR (grouped chronologically by account)
    const totalMovements = dataset.ledgerAccounts.reduce((s, a) => s + a.movements.length, 0);
    const totalDebe = dataset.trialBalance.totalDebit;
    const totalHaber = dataset.trialBalance.totalCredit;

    y = drawKpiRow(
      doc,
      [
        { label: 'Cuentas Incluidas', value: String(dataset.ledgerAccounts.length) },
        { label: 'Apuntes Contables', value: String(totalMovements) },
        { label: 'Sumas Debe', value: formatCurrency(totalDebe) },
        { label: 'Sumas Haber', value: formatCurrency(totalHaber) },
      ],
      y,
      marginX,
      contentWidth
    );

    const cols = {
      fecha: { x: marginX, w: 18 },
      asiento: { x: marginX + 18, w: 14 },
      doc: { x: marginX + 32, w: 26 },
      concepto: { x: marginX + 58, w: 54 },
      debe: { x: marginX + 112, w: 21 },
      haber: { x: marginX + 133, w: 21 },
      saldo: { x: marginX + 154, w: 20 },
      dh: { x: marginX + 174, w: 8 },
    };

    const drawMayorTableHeader = (currY: number): number => {
      doc.setFillColor(...COLOR_SURFACE);
      doc.rect(marginX, currY, contentWidth, 6.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.6);
      doc.setTextColor(...COLOR_SECONDARY);

      doc.text('FECHA', cols.fecha.x + 1.5, currY + 4.4);
      doc.text('ASIENTO', cols.asiento.x + 1, currY + 4.4);
      doc.text('DOCUMENTO', cols.doc.x + 1, currY + 4.4);
      doc.text('CONCEPTO', cols.concepto.x + 1, currY + 4.4);
      doc.text('DEBE', cols.debe.x + cols.debe.w - 1, currY + 4.4, { align: 'right' });
      doc.text('HABER', cols.haber.x + cols.haber.w - 1, currY + 4.4, { align: 'right' });
      doc.text('SALDO ACUM.', cols.saldo.x + cols.saldo.w - 1, currY + 4.4, { align: 'right' });
      doc.text('D/H', cols.dh.x + cols.dh.w / 2, currY + 4.4, { align: 'center' });

      return currY + 6.5;
    };

    if (dataset.ledgerAccounts.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.5);
      doc.setTextColor(...COLOR_MUTED);
      doc.text('No hay apuntes en el Libro Mayor para el periodo y cuentas seleccionados.', marginX + 2, y + 7);
    } else {
      for (const acc of dataset.ledgerAccounts) {
        // Ensure space for account banner + header + at least 1 row
        if (y > pageHeight - 36) {
          doc.addPage();
          y = 18;
        }

        // Account section banner
        doc.setFillColor(235, 244, 255);
        doc.roundedRect(marginX, y, contentWidth, 7, 1.2, 1.2, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(...COLOR_ACCENT);
        doc.text(
          truncateText(doc, `${acc.accountCode} · ${acc.accountName}`, contentWidth - 42),
          marginX + 2.5,
          y + 4.8
        );
        doc.setFontSize(7.2);
        doc.setTextColor(...COLOR_PRIMARY);
        doc.text(
          `Saldo: ${formatCurrency(acc.closingBalance)} (${acc.closingBalanceType})`,
          pageWidth - marginX - 2.5,
          y + 4.8,
          { align: 'right' }
        );
        y += 8;

        y = drawMayorTableHeader(y);

        for (const m of acc.movements) {
          if (y > pageHeight - 22) {
            doc.addPage();
            y = 18;
            y = drawMayorTableHeader(y);
          }

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.1);
          doc.setTextColor(...COLOR_SECONDARY);
          doc.text(formatDateES(m.date), cols.fecha.x + 1.5, y + 4.5);

          doc.setTextColor(...COLOR_ACCENT);
          doc.text(`#${m.entryNumber}`, cols.asiento.x + 1, y + 4.5);

          doc.setTextColor(...COLOR_PRIMARY);
          doc.text(truncateText(doc, m.documentNumber || '—', cols.doc.w - 2), cols.doc.x + 1, y + 4.5);
          doc.text(truncateText(doc, m.concept, cols.concepto.w - 2), cols.concepto.x + 1, y + 4.5);

          doc.text(m.debe > 0 ? formatCurrency(m.debe) : '—', cols.debe.x + cols.debe.w - 1, y + 4.5, { align: 'right' });
          doc.text(m.haber > 0 ? formatCurrency(m.haber) : '—', cols.haber.x + cols.haber.w - 1, y + 4.5, { align: 'right' });

          doc.setFont('helvetica', 'bold');
          doc.text(formatCurrency(m.runningBalance), cols.saldo.x + cols.saldo.w - 1, y + 4.5, { align: 'right' });
          doc.setTextColor(...(m.balanceType === 'D' ? COLOR_ACCENT : m.balanceType === 'H' ? COLOR_WARNING : COLOR_MUTED));
          doc.text(m.balanceType, cols.dh.x + cols.dh.w / 2, y + 4.5, { align: 'center' });

          doc.setDrawColor(...COLOR_BORDER);
          doc.setLineWidth(0.12);
          doc.line(marginX, y + 6.3, pageWidth - marginX, y + 6.3);
          y += 6.3;
        }

        // Account closing totals row
        if (y > pageHeight - 20) {
          doc.addPage();
          y = 18;
        }
        doc.setFillColor(...COLOR_SURFACE);
        doc.rect(marginX, y, contentWidth, 6.5, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(...COLOR_PRIMARY);
        doc.text(`Totales cuenta ${acc.accountCode}`, marginX + 2, y + 4.4);
        doc.text(formatCurrency(acc.totalDebit), cols.debe.x + cols.debe.w - 1, y + 4.4, { align: 'right' });
        doc.text(formatCurrency(acc.totalCredit), cols.haber.x + cols.haber.w - 1, y + 4.4, { align: 'right' });
        doc.setTextColor(...COLOR_ACCENT);
        doc.text(formatCurrency(acc.closingBalance), cols.saldo.x + cols.saldo.w - 1, y + 4.4, { align: 'right' });
        doc.text(acc.closingBalanceType, cols.dh.x + cols.dh.w / 2, y + 4.4, { align: 'center' });

        y += 10.5;
      }
    }
  }

  drawGlobalFooters(
    doc,
    dataset.mode === 'mayor' ? 'Extracto de Libro Mayor' : 'Balance de Sumas y Saldos',
    marginX
  );
  return doc;
}

export function downloadAccountingReportPdf(params: GenerateAccountingReportPdfParams) {
  const doc = generateAccountingReportPdf(params);
  const modeTag = params.mode === 'mayor' ? 'Libro_Mayor' : 'Sumas_y_Saldos';
  const rangeTag = [params.dateFrom, params.dateTo].filter(Boolean).join('_a_') || 'Completo';
  const fileName = sanitizeReportFileName(`Informe_Contabilidad_${modeTag}_${rangeTag}`);
  return triggerPdfDownload(doc, fileName);
}

// ============================================================================
// 4. UNIFIED CONTACT 360° DOSSIER PDF (CLIENTS & SUPPLIERS)
// ============================================================================

export interface GenerateContact360PdfParams {
  contact: Contact;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  organization?: ReportOrganizationInfo;
  year?: number;
}

export interface GenerateClientDossierPdfParams {
  client: Contact;
  issuedInvoices: IssuedInvoice[];
  receivedInvoices: ReceivedInvoice[];
  manualEntries?: ManualJournalEntry[];
  clients?: Contact[];
  suppliers?: Contact[];
  organization?: ReportOrganizationInfo;
}

export function generateContact360Pdf(params: GenerateContact360PdfParams): jsPDF {
  const summary = buildContact360Summary({
    contact: params.contact,
    issuedInvoices: params.issuedInvoices,
    receivedInvoices: params.receivedInvoices,
    manualEntries: params.manualEntries || [],
    year: params.year,
  });

  const isClient = params.contact.kind === 'cliente';
  const doc = installWinAnsiTextSanitizer(new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }));
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182 mm

  const contactMeta = [
    isClient ? 'Tipo: Cliente' : 'Tipo: Proveedor',
    params.contact.nif ? `NIF/CIF: ${params.contact.nif}` : null,
    `Subcuenta PGC: ${summary.accountCode}`,
    params.contact.email || null,
    params.contact.phone || null,
  ]
    .filter(Boolean)
    .join('  ·  ');

  let y = drawExecutiveHeader(doc, {
    title: `FICHA 360º · ${params.contact.name}`,
    subtitle: contactMeta || 'Resumen ejecutivo financiero, documentos y extracto contable',
    organization: params.organization,
    marginX,
    pageWidth,
  });

  y = drawKpiRow(
    doc,
    [
      { label: 'Saldo Inicial (Apertura)', value: formatCurrency(summary.openingBalance) },
      {
        label: isClient ? 'Total Facturado' : 'Total Compras / Gastos',
        value: formatCurrency(summary.totalBilledOrPurchased),
      },
      {
        label: isClient ? 'Total Cobrado' : 'Total Pagado',
        value: formatCurrency(summary.totalSettled),
        accent: COLOR_SUCCESS,
      },
      {
        label: 'Saldo Vivo Pendiente',
        value: formatCurrency(summary.pendingBalance),
        accent: Math.abs(summary.pendingBalance) > 0.005 ? COLOR_WARNING : COLOR_SUCCESS,
      },
    ],
    y,
    marginX,
    contentWidth
  );

  // Section 1: Native Invoices / Received Expenses
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(
    isClient ? '1. Facturas Emitidas Asociadas' : '1. Facturas Recibidas y Gastos Asociados',
    marginX,
    y + 2
  );
  y += 5;

  const docCols = {
    numero: { x: marginX, w: 34 },
    fecha: { x: marginX + 34, w: 22 },
    tipo: { x: marginX + 56, w: 28 },
    estado: { x: marginX + 84, w: 24 },
    base: { x: marginX + 108, w: 36 },
    total: { x: marginX + 144, w: 38 },
  };

  const drawDocHeader = (currY: number): number => {
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, currY, contentWidth, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text('Nº DOCUMENTO', docCols.numero.x + 1.5, currY + 4.4);
    doc.text('FECHA', docCols.fecha.x + 1, currY + 4.4);
    doc.text(isClient ? 'TIPO' : 'CONCEPTO', docCols.tipo.x + 1, currY + 4.4);
    doc.text('ESTADO', docCols.estado.x + 1, currY + 4.4);
    doc.text('BASE IMPONIBLE', docCols.base.x + docCols.base.w - 1, currY + 4.4, { align: 'right' });
    doc.text('TOTAL', docCols.total.x + docCols.total.w - 1.5, currY + 4.4, { align: 'right' });
    return currY + 6.5;
  };

  y = drawDocHeader(y);

  const nativeRows = isClient
    ? summary.invoices.map((inv) => {
        const totals = getIssuedInvoiceTotals(inv);
        return {
          number: inv.number,
          date: inv.issueDate,
          typeOrConcept:
            inv.documentType === 'rectificativa'
              ? 'Rectificativa'
              : inv.documentType === 'proforma'
              ? 'Proforma'
              : inv.documentType === 'albaran'
              ? 'Albarán'
              : 'Factura',
          status: inv.status,
          base: totals.baseImponible,
          total: totals.total,
        };
      })
    : summary.expenses.map((exp) => {
        const totals = getReceivedInvoiceTotals(exp);
        return {
          number: exp.number,
          date: exp.issueDate,
          typeOrConcept: exp.concept || exp.pgcAccountName || 'Gasto',
          status: exp.status,
          base: totals.baseImponible,
          total: totals.total,
        };
      });

  if (nativeRows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      isClient
        ? 'No hay facturas emitidas nativas asociadas (los apuntes contables figuran en la sección 2).'
        : 'No hay gastos nativos asociados (los apuntes contables figuran en la sección 2).',
      marginX + 2,
      y + 6
    );
    y += 11;
  } else {
    for (const row of nativeRows) {
      if (y > pageHeight - 24) {
        doc.addPage();
        y = 18;
        y = drawDocHeader(y);
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.4);
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(truncateText(doc, row.number, docCols.numero.w - 2), docCols.numero.x + 1.5, y + 4.6);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(formatDateES(row.date), docCols.fecha.x + 1, y + 4.6);
      doc.text(truncateText(doc, row.typeOrConcept, docCols.tipo.w - 2), docCols.tipo.x + 1, y + 4.6);
      doc.text(truncateText(doc, row.status, docCols.estado.w - 2), docCols.estado.x + 1, y + 4.6);

      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(formatCurrency(row.base), docCols.base.x + docCols.base.w - 1, y + 4.6, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.text(formatCurrency(row.total), docCols.total.x + docCols.total.w - 1.5, y + 4.6, { align: 'right' });

      doc.setDrawColor(...COLOR_BORDER);
      doc.setLineWidth(0.12);
      doc.line(marginX, y + 6.4, pageWidth - marginX, y + 6.4);
      y += 6.4;
    }
    y += 5;
  }

  // Section 2: Unified 360° Chronological Accounting Extract
  if (y > pageHeight - 40) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(`2. Cronología Contable Unificada (Libro Mayor · Cuenta ${summary.accountCode})`, marginX, y + 2);
  y += 5;

  const ledCols = {
    fecha: { x: marginX, w: 18 },
    origen: { x: marginX + 18, w: 22 },
    doc: { x: marginX + 40, w: 24 },
    concepto: { x: marginX + 64, w: 48 },
    debe: { x: marginX + 112, w: 21 },
    haber: { x: marginX + 133, w: 21 },
    saldo: { x: marginX + 154, w: 20 },
    dh: { x: marginX + 174, w: 8 },
  };

  const drawLedHeader = (currY: number): number => {
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, currY, contentWidth, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text('FECHA', ledCols.fecha.x + 1.5, currY + 4.4);
    doc.text('ORIGEN', ledCols.origen.x + 1, currY + 4.4);
    doc.text('DOCUMENTO', ledCols.doc.x + 1, currY + 4.4);
    doc.text('CONCEPTO', ledCols.concepto.x + 1, currY + 4.4);
    doc.text('DEBE', ledCols.debe.x + ledCols.debe.w - 1, currY + 4.4, { align: 'right' });
    doc.text('HABER', ledCols.haber.x + ledCols.haber.w - 1, currY + 4.4, { align: 'right' });
    doc.text('SALDO', ledCols.saldo.x + ledCols.saldo.w - 1, currY + 4.4, { align: 'right' });
    doc.text('D/H', ledCols.dh.x + ledCols.dh.w / 2, currY + 4.4, { align: 'center' });
    return currY + 6.5;
  };

  y = drawLedHeader(y);

  if (summary.timeline.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text('No hay movimientos contables registrados para este contacto.', marginX + 2, y + 6);
  } else {
    for (const item of summary.timeline) {
      if (y > pageHeight - 24) {
        doc.addPage();
        y = 18;
        y = drawLedHeader(y);
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(formatDateES(item.date), ledCols.fecha.x + 1.5, y + 4.5);
      doc.setTextColor(...COLOR_ACCENT);
      doc.text(truncateText(doc, item.sourceLabel, ledCols.origen.w - 2), ledCols.origen.x + 1, y + 4.5);
      doc.setTextColor(...COLOR_PRIMARY);
      doc.text(truncateText(doc, item.documentNumber || '—', ledCols.doc.w - 2), ledCols.doc.x + 1, y + 4.5);
      doc.text(truncateText(doc, item.concept, ledCols.concepto.w - 2), ledCols.concepto.x + 1, y + 4.5);
      doc.text(item.debit > 0 ? formatCurrency(item.debit) : '—', ledCols.debe.x + ledCols.debe.w - 1, y + 4.5, { align: 'right' });
      doc.text(item.credit > 0 ? formatCurrency(item.credit) : '—', ledCols.haber.x + ledCols.haber.w - 1, y + 4.5, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.text(formatCurrency(item.runningBalance), ledCols.saldo.x + ledCols.saldo.w - 1, y + 4.5, { align: 'right' });
      doc.text(item.balanceType, ledCols.dh.x + ledCols.dh.w / 2, y + 4.5, { align: 'center' });

      doc.setDrawColor(...COLOR_BORDER);
      doc.setLineWidth(0.12);
      doc.line(marginX, y + 6.3, pageWidth - marginX, y + 6.3);
      y += 6.3;
    }

    if (y > pageHeight - 20) {
      doc.addPage();
      y = 18;
    }
    doc.setFillColor(...COLOR_SURFACE);
    doc.rect(marginX, y, contentWidth, 6.8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(`Saldo Final Cuenta ${summary.accountCode}`, marginX + 2, y + 4.6);
    doc.text(formatCurrency(summary.ledgerTotalDebit), ledCols.debe.x + ledCols.debe.w - 1, y + 4.6, { align: 'right' });
    doc.text(formatCurrency(summary.ledgerTotalCredit), ledCols.haber.x + ledCols.haber.w - 1, y + 4.6, { align: 'right' });
    doc.setTextColor(...COLOR_ACCENT);
    doc.text(formatCurrency(summary.ledgerClosingBalance), ledCols.saldo.x + ledCols.saldo.w - 1, y + 4.6, { align: 'right' });
    doc.text(summary.ledgerClosingBalanceType, ledCols.dh.x + ledCols.dh.w / 2, y + 4.6, { align: 'center' });
  }

  drawGlobalFooters(doc, `Ficha 360º · ${params.contact.name}`, marginX);
  return doc;
}

export function downloadContact360Pdf(params: GenerateContact360PdfParams) {
  const doc = generateContact360Pdf(params);
  const prefix = params.contact.kind === 'cliente' ? 'Ficha_Cliente' : 'Ficha_Proveedor';
  const fileName = sanitizeReportFileName(`${prefix}_${params.contact.name}`);
  return triggerPdfDownload(doc, fileName);
}

export function generateClientDossierPdf(params: GenerateClientDossierPdfParams): jsPDF {
  return generateContact360Pdf({
    contact: params.client,
    issuedInvoices: params.issuedInvoices,
    receivedInvoices: params.receivedInvoices,
    manualEntries: params.manualEntries,
    organization: params.organization,
  });
}

export function downloadClientDossierPdf(params: GenerateClientDossierPdfParams) {
  const doc = generateClientDossierPdf(params);
  const fileName = sanitizeReportFileName(`Ficha_Cliente_${params.client.name}`);
  return triggerPdfDownload(doc, fileName);
}
