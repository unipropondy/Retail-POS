// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subPrintReceipt_PD. Keep app-specific integration separate.
// ==============================================================================
// Project: Supermarket Retail POS
// Module: ESC/POS Thermal Receipt Builder with Multi-Template Support
// File: backend/utils/receiptBuilder.js
// Description: Implements exact VB.NET clsPrint.vb thermal receipt templates:
//              - subPrintRecipt_ups dynamic routing via ReceiptTemplate
//              - subPrintRecipt_Template1: Two-line layout with inventory code
//              - subPrintRecipt_Template2: Two-line layout (S.No, Desc / Qty, U/Price, Amount)
//              - subPrintRecipt_Template3: Detailed format with wrap and deposit markers
// ==============================================================================

const configService = require("../config/configService");

/**
 * Low-level ESC/POS buffer builder
 */
class ReceiptBuilder {
  constructor(width = 42) {
    this.width = width;
    this.buffer = [];
    this.init();
  }

  init() {
    this.buffer.push(0x1b, 0x40); // ESC @ (Initialize printer)
    return this;
  }

  alignLeft() {
    this.buffer.push(0x1b, 0x61, 0x00);
    return this;
  }

  alignCenter() {
    this.buffer.push(0x1b, 0x61, 0x01);
    return this;
  }

  alignRight() {
    this.buffer.push(0x1b, 0x61, 0x02);
    return this;
  }

  setBold(enable = true) {
    this.buffer.push(0x1b, 0x45, enable ? 0x01 : 0x00);
    return this;
  }

  setDoubleHeight(enable = true) {
    this.buffer.push(0x1d, 0x21, enable ? 0x01 : 0x00);
    return this;
  }

  lineFeed(n = 1) {
    for (let i = 0; i < n; i++) {
      this.buffer.push(0x0a);
    }
    return this;
  }

  feed(n = 1) {
    return this.lineFeed(n);
  }

  text(str) {
    if (!str) return this;
    const buf = Buffer.from(String(str), "ascii");
    for (let b of buf) {
      this.buffer.push(b);
    }
    return this;
  }

  textLine(str = "") {
    this.text(str);
    this.lineFeed();
    return this;
  }

  divider(char = "-") {
    return this.textLine(char.repeat(this.width));
  }

  doubleDivider() {
    return this.textLine("=".repeat(this.width));
  }

  row(left, right) {
    const l = String(left || "");
    const r = String(right || "");
    const spaces = Math.max(1, this.width - l.length - r.length);
    this.text(l + " ".repeat(spaces) + r);
    this.lineFeed();
    return this;
  }

  row3(left, center, right) {
    const l = String(left || "");
    const c = String(center || "");
    const r = String(right || "");
    const leftPad = Math.max(
      1,
      Math.floor((this.width - c.length) / 2) - l.length,
    );
    const rightPad = Math.max(
      1,
      this.width - l.length - leftPad - c.length - r.length,
    );
    this.text(l + " ".repeat(leftPad) + c + " ".repeat(rightPad) + r);
    this.lineFeed();
    return this;
  }

  kickDrawer() {
    // ESC p 0 25 50 (\x1B\x70\x00\x19\x32)
    this.buffer.push(0x1b, 0x70, 0x00, 0x19, 0x32);
    return this;
  }

  kickCashDrawer() {
    return this.kickDrawer();
  }

  cutPaper() {
    this.lineFeed(3);
    this.buffer.push(0x1d, 0x56, 0x41, 0x00); // GS V 65 0 (Full cut)
    return this;
  }

  getBuffer() {
    return Buffer.from(this.buffer);
  }
}

// ------------------------------------------------------------------------------
// Helper: Format Date & Time matching FormatDateTime in clsPrint.vb
// FormatDateTime(InvoiceDate, ShortDate) & "   " & FormatDateTime(CreateDate, ShortTime)
// Prevents raw ISO strings like "2026-11-16T00:00:00.000Z"
// ------------------------------------------------------------------------------
function formatReceiptDateTime(inputDate, createDate) {
  let d = new Date();
  if (inputDate) {
    const parsed = new Date(inputDate);
    if (!isNaN(parsed.getTime())) d = parsed;
  }

  // Date part: DD/MM/YYYY
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  const dateFormatted = `${day}/${month}/${year}`;

  // Time part: HH:MM:SS AM/PM (uses createDate if available, else d)
  let t = d;
  if (createDate) {
    const parsedTime = new Date(createDate);
    if (!isNaN(parsedTime.getTime())) t = parsedTime;
  }
  const timeFormatted = t.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  return { dateFormatted, timeFormatted };
}

// ------------------------------------------------------------------------------
// Helper: Print Company Master Header matching clsPrint.vb
// ------------------------------------------------------------------------------
function printHeader(
  b,
  company,
  {
    isReprint,
    isVoid,
    isDeposit,
    isRefund,
    billNo,
    dateFormatted,
    timeFormatted,
    counter,
    cashier,
    salesman,
  },
) {
  b.alignCenter();
  b.setBold(true).setDoubleHeight(true);
  b.textLine(company.CompanyName || company.Name || "RETAIL SUPERMARKET");
  b.setDoubleHeight(false).setBold(false);

  if (company.Address1) b.textLine(company.Address1);
  if (company.Address2) b.textLine(company.Address2);
  const cityZip = [company.Country, company.PostalCode]
    .filter(Boolean)
    .join(" - ");
  if (cityZip) b.textLine(cityZip);

  const phoneFax = [
    company.TelNo ? `Ph : ${company.TelNo}` : "",
    company.Fax ? `Fax : ${company.Fax}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (phoneFax) b.textLine(phoneFax);

  if (company.GSTRegNo) b.textLine(`GST Registration No : ${company.GSTRegNo}`);
  // JAVITH 19-12-2026,SuMu: Keep GST registration separate from business registration, as in clsPrint.vb.
  if (company.BizRegNo) b.textLine(`Business Reg No : ${company.BizRegNo}`);

  if (isReprint) {
    b.lineFeed();
    b.setBold(true).textLine("*** DUPLICATE COPY ***").setBold(false);
  }
  // JAVITH 19-12-2026,SuMu: Keep the existing sales headers and identify an advance deposit slip separately.
  if (isDeposit) b.textLine("DEPOSIT RECEIPT");
  // JAVITH 21-12-2026,SuMu: Add REFUND header banner when isRefund is true.
  if (isRefund) {
    b.lineFeed();
    b.setBold(true).textLine("*** REFUND ***").setBold(false);
  }
  if (isVoid) {
    b.lineFeed();
    b.setBold(true).textLine("*** VOID BILL ***").setBold(false);
  }

  b.lineFeed();
  b.doubleDivider();

  b.alignLeft();
  b.row(`Invoice No: ${billNo}`, `Date: ${dateFormatted}`);
  b.row(`Location  : ${counter}`, `Time: ${timeFormatted}`);
  b.row(`Cashier   : ${cashier}`, salesman ? `Sales: ${salesman}` : "");
}

// ------------------------------------------------------------------------------
// Helper: Common Totals & Settlement matching clsPrint.vb
// ------------------------------------------------------------------------------
function printTotalsAndTenders(
  b,
  {
    totalItemsCount,
    subTotal,
    discount,
    memberDiscount = 0,
    billDiscount = 0,
    voucherDiscount = 0,
    tax = 0,
    gstType = "I",
    taxPerc = 9,
    roundOff = 0,
    grandTotal,
    payments = [],
    tendered = 0,
    change = 0,
    customerCode = "",
    customerName = "",
    mobile = "",
    terminalInfo = null,
    hasNonTaxItem = false,
    footerMessages = [],
    company = {},
  },
) {
  b.divider("-");

  // Total Qty & Total Amount row matching clsPrint.vb
  const totalAmtStr = (subTotal - (discount || 0)).toFixed(2);
  b.row(`Total Qty : ${totalItemsCount}`, `Total Amount : ${totalAmtStr}`);

  if (memberDiscount > 0) {
    b.row("Member Discount $ :", `-${Number(memberDiscount).toFixed(2)}`);
  }
  if (billDiscount > 0) {
    b.row("Bill Discount $   :", `-${Number(billDiscount).toFixed(2)}`);
  }
  if (voucherDiscount > 0) {
    b.row("Voucher Discount $:", `-${Number(voucherDiscount).toFixed(2)}`);
  }
  // JAVITH 15-12-2026,SuMu: Dynamic GST label from tblMaCompany TaxType (I/E/Z) & TaxPerc (clsPrint.vb parity).
  const normGstType = String(gstType || "Z")
    .trim()
    .toUpperCase();
  // JAVITH 19-12-2026,SuMu: Keep the existing GST labels and show negative tax on refunds.
  if (Number(tax) !== 0 && normGstType !== "Z") {
    const gstLabel =
      normGstType === "E"
        ? `[ Gst (Exclusive) ${Number(taxPerc || 0).toFixed(0)}% :`
        : `[ Gst (Inclusive) ${Number(taxPerc || 0).toFixed(0)}% :`;
    b.row(gstLabel, `${Number(tax).toFixed(2)} ]`);
  }
  if (hasNonTaxItem && normGstType !== "Z") {
    b.textLine("*Not Subject to GST");
  }
  if (roundOff !== 0) {
    b.row("Round Off         :", `${Number(roundOff).toFixed(2)}`);
  }

  // Net Amount Bold
  b.setBold(true);
  b.row("Net Amount        :", `$${Number(grandTotal).toFixed(2)}`);
  b.setBold(false);

  b.divider("-");

  // Paymode tender rows
  payments.forEach((p) => {
    const mode = (p.mode || p.payMode || "CASH").toUpperCase();
    const amt = Number(p.amount !== undefined ? p.amount : grandTotal).toFixed(
      2,
    );
    b.row(mode, `$${amt}`);
  });

  const hasCash = payments.some((p) =>
    (p.mode || p.payMode || "").toUpperCase().includes("CASH"),
  );
  if (hasCash) {
    b.divider("-");
    // Keep tender and change on sales. A negative cash payment is the amount paid out on a refund.
    if (Number(grandTotal) < 0) {
      b.row(
        "Cash Refund       :",
        `$${Math.abs(Number(tendered || grandTotal)).toFixed(2)}`,
      );
    } else {
      b.row(
        "Amount Tendered   :",
        `$${Number(tendered || grandTotal).toFixed(2)}`,
      );
      b.row("Change Due        :", `$${Number(change || 0).toFixed(2)}`);
    }
  }

  // Member / Customer details if present
  if (customerCode && customerCode !== "CASH") {
    b.divider("-");
    b.row("Customer Code     :", customerCode);
    if (customerName) b.row("Customer Name     :", customerName);
    if (mobile) b.row("Phone No          :", mobile);
  }
  const hasNets = payments.some((p) =>
    String(p.mode || p.payMode || "")
      .toUpperCase()
      .includes("NETS"),
  );
  if (hasNets && terminalInfo && (terminalInfo.mid || terminalInfo.tid)) {
    b.divider("-");
    if (terminalInfo.mid) b.row("NETS MID          :", terminalInfo.mid);
    if (terminalInfo.tid) b.row("NETS TID          :", terminalInfo.tid);
  }

  b.divider("-");
  b.alignCenter();
  // JAVITH 19-12-2026,SuMu: Print dynamic tblReceiptPrintMessage rows when present; keep existing fallback lines if empty.
  const activeFooterLines = Array.isArray(footerMessages)
    ? footerMessages.map((m) => String(m || "").trim()).filter(Boolean)
    : [];
  if (activeFooterLines.length > 0) {
    activeFooterLines.forEach((line) => b.textLine(line));
  } else {
    b.textLine("THANK YOU! PLEASE COME AGAIN");
    b.textLine("GOODS SOLD ARE NON-REFUNDABLE");
  }
  b.lineFeed();
}

// JAVITH 21-12-2026,SuMu: frmPos1.vb subPrintReceipt_PD / reprint -> subPrintRecipt_ups.
// Keep the shared receipt header, totals, drawer and cut. Only format the item area here.
// JAVITH 21-12-2026,SuMu: Format receipt quantities cleanly (no KG suffix, avoids JS float noise).
function formatReceiptQty(qty) {
  const num = Number(qty);
  if (!Number.isFinite(num)) return String(qty ?? "");
  return String(parseFloat(num.toFixed(3)));
}

// JAVITH 21-12-2026,SuMu: Wrap long descriptions indented to the description column (clsPrint.vb x(5)).
function wrapIndented(text, width, indent) {
  const lines = [];
  const firstWidth = Math.max(1, width);
  const contWidth = Math.max(1, width - indent);
  const pad = " ".repeat(indent);
  let remaining = String(text || "");
  if (!remaining) return [""];
  let first = true;
  while (remaining.length > 0) {
    const limit = first ? firstWidth : contWidth;
    if (remaining.length <= limit) {
      lines.push((first ? "" : pad) + remaining);
      break;
    }
    let cut = remaining.lastIndexOf(" ", limit);
    if (cut <= (first ? indent : 0)) cut = limit;
    lines.push((first ? "" : pad) + remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
    first = false;
  }
  return lines;
}

function buildItemReceipt(params, layout) {
  const b = new ReceiptBuilder(42);
  if (params.kickDrawerOnCash) b.kickDrawer();
  printHeader(b, params.company, params);

  const shop = String(params.company?.CompanyShortCode || "")
    .trim()
    .toUpperCase();
  const compact = layout === "STL";
  const withPrice = compact || layout === 2;
  const showCode =
    (layout === 1 || compact) &&
    !["KDS", "LC"].includes(shop) &&
    !(compact && ["SVS", "SRI"].includes(shop));
  // JAVITH 21-12-2026,SuMu: Fixed 42-col headers aligned with right-aligned numeric columns (existing printer layout).
  // Keep T1, T2, T3, and STL strictly separate.
  b.divider("-");
  if (withPrice) {
    const leftHeader =
      layout === 2
        ? "S.No Description/Qty"
        : shop === "SRI"
          ? "Description      Qty"
          : "S.No Description Qty";
    b.textLine(
      leftHeader.padEnd(22) + "U/Price".padStart(10) + "Amount".padStart(10),
    );
  } else {
    b.textLine(
      "S.No Description".padEnd(22) + "Qty".padStart(7) + "Amount".padStart(13),
    );
  }
  b.divider("-");

  let totalItemsCount = 0;
  params.items.forEach((item, idx) => {
    const qty = Number(item.qty ?? item.Qty ?? 1);
    totalItemsCount += qty;
    const price = Number(item.price ?? item.Price ?? 0);
    const discount = Number(item.disc ?? item.discount ?? item.Discount ?? 0);
    const gross = item.totalValue ?? item.TotalValue;
    const net = item.netAmount ?? item.NetAmount;
    // JAVITH 21-12-2026,SuMu: Use saved TotalValue minus line discount or NetAmount per VB (clsPrint.vb).
    // Live cart Amount already includes its line discount, including carton and weighed extensions.
    const line =
      gross != null
        ? Number(gross) - discount
        : Number(item.amount ?? item.Amount ?? net ?? qty * price - discount);
    const amount = (
      compact || qty > 1 || shop === "SMS" ? line : Number(net ?? line)
    ).toFixed(2);
    const qtyText = formatReceiptQty(qty);
    const code = String(
      item.code ?? item.inventoryCode ?? item.InventoryCode ?? "",
    ).trim();
    let desc = String(item.description ?? item.Description ?? "").trim();
    if (layout !== 3) desc = desc.slice(0, 20);
    if (!compact && desc.toUpperCase() === "BCRS DEPOSIT") desc += "*";
    const serial = compact && shop === "SRI" ? "" : String(idx + 1).padEnd(5);
    const prefix =
      serial +
      (showCode && code ? code.padEnd(Math.max(7, code.length + 1)) : "");

    // JAVITH 21-12-2026,SuMu: Only the compact STL routine suppresses the quantity line at or below one (clsPrint.vb:1221).
    const separate =
      !compact || qty > 1 || ["SMS", "AIL", "SRI", "SVS", "LAM"].includes(shop);
    if (!separate) {
      b.textLine(
        (prefix + desc)
          .slice(0, b.width - amount.length - 1)
          .padEnd(b.width - amount.length) + amount,
      );
    } else {
      const wrapped = wrapIndented(prefix + desc, b.width, serial.length);
      for (const ln of wrapped) {
        b.textLine(ln);
      }
      // Right-align every numeric value inside its fixed-width column (total = 42 chars).
      if (withPrice) {
        const unit = (shop === "SMS" ? "" : price.toFixed(2)).padStart(10);
        b.textLine(
          "".padEnd(15) + qtyText.padStart(7) + unit + amount.padStart(10),
        );
      } else {
        b.textLine("".padEnd(22) + qtyText.padStart(7) + amount.padStart(13));
      }
    }
    if (layout !== 1 && (compact ? discount !== 0 : discount > 0)) {
      b.textLine("     (Discount : " + (-discount).toFixed(2) + ")");
    }
  });
  printTotalsAndTenders(b, {
    ...params,
    totalItemsCount: parseFloat(totalItemsCount.toFixed(3)),
  });
  b.cutPaper();
  return b.getBuffer();
}

function buildTemplate1Receipt(params) {
  return buildItemReceipt(params, 1);
}
function buildTemplate2Receipt(params) {
  return buildItemReceipt(params, 2);
}
function buildTemplate3Receipt(params) {
  return buildItemReceipt(params, 3);
}

// ==============================================================================
// Main Receipt Generator (subPrintRecipt_ups dispatch)
// Matches clsPrint.vb:
// If UCase(gsReceiptTemplate) = "TEMPLATE1" ...
// ElseIf UCase(gsReceiptTemplate) = "TEMPLATE2" ...
// ElseIf UCase(gsReceiptTemplate) = "TEMPLATE3" ...
// ==============================================================================
function buildSaleReceipt(params) {
  // Determine template dynamically from params or configService
  const configuredTemplate = (
    params.template ||
    configService.get("ReceiptTemplate") ||
    "Template2"
  )
    .toUpperCase()
    .trim();

  const { dateFormatted, timeFormatted } = formatReceiptDateTime(
    params.date,
    params.createDate,
  );

  const hasNonTaxItem = (params.items || []).some(
    (it) =>
      Boolean(it.nonTaxItem ?? it.NonTaxItem) ||
      String(it.description || it.Description || "")
        .trim()
        .toUpperCase() === "BCRS DEPOSIT",
  );
  const enrichedParams = {
    ...params,
    dateFormatted,
    timeFormatted,
    hasNonTaxItem,
  };

  switch (configuredTemplate) {
    case "TEMPLATE1":
      return buildTemplate1Receipt(enrichedParams);
    case "TEMPLATE3":
      return buildTemplate3Receipt(enrichedParams);
    case "STL":
      return buildSTLReceipt(enrichedParams);
    case "TEMPLATE2":
    default:
      return buildTemplate2Receipt(enrichedParams);
  }
}

// ==============================================================================
// Settlement Receipt Generator (subPrintSettlemet_New)
// Matches exact VB.NET clsPrint.vb subPrintSettlemet_New format
// ==============================================================================
function buildSettlementReceipt(params) {
  const b = new ReceiptBuilder(42);

  const companyName = String(
    params.companyName || configService.get("CompanyName") || "",
  ).trim();
  const locationName = String(
    params.locationName || params.locationCode || "",
  ).trim();
  const terminalCode = String(params.terminalCode || "").trim();
  const cashierId = String(params.cashierId || "").trim();
  const shiftNo = String(params.shiftNo || "1").trim();
  const settlementDate = params.date || new Date().toLocaleDateString("en-GB");
  const printTime = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  // 1. Header
  b.alignCenter();
  b.setBold(true);
  b.textLine(companyName);
  b.textLine("Cashier Settlement");
  b.setBold(false);
  b.divider();

  // 2. Metadata Block
  b.alignLeft();
  b.row("Location", locationName);
  b.row("Terminal", terminalCode);
  b.row("Cashier", cashierId);
  b.row(`Shift: ${shiftNo}`, `Print At: ${printTime}`);
  b.row("Settlement Date", settlementDate);
  b.divider();

  // 3. Cash Denominations Table (Currency | Qty | Amount)
  b.textLine("Currency   |   Qty   |       Amount");
  b.divider();

  const denoms = Array.isArray(params.denominations)
    ? params.denominations
    : [];
  let totalCash = 0;

  for (const d of denoms) {
    const val = Number(d.currencyValue) || 0;
    const qty = Number(d.qty) || 0;
    const amt = Number(d.amount) || val * qty;
    if (qty > 0 || amt > 0) {
      const valStr = `$${val.toFixed(2)}`.padEnd(10, " ");
      const qtyStr = String(qty).padStart(6, " ");
      const amtStr = amt.toFixed(2).padStart(12, " ");
      b.textLine(`${valStr} | ${qtyStr}  | ${amtStr}`);
      totalCash += amt;
    }
  }

  b.divider();
  b.setBold(true);
  b.row("Total Cash", totalCash.toFixed(2));
  b.setBold(false);
  b.divider();

  // 4. Pay Mode Breakdown Table (Paymode | Sys$ | Mnl$ | Diff$)
  b.textLine("Paymode        Sys$     Mnl$     Diff$");
  b.divider();

  const payModes = Array.isArray(params.payModes) ? params.payModes : [];
  let totalComp = 0;
  let totalManual = 0;

  for (const pm of payModes) {
    const mode = String(pm.payMode || "").trim();
    if (
      mode.toUpperCase() !== "EXPENSE AM" &&
      mode.toUpperCase() !== "CREDIT REC"
    ) {
      const comp = Number(pm.computerAmount) || 0;
      const man = Number(pm.manualAmount) || 0;
      const diff = Number(
        pm.difference !== undefined ? pm.difference : man - comp,
      );

      totalComp += comp;
      totalManual += man;

      const modeCol = mode.substring(0, 11).padEnd(12, " ");
      const compCol = comp.toFixed(2).padStart(9, " ");
      const manCol = man.toFixed(2).padStart(9, " ");
      const diffCol = diff.toFixed(2).padStart(9, " ");

      b.textLine(`${modeCol}${compCol}${manCol}${diffCol}`);
    }
  }

  b.divider();
  b.setBold(true);
  const compTotStr = totalComp.toFixed(2).padStart(9, " ");
  const manTotStr = totalManual.toFixed(2).padStart(9, " ");
  const diffTotStr = (totalManual - totalComp).toFixed(2).padStart(9, " ");
  b.textLine(`Total       ${compTotStr}${manTotStr}${diffTotStr}`);
  b.setBold(false);
  b.divider();

  // 5. Summary Breakdown
  const subTotal = Number(params.subTotal || params.netTotal || totalComp) || 0;
  const discount = Number(params.discount || 0);
  const gst = Number(params.gst || 0);
  const roundOff = Number(params.roundOff || 0);
  const netTotal = Number(params.netTotal || subTotal) || 0;
  const tillAmount = Number(params.tillAmount || 0);
  const expenseAmount = Number(params.expenseAmount || 0);

  b.row("Sub Total", subTotal.toFixed(2));
  if (discount > 0) b.row("Discount", `-${discount.toFixed(2)}`);
  if (gst > 0) b.row("GST", gst.toFixed(2));
  if (roundOff !== 0) b.row("Round Off", roundOff.toFixed(2));
  b.setBold(true);
  b.row("Net Total", netTotal.toFixed(2));
  b.setBold(false);
  b.divider();

  b.row("Total Manual", totalManual.toFixed(2));
  if (tillAmount > 0) {
    b.row("Till Float", `-${tillAmount.toFixed(2)}`);
    b.row("Total Collection", (totalManual - tillAmount).toFixed(2));
  }
  if (expenseAmount > 0) {
    b.row("Expense", expenseAmount.toFixed(2));
  }

  const grandTotal = totalManual + expenseAmount - tillAmount;
  b.divider();
  b.setBold(true);
  b.row("Grand Total", grandTotal.toFixed(2));
  b.row("System Total", totalComp.toFixed(2));

  const shortageExcess = grandTotal - totalComp;
  b.row("Shortage / Excess", shortageExcess.toFixed(2));
  b.setBold(false);
  b.divider();

  // 6. Signature Lines matching clsPrint.vb
  b.feed(1);
  b.textLine("Cashier Signature: _______________________");
  b.feed(2);
  b.textLine("Teller Signature:  _______________________");
  b.feed(3);

  // 7. Cash Drawer Kick and Cut Paper
  b.kickCashDrawer();
  b.cutPaper();

  return b.getBuffer();
}

// ==============================================================================
// DAY END Z-REPORT RECEIPT (Exact Legacy Parity with rptDayendReport_ERP)
// ==============================================================================
function buildDayEndReceipt(params) {
  const b = new ReceiptBuilder(42);

  const companyName = String(
    params.companyName || configService.get("CompanyName") || "",
  ).trim();
  const locationName = String(
    params.locationName || params.locationCode || "",
  ).trim();
  const cashierId = String(params.cashierId || params.user || "").trim();
  const reportDate = String(
    params.date || new Date().toISOString().split("T")[0],
  ).trim();
  const printTime = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const totals = params.totals || {};
  const netTotal = Number(totals.NetTotal || 0);
  const grossTotal = Number(totals.GrossTotal || 0);
  const totalDiscount = Number(totals.TotalDiscount || 0);
  const gst = Number(totals.Gst || 0);
  const roundOff = Number(totals.Roundoff || 0);
  const billCount = Number(totals.BillCount || 0);

  // 1. Header
  b.alignCenter();
  b.setBold(true);
  b.textLine(companyName);
  b.textLine("DAY END Z-REPORT");
  b.setBold(false);
  b.divider();

  // 2. Metadata Block
  b.alignLeft();
  b.row("Location", locationName);
  b.row("Audited By", cashierId);
  b.row("Business Date", reportDate);
  b.row("Print Time", printTime);
  b.row("Total Bills", String(billCount));
  b.divider();

  // 3. Sales Financial Summary
  b.setBold(true);
  b.textLine("SALES TOTALS");
  b.setBold(false);
  b.divider();
  b.row("Gross Sales", grossTotal.toFixed(2));
  if (totalDiscount > 0)
    b.row("Total Discount", `-${totalDiscount.toFixed(2)}`);
  if (gst > 0) b.row("GST (Tax)", gst.toFixed(2));
  if (roundOff !== 0) b.row("Round Off", roundOff.toFixed(2));

  b.divider();
  b.setBold(true);
  b.row("NET SALES TOTAL", `$${netTotal.toFixed(2)}`);
  b.setBold(false);
  b.divider();

  // 4. Paymodes Breakdown
  b.setBold(true);
  b.textLine("PAYMENT COLLECTION");
  b.setBold(false);
  b.divider();

  const paymodes = Array.isArray(params.paymodes) ? params.paymodes : [];
  let totalCollection = 0;

  for (const pm of paymodes) {
    const mode = String(pm.Paymode || pm.payMode || "OTHER").trim();
    const amt = Number(pm.TotalAmount || pm.amount || 0);
    totalCollection += amt;
    b.row(mode, amt.toFixed(2));
  }

  b.divider();
  b.setBold(true);
  b.row("Total Collected", `$${totalCollection.toFixed(2)}`);
  b.setBold(false);
  b.divider();

  // 5. Audit Signature
  b.feed(1);
  b.textLine("Supervisor Sign:  _______________________");
  b.feed(2);
  b.textLine("Store Manager:    _______________________");
  b.feed(3);
  b.cutPaper();

  return b.getBuffer();
}

// ==============================================================================
// CUSTOMER RECEIVABLE RECEIPT (Accounts Receipt Parity)
// Matches frmCustomerReceiveEntry.vb reprint & direct spooling
// ==============================================================================
function buildCustomerReceivableReceipt(params) {
  const b = new ReceiptBuilder(42);
  // JAVITH 21-12-2026,SuMu: Do not kick drawer on reprint; require CashDrawerInterface === 'P' for cash drawer kick.
  const payModeUpper = String(params.payMode || "CASH").toUpperCase();
  const drawerIsPrinter =
    String(params.cashDrawerInterface || "")
      .trim()
      .toUpperCase() === "P";
  if (
    !params.isReprint &&
    (params.kickDrawerOnCash === true ||
      (drawerIsPrinter && payModeUpper.includes("CASH")))
  ) {
    b.kickDrawer();
  }

  const company = params.company || {};
  b.alignCenter();
  b.setBold(true).setDoubleHeight(true);
  b.textLine(company.CompanyName || company.Name || "RETAIL SUPERMARKET");
  b.setDoubleHeight(false).setBold(false);

  if (company.Address1) b.textLine(company.Address1);
  if (company.Address2) b.textLine(company.Address2);
  const cityZip = [company.Country, company.PostalCode]
    .filter(Boolean)
    .join(" - ");
  if (cityZip) b.textLine(cityZip);
  if (company.GSTRegNo) b.textLine(`GST Reg No : ${company.GSTRegNo}`);

  b.lineFeed();
  if (params.isReprint) {
    b.setBold(true).textLine("*** DUPLICATE RECEIPT ***").setBold(false);
  } else {
    b.setBold(true).textLine("*** CUSTOMER RECEIPT ***").setBold(false);
  }
  b.doubleDivider();

  b.alignLeft();
  b.row(
    `Receipt No: ${params.receiptNo || ""}`,
    `Date: ${params.receiptDate || new Date().toLocaleDateString("en-GB")}`,
  );
  b.row(
    `Customer  : ${params.customerCode || ""}`,
    `Term: ${params.counter || params.terminalCode || "HQ-POS"}`,
  );
  if (params.customerName) b.textLine(`Name      : ${params.customerName}`);
  b.row(
    `Pay Mode  : ${params.payMode || "CASH"}`,
    `Cashier: ${params.cashier || "ADMIN"}`,
  );

  if (payModeUpper !== "CASH") {
    if (params.bankCode || params.bankName) {
      b.textLine(
        `Bank      : ${[params.bankCode, params.bankName].filter(Boolean).join(" - ")}`,
      );
    }
    if (params.chequeNo) {
      b.textLine(
        `Cheque No : ${params.chequeNo}  Date: ${params.chequeDate || ""}`,
      );
    }
  }

  if (params.remarks) {
    b.textLine(`Remarks   : ${params.remarks}`);
  }

  b.divider("-");
  b.textLine("Tran No        Tran Date    Amount Paid");
  b.divider("-");

  const items = Array.isArray(params.items) ? params.items : [];
  for (const it of items) {
    const tNo = String(it.tranNo || it.TranNo || "")
      .substring(0, 14)
      .padEnd(15, " ");
    const tDate = String(it.tranDate || it.TranDate || "")
      .substring(0, 10)
      .padEnd(12, " ");
    const pAmt =
      `$${Number(it.paidUp || it.amountToPay || it.amount || 0).toFixed(2)}`.padStart(
        15,
        " ",
      );
    b.textLine(`${tNo}${tDate}${pAmt}`);
    if (it.referenceNo || it.refNo) {
      b.textLine(`  Ref: ${it.referenceNo || it.refNo}`);
    }
  }

  b.divider("-");
  b.setBold(true);
  b.row(
    "Total Amount Paid :",
    `$${Number(params.totalAmount || 0).toFixed(2)}`,
  );
  b.setBold(false);
  b.divider("-");

  b.alignCenter();
  b.textLine("OFFICIAL RECEIPT");
  b.textLine("THANK YOU FOR YOUR PAYMENT");
  b.lineFeed(2);
  b.cutPaper();

  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: Expense Voucher Thermal Print (clsPrint.vb -> subPrintExpense_ups)
// ==============================================================================
function buildExpenseVoucher({
  company = {},
  expenseNo = "",
  date = new Date(),
  location = "",
  cashier = "",
  description = "",
  amount = 0,
  kickDrawer = false,
}) {
  const b = new ReceiptBuilder(42);
  if (kickDrawer) b.kickDrawer();

  b.alignCenter();
  b.setBold(true).textLine("EXPENSES").setBold(false);
  b.divider("-");

  b.setBold(true)
    .textLine(company.CompanyName || company.Name || "RETAIL SUPERMARKET")
    .setBold(false);
  if (company.Address1) b.textLine(company.Address1);
  if (company.Address2) b.textLine(company.Address2);
  const cityZip = [company.Country, company.PostalCode]
    .filter(Boolean)
    .join(" - ");
  if (cityZip) b.textLine(cityZip);
  const phoneFax = [
    company.TelNo ? `Ph : ${company.TelNo}` : "",
    company.Fax ? `Fax : ${company.Fax}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (phoneFax) b.textLine(phoneFax);
  if (company.GSTRegNo) b.textLine(`GST Registration No : ${company.GSTRegNo}`);

  b.divider("-");
  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row("Expense No", String(expenseNo || "").trim());
  b.row("Date", `${dateFormatted}   ${timeFormatted}`);
  b.row("Location", String(location || "").trim());
  b.row("Cashier", String(cashier || "").trim());

  b.divider("-");
  b.textLine("Description  :");
  const desc = String(description || "").trim();
  if (desc) {
    for (let i = 0; i < Math.min(desc.length, 120); i += 40) {
      b.textLine(desc.slice(i, i + 40));
    }
  }

  b.divider("-");
  b.setBold(true);
  b.row("Amount", Number(amount || 0).toFixed(2));
  b.setBold(false);
  b.divider("-");
  b.lineFeed(2);
  b.cutPaper();

  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: Hold Bill Slip (clsPrint.vb -> subPrintRecipt_Hold)
// ==============================================================================
function buildHoldSlip({
  company = {},
  billNo = "",
  date = new Date(),
  counter = "",
  cashier = "",
  items = [],
  grandTotal = 0,
}) {
  const b = new ReceiptBuilder(42);
  b.alignCenter();
  b.setBold(true)
    .setDoubleHeight(true)
    .textLine("HOLD BILL")
    .setDoubleHeight(false)
    .setBold(false);
  if (company.CompanyName) b.textLine(company.CompanyName);
  b.doubleDivider();

  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row(`Hold Bill : ${billNo}`, `Date: ${dateFormatted}`);
  b.row(`Terminal  : ${counter}`, `Time: ${timeFormatted}`);
  b.textLine(`Cashier   : ${cashier}`);
  b.divider("-");
  b.textLine("S.No Description            Qty     Amount");
  b.divider("-");

  let totalQty = 0;
  (items || []).forEach((item, idx) => {
    const sNo = String(idx + 1).padEnd(4, " ");
    const desc = String(item.description || item.Description || "")
      .substring(0, 20)
      .padEnd(20, " ");
    const qty = Number(item.qty || item.Qty || 1);
    totalQty += qty;
    const amt = Number(
      item.amount ??
        item.netAmount ??
        item.totalValue ??
        qty * Number(item.price || item.Price || 0),
    );
    b.textLine(
      `${sNo} ${desc} ${String(qty).padStart(4, " ")} ${amt.toFixed(2).padStart(11, " ")}`,
    );
  });

  b.divider("-");
  b.row(
    `Total Qty : ${totalQty}`,
    `Total : $${Number(grandTotal || 0).toFixed(2)}`,
  );
  b.lineFeed(2);
  b.cutPaper();
  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: STL Template (clsPrint.vb -> subPrintRecipt_STL)
// ==============================================================================
function buildSTLReceipt(params) {
  return buildItemReceipt(params, "STL");
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: Clear & Delete Details (clsPrint.vb -> subPrintClearAndDeleteDetails)
// ==============================================================================
function buildClearDeleteSlip({
  company = {},
  terminalCode = "",
  date = new Date(),
  shiftNo = 1,
  clearSales = [],
  deleteQty = 0,
  deleteAmount = 0,
}) {
  const b = new ReceiptBuilder(42);
  b.alignCenter();
  if (company.CompanyName)
    b.setBold(true).textLine(company.CompanyName).setBold(false);
  b.setBold(true).textLine("CLEAR AND DELETE DETAILS").setBold(false);
  b.doubleDivider();

  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row(`Terminal : ${terminalCode}`, `Date: ${dateFormatted}`);
  b.row(`Shift No : ${shiftNo}`, `Time: ${timeFormatted}`);

  b.divider("-");
  b.setBold(true).textLine("CLEAR SALES").setBold(false);
  let totalClear = 0;
  (clearSales || []).forEach((row) => {
    const inv = String(row.InvoiceNo || row.invoiceNo || "").trim();
    const amt = Number(row.NetTotal ?? row.netTotal ?? row.Amount ?? 0);
    totalClear += amt;
    b.row(inv || "CLEARED", amt.toFixed(2));
  });
  b.row("TOTAL CLEAR AMOUNT", `$${totalClear.toFixed(2)}`);

  b.divider("-");
  b.setBold(true).textLine("DELETED TRANSACTION").setBold(false);
  b.row("DELETE QTY", String(Number(deleteQty || 0)));
  b.row("DELETE AMOUNT", `$${Number(deleteAmount || 0).toFixed(2)}`);
  b.divider("-");
  b.lineFeed(2);
  b.cutPaper();
  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: Salesman Sales Summary (clsPrint.vb -> subPrintSalesManWiseSalesSummary)
// ==============================================================================
function buildSalesmanSummarySlip({
  company = {},
  terminalCode = "",
  date = new Date(),
  rows = [],
}) {
  const b = new ReceiptBuilder(42);
  b.alignCenter();
  if (company.CompanyName)
    b.setBold(true).textLine(company.CompanyName).setBold(false);
  b.setBold(true).textLine("SALESMAN SALES SUMMARY").setBold(false);
  b.doubleDivider();

  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row(`Terminal : ${terminalCode}`, `Date: ${dateFormatted}`);
  b.textLine(`Time     : ${timeFormatted}`);
  b.divider("-");
  b.row("Salesman", "Amount");
  b.divider("-");

  let total = 0;
  (rows || []).forEach((r) => {
    const name = String(
      r.SalesManName ||
        r.salesManName ||
        r.SalesManId ||
        r.salesManId ||
        "UNASSIGNED",
    )
      .trim()
      .slice(0, 26);
    const amt = Number(r.Amount ?? r.amount ?? r.NetTotal ?? 0);
    total += amt;
    b.row(name, amt.toFixed(2));
  });

  b.divider("-");
  b.setBold(true)
    .row("TOTAL SALES", `$${total.toFixed(2)}`)
    .setBold(false);
  b.lineFeed(2);
  b.cutPaper();
  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: X-Sales Dept Summary (clsPrint.vb -> subPrintXSales)
// ==============================================================================
function buildDeptSalesSummarySlip({
  company = {},
  terminalCode = "",
  cashier = "",
  date = new Date(),
  rows = [],
}) {
  const b = new ReceiptBuilder(42);
  b.alignCenter();
  if (company.CompanyName)
    b.setBold(true).textLine(company.CompanyName).setBold(false);
  b.setBold(true).textLine("DEPT SALES SUMMARY").setBold(false);
  b.doubleDivider();

  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row(`Terminal   : ${terminalCode}`, `Date: ${dateFormatted}`);
  b.row(`Cashier    : ${cashier}`, `Time: ${timeFormatted}`);
  b.divider("-");
  b.row("Department", "Qty      Amount");
  b.divider("-");

  let totalQty = 0;
  let totalAmt = 0;
  (rows || []).forEach((r) => {
    const dept = String(r.Department || r.DeptCode || r.department || "OTHER")
      .trim()
      .slice(0, 20);
    const qty = Number(r.Qty ?? r.qty ?? 0);
    const amt = Number(r.Amount ?? r.amount ?? 0);
    totalQty += qty;
    totalAmt += amt;
    b.row(
      `${dept.padEnd(20, " ")} ${String(qty).padStart(4, " ")}`,
      amt.toFixed(2),
    );
  });

  b.divider("-");
  b.setBold(true)
    .row(`TOTAL (${totalQty})`, `$${totalAmt.toFixed(2)}`)
    .setBold(false);
  b.lineFeed(2);
  b.cutPaper();
  return b.getBuffer();
}

// ==============================================================================
// JAVITH 19-12-2026,SuMu: Y-Sales Dept Detail (clsPrint.vb -> subPrintYSales)
// ==============================================================================
function buildDeptSalesDetailSlip({
  company = {},
  terminalCode = "",
  cashier = "",
  date = new Date(),
  rows = [],
}) {
  const b = new ReceiptBuilder(42);
  b.alignCenter();
  if (company.CompanyName)
    b.setBold(true).textLine(company.CompanyName).setBold(false);
  b.setBold(true).textLine("DEPT SALES DETAIL").setBold(false);
  b.doubleDivider();

  b.alignLeft();
  const { dateFormatted, timeFormatted } = formatReceiptDateTime(date);
  b.row(`Terminal   : ${terminalCode}`, `Date: ${dateFormatted}`);
  b.row(`Cashier    : ${cashier}`, `Time: ${timeFormatted}`);
  b.divider("-");

  let currentDept = "";
  let netQty = 0;
  let netTotal = 0;
  (rows || []).forEach((r) => {
    const dept = String(
      r.Department || r.DeptCode || r.department || "OTHER",
    ).trim();
    if (dept !== currentDept) {
      currentDept = dept;
      b.setBold(true).textLine(`[${dept}]`).setBold(false);
    }
    const desc = String(r.Description || r.description || "")
      .trim()
      .slice(0, 22);
    const qty = Number(r.Qty ?? r.qty ?? 0);
    const amt = Number(r.Amount ?? r.amount ?? 0);
    netQty += qty;
    netTotal += amt;
    b.row(`${desc} (${qty})`, amt.toFixed(2));
  });

  b.divider("-");
  b.setBold(true)
    .row(`NET TOTAL (${netQty})`, `$${netTotal.toFixed(2)}`)
    .setBold(false);
  b.lineFeed(2);
  b.cutPaper();
  return b.getBuffer();
}

module.exports = {
  ReceiptBuilder,
  buildSaleReceipt,
  buildSettlementReceipt,
  buildDayEndReceipt,
  buildCustomerReceivableReceipt,
  buildExpenseVoucher,
  buildHoldSlip,
  buildSTLReceipt,
  buildClearDeleteSlip,
  buildSalesmanSummarySlip,
  buildDeptSalesSummarySlip,
  buildDeptSalesDetailSlip,
  buildTemplate1Receipt,
  buildTemplate2Receipt,
  buildTemplate3Receipt,
};
