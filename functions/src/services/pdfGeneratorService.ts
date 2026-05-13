import {
  PDFDocument,
  PDFPage,
  rgb,
  StandardFonts,
  appendBezierCurve,
  closePath,
  fill,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  setFillingRgbColor,
} from 'pdf-lib';
import { CollectionReportData } from './reportService';
import { TransactionFeeType } from '../models/TransactionFee';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import * as fs from 'fs';
import * as nodePath from 'path';

dayjs.extend(utc);
dayjs.extend(timezone);

const DEFAULT_TZ = process.env.DEFAULT_TZ || 'America/Mazatlan';

// ─── Brand colors (from design_system.dart) ──────────────────────────────────
const EWA_PRIMARY = rgb(0.310, 0.561, 0.231);  // #4F8F3B
const EWA_LIME    = rgb(0.706, 0.804, 0.439);  // #B4CD70
const EWA_DEEP    = rgb(0.082, 0.208, 0.133);  // #153522
const EWA_SURFACE = rgb(0.965, 0.980, 0.945);  // #F6FAF1
const EWA_WHITE   = rgb(1, 1, 1);
const EWA_GRAY    = rgb(0.4, 0.4, 0.4);
const EWA_DARK    = rgb(0.1, 0.1, 0.1);

// ─── Layout constants ─────────────────────────────────────────────────────────
const PAGE_W        = 612;
const PAGE_H        = 792;
const HEADER_H      = 62;                      // branded bar at top
const FOOTER_H      = 80;                      // mountain area at bottom
const CONTENT_TOP   = PAGE_H - HEADER_H - 12; // 718 — first usable y
const CONTENT_BOT   = FOOTER_H + 12;          // 92  — bottom margin
const MARGIN        = 40;
const TABLE_W       = 532;                     // PAGE_W - 2*MARGIN

/**
 * Genera un PDF con el reporte de cobranza
 * @param reportData Datos del reporte
 * @returns Buffer del PDF generado
 */
export async function generateCollectionReportPDF(reportData: CollectionReportData): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont    = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // Embed brand logo
  const logoPath  = nodePath.join(__dirname, '../../assets/logo.png');
  const logoBytes = fs.readFileSync(logoPath);
  const logoImage = await pdfDoc.embedPng(logoBytes);

  const startDate    = dayjs(reportData.period.startDate).tz(DEFAULT_TZ);
  const endDate      = dayjs(reportData.period.endDate).tz(DEFAULT_TZ);
  const cutoffDate   = dayjs(reportData.period.cutoffDate).tz(DEFAULT_TZ);
  const generatedDate = dayjs(reportData.generatedAt).tz(DEFAULT_TZ);

  const periodText  = `${startDate.format('D')} - ${endDate.format('D MMMM YYYY')}`;
  const feeTypeText = reportData.company.transactionFeeType === TransactionFeeType.FIXED_AMOUNT
    ? 'Tarifa Fija'
    : '% de Transaccion';

  // ─── PAGE 1: period info + employee table ─────────────────────────────────
  let page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  drawBrandedHeader(page, logoImage, reportData.company.name, regularFont, boldFont);
  drawMountainFooter(page);

  let yPos = CONTENT_TOP;

  // Section: period info
  drawSectionTitle(page, 'Informacion del Periodo', yPos, boldFont);
  yPos -= 22;

  const infoItems = [
    `Periodo:            ${periodText}`,
    `Fecha de Corte:     ${cutoffDate.format('D MMMM YYYY')}`,
    `Generado:           ${generatedDate.format('D MMMM YYYY HH:mm')}`,
    `Tipo de Fee:        ${feeTypeText}`,
  ];
  for (const item of infoItems) {
    page.drawText(item, { x: MARGIN, y: yPos, size: 10, font: regularFont, color: EWA_GRAY });
    yPos -= 16;
  }
  yPos -= 14;

  // Section: employee table
  drawSectionTitle(page, 'Detalle por Empleado', yPos, boldFont);
  yPos -= 22;

  if (reportData.employees.length === 0) {
    page.drawText('No hay empleados con transacciones en este periodo.', {
      x: MARGIN, y: yPos, size: 10, font: regularFont, color: EWA_GRAY,
    });
  } else {
    const result = drawEmployeeTable(
      pdfDoc, page, reportData.employees, yPos,
      regularFont, boldFont, logoImage, reportData.company.name,
    );
    page = result.currentPage;
  }

  // ─── SUMMARY PAGE ────────────────────────────────────────────────────────
  page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  drawBrandedHeader(page, logoImage, reportData.company.name, regularFont, boldFont);
  drawMountainFooter(page);

  yPos = CONTENT_TOP;

  drawSectionTitle(page, 'Resumen Financiero', yPos, boldFont);
  yPos -= 25;

  page.drawText(`Total Empleados que Solicitaron: ${reportData.summary.totalEmployees}`, {
    x: MARGIN, y: yPos, size: 10, font: regularFont, color: EWA_GRAY,
  });
  yPos -= 20;

  page.drawText('Total Transacciones del Periodo por Estado:', {
    x: MARGIN, y: yPos, size: 10, font: regularFont, color: EWA_GRAY,
  });
  yPos -= 16;

  const statusItems = [
    `  • Solicitadas:           ${reportData.summary.transactionsByStatus.REQUEST}`,
    `  • Desembolsadas:         ${reportData.summary.transactionsByStatus.DISBURSED}`,
    `  • Canceladas:            ${reportData.summary.transactionsByStatus.CANCELED}`,
    `  • Rechazadas (sistema):  ${reportData.summary.transactionsByStatus.REJECTED_BY_SYSTEM}`,
    `  • Rechazadas (admin):    ${reportData.summary.transactionsByStatus.REJECTED_BY_ADMIN}`,
  ];
  for (const item of statusItems) {
    page.drawText(item, { x: MARGIN, y: yPos, size: 10, font: regularFont, color: EWA_GRAY });
    yPos -= 16;
  }
  yPos -= 16;

  // Divider
  page.drawLine({
    start: { x: MARGIN, y: yPos + 8 },
    end:   { x: MARGIN + TABLE_W, y: yPos + 8 },
    thickness: 0.75,
    color: EWA_LIME,
  });
  yPos -= 4;

  // Single unified total
  const totalACobrar = reportData.summary.totalDisbursedAmount + reportData.summary.totalFeesToCollect;
  page.drawText('Monto Total a Cobrar:', {
    x: MARGIN, y: yPos, size: 13, font: boldFont, color: EWA_DARK,
  });
  page.drawText(`$${formatCurrency(totalACobrar)} MXN`, {
    x: MARGIN + 200, y: yPos, size: 15, font: boldFont, color: EWA_PRIMARY,
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

// ─── Branded header bar ───────────────────────────────────────────────────────

function drawBrandedHeader(
  page: PDFPage,
  logoImage: Awaited<ReturnType<PDFDocument['embedPng']>>,
  companyName: string,
  regularFont: any,
  boldFont: any,
): void {
  // Green background bar
  page.drawRectangle({
    x: 0, y: PAGE_H - HEADER_H,
    width: PAGE_W, height: HEADER_H,
    color: EWA_PRIMARY,
  });

  // Logo (scaled to fit 44×44, preserved aspect ratio)
  const logoDims = logoImage.scaleToFit(44, 44);
  page.drawImage(logoImage, {
    x: 14,
    y: PAGE_H - HEADER_H + (HEADER_H - logoDims.height) / 2,
    width: logoDims.width,
    height: logoDims.height,
  });

  // Title
  page.drawText('Reporte de Cobranza', {
    x: 68, y: PAGE_H - HEADER_H + 38,
    size: 16, font: boldFont, color: EWA_WHITE,
  });

  // Company name
  page.drawText(truncateText(companyName, 55), {
    x: 68, y: PAGE_H - HEADER_H + 18,
    size: 11, font: regularFont, color: EWA_LIME,
  });
}

// ─── Section title helper ─────────────────────────────────────────────────────

function drawSectionTitle(page: PDFPage, text: string, y: number, boldFont: any): void {
  page.drawText(text, {
    x: MARGIN, y,
    size: 12, font: boldFont, color: EWA_PRIMARY,
  });
}

// ─── Mountain footer (all pages) ─────────────────────────────────────────────
//
// Replicates the 3-layer MountainBackgroundPainter from the Flutter app.
// The flutter painter uses y↓ (0=top, h=bottom). Here we remap the y-ratios
// (range 0.75–1.0) to PDF y↑ coordinates covering the full FOOTER_H area:
//
//   pdf_y = FOOTER_H * (1.0 - ratio) / 0.25
//
// This makes the tallest peak (ratio=0.75) reach the top of the footer (FOOTER_H)
// and the base (ratio=1.0) sit at y=0 (page bottom).

function drawMountainFooter(page: PDFPage): void {
  const w = PAGE_W;
  const remap = (r: number) => FOOTER_H * (1.0 - r) / 0.25;

  // Layer 1 — Back — EWA_LIME (#B4CD70)
  drawMountainLayer(page, [EWA_LIME.red, EWA_LIME.green, EWA_LIME.blue], [
    { x: 0,        y: remap(0.90) },
    { x: w * 0.18, y: remap(0.75) },
    { x: w * 0.38, y: remap(0.82) },
    { x: w * 0.58, y: remap(0.77) },
    { x: w * 0.78, y: remap(0.83) },
    { x: w,        y: remap(0.89) },
  ]);

  // Layer 2 — Mid — EWA_PRIMARY (#4F8F3B)
  drawMountainLayer(page, [EWA_PRIMARY.red, EWA_PRIMARY.green, EWA_PRIMARY.blue], [
    { x: 0,        y: remap(0.94) },
    { x: w * 0.15, y: remap(0.82) },
    { x: w * 0.35, y: remap(0.88) },
    { x: w * 0.55, y: remap(0.84) },
    { x: w * 0.75, y: remap(0.88) },
    { x: w,        y: remap(0.93) },
  ]);

  // Layer 3 — Front — EWA_DEEP (#153522)
  drawMountainLayer(page, [EWA_DEEP.red, EWA_DEEP.green, EWA_DEEP.blue], [
    { x: 0,        y: remap(0.98) },
    { x: w * 0.20, y: remap(0.90) },
    { x: w * 0.42, y: remap(0.94) },
    { x: w * 0.62, y: remap(0.91) },
    { x: w * 0.82, y: remap(0.94) },
    { x: w,        y: remap(0.97) },
  ]);
}

/**
 * Draws one filled mountain silhouette using the same quadratic-bezier
 * approach as MountainBackgroundPainter, converted to cubic beziers for PDF.
 *
 * Quad→Cubic conversion for Q(P0, CP, P1):
 *   C1 = P0 + 2/3*(CP − P0)
 *   C2 = P1 + 2/3*(CP − P1)
 */
function drawMountainLayer(
  page: PDFPage,
  [r, g, b]: [number, number, number],
  pts: Array<{ x: number; y: number }>,
): void {
  const ops: any[] = [
    setFillingRgbColor(r, g, b),
    pushGraphicsState(),
    // Start at bottom-left of page, rise to the first edge point
    moveTo(0, 0),
    lineTo(pts[0].x, pts[0].y),
  ];

  let curX = pts[0].x;
  let curY = pts[0].y;

  for (let i = 1; i < pts.length; i++) {
    const cp = pts[i - 1]; // quadratic control point

    // Flutter uses midpoint as the bezier end (except last segment → last point)
    const isLast = i === pts.length - 1;
    const endX = isLast ? pts[i].x : (pts[i - 1].x + pts[i].x) / 2;
    const endY = isLast ? pts[i].y : (pts[i - 1].y + pts[i].y) / 2;

    // Convert quadratic to cubic control points
    const c1x = curX + (2 / 3) * (cp.x - curX);
    const c1y = curY + (2 / 3) * (cp.y - curY);
    const c2x = endX + (2 / 3) * (cp.x - endX);
    const c2y = endY + (2 / 3) * (cp.y - endY);

    ops.push(appendBezierCurve(c1x, c1y, c2x, c2y, endX, endY));
    curX = endX;
    curY = endY;
  }

  // Close filled shape down to page bottom-right and back to origin
  ops.push(lineTo(PAGE_W, 0));
  ops.push(closePath());
  ops.push(fill());
  ops.push(popGraphicsState());

  page.pushOperators(...ops);
}

// ─── Employee table ───────────────────────────────────────────────────────────

function drawEmployeeTable(
  pdfDoc: PDFDocument,
  currentPage: PDFPage,
  employees: any[],
  startY: number,
  regularFont: any,
  boldFont: any,
  logoImage: Awaited<ReturnType<PDFDocument['embedPng']>>,
  companyName: string,
): { currentPage: PDFPage } {
  let yPos = startY;
  let page = currentPage;

  const ROW_H = 28;
  const HDR_H = 22;

  // 4-column layout (TABLE_W = 532)
  const cols = {
    rfc:    { x: MARGIN },
    nombre: { x: MARGIN + 95 },
    txs:    { x: MARGIN + 265 },
    monto:  { x: MARGIN + 380 },
  };

  const drawHeader = (p: PDFPage, y: number): number => {
    p.drawRectangle({
      x: MARGIN, y: y - HDR_H,
      width: TABLE_W, height: HDR_H,
      color: EWA_PRIMARY,
    });
    const headers: Array<[string, number]> = [
      ['RFC',             cols.rfc.x],
      ['Nombre Completo', cols.nombre.x],
      ['Transacciones',   cols.txs.x],
      ['Monto Total',     cols.monto.x + 18],
    ];
    for (const [label, x] of headers) {
      p.drawText(label, { x, y: y - 15, size: 9, font: boldFont, color: EWA_WHITE });
    }
    return y - HDR_H - 4;
  };

  yPos = drawHeader(page, yPos);

  for (let i = 0; i < employees.length; i++) {
    if (yPos - ROW_H < CONTENT_BOT) {
      page = pdfDoc.addPage([PAGE_W, PAGE_H]);
      drawBrandedHeader(page, logoImage, companyName, regularFont, boldFont);
      drawMountainFooter(page);
      yPos = CONTENT_TOP;
      yPos = drawHeader(page, yPos);
    }

    const emp = employees[i];
    const totalMonto = emp.totalDisbursedAmount + emp.totalFees;

    // Alternating row background
    if (i % 2 === 0) {
      page.drawRectangle({
        x: MARGIN, y: yPos - ROW_H,
        width: TABLE_W, height: ROW_H,
        color: EWA_SURFACE,
      });
    }

    page.drawText(truncateText(emp.rfc || 'N/A', 13), {
      x: cols.rfc.x, y: yPos - 18, size: 8, font: regularFont, color: EWA_GRAY,
    });
    page.drawText(truncateText(emp.nombreCompleto, 24), {
      x: cols.nombre.x, y: yPos - 18, size: 8, font: regularFont, color: EWA_GRAY,
    });
    page.drawText(
      `R:${emp.transactionsByStatus.REQUEST}  D:${emp.transactionsByStatus.DISBURSED}`,
      { x: cols.txs.x, y: yPos - 18, size: 8, font: regularFont, color: EWA_GRAY },
    );
    page.drawText(`$${formatCurrency(totalMonto)}`, {
      x: cols.monto.x + 18, y: yPos - 18, size: 8, font: boldFont, color: EWA_DARK,
    });

    yPos -= ROW_H;
  }

  return { currentPage: page };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength - 3) + '...';
}

function formatCurrency(amount: number): string {
  return amount.toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
