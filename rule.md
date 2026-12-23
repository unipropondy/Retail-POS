# Retail-POS Engineering & Execution Rules

This file defines mandatory rules **before**, **during**, and **after** every code or database-related task in `Retail-POS` so multi-shop deployments, legacy SQL Server compatibility, and team traceability stay intact.

---

## 1. BEFORE Execution (Pre-Checks & Hard Locks)

1. **No Database Schema or Stored Procedure Edits (Strict Lock)**
   - **NEVER** execute or propose `ALTER TABLE`, `DROP TABLE`, `CREATE TABLE`, `TRUNCATE TABLE`, column renames, or constraint changes on SQL Server.
   - **NEVER** execute or propose `ALTER PROCEDURE`, `CREATE PROCEDURE`, `DROP PROCEDURE`, `ALTER VIEW`, or trigger edits in SQL Server.
   - Work strictly with existing tables, views, and verified stored procedures.

2. **No `ERP_` Prefixed Stored Procedures or Tables**
   - **NEVER** add, call, or depend on any stored procedure or table with `ERP_` in its name unless explicitly instructed for an `ERP_` legacy path. Use verified active non-ERP POS objects only.

3. **No Hardcoded Multi-Shop Fallbacks (`'HQ'`, `'UPS'`, `'HQ-POS-01'`)**
   - Do **not** introduce or rely on hardcoded shop/user fallbacks like `locationCode = 'HQ'`, `cashierId = 'UPS'`, or `'HQ-POS-01'` inside business/checkout logic.
   - Always resolve shop/branch `LocationCode` dynamically from the active session or DB company/terminal setup (`tblMaTerminal.LocationCode` / `tblMaCompany.LocationCode`), and require a real logged-in `cashierId` and `terminalCode` (return validation error `400` if missing rather than silently attributing another shop or cashier).

4. **Check both codebases against `frmPos1.vb` only**
   - Inspect existing React Native (`frontend/`), Node backend (`backend/`), and VB.NET reference (`RetailPOS_SG`) + SQL SP definitions (read-only) before changing payment, stock, tax, member, or A/R behavior.
   - Use `RetailPOS_SG\RetailPOS_SG\RetailPOS\POS\frmPos1.vb` as the sole POS behavior reference. Follow common logic and DB=NEW branches only. Mark OLD-only branches as `NOT APPLICABLE – DB=OLD ONLY`. Standalone operation is separate from database mode.
   - Trace each affected cashier action through UI, backend, persistence and output. Test both success and failure paths. Cite the verified routine and record any unresolved differences. Historical citations are not evidence of current behavior.

---

## 2. DURING Execution (Code Editing & Commenting Standards)

1. **Always Add `//` Comments When Changing Existing Code**
   - When modifying any existing code block, add clear `//` comments explaining:
     - **What existing behavior/SP/rule we kept**, and
     - **What was changed and why**.
   - Do **not** silently delete important logic or remove existing comments/docstrings unrelated to your change.

2. **Mandatory Source & Author Attribution Comments (`JAVITH` / `Bavani` / `SuMu`)**
   - Tag every important feature, parity port, or logic change with author/source date and `,SuMu` using `DD-MM-YYYY`:
     - If added/changed from **Javith**:
       ```js
       // JAVITH <DD-MM-YYYY>,SuMu: <concise summary of change & what existing behavior was kept>
       ```
       (Example: `// JAVITH 02-12-2026,SuMu: ...`)
     - If added/changed from **Bavani** (always use Bavani's name when she makes or provides the change):
       ```js
       // Bavani <DD-MM-YYYY>,SuMu: <concise summary of change & what existing behavior was kept>
       ```
       (Example: `// Bavani 02-12-2026,SuMu: ...`)
     - If combined/joint:
       ```js
       // JAVITH <DD-MM-YYYY>,SuMu, Bavani <DD-MM-YYYY>,SuMu: <concise summary>
       ```
   - When porting from the VB.NET POS (`RetailPOS_SG`), identify the `frmPos1.vb` routine and existing SQL procedure when applicable.

3. **Safety & Compatibility**
   - Keep transactional boundaries intact (`sql.Transaction` -> commit/rollback).
   - Never expose or hardcode DB passwords or API keys in committed code.

---

## 3. AFTER Execution (Verification & Sign-Off Checklist)

Before finishing any task, verify and report:

1. **Rule Compliance Audit**
   - Confirm zero `ALTER TABLE` / `ALTER PROCEDURE` / DDL scripts were run or added.
   - Confirm zero `ERP_` SPs/tables were introduced.
   - Confirm zero new hardcoded `'HQ'` / `'UPS'` shop/user fallbacks were added.
   - Confirm important changes have `//` comments explaining what was kept + `JAVITH <DD-MM-YYYY>,SuMu` / `Bavani <DD-MM-YYYY>,SuMu` tags (using `Bavani` whenever she is the author/source).

2. **Code & Static Checks**
   - Backend JS edits: run `node -c <edited-file.js>`.
   - Frontend TypeScript/Expo edits: run `npx tsc --noEmit` (and `npx expo lint` if configured) inside `frontend/`.

3. **Safe Database Verification**
   - Any checkout/payment/stock/A/R SQL test against the live database **must** roll back its SQL transaction (`rollback()`) unless the user explicitly asks to commit a test record, so invoice counters (`NextInvoiceNo`) and stock balances are never polluted.
