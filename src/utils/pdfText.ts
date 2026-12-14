import type { jsPDF } from 'jspdf';
import { formatCurrency } from './finance';

/**
 * Sanitizes text for jsPDF built-in Type-1 Helvetica (WinAnsiEncoding) so that:
 * - Decomposed accents (NFD) are composed to canonical NFC WinAnsi code points (á, é, í, ó, ú, ñ, Á, É, Í, Ó, Ú, Ñ, ü, Ü).
 * - Non-breaking / narrow spaces (\u00A0, \u202F from Intl.NumberFormat) become standard ASCII spaces.
 * - Typographic characters outside WinAnsi (arrows, smart dashes/quotes, etc.) are safely mapped so jsPDF
 *   NEVER triggers its broken UTF-16BE fallback on built-in fonts.
 * - Preserves Euro (€ U+20AC -> 0x80), Spanish tildes, ñ, º, ª, ¿, ¡, and · cleanly.
 */
export function sanitizePdfText(value: unknown): string {
  if (value == null) return '';
  let str = String(value).normalize('NFC');

  // Replace non-breaking & narrow spaces with standard space
  str = str
    .replace(/[\u00A0\u202F\u2007\u2009\u200B]/g, ' ')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2212/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2022/g, '·');

  // Filter any remaining character > 0xFF except Euro (€, U+20AC, which WinAnsi encodes as 0x80)
  let safe = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0xff || code === 0x20ac) {
      safe += str[i];
    } else {
      safe += ' ';
    }
  }
  return safe;
}

/**
 * Formats EUR currency in Spanish format (e.g. "1.234,56 €") using WinAnsi-safe space + Euro glyph.
 */
export function formatPdfCurrency(amount: number): string {
  return sanitizePdfText(formatCurrency(amount));
}

/**
 * Wraps doc.text and doc.splitTextToSize on a jsPDF instance so every string written to the PDF
 * is guaranteed to be WinAnsi-safe NFC Spanish UTF-8 with zero garbled UTF-16BE glyphs.
 */
export function installWinAnsiTextSanitizer(doc: jsPDF): jsPDF {
  const originalText = doc.text.bind(doc);
  const originalSplit = doc.splitTextToSize.bind(doc);

  (doc as any).text = (text: string | string[], x: number, y: number, options?: any, transform?: any) => {
    const sanitized = Array.isArray(text)
      ? text.map((line) => sanitizePdfText(line))
      : sanitizePdfText(text);
    return originalText(sanitized as any, x, y, options, transform);
  };

  (doc as any).splitTextToSize = (text: string, maxlen: number, options?: any) => {
    return originalSplit(sanitizePdfText(text), maxlen, options);
  };

  return doc;
}
