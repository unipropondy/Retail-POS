// ==============================================================================
// Author: JAVITH 04-12-2026,SuMu
// Project: Supermarket Retail POS
// File: frontend/src/screens/CustomerDisplayScreen.tsx
// Description: Modern Dual-Screen Customer Display (DisplayNew.vb parity).
//              - Syncs in real time via Web BroadcastChannel (<5ms same-PC)
//                and polls GET /api/display/:terminalCode (cross-device LAN).
//              - Displays Store Header, Live Itemized Cart, Last-Scanned
//                Spotlight, SubTotal/Discount/Tax/Rounding/NetTotal,
//                Payment Tender & Change (pnlBalance), and PayNow QR state.
// ==============================================================================

import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Platform,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { getBackendBaseUrl } from "../config/appConfig";
import { getSavedTheme, THEMES, ThemeConfig } from "../utils/theme";

const API_URL = getBackendBaseUrl();

export interface CustomerDisplayItem {
  id: string;
  code: string;
  description: string;
  qty: number;
  price: number;
  amount: number;
  discount?: number;
  promoName?: string;
}

export interface CustomerDisplayState {
  terminalCode: string;
  companyName: string;
  status: "IDLE" | "CART" | "PAYMENT" | "PAYNOW_QR" | "COMPLETED";
  items: CustomerDisplayItem[];
  summary: {
    subTotal: number;
    discount: number;
    tax: number;
    roundOff: number;
    netTotal: number;
    totalQty: number;
  };
  payment: {
    payMode: string;
    tenderAmount: number;
    balanceAmount: number;
    qrCodeData: string;
  };
  member: {
    memberCode: string;
    memberName: string;
    memberPoints: number;
  } | null;
  updatedAt: string;
}

interface CustomerDisplayScreenProps {
  terminalCode: string;
}

const EMPTY_DISPLAY: CustomerDisplayState = {
  terminalCode: "",
  companyName: "",
  status: "IDLE",
  items: [],
  summary: {
    subTotal: 0,
    discount: 0,
    tax: 0,
    roundOff: 0,
    netTotal: 0,
    totalQty: 0,
  },
  payment: {
    payMode: "",
    tenderAmount: 0,
    balanceAmount: 0,
    qrCodeData: "",
  },
  member: null,
  updatedAt: "",
};

function fmtMoney(val: number): string {
  const num = Number(val) || 0;
  return `$${num.toFixed(2)}`;
}

export default function CustomerDisplayScreen({
  terminalCode,
}: CustomerDisplayScreenProps) {
  const normalizedTerminal = String(terminalCode || "").trim().toUpperCase();
  const [theme, setTheme] = useState<ThemeConfig>(THEMES[0]);
  const [display, setDisplay] = useState<CustomerDisplayState>({
    ...EMPTY_DISPLAY,
    terminalCode: normalizedTerminal,
  });
  const [clockStr, setClockStr] = useState<string>("");
  const [isConnected, setIsConnected] = useState<boolean>(true);
  const scrollRef = useRef<any>(null);
  const lastBroadcastAtRef = useRef<number>(0);

  // Load saved POS theme
  useEffect(() => {
    getSavedTheme().then((saved) => {
      if (saved) setTheme(saved);
    });
  }, []);

  // Live clock tick
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClockStr(
        now.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  // 1. Instant same-machine sync via BroadcastChannel
  useEffect(() => {
    if (Platform.OS !== "web" || !normalizedTerminal) return;
    if (typeof window === "undefined" || typeof (window as any).BroadcastChannel === "undefined") {
      return;
    }

    const channelName = `retail_pos_display_${normalizedTerminal}`;
    const channel = new (window as any).BroadcastChannel(channelName);

    channel.onmessage = (event: MessageEvent) => {
      if (event?.data && typeof event.data === "object") {
        lastBroadcastAtRef.current = Date.now();
        setIsConnected(true);
        setDisplay(event.data as CustomerDisplayState);
      }
    };

    return () => {
      channel.close();
    };
  }, [normalizedTerminal]);

  // 2. Backend polling fallback / hydration (works across separate devices on LAN)
  useEffect(() => {
    if (!normalizedTerminal) return;
    let active = true;

    const fetchLatest = async () => {
      // Skip overwriting if a BroadcastChannel message arrived within the last 1.2s
      if (Date.now() - lastBroadcastAtRef.current < 1200) return;
      try {
        const res = await fetch(
          `${API_URL}/api/display/${encodeURIComponent(normalizedTerminal)}`
        );
        const data = await res.json();
        if (active && data?.success && data.display) {
          setIsConnected(true);
          setDisplay((prev) => {
            if (prev.updatedAt === data.display.updatedAt) return prev;
            return data.display;
          });
        }
      } catch {
        if (active) setIsConnected(false);
      }
    };

    fetchLatest();
    const poller = setInterval(fetchLatest, 1500);
    return () => {
      active = false;
      clearInterval(poller);
    };
  }, [normalizedTerminal]);

  // Auto-scroll cart list to the latest item
  useEffect(() => {
    if (display.items.length > 0 && scrollRef.current) {
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 60);
    }
  }, [display.items.length]);

  const latestItem =
    display.items.length > 0 ? display.items[display.items.length - 1] : null;
  const isCompleted = display.status === "COMPLETED";
  const isPayNowQr = display.status === "PAYNOW_QR";

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      {/* Store Header */}
      <View style={[styles.header, { backgroundColor: theme.primary }]}>
        <View style={styles.headerLeft}>
          <View style={styles.storeIconWrap}>
            <MaterialCommunityIcons name="storefront-outline" size={26} color={theme.primary} />
          </View>
          <View>
            <Text style={styles.companyName}>
              {display.companyName || "RETAIL SUPERMARKET"}
            </Text>
            <Text style={styles.headerSub}>
              Customer Display • Terminal {normalizedTerminal || "POS"}
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          {display.member && display.member.memberName ? (
            <View style={styles.memberBadge}>
              <MaterialCommunityIcons name="account-star" size={16} color="#fef08a" />
              <Text style={styles.memberBadgeText}>
                {display.member.memberName} ({Number(display.member.memberPoints || 0)} pts)
              </Text>
            </View>
          ) : null}

          <View style={styles.statusPill}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isConnected ? "#22c55e" : "#f59e0b" },
              ]}
            />
            <Text style={styles.clockText}>{clockStr}</Text>
          </View>
        </View>
      </View>

      {/* Main Split Content */}
      <View style={styles.body}>
        {/* Left: Live Itemized Receipt Feed */}
        <View
          style={[
            styles.leftPanel,
            { backgroundColor: theme.surface, borderColor: theme.borderColor },
          ]}
        >
          {display.items.length === 0 && !isCompleted ? (
            <View style={styles.welcomeBox}>
              <View style={[styles.welcomeIconCircle, { backgroundColor: theme.bg }]}>
                <MaterialCommunityIcons
                  name="cart-outline"
                  size={64}
                  color={theme.primary}
                />
              </View>
              <Text style={[styles.welcomeTitle, { color: theme.textDark }]}>
                Welcome to {display.companyName || "Our Store"}
              </Text>
              <Text style={[styles.welcomeSub, { color: theme.textMuted }]}>
                Your scanned items and running total will appear here automatically.
              </Text>
            </View>
          ) : (
            <>
              {/* Last Scanned Item Spotlight */}
              {latestItem ? (
                <View
                  style={[
                    styles.spotlightCard,
                    { backgroundColor: theme.bg, borderColor: theme.borderColor },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.spotlightLabel, { color: theme.textMuted }]}>
                      LAST SCANNED ITEM
                    </Text>
                    <Text
                      style={[styles.spotlightTitle, { color: theme.textDark }]}
                      numberOfLines={1}
                    >
                      {latestItem.description}
                    </Text>
                  </View>
                  <View style={styles.spotlightRight}>
                    <Text style={[styles.spotlightQty, { color: theme.textMuted }]}>
                      {latestItem.qty} × {fmtMoney(latestItem.price)}
                    </Text>
                    <Text style={[styles.spotlightAmt, { color: theme.primary }]}>
                      {fmtMoney(latestItem.amount)}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* Table Header */}
              <View
                style={[
                  styles.tableHeader,
                  { backgroundColor: theme.tableHeaderBg || theme.primary },
                ]}
              >
                <Text style={[styles.th, { flex: 1, minWidth: 110, color: theme.tableHeaderColor || "#fff" }]}>
                  ITEM DESCRIPTION
                </Text>
                <Text
                  style={[
                    styles.th,
                    { width: 52, textAlign: "right", color: theme.tableHeaderColor || "#fff" },
                  ]}
                >
                  QTY
                </Text>
                <Text
                  style={[
                    styles.th,
                    { width: 82, textAlign: "right", color: theme.tableHeaderColor || "#fff" },
                  ]}
                >
                  PRICE
                </Text>
                <Text
                  style={[
                    styles.th,
                    { width: 90, textAlign: "right", color: theme.tableHeaderColor || "#fff" },
                  ]}
                >
                  TOTAL
                </Text>
              </View>

              {/* Scrollable Items */}
              <ScrollView ref={scrollRef} style={styles.itemsScroll}>
                {display.items.map((item, idx) => {
                  const isLast = idx === display.items.length - 1;
                  return (
                    <View
                      key={`${item.id}_${idx}`}
                      style={[
                        styles.itemRow,
                        { borderBottomColor: theme.borderColor },
                        isLast && { backgroundColor: theme.bg },
                      ]}
                    >
                      <View style={{ flex: 1, minWidth: 110, paddingRight: 8 }}>
                        <Text
                          style={[
                            styles.itemDesc,
                            { color: theme.textDark },
                            isLast && { fontWeight: "800" },
                          ]}
                          numberOfLines={1}
                        >
                          {item.description}
                        </Text>
                        {item.discount && item.discount > 0 ? (
                          <Text style={styles.itemPromo}>
                            Discount: -{fmtMoney(item.discount)}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={[styles.itemCell, { width: 52, textAlign: "right", color: theme.textDark }]}>
                        {item.qty % 1 === 0 ? item.qty : item.qty.toFixed(2)}
                      </Text>
                      <Text style={[styles.itemCell, { width: 82, textAlign: "right", color: theme.textMuted }]}>
                        {fmtMoney(item.price)}
                      </Text>
                      <Text
                        style={[
                          styles.itemCell,
                          { width: 90, textAlign: "right", fontWeight: "700", color: theme.textDark },
                        ]}
                      >
                        {fmtMoney(item.amount)}
                      </Text>
                    </View>
                  );
                })}
              </ScrollView>
            </>
          )}
        </View>

        {/* Right: Summary, Payment Tender/Change & PayNow QR */}
        <View style={styles.rightPanel}>
          {isCompleted ? (
            <View
              style={[
                styles.completionCard,
                { backgroundColor: theme.surface, borderColor: "#16a34a" },
              ]}
            >
              <View style={styles.checkBadge}>
                <MaterialCommunityIcons name="check-circle" size={44} color="#16a34a" />
              </View>
              <Text style={styles.thankYouTitle}>Thank You!</Text>
              <Text style={[styles.thankYouSub, { color: theme.textMuted }]}>
                Payment Completed ({display.payment.payMode || "PAID"})
              </Text>

              <View style={[styles.payRow, { borderColor: theme.borderColor }]}>
                <Text style={[styles.payLabel, { color: theme.textMuted }]}>Total Paid</Text>
                <Text style={[styles.payValue, { color: theme.textDark }]}>
                  {fmtMoney(display.summary.netTotal)}
                </Text>
              </View>

              <View style={[styles.payRow, { borderColor: theme.borderColor }]}>
                <Text style={[styles.payLabel, { color: theme.textMuted }]}>Tendered</Text>
                <Text style={[styles.payValue, { color: theme.textDark }]}>
                  {fmtMoney(display.payment.tenderAmount)}
                </Text>
              </View>

              <View style={styles.changeBox}>
                <Text style={styles.changeLabel}>CHANGE DUE</Text>
                <Text style={styles.changeAmount}>
                  {fmtMoney(display.payment.balanceAmount)}
                </Text>
              </View>
            </View>
          ) : isPayNowQr ? (
            <View
              style={[
                styles.qrCard,
                { backgroundColor: theme.surface, borderColor: theme.primary },
              ]}
            >
              <MaterialCommunityIcons name="qrcode-scan" size={56} color={theme.primary} />
              <Text style={[styles.qrTitle, { color: theme.textDark }]}>
                Scan PayNow QR to Pay
              </Text>
              <Text style={[styles.qrAmount, { color: theme.primary }]}>
                {fmtMoney(display.summary.netTotal)}
              </Text>
              <Text style={[styles.qrHint, { color: theme.textMuted }]}>
                Please scan the QR code on the payment terminal or cashier screen.
              </Text>
            </View>
          ) : (
            <View
              style={[
                styles.summaryCard,
                { backgroundColor: theme.surface, borderColor: theme.borderColor },
              ]}
            >
              <Text style={[styles.summaryHeading, { color: theme.textMuted }]}>
                TRANSACTION SUMMARY
              </Text>

              <View style={styles.summaryRow}>
                <Text style={[styles.sumLabel, { color: theme.textMuted }]}>Items</Text>
                <Text style={[styles.sumValue, { color: theme.textDark }]}>
                  {Number(display.summary.totalQty || 0).toFixed(
                    Number(display.summary.totalQty || 0) % 1 === 0 ? 0 : 2
                  )}
                </Text>
              </View>

              <View style={styles.summaryRow}>
                <Text style={[styles.sumLabel, { color: theme.textMuted }]}>Subtotal</Text>
                <Text style={[styles.sumValue, { color: theme.textDark }]}>
                  {fmtMoney(display.summary.subTotal)}
                </Text>
              </View>

              <View style={styles.summaryRow}>
                <Text style={[styles.sumLabel, { color: theme.textMuted }]}>Discount</Text>
                <Text style={[styles.sumValue, { color: "#dc2626" }]}>
                  -{fmtMoney(display.summary.discount)}
                </Text>
              </View>

              <View style={styles.summaryRow}>
                <Text style={[styles.sumLabel, { color: theme.textMuted }]}>GST / Tax</Text>
                <Text style={[styles.sumValue, { color: theme.textDark }]}>
                  {fmtMoney(display.summary.tax)}
                </Text>
              </View>

              <View style={styles.summaryRow}>
                <Text style={[styles.sumLabel, { color: theme.textMuted }]}>Rounding</Text>
                <Text style={[styles.sumValue, { color: theme.textDark }]}>
                  {fmtMoney(display.summary.roundOff)}
                </Text>
              </View>

              <View style={[styles.netTotalBox, { backgroundColor: theme.primary }]}>
                <Text style={styles.netTotalLabel}>NET TOTAL</Text>
                <Text style={styles.netTotalAmount}>
                  {fmtMoney(display.summary.netTotal)}
                </Text>
              </View>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 24,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  storeIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  companyName: {
    color: "#ffffff",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  headerSub: {
    color: "rgba(255,255,255,0.82)",
    fontSize: 13,
    fontWeight: "600",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  memberBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  memberBadgeText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(0,0,0,0.22)",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  clockText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },
  body: {
    flex: 1,
    flexDirection: "row",
    padding: 18,
    gap: 18,
  },
  leftPanel: {
    flex: 1.65,
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    padding: 16,
  },
  welcomeBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  welcomeIconCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  welcomeTitle: {
    fontSize: 30,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 10,
  },
  welcomeSub: {
    fontSize: 16,
    textAlign: "center",
    maxWidth: 460,
    lineHeight: 24,
  },
  spotlightCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 14,
  },
  spotlightLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    marginBottom: 4,
  },
  spotlightTitle: {
    fontSize: 22,
    fontWeight: "800",
  },
  spotlightRight: {
    alignItems: "flex-end",
  },
  spotlightQty: {
    fontSize: 14,
    fontWeight: "600",
  },
  spotlightAmt: {
    fontSize: 26,
    fontWeight: "900",
  },
  tableHeader: {
    flexDirection: "row",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
    marginBottom: 4,
  },
  th: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  itemsScroll: {
    flex: 1,
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderBottomWidth: 1,
  },
  itemDesc: {
    fontSize: 18,
    fontWeight: "600",
  },
  itemPromo: {
    fontSize: 12,
    color: "#16a34a",
    fontWeight: "700",
    marginTop: 2,
  },
  itemCell: {
    fontSize: 18,
    fontWeight: "600",
  },
  rightPanel: {
    flex: 1,
    minWidth: 320,
    maxWidth: 440,
  },
  summaryCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 1,
    padding: 22,
    justifyContent: "space-between",
  },
  summaryHeading: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.1,
    marginBottom: 8,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 9,
  },
  sumLabel: {
    fontSize: 18,
    fontWeight: "600",
  },
  sumValue: {
    fontSize: 20,
    fontWeight: "700",
  },
  netTotalBox: {
    marginTop: 14,
    borderRadius: 16,
    padding: 22,
    alignItems: "center",
  },
  netTotalLabel: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 1.5,
    marginBottom: 6,
  },
  netTotalAmount: {
    color: "#ffffff",
    fontSize: 48,
    fontWeight: "900",
  },
  completionCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 2,
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  checkBadge: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#dcfce7",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  thankYouTitle: {
    fontSize: 30,
    fontWeight: "900",
    color: "#15803d",
    marginBottom: 4,
  },
  thankYouSub: {
    fontSize: 15,
    fontWeight: "600",
    marginBottom: 22,
  },
  payRow: {
    width: "100%",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  payLabel: {
    fontSize: 18,
    fontWeight: "600",
  },
  payValue: {
    fontSize: 20,
    fontWeight: "800",
  },
  changeBox: {
    width: "100%",
    marginTop: 22,
    backgroundColor: "#16a34a",
    borderRadius: 16,
    padding: 20,
    alignItems: "center",
  },
  changeLabel: {
    color: "#dcfce7",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.4,
    marginBottom: 4,
  },
  changeAmount: {
    color: "#ffffff",
    fontSize: 42,
    fontWeight: "900",
  },
  qrCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 2,
    padding: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  qrTitle: {
    fontSize: 22,
    fontWeight: "800",
    marginTop: 14,
  },
  qrAmount: {
    fontSize: 42,
    fontWeight: "900",
    marginVertical: 12,
  },
  qrHint: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 21,
  },
});
