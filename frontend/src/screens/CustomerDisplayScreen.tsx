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
  Image,
  Animated,
  Easing,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { getBackendBaseUrl } from "../config/appConfig";

// JAVITH 04-12-2026,SuMu: Organic Editorial customer-facing palette (Warm Oatmeal Linen,
// Deep Forest Ink, Muted Sage, & hairline dividers — clean, airy, zero heavy card clutter).
const DISPLAY_PALETTE = {
  bg: "#F5F1EA",
  headerBg: "#F5F1EA",
  surface: "#FFFFFF",
  surfaceWarm: "#EDE7DC",
  surfaceAlt: "#FAF8F4",
  border: "#E2DBD0",
  primary: "#1A2E22",
  primarySoft: "#E7EFEA",
  primaryBorder: "#C5D8CC",
  accent: "#3A6B4C",
  amber: "#B45309",
  textDark: "#16241B",
  textMuted: "#6E776F",
  promoStageBg: "#EAE3D5",
};

const EDITORIAL_SERIF = Platform.select({
  web: 'Georgia, "Playfair Display", "Times New Roman", serif',
  default: undefined,
});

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
  displayMessage1?: string;
  displayMessage2?: string;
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
  const [display, setDisplay] = useState<CustomerDisplayState>({
    ...EMPTY_DISPLAY,
    terminalCode: normalizedTerminal,
  });
  const [clockStr, setClockStr] = useState<string>("");
  const [dateStr, setDateStr] = useState<string>("");
  const [isConnected, setIsConnected] = useState<boolean>(true);
  // JAVITH 04-12-2026,SuMu: Idle promo slideshow state (DisplayNew.vb Timer2_Tick / ImagePath parity)
  const [promoImages, setPromoImages] = useState<string[]>([]);
  const [promoIntervalSec, setPromoIntervalSec] = useState<number>(5);
  const [promoIndex, setPromoIndex] = useState<number>(0);
  const [prevPromoIndex, setPrevPromoIndex] = useState<number>(0);
  const promoSlideAnim = useRef(new Animated.Value(1)).current;
  const scrollRef = useRef<any>(null);
  const lastBroadcastAtRef = useRef<number>(0);

  // Live clock & date tick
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
      setDateStr(
        now.toLocaleDateString([], {
          weekday: "short",
          day: "2-digit",
          month: "short",
          year: "numeric",
        })
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  // JAVITH 04-12-2026,SuMu: Load promo slideshow images from ImagePath & cycle every TimerInterval seconds when IDLE
  useEffect(() => {
    let active = true;
    fetch(`${API_URL}/api/display/promo-images/list`)
      .then((r) => r.json())
      .then((data) => {
        if (!active || !data?.success) return;
        if (Array.isArray(data.images)) {
          setPromoImages(data.images);
        }
        if (Number(data.intervalSeconds) > 0) {
          setPromoIntervalSec(Number(data.intervalSeconds));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (promoImages.length <= 1 || display.items.length > 0) return;
    const timer = setInterval(() => {
      setPromoIndex((curr) => {
        const next = (curr + 1) % promoImages.length;
        setPrevPromoIndex(curr);
        promoSlideAnim.setValue(0);
        Animated.timing(promoSlideAnim, {
          toValue: 1,
          duration: 550,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: Platform.OS !== "web",
        }).start();
        return next;
      });
    }, promoIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [promoImages.length, promoIntervalSec, display.items.length]);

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
        setDisplay({
          ...EMPTY_DISPLAY,
          ...(event.data as CustomerDisplayState),
          items: Array.isArray((event.data as any)?.items) ? (event.data as any).items : [],
          summary: { ...EMPTY_DISPLAY.summary, ...((event.data as any)?.summary || {}) },
          payment: { ...EMPTY_DISPLAY.payment, ...((event.data as any)?.payment || {}) },
        });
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
            return {
              ...EMPTY_DISPLAY,
              ...data.display,
              items: Array.isArray(data.display.items) ? data.display.items : [],
              summary: { ...EMPTY_DISPLAY.summary, ...(data.display.summary || {}) },
              payment: { ...EMPTY_DISPLAY.payment, ...(data.display.payment || {}) },
            };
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
  // JAVITH 04-12-2026,SuMu: Hide Transaction Summary panel while IDLE so promo/welcome fills full screen
  const isIdle = display.items.length === 0 && !isCompleted && !isPayNowQr;

  return (
    <View style={[styles.root, { backgroundColor: DISPLAY_PALETTE.bg }]}>
      {/* Minimalist Organic Editorial Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text style={styles.companyName}>
            {(display.companyName || "RETAIL SUPERMARKET").toUpperCase()}
          </Text>
          <Text style={styles.headerSep}>•</Text>
          <Text style={styles.headerSub}>
            TERMINAL {normalizedTerminal || "POS"}
          </Text>
        </View>

        <View style={styles.headerRight}>
          {display.member && display.member.memberName ? (
            <View style={styles.memberBadge}>
              <MaterialCommunityIcons name="crown" size={14} color={DISPLAY_PALETTE.amber} />
              <Text style={styles.memberBadgeText}>
                {display.member.memberName} ({Number(display.member.memberPoints || 0)} pts)
              </Text>
            </View>
          ) : null}

          <View style={styles.statusPill}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: isConnected ? DISPLAY_PALETTE.accent : DISPLAY_PALETTE.amber },
              ]}
            />
            <Text style={styles.clockText}>
              {dateStr ? `${dateStr.toUpperCase()}  —  ` : ""}{clockStr}
            </Text>
          </View>
        </View>
      </View>

      {/* Main Content */}
      <View style={[styles.body, isIdle && styles.bodyIdle]}>
        {isIdle ? (
          <View style={styles.editorialIdleContainer}>
            <View style={styles.editorialMainRow}>
              {/* Left: Open Editorial Typography */}
              <View style={styles.editorialTextCol}>
                <Text style={styles.editorialKicker}>
                  Y O U R   L O C A L   M A R K E T
                </Text>

                <Text style={styles.editorialHeadline}>
                  {display.displayMessage1 || display.companyName || "Good food.\nGood mood."}
                </Text>
                <Text style={styles.editorialHeadlineItalic}>
                  {display.displayMessage2
                    ? display.displayMessage2.replace(/^\*+|\*+$/g, "").trim()
                    : "Every day."}
                </Text>

                <Text style={styles.editorialBodyCopy}>
                  Good food. Good mood. A little freshness goes a long way.
                </Text>

                <View style={styles.editorialReadyRow}>
                  <View style={styles.readyDot} />
                  <Text style={styles.editorialReadyText}>
                    {!normalizedTerminal
                      ? "Terminal code missing (?mode=customer-display&terminal=CODE)"
                      : "Ready for the next customer"}
                  </Text>
                </View>
              </View>

              {/* Right: Clean Gallery-Framed Promo Slideshow */}
              {promoImages.length > 0 && normalizedTerminal ? (
                <View style={styles.editorialPhotoStage}>
                  <Image
                    source={{ uri: `${API_URL}${promoImages[promoIndex % promoImages.length]}` }}
                    style={styles.promoBackdropBlur}
                    resizeMode="cover"
                    blurRadius={24}
                  />
                  <View style={styles.promoBackdropTint} />
                  {promoImages.length > 1 ? (
                    <Animated.Image
                      source={{ uri: `${API_URL}${promoImages[prevPromoIndex % promoImages.length]}` }}
                      style={[
                        styles.promoSlideImgLayer,
                        {
                          opacity: promoSlideAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [1, 0],
                          }),
                          transform: [
                            {
                              translateX: promoSlideAnim.interpolate({
                                inputRange: [0, 1],
                                outputRange: [0, -24],
                              }),
                            },
                          ],
                        },
                      ]}
                      resizeMode="contain"
                    />
                  ) : null}
                  <Animated.Image
                    source={{ uri: `${API_URL}${promoImages[promoIndex % promoImages.length]}` }}
                    style={[
                      styles.promoSlideImgLayer,
                      {
                        opacity: promoSlideAnim,
                        transform: [
                          {
                            translateX: promoSlideAnim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [24, 0],
                            }),
                          },
                        ],
                      },
                    ]}
                    resizeMode="contain"
                  />
                  {promoImages.length > 1 ? (
                    <View style={styles.promoDotsFloat}>
                      {promoImages.map((_, i) => {
                        const activeDot = i === promoIndex % promoImages.length;
                        return (
                          <View
                            key={`dot_${i}`}
                            style={[
                              styles.promoDot,
                              {
                                backgroundColor: activeDot ? "#ffffff" : "rgba(255,255,255,0.45)",
                                width: activeDot ? 20 : 7,
                              },
                            ]}
                          />
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : (
                <View style={styles.editorialEmptyPhoto}>
                  <MaterialCommunityIcons
                    name="basket-outline"
                    size={64}
                    color={DISPLAY_PALETTE.accent}
                  />
                  <Text style={styles.editorialEmptyLabel}>
                    {display.displayMessage1 || display.companyName || "WELCOME"}
                  </Text>
                </View>
              )}
            </View>

            {/* Minimalist Hairline Footer */}
            <View style={styles.editorialFooter}>
              <Text style={styles.editorialFooterLeft}>
                SHOP FRESH. LIVE WELL.
              </Text>
              <View style={styles.editorialFooterRight}>
                <Image
                  source={require("../../assets/unipro_powered_by.jpg")}
                  style={styles.editorialFooterLogo}
                  resizeMode="contain"
                />
              </View>
            </View>
          </View>
        ) : (
          <>
            {/* Active Billing: Left Itemized Receipt Feed */}
            <View
              style={[
                styles.leftPanel,
                { backgroundColor: DISPLAY_PALETTE.surface, borderColor: DISPLAY_PALETTE.border },
              ]}
            >
              {/* Compact Single-Line Last Scanned Strip */}
              {latestItem ? (
                <View style={styles.spotlightCard}>
                  <View style={styles.spotlightBadge}>
                    <Text style={styles.spotlightBadgeText}>LAST SCANNED</Text>
                  </View>
                  <Text style={styles.spotlightTitle} numberOfLines={1}>
                    {latestItem.description}
                  </Text>
                  <Text style={styles.spotlightQty}>
                    {latestItem.qty % 1 === 0 ? latestItem.qty : latestItem.qty.toFixed(2)} ×{" "}
                    {fmtMoney(latestItem.price)}
                  </Text>
                  <Text style={styles.spotlightAmt}>{fmtMoney(latestItem.amount)}</Text>
                </View>
              ) : null}

              {/* Table Header */}
              <View style={styles.tableHeader}>
                <Text style={[styles.th, { width: 28 }]}>#</Text>
                <Text style={[styles.th, { flex: 1, minWidth: 110 }]}>
                  ITEM DESCRIPTION
                </Text>
                <Text style={[styles.th, { width: 48, textAlign: "right" }]}>QTY</Text>
                <Text style={[styles.th, { width: 76, textAlign: "right" }]}>PRICE</Text>
                <Text style={[styles.th, { width: 84, textAlign: "right" }]}>TOTAL</Text>
              </View>

              {/* Scrollable Items */}
              <ScrollView ref={scrollRef} style={styles.itemsScroll}>
                {display.items.map((item, idx) => {
                  const isLast = idx === display.items.length - 1;
                  const zebraBg =
                    !isLast && idx % 2 === 1 ? DISPLAY_PALETTE.surfaceAlt : undefined;
                  return (
                    <View
                      key={`${item.id}_${idx}`}
                      style={[
                        styles.itemRow,
                        zebraBg ? { backgroundColor: zebraBg } : null,
                        isLast && { backgroundColor: DISPLAY_PALETTE.primarySoft },
                      ]}
                    >
                      <Text
                        style={[
                          styles.itemIndex,
                          {
                            color: isLast
                              ? DISPLAY_PALETTE.primary
                              : DISPLAY_PALETTE.textMuted,
                          },
                        ]}
                      >
                        {idx + 1}
                      </Text>
                      <View style={{ flex: 1, minWidth: 110, paddingRight: 8 }}>
                        <Text
                          style={[
                            styles.itemDesc,
                            isLast && { fontWeight: "800", color: DISPLAY_PALETTE.primary },
                          ]}
                          numberOfLines={1}
                        >
                          {item.description}
                        </Text>
                        {item.discount && item.discount > 0 ? (
                          <Text style={styles.itemPromo}>
                            Saved: -{fmtMoney(item.discount)}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={[styles.itemCell, { width: 48, textAlign: "right" }]}>
                        {item.qty % 1 === 0 ? item.qty : item.qty.toFixed(2)}
                      </Text>
                      <Text
                        style={[
                          styles.itemCell,
                          { width: 76, textAlign: "right", color: DISPLAY_PALETTE.textMuted },
                        ]}
                      >
                        {fmtMoney(item.price)}
                      </Text>
                      <Text
                        style={[
                          styles.itemCell,
                          {
                            width: 84,
                            textAlign: "right",
                            fontWeight: "700",
                            color: isLast
                              ? DISPLAY_PALETTE.primary
                              : DISPLAY_PALETTE.textDark,
                          },
                        ]}
                      >
                        {fmtMoney(item.amount)}
                      </Text>
                    </View>
                  );
                })}
              </ScrollView>
            </View>

            {/* Right: Summary, Payment Tender/Change & PayNow QR */}
            <View style={styles.rightPanel}>
              {isCompleted ? (
                <View style={styles.completionCard}>
                  <View style={styles.checkBadge}>
                    <MaterialCommunityIcons
                      name="check-circle"
                      size={44}
                      color="#16a34a"
                    />
                  </View>
                  <Text style={styles.thankYouTitle}>Thank You!</Text>
                  <Text style={styles.thankYouSub}>
                    Payment Completed ({display.payment.payMode || "PAID"})
                  </Text>

                  <View style={styles.payRow}>
                    <Text style={styles.payLabel}>Total Paid</Text>
                    <Text style={styles.payValue}>
                      {fmtMoney(display.summary.netTotal)}
                    </Text>
                  </View>

                  <View style={styles.payRow}>
                    <Text style={styles.payLabel}>Tendered</Text>
                    <Text style={styles.payValue}>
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
                <View style={styles.qrCard}>
                  <MaterialCommunityIcons
                    name="qrcode-scan"
                    size={56}
                    color={DISPLAY_PALETTE.primary}
                  />
                  <Text style={styles.qrTitle}>Scan PayNow QR to Pay</Text>
                  <Text style={styles.qrAmount}>
                    {fmtMoney(display.summary.netTotal)}
                  </Text>
                  <Text style={styles.qrHint}>
                    Please scan the QR code on the payment terminal or cashier screen.
                  </Text>
                </View>
              ) : (
                <View style={styles.summaryCard}>
                  <Text style={styles.summaryHeading}>TRANSACTION SUMMARY</Text>

                  <View style={styles.summaryRow}>
                    <Text style={styles.sumLabel}>Items</Text>
                    <Text style={styles.sumValue}>
                      {Number(display.summary.totalQty || 0).toFixed(
                        Number(display.summary.totalQty || 0) % 1 === 0 ? 0 : 2
                      )}
                    </Text>
                  </View>

                  <View style={styles.summaryRow}>
                    <Text style={styles.sumLabel}>Subtotal</Text>
                    <Text style={styles.sumValue}>
                      {fmtMoney(display.summary.subTotal)}
                    </Text>
                  </View>

                  <View style={styles.summaryRow}>
                    <Text style={styles.sumLabel}>Discount</Text>
                    <Text style={[styles.sumValue, { color: "#16a34a" }]}>
                      -{fmtMoney(display.summary.discount)}
                    </Text>
                  </View>

                  <View style={styles.summaryRow}>
                    <Text style={styles.sumLabel}>GST / Tax</Text>
                    <Text style={styles.sumValue}>
                      {fmtMoney(display.summary.tax)}
                    </Text>
                  </View>

                  <View style={styles.summaryRow}>
                    <Text style={styles.sumLabel}>Rounding</Text>
                    <Text style={styles.sumValue}>
                      {fmtMoney(display.summary.roundOff)}
                    </Text>
                  </View>

                  <View style={styles.netTotalBox}>
                    <Text style={styles.netTotalLabel}>NET TOTAL</Text>
                    <Text style={styles.netTotalAmount}>
                      {fmtMoney(display.summary.netTotal)}
                    </Text>
                  </View>
                </View>
              )}

              <View style={styles.poweredByCard}>
                <Image
                  source={require("../../assets/unipro_powered_by.jpg")}
                  style={styles.poweredByLogo}
                  resizeMode="contain"
                />
              </View>
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    backgroundColor: DISPLAY_PALETTE.headerBg,
    paddingHorizontal: 32,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  companyName: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 1.4,
  },
  headerSep: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 13,
  },
  headerSub: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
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
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#FDE68A",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  memberBadgeText: {
    color: "#92400E",
    fontSize: 12,
    fontWeight: "700",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  clockText: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 1,
  },
  body: {
    flex: 1,
    flexDirection: "row",
    padding: 12,
    gap: 14,
  },
  bodyIdle: {
    paddingHorizontal: 32,
    paddingTop: 6,
    paddingBottom: 16,
  },
  editorialIdleContainer: {
    flex: 1,
    justifyContent: "space-between",
  },
  editorialMainRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 40,
    paddingVertical: 8,
  },
  editorialTextCol: {
    flex: 1.05,
    justifyContent: "center",
    paddingRight: 12,
  },
  editorialKicker: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 3,
    marginBottom: 18,
  },
  editorialHeadline: {
    color: DISPLAY_PALETTE.textDark,
    fontFamily: EDITORIAL_SERIF,
    fontSize: 54,
    fontWeight: "400",
    lineHeight: 60,
    letterSpacing: -0.5,
  },
  editorialHeadlineItalic: {
    color: DISPLAY_PALETTE.accent,
    fontFamily: EDITORIAL_SERIF,
    fontStyle: "italic",
    fontSize: 52,
    fontWeight: "400",
    lineHeight: 60,
    marginBottom: 22,
  },
  editorialBodyCopy: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 16,
    fontWeight: "400",
    lineHeight: 24,
    maxWidth: 420,
    marginBottom: 22,
  },
  editorialReadyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  editorialReadyText: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 13,
    fontWeight: "500",
  },
  editorialPhotoStage: {
    flex: 0.95,
    height: "94%",
    backgroundColor: DISPLAY_PALETTE.promoStageBg,
    borderRadius: 16,
    overflow: "hidden",
    position: "relative",
  },
  editorialEmptyPhoto: {
    flex: 0.95,
    height: "88%",
    backgroundColor: DISPLAY_PALETTE.surfaceWarm,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  editorialEmptyLabel: {
    color: DISPLAY_PALETTE.textDark,
    fontFamily: EDITORIAL_SERIF,
    fontSize: 22,
  },
  editorialFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: DISPLAY_PALETTE.border,
    paddingTop: 10,
    marginTop: 4,
  },
  editorialFooterLeft: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 2,
  },
  editorialFooterRight: {
    backgroundColor: "#ffffff",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: DISPLAY_PALETTE.border,
    alignItems: "center",
    justifyContent: "center",
  },
  editorialFooterLogo: {
    width: 195,
    height: 50,
  },
  leftPanel: {
    flex: 1.75,
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
    padding: 12,
  },
  welcomeBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  promoSplitWrap: {
    flex: 1,
    flexDirection: "row",
    gap: 16,
    alignItems: "stretch",
  },
  promoStage: {
    flex: 0.9,
    backgroundColor: DISPLAY_PALETTE.promoStageBg,
    borderRadius: 18,
    overflow: "hidden",
    position: "relative",
  },
  promoSlideImg: {
    width: "100%",
    height: "100%",
  },
  promoSlideImgLayer: {
    position: "absolute",
    top: 10,
    left: 10,
    right: 10,
    bottom: 10,
  },
  promoBackdropBlur: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    height: "100%",
    opacity: 0.38,
  },
  promoBackdropTint: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(250, 247, 242, 0.45)",
  },
  promoDotsFloat: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  promoDot: {
    height: 7,
    borderRadius: 4,
  },
  promoSideColumn: {
    flex: 1.25,
    gap: 14,
  },
  promoHeroCard: {
    flex: 1,
    backgroundColor: DISPLAY_PALETTE.surfaceWarm,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: DISPLAY_PALETTE.border,
    paddingHorizontal: 28,
    paddingVertical: 24,
    justifyContent: "center",
    alignItems: "flex-start",
    gap: 12,
  },
  editorialRule: {
    width: 48,
    height: 3,
    borderRadius: 2,
    backgroundColor: DISPLAY_PALETTE.accent,
  },
  perksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  perkChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: DISPLAY_PALETTE.border,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  perkChipText: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 12,
    fontWeight: "700",
  },
  promoBottomRow: {
    flexDirection: "row",
    gap: 12,
    alignItems: "stretch",
  },
  promoTagPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: DISPLAY_PALETTE.primarySoft,
    borderColor: DISPLAY_PALETTE.primaryBorder,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  promoTagText: {
    color: DISPLAY_PALETTE.primary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  promoSideTitle: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 32,
    fontWeight: "900",
    lineHeight: 38,
  },
  promoSideSub: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 24,
  },
  promoReadyBox: {
    flex: 1.2,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: DISPLAY_PALETTE.primary,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 16,
  },
  readyDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: "#4ADE80",
  },
  promoReadyTitle: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "800",
  },
  promoReadySub: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 12,
    fontWeight: "600",
  },
  idlePoweredWrap: {
    backgroundColor: "#ffffff",
    borderColor: DISPLAY_PALETTE.border,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 4,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  poweredByLogoSmall: {
    width: 205,
    height: 56,
  },
  welcomeIconCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: DISPLAY_PALETTE.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  welcomeTitle: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 30,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 10,
  },
  welcomeSub: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 16,
    textAlign: "center",
    maxWidth: 460,
    lineHeight: 24,
  },
  spotlightCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: DISPLAY_PALETTE.primarySoft,
    borderColor: DISPLAY_PALETTE.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
    gap: 10,
  },
  spotlightBadge: {
    backgroundColor: DISPLAY_PALETTE.primary,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  spotlightBadgeText: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  spotlightTitle: {
    flex: 1,
    color: DISPLAY_PALETTE.textDark,
    fontSize: 14,
    fontWeight: "700",
  },
  spotlightQty: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  spotlightAmt: {
    color: DISPLAY_PALETTE.primary,
    fontSize: 16,
    fontWeight: "900",
    minWidth: 66,
    textAlign: "right",
  },
  tableHeader: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: DISPLAY_PALETTE.primary,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    marginBottom: 2,
  },
  th: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  itemsScroll: {
    flex: 1,
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: DISPLAY_PALETTE.border,
  },
  itemIndex: {
    width: 28,
    fontSize: 12,
    fontWeight: "700",
  },
  itemDesc: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 14,
    fontWeight: "600",
  },
  itemPromo: {
    fontSize: 11,
    color: "#16a34a",
    fontWeight: "700",
    marginTop: 1,
  },
  itemCell: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 14,
    fontWeight: "600",
  },
  rightPanel: {
    flex: 1,
    minWidth: 320,
    maxWidth: 440,
    gap: 10,
  },
  poweredByCard: {
    backgroundColor: "#ffffff",
    borderColor: DISPLAY_PALETTE.border,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 6,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  poweredByLogo: {
    width: 265,
    height: 72,
  },
  summaryCard: {
    flex: 1,
    backgroundColor: DISPLAY_PALETTE.surface,
    borderColor: DISPLAY_PALETTE.border,
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    justifyContent: "space-between",
  },
  summaryHeading: {
    color: DISPLAY_PALETTE.textMuted,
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
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 18,
    fontWeight: "600",
  },
  sumValue: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 20,
    fontWeight: "700",
  },
  netTotalBox: {
    marginTop: 10,
    backgroundColor: DISPLAY_PALETTE.primary,
    borderRadius: 14,
    padding: 18,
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
    backgroundColor: DISPLAY_PALETTE.surface,
    borderColor: "#16a34a",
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
    color: DISPLAY_PALETTE.textMuted,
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
    borderBottomColor: DISPLAY_PALETTE.border,
  },
  payLabel: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 18,
    fontWeight: "600",
  },
  payValue: {
    color: DISPLAY_PALETTE.textDark,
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
    backgroundColor: DISPLAY_PALETTE.surface,
    borderColor: DISPLAY_PALETTE.primary,
    borderRadius: 18,
    borderWidth: 2,
    padding: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  qrTitle: {
    color: DISPLAY_PALETTE.textDark,
    fontSize: 22,
    fontWeight: "800",
    marginTop: 14,
  },
  qrAmount: {
    color: DISPLAY_PALETTE.primary,
    fontSize: 42,
    fontWeight: "900",
    marginVertical: 12,
  },
  qrHint: {
    color: DISPLAY_PALETTE.textMuted,
    fontSize: 14,
    textAlign: "center",
    lineHeight: 21,
  },
});
