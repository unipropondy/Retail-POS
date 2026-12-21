// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// File: src/screens/login.tsx
// Description: Cashier Login Screen themed to GreenMart Supermarket POS with
//              integrated high-density Touch Numpad and terminal validation.
// ==============================================================================

import React, { useState, useEffect, useRef } from "react";
import {
  StyleSheet,
  Text as RNText,
  View,
  TextInput,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  Platform,
  Linking,
  Modal,
  ScrollView,
  Animated,
  Image,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import ThemeModal from "../components/ThemeModal";
import { useAppConfig } from "../config/ConfigContext";
import { getBackendBaseUrl } from "../config/appConfig";
import AppConfigScreen from "./AppConfigScreen";
import {
  THEMES,
  FONTS,
  ThemeConfig,
  FontOption,
  getSavedTheme,
  getSavedFont,
  saveThemePreference,
  saveFontPreference,
} from "../utils/theme";

// Backend API URL - dynamically resolves for Web & Android
const API_URL = getBackendBaseUrl();

// Enterprise POS Typography Stack
const FONT_FAMILY = Platform.select({
  web: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  default: undefined,
});

const FONT_MONO = Platform.select({
  web: '"JetBrains Mono", "SF Mono", Menlo, Consolas, Monaco, monospace',
  default: undefined,
});

// Interface representing the authenticated cashier / admin from tblMausermaster
export interface CashierProfile {
  unid: string;
  userCode: string;
  userName: string;
  userGroup: string;
  isAdmin: boolean;
  isCashier: boolean;
  isSalesMan?: boolean;
  // JAVITH 19-12-2026,SuMu: Keep the existing cashier profile and retain the signed session for refund authorization.
  sessionToken?: string;
}

// Interface representing terminal configuration from tblmaTerminal
export interface TerminalProfile {
  terminalCode: string;
  terminalName: string;
  locationCode: string;
  computerName: string;
  printerName?: string;
  printerType?: string;
  // JAVITH 04-12-2026,SuMu: Kept existing terminal profile fields; added pole display metadata
  // returned by /api/auth/login from tblmaTerminal.
  custDisplayRequired?: boolean;
  cusDisplayPortNo?: string;
  customerDisplayType?: string;
}

interface LoginScreenProps {
  onLoginSuccess?: (
    user: CashierProfile,
    terminal: TerminalProfile | null,
    paramMaster?: any,
    cashCustomerCode?: string,
  ) => void;
  logoutNotice?: {
    message: string;
    type: "success" | "info";
  } | null;
  onDismissNotice?: () => void;
}

export default function LoginScreen({
  onLoginSuccess,
  logoutNotice,
  onDismissNotice,
}: LoginScreenProps) {
  // Cashier user input states
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Focus target for the touch Numpad ('username' or 'password')
  // JAVITH 08-12-2026,SuMu: Default focusedField to "password" since Staff Code / Username field was removed.
  const [focusedField, setFocusedField] = useState<"username" | "password">(
    "password",
  );

  // Terminal configuration states
  const [terminal, setTerminal] = useState<TerminalProfile | null>(null);
  const [isTerminalBlocked, setIsTerminalBlocked] = useState(false);
  // JAVITH 19-12-2026,SuMu: Keep the terminal-info display name and source it from the NEW company master.
  const [dbCompanyName, setDbCompanyName] = useState<string>("");
  // JAVITH 21-12-2026,SuMu: Keep Electron/browser titlebar synced with DB CompanyName, LocationCode & TerminalCode on login screen.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const parts = [
      "Retail-POS",
      String(dbCompanyName || "").trim(),
      String(terminal?.locationCode || "").trim(),
      String(terminal?.terminalCode || "").trim(),
    ].filter(Boolean);
    document.title = parts.join(" | ");
  }, [dbCompanyName, terminal]);
  const [terminalCheckLoading, setTerminalCheckLoading] = useState(true);

  // General loading & error states
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [licenseWarning, setLicenseWarning] = useState<string | null>(null);

  // JAVITH 03-12-2026,SuMu: Kept logoutNotice & onDismissNotice props; replaced inline notice box
  // with an animated modern top-drop floating toast that auto-dismisses after 3.5 seconds.
  const [toastVisible, setToastVisible] = useState(false);
  const toastAnim = useRef(new Animated.Value(0)).current;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissTopToast = () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    Animated.timing(toastAnim, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start(() => {
      setToastVisible(false);
      onDismissNotice?.();
    });
  };

  useEffect(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (logoutNotice?.message) {
      setToastVisible(true);
      toastAnim.setValue(0);
      Animated.spring(toastAnim, {
        toValue: 1,
        tension: 65,
        friction: 10,
        useNativeDriver: true,
      }).start();
      toastTimerRef.current = setTimeout(() => {
        dismissTopToast();
      }, 3500);
    } else {
      setToastVisible(false);
    }
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [logoutNotice]);

  // Centralized App.config & ParamMaster Integration
  const { config, isEnabled, setParamMaster } = useAppConfig();
  const [showConfigModal, setShowConfigModal] = useState(false);

  // Authenticated cashier profile (for welcome screen fallback)
  const [activeUser, setActiveUser] = useState<CashierProfile | null>(null);

  // Theme & Font Settings State
  const [currentTheme, setCurrentTheme] = useState<ThemeConfig>(THEMES[0]);
  const [currentFont, setCurrentFont] = useState<FontOption>(FONTS[0]);
  const [showThemeModal, setShowThemeModal] = useState(false);

  // Quick Staff Presets loaded dynamically from tblMausermaster
  const [staffPresets, setStaffPresets] = useState<string[]>([]);

  // Touch Keyboard input mode: Numeric (123) or Alphabet (ABC)
  const [keyboardMode, setKeyboardMode] = useState<"123" | "ABC">("123");
  const [isCaps, setIsCaps] = useState(true);

  const activeFontFamily = currentFont.fontFamily;

  // Global theme font-aware Text wrapper - dynamically propagates activeFontFamily globally across all elements
  const Text = ({ style, ...props }: React.ComponentProps<typeof RNText>) => {
    const flattened = StyleSheet.flatten(style);
    const isMono = flattened?.fontFamily === FONT_MONO;
    return (
      <RNText
        {...props}
        style={[
          style,
          { fontFamily: isMono ? currentFont.monoFontFamily : activeFontFamily },
        ]}
      />
    );
  };

  // ----------------------------------------------------------------------------
  // Check Terminal Configuration & Load Preferences on Initial Load
  // ----------------------------------------------------------------------------
  useEffect(() => {
    checkTerminalStatus();
    fetchCashierPresets();
    loadPreferences();
  }, []);

  const fetchCashierPresets = async () => {
    try {
      const response = await fetch(`${API_URL}/api/auth/cashiers`);
      const data = await response.json();
      if (response.ok && data.success && Array.isArray(data.cashiers)) {
        const codes = data.cashiers
          .map((c: any) => c.userCode || c.userName)
          .filter(Boolean);
        setStaffPresets(codes);
      } else {
        setStaffPresets([]);
      }
    } catch {
      setStaffPresets([]);
    }
  };

  const loadPreferences = async () => {
    const theme = await getSavedTheme();
    const font = await getSavedFont();
    setCurrentTheme(theme);
    setCurrentFont(font);
  };

  const handleSelectTheme = async (theme: ThemeConfig) => {
    setCurrentTheme(theme);
    await saveThemePreference(theme.id);
  };

  const handleSelectFont = async (font: FontOption) => {
    setCurrentFont(font);
    await saveFontPreference(font.id);
  };

  const checkTerminalStatus = async () => {
    setTerminalCheckLoading(true);
    setErrorMessage(null);

    try {
      const response = await fetch(`${API_URL}/api/auth/terminal-info`);
      const data = await response.json();

      if (response.ok && data.success && data.configured) {
        setTerminal(data.terminal);
        if (data.companyName) setDbCompanyName(data.companyName);
        setIsTerminalBlocked(false);
        if (data.license && data.license.warning) {
          setLicenseWarning(data.license.warning);
        } else {
          setLicenseWarning(null);
        }
      } else {
        setIsTerminalBlocked(true);
        setErrorMessage(
          data.message ||
            "Terminal not configured. Please contact system administrator.",
        );
      }
    } catch {
      setErrorMessage(
        "Unable to connect to backend server. Please verify the POS backend service is running and accessible.",
      );
    } finally {
      setTerminalCheckLoading(false);
    }
  };

  // ----------------------------------------------------------------------------
  // Handle Touch Numpad Key Press
  // ----------------------------------------------------------------------------
  const handleNumpadKey = (key: string) => {
    setErrorMessage(null);

    if (key === "CLEAR") {
      if (focusedField === "username") {
        setUsername("");
      } else {
        setPassword("");
      }
      return;
    }

    if (key === "BACKSPACE") {
      if (focusedField === "username") {
        setUsername((prev) => prev.slice(0, -1));
      } else {
        setPassword((prev) => prev.slice(0, -1));
      }
      return;
    }

    if (key === "ENTER") {
      if (focusedField === "username" && username.trim().length > 0) {
        setFocusedField("password");
        setKeyboardMode("123");
      } else {
        handleLogin();
      }
      return;
    }

    if (key === "SPACE") {
      if (focusedField === "username") {
        setUsername((prev) => prev + " ");
      } else {
        setPassword((prev) => prev + " ");
      }
      return;
    }

    // Append digit to currently active focused field
    if (focusedField === "username") {
      setUsername((prev) => prev + key);
    } else {
      setPassword((prev) => prev + key);
    }
  };

  // ----------------------------------------------------------------------------
  // Handle Cashier Login
  // ----------------------------------------------------------------------------
  const handleLogin = async () => {
    // JAVITH 08-12-2026,SuMu: Removed required username check since Staff Code / Username field was hidden for password-only login.

    if (!password.trim()) {
      setErrorMessage("Please enter your security PIN / Password.");
      setFocusedField("password");
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const response = await fetch(`${API_URL}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: username.trim(),
          password: password.trim(),
        }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        setActiveUser(data.user);
        const resolvedTerminal = data.terminal || terminal;
        if (data.terminal) {
          setTerminal(data.terminal);
        }

        // Seamlessly update global config state with loaded ParamMaster and Cash Member Code
        if (data.paramMaster) {
          await setParamMaster(data.paramMaster, data.cashCustomerCode);
        }

        if (onLoginSuccess) {
          onLoginSuccess(
            { ...data.user, sessionToken: data.token },
            resolvedTerminal,
            data.paramMaster,
            data.cashCustomerCode,
          );
        }
      } else {
        if (
          data.terminalConfigured === false ||
          data.companyAuthorized === false ||
          data.licenseExpired === true
        ) {
          setIsTerminalBlocked(true);
        }
        setErrorMessage(
          data.message || "Login failed. Please verify credentials.",
        );
      }
    } catch {
      setErrorMessage(
        "Unable to connect to backend server. Please verify the POS backend service is running and accessible.",
      );
    } finally {
      setLoading(false);
    }
  };

  // ----------------------------------------------------------------------------
  // VIEW: WELCOME / ACTIVE SHIFT SCREEN (After successful login)
  // ----------------------------------------------------------------------------
  if (activeUser) {
    return (
      <SafeAreaView style={styles.pageContainer}>
        {/* Top Header Bar */}
        <View style={styles.topNav}>
          <View style={styles.brandRow}>
            <View style={styles.brandIconBox}>
              <MaterialCommunityIcons
                name="storefront-outline"
                size={22}
                color="#ffffff"
              />
            </View>
            <View>
              <Text style={styles.brandTitle}>KALAISMR</Text>
              <Text style={styles.brandSubtitle}>SUPERMARKET POS</Text>
            </View>
          </View>

          <View style={styles.navRight}>
            <View style={styles.statusPill}>
              <View style={styles.statusDot} />
              <Text style={styles.statusText}>
                {terminal?.terminalCode || "TERMINAL"} •{" "}
                {terminal?.locationCode || "LOCATION"} • READY
              </Text>
            </View>
            <TouchableOpacity
              style={styles.lockButton}
              onPress={() => setActiveUser(null)}
              activeOpacity={0.8}
            >
              <MaterialCommunityIcons
                name="lock-reset"
                size={16}
                color="#ffffff"
              />
              <Text style={styles.lockButtonText}>Lock / Switch</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Welcome Dashboard Content */}
        <View style={styles.welcomeBody}>
          <View style={styles.welcomeCard}>
            <View style={styles.groupBadge}>
              <Text style={styles.groupBadgeText}>
                {activeUser.isAdmin
                  ? "ADMINISTRATOR"
                  : activeUser.userGroup || "CASHIER"}
              </Text>
            </View>

            <Text style={styles.welcomeTitle}>
              Welcome, {activeUser.userName}
            </Text>
            <Text style={styles.welcomeSubtitle}>
              Logged in as{" "}
              <Text style={styles.boldText}>{activeUser.userCode}</Text> •
              Terminal:{" "}
              <Text style={styles.boldText}>
                {terminal?.terminalCode || "—"}
              </Text>{" "}
              ({terminal?.computerName || "PC"})
            </Text>

            <View style={styles.metricsRow}>
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Terminal Code</Text>
                <Text style={styles.metricValue}>
                  {terminal?.terminalCode || "—"}
                </Text>
              </View>
              <View style={styles.metricDivider} />
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Location Branch</Text>
                <Text style={styles.metricValue}>
                  {terminal?.locationCode || "—"}
                </Text>
              </View>
              <View style={styles.metricDivider} />
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Shift Started</Text>
                <Text style={styles.metricValue}>Just Now</Text>
              </View>
            </View>

            <View style={styles.cardFooter}>
              <Text style={styles.creditText}>
                © 2026 Unipro Softwares SG Pte Ltd
              </Text>
            </View>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  // ----------------------------------------------------------------------------
  // VIEW: GREENMART MODERN CASHIER LOGIN WITH TOUCH NUMPAD (Dynamic Theme & Font)
  // ----------------------------------------------------------------------------

  const renderMessageWithInlineLink = (
    text: string,
    textStyle: any,
    linkStyle: any
  ) => {
    const url = "https://uniprosg.com";
    if (!text.includes(url)) {
      return (
        <Text style={[textStyle, { fontFamily: activeFontFamily }]}>
          {text}
        </Text>
      );
    }
    const [before, ...afterParts] = text.split(url);
    const after = afterParts.join(url);
    return (
      <Text style={[textStyle, { fontFamily: activeFontFamily }]}>
        {before}
        <Text
          style={[linkStyle, { fontFamily: activeFontFamily }]}
          onPress={() => Linking.openURL(url)}
        >
          {url}
        </Text>
        {after}
      </Text>
    );
  };

  return (
    <SafeAreaView
      style={[
        styles.pageContainer,
        { backgroundColor: currentTheme.bg },
      ]}
    >
      {/* Top Header Bar */}
      <View
        style={[
          styles.topNav,
          {
            backgroundColor: currentTheme.surface,
            borderBottomColor: currentTheme.borderColor,
          },
        ]}
      >
        <View style={styles.brandRow}>
          <Image
            source={require("../../assets/app_logo.png")}
            style={{ width: 38, height: 38, borderRadius: 10 }}
            resizeMode="contain"
          />
          <View>
            <Text
              style={[
                styles.brandTitle,
                { color: currentTheme.textDark, fontFamily: activeFontFamily },
              ]}
              numberOfLines={1}
            >
              {dbCompanyName || config.CompanyName || "ALL INDIA SUPERMART PTE LTD"}
            </Text>
            <Text
              style={[
                styles.brandSubtitle,
                { color: currentTheme.accent, fontFamily: activeFontFamily },
              ]}
            >
              RETAIL POS SYSTEM
            </Text>
          </View>
        </View>

        <View style={styles.topNavRight}>
          {/* Status Pill */}
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: currentTheme.isDark ? "#1e293b" : "#f1f5f9",
                borderColor: currentTheme.borderColor,
              },
            ]}
          >
            <View
              style={[
                styles.statusDot,
                isTerminalBlocked && styles.statusDotBlocked,
              ]}
            />
            <Text
              style={[
                styles.statusText,
                {
                  color: currentTheme.isDark ? "#cbd5e1" : "#475569",
                  fontFamily: activeFontFamily,
                },
              ]}
            >
              {terminalCheckLoading
                ? "CHECKING TERMINAL..."
                : isTerminalBlocked
                  ? "TERMINAL RESTRICTED"
                  : `${terminal?.terminalCode || "HQPC1"} • ${terminal?.locationCode || "HQ"} READY`}
            </Text>
          </View>

          {/* System App.config Trigger Button */}
          <TouchableOpacity
            style={[
              styles.themeToggleBtn,
              {
                backgroundColor: currentTheme.isDark ? "#334155" : "#f1f5f9",
                borderColor: currentTheme.borderColor,
                marginRight: 8,
              },
            ]}
            onPress={() => setShowConfigModal(true)}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons
              name="cog-outline"
              size={18}
              color={currentTheme.primary}
            />
            <Text
              style={[
                styles.themeToggleBtnText,
                { color: currentTheme.textDark, fontFamily: activeFontFamily },
              ]}
            >
              Config
            </Text>
          </TouchableOpacity>

          {/* Theme & Font Customizer Trigger Button */}
          <TouchableOpacity
            style={[
              styles.themeToggleBtn,
              {
                backgroundColor: currentTheme.isDark ? "#334155" : "#f1f5f9",
                borderColor: currentTheme.borderColor,
              },
            ]}
            onPress={() => setShowThemeModal(true)}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons
              name="palette-outline"
              size={18}
              color={currentTheme.primary}
            />
            <Text
              style={[
                styles.themeToggleBtnText,
                { color: currentTheme.textDark, fontFamily: activeFontFamily },
              ]}
            >
              Theme & Font
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* JAVITH 03-12-2026,SuMu: Floating Top-Drop Toast Notification (auto-dismisses in 3.5s) */}
      {toastVisible && logoutNotice ? (
        <View style={styles.topToastHost} pointerEvents="box-none">
          <Animated.View
            style={[
              styles.topToastCard,
              // JAVITH 04-12-2026,SuMu: Align login top toast with active POS theme matching CustomAlertModal.tsx
              {
                backgroundColor: currentTheme.surface || "#ffffff",
                borderColor: currentTheme.borderColor || "#fecdd3",
                borderLeftWidth: 4,
                borderLeftColor: currentTheme.primary,
                opacity: toastAnim,
                transform: [
                  {
                    translateY: toastAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-80, 0],
                    }),
                  },
                  {
                    scale: toastAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.95, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <View
              style={[
                styles.topToastIconWrap,
                {
                  backgroundColor:
                    logoutNotice.type === "info" ? "#dbeafe" : "#dcfce7",
                },
              ]}
            >
              <MaterialCommunityIcons
                name={logoutNotice.type === "info" ? "information-outline" : "check-circle"}
                size={19}
                color={logoutNotice.type === "info" ? "#2563eb" : "#16a34a"}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.topToastTitle,
                  {
                    color: currentTheme.textDark || "#4c0519",
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                {logoutNotice.type === "info" ? "Session Notice" : "Signed Out"}
              </Text>
              <Text
                style={[
                  styles.topToastMsg,
                  {
                    color: currentTheme.textMuted || "#64748b",
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                {logoutNotice.message}
              </Text>
            </View>
            <TouchableOpacity
              onPress={dismissTopToast}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={[
                styles.topToastCloseBtn,
                { backgroundColor: currentTheme.bg || "#fff1f2" },
              ]}
            >
              <MaterialCommunityIcons
                name="close"
                size={16}
                color={currentTheme.textMuted || "#9f1239"}
              />
            </TouchableOpacity>
          </Animated.View>
        </View>
      ) : null}

      {/* Main Container: Dual Column Login Card + Touch Numpad (Safe Scrollable/Fixed Viewport) */}
      <ScrollView
        contentContainerStyle={styles.centerContainer}
        showsVerticalScrollIndicator={false}
        bounces={false}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
      >
        <View style={styles.loginCardDual}>
          {/* ================================================================= */}
          {/* LEFT COLUMN: Cashier Credentials Form                             */}
          {/* ================================================================= */}
          <View style={styles.credentialsCol}>
            {/* Header Badge */}
            <View style={styles.badgeRow}>
              <View
                style={[
                  styles.pillLabel,
                  isTerminalBlocked
                    ? styles.pillLabelBlocked
                    : {
                        backgroundColor: currentTheme.primary + "18",
                        borderColor: currentTheme.primary + "55",
                      },
                ]}
              >
                <MaterialCommunityIcons
                  name={isTerminalBlocked ? "shield-alert" : "shield-check"}
                  size={14}
                  color={isTerminalBlocked ? "#dc2626" : currentTheme.primary}
                />
                <Text
                  style={[
                    styles.pillLabelText,
                    { fontFamily: activeFontFamily },
                    isTerminalBlocked
                      ? styles.pillLabelTextBlocked
                      : { color: currentTheme.primary },
                  ]}
                >
                  {isTerminalBlocked
                    ? "SECURITY RESTRICTION"
                    : "TERMINAL ACCESS"}
                </Text>
              </View>
            </View>

            <Text
              style={[
                styles.loginTitle,
                { color: currentTheme.textDark, fontFamily: activeFontFamily },
              ]}
            >
              Cashier Sign In
            </Text>
            {isTerminalBlocked ? (
              <Text
                style={[
                  styles.loginSubtitle,
                  { color: "#dc2626", fontFamily: activeFontFamily },
                ]}
              >
                This computer is not authorized for billing
              </Text>
            ) : null}

            {/* JAVITH 03-12-2026,SuMu: Inline noticeBox moved to floating top-drop toast above */}

            {/* 30-Day Advance License Expiry Warning Banner */}
            {licenseWarning ? (
              <View style={styles.warningBox}>
                <MaterialCommunityIcons
                  name="bell-ring-outline"
                  size={15}
                  color="#b45309"
                  style={{ marginRight: 6, marginTop: 1 }}
                />
                <View style={{ flex: 1 }}>
                  {renderMessageWithInlineLink(
                    licenseWarning,
                    styles.warningText,
                    styles.warningLinkText
                  )}
                </View>
              </View>
            ) : null}

            {/* Error Banner */}
            {errorMessage ? (
              <View style={styles.errorBox}>
                <MaterialCommunityIcons
                  name="alert-circle-outline"
                  size={15}
                  color="#b91c1c"
                  style={{ marginRight: 6, marginTop: 1 }}
                />
                <View style={{ flex: 1 }}>
                  {renderMessageWithInlineLink(
                    errorMessage,
                    styles.errorText,
                    styles.errorLinkText
                  )}
                </View>
              </View>
            ) : null}

            {/* Input 1: Staff Code / Username — JAVITH 08-12-2026,SuMu: Hidden per user request (password-only login). */}
            {false && (
            <View style={styles.inputGroup}>
              <View style={styles.inputLabelRow}>
                <Text
                  style={[
                    styles.inputLabel,
                    { color: currentTheme.textDark, fontFamily: activeFontFamily },
                  ]}
                >
                  Staff Code / Username
                </Text>
                {focusedField === "username" && (
                  <View
                    style={[
                      styles.activeFieldTag,
                      {
                        backgroundColor: currentTheme.primary + "18",
                        borderColor: currentTheme.primary + "55",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.activeFieldTagText,
                        { color: currentTheme.primary, fontFamily: activeFontFamily },
                      ]}
                    >
                      ● NUMPAD TARGET
                    </Text>
                  </View>
                )}
              </View>

              <TouchableOpacity
                activeOpacity={1}
                onPress={() => {
                  setFocusedField("username");
                  setKeyboardMode("ABC");
                }}
                style={[
                  styles.textInputBox,
                  focusedField === "username" && [
                    styles.textInputBoxActive,
                    { borderColor: currentTheme.primary },
                  ],
                  isTerminalBlocked && styles.inputDisabled,
                ]}
              >
                <MaterialCommunityIcons
                  name="account-tie-outline"
                  size={20}
                  color={focusedField === "username" ? currentTheme.primary : "#64748b"}
                  style={styles.fieldIcon}
                />
                <TextInput
                  style={[
                    styles.textInput,
                    { fontFamily: activeFontFamily },
                  ]}
                  value={username}
                  onChangeText={(text) => {
                    setUsername(text);
                    setErrorMessage(null);
                  }}
                  onFocus={() => {
                    setFocusedField("username");
                    setKeyboardMode("ABC");
                  }}
                  // JAVITH 08-12-2026,SuMu: Removed placeholder text per user request.
                  placeholder=""
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!isTerminalBlocked && !loading}
                />
                {username ? (
                  <TouchableOpacity
                    onPress={() => setUsername("")}
                    style={styles.fieldActionBtn}
                  >
                    <MaterialCommunityIcons
                      name="close-circle"
                      size={16}
                      color="#94a3b8"
                    />
                  </TouchableOpacity>
                ) : null}
              </TouchableOpacity>
            </View>
            )}

            {/* Input 2: Password / PIN */}
            <View style={styles.inputGroup}>
              <View style={styles.inputLabelRow}>
                <Text
                  style={[
                    styles.inputLabel,
                    { color: currentTheme.textDark, fontFamily: activeFontFamily },
                  ]}
                >
                  Security PIN / Password
                </Text>
                {focusedField === "password" && (
                  <View
                    style={[
                      styles.activeFieldTag,
                      {
                        backgroundColor: currentTheme.primary + "18",
                        borderColor: currentTheme.primary + "55",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.activeFieldTagText,
                        { color: currentTheme.primary, fontFamily: activeFontFamily },
                      ]}
                    >
                      ● NUMPAD TARGET
                    </Text>
                  </View>
                )}
              </View>

              <TouchableOpacity
                activeOpacity={1}
                onPress={() => {
                  setFocusedField("password");
                  setKeyboardMode("123");
                }}
                style={[
                  styles.textInputBox,
                  focusedField === "password" && [
                    styles.textInputBoxActive,
                    { borderColor: currentTheme.primary },
                  ],
                  isTerminalBlocked && styles.inputDisabled,
                ]}
              >
                <MaterialCommunityIcons
                  name="lock-outline"
                  size={20}
                  color={focusedField === "password" ? currentTheme.primary : "#64748b"}
                  style={styles.fieldIcon}
                />
                <TextInput
                  style={[
                    styles.textInput,
                    { fontFamily: activeFontFamily },
                  ]}
                  value={password}
                  onChangeText={(text) => {
                    setPassword(text);
                    setErrorMessage(null);
                  }}
                  onFocus={() => {
                    setFocusedField("password");
                    setKeyboardMode("123");
                  }}
                  // JAVITH 08-12-2026,SuMu: Auto-focus password input on mount per user request.
                  autoFocus={true}
                  placeholder="Enter PIN / Password"
                  placeholderTextColor="#94a3b8"
                  secureTextEntry={!showPassword}
                  keyboardType="numeric"
                  onSubmitEditing={handleLogin}
                  // JAVITH 08-12-2026,SuMu: Trigger handleLogin on physical keyboard Enter key press (web/desktop).
                  onKeyPress={(e: any) => {
                    if (e?.nativeEvent?.key === "Enter") {
                      handleLogin();
                    }
                  }}
                  editable={!isTerminalBlocked && !loading}
                />
                <TouchableOpacity
                  onPress={() => setShowPassword(!showPassword)}
                  style={styles.fieldActionBtn}
                >
                  <MaterialCommunityIcons
                    name={showPassword ? "eye-off-outline" : "eye-outline"}
                    size={18}
                    color="#64748b"
                  />
                </TouchableOpacity>
              </TouchableOpacity>
            </View>

            {/* Quick Staff Presets (Live from tblMausermaster) — JAVITH 08-12-2026,SuMu: Hidden per user request. */}
            {false && staffPresets.length > 0 && (
              <View style={styles.presetSection}>
                <Text
                  style={[
                    styles.presetTitle,
                    { color: currentTheme.textMuted, fontFamily: activeFontFamily },
                  ]}
                >
                  Quick Staff Presets:
                </Text>
                <View style={styles.presetRow}>
                  {staffPresets.map((staff) => {
                    const isSelected = username.toUpperCase() === staff.toUpperCase();
                    return (
                      <TouchableOpacity
                        key={staff}
                        style={[
                          styles.presetChip,
                          {
                            backgroundColor: isSelected
                              ? currentTheme.primary
                              : currentTheme.primary + "12",
                            borderColor: isSelected
                              ? currentTheme.primary
                              : currentTheme.primary + "35",
                          },
                        ]}
                        onPress={() => {
                          setUsername(staff);
                          setFocusedField("password");
                          setErrorMessage(null);
                        }}
                        activeOpacity={0.8}
                      >
                        <MaterialCommunityIcons
                          name="account"
                          size={12}
                          color={isSelected ? "#ffffff" : currentTheme.primary}
                        />
                        <Text
                          style={[
                            styles.presetChipText,
                            {
                              color: isSelected ? "#ffffff" : currentTheme.primary,
                              fontFamily: activeFontFamily,
                            },
                          ]}
                        >
                          {staff}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Primary Action Button */}
            <TouchableOpacity
              style={[
                styles.primaryButton,
                { backgroundColor: currentTheme.primary },
                (loading || isTerminalBlocked) && styles.buttonDisabled,
              ]}
              onPress={isTerminalBlocked ? checkTerminalStatus : handleLogin}
              disabled={loading}
              activeOpacity={0.85}
            >
              {loading ? (
                <ActivityIndicator color="#ffffff" size="small" />
              ) : (
                <View style={styles.primaryButtonContent}>
                  <Text
                    style={[
                      styles.primaryButtonText,
                      { fontFamily: activeFontFamily },
                    ]}
                  >
                    {isTerminalBlocked
                      ? "Retry Terminal Check"
                      : "Authorize & Open Terminal"}
                  </Text>
                  <MaterialCommunityIcons
                    name="arrow-right-circle"
                    size={20}
                    color="#ffffff"
                    style={{ marginLeft: 8 }}
                  />
                </View>
              )}
            </TouchableOpacity>
          </View>

          {/* ================================================================= */}
          {/* RIGHT COLUMN: Dedicated High-Density Touch Numpad                */}
          {/* ================================================================= */}
          <View style={styles.numpadCol}>
            {/* Numpad Header — JAVITH 08-12-2026,SuMu: Hidden redundant NUMPAD/123/Target:PIN header for cleaner UI. */}
            {false && (
            <View style={styles.numpadHeader}>
              <View style={styles.numpadTitleRow}>
                <MaterialCommunityIcons
                  name={keyboardMode === "123" ? "dialpad" : "keyboard-outline"}
                  size={18}
                  color={currentTheme.primary}
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.numpadHeading,
                    { color: currentTheme.textDark, fontFamily: activeFontFamily },
                  ]}
                >
                  {keyboardMode === "123" ? "NUMPAD" : "KEYBOARD"}
                </Text>
              </View>

              {/* Keyboard Mode Switcher: [ 123 ] [ ABC ] */}
              <View style={styles.modeSwitchPill}>
                <TouchableOpacity
                  style={[
                    styles.modeSwitchOption,
                    keyboardMode === "123" && [
                      styles.modeSwitchOptionActive,
                      { backgroundColor: currentTheme.primary },
                    ],
                  ]}
                  onPress={() => setKeyboardMode("123")}
                  activeOpacity={0.8}
                >
                  <Text
                    style={[
                      styles.modeSwitchText,
                      keyboardMode === "123" && styles.modeSwitchTextActive,
                    ]}
                  >
                    123
                  </Text>
                </TouchableOpacity>

                {/* JAVITH 08-12-2026,SuMu: Hidden ABC toggle per user request (123 numeric keypad only). */}
                {false && (
                <TouchableOpacity
                  style={[
                    styles.modeSwitchOption,
                    keyboardMode === "ABC" && [
                      styles.modeSwitchOptionActive,
                      { backgroundColor: currentTheme.primary },
                    ],
                  ]}
                  onPress={() => setKeyboardMode("ABC")}
                  activeOpacity={0.8}
                >
                  <Text
                    style={[
                      styles.modeSwitchText,
                      keyboardMode === "ABC" && styles.modeSwitchTextActive,
                    ]}
                  >
                    ABC
                  </Text>
                </TouchableOpacity>
                )}
              </View>

              <View
                style={[
                  styles.targetIndicatorBadge,
                  {
                    backgroundColor: currentTheme.primary + "18",
                    borderColor: currentTheme.primary + "55",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.targetIndicatorText,
                    { color: currentTheme.primary, fontFamily: activeFontFamily },
                  ]}
                >
                  Target: {focusedField === "username" ? "Staff Code" : "PIN"}
                </Text>
              </View>
            </View>
            )}

            {/* Keyboard Mode: 123 (Numpad) vs ABC (Alphabet) */}
            {keyboardMode === "123" ? (
              /* 4x3 Numpad Keypad */
              <View style={styles.keypadGrid}>
                {/* Row 1 */}
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("1")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>1</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("2")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>2</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("3")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>3</Text>
                </TouchableOpacity>

                {/* Row 2 */}
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("4")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>4</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("5")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>5</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("6")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>6</Text>
                </TouchableOpacity>

                {/* Row 3 */}
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("7")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>7</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("8")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>8</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("9")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>9</Text>
                </TouchableOpacity>

                {/* Row 4 */}
                <TouchableOpacity
                  style={[styles.keypadBtn, styles.keypadBtnClear]}
                  onPress={() => handleNumpadKey("CLEAR")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadClearText}>C</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.keypadBtn}
                  onPress={() => handleNumpadKey("0")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.keypadNum}>0</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.keypadBtn, styles.keypadBtnBackspace]}
                  onPress={() => handleNumpadKey("BACKSPACE")}
                  activeOpacity={0.7}
                >
                  <MaterialCommunityIcons
                    name="backspace-outline"
                    size={20}
                    color="#475569"
                  />
                </TouchableOpacity>
              </View>
            ) : (
              /* QWERTY Alphabet + Numbers Touch Keypad */
              <View style={styles.alphaGrid}>
                {/* Row 0: 1 2 3 4 5 6 7 8 9 0 */}
                <View style={styles.alphaRow}>
                  {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"].map((num) => (
                    <TouchableOpacity
                      key={num}
                      style={[styles.alphaKey, styles.alphaNumKey]}
                      onPress={() => handleNumpadKey(num)}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.alphaKeyText, styles.alphaNumKeyText]}>{num}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Row 1: Q W E R T Y U I O P */}
                <View style={styles.alphaRow}>
                  {["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"].map((ch) => {
                    const displayChar = isCaps ? ch.toUpperCase() : ch.toLowerCase();
                    return (
                      <TouchableOpacity
                        key={ch}
                        style={styles.alphaKey}
                        onPress={() => handleNumpadKey(displayChar)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.alphaKeyText}>{displayChar}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Row 2: A S D F G H J K L */}
                <View style={[styles.alphaRow, { paddingHorizontal: 8 }]}>
                  {["A", "S", "D", "F", "G", "H", "J", "K", "L"].map((ch) => {
                    const displayChar = isCaps ? ch.toUpperCase() : ch.toLowerCase();
                    return (
                      <TouchableOpacity
                        key={ch}
                        style={styles.alphaKey}
                        onPress={() => handleNumpadKey(displayChar)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.alphaKeyText}>{displayChar}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Row 3: [Caps Lock] + Z X C V B N M + [⌫] */}
                <View style={styles.alphaRow}>
                  <TouchableOpacity
                    style={[
                      styles.alphaKey,
                      styles.alphaKeySpecial,
                      { flex: 1.4 },
                      isCaps && {
                        backgroundColor: currentTheme.primary + "18",
                        borderColor: currentTheme.primary,
                      },
                    ]}
                    onPress={() => setIsCaps((prev) => !prev)}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name={isCaps ? "arrow-up-bold" : "arrow-up-bold-outline"}
                      size={18}
                      color={isCaps ? currentTheme.primary : "#475569"}
                    />
                  </TouchableOpacity>

                  {["Z", "X", "C", "V", "B", "N", "M"].map((ch) => {
                    const displayChar = isCaps ? ch.toUpperCase() : ch.toLowerCase();
                    return (
                      <TouchableOpacity
                        key={ch}
                        style={styles.alphaKey}
                        onPress={() => handleNumpadKey(displayChar)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.alphaKeyText}>{displayChar}</Text>
                      </TouchableOpacity>
                    );
                  })}

                  <TouchableOpacity
                    style={[styles.alphaKey, styles.alphaKeySpecial, { flex: 1.4 }]}
                    onPress={() => handleNumpadKey("BACKSPACE")}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name="backspace-outline"
                      size={18}
                      color="#475569"
                    />
                  </TouchableOpacity>
                </View>

                {/* Row 4: 123 Switch, Space, Clear */}
                <View style={styles.alphaRow}>
                  <TouchableOpacity
                    style={[styles.alphaKey, styles.alphaKeySpecial, { flex: 1.5 }]}
                    onPress={() => setKeyboardMode("123")}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.alphaKeyText, { fontSize: 13, color: currentTheme.primary }]}>
                      123
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.alphaKey, { flex: 3.5 }]}
                    onPress={() => handleNumpadKey("SPACE")}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.alphaKeyText, { fontSize: 11, color: "#64748b" }]}>
                      SPACE
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.alphaKey,
                      styles.alphaKeySpecial,
                      { flex: 1.5, backgroundColor: "#fef2f2", borderColor: "#fecaca" },
                    ]}
                    onPress={() => handleNumpadKey("CLEAR")}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.alphaKeyText, { fontSize: 12, color: "#dc2626" }]}>
                      CLEAR
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Enter / Next Action Key + EXIT Button — JAVITH 09-12-2026,SuMu: Added EXIT button beside SIGN IN per user request. */}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <TouchableOpacity
                style={[
                  styles.keypadEnterBtn,
                  { flex: 2, backgroundColor: currentTheme.primary },
                ]}
                onPress={() => handleNumpadKey("ENTER")}
                activeOpacity={0.85}
              >
                <MaterialCommunityIcons
                  name="keyboard-return"
                  size={20}
                  color="#ffffff"
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.keypadEnterText,
                    { fontFamily: activeFontFamily },
                  ]}
                >
                  {focusedField === "username" ? "NEXT (PIN) ➔" : "SIGN IN ↵"}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.keypadEnterBtn,
                  {
                    flex: 1,
                    backgroundColor: "#FFF5F5",
                    borderWidth: 1.5,
                    borderColor: "#DC2626",
                  },
                ]}
                onPress={() => {
                  if (typeof window !== "undefined" && typeof window.close === "function") {
                    window.close();
                  }
                }}
                activeOpacity={0.85}
              >
                <MaterialCommunityIcons
                  name="exit-to-app"
                  size={20}
                  color="#B91C1C"
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.keypadEnterText,
                    { color: "#B91C1C", fontFamily: activeFontFamily },
                  ]}
                >
                  EXIT
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Global Copyright Signature centered under Card */}
        <View style={styles.signatureRow}>
          <Text style={styles.signatureText}>
            © 2026 Unipro Softwares SG Pte Ltd
          </Text>
        </View>
      </ScrollView>

      {/* Theme & Font Customizer Modal */}
      <ThemeModal
        visible={showThemeModal}
        onClose={() => setShowThemeModal(false)}
        currentTheme={currentTheme}
        currentFont={currentFont}
        onSelectTheme={handleSelectTheme}
        onSelectFont={handleSelectFont}
      />

      {/* App Configuration Management Modal */}
      <Modal
        visible={showConfigModal}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setShowConfigModal(false)}
      >
        <AppConfigScreen onClose={() => setShowConfigModal(false)} />
      </Modal>
    </SafeAreaView>
  );
}

// ==============================================================================
// STYLESHEET (GreenMart Supermarket POS Theme with Integrated Touch Numpad)
// ==============================================================================
const styles = StyleSheet.create({
  topNavRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  themeToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    gap: 6,
  },
  themeToggleBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },
  // Root page wrapper - fills full screen with zero scroll
  pageContainer: {
    flex: 1,
    height: "100%",
    backgroundColor: "#f1f5f9", // Cool modern POS slate background
  },

  // Top header bar matching POS billing screen
  topNav: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 2,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  brandIconBox: {
    width: 38,
    height: 38,
    borderRadius: 8,
    backgroundColor: "#155d36", // Rich GreenMart forest green
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#155d36",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  brandTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: "#0f172a",
    letterSpacing: 1,
    fontFamily: FONT_FAMILY,
  },
  brandSubtitle: {
    fontSize: 10,
    fontWeight: "700",
    color: "#155d36",
    letterSpacing: 0.8,
    fontFamily: FONT_FAMILY,
  },
  navRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f0fdf4",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#bbf7d0",
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#16a34a",
    marginRight: 8,
  },
  statusDotBlocked: {
    backgroundColor: "#dc2626",
  },
  statusText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#155d36",
    letterSpacing: 0.5,
    fontFamily: FONT_MONO,
  },
  lockButton: {
    backgroundColor: "#155d36",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  lockButtonText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
    fontFamily: FONT_FAMILY,
  },

  // Main centered container
  centerContainer: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
  },

  // Dual-Column Login Card (Form + Touch Numpad)
  loginCardDual: {
    width: "100%",
    maxWidth: 1000,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    flexDirection: "row",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 4,
  },

  // Left Column: Credentials Form
  credentialsCol: {
    flex: 1.15,
    paddingVertical: 22,
    paddingHorizontal: 24,
    borderRightWidth: 1,
    borderRightColor: "#f1f5f9",
    justifyContent: "space-between",
  },
  badgeRow: {
    marginBottom: 7,
  },
  pillLabel: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  pillLabelBlocked: {
    backgroundColor: "#fef2f2",
    borderColor: "#fecaca",
  },
  pillLabelText: {
    color: "#155d36",
    fontSize: 9.5,
    fontWeight: "800",
    letterSpacing: 0.8,
    fontFamily: FONT_FAMILY,
  },
  pillLabelTextBlocked: {
    color: "#b91c1c",
  },
  loginTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: "#0f172a",
    marginBottom: 8,
    fontFamily: FONT_FAMILY,
  },
  loginSubtitle: {
    fontSize: 11.5,
    color: "#64748b",
    marginBottom: 6,
    fontFamily: FONT_FAMILY,
  },

  // Modern Floating Top-Drop Toast Notification
  topToastHost: {
    position: "absolute",
    top: 18,
    left: 16,
    right: 16,
    alignItems: "center",
    zIndex: 9999,
  },
  topToastCard: {
    width: "100%",
    maxWidth: 460,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#0f172a",
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.12)",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 18,
    elevation: 16,
    gap: 12,
  },
  topToastIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: "center",
    alignItems: "center",
  },
  topToastIconSuccess: {
    backgroundColor: "#16a34a",
  },
  topToastIconInfo: {
    backgroundColor: "#0284c7",
  },
  topToastTitle: {
    color: "#f8fafc",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
    marginBottom: 1,
    fontFamily: FONT_FAMILY,
  },
  topToastMsg: {
    color: "#cbd5e1",
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 17,
    fontFamily: FONT_FAMILY,
  },
  topToastCloseBtn: {
    padding: 4,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
  },

  // Error Alert Banner
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fca5a5",
    borderRadius: 7,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginBottom: 6,
  },
  errorText: {
    color: "#b91c1c",
    fontSize: 11,
    fontWeight: "600",
    fontFamily: FONT_FAMILY,
    lineHeight: 15,
  },
  errorLinkText: {
    color: "#1d4ed8",
    fontSize: 11,
    fontWeight: "700",
    textDecorationLine: "underline",
    fontFamily: FONT_FAMILY,
  },

  // Advance License Warning Banner
  warningBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fefce8",
    borderWidth: 1,
    borderColor: "#fde047",
    borderRadius: 7,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginBottom: 6,
  },
  warningText: {
    color: "#854d0e",
    fontSize: 11,
    fontWeight: "600",
    fontFamily: FONT_FAMILY,
    lineHeight: 15,
  },
  warningLinkText: {
    color: "#1d4ed8",
    fontSize: 11,
    fontWeight: "700",
    textDecorationLine: "underline",
    fontFamily: FONT_FAMILY,
  },

  // Inputs
  inputGroup: {
    marginBottom: 12,
  },
  inputLabelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  inputLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    color: "#334155",
    fontFamily: FONT_FAMILY,
  },
  activeFieldTag: {
    backgroundColor: "#f0fdf4",
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "#86efac",
  },
  activeFieldTagText: {
    fontSize: 8.5,
    fontWeight: "800",
    color: "#155d36",
    fontFamily: FONT_FAMILY,
  },
  textInputBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#cbd5e1",
    paddingHorizontal: 12,
    height: 50,
  },
  textInputBoxActive: {
    borderColor: "#155d36",
    backgroundColor: "#ffffff",
    shadowColor: "#155d36",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
    elevation: 2,
  },
  fieldIcon: {
    marginRight: 8,
  },
  textInput: {
    flex: 1,
    height: 46,
    fontSize: 15,
    fontWeight: "700",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
    outlineStyle: "none" as any,
  },
  fieldActionBtn: {
    padding: 5,
  },
  inputDisabled: {
    backgroundColor: "#f1f5f9",
    borderColor: "#e2e8f0",
  },

  // Presets
  presetSection: {
    marginVertical: 5,
  },
  presetTitle: {
    fontSize: 9.5,
    fontWeight: "700",
    color: "#64748b",
    marginBottom: 4,
    fontFamily: FONT_FAMILY,
  },
  presetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  presetChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  presetChipText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#155d36",
    fontFamily: FONT_FAMILY,
  },

  // Primary Button
  primaryButton: {
    backgroundColor: "#155d36",
    borderRadius: 8,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 10,
    shadowColor: "#155d36",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  primaryButtonContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  primaryButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.5,
    fontFamily: FONT_FAMILY,
  },

  // Signature
  signatureRow: {
    marginTop: 8,
    alignItems: "center",
  },
  signatureText: {
    color: "#94a3b8",
    fontSize: 10,
    fontWeight: "600",
    fontFamily: FONT_FAMILY,
  },

  // ===========================================================================
  // Right Column: Dedicated High-Density Touch Numpad
  // ===========================================================================
  numpadCol: {
    flex: 1.25,
    backgroundColor: "#f8fafc",
    paddingVertical: 22,
    paddingHorizontal: 24,
    justifyContent: "space-between",
  },
  numpadHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  numpadTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  numpadHeading: {
    fontSize: 11,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
    letterSpacing: 0.8,
  },
  targetIndicatorBadge: {
    backgroundColor: "#f0fdf4",
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderWidth: 1,
    borderColor: "#86efac",
  },
  targetIndicatorText: {
    fontSize: 9.5,
    fontWeight: "800",
    color: "#155d36",
    fontFamily: FONT_FAMILY,
  },

  modeSwitchPill: {
    flexDirection: "row",
    backgroundColor: "#e2e8f0",
    borderRadius: 7,
    padding: 2.5,
    gap: 3,
  },
  modeSwitchOption: {
    paddingHorizontal: 12,
    paddingVertical: 4.5,
    borderRadius: 5,
  },
  modeSwitchOptionActive: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  modeSwitchText: {
    fontSize: 12.5,
    fontWeight: "800",
    color: "#475569",
    fontFamily: FONT_FAMILY,
    letterSpacing: 0.5,
  },
  modeSwitchTextActive: {
    color: "#ffffff",
  },
  alphaGrid: {
    flexDirection: "column",
    justifyContent: "space-between",
  },
  alphaRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
    marginBottom: 6,
  },
  alphaKey: {
    flex: 1,
    height: 45,
    backgroundColor: "#ffffff",
    borderRadius: 7,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  alphaKeyText: {
    fontSize: 15,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
  },
  alphaKeySpecial: {
    backgroundColor: "#f1f5f9",
    borderColor: "#cbd5e1",
  },
  alphaNumKey: {
    backgroundColor: "#f8fafc",
    borderColor: "#cbd5e1",
  },
  alphaNumKeyText: {
    fontFamily: FONT_MONO,
    fontSize: 14.5,
    fontWeight: "800",
    color: "#0f172a",
  },

  // 4x3 Grid
  keypadGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: 8,
  },
  keypadBtn: {
    width: "31.5%",
    height: 58,
    backgroundColor: "#ffffff",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  keypadNum: {
    fontSize: 18.5,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  keypadBtnClear: {
    backgroundColor: "#fef2f2",
    borderColor: "#fecaca",
  },
  keypadClearText: {
    fontSize: 14.5,
    fontWeight: "800",
    color: "#dc2626",
    fontFamily: FONT_FAMILY,
  },
  keypadBtnBackspace: {
    backgroundColor: "#f1f5f9",
  },

  // Enter Key
  keypadEnterBtn: {
    height: 52,
    backgroundColor: "#155d36",
    borderRadius: 8,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    marginTop: 10,
    shadowColor: "#155d36",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  keypadEnterText: {
    color: "#ffffff",
    fontSize: 12.5,
    fontWeight: "800",
    letterSpacing: 0.5,
    fontFamily: FONT_FAMILY,
  },


  // Welcome Screen Styling (GreenMart theme)
  welcomeBody: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  welcomeCard: {
    width: "100%",
    maxWidth: 580,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 30,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
  },
  groupBadge: {
    alignSelf: "flex-start",
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 12,
  },
  groupBadgeText: {
    color: "#155d36",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
    fontFamily: FONT_FAMILY,
  },
  welcomeTitle: {
    fontSize: 24,
    fontWeight: "800",
    color: "#0f172a",
    marginBottom: 4,
    fontFamily: FONT_FAMILY,
  },
  welcomeSubtitle: {
    fontSize: 13,
    color: "#64748b",
    marginBottom: 20,
    fontFamily: FONT_FAMILY,
  },
  boldText: {
    fontWeight: "800",
    color: "#0f172a",
  },
  metricsRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginBottom: 20,
  },
  metricItem: {
    flex: 1,
    alignItems: "center",
  },
  metricDivider: {
    width: 1,
    height: 24,
    backgroundColor: "#e2e8f0",
  },
  metricLabel: {
    fontSize: 11,
    color: "#64748b",
    marginBottom: 2,
    fontFamily: FONT_FAMILY,
  },
  metricValue: {
    fontSize: 13,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  cardFooter: {
    borderTopWidth: 1,
    borderTopColor: "#f1f5f9",
    paddingTop: 12,
    alignItems: "center",
  },
  creditText: {
    color: "#94a3b8",
    fontSize: 11,
    fontWeight: "600",
    fontFamily: FONT_FAMILY,
  },
});
