# frmPos1.vb migration review

The reference is RetailPOS_SG/RetailPOS_SG/RetailPOS/POS/frmPos1.vb. This index covers 193 routine declarations in the reviewed copy. Each line number points to a declaration. The files are review targets. Inclusion here does not establish that a routine is implemented or tested. DB=OLD branches are NOT APPLICABLE - DB=OLD ONLY.

## Checks performed

| Source lines | App result | Evidence |
|---|---|---|
| 3384–3505 | Grid forwards RoundDown to the same rules used at checkout. The unusual negative ten-cent result is intentional. | All cent endings from 106.00 through 106.99 in both directions, including disabled rounding. Absorb tested as a helper only. |
| 4173–4226 | Total shows the sum of charged rows. Disc shows the bill discount. Line discounts remain on individual rows. | Calculation test with both discounts. Screen layout unverified. |
| 6540–6567, 7127–7156, 7335–7378, 7891–7925 | Missing F2/F6/F7 rows require approval. F7 no longer clears an occupied cart. Manual Hold stays manual after approval. | Mocked route tests and static UI review. |
| 7157–7269, 9175–9269 | Both discount entry points check for rows and negative subtotal. | Static review. The app retains the negative subtotal guard on the keyboard too. |
| 8079–8153, 8332–8438 | F9, END and PgDn are separate from F11. Standalone mode checks for pending uploads before settlement. | Read-only permission counts, mocked permission tests and checkout tests. No actual payout or settlement. |
| 9830–9926 | Deposit rows are rejected before removal confirmation. | Static review. |

## Remaining verification

- The app still honors explicit disabled permission rows and its administrator path. The VB NEW query only checks row existence. UI permission checks do not constitute server-side enforcement of each direct API call.
- Verify discounts, hold/release, manager approval, rapid taps, restore and settlement on an isolated till. Check the grid, saved invoice, stock, tax and printer together. No production transaction was used.
- Verify Ctrl+F5 redemption, Ctrl+F8 home delivery, Ctrl+D delivery pricing and the NAL booking report. The standard key actions are not evidence of modifier-key support.
- Validate serial and batch handling, vouchers, member points, credit sales, multi-terminal stock races and offline synchronization against actual procedure outputs. The form calls external classes whose internals are outside the sole-form rule.
- Printer layouts, scale, drawer, NETS and display hardware require device testing. The source form delegates printing. Method names alone cannot verify printed layout.
- Retain the app's incremental temporary cart synchronization and transaction safeguards. Do not infer a need for delete-and-reinsert persistence from SaveTempBill.

## Routine index

### Startup and terminal

auth.js, terminalFlags.js, pos_billing.tsx

- 222  `btn_Exit_Click`
- 230  `SendMessage`
- 232  `frmPos_Load`
- 415  `AddButtonsToPanel9`
- 519  `NewButton_Click`
- 526  `fncLoadImage`
- 570  `subGetCashierPermission`

### Restore and display

tempCartSyncService.js, stockDisplay.ts, pos_billing.tsx

- 730  `LoadTempBill`
- 803  `fncGetData`
- 822  `SubGetTerminal`
- 869  `subLoadLastBill`
- 902  `loadWatermark`
- 910  `SetWaterMark`
- 917  `GetPath`

### Touch items and groups

inventory.js, pos_billing.tsx

- 934  `subLoadItemGroup`
- 1013  `subLoadItemListesByItemListGroup`
- 1158  `subNextButton`
- 1174  `subNext_Click`
- 1178  `subItemList_Click`
- 1191  `subPrevButton`
- 1207  `subPrevious_Click`
- 1211  `subDisghGroup_Click`
- 1223  `subIGPrevButton`
- 1239  `subIGNextButton`
- 1254  `subPreviousIG_Click`
- 1258  `subNextIG_Click`
- 1262  `Panel3_Click`
- 1277  `btn_close_Click`

### Tender and item entry

posItemService.js, inventory.js, cartRoutes.js

- 1283  `btn_Tender_Click`
- 1286  `txtBarcode_Leave`
- 1298  `subGetQtyFromItemCode`
- 1314  `subGetBarcode`
- 1330  `subGetCartonBarcode`
- 1358  `subGetSerialNo`
- 1372  `subGetBreak`
- 1383  `subGetinventory`

### Checkout and rewards

cartRoutes.js, memberRoutes.js, PosPaymentModal.tsx

- 1842  `subCommit`
- 1886  `fncGetNextInvoiceNo`
- 1905  `fnFindMemberRewardPoint`
- 1912  `fnMemberRewardPointByMemberType`

### Invoice, stock, tender and saving

cartRoutes.js, checkoutTender.js, checkoutVouchers.js

- 2036  `fncHeaderSave`
- 2148  `fncDetailSave`
- 2300  `fncChkNegativeStock`
- 2501  `fncPaymodeDetailSave`
- 2761  `fncMemberSave`
- 2800  `fncBatchSave`
- 2829  `fncSerialSave`
- 2854  `fncUploadVoucherpaymentToHQ`
- 2972  `subSave`
- 3076  `fnFindMemberSavings`
- 3096  `fncDisplayPaymode`
- 3109  `fncSaveMemberSavings`

### Printing

printRoutes.js, receiptBuilder.js

- 3243  `subPrintReceipt_PD`
- 3332  `subReceiptReportPrint`
- 3372  `subReceiptOnOff`

### Net rounding

billingCalcService.js, posCalc.ts

- 3384  `subRoundOffNetTotal`
- 3417  `fncGetFivCentsRndOf`

### SKU and stock display

posItemService.js, stockDisplay.ts, pos_billing.tsx

- 3506  `QuickInventory`
- 3644  `txtInventoryCode_Leave`

### Hold and customer display

holdRoutes.js, displayService.js

- 3941  `cmdHoldCancel_Click`
- 3951  `cmdHoldOK_Click`
- 3966  `subClearDetail`
- 4048  `fncDisplaySave`
- 4108  `subDisplayHeader`

### Totals, GST and offers

billingCalcService.js, promotionService.js, memberRoutes.js

- 4173  `subCalcTotal`
- 4227  `subGetGSTAmount`
- 4248  `BreakPriceCalc`
- 4255  `fncBreakPrice`
- 4267  `subMemberPriceDiscount`
- 4283  `subMemberDiscountBrandWiseForItem`
- 4322  `fnFindMemberBrandDiscount`
- 4349  `fncMemberDiscountAllowed`
- 4364  `subGetMemberPrice`
- 4437  `subReCalcDetailGST`

### Grid, offers and temporary rows

cartRoutes.js, promotionService.js, tempCartSyncService.js

- 4807  `subAddtoGrid`
- 5516  `subClearDiscount`
- 5531  `subGetDiscountPairPrice`
- 5711  `SaveTempBill`
- 5752  `subReverseDiscountPairPrice`
- 5789  `subFormatAmount`
- 5805  `subGetDiscountPrice`

### Price, scale and quantity

pos_billing.tsx, scaleService.js, priceChangeRoutes.js

- 5955  `subCalcAmount`
- 5997  `subPriceChange`
- 6016  `txtInventoryCode_KeyDown`
- 6027  `txtQty_GotFocus`
- 6093  `fncGetWeightfromWeighingScale`
- 6136  `SendDatatoWeighmachine`
- 6146  `mscNets_ONcomm`
- 6156  `txtQty_KeyPress`
- 6168  `txtQty_Leave`
- 6255  `txtQty_LostFocus`
- 6259  `txtQty_TextChanged`
- 6282  `txtPrice_TextChanged`
- 6374  `txtPrice_Leave`
- 6458  `txtPrice_KeyPress`
- 6464  `txtSalesMan_Leave`
- 6515  `frmPos_PaddingChanged`

### Permissions, voids and summary

cartRoutes.js, posClearRoutes.js, tempCartSyncService.js

- 6519  `btn_Delete_Click`
- 6540  `fncGetCashierPermission`
- 6568  `Savesummarytemp`
- 6632  `subVoidItem`
- 6723  `subVoidBatch`
- 6734  `subVoidSerialNo`
- 6745  `fncDeleteLogSave`

### Clear and customer display

posClearRoutes.js, displayService.js

- 6813  `subClearScreen`
- 6838  `SubCustomerDisplay`
- 6847  `subClearHeader`
- 6914  `subGetLastInvoiceDetails`
- 6931  `subClearMemberVariables`
- 6956  `SubGetClearInvoiceno`
- 6968  `fncClearHeaderSave`
- 7012  `fncClearDetailSave`
- 7103  `SubClearLog`
- 7127  `btn_Clear_Click`

### Discounts, price and bill lookup

DiscountModal.tsx, priceChangeRoutes.js, billRoutes.js

- 7157  `btn_Discount_Click`
- 7270  `btn_PriceChange_Click`
- 7296  `btn_ViewBill_Click`

### Hold and release

holdRoutes.js, holdPricing.js, HoldModals.tsx

- 7335  `btn_Hold_Click`
- 7379  `fncHoldHeaderSave`
- 7420  `fncHoldDetailSave`
- 7526  `fncHoldBatchDetailSave`
- 7554  `fncHoldSerialNoDetailSave`
- 7578  `subGetHold`
- 7604  `subSalesHold`
- 7682  `subSalesRelease`
- 7702  `subGetMemberDetail`
- 7761  `subReleaseSalesHeader`
- 7788  `subReleaseSalesDetail`
- 7846  `subReleaseSalesBatchDetail`
- 7868  `subReleaseSalesSerialNoDetail`
- 7888  `lblNetTotal_Click`
- 7891  `btn_Release_Click`
- 7926  `subShowHold`
- 7940  `subShowRelease`
- 7952  `cmdHoldOK_Click_1`
- 7966  `cmdHoldCancel_Click_1`

### Print, void, exchange, Auto and search

pos_billing.tsx, billRoutes.js, searchRoutes.js

- 7977  `btn_PRChange_Click`
- 8003  `Button1_Click`
- 8007  `btn_PrintOn_Click`
- 8022  `btn_PrintOff_Click`
- 8037  `btn_Reprint_Click`
- 8046  `btn_VoidBill_Click`
- 8079  `btn_Exchange_Click`
- 8108  `subActivateExchange`
- 8121  `btn_Auto_Click`
- 8154  `subAutoManual`
- 8175  `btn_Search_Click`
- 8199  `subGetItem`

### Drawer, payment change and refund

cashDrawerRoutes.js, paymodeChangeRoutes.js, cashRefundAccess.js

- 8215  `btn_CashDrawer_Click`
- 8271  `subCashdrawerLog`
- 8287  `btn_PaymodeChange_Click`
- 8332  `btn_Refund_Click`
- 8380  `subRefund`

### Shift, expense, salesperson and day end

settlementRoutes.js, expenseRoutes.js, salesmanService.js

- 8392  `btn_Settlement_Click`
- 8440  `btn_HoldList_Click`
- 8449  `btn_Expenses_Click`
- 8478  `btn_SalesMan_Click`
- 8557  `btn_DayEndReport_Click`
- 8618  `subReceiptReportPrintSet`

### Membership and delivery

memberRoutes.js, pos_billing.tsx

- 8698  `subGetMember`
- 8748  `btn_Member_Click`
- 8840  `lblHD_Click`
- 8879  `btnKeyboard_Click`

### Repeat, shortcuts and discount

pos_billing.tsx, discountRoutes.js

- 8888  `subRepeatItem`
- 8908  `frmPos_KeyDown`
- 9175  `subDiscount`

### Delivery, NETS and tender

pos_billing.tsx, PosPaymentModal.tsx

- 9271  `btn_Delivery_Click`
- 9298  `btn_Nets_Click`
- 9355  `subPOSRoundOff`
- 9378  `subTenderDisplay`
- 9387  `RoundUD`

### Delivery, terminal and upload

pos_billing.tsx, offlineService.js

- 9409  `btnHDok_Click`
- 9474  `btnHDCancel_Click`
- 9482  `btnHDSearch_Click`
- 9517  `frmPos_Activated`
- 9528  `txtQty_HandleCreated`
- 9532  `btn_Terminal_Click`
- 9536  `cmdDetails_Click`
- 9540  `btn_reedem_Click`
- 9544  `btn_Reset_Click`
- 9590  `btn_upload_Click`
- 9598  `Button3_Click`

### Tender buttons

PosPaymentModal.tsx, paymode.js, pos_billing.tsx

- 9621  `btnnets_Click`
- 9777  `btn_cash_Click`
- 9801  `btn_paymode4_ChangeUICues`
- 9805  `btn_paymode4_Click`

### Quantity actions and price check

cartRoutes.js, pos_billing.tsx

- 9830  `BtnPlus_Click`
- 9855  `BtnPricecheck_Click`
- 9890  `BtnDeduct_Click`
- 9927  `fncMinusLogSave`
- 10014  `frmPos1_MinimumSizeChanged`
- 10018  `Label11_Click`
- 10022  `Label25_Click`
