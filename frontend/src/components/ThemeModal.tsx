// ==============================================================================
// Author: JAVITH, BAVANI 29-10-2026
// Project: Supermarket Retail POS
// File: src/components/ThemeModal.tsx
// Description: Interactive Theme Color Chooser and Font Family Selector Modal
// ==============================================================================

import React, { useState } from "react";
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  Modal,
  ScrollView,
  Platform,
  TextInput,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  THEMES,
  FONTS,
  ThemeConfig,
  FontOption,
} from "../utils/theme";

interface ThemeModalProps {
  visible: boolean;
  onClose: () => void;
  currentTheme: ThemeConfig;
  currentFont: FontOption;
  onSelectTheme: (theme: ThemeConfig) => void;
  onSelectFont: (font: FontOption) => void;
}

export default function ThemeModal({
  visible,
  onClose,
  currentTheme,
  currentFont,
  onSelectTheme,
  onSelectFont,
}: ThemeModalProps) {
  const activeFontFamily = currentFont.fontFamily;
  // JAVITH 24-12-2026,SuMu: Manual/custom HEX color option for Theme Color Palette
  const [customPrimary, setCustomPrimary] = useState(currentTheme.primary || "#881337");
  const [customAccent, setCustomAccent] = useState(currentTheme.accent || "#F43F5E");
  const [customBg, setCustomBg] = useState(currentTheme.bg || "#FFF1F2");
  // JAVITH 24-12-2026,SuMu: Searchable font dropdown state
  const [fontDropdownOpen, setFontDropdownOpen] = useState(false);
  const [fontSearchQuery, setFontSearchQuery] = useState("");
  const filteredFonts = FONTS.filter((fn) =>
    fn.name.toLowerCase().includes(fontSearchQuery.trim().toLowerCase()),
  );

  const isValidHex = (val: string) => /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$/.test(val.trim());

  const handleApplyCustomTheme = () => {
    const p = isValidHex(customPrimary) ? customPrimary.trim() : currentTheme.primary;
    const a = isValidHex(customAccent) ? customAccent.trim() : currentTheme.accent;
    const b = isValidHex(customBg) ? customBg.trim() : currentTheme.bg;
    onSelectTheme({
      ...currentTheme,
      id: "custom",
      name: "Custom Theme",
      primary: p,
      primaryHover: p,
      accent: a,
      bg: b,
      tableHeaderBg: p,
    });
  };

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        {/* Backdrop click to dismiss */}
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          onPress={onClose}
        />

        <View
          style={[
            styles.modalCard,
            {
              backgroundColor: currentTheme.cardBg,
              borderColor: currentTheme.borderColor,
            },
          ]}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            {/* Header */}
            <View
              style={[
                styles.header,
                { borderBottomColor: currentTheme.borderColor },
              ]}
            >
              <View style={styles.headerTitleRow}>
                <View
                  style={[
                    styles.iconBox,
                    { backgroundColor: currentTheme.primary + "18" },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="palette-outline"
                    size={22}
                    color={currentTheme.primary}
                  />
                </View>
                <View>
                  <Text
                    style={[
                      styles.title,
                      {
                        color: currentTheme.textDark,
                        fontFamily: activeFontFamily,
                      },
                    ]}
                  >
                    Theme & Typography
                  </Text>
                  <Text
                    style={[
                      styles.subtitle,
                      {
                        color: currentTheme.textMuted,
                        fontFamily: activeFontFamily,
                      },
                    ]}
                  >
                    Personalize your POS station colors and fonts
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                onPress={onClose}
                style={[
                  styles.closeBtn,
                  {
                    backgroundColor: currentTheme.isDark
                      ? "#334155"
                      : "#f1f5f9",
                  },
                ]}
                activeOpacity={0.7}
              >
                <MaterialCommunityIcons
                  name="close"
                  size={18}
                  color={currentTheme.textDark}
                />
              </TouchableOpacity>
            </View>

            {/* Section 1: Themes Color Palette */}
            <View style={styles.sectionHeader}>
              <MaterialCommunityIcons
                name="format-paint"
                size={16}
                color={currentTheme.primary}
                style={{ marginRight: 6 }}
              />
              <Text
                style={[
                  styles.sectionTitle,
                  {
                    color: currentTheme.textDark,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                THEME COLOR PALETTE
              </Text>
            </View>

            <View style={styles.themesGrid}>
              {THEMES.map((th) => {
                const isSelected = th.id === currentTheme.id;
                return (
                  <TouchableOpacity
                    key={th.id}
                    style={[
                      styles.themeCard,
                      {
                        backgroundColor: th.bg,
                        borderColor: isSelected ? th.primary : th.borderColor,
                        borderWidth: isSelected ? 2 : 1,
                      },
                    ]}
                    onPress={() => onSelectTheme(th)}
                    activeOpacity={0.8}
                  >
                    <View style={styles.colorDotsRow}>
                      <View
                        style={[
                          styles.colorDot,
                          { backgroundColor: th.primary },
                        ]}
                      />
                      <View
                        style={[styles.colorDot, { backgroundColor: th.accent }]}
                      />
                      <View
                        style={[
                          styles.colorDot,
                          {
                            backgroundColor: th.cardBg,
                            borderWidth: 1,
                            borderColor: "#94a3b8",
                          },
                        ]}
                      />
                    </View>

                    <Text
                      style={[
                        styles.themeName,
                        {
                          color: th.textDark,
                          fontWeight: isSelected ? "700" : "500",
                          fontFamily: activeFontFamily,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {th.name}
                    </Text>

                    {isSelected && (
                      <View
                        style={[
                          styles.activeBadge,
                          { backgroundColor: th.primary },
                        ]}
                      >
                        <MaterialCommunityIcons
                          name="check"
                          size={11}
                          color="#ffffff"
                        />
                        <Text style={styles.activeBadgeText}>ACTIVE</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* JAVITH 24-12-2026,SuMu: Custom / Manual Theme Color Picker */}
            <View
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: currentTheme.borderColor,
                backgroundColor: currentTheme.surface,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "700",
                  color: currentTheme.textDark,
                  marginBottom: 8,
                  fontFamily: activeFontFamily,
                }}
              >
                CUSTOM / MANUAL COLOR (HEX)
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                {[
                  { label: "Primary", val: customPrimary, set: setCustomPrimary },
                  { label: "Accent", val: customAccent, set: setCustomAccent },
                  { label: "Background", val: customBg, set: setCustomBg },
                ].map((field) => (
                  <View key={field.label} style={{ flex: 1, minWidth: 110 }}>
                    <Text style={{ fontSize: 11, color: currentTheme.textMuted, marginBottom: 4 }}>
                      {field.label}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: "#cbd5e1",
                          backgroundColor: isValidHex(field.val) ? field.val : "#ffffff",
                        }}
                      />
                      <TextInput
                        style={{
                          flex: 1,
                          borderWidth: 1,
                          borderColor: isValidHex(field.val) ? "#cbd5e1" : "#ef4444",
                          borderRadius: 6,
                          paddingHorizontal: 8,
                          paddingVertical: 5,
                          fontSize: 12,
                          color: currentTheme.textDark,
                          backgroundColor: "#ffffff",
                        }}
                        value={field.val}
                        onChangeText={field.set}
                        placeholder="#881337"
                        autoCapitalize="none"
                      />
                    </View>
                  </View>
                ))}
              </View>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                <TouchableOpacity
                  onPress={() => {
                    onSelectTheme(THEMES[0]);
                    setCustomPrimary(THEMES[0].primary);
                    setCustomAccent(THEMES[0].accent);
                    setCustomBg(THEMES[0].bg);
                  }}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 6,
                    backgroundColor: "#e2e8f0",
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "600", color: "#334155" }}>
                    Reset Default
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleApplyCustomTheme}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: 6,
                    backgroundColor: isValidHex(customPrimary) ? customPrimary : currentTheme.primary,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "700", color: "#ffffff" }}>
                    Apply Custom
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Section 2: Font Typography Stack */}
            <View style={[styles.sectionHeader, { marginTop: 18 }]}>
              <MaterialCommunityIcons
                name="format-font"
                size={16}
                color={currentTheme.primary}
                style={{ marginRight: 6 }}
              />
              <Text
                style={[
                  styles.sectionTitle,
                  {
                    color: currentTheme.textDark,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                TYPOGRAPHY / FONT STYLE
              </Text>
            </View>

            {/* JAVITH 24-12-2026,SuMu: Compact searchable Font Select Dropdown with single live preview */}
            <View style={{ marginBottom: 12 }}>
              <TouchableOpacity
                onPress={() => setFontDropdownOpen((o) => !o)}
                activeOpacity={0.8}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 11,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: fontDropdownOpen ? currentTheme.primary : currentTheme.borderColor,
                  backgroundColor: currentTheme.surface,
                }}
              >
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "600",
                    color: currentTheme.textDark,
                    fontFamily: currentFont.fontFamily,
                  }}
                >
                  {currentFont.name}
                </Text>
                <MaterialCommunityIcons
                  name={fontDropdownOpen ? "chevron-up" : "chevron-down"}
                  size={20}
                  color={currentTheme.textMuted}
                />
              </TouchableOpacity>

              {fontDropdownOpen && (
                <View
                  style={{
                    marginTop: 6,
                    borderWidth: 1,
                    borderColor: currentTheme.borderColor,
                    borderRadius: 8,
                    backgroundColor: currentTheme.surface,
                    overflow: "hidden",
                  }}
                >
                  <TextInput
                    style={{
                      borderBottomWidth: 1,
                      borderBottomColor: currentTheme.borderColor,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      fontSize: 13,
                      color: currentTheme.textDark,
                      backgroundColor: currentTheme.isDark ? "#1e293b" : "#f8fafc",
                    }}
                    placeholder="Search font name..."
                    placeholderTextColor={currentTheme.textMuted}
                    value={fontSearchQuery}
                    onChangeText={setFontSearchQuery}
                    autoFocus
                  />
                  <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                    {filteredFonts.map((fn) => {
                      const isSelected = fn.id === currentFont.id;
                      return (
                        <TouchableOpacity
                          key={fn.id}
                          onPress={() => {
                            onSelectFont(fn);
                            setFontDropdownOpen(false);
                            setFontSearchQuery("");
                          }}
                          activeOpacity={0.7}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 12,
                            paddingVertical: 9,
                            borderBottomWidth: 1,
                            borderBottomColor: currentTheme.borderColor,
                            backgroundColor: isSelected
                              ? currentTheme.isDark
                                ? "#334155"
                                : "#f1f5f9"
                              : "transparent",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              fontFamily: fn.fontFamily,
                              color: currentTheme.textDark,
                              fontWeight: isSelected ? "700" : "500",
                            }}
                          >
                            {fn.name}
                          </Text>
                          {isSelected && (
                            <MaterialCommunityIcons
                              name="check"
                              size={16}
                              color={currentTheme.primary}
                            />
                          )}
                        </TouchableOpacity>
                      );
                    })}
                    {filteredFonts.length === 0 && (
                      <Text
                        style={{
                          padding: 12,
                          fontSize: 12,
                          color: currentTheme.textMuted,
                          textAlign: "center",
                        }}
                      >
                        No matching fonts found.
                      </Text>
                    )}
                  </ScrollView>
                </View>
              )}

              {/* Single Live Font Preview */}
              <View
                style={{
                  marginTop: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: currentTheme.borderColor,
                  backgroundColor: currentTheme.isDark ? "#1e293b" : "#f8fafc",
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    color: currentTheme.textMuted,
                    marginBottom: 2,
                  }}
                >
                  Preview ({currentFont.name})
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "600",
                    color: currentTheme.textDark,
                    fontFamily: currentFont.fontFamily,
                  }}
                >
                  KALAISMR SUPERMARKET POS • $12.50
                </Text>
              </View>
            </View>

            {/* Apply & Close Button */}
            <TouchableOpacity
              style={[
                styles.applyBtn,
                { backgroundColor: currentTheme.primary },
              ]}
              onPress={onClose}
              activeOpacity={0.85}
            >
              <MaterialCommunityIcons
                name="check-circle-outline"
                size={18}
                color="#ffffff"
                style={{ marginRight: 6 }}
              />
              <Text
                style={[
                  styles.applyBtnText,
                  { fontFamily: activeFontFamily },
                ]}
              >
                Apply & Save Preferences
              </Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  modalCard: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "90%",
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    ...Platform.select({
      web: {
        boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.35)",
      },
      default: {
        elevation: 10,
      },
    }),
  },
  scrollContent: {
    padding: 22,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 14,
    borderBottomWidth: 1,
    marginBottom: 16,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10,
  },
  title: {
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  themesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  themeCard: {
    width: "48.5%",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: "space-between",
    minHeight: 88,
  },
  colorDotsRow: {
    flexDirection: "row",
    gap: 6,
    marginBottom: 8,
  },
  colorDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  themeName: {
    fontSize: 12,
    marginBottom: 4,
  },
  activeBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    gap: 3,
    marginTop: 2,
  },
  activeBadgeText: {
    color: "#ffffff",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  fontList: {
    gap: 8,
    marginBottom: 18,
  },
  fontItemBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  fontName: {
    fontSize: 13,
    marginBottom: 2,
  },
  fontPreview: {
    fontSize: 10,
  },
  fontCheckCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    justifyContent: "center",
    alignItems: "center",
    marginLeft: 8,
  },
  applyBtn: {
    flexDirection: "row",
    height: 44,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 4,
  },
  applyBtnText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
});
