// ==============================================================================
// Author: JAVITH, BAVANI 30-10-2026
// Project: Supermarket Retail POS
// Module: App Configuration Management Screen
// File: frontend/src/screens/AppConfigScreen.tsx
// Description: Responsive, professional configuration management interface.
//              Organizes all 89 active VB.NET App.config settings across 10 categories
//              with specialized controls (Switch, Number, Text, Masked Secrets).
// ==============================================================================

import React, { useState, useMemo, useEffect } from "react";
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
  Alert,
  Platform,
  Modal,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useAppConfig } from "../config/ConfigContext";
import { ConfigCategory, AppConfig, ConfigItemMetadata } from "../config/configTypes";
import { getBackendBaseUrl } from "../config/appConfig";
// JAVITH 05-12-2026,SuMu: Import Unipro-locked ParamMasterScreen (accessible only via Unipro Setup Passcode)
import ParamMasterScreen from "./ParamMasterScreen";

const API_URL = getBackendBaseUrl();

interface AppConfigScreenProps {
  onClose: () => void;
}

const CATEGORIES: { id: ConfigCategory; label: string; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
  { id: "General Settings", label: "General", icon: "cog-outline" },
  { id: "Database Settings", label: "Database", icon: "database-outline" },
  { id: "Printer Settings", label: "Printer", icon: "printer-outline" },
  { id: "Receipt Settings", label: "Receipt", icon: "receipt" },
  { id: "Payment Settings", label: "Payment", icon: "credit-card-outline" },
  { id: "NETS Settings", label: "NETS", icon: "credit-card-check-outline" },
  { id: "YeahPay Settings", label: "YeahPay", icon: "qrcode-scan" },
  { id: "Data Sync Settings", label: "Data Sync", icon: "sync" },
  { id: "License Settings", label: "License", icon: "shield-key-outline" },
  { id: "Device Settings", label: "Device", icon: "scale" },
];

export default function AppConfigScreen({ onClose }: AppConfigScreenProps) {
  const { config, items, isLoading, updateConfig, resetToDefaults, refreshConfig } = useAppConfig();

  const [activeCategory, setActiveCategory] = useState<ConfigCategory>("General Settings");
  const [searchQuery, setSearchQuery] = useState("");
  const [editedValues, setEditedValues] = useState<Record<string, any>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ type: "success" | "error"; msg: string } | null>(null);
  const [isTestingPrinter, setIsTestingPrinter] = useState(false);
  const [isTestingDrawer, setIsTestingDrawer] = useState(false);
  // JAVITH 04-12-2026,SuMu: Dynamically fetch installed Windows printers from GET /api/print/printers (no hardcoded list)
  const [installedPrinters, setInstalledPrinters] = useState<string[]>([]);
  const [defaultPrinterName, setDefaultPrinterName] = useState<string>("");
  const [isLoadingPrinters, setIsLoadingPrinters] = useState<boolean>(false);
  const [showPrinterPicker, setShowPrinterPicker] = useState<boolean>(false);
  const [showParamMasterModal, setShowParamMasterModal] = useState<boolean>(false);
  // JAVITH 22-12-2026,SuMu: Gate AppConfigScreen with the same Unipro Setup Passcode used by ParamMasterScreen.
  const [setupPin, setSetupPin] = useState<string>("");
  const [verifiedPin, setVerifiedPin] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);

  const handleUnlockConfig = async () => {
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
    } catch (e: any) {
      setAuthError(e.message || "Unable to reach backend server.");
    } finally {
      setIsVerifying(false);
    }
  };

  const fetchInstalledPrinters = async () => {
    setIsLoadingPrinters(true);
    try {
      const res = await fetch(`${API_URL}/api/print/printers`);
      const data = await res.json();
      if (res.ok && data.success) {
        const list = Array.isArray(data.printers)
          ? data.printers.map((p: any) => String(p).trim()).filter(Boolean)
          : [];
        setInstalledPrinters(list);
        if (data.defaultPrinter) {
          setDefaultPrinterName(String(data.defaultPrinter).trim());
        }
      }
    } catch {
      // Non-fatal if backend offline
    } finally {
      setIsLoadingPrinters(false);
    }
  };

  useEffect(() => {
    fetchInstalledPrinters();
  }, []);

  // Group items by category
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const matchesCategory = item.category === activeCategory;
      const matchesSearch =
        !searchQuery.trim() ||
        item.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.key.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.desc.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [items, activeCategory, searchQuery]);

  // Handle local change in input
  const handleChange = (key: string, value: any) => {
    setEditedValues((prev) => ({
      ...prev,
      [key]: value,
    }));
    setSaveStatus(null);
  };

  // Get current active value (either modified or original)
  const getValue = (item: ConfigItemMetadata) => {
    if (item.key in editedValues) {
      return editedValues[item.key];
    }
    return config[item.key];
  };

  // Save changes
  const handleSave = async () => {
    if (Object.keys(editedValues).length === 0) {
      setSaveStatus({ type: "success", msg: "No changes to save." });
      return;
    }

    setIsSaving(true);
    setSaveStatus(null);
    try {
      const ok = await updateConfig(editedValues);
      if (ok) {
        setEditedValues({});
        setSaveStatus({ type: "success", msg: "Configuration successfully saved and persisted!" });
      } else {
        setSaveStatus({ type: "error", msg: "Failed to save configuration." });
      }
    } catch (e: any) {
      setSaveStatus({ type: "error", msg: e.message || "An error occurred during save." });
    } finally {
      setIsSaving(false);
    }
  };

  // Reset to original defaults
  const handleReset = async () => {
    const confirmReset = () => {
      setIsSaving(true);
      resetToDefaults()
        .then((ok) => {
          if (ok) {
            setEditedValues({});
            setSaveStatus({ type: "success", msg: "Reset to default settings!" });
          } else {
            setSaveStatus({ type: "error", msg: "Failed to reset configuration." });
          }
        })
        .finally(() => setIsSaving(false));
    };

    if (Platform.OS === "web") {
      if (window.confirm("Are you sure you want to restore all settings to default values?")) {
        confirmReset();
      }
    } else {
      Alert.alert(
        "Confirm Reset",
        "Restore all settings back to default values?",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Reset", style: "destructive", onPress: confirmReset },
        ]
      );
    }
  };

  const hasUnsavedChanges = Object.keys(editedValues).length > 0;

  if (!verifiedPin) {
    return (
      <View style={styles.lockContainer}>
        <View style={styles.lockCard}>
          <View style={styles.lockIconCircle}>
            <MaterialCommunityIcons name="shield-lock" size={34} color="#881337" />
          </View>
          <Text style={styles.lockTitle}>Unipro Config Setup</Text>
          <Text style={styles.lockSubtitle}>
            Restricted to Unipro support & company deployment setup. Store cashiers do not have access.
          </Text>

          <TextInput
            style={styles.lockPinInput}
            placeholder="Enter Unipro Setup Passcode"
            placeholderTextColor="#94a3b8"
            secureTextEntry
            autoFocus
            value={setupPin}
            onChangeText={(t) => {
              setSetupPin(t);
              setAuthError(null);
            }}
            onSubmitEditing={handleUnlockConfig}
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
              onPress={handleUnlockConfig}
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

  return (
    <View style={styles.container}>
      {/* Top Header Bar */}
      <View style={styles.header}>
        <View style={styles.headerTitleRow}>
          <MaterialCommunityIcons name="tune" size={26} color="#3d6c46" />
          <View style={{ marginLeft: 10 }}>
            <Text style={styles.headerTitle}>System Configuration</Text>
            <Text style={styles.headerSubtitle}>
              {items.length} Active System Settings
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          {/* JAVITH 05-12-2026,SuMu: Unipro-only ParamMaster entry (always gated by UNIPRO_SETUP_PIN) */}
          <TouchableOpacity
            style={[styles.btn, styles.btnSecondary, { marginRight: 8, borderColor: "#fecdd3", backgroundColor: "#fff1f2" }]}
            onPress={() => setShowParamMasterModal(true)}
            disabled={isSaving}
          >
            <MaterialCommunityIcons name="shield-lock-outline" size={16} color="#881337" />
            <Text style={[styles.btnSecondaryText, { color: "#881337" }]}>ParamMaster</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.btn, styles.btnSecondary, { marginRight: 8 }]}
            onPress={() => refreshConfig()}
            disabled={isSaving}
          >
            <MaterialCommunityIcons name="refresh" size={16} color="#475569" />
            <Text style={styles.btnSecondaryText}>Reload</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.btn, styles.btnDanger, { marginRight: 8 }]}
            onPress={handleReset}
            disabled={isSaving}
          >
            <MaterialCommunityIcons name="restore" size={16} color="#dc2626" />
            <Text style={styles.btnDangerText}>Restore Defaults</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.btn, styles.btnPrimary, { marginRight: 8 }]}
            onPress={handleSave}
            disabled={isSaving || !hasUnsavedChanges}
          >
            {isSaving ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <>
                <MaterialCommunityIcons name="content-save" size={16} color="#fff" />
                <Text style={styles.btnPrimaryText}>
                  Save Changes {hasUnsavedChanges ? `(${Object.keys(editedValues).length})` : ""}
                </Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <MaterialCommunityIcons name="close" size={22} color="#64748b" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Save status notification */}
      {saveStatus && (
        <View
          style={[
            styles.statusBanner,
            saveStatus.type === "success" ? styles.statusSuccess : styles.statusError,
          ]}
        >
          <MaterialCommunityIcons
            name={saveStatus.type === "success" ? "check-circle" : "alert-circle"}
            size={18}
            color={saveStatus.type === "success" ? "#166534" : "#991b1b"}
          />
          <Text
            style={[
              styles.statusText,
              saveStatus.type === "success" ? { color: "#166534" } : { color: "#991b1b" },
            ]}
          >
            {saveStatus.msg}
          </Text>
        </View>
      )}

      {/* Main Body */}
      <View style={styles.body}>
        {/* Left Category Navigation Sidebar */}
        <View style={styles.sidebar}>
          <Text style={styles.sidebarSectionTitle}>CATEGORIES</Text>
          <ScrollView showsVerticalScrollIndicator={false}>
            {CATEGORIES.map((cat) => {
              const count = items.filter((i) => i.category === cat.id).length;
              const isSelected = activeCategory === cat.id;
              return (
                <TouchableOpacity
                  key={cat.id}
                  style={[styles.categoryTab, isSelected && styles.categoryTabActive]}
                  onPress={() => {
                    setActiveCategory(cat.id);
                    setSaveStatus(null);
                  }}
                >
                  <MaterialCommunityIcons
                    name={cat.icon}
                    size={20}
                    color={isSelected ? "#3d6c46" : "#64748b"}
                  />
                  <Text style={[styles.categoryTabText, isSelected && styles.categoryTabTextActive]}>
                    {cat.label}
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

        {/* Right Settings Content Area */}
        <View style={styles.content}>
          {/* Search bar inside category */}
          <View style={styles.searchRow}>
            <MaterialCommunityIcons name="magnify" size={20} color="#94a3b8" />
            <TextInput
              style={styles.searchInput}
              placeholder={`Search settings in ${activeCategory}...`}
              placeholderTextColor="#94a3b8"
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {searchQuery ? (
              <TouchableOpacity onPress={() => setSearchQuery("")}>
                <MaterialCommunityIcons name="close-circle" size={18} color="#94a3b8" />
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Quick Hardware Diagnostic Actions for Printer Settings */}
          {activeCategory === "Printer Settings" && (
            <View
              style={{
                flexDirection: "row",
                gap: 12,
                backgroundColor: "#f8fafc",
                padding: 12,
                borderRadius: 8,
                marginBottom: 14,
                borderWidth: 1,
                borderColor: "#e2e8f0",
                alignItems: "center",
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: "700", color: "#334155", marginRight: "auto" }}>
                Hardware Diagnostics:
              </Text>

              <TouchableOpacity
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: "#0284c7",
                  paddingVertical: 7,
                  paddingHorizontal: 12,
                  borderRadius: 6,
                }}
                disabled={isTestingPrinter}
                onPress={async () => {
                  setIsTestingPrinter(true);
                  try {
                    const targetPrinter = config.ReceiptPrinter || "TD80 Printer";
                    const res = await fetch(`http://localhost:5000/api/print/test`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ printerName: targetPrinter, terminalCode: "HQPC2" }),
                    });
                    const data = await res.json();
                    if (res.ok && data.success) {
                      setSaveStatus({ type: "success", msg: `Test slip spooled to [${data.printer}]!` });
                    } else {
                      setSaveStatus({ type: "error", msg: data.message || "Failed to print test slip." });
                    }
                  } catch (e: any) {
                    setSaveStatus({ type: "error", msg: e.message || "Cannot reach print service." });
                  } finally {
                    setIsTestingPrinter(false);
                  }
                }}
              >
                {isTestingPrinter ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <MaterialCommunityIcons name="printer-check" size={16} color="#fff" style={{ marginRight: 6 }} />
                    <Text style={{ color: "#fff", fontWeight: "700", fontSize: 12 }}>Test Receipt Slip</Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: "#059669",
                  paddingVertical: 7,
                  paddingHorizontal: 12,
                  borderRadius: 6,
                }}
                disabled={isTestingDrawer}
                onPress={async () => {
                  setIsTestingDrawer(true);
                  try {
                    const targetPrinter = config.ReceiptPrinter || "TD80 Printer";
                    const res = await fetch(`http://localhost:5000/api/cash-drawer/kick`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ printerName: targetPrinter, terminalCode: "HQPC2" }),
                    });
                    const data = await res.json();
                    if (res.ok && data.success) {
                      setSaveStatus({ type: "success", msg: `Drawer kick pulse sent to [${data.printer}]!` });
                    } else {
                      setSaveStatus({ type: "error", msg: data.message || "Failed to kick drawer." });
                    }
                  } catch (e: any) {
                    setSaveStatus({ type: "error", msg: e.message || "Cannot reach cash drawer service." });
                  } finally {
                    setIsTestingDrawer(false);
                  }
                }}
              >
                {isTestingDrawer ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <MaterialCommunityIcons name="cash-register" size={16} color="#fff" style={{ marginRight: 6 }} />
                    <Text style={{ color: "#fff", fontWeight: "700", fontSize: 12 }}>Test Kick Drawer</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}

          {isLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color="#3d6c46" />
              <Text style={{ marginTop: 12, color: "#64748b" }}>Loading configuration from server...</Text>
            </View>
          ) : (
            <ScrollView style={styles.settingsScroll} showsVerticalScrollIndicator={true}>
              {filteredItems.map((item) => {
                const currentVal = getValue(item);
                const isModified = item.key in editedValues;

                return (
                  <View key={item.key} style={[styles.settingRow, isModified && styles.settingRowModified]}>
                    {/* Setting Title & Desc */}
                    <View style={styles.settingInfo}>
                      <View style={{ flexDirection: "row", alignItems: "center" }}>
                        <Text style={styles.settingLabel}>{item.label}</Text>
                        <Text style={styles.settingKeyBadge}>({item.key})</Text>
                        {item.isSecret && (
                          <View style={styles.secretTag}>
                            <MaterialCommunityIcons name="lock" size={11} color="#b45309" />
                            <Text style={styles.secretTagText}>Secret</Text>
                          </View>
                        )}
                        {isModified && <Text style={styles.modifiedIndicator}>* Unsaved</Text>}
                      </View>
                      <Text style={styles.settingDesc}>{item.desc}</Text>
                    </View>

                    {/* Setting Interactive Control */}
                    <View style={styles.settingControl}>
                      {item.type === "boolean" ? (
                        <View style={{ flexDirection: "row", alignItems: "center" }}>
                          <Text style={{ marginRight: 8, fontSize: 13, fontWeight: "600", color: currentVal == 1 ? "#166534" : "#64748b" }}>
                            {currentVal == 1 ? "Enabled (1)" : "Disabled (0)"}
                          </Text>
                          <Switch
                            value={currentVal == 1 || currentVal === true}
                            onValueChange={(val) => handleChange(item.key, val ? 1 : 0)}
                            trackColor={{ false: "#cbd5e1", true: "#86efac" }}
                            thumbColor={currentVal == 1 ? "#22c55e" : "#f8fafc"}
                          />
                        </View>
                      ) : item.type === "boolean_yn" ? (
                        <View style={{ flexDirection: "row", alignItems: "center" }}>
                          <Text style={{ marginRight: 8, fontSize: 13, fontWeight: "600", color: currentVal === "Y" ? "#166534" : "#64748b" }}>
                            {currentVal === "Y" ? "Yes (Y)" : "No (N)"}
                          </Text>
                          <Switch
                            value={currentVal === "Y"}
                            onValueChange={(val) => handleChange(item.key, val ? "Y" : "N")}
                            trackColor={{ false: "#cbd5e1", true: "#86efac" }}
                            thumbColor={currentVal === "Y" ? "#22c55e" : "#f8fafc"}
                          />
                        </View>
                      ) : item.key === "ReceiptPrinter" ? (
                        <View style={styles.printerDropdownRow}>
                          <TouchableOpacity
                            style={styles.printerDropdownBtn}
                            onPress={() => {
                              if (installedPrinters.length === 0) fetchInstalledPrinters();
                              setShowPrinterPicker(true);
                            }}
                            activeOpacity={0.75}
                          >
                            <MaterialCommunityIcons name="printer-outline" size={16} color="#475569" />
                            <Text style={styles.printerDropdownText} numberOfLines={1}>
                              {String(currentVal || "").trim() || "Select PC Printer..."}
                            </Text>
                            <MaterialCommunityIcons name="chevron-down" size={18} color="#64748b" />
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.printerRefreshBtn}
                            onPress={fetchInstalledPrinters}
                            activeOpacity={0.75}
                          >
                            {isLoadingPrinters ? (
                              <ActivityIndicator size="small" color="#3d6c46" />
                            ) : (
                              <MaterialCommunityIcons name="refresh" size={17} color="#3d6c46" />
                            )}
                          </TouchableOpacity>
                        </View>
                      ) : item.type === "number" ? (
                        <TextInput
                          style={styles.numberInput}
                          keyboardType="numeric"
                          value={String(currentVal ?? "")}
                          onChangeText={(text) => handleChange(item.key, Number(text) || 0)}
                        />
                      ) : (
                        <TextInput
                          style={[styles.textInput, item.isSecret && styles.secretInput]}
                          secureTextEntry={item.isSecret && currentVal === "********"}
                          editable={!item.isSecret}
                          value={String(currentVal ?? "")}
                          onChangeText={(text) => handleChange(item.key, text)}
                        />
                      )}
                    </View>
                  </View>
                );
              })}
              {filteredItems.length === 0 && (
                <View style={styles.centerBox}>
                  <Text style={{ color: "#94a3b8" }}>No configuration settings match this query.</Text>
                </View>
              )}
            </ScrollView>
          )}
        </View>
      </View>

      {/* JAVITH 04-12-2026,SuMu: Installed PC Printers Dropdown Modal */}
      <Modal
        visible={showPrinterPicker}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPrinterPicker(false)}
      >
        <TouchableOpacity
          style={styles.printerModalBackdrop}
          activeOpacity={1}
          onPress={() => setShowPrinterPicker(false)}
        >
          <View
            style={styles.printerModalCard}
            onStartShouldSetResponder={() => true}
            onTouchEnd={(e) => e.stopPropagation()}
          >
            <View style={styles.printerModalHeader}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <MaterialCommunityIcons name="printer-search" size={20} color="#1e293b" />
                <Text style={styles.printerModalTitle}>Select Installed PC Printer</Text>
              </View>
              <TouchableOpacity
                onPress={fetchInstalledPrinters}
                style={styles.printerRefreshBtn}
              >
                {isLoadingPrinters ? (
                  <ActivityIndicator size="small" color="#3d6c46" />
                ) : (
                  <MaterialCommunityIcons name="refresh" size={17} color="#3d6c46" />
                )}
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 320 }}>
              {isLoadingPrinters && installedPrinters.length === 0 ? (
                <View style={{ padding: 24, alignItems: "center" }}>
                  <ActivityIndicator size="small" color="#3d6c46" />
                  <Text style={{ marginTop: 8, color: "#64748b", fontSize: 13 }}>
                    Scanning Windows printers...
                  </Text>
                </View>
              ) : installedPrinters.length === 0 ? (
                <View style={{ padding: 24, alignItems: "center" }}>
                  <Text style={{ color: "#64748b", fontSize: 13, textAlign: "center" }}>
                    No installed printers found on this PC.
                  </Text>
                </View>
              ) : (
                installedPrinters.map((printerName) => {
                  const activePrinter = String(
                    ("ReceiptPrinter" in editedValues
                      ? editedValues.ReceiptPrinter
                      : config.ReceiptPrinter) || ""
                  ).trim();
                  const isSelected = activePrinter.toUpperCase() === printerName.toUpperCase();
                  const isDefault =
                    defaultPrinterName &&
                    defaultPrinterName.toUpperCase() === printerName.toUpperCase();
                  return (
                    <TouchableOpacity
                      key={printerName}
                      style={[
                        styles.printerOptionRow,
                        isSelected && styles.printerOptionRowActive,
                      ]}
                      onPress={() => {
                        handleChange("ReceiptPrinter", printerName);
                        setShowPrinterPicker(false);
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                        <MaterialCommunityIcons
                          name={isSelected ? "check-circle" : "printer-outline"}
                          size={18}
                          color={isSelected ? "#16a34a" : "#64748b"}
                        />
                        <Text
                          style={[
                            styles.printerOptionText,
                            isSelected && { fontWeight: "700", color: "#14532d" },
                          ]}
                          numberOfLines={1}
                        >
                          {printerName}
                        </Text>
                      </View>
                      {isDefault ? (
                        <View style={styles.printerDefaultBadge}>
                          <Text style={styles.printerDefaultBadgeText}>Default</Text>
                        </View>
                      ) : null}
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>

            <TouchableOpacity
              style={styles.printerModalCloseBtn}
              onPress={() => setShowPrinterPicker(false)}
            >
              <Text style={styles.printerModalCloseText}>Close</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* JAVITH 05-12-2026,SuMu: Unipro-locked ParamMaster Modal */}
      <Modal
        visible={showParamMasterModal}
        animationType="slide"
        onRequestClose={() => setShowParamMasterModal(false)}
      >
        <ParamMasterScreen
          onClose={() => setShowParamMasterModal(false)}
          initialVerifiedPin={verifiedPin}
        />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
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
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#0f172a",
  },
  headerSubtitle: {
    fontSize: 12,
    color: "#64748b",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 6,
  },
  btnPrimary: {
    backgroundColor: "#3d6c46",
  },
  btnPrimaryText: {
    color: "#ffffff",
    fontWeight: "600",
    fontSize: 13,
    marginLeft: 6,
  },
  btnSecondary: {
    backgroundColor: "#e2e8f0",
  },
  btnSecondaryText: {
    color: "#334155",
    fontWeight: "600",
    fontSize: 13,
    marginLeft: 6,
  },
  btnDanger: {
    backgroundColor: "#fee2e2",
  },
  btnDangerText: {
    color: "#b91c1c",
    fontWeight: "600",
    fontSize: 13,
    marginLeft: 6,
  },
  closeBtn: {
    padding: 8,
    borderRadius: 6,
    backgroundColor: "#f1f5f9",
    marginLeft: 8,
  },
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  statusSuccess: {
    backgroundColor: "#dcfce7",
    borderBottomColor: "#bbf7d0",
  },
  statusError: {
    backgroundColor: "#fee2e2",
    borderBottomColor: "#fecaca",
  },
  statusText: {
    marginLeft: 8,
    fontSize: 13,
    fontWeight: "500",
  },
  body: {
    flex: 1,
    flexDirection: "row",
  },
  sidebar: {
    width: 240,
    backgroundColor: "#ffffff",
    borderRightWidth: 1,
    borderRightColor: "#e2e8f0",
    paddingVertical: 12,
  },
  sidebarSectionTitle: {
    fontSize: 11,
    fontWeight: "700",
    color: "#94a3b8",
    paddingHorizontal: 16,
    marginBottom: 8,
    letterSpacing: 0.5,
  },
  categoryTab: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
  },
  categoryTabActive: {
    backgroundColor: "#f0fdf4",
    borderLeftColor: "#3d6c46",
  },
  categoryTabText: {
    flex: 1,
    fontSize: 13,
    color: "#475569",
    marginLeft: 10,
    fontWeight: "500",
  },
  categoryTabTextActive: {
    color: "#3d6c46",
    fontWeight: "700",
  },
  badge: {
    backgroundColor: "#f1f5f9",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 12,
  },
  badgeActive: {
    backgroundColor: "#dcfce7",
  },
  badgeText: {
    fontSize: 11,
    color: "#64748b",
    fontWeight: "600",
  },
  badgeTextActive: {
    color: "#166534",
  },
  content: {
    flex: 1,
    padding: 16,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 12,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    fontSize: 13,
    color: "#1e293b",
  },
  settingsScroll: {
    flex: 1,
  },
  settingRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#ffffff",
    padding: 14,
    borderRadius: 8,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  settingRowModified: {
    borderColor: "#86efac",
    backgroundColor: "#fafdfb",
  },
  settingInfo: {
    flex: 1,
    marginRight: 16,
  },
  settingLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: "#1e293b",
  },
  settingKeyBadge: {
    fontSize: 12,
    fontFamily: Platform.select({ web: "monospace", default: undefined }),
    color: "#64748b",
    marginLeft: 6,
  },
  secretTag: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fef3c7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginLeft: 8,
  },
  secretTagText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#b45309",
    marginLeft: 2,
  },
  modifiedIndicator: {
    fontSize: 11,
    fontWeight: "700",
    color: "#16a34a",
    marginLeft: 8,
  },
  settingDesc: {
    fontSize: 12,
    color: "#64748b",
    marginTop: 4,
  },
  settingControl: {
    minWidth: 180,
    alignItems: "flex-end",
  },
  numberInput: {
    width: 100,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 14,
    fontWeight: "600",
    color: "#0f172a",
    textAlign: "right",
  },
  textInput: {
    width: 220,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
    color: "#0f172a",
  },
  secretInput: {
    backgroundColor: "#f1f5f9",
    color: "#94a3b8",
  },
  centerBox: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 40,
  },
  printerDropdownRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  printerDropdownBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 230,
    maxWidth: 280,
    height: 38,
    paddingHorizontal: 12,
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
  },
  printerDropdownText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: "#0f172a",
  },
  printerRefreshBtn: {
    width: 36,
    height: 38,
    borderRadius: 8,
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    alignItems: "center",
    justifyContent: "center",
  },
  printerModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  printerModalCard: {
    width: "100%",
    maxWidth: 460,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 16,
  },
  printerModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    marginBottom: 8,
  },
  printerModalTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#0f172a",
  },
  printerOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginVertical: 2,
  },
  printerOptionRowActive: {
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#86efac",
  },
  printerOptionText: {
    fontSize: 13.5,
    color: "#1e293b",
    fontWeight: "500",
  },
  printerDefaultBadge: {
    backgroundColor: "#eff6ff",
    borderWidth: 1,
    borderColor: "#bfdbfe",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  printerDefaultBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#1d4ed8",
  },
  printerModalCloseBtn: {
    marginTop: 12,
    height: 40,
    borderRadius: 8,
    backgroundColor: "#f1f5f9",
    alignItems: "center",
    justifyContent: "center",
  },
  printerModalCloseText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#334155",
  },
  // JAVITH 22-12-2026,SuMu: Unipro Setup Passcode lock gate styles matching ParamMasterScreen.
  lockContainer: {
    flex: 1,
    backgroundColor: "#f1f5f9",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  lockCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 28,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    elevation: 6,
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
    fontSize: 20,
    fontWeight: "800",
    color: "#0f172a",
    textAlign: "center",
  },
  lockSubtitle: {
    fontSize: 13,
    color: "#64748b",
    textAlign: "center",
    marginTop: 6,
    marginBottom: 18,
    lineHeight: 18,
  },
  lockPinInput: {
    width: "100%",
    height: 46,
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 15,
    color: "#0f172a",
    backgroundColor: "#f8fafc",
    marginBottom: 12,
  },
  lockErrorBox: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 12,
    gap: 6,
  },
  lockErrorText: {
    fontSize: 12,
    color: "#dc2626",
    fontWeight: "600",
    flex: 1,
  },
  lockActions: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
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
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: "#881337",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  lockUnlockText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#ffffff",
  },
});
