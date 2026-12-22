// ==============================================================================
// File: frontend/src/components/UploadOfflineModal.tsx
// Description: Upload Offline Sales modal matching VB.NET frmUploadOfflineData.vb
// JAVITH 22-12-2026,SuMu: Displays InvoiceNo, InvoiceDate, CashierID, TotalLines, NetTotal & record count.
// ==============================================================================

import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";

export interface OfflineSaleRow {
  InvoiceNo: string;
  InvoiceDate?: string;
  CashierID?: string;
  TotalLines?: number;
  NetTotal?: number;
}

interface UploadOfflineModalProps {
  visible: boolean;
  apiUrl: string;
  onClose: () => void;
  onUploadComplete?: (message: string) => void;
}

export const UploadOfflineModal: React.FC<UploadOfflineModalProps> = ({
  visible,
  apiUrl,
  onClose,
  onUploadComplete,
}) => {
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sales, setSales] = useState<OfflineSaleRow[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [configured, setConfigured] = useState<boolean>(true);

  const loadOfflineSales = async () => {
    setLoading(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await fetch(`${apiUrl}/api/offline/sales`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMessage(data.message || "Failed to load offline sales.");
        setSales([]);
        return;
      }
      setConfigured(data.configured !== false);
      setSales(Array.isArray(data.sales) ? data.sales : []);
      if (data.message) {
        setStatusMessage(data.message);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || "Unable to reach backend server.");
      setSales([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (visible) {
      loadOfflineSales();
    }
  }, [visible]);

  const handleUpload = async () => {
    if (uploading || sales.length === 0) return;
    setUploading(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await fetch(`${apiUrl}/api/offline/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMessage(data.message || "Offline upload failed.");
        return;
      }
      const msg =
        data.message ||
        `Processed ${data.uploadedCount || 0} invoice(s), skipped ${data.skippedCount || 0}.`;
      setStatusMessage(msg);
      if (onUploadComplete) onUploadComplete(msg);
      await loadOfflineSales();
    } catch (err: any) {
      setErrorMessage(err?.message || "Offline upload failed.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <MaterialCommunityIcons name="cloud-upload-outline" size={22} color="#FFFFFF" />
              <Text style={styles.headerTitle}>Upload Offline Sales</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeIconBtn}>
              <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          <View style={styles.body}>
            {loading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color="#7A0C2E" />
                <Text style={styles.mutedText}>Loading offline transactions...</Text>
              </View>
            ) : (
              <>
                {!!errorMessage && (
                  <View style={styles.errorBanner}>
                    <Text style={styles.errorText}>{errorMessage}</Text>
                  </View>
                )}
                {!!statusMessage && !errorMessage && (
                  <View style={styles.infoBanner}>
                    <Text style={styles.infoText}>{statusMessage}</Text>
                  </View>
                )}

                <View style={styles.tableHeader}>
                  <Text style={[styles.colText, styles.colInv]}>Invoice No</Text>
                  <Text style={[styles.colText, styles.colDate]}>Invoice Date</Text>
                  <Text style={[styles.colText, styles.colCashier]}>Cashier</Text>
                  <Text style={[styles.colText, styles.colLines]}>Lines</Text>
                  <Text style={[styles.colText, styles.colTotal]}>Net Total</Text>
                </View>

                <ScrollView style={styles.tableBody}>
                  {sales.length === 0 ? (
                    <View style={styles.emptyBox}>
                      <Text style={styles.mutedText}>
                        {configured
                          ? "No offline sales pending upload."
                          : "Standalone offline DB is not configured."}
                      </Text>
                    </View>
                  ) : (
                    sales.map((row, idx) => (
                      <View
                        key={`${row.InvoiceNo}-${idx}`}
                        style={[styles.tableRow, idx % 2 === 1 && styles.tableRowAlt]}
                      >
                        <Text style={[styles.cellText, styles.colInv]}>{row.InvoiceNo}</Text>
                        <Text style={[styles.cellText, styles.colDate]}>
                          {row.InvoiceDate
                            ? new Date(row.InvoiceDate).toLocaleDateString()
                            : "-"}
                        </Text>
                        <Text style={[styles.cellText, styles.colCashier]}>
                          {row.CashierID || "-"}
                        </Text>
                        <Text style={[styles.cellText, styles.colLines]}>
                          {row.TotalLines ?? 0}
                        </Text>
                        <Text style={[styles.cellText, styles.colTotal]}>
                          ${Number(row.NetTotal || 0).toFixed(2)}
                        </Text>
                      </View>
                    ))
                  )}
                </ScrollView>

                <View style={styles.footerMeta}>
                  <Text style={styles.countText}>No. of Records: {sales.length}</Text>
                </View>
              </>
            )}
          </View>

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={uploading}>
              <Text style={styles.cancelBtnText}>Close</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.uploadBtn,
                (uploading || loading || sales.length === 0 || !configured) && styles.btnDisabled,
              ]}
              onPress={handleUpload}
              disabled={uploading || loading || sales.length === 0 || !configured}
            >
              <Text style={styles.uploadBtnText}>
                {uploading ? "Uploading..." : "Upload"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  card: {
    width: "100%",
    maxWidth: 760,
    maxHeight: "85%",
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    overflow: "hidden",
  },
  header: {
    backgroundColor: "#7A0C2E",
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
  closeIconBtn: {
    padding: 4,
  },
  body: {
    padding: 14,
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: "center",
    gap: 10,
  },
  emptyBox: {
    paddingVertical: 32,
    alignItems: "center",
  },
  mutedText: {
    color: "#6B7280",
    fontSize: 13,
  },
  errorBanner: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
  },
  errorText: {
    color: "#B91C1C",
    fontSize: 12,
    fontWeight: "600",
  },
  infoBanner: {
    backgroundColor: "#EFF6FF",
    borderColor: "#93C5FD",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
  },
  infoText: {
    color: "#1E40AF",
    fontSize: 12,
    fontWeight: "600",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#F3F4F6",
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  tableBody: {
    maxHeight: 280,
    marginTop: 4,
  },
  tableRow: {
    flexDirection: "row",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  tableRowAlt: {
    backgroundColor: "#FAFAFA",
  },
  colText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#374151",
  },
  cellText: {
    fontSize: 12,
    color: "#111827",
  },
  colInv: { flex: 1.5 },
  colDate: { flex: 1.1 },
  colCashier: { flex: 1 },
  colLines: { flex: 0.7, textAlign: "center" },
  colTotal: { flex: 1, textAlign: "right" },
  footerMeta: {
    paddingTop: 10,
    alignItems: "flex-end",
  },
  countText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#1F2937",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
    backgroundColor: "#F9FAFB",
  },
  cancelBtn: {
    backgroundColor: "#E5E7EB",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
  },
  cancelBtnText: {
    color: "#374151",
    fontWeight: "700",
    fontSize: 13,
  },
  uploadBtn: {
    backgroundColor: "#059669",
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: 8,
  },
  uploadBtnText: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 13,
  },
  btnDisabled: {
    opacity: 0.5,
  },
});

export default UploadOfflineModal;
