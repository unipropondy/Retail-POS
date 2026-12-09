// ==============================================================================
// Author: JAVITH, BAVANI
// Project: Supermarket Retail POS
// Module: Customer Receivable Payment Entry Screen (frmCustomerReceiveEntry.vb Parity)
// File: frontend/src/components/CustomerReceiveEntryModal.tsx
// Description: Modern, cohesive UI matching the Supermarket POS Design System:
//              - Perfectly aligned controls across Receipt Information & Payment Information
//              - Proper minWidth, fixed calendar button width, and non-clipping text inputs
//              - High-density, pixel-aligned Receivable Invoices Data Table
//              - Amount To Pay input with Full checkbox & Select All toggle
//              - Summary totals bar aligned with table columns
//              - Polished Action Buttons: [ 🖨️ Reprint ] [ 🔄 Clear ] [ 💾 Save Receipt ]
// ==============================================================================

import React, { useState, useEffect, useRef } from "react";
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";

export interface InvoiceLineItem {
  TranNo: string;
  TranDate: string;
  TranType: string;
  ReferenceNo: string;
  ReferenceDate: string;
  CustomerCode: string;
  CustomerName: string;
  TAmt: number;
  PAmt: number;
  BAmt: number;
  STranAmt: number;
  AmtToPay: number;
  AmtToPayInput?: string;
  Remarks?: string;
  CurrCode?: string;
  CurrRate?: number;
  FTranAmt?: number;
  isFull?: boolean;
}

interface PaymodeOption {
  PayMode: string;
  Description: string;
}

interface BankOption {
  BankCode: string;
  Description: string;
}

interface CustomerReceiveEntryModalProps {
  visible: boolean;
  onClose: () => void;
  onSaveSuccess: () => void;
  apiUrl: string;
  customerCode: string;
  customerName?: string;
  primaryColor?: string;
  cashierId?: string;
  terminalCode?: string;
}

export default function CustomerReceiveEntryModal({
  visible,
  onClose,
  onSaveSuccess,
  apiUrl,
  customerCode,
  customerName = "",
  primaryColor = "#881337", // Matching Reference Screenshot 1 Maroon
  cashierId = "UPS",
  terminalCode = "HQ-POS-01",
}: CustomerReceiveEntryModalProps) {
  const [invoices, setInvoices] = useState<InvoiceLineItem[]>([]);
  const [paymodes, setPaymodes] = useState<PaymodeOption[]>([]);
  const [banks, setBanks] = useState<BankOption[]>([]);

  // Receipt Information Fields
  const [receiptNo, setReceiptNo] = useState<string>("");
  const [receiptDate, setReceiptDate] = useState<string>(getFormattedCurrentDate());
  const [refBillNo, setRefBillNo] = useState<string>("");
  const [remarks, setRemarks] = useState<string>("");

  // Payment Information Fields
  const [selectedPaymode, setSelectedPaymode] = useState<string>("CASH");
  const [selectedBankCode, setSelectedBankCode] = useState<string>("CASH");
  const [bankName, setBankName] = useState<string>("CASH ACCOUNT");
  const [chequeNo, setChequeNo] = useState<string>("CASH");
  const [chequeDate, setChequeDate] = useState<string>(getFormattedCurrentDate());
  const [paymentAmount, setPaymentAmount] = useState<string>("0.00");

  // Grid Selection
  const [selectedRowIndex, setSelectedRowIndex] = useState<number>(0);
  const [selectAll, setSelectAll] = useState<boolean>(false);

  // Dropdown UI states
  const [showPaymodeDropdown, setShowPaymodeDropdown] = useState<boolean>(false);
  const [showBankDropdown, setShowBankDropdown] = useState<boolean>(false);

  // Status & Loaders
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [reprinting, setReprinting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [successMsg, setSuccessMsg] = useState<string>("");

  // Reprint Dialog State
  const [showReprintDialog, setShowReprintDialog] = useState<boolean>(false);
  const [reprintInputNo, setReprintInputNo] = useState<string>("");

  function getFormattedCurrentDate(): string {
    const d = new Date();
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  }

  useEffect(() => {
    if (visible && customerCode) {
      resetForm();
      fetchNextReceiptNumber();
      loadInvoices();
      loadPaymodesAndBanks();
    }
  }, [visible, customerCode]);

  // Handle ESC key on Web desktop
  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible, onClose]);

  const resetForm = () => {
    setErrorMsg("");
    setSuccessMsg("");
    setReceiptDate(getFormattedCurrentDate());
    setRefBillNo("");
    setRemarks("");
    setSelectedPaymode("CASH");
    setSelectedBankCode("CASH");
    setBankName("CASH ACCOUNT");
    setChequeNo("CASH");
    setChequeDate(getFormattedCurrentDate());
    setPaymentAmount("0.00");
    setSelectedRowIndex(0);
    setSelectAll(false);
    setShowPaymodeDropdown(false);
    setShowBankDropdown(false);
  };

  const fetchNextReceiptNumber = async () => {
    try {
      const res = await fetch(`${apiUrl}/api/customer-receipts/next-number`);
      const data = await res.json();
      if (res.ok && data.success && data.receiptNo) {
        setReceiptNo(data.receiptNo);
        setReprintInputNo(data.receiptNo);
      }
    } catch (err: any) {
      console.warn("Could not fetch next receipt number:", err.message);
    }
  };

  const loadInvoices = async () => {
    try {
      setLoading(true);
      setErrorMsg("");
      const res = await fetch(`${apiUrl}/api/customer-receipts/invoices/${encodeURIComponent(customerCode)}`);
      const data = await res.json();
      if (res.ok && data.success) {
        const mapped = (data.invoices || []).map((inv: any) => ({
          ...inv,
          AmtToPay: 0,
          AmtToPayInput: "0.00",
          isFull: false,
        }));
        setInvoices(mapped);
      } else {
        setErrorMsg(data.message || "Failed to load customer outstanding invoices.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Network error loading invoices.");
    } finally {
      setLoading(false);
    }
  };

  const loadPaymodesAndBanks = async () => {
    try {
      const res = await fetch(`${apiUrl}/api/customer-receipts/paymodes-banks`);
      const data = await res.json();
      if (res.ok && data.success) {
        setPaymodes(data.paymodes || []);
        setBanks(data.banks || []);
      }
    } catch (err: any) {
      console.warn("Paymode load error:", err.message);
    }
  };

  const handlePaymodeSelect = (pm: string) => {
    setSelectedPaymode(pm);
    setShowPaymodeDropdown(false);
    if (pm === "CASH") {
      setSelectedBankCode("CASH");
      setBankName("CASH ACCOUNT");
      setChequeNo("CASH");
    } else {
      if (banks.length > 0) {
        const b = banks[0];
        setSelectedBankCode(b.BankCode);
        setBankName(b.Description);
      }
      setChequeNo("");
    }
  };

  const handleBankSelect = (bCode: string) => {
    setSelectedBankCode(bCode);
    setShowBankDropdown(false);
    const found = banks.find((b) => b.BankCode === bCode);
    setBankName(found ? found.Description : bCode);
  };

  // Full checkbox toggle per row
  const handleToggleFull = (index: number) => {
    const updated = invoices.map((row, idx) => {
      if (idx !== index) return row;
      const newFull = !row.isFull;
      const newAmt = newFull ? row.BAmt : 0;
      return {
        ...row,
        isFull: newFull,
        AmtToPay: newAmt,
        AmtToPayInput: newAmt > 0 ? newAmt.toFixed(2) : "0.00",
      };
    });
    setInvoices(updated);
    setSelectedRowIndex(index);

    const isAll = updated.length > 0 && updated.every((r) => r.isFull);
    setSelectAll(isAll);

    // Sync total to payment info amount
    const newTotal = updated.reduce((acc, r) => acc + (Number(r.AmtToPay) || 0), 0);
    setPaymentAmount(newTotal.toFixed(2));
  };

  // Manual Amount To Pay entry per row (independent of Full checkbox)
  const handleAmountToPayChange = (index: number, valText: string) => {
    const targetRow = invoices[index];
    if (!targetRow) return;

    // Filter characters to allow numbers and decimal point
    const sanitized = valText.replace(/[^0-9.]/g, '');
    const num = parseFloat(sanitized) || 0;
    let finalAmt = num;

    if (num > targetRow.BAmt) {
      setErrorMsg(`Amount to pay cannot exceed balance due ($${targetRow.BAmt.toFixed(2)}) for ${targetRow.TranNo}`);
      finalAmt = targetRow.BAmt;
    } else {
      setErrorMsg("");
      finalAmt = Math.max(0, num);
    }

    const updated = invoices.map((row, idx) => {
      if (idx !== index) return row;
      return {
        ...row,
        AmtToPay: finalAmt,
        AmtToPayInput: sanitized,
        // Keep checkbox state independent: do NOT change isFull
        isFull: row.isFull,
      };
    });

    setInvoices(updated);
    setSelectedRowIndex(index);

    // Sync total to payment info amount
    const newTotal = updated.reduce((acc, r) => acc + (Number(r.AmtToPay) || 0), 0);
    setPaymentAmount(newTotal.toFixed(2));
  };

  // Select All checkbox toggle
  const handleToggleSelectAll = () => {
    const newSelectAll = !selectAll;
    setSelectAll(newSelectAll);
    const updated = invoices.map((inv) => ({
      ...inv,
      isFull: newSelectAll,
      AmtToPay: newSelectAll ? inv.BAmt : 0,
      AmtToPayInput: newSelectAll ? inv.BAmt.toFixed(2) : "0.00",
    }));
    setInvoices(updated);

    const newTotal = updated.reduce((acc, r) => acc + (Number(r.AmtToPay) || 0), 0);
    setPaymentAmount(newTotal.toFixed(2));
  };

  const totalAmountToPay = invoices.reduce((acc, row) => acc + (Number(row.AmtToPay) || 0), 0);
  const totalBalanceAmount = invoices.reduce((acc, row) => acc + (Number(row.BAmt) || 0), 0);
  const totalRemainingBalance = Math.max(0, totalBalanceAmount - totalAmountToPay);

  // Clear button action
  const handleClear = () => {
    resetForm();
    fetchNextReceiptNumber();
    loadInvoices();
  };

  // Save button action (Full transaction commit/rollback workflow)
  const handleSave = async () => {
    const enteredAmount = parseFloat(paymentAmount) || 0;
    const itemsToPay = invoices.filter((row) => Number(row.AmtToPay) > 0);

    if (itemsToPay.length === 0 || totalAmountToPay <= 0) {
      setErrorMsg("Please specify Amount To Pay greater than zero for at least one invoice.");
      return;
    }

    if (enteredAmount <= 0) {
      setErrorMsg("Payment Amount must be greater than zero.");
      return;
    }

    if (Math.abs(enteredAmount - totalAmountToPay) > 0.01) {
      setErrorMsg(
        `Payment Amount ($${enteredAmount.toFixed(2)}) must equal Total Amount To Pay ($${totalAmountToPay.toFixed(2)}).`
      );
      return;
    }

    if (selectedPaymode !== "CASH" && !chequeNo.trim()) {
      setErrorMsg("Please enter Cheque / Reference No for non-cash payment.");
      return;
    }

    try {
      setSaving(true);
      setErrorMsg("");
      setSuccessMsg("");

      const payload = {
        customerCode,
        customerName: customerName || (invoices[0]?.CustomerName || ""),
        receiptDate: receiptDate,
        payMode: selectedPaymode,
        bankCode: selectedBankCode,
        bankName,
        chequeNo,
        chequeDate,
        totalAmount: totalAmountToPay,
        refBillNo,
        remarks,
        cashierId,
        terminalCode,
        items: itemsToPay.map((row) => ({
          tranNo: row.TranNo,
          tranDate: row.TranDate,
          tranType: row.TranType,
          referenceNo: row.ReferenceNo,
          referenceDate: row.ReferenceDate,
          tranAmt: row.TAmt,
          paidAmt: row.PAmt,
          amountToPay: row.AmtToPay,
          balanceAmt: Math.max(0, row.BAmt - row.AmtToPay),
          currCode: row.CurrCode || "SGD",
          currRate: row.CurrRate || 1,
          fTranAmt: row.FTranAmt || row.TAmt,
        })),
      };

      const res = await fetch(`${apiUrl}/api/customer-receipts/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setReceiptNo(data.receiptNo);
        setSuccessMsg(`Receipt ${data.receiptNo} saved and spooled successfully ($${totalAmountToPay.toFixed(2)})!`);
        setTimeout(() => {
          onSaveSuccess();
          onClose();
        }, 1500);
      } else {
        setErrorMsg(data.message || "Failed to save customer receipt.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Network error while saving customer receipt.");
    } finally {
      setSaving(false);
    }
  };

  // Reprint button action
  const handleReprint = async (targetReceiptNo?: string) => {
    const numToReprint = (targetReceiptNo || receiptNo || reprintInputNo).trim();
    if (!numToReprint) {
      setShowReprintDialog(true);
      return;
    }

    try {
      setReprinting(true);
      setErrorMsg("");
      setSuccessMsg("");

      const res = await fetch(`${apiUrl}/api/customer-receipts/reprint`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receiptNo: numToReprint,
          terminalCode,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setSuccessMsg(`Receipt [${numToReprint}] reprinted successfully!`);
        setShowReprintDialog(false);
        setTimeout(() => setSuccessMsg(""), 3500);
      } else {
        setErrorMsg(data.message || "Failed to reprint receipt.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Network error while reprinting receipt.");
    } finally {
      setReprinting(false);
    }
  };

  // JAVITH 08-12-2026,SuMu: Changed CustomerReceiveEntryModal to full-screen layout per user request.
  return (
    <Modal visible={visible} transparent={false} animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          {/* Header Bar - Consistent with Screenshot 1 Maroon */}
          <View style={[styles.headerBar, { backgroundColor: primaryColor }]}>
            <View style={styles.headerLeft}>
              <MaterialCommunityIcons name="receipt-text-check" size={24} color="#FFFFFF" style={{ marginRight: 10 }} />
              <View>
                <Text style={styles.headerTitle}>Customer Receivable – Payment Entry</Text>
                <Text style={styles.headerSubtitle}>
                  Customer: <Text style={{ fontWeight: "700" }}>{customerCode}</Text> {customerName ? `— ${customerName}` : ""}
                </Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeCircleBtn} activeOpacity={0.7}>
              <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          {/* Alert Messages */}
          {errorMsg ? (
            <View style={styles.errorAlert}>
              <MaterialCommunityIcons name="alert-circle" size={18} color="#991B1B" />
              <Text style={styles.errorAlertText}>{errorMsg}</Text>
            </View>
          ) : null}

          {successMsg ? (
            <View style={styles.successAlert}>
              <MaterialCommunityIcons name="check-circle" size={18} color="#065F46" />
              <Text style={styles.successAlertText}>{successMsg}</Text>
            </View>
          ) : null}

          <ScrollView style={styles.modalBodyScroll} contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator={true}>
            {/* ======================================================== */}
            {/* SECTION 1: RECEIPT INFORMATION                           */}
            {/* ======================================================== */}
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeader}>
                <MaterialCommunityIcons name="file-document-outline" size={18} color={primaryColor} />
                <Text style={[styles.sectionTitle, { color: primaryColor }]}>Receipt Information</Text>
              </View>

              {/* JAVITH 08-12-2026,SuMu: Arranged Receipt Information into 2 lines (2 rows x 3 columns) per user request. */}
              <View style={{ gap: 10 }}>
                {/* Line 1: Receipt No | Receipt Date | Ref Bill No */}
                <View style={{ flexDirection: "row", gap: 14 }}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Receipt No</Text>
                    <View style={styles.fieldInputContainer}>
                      <TextInput
                        style={[styles.inputControl, styles.inputDisabled]}
                        value={receiptNo}
                        editable={false}
                        placeholder="Auto-generated"
                        placeholderTextColor="#94A3B8"
                      />
                    </View>
                  </View>

                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Receipt Date</Text>
                    <View style={styles.inputWithIconContainer}>
                      <TextInput
                        style={styles.inputWithIcon}
                        value={receiptDate}
                        onChangeText={setReceiptDate}
                        placeholder="DD/MM/YYYY"
                        placeholderTextColor="#94A3B8"
                      />
                      <TouchableOpacity
                        style={styles.inputIconButton}
                        onPress={() => setReceiptDate(getFormattedCurrentDate())}
                        activeOpacity={0.7}
                      >
                        <MaterialCommunityIcons name="calendar-month-outline" size={18} color="#64748B" />
                      </TouchableOpacity>
                    </View>
                  </View>

                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Ref Bill No</Text>
                    <View style={styles.fieldInputContainer}>
                      <TextInput
                        style={styles.inputControl}
                        value={refBillNo}
                        onChangeText={setRefBillNo}
                        placeholder="Optional Reference No"
                        placeholderTextColor="#94A3B8"
                      />
                    </View>
                  </View>
                </View>

                {/* Line 2: Customer Code | Customer Name | Remarks */}
                <View style={{ flexDirection: "row", gap: 14 }}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Customer Code</Text>
                    <View style={styles.fieldInputContainer}>
                      <TextInput
                        style={[styles.inputControl, styles.inputDisabled, { fontWeight: "700" }]}
                        value={customerCode}
                        editable={false}
                      />
                    </View>
                  </View>

                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Customer Name</Text>
                    <View style={styles.fieldInputContainer}>
                      <TextInput
                        style={[styles.inputControl, styles.inputDisabled]}
                        value={customerName || (invoices[0]?.CustomerName || "")}
                        editable={false}
                      />
                    </View>
                  </View>

                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.fieldLabel, { width: 90 }]}>Remarks</Text>
                    <View style={styles.fieldInputContainer}>
                      <TextInput
                        style={styles.inputControl}
                        value={remarks}
                        onChangeText={setRemarks}
                        placeholder="Payment remarks / notes"
                        placeholderTextColor="#94A3B8"
                      />
                    </View>
                  </View>
                </View>
              </View>
            </View>

            {/* ======================================================== */}
            {/* SECTION 2: PAYMENT INFORMATION                           */}
            {/* ======================================================== */}
            <View style={[styles.sectionCard, { zIndex: showPaymodeDropdown || showBankDropdown ? 50 : 1 }]}>
              <View style={styles.sectionHeader}>
                <MaterialCommunityIcons name="credit-card-outline" size={18} color={primaryColor} />
                <Text style={[styles.sectionTitle, { color: primaryColor }]}>Payment Information</Text>
              </View>

              <View style={styles.paymentInfoRow}>
                {/* PayMode Dropdown */}
                <View style={[styles.paymentFieldBlock, { width: 130, zIndex: showPaymodeDropdown ? 100 : 1 }]}>
                  <Text style={styles.paymentFieldLabel}>PayMode</Text>
                  <TouchableOpacity
                    style={[styles.customSelectBox, showPaymodeDropdown && styles.customSelectBoxActive]}
                    onPress={() => {
                      setShowPaymodeDropdown(!showPaymodeDropdown);
                      setShowBankDropdown(false);
                    }}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.customSelectText}>{selectedPaymode}</Text>
                    <MaterialCommunityIcons name="chevron-down" size={18} color="#64748B" />
                  </TouchableOpacity>
                  {showPaymodeDropdown && (
                    <View style={styles.floatingDropdownMenu}>
                      {paymodes.length > 0 ? (
                        paymodes.map((pm) => (
                          <TouchableOpacity
                            key={pm.PayMode}
                            style={[
                              styles.floatingDropdownItem,
                              selectedPaymode === pm.PayMode && styles.floatingDropdownItemActive,
                            ]}
                            onPress={() => handlePaymodeSelect(pm.PayMode)}
                          >
                            <Text
                              style={[
                                styles.floatingDropdownText,
                                selectedPaymode === pm.PayMode && { color: primaryColor, fontWeight: "700" },
                              ]}
                            >
                              {pm.PayMode}
                            </Text>
                          </TouchableOpacity>
                        ))
                      ) : (
                        ["CASH", "NETS", "CHQ"].map((p) => (
                          <TouchableOpacity
                            key={p}
                            style={styles.floatingDropdownItem}
                            onPress={() => handlePaymodeSelect(p)}
                          >
                            <Text style={styles.floatingDropdownText}>{p}</Text>
                          </TouchableOpacity>
                        ))
                      )}
                    </View>
                  )}
                </View>

                {/* Bank Code Dropdown */}
                <View style={[styles.paymentFieldBlock, { width: 130, zIndex: showBankDropdown ? 100 : 1 }]}>
                  <Text style={styles.paymentFieldLabel}>Bank Code</Text>
                  <TouchableOpacity
                    style={[styles.customSelectBox, showBankDropdown && styles.customSelectBoxActive]}
                    onPress={() => {
                      setShowBankDropdown(!showBankDropdown);
                      setShowPaymodeDropdown(false);
                    }}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.customSelectText}>{selectedBankCode}</Text>
                    <MaterialCommunityIcons name="chevron-down" size={18} color="#64748B" />
                  </TouchableOpacity>
                  {showBankDropdown && (
                    <View style={styles.floatingDropdownMenu}>
                      {banks.length > 0 ? (
                        banks.map((b) => (
                          <TouchableOpacity
                            key={b.BankCode}
                            style={[
                              styles.floatingDropdownItem,
                              selectedBankCode === b.BankCode && styles.floatingDropdownItemActive,
                            ]}
                            onPress={() => handleBankSelect(b.BankCode)}
                          >
                            <Text
                              style={[
                                styles.floatingDropdownText,
                                selectedBankCode === b.BankCode && { color: primaryColor, fontWeight: "700" },
                              ]}
                            >
                              {b.BankCode}
                            </Text>
                          </TouchableOpacity>
                        ))
                      ) : (
                        <TouchableOpacity
                          style={styles.floatingDropdownItem}
                          onPress={() => handleBankSelect("CASH")}
                        >
                          <Text style={styles.floatingDropdownText}>CASH</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </View>

                {/* Bank Name */}
                <View style={[styles.paymentFieldBlock, { flex: 1.6, minWidth: 150 }]}>
                  <Text style={styles.paymentFieldLabel}>Bank Name</Text>
                  <TextInput
                    style={[styles.inputControl, styles.inputDisabled]}
                    value={bankName}
                    editable={false}
                  />
                </View>

                {/* Cheque No */}
                <View style={[styles.paymentFieldBlock, { flex: 1.1, minWidth: 110 }]}>
                  <Text style={styles.paymentFieldLabel}>Cheque No</Text>
                  <TextInput
                    style={styles.inputControl}
                    value={chequeNo}
                    onChangeText={setChequeNo}
                  />
                </View>

                {/* Cheque Date */}
                <View style={[styles.paymentFieldBlock, { width: 165 }]}>
                  <Text style={styles.paymentFieldLabel}>Cheque Date</Text>
                  <View style={styles.inputWithIconContainer}>
                    <TextInput
                      style={styles.inputWithIcon}
                      value={chequeDate}
                      onChangeText={setChequeDate}
                      placeholder="DD/MM/YYYY"
                    />
                    <TouchableOpacity
                      style={styles.inputIconButton}
                      onPress={() => setChequeDate(getFormattedCurrentDate())}
                      activeOpacity={0.7}
                    >
                      <MaterialCommunityIcons name="calendar-month-outline" size={18} color="#64748B" />
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Amount */}
                <View style={[styles.paymentFieldBlock, { width: 140 }]}>
                  <Text style={styles.paymentFieldLabel}>Amount ($)</Text>
                  <TextInput
                    style={[styles.inputControl, { textAlign: "right", fontWeight: "700", color: "#0F172A" }]}
                    value={paymentAmount}
                    onChangeText={setPaymentAmount}
                    keyboardType="numeric"
                  />
                </View>
              </View>
            </View>

            {/* ======================================================== */}
            {/* SECTION 3: RECEIVABLE TRANSACTIONS GRID                  */}
            {/* ======================================================== */}
            <View style={[styles.sectionCard, { flex: 1, marginBottom: 0 }]}>
              <View style={styles.gridSectionHeaderRow}>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <MaterialCommunityIcons name="table-large" size={18} color={primaryColor} style={{ marginRight: 6 }} />
                  <Text style={[styles.sectionTitle, { color: primaryColor }]}>
                    Receivable Invoices ({invoices.length})
                  </Text>
                </View>

                {/* Select All Checkbox */}
                <TouchableOpacity
                  style={styles.selectAllToggle}
                  onPress={handleToggleSelectAll}
                  activeOpacity={0.8}
                >
                  <View style={[styles.checkboxBox, selectAll && [styles.checkboxBoxChecked, { backgroundColor: primaryColor, borderColor: primaryColor }]]}>
                    {selectAll ? (
                      <MaterialCommunityIcons name="check" size={13} color="#FFFFFF" />
                    ) : null}
                  </View>
                  <Text style={styles.selectAllText}>Select All</Text>
                </TouchableOpacity>
              </View>

              {/* Data Table */}
              <View style={styles.tableCard}>
                {/* Header Row */}
                <View style={styles.tableHeaderRow}>
                  <View style={{ width: 28 }} />
                  <Text style={[styles.tableHeaderCell, { flex: 1.3 }]}>TRAN NO</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.1 }]}>TRAN DATE</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 0.9 }]}>TYPE</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.0 }]}>REF NO</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.1, textAlign: "right" }]}>TRAN AMT ($)</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.1, textAlign: "right" }]}>PAID AMT ($)</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.3, textAlign: "right" }]}>AMOUNT TO PAY ($)</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 0.7, textAlign: "center" }]}>FULL</Text>
                  <Text style={[styles.tableHeaderCell, { flex: 1.2, textAlign: "right" }]}>BALANCE ($)</Text>
                </View>

                {/* Table Data Rows */}
                {loading ? (
                  <View style={styles.tableCenterBox}>
                    <ActivityIndicator size="large" color={primaryColor} />
                    <Text style={styles.tableCenterText}>Loading customer invoice records...</Text>
                  </View>
                ) : invoices.length === 0 ? (
                  <View style={styles.tableCenterBox}>
                    <MaterialCommunityIcons name="check-all" size={44} color="#10B981" />
                    <Text style={styles.tableCenterTextBold}>No Outstanding Credit Invoices</Text>
                    <Text style={styles.tableCenterSub}>This customer has completely cleared all receivables.</Text>
                  </View>
                ) : (
                  <View>
                    {invoices.map((row, idx) => {
                      const isSelected = selectedRowIndex === idx;
                      return (
                        <TouchableOpacity
                          key={`${row.TranNo}-${idx}`}
                          style={[
                            styles.tableDataRow,
                            idx % 2 === 1 && styles.tableDataRowAlt,
                            isSelected && styles.tableDataRowSelected,
                          ]}
                          onPress={() => setSelectedRowIndex(idx)}
                          activeOpacity={0.9}
                        >
                          {/* Row Indicator ▷ */}
                          <View style={{ width: 28, alignItems: "center", justifyContent: "center" }}>
                            {isSelected ? (
                              <Text style={[styles.indicatorText, { color: primaryColor }]}>▷</Text>
                            ) : null}
                          </View>

                          {/* Tran No */}
                          <Text style={[styles.cellTextBold, { flex: 1.3 }]}>{row.TranNo}</Text>

                          {/* Tran Date */}
                          <Text style={[styles.cellText, { flex: 1.1 }]}>{row.TranDate}</Text>

                          {/* Tran Type */}
                          <Text style={[styles.cellText, { flex: 0.9 }]}>{row.TranType}</Text>

                          {/* Ref No */}
                          <Text style={[styles.cellTextMuted, { flex: 1.0 }]}>{row.ReferenceNo || "—"}</Text>

                          {/* Tran Amount */}
                          <Text style={[styles.cellText, { flex: 1.1, textAlign: "right" }]}>
                            {row.TAmt.toFixed(2)}
                          </Text>

                          {/* Paid Amount */}
                          <Text style={[styles.cellTextMuted, { flex: 1.1, textAlign: "right" }]}>
                            {row.PAmt.toFixed(2)}
                          </Text>

                          {/* Amount To Pay Input */}
                          <View style={{ flex: 1.3, paddingHorizontal: 6 }}>
                            <TextInput
                              style={[
                                styles.amountInputBox,
                                row.AmtToPay > 0 && styles.amountInputBoxActive,
                              ]}
                              value={row.AmtToPayInput !== undefined ? row.AmtToPayInput : (row.AmtToPay > 0 ? String(row.AmtToPay) : "0.00")}
                              onChangeText={(val) => handleAmountToPayChange(idx, val)}
                              keyboardType="numeric"
                              selectTextOnFocus
                            />
                          </View>

                          {/* Full Checkbox */}
                          <View style={{ flex: 0.7, alignItems: "center", justifyContent: "center" }}>
                            <TouchableOpacity
                              style={[
                                styles.checkboxBox,
                                row.isFull && [styles.checkboxBoxChecked, { backgroundColor: primaryColor, borderColor: primaryColor }],
                              ]}
                              onPress={() => handleToggleFull(idx)}
                              activeOpacity={0.8}
                            >
                              {row.isFull ? (
                                <MaterialCommunityIcons name="check" size={13} color="#FFFFFF" />
                              ) : null}
                            </TouchableOpacity>
                          </View>

                          {/* Balance Amount (Dynamically reduces as Amount To Pay is entered or Full is checked) */}
                          {(() => {
                            const rowRemaining = Math.max(0, row.BAmt - (Number(row.AmtToPay) || 0));
                            return (
                              <Text
                                style={[
                                  rowRemaining <= 0.001 ? styles.cellTextCleared : styles.cellTextDue,
                                  { flex: 1.2, textAlign: "right" },
                                ]}
                              >
                                {rowRemaining.toFixed(2)}
                              </Text>
                            );
                          })()}
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}

                {/* Table Footer Totals Bar */}
                <View style={styles.tableFooterBar}>
                  <View style={{ width: 28 }} />
                  <View style={{ flex: 1.3 + 1.1 + 0.9 + 1.0 + 1.1 + 1.1, alignItems: "flex-end", paddingHorizontal: 6 }}>
                    <Text style={styles.footerTotalTitle}>Total Settlement Summary:</Text>
                  </View>
                  <View style={{ flex: 1.3, alignItems: "flex-end", paddingHorizontal: 6 }}>
                    <Text style={[styles.footerTotalAmount, { color: primaryColor }]}>
                      ${totalAmountToPay.toFixed(2)}
                    </Text>
                  </View>
                  <View style={{ flex: 0.7 }} />
                  <View style={{ flex: 1.2, alignItems: "flex-end", paddingHorizontal: 6 }}>
                    <Text
                      style={
                        totalRemainingBalance <= 0.001
                          ? styles.footerTotalCleared
                          : styles.footerTotalBalance
                      }
                    >
                      ${totalRemainingBalance.toFixed(2)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          </ScrollView>

          {/* ======================================================== */}
          {/* SECTION 4: ACTION BUTTONS                                */}
          {/* ======================================================== */}
          <View style={styles.bottomActionBar}>
            <View style={styles.footerInfoLeft}>
              <Text style={styles.footerInfoText}>
                Remaining Balance:{" "}
                <Text style={{ fontWeight: "700", color: "#DC2626" }}>
                  ${totalRemainingBalance.toFixed(2)}
                </Text>
              </Text>
            </View>

            <View style={styles.footerButtonsRight}>
              {/* Reprint Button */}
              <TouchableOpacity
                style={styles.reprintBtn}
                onPress={() => handleReprint()}
                disabled={reprinting}
                activeOpacity={0.8}
              >
                {reprinting ? (
                  <ActivityIndicator size="small" color="#334155" />
                ) : (
                  <>
                    <MaterialCommunityIcons name="printer-outline" size={17} color="#334155" style={{ marginRight: 6 }} />
                    <Text style={styles.reprintBtnText}>Reprint</Text>
                  </>
                )}
              </TouchableOpacity>

              {/* Clear Button */}
              <TouchableOpacity
                style={styles.clearBtn}
                onPress={handleClear}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons name="refresh" size={17} color="#475569" style={{ marginRight: 6 }} />
                <Text style={styles.clearBtnText}>Clear</Text>
              </TouchableOpacity>

              {/* Save Button */}
              <TouchableOpacity
                style={[styles.saveBtn, saving && { opacity: 0.7 }]}
                onPress={handleSave}
                disabled={saving}
                activeOpacity={0.8}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <MaterialCommunityIcons name="check-circle" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text style={styles.saveBtnText}>Save Receipt</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* Reprint Input Modal Dialog */}
          {showReprintDialog && (
            <Modal transparent visible={showReprintDialog} animationType="fade">
              <View style={styles.dialogBackdrop}>
                <View style={styles.dialogBox}>
                  <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 8 }}>
                    <MaterialCommunityIcons name="printer" size={22} color={primaryColor} style={{ marginRight: 8 }} />
                    <Text style={styles.dialogTitle}>Reprint Customer Receipt</Text>
                  </View>
                  <Text style={styles.dialogSub}>Enter the Receipt Number to reprint:</Text>
                  <TextInput
                    style={styles.dialogInput}
                    value={reprintInputNo}
                    onChangeText={setReprintInputNo}
                    placeholder="e.g. HQ18000001"
                    placeholderTextColor="#94A3B8"
                    autoFocus
                  />
                  <View style={styles.dialogBtnRow}>
                    <TouchableOpacity
                      style={styles.dialogCancelBtn}
                      onPress={() => setShowReprintDialog(false)}
                    >
                      <Text style={styles.dialogCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.dialogConfirmBtn, { backgroundColor: primaryColor }]}
                      onPress={() => handleReprint(reprintInputNo)}
                    >
                      <Text style={styles.dialogConfirmText}>Reprint Now</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </Modal>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "#F8FAFC",
    padding: 0,
  },
  modalCard: {
    flex: 1,
    width: "100%",
    height: "100%",
    backgroundColor: "#F8FAFC",
    borderRadius: 0,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: "#FFFFFF",
    letterSpacing: 0.3,
  },
  headerSubtitle: {
    fontSize: 12,
    color: "rgba(255, 255, 255, 0.85)",
    marginTop: 2,
  },
  closeCircleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  errorAlert: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FCA5A5",
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 6,
    gap: 8,
  },
  errorAlertText: {
    color: "#991B1B",
    fontSize: 13,
    fontWeight: "500",
  },
  successAlert: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#6EE7B7",
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 6,
    gap: 8,
  },
  successAlertText: {
    color: "#065F46",
    fontSize: 13,
    fontWeight: "600",
  },
  // JAVITH 08-12-2026,SuMu: Reduced vertical/outer padding and card gaps per user request.
  modalBodyScroll: {
    flex: 1,
    padding: 4,
  },
  sectionCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 8,
    marginBottom: 4,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
    gap: 6,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  gridTwoCol: {
    flexDirection: "row",
    gap: 20,
  },
  colContainer: {
    flex: 1,
    gap: 10,
  },
  fieldRow: {
    flexDirection: "row",
    alignItems: "center",
    height: 36,
  },
  fieldLabel: {
    width: 110,
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
  },
  fieldInputContainer: {
    flex: 1,
  },
  inputControl: {
    height: 36,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    paddingHorizontal: 10,
    fontSize: 13,
    color: "#0F172A",
    outlineWidth: 0,
    minWidth: 0,
    width: "100%",
  } as any,
  inputDisabled: {
    backgroundColor: "#F1F5F9",
    color: "#475569",
  },
  inputWithIconContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    height: 36,
    overflow: "hidden",
    minWidth: 0,
    width: "100%",
  },
  inputWithIcon: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    paddingHorizontal: 10,
    fontSize: 13,
    color: "#0F172A",
    outlineWidth: 0,
  } as any,
  inputIconButton: {
    width: 36,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    borderLeftWidth: 1,
    borderLeftColor: "#E2E8F0",
    backgroundColor: "#F8FAFC",
  },
  paymentInfoRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    flexWrap: "nowrap",
  },
  paymentFieldBlock: {
    gap: 6,
    minWidth: 0,
  },
  paymentFieldLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#475569",
    height: 16,
  },
  customSelectBox: {
    height: 36,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    minWidth: 0,
  },
  customSelectBoxActive: {
    borderColor: "#881337",
  },
  customSelectText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#0F172A",
  },
  floatingDropdownMenu: {
    position: "absolute",
    top: 60,
    left: 0,
    right: 0,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    zIndex: 999,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 8,
    maxHeight: 180,
    overflow: "hidden",
  },
  floatingDropdownItem: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  floatingDropdownItemActive: {
    backgroundColor: "#FFF1F2",
  },
  floatingDropdownText: {
    fontSize: 13,
    color: "#1E293B",
  },
  gridSectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  selectAllToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2,
    paddingHorizontal: 6,
  },
  selectAllText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#0F172A",
  },
  checkboxBox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: "#94A3B8",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxBoxChecked: {},
  tableCard: {
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 6,
    overflow: "hidden",
  },
  tableHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  tableHeaderCell: {
    fontSize: 11,
    fontWeight: "700",
    color: "#334155",
    letterSpacing: 0.4,
    paddingHorizontal: 6,
  },
  tableDataRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    backgroundColor: "#FFFFFF",
  },
  tableDataRowAlt: {
    backgroundColor: "#FAFAFA",
  },
  tableDataRowSelected: {
    backgroundColor: "#FFF1F2", // Subtle rose highlight
  },
  indicatorText: {
    fontSize: 13,
    fontWeight: "900",
  },
  cellText: {
    fontSize: 13,
    color: "#334155",
    paddingHorizontal: 6,
  },
  cellTextBold: {
    fontSize: 13,
    fontWeight: "700",
    color: "#0F172A",
    paddingHorizontal: 6,
  },
  cellTextMuted: {
    fontSize: 13,
    color: "#64748B",
    paddingHorizontal: 6,
  },
  cellTextDue: {
    fontSize: 13,
    fontWeight: "700",
    color: "#DC2626",
    paddingHorizontal: 6,
  },
  cellTextCleared: {
    fontSize: 13,
    fontWeight: "700",
    color: "#059669",
    paddingHorizontal: 6,
  },
  amountInputBox: {
    height: 28,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 4,
    paddingHorizontal: 6,
    fontSize: 13,
    textAlign: "right",
    color: "#0F172A",
    fontWeight: "600",
    outlineWidth: 0,
    width: "100%",
  } as any,
  amountInputBoxActive: {
    borderColor: "#059669",
    backgroundColor: "#F0FDF4",
    color: "#047857",
  },
  tableFooterBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: "#E2E8F0",
  },
  footerTotalTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: "#334155",
  },
  footerTotalAmount: {
    fontSize: 14,
    fontWeight: "800",
  },
  footerTotalBalance: {
    fontSize: 14,
    fontWeight: "800",
    color: "#DC2626",
  },
  footerTotalCleared: {
    fontSize: 14,
    fontWeight: "800",
    color: "#059669",
  },
  tableCenterBox: {
    padding: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  tableCenterText: {
    fontSize: 13,
    color: "#64748B",
    marginTop: 8,
  },
  tableCenterTextBold: {
    fontSize: 15,
    fontWeight: "700",
    color: "#0F172A",
    marginTop: 8,
  },
  tableCenterSub: {
    fontSize: 12,
    color: "#64748B",
    marginTop: 2,
  },
  bottomActionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: "#E2E8F0",
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  footerInfoLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  footerInfoText: {
    fontSize: 14,
    color: "#334155",
    fontWeight: "600",
  },
  footerButtonsRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  reprintBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingHorizontal: 16,
    height: 38,
    borderRadius: 6,
  },
  reprintBtnText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
  },
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingHorizontal: 16,
    height: 38,
    borderRadius: 6,
  },
  clearBtnText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#475569",
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#15803D", // Green save button
    paddingHorizontal: 20,
    height: 38,
    borderRadius: 6,
    shadowColor: "#15803D",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  saveBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  dialogBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  dialogBox: {
    width: 380,
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    padding: 20,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 8,
  },
  dialogTitle: {
    color: "#0F172A",
    fontSize: 16,
    fontWeight: "700",
  },
  dialogSub: {
    color: "#475569",
    fontSize: 13,
    marginBottom: 12,
  },
  dialogInput: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    height: 38,
    paddingHorizontal: 12,
    fontSize: 14,
    color: "#0F172A",
    marginBottom: 16,
    outlineWidth: 0,
  } as any,
  dialogBtnRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
  },
  dialogCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: "#F1F5F9",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#CBD5E1",
  },
  dialogCancelText: {
    color: "#475569",
    fontSize: 13,
    fontWeight: "600",
  },
  dialogConfirmBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 6,
  },
  dialogConfirmText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
});
