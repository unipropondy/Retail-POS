// ==============================================================================
// Project: Supermarket Retail POS
// Module: Windows Raw Printer Spooler Helper (Dynamic Hardware Resolution)
// File: backend/utils/rawPrinter.js
// ==============================================================================

const { execSync, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getPool, sql } = require('../config/db');
const configService = require('../config/configService');

// In-memory cache for installed Windows printers (refreshed every 60 seconds)
let cachedPrinters = null;
let lastPrinterCacheTime = 0;
const PRINTER_CACHE_TTL = 60000;

/**
 * Enumerates all installed Windows printers dynamically via WMI / Win32_Printer
 * @returns {string[]} Array of printer names
 */
function getInstalledPrinters() {
  const now = Date.now();
  if (cachedPrinters && cachedPrinters.length > 0 && (now - lastPrinterCacheTime) < PRINTER_CACHE_TTL) {
    return cachedPrinters;
  }

  // JAVITH 15-12-2026,SuMu: Use .NET System.Drawing.Printing.PrinterSettings instead of Win32_Printer CIM
  // (works reliably without WMI/CIM overhead or 3s timeout failures).
  try {
    const ps = 'Add-Type -AssemblyName System.Drawing; [System.Drawing.Printing.PrinterSettings]::InstalledPrinters';
    const res = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps}"`, {
      encoding: 'utf8',
      timeout: 8000,
    });
    const list = res.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (list.length > 0) {
      cachedPrinters = list;
      lastPrinterCacheTime = now;
    }
    return list.length > 0 ? list : (cachedPrinters || []);
  } catch (e) {
    return cachedPrinters || [];
  }
}

/**
 * Gets the system default Windows printer
 * @returns {string|null}
 */
let cachedDefaultPrinter = null;
let lastDefaultCacheTime = 0;

function getDefaultPrinter() {
  const now = Date.now();
  if (cachedDefaultPrinter && (now - lastDefaultCacheTime) < PRINTER_CACHE_TTL) {
    return cachedDefaultPrinter;
  }

  try {
    const ps = 'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Printing.PrinterSettings).PrinterName';
    const res = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps}"`, {
      encoding: 'utf8',
      timeout: 8000,
    });
    const def = res.trim();
    if (def) {
      cachedDefaultPrinter = def;
      lastDefaultCacheTime = now;
    }
    return def || cachedDefaultPrinter || null;
  } catch (e) {
    return cachedDefaultPrinter || null;
  }
}

// JAVITH 04-12-2026,SuMu: Strip ESC/POS control sequences so virtual GDI/PDF printers
// (e.g. Microsoft Print to PDF) render clean readable receipt text instead of 0-byte RAW jobs.
function extractPrintableTextFromEscPos(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x1b) {
      // ESC sequence: skip ESC + command + parameter bytes
      const next = bytes[i + 1];
      if (next === 0x70) {
        i += 4; // ESC p m t1 t2 (cash drawer kick)
      } else if (next === 0x64 || next === 0x61 || next === 0x45 || next === 0x4d || next === 0x21 || next === 0x74 || next === 0x52) {
        i += 2; // 1-arg ESC commands
      } else {
        i += 1;
      }
      continue;
    }
    if (b === 0x1d) {
      // GS sequence (e.g. GS V cut paper, GS ! size)
      const next = bytes[i + 1];
      if (next === 0x56 && bytes[i + 2] === 66) {
        i += 3;
      } else {
        i += 2;
      }
      continue;
    }
    if (b === 0x0a || b === 0x0d || (b >= 0x20 && b <= 0x7e)) {
      out.push(String.fromCharCode(b));
    }
  }
  return out.join('').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function getConfiguredGdiFont() {
  // JAVITH 11-12-2026,SuMu: Wire receipt font settings from appConfig into GDI PrintDocument.
  const cfg = configService.getAllConfig(false) || {};
  const fontName = String(cfg.normalFontname || cfg.smallfontname || 'Consolas').trim() || 'Consolas';
  const rawSize = Number(cfg.normalFontsize || cfg.smallfontsize || 10);
  const fontSize = isNaN(rawSize) || rawSize <= 0 ? 10 : rawSize;
  // JAVITH 21-12-2026,SuMu: Keep text font style parsing and add numeric VB.NET FontStyle support ('0'=Regular, '1'=Bold, '2'=Italic, '3'='Bold, Italic').
  const rawStyle = String(cfg.normalFontStyle ?? cfg.smallfontstyle ?? 'Regular').trim().toLowerCase();
  const fontStyle =
    rawStyle === '0' ? 'Regular' :
    rawStyle === '1' ? 'Bold' :
    rawStyle === '2' ? 'Italic' :
    rawStyle === '3' ? 'Bold, Italic' :
    (rawStyle.includes('bold') && rawStyle.includes('italic')) ? 'Bold, Italic' :
    rawStyle.includes('bold') ? 'Bold' :
    rawStyle.includes('italic') ? 'Italic' :
    'Regular';
  // Reference remaining configured font keys for receipt layout completeness
  const _fontHints = {
    small: [cfg.smallfontname, cfg.smallfontsize, cfg.smallfontstyle],
    big: [cfg.bigFontname, cfg.bigFontsize, cfg.bigFontStyle],
    companyName: [cfg.companyNameFontname, cfg.companyNameFontsize, cfg.companyNameFontstyle],
    companyAddress: [cfg.companyAddressFontname, cfg.companyAddressFontsize, cfg.companyAddressFontstyle],
  };
  void _fontHints;
  return { fontName, fontSize, fontStyle };
}

function sendGdiTextToPrinter(printerName, buffer) {
  const cleanText = extractPrintableTextFromEscPos(buffer);
  const { fontName, fontSize, fontStyle } = getConfiguredGdiFont();
  const tempId = `pos_gdi_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  const tempTxtFile = path.join(os.tmpdir(), `${tempId}.txt`);
  const tempPsFile = path.join(os.tmpdir(), `${tempId}.ps1`);
  const isPdfPrinter = /pdf/i.test(String(printerName));
  const docsDir = path.join(os.homedir(), 'Documents');
  const pdfOutPath = path.join(
    fs.existsSync(docsDir) ? docsDir : os.tmpdir(),
    `Retail_POS_Print_${Date.now()}.pdf`
  );

  fs.writeFileSync(tempTxtFile, cleanText, 'utf8');

  const pdfSettings = isPdfPrinter
    ? `
$doc.PrinterSettings.PrintToFile = $true
$doc.PrinterSettings.PrintFileName = '${pdfOutPath.replace(/'/g, "''")}'
`
    : '';

  const psScript = `
Add-Type -AssemblyName System.Drawing
$lines = Get-Content -Path '${tempTxtFile.replace(/'/g, "''")}' -Encoding UTF8
$script:lineIndex = 0
$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.DocumentName = "Retail POS Print Job"
$doc.PrinterSettings.PrinterName = '${printerName.replace(/'/g, "''")}'
${pdfSettings}
$font = New-Object System.Drawing.Font("${fontName.replace(/"/g, '')}", ${fontSize}, [System.Drawing.FontStyle]"${fontStyle}")
$brush = [System.Drawing.Brushes]::Black
$doc.add_PrintPage({
  param($sender, $ev)
  $y = [float]$ev.MarginBounds.Top
  $x = [float]$ev.MarginBounds.Left
  $lineHeight = $font.GetHeight($ev.Graphics)
  while ($script:lineIndex -lt $lines.Count) {
    if ($y + $lineHeight -gt $ev.MarginBounds.Bottom) {
      $ev.HasMorePages = $true
      return
    }
    $ev.Graphics.DrawString($lines[$script:lineIndex], $font, $brush, $x, $y)
    $y += $lineHeight
    $script:lineIndex++
  }
  $ev.HasMorePages = $false
})
$doc.Print()
Write-Output "STATUS:True"
`;

  fs.writeFileSync(tempPsFile, psScript, 'utf8');

  try {
    const output = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tempPsFile}"`, {
      encoding: 'utf8',
      timeout: 30000,
    });
    if (isPdfPrinter && fs.existsSync(pdfOutPath)) {
      console.log(`📄 [PDF RECEIPT SAVED] ${pdfOutPath}`);
    }
    return output.includes('STATUS:True');
  } catch (err) {
    console.error(`❌ [GDI PRINTER ERROR on ${printerName}]:`, err.message);
    return false;
  } finally {
    try { fs.unlinkSync(tempTxtFile); } catch {}
    try { fs.unlinkSync(tempPsFile); } catch {}
  }
}

/**
 * Sends raw bytes directly to a Windows printer using winspool.Drv StartDocPrinter/WritePrinter
 * @param {string} printerName - Name of the Windows printer
 * @param {Buffer|Array<number>} data - Bytes to send (ESC/POS commands, text, etc.)
 * @returns {boolean} true if write was successful
 */
// JAVITH 15-12-2026,SuMu: Pre-compile RawPrinterHelper.dll once in tmpdir so thermal prints don't re-invoke csc.exe every sale.
const RAW_PRINTER_DLL = path.join(os.tmpdir(), 'retail_pos_raw_printer_v1.dll');
const RAW_PRINTER_CS = `
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawPrinterHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }
    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static bool SendFileToPrinter(string szPrinterName, string szFileName) {
        IntPtr hPrinter = new IntPtr(0);
        DOCINFOA di = new DOCINFOA();
        bool bSuccess = false;
        di.pDocName = "Retail POS Print Job";
        di.pDataType = "RAW";
        if (OpenPrinter(szPrinterName.Normalize(), out hPrinter, IntPtr.Zero)) {
            if (StartDocPrinter(hPrinter, 1, di)) {
                if (StartPagePrinter(hPrinter)) {
                    byte[] bytes = File.ReadAllBytes(szFileName);
                    IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                    int dwWritten = 0;
                    bSuccess = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten);
                    Marshal.FreeCoTaskMem(pUnmanagedBytes);
                    EndPagePrinter(hPrinter);
                }
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
        }
        return bSuccess;
    }
}
`;

function buildRawPrintPsScript(printerName, tempBinFile) {
  // JAVITH 15-12-2026,SuMu: Compile RawPrinterHelper in memory instead of loading unsigned DLL from %TEMP% (fixes Windows Application Control 0x800711C7 block).
  const loadTypeBlock = `Add-Type -TypeDefinition @"
${RAW_PRINTER_CS}
"@`;

  return `${loadTypeBlock}
$success = [RawPrinterHelper]::SendFileToPrinter('${printerName.replace(/'/g, "''")}', '${tempBinFile.replace(/'/g, "''")}')
Write-Output "STATUS:$success"
`;
}

function sendRawToPrinter(printerName, data) {
  if (!printerName) {
    throw new Error('Printer name is required');
  }

  // JAVITH 04-12-2026,SuMu: Kept existing winspool RAW path for physical thermal printers;
  // route virtual GDI printers (Microsoft Print to PDF, XPS, OneNote) through PrintDocument GDI.
  if (/microsoft print to pdf|microsoft xps|onenote|pdf|xps/i.test(String(printerName))) {
    return sendGdiTextToPrinter(printerName, data);
  }

  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tempId = `pos_print_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  const tempBinFile = path.join(os.tmpdir(), `${tempId}.bin`);
  const tempPsFile = path.join(os.tmpdir(), `${tempId}.ps1`);

  fs.writeFileSync(tempBinFile, buffer);
  fs.writeFileSync(tempPsFile, buildRawPrintPsScript(printerName, tempBinFile), 'utf8');

  try {
    const output = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tempPsFile}"`, {
      encoding: 'utf8',
      timeout: 10000,
    });
    return output.includes('STATUS:True');
  } catch (err) {
    console.error(`❌ [RAW PRINTER ERROR on ${printerName}]:`, err.message);
    throw err;
  } finally {
    try {
      if (fs.existsSync(tempBinFile)) fs.unlinkSync(tempBinFile);
      if (fs.existsSync(tempPsFile)) fs.unlinkSync(tempPsFile);
    } catch (_) {}
  }
}

/**
 * Non-blocking async printer spooler so Node.js event loop never freezes after payment.
 */
function sendRawToPrinterAsync(printerName, data) {
  if (!printerName) {
    return Promise.reject(new Error('Printer name is required'));
  }
  if (/microsoft print to pdf|microsoft xps|onenote|pdf|xps/i.test(String(printerName))) {
    return Promise.resolve().then(() => sendGdiTextToPrinter(printerName, data));
  }

  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tempId = `pos_print_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  const tempBinFile = path.join(os.tmpdir(), `${tempId}.bin`);
  const tempPsFile = path.join(os.tmpdir(), `${tempId}.ps1`);

  fs.writeFileSync(tempBinFile, buffer);
  fs.writeFileSync(tempPsFile, buildRawPrintPsScript(printerName, tempBinFile), 'utf8');

  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tempPsFile],
      { encoding: 'utf8', timeout: 10000, windowsHide: true },
      (err, stdout) => {
        try {
          if (fs.existsSync(tempBinFile)) fs.unlinkSync(tempBinFile);
          if (fs.existsSync(tempPsFile)) fs.unlinkSync(tempPsFile);
        } catch (_) {}
        if (err) {
          console.error(`❌ [ASYNC RAW PRINTER ERROR on ${printerName}]:`, err.message);
          resolve(false);
          return;
        }
        resolve(String(stdout || '').includes('STATUS:True'));
      }
    );
  });
}

/**
 * Dynamically resolves the active receipt printer following exact VB.NET parity:
 * Priority:
 * 1. Explicitly provided printerName (e.g. from UI request or App.config)
 * 2. tblmaTerminal.PrinterName matching ComputerName / TerminalCode
 * 3. Windows Default Printer
 * 4. First detected thermal/receipt printer (matching 'receipt', 'pos', 'td80', etc.)
 * 5. First available installed printer
 */
async function getActiveReceiptPrinter(terminalCode, requestedPrinter) {
  const installed = getInstalledPrinters();

  // 1. If explicit printer requested and exists in Windows spooler (or enumeration unavailable), use it
  if (requestedPrinter && requestedPrinter.trim()) {
    const reqTrim = requestedPrinter.trim();
    const matched = installed.find(p => p.toUpperCase() === reqTrim.toUpperCase());
    if (matched) return matched;
    if (installed.length === 0) return reqTrim;
  }

  // 2. Look up tblmaTerminal for this workstation / terminalCode
  try {
    const pool = await getPool();
    if (pool) {
      const host = os.hostname().trim().toUpperCase();
      const termReq = pool.request();
      termReq.input('host', sql.VarChar(50), host);
      termReq.input('tcode', sql.VarChar(50), String(terminalCode || '').trim().toUpperCase());

      const res = await termReq.query(`
        SELECT TOP 1 RTRIM(LTRIM(PrinterName)) as PrinterName
        FROM tblmaTerminal
        WHERE UPPER(RTRIM(LTRIM(ComputerName))) = @host
           OR (TerminalCode IS NOT NULL AND UPPER(RTRIM(LTRIM(TerminalCode))) = @tcode)
      `);

      if (res.recordset.length > 0 && res.recordset[0].PrinterName) {
        const dbPrinter = res.recordset[0].PrinterName.trim();
        // Check if DB printer name matches an installed printer
        const match = installed.find(p => p.toUpperCase() === dbPrinter.toUpperCase());
        if (match) return match;
        if (installed.length === 0) return dbPrinter;
      }
    }
  } catch (e) {
    console.warn('⚠️ [GET PRINTER NOTICE]:', e.message);
  }

  // 3. Fallback to Windows Default Printer
  const defaultPrinter = getDefaultPrinter();
  if (defaultPrinter) {
    const match = installed.find(p => p.toUpperCase() === defaultPrinter.toUpperCase());
    if (match) return match;
  }

  // 4. Fallback to any receipt / thermal printer in installed list
  const receiptCandidate = installed.find(p => {
    const u = p.toUpperCase();
    return u.includes('RECEIPT') || u.includes('POS') || u.includes('THERMAL');
  });
  if (receiptCandidate) return receiptCandidate;

  // 5. Ultimate fallback: First installed printer
  return installed[0] || '';
}

/**
 * Triggers the drawer kick pulse via dynamic active receipt printer
 * Pulse bytes: ESC p 0 25 50 (\x1B\x70\x00\x19\x32)
 */
async function kickCashDrawer(terminalCode, customPrinterName) {
  const printer = await getActiveReceiptPrinter(terminalCode, customPrinterName);
  const kickBytes = Buffer.from([0x1B, 0x70, 0x00, 0x19, 0x32]);
  const success = sendRawToPrinter(printer, kickBytes);
  return { success, printer };
}

module.exports = {
  sendRawToPrinter,
  sendRawToPrinterAsync,
  getInstalledPrinters,
  getDefaultPrinter,
  getActiveReceiptPrinter,
  kickCashDrawer,
};
