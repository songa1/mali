import { jsPDF } from 'jspdf';
import { formatMoney, truncateTo2Decimals, type MonthlyCategoryTrendPoint, type SpendingCategoryKey } from '@shared/finance';
import type { CurrencyCode } from '@shared/schemas';

export interface PdfCategoryRow {
  key: SpendingCategoryKey;
  label: string;
  color: string;
  planned: number;
  actual: number;
  sharePct: number;
}

export interface PdfIncomeStreamRow {
  name: string;
  planned: number;
  actual: number;
  shortfall: number;
}

export interface PdfWalletRow {
  name: string;
  typeLabel: string;
  currency: CurrencyCode;
  nativeBalance: number;
  convertedBalance: number;
}

export interface PdfSavingsGoalRow {
  title: string;
  businessName?: string;
  saved: number;
  target: number;
  pct: number;
  completed: boolean;
}

export interface PdfBusinessRow {
  name: string;
  invested: number;
  profitTaken: number;
  netPosition: number;
  inProfit: boolean;
}

export interface PdfLedgerRow {
  date: string;
  description: string;
  wallet: string;
  typeLabel: string;
  amount: number;
  isPositive: boolean;
  isNeutral?: boolean;
  nativeLabel?: string;
}

export interface MaliPdfStatementInput {
  userName: string;
  scope: 'month' | 'year';
  periodLabel: string;
  periodSlug: string;
  currency: CurrencyCode;
  generatedDate: string;
  fxNote?: string;
  headlines: {
    earned: number;
    spent: number;
    net: number;
    charges: number;
    deltaEarned: number;
    deltaSpent: number;
    deltaNet: number;
    chargesCount: number;
    chargesPctOfSpent: number;
  };
  incomeExtras: {
    bonusTotal: number;
    salaryCollectedTotal: number;
    carriedIn: number;
    carriedOut: number;
  };
  incomeStreams: PdfIncomeStreamRow[];
  categories: PdfCategoryRow[];
  totalSpent: number;
  monthlyTrends: {
    points: MonthlyCategoryTrendPoint[];
    activeCategories: SpendingCategoryKey[];
    categoryLabels: Record<SpendingCategoryKey, string>;
    categoryColors: Record<SpendingCategoryKey, string>;
    grandTotal: number;
  };
  wallets: PdfWalletRow[];
  debtSummary: {
    iOwe: number;
    theyOwe: number;
    unpaidSalary: number;
    paid: number;
  };
  savingsGoals: PdfSavingsGoalRow[];
  periodSavedSpent: number;
  businesses: PdfBusinessRow[];
  ledgerRows: PdfLedgerRow[];
  totalLedgerCount: number;
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_Y = PAGE_H - 34;
const MAX_CONTENT_Y = FOOTER_Y - 18;

const RGB = {
  emerald: [13, 122, 95] as const,
  emeraldSoft: [236, 253, 245] as const,
  emeraldText: [5, 150, 105] as const,
  ink: [15, 23, 42] as const,
  slate: [71, 85, 105] as const,
  muted: [100, 116, 139] as const,
  border: [226, 232, 240] as const,
  zebra: [248, 250, 252] as const,
  headerBg: [241, 245, 249] as const,
  white: [255, 255, 255] as const,
  crimson: [220, 38, 38] as const,
  crimsonSoft: [254, 242, 242] as const,
  amber: [217, 119, 6] as const,
  amberSoft: [255, 251, 235] as const,
};

function pdfSafeText(raw: string): string {
  return raw
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/≈/g, '~')
    .replace(/−/g, '-')
    .replace(/[—–]/g, '-')
    .replace(/[·•]/g, '|')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/€/g, 'EUR ')
    .replace(/[^\x20-\x7E£¥]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfMoney(amount: number, currency: CurrencyCode, options?: { signed?: boolean; compact?: boolean }): string {
  return pdfSafeText(formatMoney(amount, currency, { withSymbol: true, ...options }));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [100, 116, 139];
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return [100, 116, 139];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function fitText(doc: jsPDF, text: string, maxWidth: number): string {
  const safe = pdfSafeText(text);
  if (!safe) return '';
  if (doc.getTextWidth(safe) <= maxWidth) return safe;
  let clipped = safe;
  while (clipped.length > 1 && doc.getTextWidth(`${clipped}...`) > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}...`;
}

export function generateMaliPdfStatement(input: MaliPdfStatementInput): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  let y = 0;

  const setFill = (c: readonly [number, number, number]) => doc.setFillColor(c[0], c[1], c[2]);
  const setDraw = (c: readonly [number, number, number]) => doc.setDrawColor(c[0], c[1], c[2]);
  const setText = (c: readonly [number, number, number]) => doc.setTextColor(c[0], c[1], c[2]);

  const startNewPage = () => {
    doc.addPage();
    y = 54;
  };

  const ensureSpace = (needed: number) => {
    if (y + needed > MAX_CONTENT_Y) {
      startNewPage();
      return true;
    }
    return false;
  };

  const drawSectionHeading = (title: string, subtitle?: string) => {
    ensureSpace(44);
    setText(RGB.ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.text(pdfSafeText(title), MARGIN, y);

    if (subtitle) {
      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(pdfSafeText(subtitle), MARGIN + CONTENT_W, y, { align: 'right' });
    }
    y += 7;
    setDraw(RGB.border);
    doc.setLineWidth(0.75);
    doc.line(MARGIN, y, MARGIN + CONTENT_W, y);
    y += 12;
  };

  // ===== COVER HEADER =====
  setFill(RGB.emerald);
  doc.rect(0, 0, PAGE_W, 8, 'F');

  setFill(RGB.zebra);
  doc.rect(0, 8, PAGE_W, 92, 'F');

  setDraw(RGB.border);
  doc.setLineWidth(0.75);
  doc.line(0, 100, PAGE_W, 100);

  setText(RGB.emerald);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('MALI PERSONAL & BUSINESS LEDGER', MARGIN, 30);

  setText(RGB.ink);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.text('Financial Statement', MARGIN, 52);

  setText(RGB.slate);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  const subParts = [
    input.scope === 'month' ? `Monthly Statement | ${input.periodLabel}` : `Annual Statement | ${input.periodLabel}`,
    input.fxNote,
  ].filter(Boolean);
  doc.text(fitText(doc, subParts.join('  |  '), 330), MARGIN, 70);

  // Right metadata block
  const metaRightX = PAGE_W - MARGIN;
  setText(RGB.muted);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('PREPARED FOR', metaRightX, 31, { align: 'right' });
  setText(RGB.ink);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(fitText(doc, input.userName || 'Mali User', 170), metaRightX, 45, { align: 'right' });
  setText(RGB.slate);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(pdfSafeText(`Reporting Currency: ${input.currency}`), metaRightX, 60, { align: 'right' });
  doc.text(pdfSafeText(`Generated: ${input.generatedDate}`), metaRightX, 73, { align: 'right' });

  y = 120;

  // ===== EXECUTIVE KPI CARDS =====
  const kpis = [
    {
      label: 'Earned',
      value: pdfMoney(input.headlines.earned, input.currency),
      sub: `${input.headlines.deltaEarned >= 0 ? '+' : ''}${pdfMoney(input.headlines.deltaEarned, input.currency, { compact: true })} vs prev`,
      accent: RGB.emeraldText,
      subColor: input.headlines.deltaEarned >= 0 ? RGB.emeraldText : RGB.crimson,
    },
    {
      label: 'Spent',
      value: pdfMoney(input.headlines.spent, input.currency),
      sub: `${input.headlines.deltaSpent >= 0 ? '+' : ''}${pdfMoney(input.headlines.deltaSpent, input.currency, { compact: true })} vs prev`,
      accent: RGB.crimson,
      subColor: input.headlines.deltaSpent <= 0 ? RGB.emeraldText : RGB.crimson,
    },
    {
      label: 'Net Cash Flow',
      value: pdfMoney(input.headlines.net, input.currency, { signed: true }),
      sub: `${input.headlines.deltaNet >= 0 ? '+' : ''}${pdfMoney(input.headlines.deltaNet, input.currency, { compact: true })} vs prev`,
      accent: input.headlines.net >= 0 ? RGB.emerald : RGB.crimson,
      subColor: input.headlines.deltaNet >= 0 ? RGB.emeraldText : RGB.crimson,
    },
    {
      label: 'Item Charges',
      value: pdfMoney(input.headlines.charges, input.currency),
      sub:
        input.headlines.chargesCount > 0
          ? `${input.headlines.chargesCount} fee entries (${input.headlines.chargesPctOfSpent}%)`
          : 'No fee entries',
      accent: RGB.amber,
      subColor: RGB.muted,
    },
  ];

  const cardGap = 10;
  const cardW = (CONTENT_W - cardGap * 3) / 4;
  const cardH = 64;

  kpis.forEach((k, idx) => {
    const cx = MARGIN + idx * (cardW + cardGap);
    setFill(RGB.white);
    setDraw(RGB.border);
    doc.setLineWidth(0.75);
    doc.roundedRect(cx, y, cardW, cardH, 5, 5, 'FD');

    // Top accent bar inside card
    setFill(k.accent);
    doc.roundedRect(cx, y, cardW, 3.5, 2, 2, 'F');

    setText(RGB.muted);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text(k.label.toUpperCase(), cx + 10, y + 17);

    setText(RGB.ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.text(fitText(doc, k.value, cardW - 20), cx + 10, y + 36);

    setText(k.subColor);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(fitText(doc, k.sub, cardW - 20), cx + 10, y + 52);
  });

  y += cardH + 22;

  // ===== PLANNED VS ACTUAL & SPENDING BY CATEGORY =====
  drawSectionHeading(
    'Spending by Category & Budget Plan',
    `Total Spent: ${pdfMoney(input.totalSpent, input.currency)}`,
  );

  if (input.categories.length === 0) {
    setText(RGB.muted);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('No categorized spending recorded in this period.', MARGIN, y + 6);
    y += 24;
  } else {
    const colCatX = MARGIN + 8;
    const colPlanX = MARGIN + 225;
    const colActX = MARGIN + 305;
    const colBarX = MARGIN + 322;
    const colBarW = 105;
    const colStatusX = MARGIN + CONTENT_W - 8;

    const drawCategoryHeader = () => {
      setFill(RGB.headerBg);
      doc.rect(MARGIN, y, CONTENT_W, 20, 'F');
      setText(RGB.slate);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text('CATEGORY', colCatX, y + 13);
      doc.text('PLANNED', colPlanX, y + 13, { align: 'right' });
      doc.text('ACTUAL', colActX, y + 13, { align: 'right' });
      doc.text('SHARE OF SPEND', colBarX, y + 13);
      doc.text('STATUS', colStatusX, y + 13, { align: 'right' });
      y += 20;
    };

    drawCategoryHeader();

    input.categories.forEach((cat, idx) => {
      if (ensureSpace(22)) {
        drawCategoryHeader();
      }
      if (idx % 2 === 1) {
        setFill(RGB.zebra);
        doc.rect(MARGIN, y, CONTENT_W, 21, 'F');
      }

      // Color dot
      const [r, g, b] = hexToRgb(cat.color);
      doc.setFillColor(r, g, b);
      doc.roundedRect(colCatX, y + 7, 7, 7, 1.5, 1.5, 'F');

      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text(fitText(doc, cat.label, 125), colCatX + 12, y + 13.5);

      setText(RGB.slate);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(
        cat.planned > 0 ? pdfMoney(cat.planned, input.currency) : '-',
        colPlanX,
        y + 13.5,
        { align: 'right' },
      );

      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.text(pdfMoney(cat.actual, input.currency), colActX, y + 13.5, { align: 'right' });

      // Proportion mini bar
      const trackW = 58;
      setFill(RGB.border);
      doc.roundedRect(colBarX, y + 8, trackW, 5, 2, 2, 'F');
      const fillW = Math.max(cat.sharePct > 0 ? 2 : 0, Math.min(trackW, (cat.sharePct / 100) * trackW));
      if (fillW > 0) {
        doc.setFillColor(r, g, b);
        doc.roundedRect(colBarX, y + 8, fillW, 5, 2, 2, 'F');
      }
      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(`${truncateTo2Decimals(cat.sharePct)}%`, colBarX + trackW + 6, y + 13.5);

      // Status
      let statusLabel = 'Unbudgeted';
      let statusColor: readonly [number, number, number] = RGB.muted;
      if (cat.planned > 0) {
        const diff = truncateTo2Decimals(cat.actual - cat.planned);
        if (diff > 0) {
          statusLabel = `Over +${pdfMoney(diff, input.currency, { compact: true })}`;
          statusColor = RGB.crimson;
        } else if (diff < 0) {
          statusLabel = `Under ${pdfMoney(Math.abs(diff), input.currency, { compact: true })}`;
          statusColor = RGB.emeraldText;
        } else {
          statusLabel = 'On plan';
          statusColor = RGB.emeraldText;
        }
      }
      setText(statusColor);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(fitText(doc, statusLabel, colStatusX - (colBarX + colBarW) + 20), colStatusX, y + 13.5, {
        align: 'right',
      });

      y += 21;
    });

    setDraw(RGB.border);
    doc.line(MARGIN, y, MARGIN + CONTENT_W, y);
    y += 18;
  }

  // ===== MONTHLY SPENDING TRENDS BY CATEGORY =====
  if (input.monthlyTrends.points.length > 0 && input.monthlyTrends.activeCategories.length > 0) {
    drawSectionHeading(
      'Monthly Spending Trends by Category',
      `Period Total: ${pdfMoney(input.monthlyTrends.grandTotal, input.currency)}`,
    );

    const topCats = input.monthlyTrends.activeCategories.slice(0, 4);
    const hasExtraCats = input.monthlyTrends.activeCategories.length > 4;
    const colsCount = topCats.length + (hasExtraCats ? 1 : 0);
    const monthColW = 76;
    const totalColW = 86;
    const barColW = 82;
    const catColW = (CONTENT_W - monthColW - totalColW - barColW) / Math.max(1, colsCount);
    const maxMonthSpend = Math.max(1, ...input.monthlyTrends.points.map((p) => p.total));

    const drawTrendHeader = () => {
      setFill(RGB.headerBg);
      doc.rect(MARGIN, y, CONTENT_W, 20, 'F');
      setText(RGB.slate);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text('MONTH', MARGIN + 8, y + 13);
      topCats.forEach((cat, i) => {
        const rightEdge = MARGIN + monthColW + (i + 1) * catColW - 4;
        doc.text(fitText(doc, input.monthlyTrends.categoryLabels[cat].toUpperCase(), catColW - 6), rightEdge, y + 13, {
          align: 'right',
        });
      });
      if (hasExtraCats) {
        const rightEdge = MARGIN + monthColW + (topCats.length + 1) * catColW - 4;
        doc.text('OTHER', rightEdge, y + 13, { align: 'right' });
      }
      doc.text('TOTAL', MARGIN + monthColW + colsCount * catColW + totalColW - 8, y + 13, { align: 'right' });
      doc.text('TREND', MARGIN + CONTENT_W - barColW + 8, y + 13);
      y += 20;
    };

    drawTrendHeader();

    input.monthlyTrends.points.forEach((pt, idx) => {
      if (ensureSpace(20)) {
        drawTrendHeader();
      }
      if (idx % 2 === 1) {
        setFill(RGB.zebra);
        doc.rect(MARGIN, y, CONTENT_W, 19, 'F');
      }

      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(pdfSafeText(pt.fullMonth), MARGIN + 8, y + 12.5);

      setText(RGB.slate);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      topCats.forEach((cat, i) => {
        const val = pt[cat];
        const rightEdge = MARGIN + monthColW + (i + 1) * catColW - 4;
        doc.text(val > 0 ? pdfMoney(val, input.currency, { compact: true }) : '-', rightEdge, y + 12.5, {
          align: 'right',
        });
      });

      if (hasExtraCats) {
        const restVal = truncateTo2Decimals(
          input.monthlyTrends.activeCategories.slice(4).reduce((s, c) => s + pt[c], 0),
        );
        const rightEdge = MARGIN + monthColW + (topCats.length + 1) * catColW - 4;
        doc.text(restVal > 0 ? pdfMoney(restVal, input.currency, { compact: true }) : '-', rightEdge, y + 12.5, {
          align: 'right',
        });
      }

      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.text(
        pt.total > 0 ? pdfMoney(pt.total, input.currency) : '-',
        MARGIN + monthColW + colsCount * catColW + totalColW - 8,
        y + 12.5,
        { align: 'right' },
      );

      // Stacked horizontal segment bar
      const barStartX = MARGIN + CONTENT_W - barColW + 8;
      const barMaxW = barColW - 16;
      setFill(RGB.border);
      doc.roundedRect(barStartX, y + 7, barMaxW, 5, 2, 2, 'F');
      if (pt.total > 0) {
        const scaledTotalW = Math.max(2, (pt.total / maxMonthSpend) * barMaxW);
        let cursorX = barStartX;
        input.monthlyTrends.activeCategories.forEach((cat) => {
          const val = pt[cat];
          if (val <= 0) return;
          const segW = (val / pt.total) * scaledTotalW;
          const [r, g, b] = hexToRgb(input.monthlyTrends.categoryColors[cat]);
          doc.setFillColor(r, g, b);
          doc.rect(cursorX, y + 7, Math.max(0.8, segW), 5, 'F');
          cursorX += segW;
        });
      }

      y += 19;
    });

    setDraw(RGB.border);
    doc.line(MARGIN, y, MARGIN + CONTENT_W, y);
    y += 18;
  }

  // ===== TWO-COLUMN SNAPSHOT: INCOME STREAMS & WALLETS / DEBTS =====
  const hasLeft = input.incomeStreams.length > 0 || input.incomeExtras.bonusTotal > 0 || input.incomeExtras.carriedIn > 0;
  const hasRight = input.wallets.length > 0 || input.debtSummary.iOwe > 0 || input.debtSummary.theyOwe > 0;

  if (hasLeft || hasRight) {
    const colGap = 14;
    const colW = (CONTENT_W - colGap) / 2;
    const leftLines = Math.max(2, input.incomeStreams.length + (input.incomeExtras.bonusTotal > 0 ? 1 : 0) + (input.incomeExtras.carriedIn > 0 ? 1 : 0));
    const rightLines = Math.max(2, input.wallets.slice(0, 6).length + 3);
    const boxH = Math.max(leftLines, rightLines) * 16 + 44;

    ensureSpace(boxH + 10);

    const drawBox = (bx: number, title: string) => {
      setFill(RGB.white);
      setDraw(RGB.border);
      doc.setLineWidth(0.75);
      doc.roundedRect(bx, y, colW, boxH, 5, 5, 'FD');
      setFill(RGB.headerBg);
      doc.roundedRect(bx, y, colW, 24, 5, 5, 'F');
      doc.rect(bx, y + 16, colW, 8, 'F');
      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(pdfSafeText(title), bx + 10, y + 15.5);
    };

    // Left Box: Income Streams
    drawBox(MARGIN, 'Income Streams & Extras');
    let ly = y + 38;
    if (input.incomeStreams.length === 0) {
      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text('No recurring income streams tracked.', MARGIN + 10, ly);
    } else {
      input.incomeStreams.slice(0, 6).forEach((s) => {
        setText(RGB.ink);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.text(fitText(doc, s.name, 105), MARGIN + 10, ly);
        setText(RGB.slate);
        doc.setFont('helvetica', 'normal');
        doc.text(
          pdfSafeText(`${pdfMoney(s.actual, input.currency, { compact: true })} / ${pdfMoney(s.planned, input.currency, { compact: true })}`),
          MARGIN + colW - 10,
          ly,
          { align: 'right' },
        );
        ly += 15;
      });
    }
    if (input.incomeExtras.bonusTotal > 0) {
      setText(RGB.emeraldText);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text('Salary bonuses', MARGIN + 10, ly);
      doc.text(`+${pdfMoney(input.incomeExtras.bonusTotal, input.currency)}`, MARGIN + colW - 10, ly, { align: 'right' });
      ly += 15;
    }
    if (input.incomeExtras.carriedIn > 0) {
      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text('Advance recognized in', MARGIN + 10, ly);
      doc.text(pdfMoney(input.incomeExtras.carriedIn, input.currency), MARGIN + colW - 10, ly, { align: 'right' });
      ly += 15;
    }
    if (input.incomeExtras.carriedOut > 0) {
      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text('Advance carried forward', MARGIN + 10, ly);
      doc.text(pdfMoney(input.incomeExtras.carriedOut, input.currency), MARGIN + colW - 10, ly, { align: 'right' });
    }

    // Right Box: Wallets & Debts
    const rx = MARGIN + colW + colGap;
    drawBox(rx, 'Wallets & Debt Snapshot');
    let ry = y + 38;
    input.wallets.slice(0, 6).forEach((w) => {
      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(fitText(doc, `${w.name} (${w.currency})`, 115), rx + 10, ry);
      setText(w.nativeBalance < 0 ? RGB.crimson : RGB.slate);
      doc.setFont('helvetica', 'normal');
      const valStr =
        w.currency !== input.currency
          ? `${pdfMoney(w.nativeBalance, w.currency)} (~${pdfMoney(w.convertedBalance, input.currency, { compact: true })})`
          : pdfMoney(w.nativeBalance, w.currency);
      doc.text(fitText(doc, valStr, 120), rx + colW - 10, ry, { align: 'right' });
      ry += 15;
    });

    ry += 2;
    setDraw(RGB.border);
    doc.line(rx + 10, ry - 6, rx + colW - 10, ry - 6);
    setText(RGB.crimson);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('I owe', rx + 10, ry + 4);
    doc.text(pdfMoney(input.debtSummary.iOwe, input.currency), rx + colW - 10, ry + 4, { align: 'right' });

    setText(RGB.emeraldText);
    doc.text('Owed to me', rx + 10, ry + 18);
    doc.text(pdfMoney(input.debtSummary.theyOwe, input.currency), rx + colW - 10, ry + 18, { align: 'right' });

    y += boxH + 20;
  }

  // ===== SAVINGS GOALS & BUSINESSES =====
  if (input.savingsGoals.length > 0) {
    drawSectionHeading(
      'Savings Goals Progress',
      `Saved this period: ${pdfMoney(input.periodSavedSpent, input.currency)}`,
    );
    input.savingsGoals.forEach((g) => {
      ensureSpace(28);
      setText(RGB.ink);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      const titleLabel = g.businessName ? `${g.title}  |  ${g.businessName}` : g.title;
      doc.text(fitText(doc, titleLabel, 290), MARGIN, y);

      setText(RGB.slate);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(
        pdfSafeText(`${pdfMoney(g.saved, input.currency)} / ${pdfMoney(g.target, input.currency)} (${g.pct}%)`),
        MARGIN + CONTENT_W,
        y,
        { align: 'right' },
      );

      y += 6;
      setFill(RGB.border);
      doc.roundedRect(MARGIN, y, CONTENT_W, 5.5, 2.5, 2.5, 'F');
      const fillW = Math.max(g.pct > 0 ? 3 : 0, Math.min(CONTENT_W, (g.pct / 100) * CONTENT_W));
      if (fillW > 0) {
        setFill(g.completed ? RGB.emeraldText : RGB.emerald);
        doc.roundedRect(MARGIN, y, fillW, 5.5, 2.5, 2.5, 'F');
      }
      y += 16;
    });
    y += 6;
  }

  if (input.businesses.length > 0) {
    drawSectionHeading('Business Positions');
    const bizGap = 10;
    const bizCols = Math.min(3, input.businesses.length);
    const bizW = (CONTENT_W - bizGap * (bizCols - 1)) / bizCols;
    const bizSlice = input.businesses.slice(0, 6);

    for (let i = 0; i < bizSlice.length; i += bizCols) {
      ensureSpace(50);
      const row = bizSlice.slice(i, i + bizCols);
      row.forEach((b, j) => {
        const bx = MARGIN + j * (bizW + bizGap);
        setFill(RGB.zebra);
        setDraw(RGB.border);
        doc.roundedRect(bx, y, bizW, 42, 4, 4, 'FD');

        setText(RGB.ink);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text(fitText(doc, b.name, bizW - 16), bx + 8, y + 14);

        setText(b.inProfit ? RGB.emeraldText : RGB.slate);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.text(pdfMoney(b.netPosition, input.currency, { signed: true }), bx + 8, y + 29);

        setText(RGB.muted);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.text(
          fitText(doc, `In ${pdfMoney(b.invested, input.currency, { compact: true })} | Out ${pdfMoney(b.profitTaken, input.currency, { compact: true })}`, bizW - 16),
          bx + 8,
          y + 38,
        );
      });
      y += 50;
    }
    y += 6;
  }

  // ===== PERIOD TRANSACTION LEDGER =====
  drawSectionHeading(
    'Period Transaction Ledger',
    input.totalLedgerCount > input.ledgerRows.length
      ? `Latest ${input.ledgerRows.length} of ${input.totalLedgerCount} entries`
      : `${input.ledgerRows.length} entries`,
  );

  if (input.ledgerRows.length === 0) {
    setText(RGB.muted);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text('No transactions recorded in this period.', MARGIN, y + 6);
  } else {
    const drawLedgerHeader = () => {
      setFill(RGB.headerBg);
      doc.rect(MARGIN, y, CONTENT_W, 20, 'F');
      setText(RGB.slate);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text('DATE', MARGIN + 6, y + 13);
      doc.text('DESCRIPTION', MARGIN + 68, y + 13);
      doc.text('WALLET', MARGIN + 290, y + 13);
      doc.text('TYPE', MARGIN + 380, y + 13);
      doc.text('AMOUNT', MARGIN + CONTENT_W - 6, y + 13, { align: 'right' });
      y += 20;
    };

    drawLedgerHeader();

    input.ledgerRows.forEach((row, idx) => {
      if (ensureSpace(20)) {
        drawLedgerHeader();
      }
      if (idx % 2 === 1) {
        setFill(RGB.zebra);
        doc.rect(MARGIN, y, CONTENT_W, 19, 'F');
      }

      setText(RGB.muted);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.text(pdfSafeText(row.date), MARGIN + 6, y + 12.5);

      setText(RGB.ink);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(fitText(doc, row.description, 212), MARGIN + 68, y + 12.5);

      setText(RGB.slate);
      doc.setFontSize(7.5);
      doc.text(fitText(doc, row.wallet, 84), MARGIN + 290, y + 12.5);
      doc.text(fitText(doc, row.typeLabel, 68), MARGIN + 380, y + 12.5);

      setText(row.isNeutral ? RGB.slate : row.isPositive ? RGB.emeraldText : RGB.crimson);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      const amtPrefix = row.isNeutral ? '' : row.isPositive ? '+' : '-';
      const amtText = `${amtPrefix}${pdfMoney(row.amount, input.currency)}${row.nativeLabel ? ` (${pdfSafeText(row.nativeLabel)})` : ''}`;
      doc.text(fitText(doc, amtText, 92), MARGIN + CONTENT_W - 6, y + 12.5, { align: 'right' });

      y += 19;
    });

    setDraw(RGB.border);
    doc.line(MARGIN, y, MARGIN + CONTENT_W, y);
  }

  // ===== RUNNING HEADERS & FOOTERS ON ALL PAGES =====
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    if (p > 1) {
      setFill(RGB.emerald);
      doc.rect(0, 0, PAGE_W, 5, 'F');
      setText(RGB.muted);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text(pdfSafeText(`MALI FINANCIAL STATEMENT  |  ${input.periodLabel.toUpperCase()}`), MARGIN, 28);
      doc.text(fitText(doc, input.userName || 'Mali User', 160), PAGE_W - MARGIN, 28, { align: 'right' });
      setDraw(RGB.border);
      doc.setLineWidth(0.5);
      doc.line(MARGIN, 35, PAGE_W - MARGIN, 35);
    }

    setDraw(RGB.border);
    doc.setLineWidth(0.6);
    doc.line(MARGIN, FOOTER_Y - 10, PAGE_W - MARGIN, FOOTER_Y - 10);

    setText(RGB.muted);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(
      pdfSafeText(`Mali Personal & Business Ledger  |  Generated ${input.generatedDate}`),
      MARGIN,
      FOOTER_Y + 4,
    );
    doc.text(`Page ${p} of ${totalPages}`, PAGE_W - MARGIN, FOOTER_Y + 4, { align: 'right' });
  }

  doc.save(`mali-statement-${pdfSafeText(input.periodSlug).replace(/[^a-zA-Z0-9_-]/g, '-')}.pdf`);
}
