// ==============================================================================
// Author: JAVITH 05-12-2026,SuMu
// Project: Supermarket Retail POS
// File: frontend/src/screens/ParamMasterScreen.tsx
// Description: Unipro-only tblMaParamMaster configuration screen.
//              Protected by UNIPRO_SETUP_PIN so store users/cashiers cannot
//              access or modify company-level database parameters.
// ==============================================================================

import React, { useMemo, useState } from "react";
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBackendBaseUrl } from "../config/appConfig";

const API_URL = getBackendBaseUrl();

export interface ParamMasterRow {
  paramGroup: string;
  paramCode: string;
  description: string;
  value: string;
}

interface ParamMasterScreenProps {
  onClose: () => void;
  onParamsUpdated?: (paramMaster: any, billingConfig: any) => void;
  initialVerifiedPin?: string | null;
}

export default function ParamMasterScreen({
  onClose,
  onParamsUpdated,
  initialVerifiedPin = null,
}: ParamMasterScreenProps) {
  const [setupPin, setSetupPin] = useState("");
  const [verifiedPin, setVerifiedPin] = useState<string | null>(initialVerifiedPin);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const [rows, setRows] = useState<ParamMasterRow[]>([]);
  const [editedValues, setEditedValues] = useState<Record<string, string>>({});
  const [activeGroup, setActiveGroup] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error";
    msg: string;
  } | null>(null);

  // JAVITH 22-12-2026,SuMu: Reuse already-verified Unipro passcode when opened from AppConfigScreen; standalone still prompts.
  React.useEffect(() => {
    if (!initialVerifiedPin) return;
    let cancelled = false;
    setIsLoading(true);
    fetch(`${API_URL}/api/params`, {
      headers: { "x-unipro-pin": initialVerifiedPin },
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok && data.success && Array.isArray(data.rows)) {
          setRows(data.rows);
        } else {
          setVerifiedPin(null);
          setAuthError(data.message || "Invalid Unipro Setup Passcode.");
        }
      })
      .catch((e: any) => {
        if (!cancelled) {
          setStatusBanner({
            type: "error",
            msg: e.message || "Failed to load tblMaParamMaster.",
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialVerifiedPin]);

  const handleUnlock = async () => {
    const trimmed = setupPin.trim();
    if (!trimmed) {
      setAuthError("Please enter the Unipro Setup Passcode.");
      return;
    }
    setIsVerifying(true);
    setAuthError(null);
    try {
      const verifyRes = await fetch(`${API_URL}/api/params/verify-access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupPin: trimmed }),
      });
      const verifyData = await verifyRes.json();
      if (!verifyRes.ok || !verifyData.success) {
        setAuthError(verifyData.message || "Invalid Unipro Setup Passcode.");
        return;
      }

      setVerifiedPin(trimmed);
      setIsLoading(true);
      const res = await fetch(`${API_URL}/api/params`, {
        headers: { "x-unipro-pin": trimmed },
      });
      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.rows)) {
        setRows(data.rows);
      } else {
        setStatusBanner({
          type: "error",
          msg: data.message || "Failed to load tblMaParamMaster.",
        });
      }
    } catch (e: any) {
      setAuthError(e.message || "Unable to reach backend server.");
    } finally {
      setIsVerifying(false);
      setIsLoading(false);
    }
  };

  const groups = useMemo(() => {
    const set = new Set<string>();
    rows.forEach((r) => set.add(r.paramGroup || "GENERAL"));
    return ["ALL", ...Array.from(set).sort()];
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      const matchesGroup = activeGroup === "ALL" || r.paramGroup === activeGroup;
      const matchesSearch =
        !q ||
        r.paramCode.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.paramGroup.toLowerCase().includes(q);
      return matchesGroup && matchesSearch;
    });
  }, [rows, activeGroup, searchQuery]);

  const handleValueChange = (paramCode: string, nextVal: string) => {
    setEditedValues((prev) => ({
      ...prev,
      [paramCode]: nextVal,
    }));
    setStatusBanner(null);
  };

  const handleSave = async () => {
    if (!verifiedPin) return;
    const updates = Object.entries(editedValues).map(([paramCode, value]) => ({
      paramCode,
      value,
    }));
    if (updates.length === 0) {
      setStatusBanner({ type: "success", msg: "No changes to save." });
      return;
    }

    setIsSaving(true);
    setStatusBanner(null);
    try {
      const res = await fetch(`${API_URL}/api/params`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-unipro-pin": verifiedPin,
        },
        body: JSON.stringify({ updates }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatusBanner({
          type: "error",
          msg: data.message || "Failed to save parameters.",
        });
        return;
      }

      if (Array.isArray(data.rows)) {
        setRows(data.rows);
      }
      setEditedValues({});
      setStatusBanner({
        type: "success",
        msg: data.message || "Parameters updated in tblMaParamMaster.",
      });

      // Keep @pos_active_session in sync if a session is active
      try {
        const stored = await AsyncStorage.getItem("@pos_active_session");
        if (stored) {
          const parsed = JSON.parse(stored);
          parsed.paramMaster = data.paramMaster || parsed.paramMaster;
          await AsyncStorage.setItem("@pos_active_session", JSON.stringify(parsed));
        }
      } catch {}

      if (onParamsUpdated && data.paramMaster) {
        onParamsUpdated(data.paramMaster, data.billingConfig);
      }
    } catch (e: any) {
      setStatusBanner({
        type: "error",
        msg: e.message || "Network error while saving parameters.",
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (!verifiedPin) {
    return (
      <View style={styles.lockContainer}>
        <View style={styles.lockCard}>
          <View style={styles.lockIconCircle}>
            <MaterialCommunityIcons name="shield-lock" size={34} color="#881337" />
          </View>
          <Text style={styles.lockTitle}>Unipro ParamMaster Setup</Text>
          <Text style={styles.lockSubtitle}>
            Restricted to Unipro support & company deployment setup. Store cashiers do not have access.
          </Text>

          <TextInput
            style={styles.pinInput}
            placeholder="Enter Unipro Setup Passcode"
            placeholderTextColor="#94a3b8"
            secureTextEntry
            autoFocus
            value={setupPin}
            onChangeText={(t) => {
              setSetupPin(t);
              setAuthError(null);
            }}
            onSubmitEditing={handleUnlock}
          />

          {authError ? (
            <View style={styles.lockErrorBox}>
              <MaterialCommunityIcons name="alert-circle" size={16} color="#dc2626" />
              <Text style={styles.lockErrorText}>{authError}</Text>
            </View>
          ) : null}

          <View style={styles.lockActions}>
            <TouchableOpacity style={styles.lockCancelBtn} onPress={onClose}>
              <Text style={styles.lockCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.lockUnlockBtn, isVerifying && { opacity: 0.65 }]}
              onPress={handleUnlock}
              disabled={isVerifying}
            >
              {isVerifying ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <>
                  <MaterialCommunityIcons name="lock-open-outline" size={18} color="#ffffff" />
                  <Text style={styles.lockUnlockText}>Unlock</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  const dirtyCount = Object.keys(editedValues).length;

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <MaterialCommunityIcons name="database-cog" size={24} color="#881337" />
          <View style={{ marginLeft: 10 }}>
            <Text style={styles.headerTitle}>Unipro ParamMaster (tblMaParamMaster)</Text>
            <Text style={styles.headerSubtitle}>
              Company-level SQL Server flags ({rows.length} parameters)
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          <TouchableOpacity
            style={[styles.saveBtn, (isSaving || dirtyCount === 0) && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={isSaving}
          >
            {isSaving ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <>
                <MaterialCommunityIcons name="content-save" size={18} color="#ffffff" />
                <Text style={styles.saveBtnText}>
                  Save{dirtyCount > 0 ? ` (${dirtyCount})` : ""}
                </Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <MaterialCommunityIcons name="close" size={22} color="#475569" />
          </TouchableOpacity>
        </View>
      </View>

      {statusBanner ? (
        <View
          style={[
            styles.banner,
            statusBanner.type === "success" ? styles.bannerSuccess : styles.bannerError,
          ]}
        >
          <MaterialCommunityIcons
            name={statusBanner.type === "success" ? "check-circle" : "alert-circle"}
            size={18}
            color={statusBanner.type === "success" ? "#166534" : "#991b1b"}
          />
          <Text
            style={[
              styles.bannerText,
              { color: statusBanner.type === "success" ? "#166534" : "#991b1b" },
            ]}
          >
            {statusBanner.msg}
          </Text>
        </View>
      ) : null}

      <View style={styles.mainBody}>
        {/* Left Group Sidebar */}
        <View style={styles.sidebar}>
          <ScrollView showsVerticalScrollIndicator={false}>
            {groups.map((grp) => {
              const isSelected = activeGroup === grp;
              const count =
                grp === "ALL" ? rows.length : rows.filter((r) => r.paramGroup === grp).length;
              return (
                <TouchableOpacity
                  key={grp}
                  style={[styles.groupTab, isSelected && styles.groupTabActive]}
                  onPress={() => setActiveGroup(grp)}
                >
                  <Text
                    style={[styles.groupTabText, isSelected && styles.groupTabTextActive]}
                    numberOfLines={1}
                  >
                    {grp}
                  </Text>
                  <View style={[styles.badge, isSelected && styles.badgeActive]}>
                    <Text style={[styles.badgeText, isSelected && styles.badgeTextActive]}>
                      {count}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        {/* Right List */}
        <View style={styles.contentArea}>
          <View style={styles.searchBox}>
            <MaterialCommunityIcons name="magnify" size={20} color="#64748b" />
            <TextInput
              style={styles.searchInput}
              placeholder="Search ParamCode or Description..."
              placeholderTextColor="#94a3b8"
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {searchQuery.length > 0 ? (
              <TouchableOpacity onPress={() => setSearchQuery("")}>
                <MaterialCommunityIcons name="close-circle" size={18} color="#94a3b8" />
              </TouchableOpacity>
            ) : null}
          </View>

          {isLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color="#881337" />
              <Text style={{ marginTop: 10, color: "#64748b" }}>
                Loading tblMaParamMaster...
              </Text>
            </View>
          ) : (
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
              {filteredRows.map((row) => {
                const isModified = row.paramCode in editedValues;
                const currentVal = isModified ? editedValues[row.paramCode] : row.value;
                const origUpper = String(row.value || "").trim().toUpperCase();
                const isZeroOne = origUpper === "0" || origUpper === "1";
                const isYesNo = origUpper === "Y" || origUpper === "N";

                return (
                  <View
                    key={row.paramCode}
                    style={[styles.paramCard, isModified && styles.paramCardModified]}
                  >
                    <View style={styles.paramInfo}>
                      <View style={styles.paramHeaderRow}>
                        <Text style={styles.paramCodeText}>{row.paramCode}</Text>
                        <View style={styles.groupChip}>
                          <Text style={styles.groupChipText}>{row.paramGroup}</Text>
                        </View>
                      </View>
                      <Text style={styles.paramDesc}>
                        {row.description || "Database parameter setting"}
                      </Text>
                    </View>

                    <View style={styles.paramControl}>
                      {isZeroOne ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: "700",
                              color: currentVal === "1" ? "#166534" : "#64748b",
                            }}
                          >
                            {currentVal === "1" ? "Enabled (1)" : "Disabled (0)"}
                          </Text>
                          <Switch
                            value={currentVal === "1"}
                            onValueChange={(v) =>
                              handleValueChange(row.paramCode, v ? "1" : "0")
                            }
                            trackColor={{ false: "#cbd5e1", true: "#86efac" }}
                            thumbColor={currentVal === "1" ? "#16a34a" : "#f8fafc"}
                          />
                        </View>
                      ) : isYesNo ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: "700",
                              color: currentVal.toUpperCase() === "Y" ? "#166534" : "#64748b",
                            }}
                          >
                            {currentVal.toUpperCase() === "Y" ? "Yes (Y)" : "No (N)"}
                          </Text>
                          <Switch
                            value={currentVal.toUpperCase() === "Y"}
                            onValueChange={(v) =>
                              handleValueChange(row.paramCode, v ? "Y" : "N")
                            }
                            trackColor={{ false: "#cbd5e1", true: "#86efac" }}
                            thumbColor={
                              currentVal.toUpperCase() === "Y" ? "#16a34a" : "#f8fafc"
                            }
                          />
                        </View>
                      ) : (
                        <TextInput
                          style={styles.valueInput}
                          value={String(currentVal ?? "")}
                          onChangeText={(t) => handleValueChange(row.paramCode, t)}
                        />
                      )}
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  lockContainer: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.72)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  lockCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 24,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  lockIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#fff1f2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  lockTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#0f172a",
    marginBottom: 6,
  },
  lockSubtitle: {
    fontSize: 13,
    color: "#64748b",
    textAlign: "center",
    lineHeight: 19,
    marginBottom: 18,
  },
  pinInput: {
    width: "100%",
    height: 44,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: "700",
    color: "#0f172a",
    textAlign: "center",
    marginBottom: 12,
  },
  lockErrorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    width: "100%",
    marginBottom: 12,
  },
  lockErrorText: {
    color: "#dc2626",
    fontSize: 12.5,
    fontWeight: "600",
    flex: 1,
  },
  lockActions: {
    flexDirection: "row",
    gap: 10,
    width: "100%",
    marginTop: 4,
  },
  lockCancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: "#f1f5f9",
    alignItems: "center",
    justifyContent: "center",
  },
  lockCancelText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#475569",
  },
  lockUnlockBtn: {
    flex: 1.3,
    height: 44,
    borderRadius: 10,
    backgroundColor: "#881337",
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  lockUnlockText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
  container: {
    flex: 1,
    backgroundColor: "#f8fafc",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#ffffff",
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#0f172a",
  },
  headerSubtitle: {
    fontSize: 12,
    color: "#64748b",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#881337",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 8,
  },
  saveBtnText: {
    color: "#ffffff",
    fontSize: 13.5,
    fontWeight: "700",
  },
  closeBtn: {
    padding: 8,
    backgroundColor: "#f1f5f9",
    borderRadius: 8,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  bannerSuccess: {
    backgroundColor: "#dcfce7",
  },
  bannerError: {
    backgroundColor: "#fee2e2",
  },
  bannerText: {
    fontSize: 13,
    fontWeight: "600",
  },
  mainBody: {
    flex: 1,
    flexDirection: "row",
  },
  sidebar: {
    width: 220,
    backgroundColor: "#ffffff",
    borderRightWidth: 1,
    borderRightColor: "#e2e8f0",
    paddingVertical: 10,
    paddingHorizontal: 10,
  },
  groupTab: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginBottom: 4,
  },
  groupTabActive: {
    backgroundColor: "#fff1f2",
  },
  groupTabText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: "#475569",
    marginRight: 6,
  },
  groupTabTextActive: {
    color: "#881337",
    fontWeight: "700",
  },
  badge: {
    backgroundColor: "#f1f5f9",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
  },
  badgeActive: {
    backgroundColor: "#fecdd3",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#64748b",
  },
  badgeTextActive: {
    color: "#881337",
  },
  contentArea: {
    flex: 1,
    padding: 16,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 42,
    marginBottom: 14,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    fontSize: 14,
    color: "#0f172a",
  },
  centerBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  paramCard: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#ffffff",
    padding: 14,
    borderRadius: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  paramCardModified: {
    borderColor: "#881337",
    backgroundColor: "#fff1f2",
  },
  paramInfo: {
    flex: 1,
    paddingRight: 16,
  },
  paramHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  paramCodeText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#0f172a",
  },
  groupChip: {
    backgroundColor: "#f1f5f9",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  groupChipText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#475569",
  },
  paramDesc: {
    fontSize: 12.5,
    color: "#64748b",
  },
  paramControl: {
    alignItems: "flex-end",
  },
  valueInput: {
    width: 180,
    height: 36,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    paddingHorizontal: 10,
    fontSize: 13,
    fontWeight: "600",
    color: "#0f172a",
    textAlign: "right",
  },
});
