// ==============================================================================
// Author: JAVITH, BAVANI
// Project: Supermarket Retail POS
// Module: Customer Receipts & Credit Receivables (frmCustomerReceipts.vb Parity)
// File: frontend/src/components/CustomerReceiptsModal.tsx
// Description: Matches Screenshot 1 (Customer Receipts & Credit Receivables):
//              - Header: Maroon (#800020 / #881337) with Customer Receipts icon & circular Close X
//              - Tabs: Uncleared Receivables (count) & Cleared Receipts (count)
//              - Customer search by Code or Name with Search button
//              - Table columns: CUSTOMER CODE, CUSTOMER NAME, BALANCE DUE ($), TRAN AMOUNT ($), CHEQUE NO, ACTION
//              - Action: [💵 Receive] button opens Customer Receivable Payment Entry Screen
//              - Footer: Total Outstanding Balance ($XX.XX in bold red) and [❌ Close (Esc)] button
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
import CustomerReceiveEntryModal from "./CustomerReceiveEntryModal";

interface UnclearedRow {
  CustomerCode: string;
  CustomerName: string;
  BalanceAmt: number;
  TranAmt: number;
  ChequeNo?: string;
  ChequeAmt?: number;
  ChequeDate?: string;
}

interface ClearedRow {
  CustomerCode: string;
  CustomerName: string;
  ReceiptNo: string;
  ChequeNo?: string;
  ChequeAmt?: number;
  ChequeDate?: string;
  ClearedDate?: string;
  ChequeStatus?: string;
}

interface CustomerReceiptsModalProps {
  visible: boolean;
  onClose: () => void;
  apiUrl: string;
  primaryColor?: string;
  cashierId?: string;
  terminalCode?: string;
}

export default function CustomerReceiptsModal({
  visible,
  onClose,
  apiUrl,
  primaryColor = "#881337", // Matching Reference Screenshot 1 Maroon
  cashierId = "UPS",
  terminalCode = "HQ-POS-01",
}: CustomerReceiptsModalProps) {
  const [activeTab, setActiveTab] = useState<"UNCLEARED" | "CLEARED">("UNCLEARED");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [unclearedList, setUnclearedList] = useState<UnclearedRow[]>([]);
  const [clearedList, setClearedList] = useState<ClearedRow[]>([]);
  const [masterUncleared, setMasterUncleared] = useState<UnclearedRow[]>([]);
  const [masterCleared, setMasterCleared] = useState<ClearedRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [reprintingNo, setReprintingNo] = useState<string>("");
  const [reprintSuccessMsg, setReprintSuccessMsg] = useState<string>("");

  // Customer Receive Entry Modal State (Screenshot 2)
  const [showReceiveEntryModal, setShowReceiveEntryModal] = useState<boolean>(false);
  const [selectedCustomer, setSelectedCustomer] = useState<{ code: string; name: string } | null>(null);

  const searchInputRef = useRef<any>(null);

  const filterListLocally = (
    txt: string,
    uSource: UnclearedRow[] = masterUncleared,
    cSource: ClearedRow[] = masterCleared
  ) => {
    const q = txt.trim().toLowerCase();
    if (!q) {
      setUnclearedList(uSource);
      setClearedList(cSource);
      return;
    }
    const filteredU = uSource.filter(
      (r) =>
        r.CustomerCode.toLowerCase().includes(q) ||
        (r.CustomerName && r.CustomerName.toLowerCase().includes(q)) ||
        (r.ChequeNo && r.ChequeNo.toLowerCase().includes(q))
    );
    const filteredC = cSource.filter(
      (r) =>
        r.CustomerCode.toLowerCase().includes(q) ||
        (r.CustomerName && r.CustomerName.toLowerCase().includes(q)) ||
        (r.ReceiptNo && r.ReceiptNo.toLowerCase().includes(q)) ||
        (r.ChequeNo && r.ChequeNo.toLowerCase().includes(q))
    );
    setUnclearedList(filteredU);
    setClearedList(filteredC);
  };

  const fetchCustomerReceipts = async (query: string = "") => {
    try {
      setIsLoading(true);
      setErrorMsg("");
      const cleanQ = query.trim();
      const url = `${apiUrl}/api/customer-receipts/list?search=${encodeURIComponent(cleanQ)}`;
      const res = await fetch(url);
      const data = await res.json();
      if (res.ok && data.success) {
        const uList: UnclearedRow[] = data.uncleared || [];
        const cList: ClearedRow[] = data.cleared || [];
        setUnclearedList(uList);
        setClearedList(cList);
        if (!cleanQ) {
          setMasterUncleared(uList);
          setMasterCleared(cList);
        }
      } else {
        setErrorMsg(data.message || "Failed to load customer receipts.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Network error loading customer receipts.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (visible) {
      setSearchQuery("");
      fetchCustomerReceipts("");
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 100);
    }
  }, [visible]);

  // Handle ESC key on Web desktop
  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showReceiveEntryModal) {
          setShowReceiveEntryModal(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible, showReceiveEntryModal, onClose]);

  const handleSearchChange = (txt: string) => {
    setSearchQuery(txt);
    filterListLocally(txt, masterUncleared, masterCleared);
  };

  const handleSearchSubmit = () => {
    if (searchQuery.trim()) {
      filterListLocally(searchQuery, masterUncleared, masterCleared);
      fetchCustomerReceipts(searchQuery);
    } else {
      setUnclearedList(masterUncleared);
      setClearedList(masterCleared);
      fetchCustomerReceipts("");
    }
  };

  const handleReprintReceipt = async (receiptNo: string) => {
    if (!receiptNo) return;
    try {
      setReprintingNo(receiptNo);
      setReprintSuccessMsg("");
      const res = await fetch(`${apiUrl}/api/customer-receipts/reprint`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiptNo, terminalCode }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setReprintSuccessMsg(`Receipt ${receiptNo} spooled to printer successfully.`);
        setTimeout(() => setReprintSuccessMsg(""), 3500);
      } else {
        alert(data.message || "Failed to reprint receipt.");
      }
    } catch (err: any) {
      alert(err.message || "Network error reprinting receipt.");
    } finally {
      setReprintingNo("");
    }
  };

  const totalUnclearedBalance = unclearedList.reduce(
    (acc, item) => acc + (Number(item.BalanceAmt) || 0),
    0
  );

  // JAVITH 08-12-2026,SuMu: Changed CustomerReceiptsModal to full-screen layout per user request.
  return (
    <Modal visible={visible} transparent={false} animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          {/* Header Bar - Screenshot 1 Maroon */}
          <View style={[styles.headerBar, { backgroundColor: primaryColor }]}>
            <View style={styles.headerLeft}>
              <MaterialCommunityIcons name="badge-account-horizontal" size={26} color="#FFFFFF" style={{ marginRight: 10 }} />
              <Text style={styles.headerTitle}>Customer Receipts & Credit Receivables</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeCircleBtn} activeOpacity={0.7}>
              <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          {/* Subheader / Tabs & Search */}
          <View style={styles.controlsBar}>
            {/* Tabs */}
            <View style={styles.tabsContainer}>
              <TouchableOpacity
                style={[
                  styles.tabPill,
                  activeTab === "UNCLEARED"
                    ? [styles.tabPillActive, { borderColor: primaryColor }]
                    : styles.tabPillInactive,
                ]}
                onPress={() => setActiveTab("UNCLEARED")}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="history"
                  size={16}
                  color={activeTab === "UNCLEARED" ? primaryColor : "#64748B"}
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.tabPillText,
                    activeTab === "UNCLEARED"
                      ? [styles.tabPillTextActive, { color: primaryColor }]
                      : styles.tabPillTextInactive,
                  ]}
                >
                  Uncleared Receivables ({unclearedList.length})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.tabPill,
                  activeTab === "CLEARED"
                    ? [styles.tabPillActive, { borderColor: primaryColor }]
                    : styles.tabPillInactive,
                ]}
                onPress={() => setActiveTab("CLEARED")}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="check-circle-outline"
                  size={16}
                  color={activeTab === "CLEARED" ? primaryColor : "#64748B"}
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.tabPillText,
                    activeTab === "CLEARED"
                      ? [styles.tabPillTextActive, { color: primaryColor }]
                      : styles.tabPillTextInactive,
                  ]}
                >
                  Cleared Receipts ({clearedList.length})
                </Text>
              </TouchableOpacity>
            </View>

            {/* Search Input Box */}
            <View style={styles.searchSection}>
              <View style={styles.searchBox}>
                <MaterialCommunityIcons name="magnify" size={19} color="#64748B" style={{ marginLeft: 10, marginRight: 6 }} />
                <TextInput
                  ref={searchInputRef}
                  style={styles.searchInput}
                  placeholder="Search Customer Code or Name..."
                  placeholderTextColor="#94A3B8"
                  value={searchQuery}
                  onChangeText={handleSearchChange}
                  onSubmitEditing={handleSearchSubmit}
                  returnKeyType="search"
                />
                {searchQuery ? (
                  <TouchableOpacity
                    onPress={() => {
                      setSearchQuery("");
                      filterListLocally("", masterUncleared, masterCleared);
                    }}
                    style={{ padding: 6 }}
                  >
                    <MaterialCommunityIcons name="close-circle" size={16} color="#94A3B8" />
                  </TouchableOpacity>
                ) : null}
              </View>
              <TouchableOpacity
                style={[styles.searchSubmitBtn, { backgroundColor: primaryColor }]}
                onPress={handleSearchSubmit}
                activeOpacity={0.8}
              >
                <Text style={styles.searchSubmitBtnText}>Search</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Success Banner */}
          {reprintSuccessMsg ? (
            <View style={styles.reprintSuccessBanner}>
              <MaterialCommunityIcons name="printer-check" size={18} color="#065F46" />
              <Text style={styles.reprintSuccessText}>{reprintSuccessMsg}</Text>
            </View>
          ) : null}

          {/* Grid Content */}
          <View style={styles.gridContainer}>
            {isLoading ? (
              <View style={styles.loadingBox}>
                <ActivityIndicator size="large" color={primaryColor} />
                <Text style={styles.loadingText}>Fetching customer receivable records...</Text>
              </View>
            ) : errorMsg ? (
              <View style={styles.emptyBox}>
                <MaterialCommunityIcons name="alert-circle-outline" size={44} color="#EF4444" />
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            ) : activeTab === "UNCLEARED" ? (
              /* Uncleared Table (Screenshot 1) */
              unclearedList.length === 0 ? (
                <View style={styles.emptyBox}>
                  <MaterialCommunityIcons name="cash-check" size={52} color="#94A3B8" />
                  <Text style={styles.emptyTitle}>No Uncleared Receivables Found</Text>
                  <Text style={styles.emptySub}>All customer credit accounts are completely cleared.</Text>
                </View>
              ) : (
                <View style={styles.tableWrapper}>
                  {/* Table Header Row */}
                  <View style={styles.tableHeaderRow}>
                    <Text style={[styles.tableHeaderCol, { flex: 1.3 }]}>CUSTOMER CODE</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 2.3 }]}>CUSTOMER NAME</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.3, textAlign: "right" }]}>BALANCE DUE ($)</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.3, textAlign: "right" }]}>TRAN AMOUNT ($)</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.1, textAlign: "center" }]}>CHEQUE NO</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.2, textAlign: "center" }]}>ACTION</Text>
                  </View>

                  <ScrollView style={styles.scrollArea} showsVerticalScrollIndicator={true}>
                    {unclearedList.map((row, idx) => (
                      <View
                        key={`${row.CustomerCode}-${idx}`}
                        style={[
                          styles.tableDataRow,
                          idx % 2 === 1 && styles.tableDataRowAlt,
                        ]}
                      >
                        <Text style={[styles.customerCodeText, { flex: 1.3 }]}>{row.CustomerCode}</Text>
                        <Text style={[styles.customerNameText, { flex: 2.3 }]}>{row.CustomerName || "—"}</Text>
                        <Text style={[styles.balanceDueText, { flex: 1.3, textAlign: "right" }]}>
                          ${Number(row.BalanceAmt || 0).toFixed(2)}
                        </Text>
                        <Text style={[styles.tranAmountText, { flex: 1.3, textAlign: "right" }]}>
                          ${Number(row.TranAmt || 0).toFixed(2)}
                        </Text>
                        <Text style={[styles.chequeNoText, { flex: 1.1, textAlign: "center" }]}>
                          {row.ChequeNo || "—"}
                        </Text>
                        <View style={{ flex: 1.2, alignItems: "center", justifyContent: "center" }}>
                          <TouchableOpacity
                            style={[styles.receiveBtn, { backgroundColor: primaryColor }]}
                            onPress={() => {
                              setSelectedCustomer({ code: row.CustomerCode, name: row.CustomerName });
                              setShowReceiveEntryModal(true);
                            }}
                            activeOpacity={0.8}
                          >
                            <MaterialCommunityIcons name="cash" size={15} color="#FFFFFF" style={{ marginRight: 4 }} />
                            <Text style={styles.receiveBtnText}>Receive</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                </View>
              )
            ) : (
              /* Cleared Receipts Table */
              clearedList.length === 0 ? (
                <View style={styles.emptyBox}>
                  <MaterialCommunityIcons name="receipt" size={52} color="#94A3B8" />
                  <Text style={styles.emptyTitle}>No Cleared Receipts Found</Text>
                  <Text style={styles.emptySub}>No customer payments settled yet.</Text>
                </View>
              ) : (
                <View style={styles.tableWrapper}>
                  {/* Table Header Row */}
                  <View style={styles.tableHeaderRow}>
                    <Text style={[styles.tableHeaderCol, { flex: 1.3 }]}>RECEIPT NO</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.3 }]}>CUSTOMER CODE</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 2.0 }]}>CUSTOMER NAME</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.0, textAlign: "center" }]}>CHEQUE NO</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.1, textAlign: "center" }]}>CHEQUE DATE</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.2, textAlign: "right" }]}>AMOUNT ($)</Text>
                    <Text style={[styles.tableHeaderCol, { flex: 1.1, textAlign: "center" }]}>ACTION</Text>
                  </View>

                  <ScrollView style={styles.scrollArea} showsVerticalScrollIndicator={true}>
                    {clearedList.map((row, idx) => (
                      <View
                        key={`${row.ReceiptNo}-${idx}`}
                        style={[
                          styles.tableDataRow,
                          idx % 2 === 1 && styles.tableDataRowAlt,
                        ]}
                      >
                        <Text style={[styles.customerCodeText, { flex: 1.3 }]}>{row.ReceiptNo}</Text>
                        <Text style={[styles.customerNameText, { flex: 1.3 }]}>{row.CustomerCode}</Text>
                        <Text style={[styles.customerNameText, { flex: 2.0 }]}>{row.CustomerName || "—"}</Text>
                        <Text style={[styles.chequeNoText, { flex: 1.0, textAlign: "center" }]}>
                          {row.ChequeNo || "CASH"}
                        </Text>
                        <Text style={[styles.chequeNoText, { flex: 1.1, textAlign: "center" }]}>
                          {row.ChequeDate || row.ClearedDate || "—"}
                        </Text>
                        <Text style={[styles.clearedAmountText, { flex: 1.2, textAlign: "right" }]}>
                          ${Number(row.ChequeAmt || 0).toFixed(2)}
                        </Text>
                        <View style={{ flex: 1.1, alignItems: "center", justifyContent: "center" }}>
                          <TouchableOpacity
                            style={styles.reprintPillBtn}
                            onPress={() => handleReprintReceipt(row.ReceiptNo)}
                            disabled={reprintingNo === row.ReceiptNo}
                            activeOpacity={0.8}
                          >
                            {reprintingNo === row.ReceiptNo ? (
                              <ActivityIndicator size="small" color="#1E293B" />
                            ) : (
                              <>
                                <MaterialCommunityIcons name="printer" size={14} color="#1E293B" style={{ marginRight: 4 }} />
                                <Text style={styles.reprintPillText}>Reprint</Text>
                              </>
                            )}
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                </View>
              )
            )}
          </View>

          {/* Footer Bar (Screenshot 1: Total Outstanding Balance + Close (Esc) button) */}
          <View style={styles.footerBar}>
            <View style={styles.footerBalanceContainer}>
              <Text style={styles.footerBalanceLabel}>Total Outstanding Balance: </Text>
              <Text style={styles.footerBalanceValue}>${totalUnclearedBalance.toFixed(2)}</Text>
            </View>

            <TouchableOpacity style={styles.closeFooterBtn} onPress={onClose} activeOpacity={0.8}>
              <MaterialCommunityIcons name="close-circle-outline" size={18} color="#334155" style={{ marginRight: 6 }} />
              <Text style={styles.closeFooterBtnText}>Close (Esc)</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Customer Receivable Entry Modal (Screenshot 2) */}
      {selectedCustomer && (
        <CustomerReceiveEntryModal
          visible={showReceiveEntryModal}
          onClose={() => setShowReceiveEntryModal(false)}
          onSaveSuccess={() => {
            fetchCustomerReceipts(searchQuery);
          }}
          apiUrl={apiUrl}
          customerCode={selectedCustomer.code}
          customerName={selectedCustomer.name}
          primaryColor={primaryColor}
          cashierId={cashierId}
          terminalCode={terminalCode}
        />
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "#F8F9FA",
    padding: 0,
  },
  modalCard: {
    flex: 1,
    width: "100%",
    height: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: 0,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingVertical: 5,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#FFFFFF",
    letterSpacing: 0.3,
  },
  closeCircleBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  // JAVITH 08-12-2026,SuMu: Compacted controlsBar spacing per user request.
  controlsBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 4,
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
    flexWrap: "wrap",
    gap: 8,
  },
  tabsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  tabPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1.5,
  },
  tabPillActive: {
    backgroundColor: "#FFFFFF",
  },
  tabPillInactive: {
    backgroundColor: "#FFFFFF",
    borderColor: "#CBD5E1",
  },
  tabPillText: {
    fontSize: 13,
    fontWeight: "600",
  },
  tabPillTextActive: {
    fontWeight: "700",
  },
  tabPillTextInactive: {
    color: "#475569",
  },
  searchSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    width: 280,
    height: 38,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: "#1E293B",
    paddingVertical: 4,
    outlineWidth: 0,
  } as any,
  searchSubmitBtn: {
    paddingHorizontal: 18,
    height: 38,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
  } as any,
  searchSubmitBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
  },
  reprintSuccessBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#D1FAE5",
    paddingHorizontal: 18,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#A7F3D0",
  },
  reprintSuccessText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#065F46",
  },
  gridContainer: {
    flex: 1,
    backgroundColor: "#FFFFFF",
  },
  tableWrapper: {
    flex: 1,
  },
  tableHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  tableHeaderCol: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    letterSpacing: 0.5,
  },
  scrollArea: {
    flex: 1,
  },
  // JAVITH 08-12-2026,SuMu: Reduced tableDataRow paddingVertical (14 -> 6) for compact row height.
  tableDataRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    backgroundColor: "#FFFFFF",
  },
  tableDataRowAlt: {
    backgroundColor: "#FAFAFA",
  },
  customerCodeText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#0F172A",
  },
  customerNameText: {
    fontSize: 14,
    fontWeight: "400",
    color: "#334155",
  },
  balanceDueText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#DC2626", // Red bold as per Screenshot 1
  },
  tranAmountText: {
    fontSize: 14,
    fontWeight: "400",
    color: "#475569",
  },
  chequeNoText: {
    fontSize: 13,
    color: "#64748B",
  },
  clearedAmountText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#059669",
  },
  receiveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 6,
  },
  receiveBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
  reprintPillBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#CBD5E1",
  },
  reprintPillText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#1E293B",
  },
  footerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: "#E2E8F0",
  },
  footerBalanceContainer: {
    flexDirection: "row",
    alignItems: "center",
  },
  footerBalanceLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: "#334155",
  },
  footerBalanceValue: {
    fontSize: 16,
    fontWeight: "800",
    color: "#DC2626", // Bold Red Total as per Screenshot 1
  },
  closeFooterBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  closeFooterBtnText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#334155",
  },
  loadingBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: "#64748B",
  },
  emptyBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#334155",
    marginTop: 10,
  },
  emptySub: {
    fontSize: 13,
    color: "#64748B",
    marginTop: 4,
  },
  errorText: {
    fontSize: 14,
    color: "#DC2626",
    marginTop: 8,
    textAlign: "center",
  },
});
