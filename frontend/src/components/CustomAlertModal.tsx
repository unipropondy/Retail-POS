import React, { useEffect, useRef } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  Animated,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ThemeConfig } from "../utils/theme";

export type AlertType = "success" | "warning" | "error" | "info" | "confirm";

export interface AlertAction {
  text: string;
  onPress: () => void;
  style?: "default" | "cancel" | "destructive" | "primary" | "warning";
  icon?: string;
}

export interface CustomAlertState {
  visible: boolean;
  type: AlertType;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  actions?: AlertAction[];
}

interface CustomAlertModalProps {
  alertState: CustomAlertState;
  onClose: () => void;
  theme?: ThemeConfig;
  primaryColor?: string;
}

export default function CustomAlertModal({
  alertState,
  onClose,
  theme,
  primaryColor,
}: CustomAlertModalProps) {
  // Derive theme colors with safe fallbacks
  const themePrimary = theme?.primary || primaryColor || "#881337";
  const isDark = theme?.isDark || false;

  const handleConfirmRef = useRef<() => void>(() => {});
  const handleCancelRef = useRef<() => void>(() => {});

  const handleConfirm = () => {
    onClose();
    if (alertState.onConfirm) {
      alertState.onConfirm();
    }
  };

  const handleCancel = () => {
    onClose();
    if (alertState.onCancel) {
      alertState.onCancel();
    }
  };

  handleConfirmRef.current = handleConfirm;
  handleCancelRef.current = handleCancel;

  // JAVITH 03-12-2026,SuMu: Kept centered modal for interactive confirmations/actions
  // (type === "confirm", custom actions, or onCancel); switched standard alerts —
  // including showAlert(..., onConfirm) focus/mode callbacks like "Amount Required" —
  // to a non-blocking top-drop floating toast that auto-dismisses without requiring OK.
  const isInteractiveDialog =
    alertState.type === "confirm" ||
    Boolean(alertState.actions && alertState.actions.length > 0) ||
    Boolean(alertState.onCancel);

  const toastAnim = useRef(new Animated.Value(0)).current;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissToast = () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    Animated.timing(toastAnim, {
      toValue: 0,
      duration: 200,
      useNativeDriver: true,
    }).start(() => {
      onClose();
    });
  };

  useEffect(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (alertState.visible && !isInteractiveDialog) {
      // JAVITH 03-12-2026,SuMu: Run any non-blocking post-alert callback (e.g. focusAmountField)
      // immediately when the toast appears instead of gating it behind an OK button.
      alertState.onConfirm?.();
      toastAnim.setValue(0);
      Animated.spring(toastAnim, {
        toValue: 1,
        tension: 65,
        friction: 10,
        useNativeDriver: true,
      }).start();
      const durationMs = alertState.type === "error" ? 3800 : 3000;
      toastTimerRef.current = setTimeout(() => {
        dismissToast();
      }, durationMs);
    }
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [alertState.visible, alertState.title, alertState.message, alertState.type, isInteractiveDialog]);

  // Web keyboard handler: Enter or Space triggers OK / Confirm, Escape triggers Cancel / Close
  useEffect(() => {
    if (Platform.OS !== "web" || !alertState.visible || !isInteractiveDialog) return;

    const handleModalKeyDown = (e: KeyboardEvent) => {
      const key = (e.key || "").toUpperCase();
      const code = (e.code || "").toUpperCase();

      if (key === "ENTER" || code === "ENTER" || key === " " || code === "SPACE") {
        e.preventDefault();
        e.stopPropagation();
        handleConfirmRef.current();
      } else if (key === "ESCAPE" || code === "ESCAPE") {
        e.preventDefault();
        e.stopPropagation();
        handleCancelRef.current();
      }
    };

    window.addEventListener("keydown", handleModalKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleModalKeyDown, true);
    };
  }, [alertState.visible, isInteractiveDialog]);

  if (!alertState.visible) return null;

  const getTypeStyle = () => {
    switch (alertState.type) {
      case "success":
        return {
          icon: "check-circle",
          iconColor: "#16a34a",
          badgeBg: "#dcfce7",
        };
      case "warning":
        return {
          icon: "alert",
          iconColor: "#d97706",
          badgeBg: "#fef3c7",
        };
      case "error":
        return {
          icon: "close-circle",
          iconColor: "#dc2626",
          badgeBg: "#fee2e2",
        };
      case "confirm":
        return {
          icon: "help-circle-outline",
          iconColor: themePrimary,
          badgeBg: isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.06)",
        };
      case "info":
      default:
        return {
          icon: "information-outline",
          iconColor: "#2563eb",
          badgeBg: "#dbeafe",
        };
    }
  };

  const typeConfig = getTypeStyle();

  if (!isInteractiveDialog) {
    // JAVITH 03-12-2026,SuMu: Kept non-blocking top-drop toast layout & animations;
    // aligned toast card colors with the active POS ThemeConfig (surface, borderColor,
    // textDark, textMuted, and themePrimary accent) instead of hardcoded dark slate.
    const toastBg = theme?.surface || (isDark ? "#1e293b" : "#ffffff");
    const toastBorder = theme?.borderColor || (isDark ? "rgba(255, 255, 255, 0.14)" : "#fecdd3");
    const toastTitleColor = theme?.textDark || (isDark ? "#f8fafc" : "#4c0519");
    const toastMsgColor = theme?.textMuted || (isDark ? "#cbd5e1" : "#64748b");
    const toastCloseBg = isDark ? "rgba(255, 255, 255, 0.08)" : (theme?.bg || "#fff1f2");

    return (
      <View style={styles.toastHost} pointerEvents="box-none">
        <Animated.View
          style={[
            styles.toastCard,
            {
              backgroundColor: toastBg,
              borderColor: toastBorder,
              borderLeftWidth: 4,
              borderLeftColor: themePrimary,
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
          <View style={[styles.toastIconWrap, { backgroundColor: typeConfig.badgeBg }]}>
            <MaterialCommunityIcons
              name={typeConfig.icon as any}
              size={19}
              color={typeConfig.iconColor}
            />
          </View>
          <View style={{ flex: 1 }}>
            {alertState.title ? (
              <Text style={[styles.toastTitle, { color: toastTitleColor }]} numberOfLines={1}>
                {alertState.title}
              </Text>
            ) : null}
            <Text style={[styles.toastMessage, { color: toastMsgColor }]} numberOfLines={3}>
              {alertState.message}
            </Text>
          </View>
          <TouchableOpacity
            onPress={dismissToast}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={[styles.toastCloseBtn, { backgroundColor: toastCloseBg }]}
          >
            <MaterialCommunityIcons name="close" size={16} color={toastMsgColor} />
          </TouchableOpacity>
        </Animated.View>
      </View>
    );
  }

  return (
    <Modal
      visible={alertState.visible}
      transparent
      animationType="fade"
      onRequestClose={handleCancel}
    >
      <View style={styles.modalOverlay}>
        <View
          style={[
            styles.dialogCard,
            {
              backgroundColor: theme?.surface || "#ffffff",
              borderColor: theme?.borderColor || "#e2e8f0",
            },
          ]}
        >
          {/* Top Banner Header: Filled with active Theme Primary color */}
          <View style={[styles.dialogHeader, { backgroundColor: themePrimary }]}>
            <View style={[styles.iconCircle, { backgroundColor: typeConfig.badgeBg }]}>
              <MaterialCommunityIcons
                name={typeConfig.icon as any}
                size={34}
                color={typeConfig.iconColor}
              />
            </View>
            <Text style={styles.dialogTitle}>{alertState.title}</Text>
          </View>

          {/* Dialog Body Content */}
          <View style={styles.dialogBody}>
            <Text
              style={[
                styles.dialogMessage,
                { color: theme?.textDark || "#0f172a" },
              ]}
            >
              {alertState.message}
            </Text>
          </View>

          {/* Dialog Action Buttons */}
          <View style={styles.dialogActions}>
            {alertState.actions && alertState.actions.length > 0 ? (
              alertState.actions.map((act, idx) => {
                const isCancel = act.style === "cancel";
                const isWarning = act.style === "warning" || act.style === "destructive";
                const btnBg = isCancel
                  ? isDark ? "#1e293b" : "#f1f5f9"
                  : isWarning
                    ? "#dc2626"
                    : themePrimary;
                const txtColor = isCancel ? (theme?.textMuted || "#64748b") : "#ffffff";

                return (
                  <TouchableOpacity
                    key={idx}
                    style={[
                      styles.confirmBtn,
                      {
                        backgroundColor: btnBg,
                        flex: 1,
                        borderWidth: isCancel ? 1 : 0,
                        borderColor: theme?.borderColor || "#cbd5e1",
                      },
                    ]}
                    onPress={() => {
                      onClose();
                      act.onPress();
                    }}
                    activeOpacity={0.8}
                  >
                    {act.icon ? (
                      <MaterialCommunityIcons
                        name={act.icon as any}
                        size={18}
                        color={txtColor}
                      />
                    ) : null}
                    <Text
                      style={[
                        styles.confirmBtnText,
                        { color: txtColor, fontSize: 14 },
                      ]}
                    >
                      {act.text}
                    </Text>
                  </TouchableOpacity>
                );
              })
            ) : (
              <>
                {alertState.type === "confirm" || alertState.onCancel ? (
                  <TouchableOpacity
                    style={[
                      styles.cancelBtn,
                      {
                        backgroundColor: isDark ? "#1e293b" : "#f1f5f9",
                        borderColor: theme?.borderColor || "#cbd5e1",
                      },
                    ]}
                    onPress={handleCancel}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[
                        styles.cancelBtnText,
                        { color: theme?.textMuted || "#64748b" },
                      ]}
                    >
                      {alertState.cancelText || "Cancel"}
                    </Text>
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  style={[
                    styles.confirmBtn,
                    { backgroundColor: themePrimary },
                    alertState.type !== "confirm" && !alertState.onCancel
                      ? { flex: 1 }
                      : {},
                  ]}
                  onPress={handleConfirm}
                  activeOpacity={0.85}
                >
                  <Text style={styles.confirmBtnText}>
                    {alertState.confirmText || "OK"}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.68)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
    zIndex: 99999,
  },
  dialogCard: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    backgroundColor: "#ffffff",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 12,
  },
  dialogHeader: {
    paddingTop: 18,
    paddingBottom: 14,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  dialogTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#ffffff",
    textAlign: "center",
    letterSpacing: 0.3,
    fontFamily: Platform.select({
      web: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      default: undefined,
    }),
  },
  dialogBody: {
    paddingHorizontal: 24,
    paddingVertical: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  dialogMessage: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "center",
    fontWeight: "500",
    color: "#334155",
    fontFamily: Platform.select({
      web: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      default: undefined,
    }),
  },
  // JAVITH 04-12-2026,SuMu: Increased dialog button height, padding, and text size for better touch ergonomics
  dialogActions: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 20,
    paddingBottom: 20,
    paddingTop: 4,
  },
  cancelBtn: {
    flex: 1,
    minHeight: 50,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  cancelBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  confirmBtn: {
    flex: 1,
    minHeight: 50,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
  },
  confirmBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#ffffff",
    letterSpacing: 0.3,
  },
  toastHost: {
    position: "absolute",
    top: 16,
    left: 16,
    right: 16,
    alignItems: "center",
    zIndex: 99999,
  },
  toastCard: {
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
    elevation: 20,
    gap: 12,
  },
  toastIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: "center",
    alignItems: "center",
  },
  toastTitle: {
    color: "#f8fafc",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
    marginBottom: 1,
  },
  toastMessage: {
    color: "#cbd5e1",
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 17,
  },
  toastCloseBtn: {
    padding: 4,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
  },
});
