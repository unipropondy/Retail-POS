// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subAddtoGrid, frmPos_KeyDown. Keep app-specific integration separate.
// ==============================================================================
// Project: Supermarket Retail POS
// Module: Professional Enterprise Touch Screen Billing (GreenMart Modern POS)
// File: src/screens/pos_billing.tsx
//
// Complete Enterprise POS Layout:
//   - Top Bar: Brand, Stock count, Active Item Banner, Math Calc (-1 x 1.50 = -1.50),
//              Quick (+)/(-) buttons, Price Check, Keyboard toggle, Terminal badge, Logout.
//   - Search/SKU Bar: SKU Code, Description, Fast Qty (1), Disc (0.00), JD/TG tags.
//   - Cart Grid (Referencing Image 2): Full high-density receipt grid (Code, Description,
//              Qty, Price, Disc, Amount, GST), colored row bands, active row highlight.
//              Generous space designed for desktop/EXE full-screen display.
//   - Footer Summary Strip: Total, Tot Qty, Disc, SubTotal, Tax, RoundOff.
//   - POS Control Block: 12 Function/Pay buttons (F6 Hold, Delete, CASH, F7 Release,
//              F2 Clear, NETS/CARD, View Bill, Search, PAYNOW/UPI, F10 Exit, Price Change, FLASH PAY).
//   - Net Total to Pay: Prominent hero display with Tender and Balance calculation.
//   - 4x4 Touch Numpad: 1-9, 0, 00, *, ., -, +, Enter.
//   - Right Catalog Panel: Vertical category sidebar + 4-column fast touch item tiles
//              with Description & Price. Automatically expands on wide screens/EXE.
//   - Keyboard Hotkeys: F2, F4, F6, F7, F10, Delete, Enter.
// ==============================================================================

import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  StyleSheet,
  View,
  Text as RNText,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Platform,
  ActivityIndicator,
  Modal,
  Image,
  Linking,
  Alert,
  useWindowDimensions,
} from "react-native";
// JAVITH 04-12-2026,SuMu: Added AsyncStorage import to read DualDisplay & terminal pole display
// configuration saved in @pos_active_session on login.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import ThemeModal from "../components/ThemeModal";
import { setGlobalGridFontSize } from "../utils/globalFont";
import HoldModals, { HoldHeaderItem } from "../components/HoldModals";
import CustomAlertModal, {
  CustomAlertState,
} from "../components/CustomAlertModal";
import ClearAdminAuthModal from "../components/ClearAdminAuthModal";
import SearchModal, { SearchResultItem } from "../components/SearchModal";
import ViewBillModal from "../components/ViewBillModal";
import VoidBillModal from "../components/VoidBillModal";
import TotalSalesModal from "../components/TotalSalesModal";
import MemberModal from "../components/MemberModal";
import FindMemberModal, {
  MemberSearchItem,
} from "../components/FindMemberModal";
import { SettlementModal } from "../components/SettlementModal";
import { PaymodeModificationModal } from "../components/PaymodeModificationModal";
import { ExpenseModal } from "../components/ExpenseModal";
import { DiscountModal } from "../components/DiscountModal";
import DenominationModal from "../components/DenominationModal";
import UploadOfflineModal from "../components/UploadOfflineModal";
import {
  PosPaymentModal,
  requiresExternalPaymentReference,
  SplitPaymentLine,
  VoucherRedemptionPayload,
} from "../components/PosPaymentModal";
import { DayEndModal, DayEndReportData } from "../components/DayEndModal";
import CustomerReceiptsModal from "../components/CustomerReceiptsModal";
import {
  CustomerSelectModal,
  CustomerItem,
} from "../components/CustomerSelectModal";
import {
  BillingConfig,
  DEFAULT_BILLING_CONFIG,
  computePosSummary,
  previewPosSummary,
  priceChangeBase,
  touchRate,
  nextEntryQty,
  tenderBlock,
  priceAfterPercent,
  normalizeQtyByUom,
  formatQtyDisplay,
} from "../utils/posCalc";
import { createCartMutationQueue, previewTouchRows, type PendingTap } from "../utils/cartMutationQueue";
import { branchOnHand, stockKey } from "../utils/stockDisplay";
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

// Live Database Interfaces
export interface TouchGroup {
  GroupCode: string;
  SortCode: number;
}

export interface TouchItem {
  GroupCode: string;
  InventoryCode: string;
  SortOrder: number;
  Description: string;
  SellingPrice: number;
  RetailPrice: number;
  UOM: string;
  Stock?: number;
  OutputTax?: number;
  NonTaxItem?: boolean | number;
  AllowZeroPrice?: boolean | number;
  OpenItem?: boolean | number;
  CartonBarcode?: string;
  IsFixedPrice?: boolean | number;
  hasImage?: number; // 1 = BLOB image exists in DB, 0 = no image (show icon)
}

export interface PayModeItem {
  Position: number;
  PayMode: string;
  Description: string;
  Active: boolean;
  Commission: number;
  isVoucher: boolean;
  isMember: boolean;
}

// Cart Item matching Image 2 grid
interface CartItem {
  id: string;
  code: string;
  description: string;
  qty: number;
  price: number;
  normalPrice?: number;
  manualDisc?: number;
  promoDisc?: number;
  pairDisc?: number;
  disc: number;
  amount: number;
  gst?: number;
  gstPrec?: number;
  salesman?: string;
  uom: string;
  stock?: number;
  promoCode?: string;
  promoName?: string;
  discountPriceCode?: string;
  discPriceQty?: number;
  allocatedDPQty?: number;
  itemType?: string;
  isScale?: boolean;
  isBcrs?: boolean;
  nonTaxItem?: boolean;
  charge?: number;
}

interface PosBillingProps {
  onLogout?: (notice?: { message: string; type?: "success" | "info" }) => void;
  cashierName?: string;
  // JAVITH 19-12-2026,SuMu: Keep cashierName for display and use the sign-on UserCode for checkout.
  cashierId: string;
  cashierSessionToken?: string;
  terminalCode?: string;
  locationCode?: string;
  isSalesMan?: boolean;
}

// Visual category icon mappings
function getCategoryIcon(
  groupCode: string,
): keyof typeof MaterialCommunityIcons.glyphMap {
  const code = (groupCode || "").toUpperCase().trim();
  if (
    code.includes("VEG") ||
    code.includes("FRUIT") ||
    code.includes("PRODUCE")
  )
    return "food-apple-outline";
  if (
    code.includes("BEER") ||
    code.includes("ALCOHOL") ||
    code.includes("WINE")
  )
    return "glass-mug-variant";
  if (
    code.includes("GROCERY") ||
    code.includes("RICE") ||
    code.includes("SPICE")
  )
    return "basket-outline";
  if (
    code.includes("DRINK") ||
    code.includes("BEV") ||
    code.includes("WATER") ||
    code.includes("COFFEE") ||
    code.includes("TEA")
  )
    return "coffee-outline";
  if (code.includes("SNACK") || code.includes("SWEET") || code.includes("CHIP"))
    return "cookie-outline";
  if (
    code.includes("SOAP") ||
    code.includes("DETERGENT") ||
    code.includes("CLEAN")
  )
    return "spray-bottle";
  if (code.includes("FROZEN") || code.includes("ICE")) return "snowflake";
  if (code.includes("PHONE") || code.includes("ACC") || code.includes("TOYS"))
    return "cellphone";
  return "tag-outline";
}

export default function PosBillingScreen({
  onLogout,
  cashierName,
  cashierId,
  cashierSessionToken,
  terminalCode,
  locationCode,
  isSalesMan,
}: PosBillingProps) {
  // JAVITH 11-12-2026,SuMu: True responsive layout with sensible minimum dimensions for all Windows resolutions & DPI scaling (100%-200%)
  const { width: viewportWidth, height: viewportHeight } =
    useWindowDimensions();
  const isCompactW = viewportWidth < 1200;
  const isCompactH = viewportHeight < 820;
  const topBarHeight = Math.max(
    46,
    Math.min(54, Math.round(viewportHeight * 0.056)),
  );
  const categoryRailWidth =
    viewportWidth < 1200
      ? 96
      : Math.max(88, Math.min(108, Math.round(viewportWidth * 0.075)));
  const tileColumns = viewportWidth < 760 ? 2 : viewportWidth < 1080 ? 3 : 4;
  const tileWidthPct =
    tileColumns === 2 ? "49.2%" : tileColumns === 3 ? "32.5%" : "24.2%";
  const tileHeight = Math.max(
    54,
    Math.min(70, Math.round((viewportHeight - topBarHeight - 90) / 9)),
  );
  const tileImageHeight = Math.max(
    18,
    Math.min(28, Math.round(tileHeight * 0.36)),
  );
  const tileFontSize = tileHeight < 62 ? 8.5 : 9;
  const tileLineHeight = tileHeight < 62 ? 10.5 : 11;
  const leftPanelFlex =
    viewportWidth < 1024 ? 1.65 : viewportWidth < 1200 ? 1.75 : 1.9;
  const rightPanelFlex =
    viewportWidth < 1024 ? 1.0 : viewportWidth < 1200 ? 1.0 : 0.98;
  const lowerBlockHeight = Math.max(
    188,
    Math.min(238, Math.round(viewportHeight * 0.295)),
  );
  const controlBtnHeight = Math.max(
    42,
    Math.min(56, Math.floor((lowerBlockHeight - 12) / 4)),
  );

  // ---------------------------------------------------------------------------
  // LIVE DATABASE STATE
  // ---------------------------------------------------------------------------
  const [groups, setGroups] = useState<TouchGroup[]>([]);
  const [items, setItems] = useState<TouchItem[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<string>("");
  const [loadingGroups, setLoadingGroups] = useState<boolean>(true);
  const [loadingItems, setLoadingItems] = useState<boolean>(false);

  // Paymodes state from tblInvPaymode
  const [payModes, setPayModes] = useState<PayModeItem[]>([]);
  const [selectedPayMode, setSelectedPayMode] = useState<string>("CASH");
  const [payMode3Name, setPayMode3Name] = useState<string>("CREDIT");
  const [payMode3Active, setPayMode3Active] = useState<boolean>(true);
  const [payMode4Name, setPayMode4Name] = useState<string>("PAYWAY");
  const [payMode4Active, setPayMode4Active] = useState<boolean>(true);
  const [showMorePayModes, setShowMorePayModes] = useState<boolean>(false);
  // JAVITH 14-12-2026,SuMu: Inline edit option for Cart Qty and Price cells
  const [editingCartCell, setEditingCartCell] = useState<{
    idx: number;
    field: "qty" | "price";
    value: string;
  } | null>(null);

  // Customer / Credit Sale state (tblInvCustomer)
  const [currentCustomer, setCurrentCustomer] = useState<CustomerItem | null>(
    null,
  );
  const [showCustomerSelectModal, setShowCustomerSelectModal] =
    useState<boolean>(false);

  // Cart State (Initialized empty)
  const [cart, setCart] = useState<CartItem[]>([]);
  const [billingConfig, setBillingConfig] = useState<BillingConfig>(
    DEFAULT_BILLING_CONFIG,
  );

  // ==============================================================================
  // JAVITH 23-12-2026,SuMu: F7 returns the committed promoted cart. Avoid a second full rewrite from this screen.
  const [selectedCartIndex, setSelectedCartIndex] = useState<number>(-1);
  const cartScrollRef = useRef<any>(null);
  const shouldAutoScrollRef = useRef<boolean>(false);
  // Tracks tile codes whose image failed to load — shows icon fallback
  const imageErrorCodes = useRef<Set<string>>(new Set());
  const [imageErrorTick, setImageErrorTick] = useState<number>(0);
  const prevCartLengthRef = useRef<number>(0);
  // Sequence counter to track latest mutation request
  const cartMutationSeqRef = useRef<number>(0);
  // JAVITH 19-12-2026,SuMu: Keep rapid taps responsive while committing touch items in order against the same till's stock.
  const [stockQueue] = useState(createCartMutationQueue);
  const [pendingTaps, setPendingTaps] = useState<PendingTap[]>([]);
  const gridRows: (CartItem & { pending?: boolean })[] = React.useMemo(
    () => previewTouchRows(cart, pendingTaps), [cart, pendingTaps],
  );

  /**
   * Safe Cart Reconciler:
   * Merges server-calculated promotions, discounts, amounts and promo badges into the active cart
   * even when rapid mutations have occurred, while preserving optimistic quantities and pending adds.
   */
  const reconcileCartWithServer = React.useCallback(
    (serverItems: CartItem[], requestSeq: number, targetItemCode?: string, stockMutation?: "add" | "qty", followSelection = true) => {
      if (!Array.isArray(serverItems)) return;
      const isLatest = requestSeq === cartMutationSeqRef.current;

      setCart((prev) => {
        if (isLatest) {
          // Exact match with latest mutation: server is source of truth
          const serverCodes = new Set(serverItems.map((c: CartItem) => c.code));
          const missingOptimistic = stockMutation ? [] : prev.filter(
            (p) => !serverCodes.has(p.code),
          );
          // JAVITH 21-12-2026,SuMu: Keep ID-first and repeated-code matching in one pass per cart.
          const byId = new Map<string, CartItem>();
          const byCode = new Map<string, CartItem[]>();
          const positions = new Map<string, number>();
          for (const row of prev) {
            if (row.id && !byId.has(row.id)) byId.set(row.id, row);
            const group = byCode.get(row.code);
            if (group) group.push(row);
            else byCode.set(row.code, [row]);
          }
          const merged = serverItems.map((c: CartItem) => {
            const pos = positions.get(c.code) ?? 0;
            positions.set(c.code, pos + 1);
            const existing = (c.id && byId.get(c.id)) || byCode.get(c.code)?.[pos];
            const serverRoundedToTwo =
              parseFloat(Number(c.qty).toFixed(2)) === Number(c.qty);
            const preserveLocalFractionalQty =
              existing &&
              c.itemType !== "CARTON" &&
              serverRoundedToTwo &&
              !Number.isInteger(existing.qty) &&
              Math.abs(existing.qty - c.qty) < 0.01 &&
              existing.qty !== c.qty;
            const effectiveQty = preserveLocalFractionalQty
              ? existing.qty
              : c.qty;
            const effectiveAmount = preserveLocalFractionalQty
              ? parseFloat(
                  (
                    effectiveQty * Number(c.price) -
                    Number(c.disc || 0)
                  ).toFixed(2),
                )
              : c.amount;
            return {
              ...c,
              qty: effectiveQty,
              amount: effectiveAmount,
              id: String(
                c.id ||
                  existing?.id ||
                  Date.now().toString() + Math.random().toString(),
              ),
              stock: c.stock !== undefined ? c.stock : existing?.stock,
            };
          });
          return [...merged, ...missingOptimistic];
        } else {
          // Newer mutation was initiated, but we MUST merge promotion discounts from this response
          // so multi-buy discounts (e.g. 5th Kingfisher) are NOT discarded!
          const adjusted = prev.map((localItem) => {
            const matchingServerItem = serverItems.find(
              (si) =>
                (si.id && si.id === localItem.id) || si.code === localItem.code,
            );
            if (!matchingServerItem) return localItem;
            if (localItem.itemType === "CARTON") return localItem;

            // Merge server-calculated promotion fields while keeping current local qty if local is newer
            const hasPromo = Boolean(
              matchingServerItem.promoName ||
              matchingServerItem.disc > 0 ||
              matchingServerItem.discountPriceCode,
            );
            if (!hasPromo && localItem.disc === 0) return localItem;

            return {
              ...localItem,
              disc:
                matchingServerItem.disc !== undefined
                  ? matchingServerItem.disc
                  : localItem.disc,
              promoDisc:
                matchingServerItem.promoDisc !== undefined
                  ? matchingServerItem.promoDisc
                  : localItem.promoDisc,
              pairDisc:
                matchingServerItem.pairDisc !== undefined
                  ? matchingServerItem.pairDisc
                  : localItem.pairDisc,
              promoName: matchingServerItem.promoName || localItem.promoName,
              promoCode: matchingServerItem.promoCode || localItem.promoCode,
              discountPriceCode:
                matchingServerItem.discountPriceCode ||
                localItem.discountPriceCode,
              amount: parseFloat(
                Math.max(
                  0,
                  localItem.qty *
                    (matchingServerItem.price || localItem.price) -
                    (matchingServerItem.disc || 0),
                ).toFixed(2),
              ),
            };
          });
          if (stockMutation !== "add") return adjusted;
          const ids = new Set(adjusted.map((item) => item.id));
          return [...adjusted, ...serverItems.filter((item) => item.code === targetItemCode && !ids.has(item.id))];
        }
      });

      // JAVITH 21-12-2026,SuMu: Keep all server corrections but don't scroll back through earlier taps.
      if (isLatest && targetItemCode && followSelection) {
        let matchedIdx = -1;
        for (let i = serverItems.length - 1; i >= 0; i--) {
          if (
            serverItems[i].code.toUpperCase() === targetItemCode.toUpperCase()
          ) {
            matchedIdx = i;
            break;
          }
        }
        if (matchedIdx !== -1) {
          setSelectedCartIndex(matchedIdx);
          scrollToCartIndex(matchedIdx, serverItems.length);
        } else {
          setSelectedCartIndex(serverItems.length - 1);
          scrollToCartBottom(true);
        }
      }
    },
    [],
  );

  // JAVITH 19-12-2026,SuMu: Keep server promotion reconciliation and never display a rejected stock mutation as an accepted sale line.
  const enqueueStockMutation = (path: "add" | "update-qty", payload: Record<string, unknown>, itemCode: string, tap?: PendingTap) => {
    const isAdd = path === "add";
    const body = { ...payload, terminalCode: (terminalCode || "").trim(), locationCode: effectiveLocation };
    // JAVITH 21-12-2026,SuMu: Preview manual edits without merging them into partial-acceptance tap batches.
    if (path === "update-qty" && Number(payload.exactQty) > 0) {
      const row = cart.find(item => item.id === payload.tempId);
      if (row && row.itemType === "NORMAL" && row.qty > 0 && row.uom?.toUpperCase() !== "KG" && !row.disc) {
        tap = { code: row.code, description: row.description, price: row.price, uom: row.uom,
          targetId: row.id, exactQty: Number(payload.exactQty) };
      }
    }
    const key = tap && tap.manualQty === undefined && tap.exactQty === undefined
      ? JSON.stringify([path, body]) : null;
    if (tap) {
      shouldAutoScrollRef.current = true;
      // JAVITH 21-12-2026,SuMu: Keep server stock validation unchanged, and highlight the tapped/pending row immediately for instant cashier feedback.
      // JAVITH 21-12-2026,SuMu: The grid already contains earlier taps. Preview just this one for selection.
      const nextPreview = previewTouchRows(gridRows, [tap]);
      let previewIdx = -1;
      for (let i = nextPreview.length - 1; i >= 0; i--) {
        if (String(nextPreview[i].code || "").toUpperCase() === itemCode.toUpperCase()) {
          previewIdx = i;
          break;
        }
      }
      if (previewIdx !== -1) {
        setSelectedCartIndex(previewIdx);
        scrollToCartIndex(previewIdx, nextPreview.length, false);
      } else {
        scrollToCartBottom(true);
      }
      setPendingTaps((prev) => [...prev, tap]);
    }
    return stockQueue.enqueue(key, async (count) => {
      const currentSeq = ++cartMutationSeqRef.current;
      // JAVITH 19-12-2026,SuMu: Keep branch validation on the full quantity, with no timer or replay of individual taps.
      const quantity = count === 1 ? {} : { repeatedTaps: true, [isAdd ? "qty" : "delta"]: count };
      try {
        const res = await fetch(`${API_URL}/api/cart/temp-sales/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
          body: JSON.stringify({ ...body, ...quantity }),
        });
        const data = await res.json();
        if (!res.ok || !data.success || !Array.isArray(data.cartItems)) {
          throw new Error(data.message || "The cart could not be updated.");
        }
        if (data.billingConfig) {
          setBillingConfig(data.billingConfig);
          if (
            !autoModeSyncedFromDbRef.current &&
            typeof data.billingConfig.inventoryAutoManual === "boolean"
          ) {
            autoModeSyncedFromDbRef.current = true;
            setIsAutoMode(data.billingConfig.inventoryAutoManual);
          }
        }
        if (data.action === "deleted") {
          setCart((items) => items.filter((row) => row.id !== String(data.deletedTempId)));
        }
        reconcileCartWithServer(data.cartItems, currentSeq, itemCode, isAdd ? "add" : "qty", stockQueue.pending() === count);
        if (data.rejectedTaps > 0) {
          showAlert("Stock Limit", `${itemCode}: Added ${count - data.rejectedTaps} of ${count}. No more stock available.`, "warning");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "The cart could not be updated.";
        showAlert(isAdd ? "Item Not Added" : "Quantity Not Updated", count > 1 ? `${itemCode} × ${count}: ${message}` : message, "warning");
      } finally {
        if (tap) setPendingTaps((prev) => prev.slice(count));
      }
    });
  };

  // JAVITH 21-12-2026,SuMu: Track cart row Y offsets so updating an existing row scrolls it into view.
  const cartRowYRef = useRef<Record<number, number>>({});

  // JAVITH 21-12-2026,SuMu: Only the latest scroll should run. Keep the content-size callback for new rows.
  const scrollFrame = useRef<number | null>(null);
  const scheduleCartScroll = (scroll: () => void) => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      scroll();
    });
  };
  useEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
  }, []);

  const scrollToCartIndex = (idx: number, totalCount: number, animated = true) => {
    if (idx < 0 || idx >= totalCount - 2) {
      scrollToCartBottom(animated);
      return;
    }
    const y = cartRowYRef.current[idx];
    if (typeof y === "number") {
      shouldAutoScrollRef.current = false;
      scheduleCartScroll(() => {
        cartScrollRef.current?.scrollTo({ y: Math.max(0, y - 36), animated });
      });
    } else {
      scrollToCartBottom(animated);
    }
  };

  // Helper to scroll cart view to the bottom cleanly across native and web
  const scrollToCartBottom = (animated = true) => {
    shouldAutoScrollRef.current = true;
    scheduleCartScroll(() => {
      cartScrollRef.current?.scrollToEnd({ animated });
    });
  };

  // Auto-scroll cart grid to newly added items
  useEffect(() => {
    if (cart.length > prevCartLengthRef.current && !pendingTaps.length) {
      scrollToCartBottom(true);
    }
    prevCartLengthRef.current = cart.length;
  }, [cart.length, pendingTaps.length]);

  // Active Item for Top Bar Banner & Math Display
  const [activeItem, setActiveItem] = useState<{
    name: string;
    qty: number;
    price: number;
    stock: number;
  }>({
    name: "READY TO SCAN / SELECT ITEM",
    qty: 0,
    price: 0.0,
    stock: 0,
  });

  // Search & SKU Input Bar
  const [skuCode, setSkuCode] = useState("");
  const [skuDesc, setSkuDesc] = useState("");
  const [fastQty, setFastQty] = useState("1");
  const isManualFastQtyEnteredRef = useRef<boolean>(false);
  const [fastPrice, setFastPrice] = useState("0.00");
  const [fastDiscPerc, setFastDiscPerc] = useState("0");
  const [fastDisc, setFastDisc] = useState("0.00");
  const [pendingZeroPriceItem, setPendingZeroPriceItem] = useState<any>(null);
  // JAVITH 02-12-2026,SuMu: Kept session locationCode preference; fall back to DB company locationCode instead of "HQ".
  const effectiveLocation = (
    locationCode ||
    billingConfig?.locationCode ||
    ""
  ).trim();
  const [salesMan, setSalesMan] = useState(effectiveLocation);

  // Default show Location Code from DB terminal profile in Sales Man for all users
  useEffect(() => {
    if (effectiveLocation) {
      setSalesMan(effectiveLocation);
    }
  }, [effectiveLocation, isSalesMan, cashierName]);

  // VB.NET Item-Entry Pipeline State
  const [descSearchResults, setDescSearchResults] = useState<any[]>([]);
  const [showDescDropdown, setShowDescDropdown] = useState<boolean>(false);
  // JAVITH 19-12-2026,SuMu: Only open description autocomplete when user is actively typing, not on programmatic scan/stage.
  const isTypingDescRef = useRef<boolean>(false);
  const [isSearchingDesc, setIsSearchingDesc] = useState<boolean>(false);
  const [isScaleLockedQty, setIsScaleLockedQty] = useState<boolean>(false);
  const [isProcessingSku, setIsProcessingSku] = useState<boolean>(false);
  const isProcessingSkuRef = useRef<boolean>(false);
  const [showSalesmanModal, setShowSalesmanModal] = useState<boolean>(false);
  const [tempSalesmanCode, setTempSalesmanCode] = useState<string>("");
  const [pendingItemAdd, setPendingItemAdd] = useState<any>(null);

  // Numpad & Tender state
  const [numpadValue, setNumpadValue] = useState("");
  const [tenderAmount, setTenderAmount] = useState("0.00");
  // JAVITH 11-12-2026,SuMu: Keep last completed bill's Tendered & Change Due visible on the F4 card until the next item is scanned.
  const [lastCompletedTender, setLastCompletedTender] = useState<{
    tendered: number;
    changeDue: number;
  } | null>(null);

  // Held Bills queue (for F6 Hold & F7 Release)
  const [heldBills, setHeldBills] = useState<CartItem[][]>([]);

  // Modals
  const [showSearchModal, setShowSearchModal] = useState<boolean>(false);
  const [showPriceCheckModal, setShowPriceCheckModal] = useState(false);
  const [priceCheckQuery, setPriceCheckQuery] = useState("");
  const [isSearchingPriceCheck, setIsSearchingPriceCheck] = useState(false);
  const [priceCheckResult, setPriceCheckResult] = useState<{
    Description: string;
    InventoryCode: string;
    UOM?: string;
    SellingPrice: number;
    RetailPrice?: number;
    QOH?: number;
    GroupCode?: string;
  } | null>(null);
  const priceCheckInputRef = useRef<any>(null);

  const [showPriceChangeModal, setShowPriceChangeModal] = useState(false);
  const [overridePrice, setOverridePrice] = useState("");
  const [bPriceChange, setBPriceChange] = useState<boolean>(false); // Exact VB.NET bPriceChange toggle
  const [maxPriceChangeAllowed, setMaxPriceChangeAllowed] =
    useState<number>(100);

  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [showPosPaymentModal, setShowPosPaymentModal] = useState(false);
  // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Delivery_Click and frmPos_KeyDown. Scope shortcuts to this bill.
  const [deliveryPrice, setDeliveryPrice] = useState(false);
  const [redeemOnOpen, setRedeemOnOpen] = useState(false);
  const showPosPaymentModalRef = useRef<boolean>(false);
  showPosPaymentModalRef.current = showPosPaymentModal;
  // JAVITH 19-12-2026,SuMu: Keep the modal's own submit state and also guard one-touch checkout while a sale is saving.
  const checkoutSubmittingRef = useRef(false);
  const [receiptSummary, setReceiptSummary] = useState<{
    total: number;
    tender: number;
    balance: number;
    payMode: string;
    items?: CartItem[];
  } | null>(null);
  const [lastFinishedInvoice, setLastFinishedInvoice] = useState<string>("");
  const pendingCheckoutKey = `@pos_pending_checkout:${(locationCode || "").trim()}:${(terminalCode || "").trim()}:${cashierId.trim()}`;
  // JAVITH 19-12-2026,SuMu: Recover a committed invoice after reload without touching an active cart or repeating payment.
  useEffect(() => {
    if (!cashierSessionToken) return;
    let active = true;
    void (async () => {
      const pendingId = await AsyncStorage.getItem(pendingCheckoutKey);
      if (!pendingId) return;
      const res = await fetch(`${API_URL}/api/cart/checkout-attempt/${encodeURIComponent(pendingId)}`, {
        headers: { Authorization: `Bearer ${cashierSessionToken}` },
      });
      if (!res.ok || !active) return;
      const result = await res.json();
      if (!result.invoiceNo || !active) return;
      await AsyncStorage.removeItem(pendingCheckoutKey);
      if (!active) return;
      setLastFinishedInvoice(result.invoiceNo);
      setCustomAlert({ visible: true, title: "Checkout Already Saved", type: "info", confirmText: "OK",
        message: `Invoice ${result.invoiceNo} was recovered. Check the saved invoice before taking or paying any money again.` });
    })().catch(() => { /* Keep the pending reference for the next retry. */ });
    return () => { active = false; };
  }, [cashierSessionToken, pendingCheckoutKey]);

  // Hold & Release Modal States (F6 Hold / F7 Release)
  const [showHoldListModal, setShowHoldListModal] = useState<boolean>(false);
  const [holdList, setHoldList] = useState<HoldHeaderItem[]>([]);
  const [loadingHoldList, setLoadingHoldList] = useState<boolean>(false);
  const [showManualHoldModal, setShowManualHoldModal] =
    useState<boolean>(false);
  const [suggestedHoldNo, setSuggestedHoldNo] = useState<number>(1);
  const [showAdminAuthModal, setShowAdminAuthModal] = useState<boolean>(false);
  const [adminAuthContext, setAdminAuthContext] = useState<
    "HOLD" | "RELEASE" | "EXCHANGE" | "SETTLEMENT" | "PRICE_CHANGE" | "AUTO_MODE" | "CASH_DRAWER" | "REFUND" | "REFUND_CHECKOUT"
  >("HOLD");
  // JAVITH 19-12-2026,SuMu: Keep the manager approval for this return until the sale is cleared or saved.
  const refundApprovalRef = useRef<string | undefined>(undefined);
  const [showClearAdminModal, setShowClearAdminModal] =
    useState<boolean>(false);
  const [isClearing, setIsClearing] = useState<boolean>(false);
  // JAVITH 22-12-2026,SuMu: Keep the settlement continuation only during F2 supervisor approval.
  const settlementClearPending = useRef(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [showAllCounters, setShowAllCounters] = useState<boolean>(false);
  const [pendingLogoutAfterAction, setPendingLogoutAfterAction] =
    useState<boolean>(false);
  const pendingLogoutRef = useRef<boolean>(false);
  // JAVITH 19-12-2026,SuMu: Tracks whether Hold/Clear was triggered from Electron X close button.
  const pendingCloseAppRef = useRef<boolean>(false);

  // Professional POS Custom Alert / Confirmation Modal
  const [customAlert, setCustomAlert] = useState<CustomAlertState>({
    visible: false,
    type: "info",
    title: "",
    message: "",
  });
  const customAlertRef = useRef<CustomAlertState>(customAlert);
  customAlertRef.current = customAlert;

  const showAlert = (
    title: string,
    message: string,
    type: "success" | "warning" | "error" | "info" = "info",
    onConfirm?: () => void,
  ) => {
    setCustomAlert({
      visible: true,
      type,
      title,
      message,
      confirmText: "OK",
      onConfirm,
    });
  };

  const showConfirm = (
    title: string,
    message: string,
    onConfirm: () => void,
    onCancel?: () => void,
    confirmText = "Yes, Proceed",
    cancelText = "Cancel",
  ) => {
    setCustomAlert({
      visible: true,
      type: "confirm",
      title,
      message,
      confirmText,
      cancelText,
      onConfirm,
      onCancel,
    });
  };

  const showActionsAlert = (
    title: string,
    message: string,
    actions: {
      text: string;
      onPress: () => void;
      style?: "default" | "cancel" | "destructive" | "primary" | "warning";
      icon?: string;
    }[],
    type: "success" | "warning" | "error" | "info" = "warning",
  ) => {
    setCustomAlert({
      visible: true,
      type,
      title,
      message,
      actions,
    });
  };

  // Centralized VB.NET App.config Integration
  const { config, isEnabled, getNum } = useAppConfig();
  const [showConfigModal, setShowConfigModal] = useState<boolean>(false);
  const [showMoreMenuModal, setShowMoreMenuModal] = useState<boolean>(false);
  // JAVITH 23-12-2026,SuMu: frmReprint modal state (frmPos1.vb -> subLoadLastBill -> frmReprint.ShowDialog)
  const [showReprintModal, setShowReprintModal] = useState<boolean>(false);
  const [reprintInvoiceInput, setReprintInvoiceInput] = useState<string>("");
  // JAVITH 22-12-2026,SuMu: Upload Offline modal state (frmPos1.vb btn_upload_Click -> frmUploadOfflineData.ShowDialog)
  const [showUploadOfflineModal, setShowUploadOfflineModal] = useState<boolean>(false);

  // Quick Action Menu States (matching Desktop POS three-dot menu)
  const [isPrintOn, setIsPrintOn] = useState<boolean>(true);
  // Exact VB.NET bAutoMaual parity: true = Auto (default high-speed scan), false = Manual (jumps to quantity on scan)
  const [isAutoMode, setIsAutoMode] = useState<boolean>(true);
  // JAVITH 21-12-2026,SuMu: Sync isAutoMode once from live backend billingConfig.inventoryAutoManual (tblMaParamMaster) on screen open
  const autoModeSyncedFromDbRef = useRef<boolean>(false);
  useEffect(() => {
    if (
      !autoModeSyncedFromDbRef.current &&
      typeof billingConfig?.inventoryAutoManual === "boolean"
    ) {
      autoModeSyncedFromDbRef.current = true;
      setIsAutoMode(billingConfig.inventoryAutoManual);
    }
  }, [billingConfig?.inventoryAutoManual]);

  // License validation states (tblMaCompany ValidateDate)
  const [licenseExpired, setLicenseExpired] = useState(false);
  const [licenseWarning, setLicenseWarning] = useState<string | null>(null);
  const [showLicenseModal, setShowLicenseModal] = useState(false);

  // Theme & Typography Customizer State
  const [currentTheme, setCurrentTheme] = useState<ThemeConfig>(THEMES[0]);
  const [currentFont, setCurrentFont] = useState<FontOption>(FONTS[0]);
  const [showThemeModal, setShowThemeModal] = useState<boolean>(false);
  const [showViewBillModal, setShowViewBillModal] = useState<boolean>(false);
  const [showVoidBillModal, setShowVoidBillModal] = useState<boolean>(false);
  const [showTotalSalesModal, setShowTotalSalesModal] =
    useState<boolean>(false);
  const [showSettlementModal, setShowSettlementModal] =
    useState<boolean>(false);
  const [showPaymodeModificationModal, setShowPaymodeModificationModal] =
    useState<boolean>(false);
  const [showExpenseModal, setShowExpenseModal] = useState<boolean>(false);
  const [showDiscountModal, setShowDiscountModal] = useState<boolean>(false);
  const [showDenominationModal, setShowDenominationModal] =
    useState<boolean>(false);
  const [showDayEndModal, setShowDayEndModal] = useState<boolean>(false);
  const [, setLayoutTick] = useState<number>(0);
  // JAVITH 09-12-2026,SuMu: Keep cursor in SKU Code whenever returning to the main billing screen.
  // JAVITH 09-12-2026,SuMu: Centralized SKU Code focus restoration whenever any Modal/popup closes on web or native.
  useEffect(() => {
    const focusSkuAfterClose = () => {
      let timerId: ReturnType<typeof setTimeout> | null = null;
      const rafId = requestAnimationFrame(() => {
        timerId = setTimeout(() => {
          const active =
            typeof document !== "undefined" ? document.activeElement : null;
          const isTypingInAnotherInput =
            active &&
            (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
          if (!isTypingInAnotherInput) {
            skuInputRef.current?.focus();
          }
        }, 180);
      });
      return () => {
        cancelAnimationFrame(rafId);
        if (timerId) clearTimeout(timerId);
      };
    };

    if (
      typeof document !== "undefined" &&
      typeof MutationObserver !== "undefined"
    ) {
      const observer = new MutationObserver((mutations) => {
        const hasRemovedNodes = mutations.some(
          (m) => m.removedNodes.length > 0,
        );
        if (hasRemovedNodes) {
          focusSkuAfterClose();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      window.addEventListener("focus", focusSkuAfterClose);
      // JAVITH 10-12-2026,SuMu: Recalculate layout on window resize/minimize/maximize/restore without losing cart state.
      let resizeTimer: ReturnType<typeof setTimeout> | null = null;
      const handleLayoutRefresh = () => {
        if (typeof document !== "undefined" && document.hidden) return;
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          setLayoutTick((t) => t + 1);
        }, 100);
      };
      window.addEventListener("resize", handleLayoutRefresh);
      document.addEventListener("visibilitychange", handleLayoutRefresh);
      return () => {
        observer.disconnect();
        window.removeEventListener("focus", focusSkuAfterClose);
        window.removeEventListener("resize", handleLayoutRefresh);
        document.removeEventListener("visibilitychange", handleLayoutRefresh);
        if (resizeTimer) clearTimeout(resizeTimer);
      };
    }

    if (
      !showSearchModal &&
      !showDayEndModal &&
      !showVoidBillModal &&
      !showTotalSalesModal &&
      !showSettlementModal
    ) {
      return focusSkuAfterClose();
    }
  }, [
    showSearchModal,
    showDayEndModal,
    showVoidBillModal,
    showTotalSalesModal,
    showSettlementModal,
  ]);
  // JAVITH 07-12-2026,SuMu: State for Day End pending settlement terminals alert modal.
  const [dayEndPendingTerminals, setDayEndPendingTerminals] = useState<
    { terminalCode: string; terminalName: string }[] | null
  >(null);
  const [showCustomerReceiptsModal, setShowCustomerReceiptsModal] =
    useState<boolean>(false);
  const [dayEndReportData, setDayEndReportData] =
    useState<DayEndReportData | null>(null);
  const [billDiscountAmount, setBillDiscountAmount] = useState<number>(0);
  const [billDiscountPerc, setBillDiscountPerc] = useState<number>(0);
  const [billDiscountRemarks, setBillDiscountRemarks] = useState<string>("");
  const [billDiscountReasonCode, setBillDiscountReasonCode] =
    useState<string>("");
  const [showMemberManagementModal, setShowMemberManagementModal] =
    useState<boolean>(false);
  const [memberModalInitialPanel, setMemberModalInitialPanel] =
    useState<number>(0); // 0 = Details, 1 = Previous Invoices
  const [memberModalInitialCode, setMemberModalInitialCode] =
    useState<string>("");
  const [showFindMemberModal, setShowFindMemberModal] =
    useState<boolean>(false);

  // Active Member Details Panel State
  const [activeMember, setActiveMember] = useState<{
    memberCode: string;
    nricNo: string;
    memberName: string;
    memberType: string;
    dateOfJoin: string;
    totalSpent: number;
    availableRewardPoints: number;
    remarks?: string;
  } | null>(null);
  const [showMemberDetailsPanel, setShowMemberDetailsPanel] =
    useState<boolean>(false);
  const activeMemberRef = useRef<any>(null);
  activeMemberRef.current = activeMember;

  const [isExchangeMode, setIsExchangeMode] = useState<boolean>(false);
  const [isRefundMode, setIsRefundMode] = useState<boolean>(false);
  // JAVITH 02-12-2026,SuMu: Track active Deposit being converted into an Invoice (Sp_POS_PaymentByDeposit)
  const [activeDeposit, setActiveDeposit] = useState<{
    depositNo: string;
    depositPaidAmount: number;
    payments: SplitPaymentLine[];
  } | null>(null);

  // Refs for auto-focusing inputs
  const skuInputRef = useRef<any>(null);
  const skuCodeRef = useRef<string>(skuCode);
  skuCodeRef.current = skuCode;
  const fastQtyInputRef = useRef<any>(null);
  const fastQtyRef = useRef<string>(fastQty);
  fastQtyRef.current = fastQty;
  const fastQtyDirtyRef = useRef<boolean>(false);
  const suppressNextQtyBlurRef = useRef<boolean>(false);
  const pendingItemAddRef = useRef<any>(null);
  pendingItemAddRef.current = pendingItemAdd;
  const lastCommittedQtyRef = useRef<{ value: string; time: number }>({
    value: "",
    time: 0,
  });
  const fastPriceInputRef = useRef<any>(null);
  const fastDiscInputRef = useRef<any>(null);
  const fastDiscRef = useRef<string>(fastDisc);
  fastDiscRef.current = fastDisc;
  const isCommittingPriceRef = useRef<boolean>(false);
  const fastPriceRef = useRef<string>(fastPrice);
  fastPriceRef.current = fastPrice;
  const pendingZeroPriceItemRef = useRef<any>(pendingZeroPriceItem);
  pendingZeroPriceItemRef.current = pendingZeroPriceItem;

  // Helper to securely focus the top-bar Amount / Price input field across browsers & mobile
  const focusAmountField = () => {
    const tryFocus = () => {
      if (fastPriceInputRef.current) {
        fastPriceInputRef.current.focus();
        if (typeof fastPriceInputRef.current.select === "function") {
          fastPriceInputRef.current.select();
        }
      }
      if (typeof document !== "undefined") {
        const el = document.querySelector(
          '[data-test-id="fast-price-input"]',
        ) as HTMLInputElement | null;
        if (el) {
          el.focus();
          if (typeof el.select === "function") {
            el.select();
          }
        }
      }
    };

    // Staggered attempts to guarantee focus after modal unmount/animations
    tryFocus();
    setTimeout(tryFocus, 40);
    setTimeout(tryFocus, 120);
    setTimeout(tryFocus, 250);
  };
  // Debounce & accumulation refs for high-speed (+) and (-) clicks

  // JAVITH 04-12-2026,SuMu: Customer Display & Dual Display state/refs (DisplayNew.vb & pole display parity)
  const [dualDisplayEnabled, setDualDisplayEnabled] = useState<boolean>(false);
  // JAVITH 05-12-2026,SuMu: Balance ParamMaster UI flags loaded from tblMaParamMaster at login
  const [paramMasterFlags, setParamMasterFlags] = useState<{
    refundAllowed: boolean;
    memberModuleEnabled: boolean;
    allowMultipleDiscount: boolean;
    allowClearDeletePrint: boolean;
    cashierExitReport: boolean;
    salesmanReqInPos: boolean;
    bonusPointEnabled: boolean;
  }>({
    refundAllowed: true,
    memberModuleEnabled: true,
    allowMultipleDiscount: true,
    allowClearDeletePrint: false,
    cashierExitReport: false,
    salesmanReqInPos: false,
    bonusPointEnabled: false,
  });
  const [poleDisplayConfig, setPoleDisplayConfig] = useState<{
    custDisplayRequired: boolean;
    cusDisplayPortNo: string;
    customerDisplayType: string;
  }>({
    custDisplayRequired: false,
    cusDisplayPortNo: "",
    customerDisplayType: "",
  });
  const secondDisplayWindowRef = useRef<any>(null);
  const displayCompletionLockUntilRef = useRef<number>(0);
  const displayResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // JAVITH 21-12-2026,SuMu: Show DB CompanyName, LocationCode & TerminalCode in Electron/browser titlebar (no hardcoding, reuses cached billingConfig/session).
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const parts = [
      "Retail-POS",
      String((billingConfig as any)?.companyName || "").trim(),
      String(locationCode || billingConfig?.locationCode || "").trim(),
      String(terminalCode || "").trim(),
    ].filter(Boolean);
    document.title = parts.join(" | ");
  }, [billingConfig, locationCode, terminalCode]);
  const autoOpenedDisplayRef = useRef<boolean>(false);

  // Load saved theme & typography preferences on mount
  useEffect(() => {
    loadThemePreferences();
  }, []);

  const loadThemePreferences = async () => {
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

  // Check live license status from tblMaCompany
  const checkLicenseStatus = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${API_URL}/api/auth/license-status`);
      const data = await res.json();
      if (!res.ok || data.success === false || data.licenseExpired) {
        setLicenseExpired(true);
        return false;
      } else {
        setLicenseExpired(false);
        if (data.license && data.license.warning) {
          setLicenseWarning(data.license.warning);
        } else {
          setLicenseWarning(null);
        }
        return true;
      }
    } catch {
      return !licenseExpired;
    }
  };

  const fetchBillingConfig = async () => {
    try {
      const res = await fetch(`${API_URL}/api/auth/billing-config`);
      const data = await res.json();
      if (res.ok && data.success && data.billingConfig) {
        setBillingConfig(data.billingConfig);
      }
    } catch {}
  };

  // JAVITH 04-12-2026,SuMu: Broadcast & sync live cart/payment/QR state to Second Display and RS-232 pole display
  const pushCustomerDisplay = (overrides?: {
    status?: "IDLE" | "CART" | "PAYMENT" | "PAYNOW_QR" | "COMPLETED";
    items?: CartItem[];
    summary?: {
      subTotal: number;
      discount: number;
      tax: number;
      roundOff: number;
      netTotal: number;
      totalQty: number;
    };
    payment?: {
      payMode: string;
      tenderAmount: number;
      balanceAmount: number;
      qrCodeData?: string;
    };
  }) => {
    const activeTerm = String(terminalCode || "")
      .trim()
      .toUpperCase();
    if (!activeTerm) return;

    const itemsToSend = overrides?.items ?? cart;
    const summaryToSend = overrides?.summary ?? {
      subTotal,
      discount: totalDiscount,
      tax: taxAmount,
      roundOff,
      netTotal: grandTotal,
      totalQty,
    };
    const payModeUpper = String(
      overrides?.payment?.payMode || selectedPayMode || "",
    )
      .trim()
      .toUpperCase();
    const statusToSend =
      overrides?.status ??
      (showPosPaymentModal
        ? payModeUpper.includes("PAYNOW")
          ? "PAYNOW_QR"
          : "PAYMENT"
        : itemsToSend.length > 0
          ? "CART"
          : "IDLE");

    const payload = {
      terminalCode: activeTerm,
      companyName: String((billingConfig as any)?.companyName || "").trim(),
      status: statusToSend,
      items: itemsToSend.map((it) => ({
        id: it.id,
        code: it.code,
        description: it.description,
        qty: Number(it.qty || 0),
        price: Number(it.price || 0),
        amount: Number(it.amount || 0),
        discount: Number(it.disc || 0),
        promoName: (it as any).promoName || "",
      })),
      summary: summaryToSend,
      payment: {
        payMode: overrides?.payment?.payMode || selectedPayMode || "",
        tenderAmount: Number(overrides?.payment?.tenderAmount || 0),
        balanceAmount: Number(overrides?.payment?.balanceAmount || 0),
        qrCodeData: overrides?.payment?.qrCodeData || "",
      },
      member: activeMember
        ? {
            memberCode: activeMember.memberCode,
            memberName: activeMember.memberName,
            memberPoints: Number(activeMember.availableRewardPoints || 0),
          }
        : null,
      poleConfig: poleDisplayConfig,
      updatedAt: new Date().toISOString(),
    };

    if (
      Platform.OS === "web" &&
      typeof window !== "undefined" &&
      typeof (window as any).BroadcastChannel !== "undefined"
    ) {
      try {
        const ch = new (window as any).BroadcastChannel(
          `retail_pos_display_${activeTerm}`,
        );
        ch.postMessage(payload);
        ch.close();
      } catch {}
    }

    fetch(`${API_URL}/api/display/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  };

  // JAVITH 04-12-2026,SuMu: Open / focus Second Display window (DisplayNew.vb Screen.AllScreens(DisplayNo) parity)
  const openSecondDisplay = async (
    isAutoLaunch = false,
    overrideTerminalCode?: string,
  ) => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const activeTerm = String(overrideTerminalCode || terminalCode || "")
      .trim()
      .toUpperCase();
    if (!activeTerm) {
      if (!isAutoLaunch) {
        showAlert(
          "Terminal Missing",
          "Terminal code is required to open Customer Display.",
          "warning",
        );
      }
      return;
    }
    const url = `${window.location.origin}/?mode=customer-display&terminal=${encodeURIComponent(
      activeTerm,
    )}${isAutoLaunch ? "&auto=1" : ""}`;

    // JAVITH 11-12-2026,SuMu: Customer display condition (If Screen.AllScreens.Length > 1):
    // Never auto-open Customer Display on the same device/primary screen when no second monitor is connected.
    if (isAutoLaunch) {
      const isExtended = (window.screen as any)?.isExtended;
      const isElectron =
        typeof navigator !== "undefined" &&
        /Electron/i.test(navigator.userAgent || "");
      if (isExtended === false || (!isElectron && isExtended !== true)) {
        // JAVITH 21-12-2026,SuMu: Kept Screen.AllScreens.Length > 1 check; only show alert when tblMaParamMaster.DualDisplay = 1 (dualDisplayEnabled)
        if (dualDisplayEnabled) {
          showAlert(
            "Customer Display",
            "Second display not detected.",
            "warning",
          );
        }
        return;
      }
    }

    if (
      secondDisplayWindowRef.current &&
      !secondDisplayWindowRef.current.closed
    ) {
      if (!isAutoLaunch) {
        secondDisplayWindowRef.current.focus();
      }
      return;
    }

    let features = "popup=yes,width=1280,height=800,left=100,top=80";
    let singleMonitorDetected = false;
    // JAVITH 11-12-2026,SuMu: Skip browser getScreenDetails() on auto-launch (requires user gesture in Chrome; Electron main.js handles Screen.AllDisplays natively).
    if (!isAutoLaunch) {
      try {
        const getScreenDetails = (window as any).getScreenDetails;
        if (typeof getScreenDetails === "function") {
          const details = await getScreenDetails();
          const screens = details?.screens || [];
          const displayIdx = Number(config?.DisplayNo ?? 1);
          if (screens.length <= 1) {
            singleMonitorDetected = true;
          }
          const targetScreen =
            screens[displayIdx] || (screens.length > 1 ? screens[1] : null);
          if (targetScreen) {
            features = `popup=yes,left=${targetScreen.availLeft},top=${targetScreen.availTop},width=${targetScreen.availWidth},height=${targetScreen.availHeight}`;
          }
        }
      } catch {}
    }

    const win = window.open(url, `retail_pos_display_${activeTerm}`, features);
    if (win) {
      secondDisplayWindowRef.current = win;
      setTimeout(() => pushCustomerDisplay(), 500);
      if (singleMonitorDetected && !isAutoLaunch) {
        showAlert(
          "Second Display Not Detected",
          "Only one monitor detected; opened Customer Display preview on the current screen.",
          "warning",
        );
      }
    } else if (!isAutoLaunch) {
      showAlert(
        "Popup Blocked",
        "Please allow popups for this POS site to open the Second Customer Display window.",
        "warning",
      );
    }
  };

  // JAVITH 04-12-2026,SuMu: Initialize DualDisplay & Pole Display config from @pos_active_session on POS mount
  useEffect(() => {
    let active = true;
    const initCustomerDisplaySetup = async () => {
      try {
        const raw = await AsyncStorage.getItem("@pos_active_session");
        if (!raw || !active) return;
        const session = JSON.parse(raw);
        const sessionParams = session?.paramMaster?.params || {};
        const paramDual = Boolean(sessionParams.DualDisplay);
        const configAnim = Boolean(config?.DinamiationDisplay);
        const isDual = paramDual || configAnim;
        setDualDisplayEnabled(isDual);

        // JAVITH 05-12-2026,SuMu: Apply balance tblMaParamMaster POS UI flags on startup
        if (sessionParams.ALLOWRECEIPTPRINT === false) {
          setIsPrintOn(false);
        }
        // JAVITH 23-12-2026,SuMu: Use tblMaParamMaster.INVENTORYAUTOMANUALINPOS (1 = auto, 0 = manual)
        const rawAutoManual = sessionParams.INVENTORYAUTOMANUALINPOS;
        if (rawAutoManual !== undefined && rawAutoManual !== null) {
          const autoVal = String(rawAutoManual).trim().toLowerCase();
          if (rawAutoManual === true || autoVal === "1" || autoVal === "true") {
            setIsAutoMode(true);
          } else if (rawAutoManual === false || autoVal === "0" || autoVal === "false") {
            setIsAutoMode(false);
          }
        }
        setParamMasterFlags({
          refundAllowed: sessionParams.REFUNDMODE !== false,
          memberModuleEnabled:
            sessionParams["HAVE MEMBER MODULE"] !== false &&
            sessionParams.MEMBER !== false,
          allowMultipleDiscount: sessionParams.ALLOWMULTIPLEDISCOUNT !== false,
          allowClearDeletePrint: Boolean(
            sessionParams["ALLOWCLEAR&DELETEPRINT"],
          ),
          cashierExitReport: Boolean(sessionParams.CASHIEREXITREPORT),
          salesmanReqInPos: Boolean(
            sessionParams.SALESMANREQINPOS ??
            sessionParams["SALESMAN REQUIRED"],
          ),
          bonusPointEnabled: Boolean(sessionParams.BONUSPOINT),
        });

        if (session?.terminal) {
          const custDispReq = Boolean(session.terminal.custDisplayRequired);
          const cusPort = String(
            session.terminal.cusDisplayPortNo || "",
          ).trim();
          setPoleDisplayConfig({
            custDisplayRequired: custDispReq,
            cusDisplayPortNo: cusPort,
            customerDisplayType: String(
              session.terminal.customerDisplayType || "",
            ),
          });
          // JAVITH 04-12-2026,SuMu: Keep CustDisplayRequired validation when CustDisplayRequired=1 without port
          if (custDispReq && !cusPort) {
            showAlert(
              "Customer Display",
              "Customer Display port not set.",
              "warning",
            );
          }
        }

        // JAVITH 11-12-2026,SuMu: Auto-open Customer Display on startup when DualDisplay/DinamiationDisplay is enabled AND terminalCode is ready (wait for terminalCode instead of locking ref early).
        const resolvedTerm = String(
          terminalCode || session?.terminal?.terminalCode || "",
        ).trim();
        if (
          isDual &&
          resolvedTerm &&
          !autoOpenedDisplayRef.current &&
          Platform.OS === "web"
        ) {
          autoOpenedDisplayRef.current = true;
          openSecondDisplay(true, resolvedTerm);
        }
      } catch {}
    };
    initCustomerDisplaySetup();
    return () => {
      active = false;
    };
  }, [terminalCode, config?.DinamiationDisplay]);

  // JAVITH 11-12-2026,SuMu: Evaluate remaining operational appConfig flags for POS runtime parity.
  const runtimeConfigFlags = React.useMemo(
    () => ({
      creditSalesEnabled: isEnabled("creditsales"),
      cartonBarcodeWithPanel: isEnabled("CartonBarcodewithPanel"),
      increasePriceByMemberType: isEnabled("IncreasePriceByMemberType"),
      aigsWeighingScale: isEnabled("AIgsWeighingscale"),
      agentEnabled: isEnabled("AgentEnable"),
      webUpdateAllowed: isEnabled("WebUpdateAllowed"),
      paymentTimeoutSeconds: getNum("PaymentTimeoutSeconds", 60),
    }),
    [config],
  );
  void runtimeConfigFlags;

  // Load Saved Cart, Groups, and Paymodes on startup & poll license status
  useEffect(() => {
    fetchBillingConfig();
    fetchSavedCart();
    fetchTouchGroups();
    fetchPayModes();
    fetchPriceChangeLimits();
    checkLicenseStatus();

    // JAVITH 21-12-2026,SuMu: Kept live license validation; prevent overlapping polls and reduce interval from 30s to 5m to reduce remote DB latency load
    let inFlight = false;
    const licenseInterval = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await checkLicenseStatus();
      } finally {
        inFlight = false;
      }
    }, 300000);

    return () => clearInterval(licenseInterval);
  }, []);

  const fetchSavedCart = async () => {
    try {
      const activeTerm = (terminalCode || "").trim();
      const res = await fetch(
        `${API_URL}/api/cart/temp-sales?terminalCode=${encodeURIComponent(activeTerm)}`,
      );
      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.items)) {
        if (data.billingConfig) {
          setBillingConfig(data.billingConfig);
        }
        if (data.items.length > 0) {
          setCart(data.items);
          setSelectedCartIndex(data.items.length - 1);
          shouldAutoScrollRef.current = true;
          const restoredBillDisc = Number(data.summary?.discount || 0);
          if (restoredBillDisc > 0) {
            setBillDiscountAmount(restoredBillDisc);
            const grossSum = data.items.reduce(
              (acc: number, curr: any) => acc + (Number(curr.amount) || 0),
              0,
            );
            if (grossSum > 0) {
              setBillDiscountPerc(
                parseFloat(((restoredBillDisc * 100) / grossSum).toFixed(2)),
              );
            }
          }
          const last = data.items[data.items.length - 1];
          setActiveItem({
            name: last.description,
            qty: last.qty,
            price: last.price,
            stock: 0,
          });
        }
      }
    } catch (e) {
      console.warn("Could not restore saved cart from tblTempSales:", e);
    }
  };

  // JAVITH 19-12-2026,SuMu: Keep the price prompts and load limits for the signed cashier group.
  const fetchPriceChangeLimits = async () => {
    // JAVITH 21-12-2026,SuMu: Skip unauthenticated limits request on initial load before session token is ready.
    if (!cashierSessionToken) return;
    try {
      const res = await fetch(`${API_URL}/api/price-change/limits`, {
        headers: { Authorization: `Bearer ${cashierSessionToken || ""}` },
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMaxPriceChangeAllowed(Number(data.maxPriceChangeAllowed));
      }
    } catch {}
  };

  const fetchPayModes = async () => {
    try {
      const res = await fetch(`${API_URL}/api/paymode`);
      const data = await res.json();
      if (res.ok && data.success && data.paymodes && data.paymodes.length > 0) {
        setPayModes(data.paymodes);
      }
      if (data?.paymode3?.payMode) {
        setPayMode3Name(data.paymode3.payMode);
        setPayMode3Active(data.paymode3.active !== false);
      }
      if (data?.paymode4?.payMode) {
        setPayMode4Name(data.paymode4.payMode);
        setPayMode4Active(data.paymode4.active !== false);
      }
    } catch {
      setPayModes([]);
    }
  };

  const fetchTouchGroups = async () => {
    setLoadingGroups(true);
    try {
      const res = await fetch(`${API_URL}/api/inventory/touch-groups`);
      const data = await res.json();
      if (res.ok && data.success && data.groups && data.groups.length > 0) {
        setGroups(data.groups);
        const first = data.groups[0].GroupCode;
        setSelectedGroup(first);
        fetchTouchItems(first);
      } else {
        setGroups([]);
        setSelectedGroup("");
        setItems([]);
      }
    } catch {
      setGroups([]);
      setSelectedGroup("");
      setItems([]);
    } finally {
      setLoadingGroups(false);
    }
  };

  const fetchTouchItems = async (groupCode?: string) => {
    setLoadingItems(true);
    try {
      const activeTerm = (terminalCode || "").trim();
      const loc = (effectiveLocation || locationCode || "").trim();
      let queryParams = [];
      if (activeTerm)
        queryParams.push(`terminalCode=${encodeURIComponent(activeTerm)}`);
      if (loc) queryParams.push(`locationCode=${encodeURIComponent(loc)}`);
      if (groupCode)
        queryParams.push(`groupCode=${encodeURIComponent(groupCode)}`);
      // Fetch all available category items so multi-page pagination (Page 1, 2, ...) can display all items
      queryParams.push(`maxData=0`);

      const url = `${API_URL}/api/inventory/touch-items${queryParams.length > 0 ? `?${queryParams.join("&")}` : ""}`;
      const res = await fetch(url);
      const data = await res.json();
      if (res.ok && data.success && data.items && data.items.length > 0) {
        setItems(data.items);
      } else {
        setItems([]);
      }
    } catch {
      setItems([]);
    } finally {
      setLoadingItems(false);
    }
  };

  // Re-fetch touch items when the Item List Max Data configuration changes dynamically
  useEffect(() => {
    if (selectedGroup) {
      fetchTouchItems(selectedGroup);
    }
  }, [config.itemListMaxData]);

  const handleSelectGroup = (groupCode: string) => {
    setSelectedGroup(groupCode);
    setItemPageIndex(0);
    fetchTouchItems(groupCode);
  };

  // ---------------------------------------------------------------------------
  // FILTERED CATALOG ITEMS & NO-SCROLL PAGINATION (Up/Down Buttons)
  // ---------------------------------------------------------------------------
  const filteredProducts = useMemo(() => {
    let list = items;
    if (selectedGroup) {
      list = list.filter(
        (it) => it.GroupCode.toUpperCase() === selectedGroup.toUpperCase(),
      );
    }
    return list;
  }, [items, selectedGroup]);

  // Category Group pagination (dynamically fits vertical rail height without scrolling or touching buttons)
  const [groupPageIndex, setGroupPageIndex] = useState<number>(0);
  const [railHeight, setRailHeight] = useState<number>(0);
  const CAT_GAP = 5;
  const CAT_BTN_HEIGHT = 50;
  const DEFAULT_GROUPS_PER_PAGE = 6;
  const BOTTOM_BUFFER = 12; // Guaranteed safety buffer so groups never touch the next button

  const groupsPerPage = useMemo(() => {
    if (railHeight <= 0) return DEFAULT_GROUPS_PER_PAGE;
    const usableHeight = railHeight - BOTTOM_BUFFER;
    const count = Math.floor(
      (usableHeight + CAT_GAP) / (CAT_BTN_HEIGHT + CAT_GAP),
    );
    return Math.max(1, count);
  }, [railHeight]);

  const totalGroupPages = Math.max(1, Math.ceil(groups.length / groupsPerPage));

  const visibleGroups = useMemo(() => {
    return groups.slice(
      groupPageIndex * groupsPerPage,
      (groupPageIndex + 1) * groupsPerPage,
    );
  }, [groups, groupPageIndex, groupsPerPage]);

  // Keep groupPageIndex within valid range when groupsPerPage or groups change
  useEffect(() => {
    if (groupPageIndex >= totalGroupPages) {
      setGroupPageIndex(Math.max(0, totalGroupPages - 1));
    }
  }, [groupPageIndex, totalGroupPages]);

  // Item pagination controlled dynamically by General Settings (itemListMaxData)
  // If itemListMaxData is configured to 20, 40, etc., itemsPerPage dynamically matches itemListMaxData.
  const [itemPageIndex, setItemPageIndex] = useState<number>(0);
  // JAVITH 10-12-2026,SuMu: Show 4 columns x 7 rows (28 items per page) in the touch product catalog.
  const itemsPerPage = useMemo(() => {
    const configuredLimit = getNum("itemListMaxData", 28);
    return configuredLimit >= 28 ? configuredLimit : 28;
  }, [config.itemListMaxData]);

  const totalItemPages = Math.max(
    1,
    Math.ceil(filteredProducts.length / itemsPerPage),
  );
  const visibleProducts = useMemo(() => {
    return filteredProducts.slice(
      itemPageIndex * itemsPerPage,
      (itemPageIndex + 1) * itemsPerPage,
    );
  }, [filteredProducts, itemPageIndex, itemsPerPage]);

  // Keep itemPageIndex within valid range when itemsPerPage or filteredProducts change
  useEffect(() => {
    if (itemPageIndex >= totalItemPages) {
      setItemPageIndex(Math.max(0, totalItemPages - 1));
    }
  }, [itemPageIndex, totalItemPages]);

  // Reset itemPageIndex to 0 whenever category changes
  useEffect(() => {
    setItemPageIndex(0);
  }, [selectedGroup]);

  // ---------------------------------------------------------------------------
  // FINANCIAL CALCULATIONS (Total, Tot Qty, Disc, SubTotal, Tax, RoundOff)
  // Billing stages in frmPos1.vb: subCalcTotal, subRoundOffNetTotal and fncGetFivCentsRndOf.
  // ---------------------------------------------------------------------------
  const posSummary = useMemo(
    () => computePosSummary(cart, billDiscountAmount || 0, billingConfig),
    [cart, billDiscountAmount, billingConfig],
  );
  const totalQty = posSummary.totalQty;
  const detailDiscount = posSummary.detailDiscount;
  const totalDiscount = posSummary.totalDiscount;
  const subTotal = posSummary.totalValue;
  const netBeforeTax = posSummary.subTotal;
  const taxAmount = posSummary.taxAmount;
  const grandTotal = posSummary.grandTotal;
  const roundOff = posSummary.roundOff;

  // JAVITH 04-12-2026,SuMu: Sync Customer Display whenever cart, totals, member, or payment modal changes
  useEffect(() => {
    if (cart.length > 0) {
      displayCompletionLockUntilRef.current = 0;
      if (displayResetTimerRef.current) {
        clearTimeout(displayResetTimerRef.current);
        displayResetTimerRef.current = null;
      }
    } else if (Date.now() < displayCompletionLockUntilRef.current) {
      return;
    }
    pushCustomerDisplay();
  }, [
    cart,
    subTotal,
    totalDiscount,
    taxAmount,
    roundOff,
    grandTotal,
    totalQty,
    activeMember,
    showPosPaymentModal,
    selectedPayMode,
    terminalCode,
  ]);

  // Current tender value from numpad or tender input
  const currentTender = numpadValue
    ? parseFloat(numpadValue)
    : parseFloat(tenderAmount) || 0.0;

  useEffect(() => {
    if (cart.length > 0 && lastCompletedTender) {
      setLastCompletedTender(null);
    }
  }, [cart.length, lastCompletedTender]);

  // JAVITH 21-12-2026,SuMu: frmPos1.vb subDisplayHeader calls fncGetQtyByItem. Use the staged item or visible selection, including restored lines.
  // Display the catalog quantity immediately. Keep this lookup outside the cart queue and all stock validation.
  const stagedStockItem = pendingZeroPriceItem ?? pendingItemAdd?.touchItem;
  const stockRow = gridRows[selectedCartIndex];
  const stockCode = stockKey(stagedStockItem?.InventoryCode ?? stockRow?.code);
  const stockLocation = stockKey(locationCode || billingConfig.locationCode);
  const stockScope = JSON.stringify([terminalCode, stockLocation, stockCode]);
  const catalogStock = useMemo(() => new Map(items.map(item =>
    [stockKey(item.InventoryCode), item.Stock] as const)), [items]);
  const [stockReading, setStockReading] = useState<{ scope: string; qty: number } | null>(null);
  const displayStock = stockReading?.scope === stockScope ? stockReading.qty :
    stagedStockItem?.Stock ?? catalogStock.get(stockCode) ?? (stagedStockItem ? undefined : stockRow?.stock);

  useEffect(() => {
    if (!stockCode || !stockLocation) {
      setStockReading(null);
      return;
    }
    // JAVITH 21-12-2026,SuMu: Coalesce rapid selection changes and discard late responses, including after checkout.
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${API_URL}/api/search/stock?inventoryCode=${encodeURIComponent(stockCode)}`, {
          signal: controller.signal, cache: "no-store",
        });
        if (!res.ok) return;
        const qty = branchOnHand(await res.json(), stockCode, stockLocation);
        if (!controller.signal.aborted && qty !== undefined) setStockReading({ scope: stockScope, qty });
      } catch {
        // Leave the matching catalog value or unknown marker in place if the lookup is unavailable.
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [stockScope, stockCode, stockLocation, stockRow?.qty, stockRow?.id]);

  // Sync active item when cart selection changes
  useEffect(() => {
    if (selectedCartIndex >= 0 && selectedCartIndex < cart.length) {
      const item = cart[selectedCartIndex];
      if (!item) return;

      setActiveItem({
        name: item.description,
        qty: item.qty,
        price: item.price,
        stock: item.stock ?? 0,
      });
    }
  }, [selectedCartIndex, cart]);

  // ---------------------------------------------------------------------------
  // CART OPERATIONS
  // ---------------------------------------------------------------------------
  // JAVITH 19-12-2026,SuMu: Keep the Qty confirmation flow and leave the weight empty until the cashier enters it.
  const stageManualWeight = (
    item: TouchItem,
    price: number,
    desc: string,
    salesman: string,
    reason?: string,
  ) => {
    const staged = { touchItem: item, price, desc, salesman, needsWeight: true };
    pendingItemAddRef.current = staged;
    setPendingItemAdd(staged);
    setIsScaleLockedQty(false);
    setSkuCode(item.InventoryCode);
    setSkuDesc(desc);
    setFastPrice(price.toFixed(2));
    setFastQty("");
    isManualFastQtyEnteredRef.current = false;
    fastQtyDirtyRef.current = false;
    suppressNextQtyBlurRef.current = false;
    setActiveItem({ name: desc, qty: 0, price, stock: Number(item.Stock) || 0 });

    const focusQty = () => setTimeout(() => {
      fastQtyInputRef.current?.focus();
    }, 180);
    if (reason) {
      showAlert("Scale Weight Unavailable", `${reason} Enter the weight in kilograms.`, "warning", focusQty);
    } else {
      focusQty();
    }
  };

  const stageScannedWeight = (data: any, salesman: string) => {
    const item = data.item;
    const price = Number(item.Price) || 0;
    stageManualWeight(
      { ...item, GroupCode: item.GroupCode || "GENERAL", SortOrder: 0 },
      price,
      item.Description,
      salesman,
      data.message,
    );
  };

  const handleAddItem = async (
    item: TouchItem,
    explicitQty?: number,
    explicitPrice?: number,
    explicitDesc?: string,
    explicitSalesman?: string,
  ) => {
    // Check if license is flagged as expired locally (fast non-blocking check)
    if (licenseExpired) {
      setShowLicenseModal(true);
      return;
    }

    const isNegativeMode = isExchangeMode || isRefundMode;
    const wasManualFastQty = isManualFastQtyEnteredRef.current;
    // JAVITH 08-12-2026,SuMu: Support qty multiplier in SKU Code (e.g. "2*", "3*") when tapping a touch catalog item.
    const skuMultMatch = skuCode.trim().match(/^(\d+(?:\.\d+)?)\*$/);
    const skuMultQty = skuMultMatch ? parseFloat(skuMultMatch[1]) : null;
    if (skuMultMatch) {
      setSkuCode("");
    }
    const rawQtyToAdd =
      explicitQty !== undefined
        ? explicitQty
        : skuMultQty !== null && skuMultQty > 0
          ? skuMultQty
          : wasManualFastQty
            ? parseFloat(fastQty) || 1
            : isNegativeMode
              ? -1
              : 1;
    const qtyToAdd = isNegativeMode ? -Math.abs(rawQtyToAdd) : rawQtyToAdd;
    isManualFastQtyEnteredRef.current = false;
    fastQtyDirtyRef.current = false;
    const discToAdd = isNegativeMode ? 0 : parseFloat(fastDisc) || 0;
    let finalPrice =
      explicitPrice !== undefined ? explicitPrice : touchRate(item, deliveryPrice);
    let finalDesc = explicitDesc || item.Description;
    let finalSalesman = explicitSalesman || salesMan || effectiveLocation;
    let initialStock = item.Stock !== undefined ? Number(item.Stock) : 0;
    let effectiveQtyToAdd = qtyToAdd;
    let isScaleItem = (item.UOM || "").trim().toUpperCase() === "KG";

    // -------------------------------------------------------------------------
    // LIVE WEIGHING SCALE PROTOCOL FOR TOUCH DISH ITEMS
    // If the dish item requires weight (UOM = 'KG') and no manual override was typed:
    // 1. Poll the counter scale via /api/scale/read.
    // 2. If weight is placed (> 0 KG), automatically take the live scale weight.
    // 3. If scale is 0 or offline, stage item on top bar and focus Qty field.
    // -------------------------------------------------------------------------
    // JAVITH 19-12-2026,SuMu: Keep explicit quantities and report why a touch item needs manual weight.
    if (isScaleItem && explicitQty === undefined && !wasManualFastQty && !skuMultQty) {
      let reason = "Could not reach the counter scale.";
      try {
        const scaleRes = await fetch(`${API_URL}/api/scale/read`);
        const scaleData = await scaleRes.json();
        const measuredWeight = Number(scaleData.weight);
        if (scaleRes.ok && scaleData.success && Number.isFinite(measuredWeight) && measuredWeight > 0) {
          effectiveQtyToAdd = isNegativeMode
            ? -measuredWeight
            : measuredWeight;
          setIsScaleLockedQty(true);
          reason = "";
        } else {
          reason = scaleData.success ? "Place the item on the scale for a positive reading." : (scaleData.message || reason);
        }
      } catch {}

      if (reason) {
        stageManualWeight(item, finalPrice, finalDesc, finalSalesman, reason);
        return;
      }
    }

    // Keep returning to SKU after a weight or a quantity is available.
    setTimeout(() => skuInputRef.current?.focus(), 50);

    // Check if item has $0.00 price (Zero-Price Item workflow) OR if Price Change mode is ON:
    // If bPriceChange is active, prompt manual price entry with the existing item price pre-filled
    if (bPriceChange) {
      setSkuCode(item.InventoryCode);
      setSkuDesc(finalDesc);
      if (item.IsFixedPrice) {
        showAlert(
          "Fixed Price Item",
          "This item is marked as Fixed Price. Price Change is not allowed.",
          "warning",
        );
        return;
      }

      // JAVITH 22-12-2026,SuMu: Use the displayed retail/lookup price throughout F11, including cashier limits.
      const existingPrice = priceChangeBase(item, finalPrice);

      setPendingZeroPriceItem({
        InventoryCode: item.InventoryCode,
        Description: finalDesc,
        SellingPrice: existingPrice,
        RetailPrice: existingPrice,
        Price: existingPrice,
        UOM: item.UOM || "PCS",
        Stock: initialStock,
        isPriceChangeMode: true,
      });
      setActiveItem({
        name: finalDesc,
        qty: qtyToAdd,
        price: existingPrice,
        stock: initialStock,
      });
      setFastQty(String(qtyToAdd));
      setFastPrice(existingPrice > 0 ? existingPrice.toFixed(2) : "");
      setTimeout(() => {
        fastPriceInputRef.current?.focus();
      }, 50);
      return;
    }

    // Check if item has $0.00 price (Zero-Price Item workflow):
    // Do NOT add to cart immediately. Populate SKU, Description, and prompt in 2nd box (Price)!
    if (item.OpenItem || (Number(finalPrice) <= 0 && !item.AllowZeroPrice)) {
      setSkuCode(item.InventoryCode);
      setSkuDesc(finalDesc);
      setPendingZeroPriceItem({
        InventoryCode: item.InventoryCode,
        Description: finalDesc,
        SellingPrice: 0,
        RetailPrice: 0,
        Price: 0,
        UOM: item.UOM || "PCS",
        Stock: initialStock,
        CartonBarcode: item.CartonBarcode,
      });
      setActiveItem({
        name: finalDesc,
        qty: qtyToAdd,
        price: 0,
        stock: initialStock,
      });
      setFastQty(String(qtyToAdd));
      setFastPrice("");
      showAlert(
        "Amount Required",
        "Please enter the price",
        "warning",
        () => {
          focusAmountField();
        },
      );
      focusAmountField();
      return;
    }

    // Exact VB.NET Parity: If Manual Mode is ON (isAutoMode === false) and not in explicit quantity override
    // Stage the selected item on the item bar and immediately highlight the Quantity input box for manual cashier entry
    if (!isAutoMode && explicitQty === undefined) {
      setSkuCode(item.InventoryCode);
      setSkuDesc(finalDesc);
      setFastPrice(Number(finalPrice).toFixed(2));
      setFastQty(String(qtyToAdd));
      setActiveItem({
        name: finalDesc,
        qty: qtyToAdd,
        price: finalPrice,
        stock: initialStock,
      });

      setPendingItemAdd({
        touchItem: item,
        price: finalPrice,
        desc: finalDesc,
        salesman: finalSalesman,
      });

      setTimeout(() => {
        fastQtyInputRef.current?.focus();
      }, 50);
      return;
    }

    // App.config Conditions: AbovePrice, Aboveqty, ISValueAbove validation alerts
    const isValueAboveCheck = isEnabled("ISValueAbove");
    const abovePriceLimit = getNum("AbovePrice", 2000);
    const aboveQtyLimit = getNum("Aboveqty", 10);

    // JAVITH 21-12-2026,SuMu: Keep AbovePrice/Aboveqty threshold warning logic, but gate both behind ISValueAbove so ISValueAbove = 0 disables them.
    if (isValueAboveCheck) {
      if (abovePriceLimit > 0 && finalPrice > abovePriceLimit) {
        const warnMsg = `Item Price ($${finalPrice.toFixed(2)}) exceeds configured threshold ($${abovePriceLimit.toFixed(2)}) [AbovePrice]. Supervisor authorization required.`;
        showAlert("High Value Warning", warnMsg, "warning");
      }

      if (effectiveQtyToAdd > aboveQtyLimit && !isScaleItem) {
        const warnMsg = `Quantity (${effectiveQtyToAdd}) exceeds configured limit (${aboveQtyLimit}) [Aboveqty]. Please verify bulk sale.`;
        showAlert("High Quantity Warning", warnMsg, "warning");
      }
    }

    // JAVITH 19-12-2026,SuMu: Keep server promotions and display a cart line after the till accepts its eligibility and stock.
    void enqueueStockMutation("add", {
      inventoryCode: item.InventoryCode,
      cartonBarcode: item.CartonBarcode,
      qty: effectiveQtyToAdd,
      disc: discToAdd,
      overridePrice: finalPrice,
      description: finalDesc,
      salesman: finalSalesman,
    }, item.InventoryCode, effectiveQtyToAdd > 0 && !isScaleItem && !item.CartonBarcode && !item.OpenItem && discToAdd === 0
      ? {
          code: item.InventoryCode, description: finalDesc, price: Number(finalPrice), uom: item.UOM || "PCS",
          manualQty: explicitQty === undefined && !wasManualFastQty && !skuMultQty && effectiveQtyToAdd === 1
            ? undefined : effectiveQtyToAdd,
          nonTaxItem: Boolean(item.NonTaxItem),
          gstPrec: billingConfig.allowItemWiseTax === false ? billingConfig.taxPerc : item.OutputTax,
        }
      : undefined);

    // JAVITH 19-12-2026,SuMu: Keep the item-entry reset and discard any previous staged weight.
    pendingItemAddRef.current = null;
    setPendingItemAdd(null);
    // JAVITH 23-12-2026,SuMu: frmPos1.vb subClearDetail keeps Refund until END or bill reset.
    setSkuCode("");
    setSkuDesc("");
    setShowDescDropdown(false);
    setIsExchangeMode(false);
    setPendingZeroPriceItem(null);
    setIsScaleLockedQty(false);
    fastQtyDirtyRef.current = false;
    isManualFastQtyEnteredRef.current = false;
    setFastQty(nextEntryQty(isRefundMode));
    setFastPrice("0.00");
    setFastDisc("0.00");
    setFastDiscPerc("0");
  };

  // VB.NET subActivateExchange() - Initiates Exchange Mode (-1 qty)
  // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Exchange_Click and subActivateExchange.
  // Keep normal stock checks. F9 is separate from END and toggles the next quantity.
  const isAMCompany = billingConfig.companyShortCode?.trim().toUpperCase() === "AM";
  const triggerExchangeMode = async () => {
    setShowMoreMenuModal(false);
    if (isAMCompany) return;
    try {
      const res = await fetch(API_URL + "/api/price-change/check-permission?functionCode=F9&cashierId=" +
        encodeURIComponent((cashierName || "").trim()));
      const data = await res.json();
      if (res.ok && data.success && data.allowed === true) return activateExchange();
      setAdminAuthContext("EXCHANGE");
      setShowAdminAuthModal(true);
    } catch {
      showAlert("Authorization unavailable", "Could not check exchange permission.", "warning");
    }
  };

  const activateExchange = () => {
    if (isExchangeMode) {
      setIsExchangeMode(false);
      setFastQty("1");
      skuInputRef.current?.focus();
      return;
    }
    setShowMoreMenuModal(false);
    showAlert(
      "F9 Exchange",
      "Exchange mode initiated. Scan or select the item to exchange.",
      "info",
      () => {
        setIsExchangeMode(true);
        setIsRefundMode(false);
        setFastQty("-1");
        skuInputRef.current?.focus();
      },
    );
  };

  // VB.NET subRefund() & btn_Refund_Click - Initiates Refund Mode (-1 qty with permission check)
  const subRefund = () => {
    setIsRefundMode(true);
    setIsExchangeMode(false);
    setFastQty("-1");
    showAlert(
      "Refund Mode Active",
      "Refund mode initiated (-1 Qty). Scan or select the item to refund.",
      "info",
      () => {
        skuInputRef.current?.focus();
      },
    );
  };

  const handleRefundClick = async () => {
    setShowMoreMenuModal(false);
    // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Refund_Click uses END for entry, as does cash payout.
    if (isAMCompany) return;
    // JAVITH 05-12-2026,SuMu: Enforce REFUNDMODE from tblMaParamMaster
    if (!paramMasterFlags.refundAllowed) {
      showAlert(
        "Refund Disabled",
        "Refund mode is disabled in ParamMaster (REFUNDMODE = 0).",
        "warning",
      );
      return;
    }
    if (isRefundMode) {
      // Toggle off if already active
      setIsRefundMode(false);
      setFastQty("1");
      return;
    }

    try {
      const activeUser = (cashierName || "").trim();
      const res = await fetch(
        `${API_URL}/api/price-change/check-permission?functionCode=END&cashierId=${encodeURIComponent(activeUser)}`,
      );
      const data = await res.json();
      if (res.ok && data.success && data.allowed) {
        subRefund();
      } else {
        // Request Admin Password (frmAdminPassword.ShowDialog())
        setAdminAuthContext("REFUND");
        setShowAdminAuthModal(true);
      }
    } catch {
      // Keep Refund mode behind the existing permission or manager verification when lookup fails.
      setAdminAuthContext("REFUND");
      setShowAdminAuthModal(true);
    }
  };

  // JAVITH 21-12-2026,SuMu: Wire existing backend POS report print endpoints (/api/print/x-report, /y-report, /salesman-summary) from More Menu.
  const handlePrintPosReport = async (
    endpoint: "x-report" | "y-report" | "salesman-summary",
    title: string,
  ) => {
    setShowMoreMenuModal(false);
    try {
      const activeTerm = String(terminalCode || "").trim();
      const activeCashier = String(cashierName || "").trim();
      const res = await fetch(`${API_URL}/api/print/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          terminalCode: activeTerm,
          cashier: activeCashier,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        showAlert(
          `${title} Printed`,
          `${title} sent to printer [${data.printer || "default"}].`,
          "success",
        );
      } else {
        showAlert(
          `${title} Failed`,
          data.message || `Failed to print ${title}.`,
          "error",
        );
      }
    } catch (err: any) {
      showAlert(
        `${title} Error`,
        err?.message || `Network error while printing ${title}.`,
        "error",
      );
    }
  };
  // JAVITH 21-12-2026,SuMu: Wire existing POST /api/display/pole-test from More Menu using terminal poleDisplayConfig.
  const handlePoleDisplayTest = async () => {
    setShowMoreMenuModal(false);
    const comPort = String(poleDisplayConfig.cusDisplayPortNo || "").trim();
    if (!comPort) {
      showAlert(
        "Pole Display Not Configured",
        "No customer display COM port is configured on this terminal (CusDisplayPortNo).",
        "warning",
      );
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/display/pole-test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          comPort,
          customerDisplayType: poleDisplayConfig.customerDisplayType || "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        showAlert(
          "Pole Display OK",
          `Test message sent to ${comPort}.`,
          "success",
        );
      } else {
        showAlert(
          "Pole Display Failed",
          data.message || data.reason || `Could not write to ${comPort}.`,
          "error",
        );
      }
    } catch (err: any) {
      showAlert(
        "Pole Display Error",
        err?.message || "Network error while testing pole display.",
        "error",
      );
    }
  };
  const handleFastPriceCommit = async (enteredPriceStr: string) => {
    if (isCommittingPriceRef.current) return;
    const trimmedPrice = (enteredPriceStr || "").trim();
    let enteredPrice = parseFloat(trimmedPrice);
    // JAVITH 17-12-2026,SuMu: Support percentage discount in Price column (e.g. "5%", "2.5%") for both pendingZeroPriceItem and normal top-bar skuCode.
    if (trimmedPrice.endsWith("%")) {
      const pct = parseFloat(trimmedPrice.slice(0, -1));
      if (isNaN(pct) || pct < 0 || pct > 100) {
        showAlert("Invalid Percentage", "Please enter a valid percentage between 0% and 100%.", "warning", () => focusAmountField());
        focusAmountField();
        return;
      }
      // JAVITH 22-12-2026,SuMu: Match the selected grid row when editing an existing line, even if the HUD changed.
      const selected = cart[selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1];
      const basePrice = pendingZeroPriceItem
        ? priceChangeBase(pendingZeroPriceItem, pendingZeroPriceItem.Price)
        : Number((!skuCode.trim() && selected ? selected.normalPrice || selected.price : activeItem?.price) || 0);
      enteredPrice = priceAfterPercent(basePrice, pct);
    }
    if (isNaN(enteredPrice) || enteredPrice <= 0) {
      if (pendingZeroPriceItem) {
        showAlert(
          "Amount Required",
          "Please enter a valid Amount greater than $0.00 for this item.",
          "warning",
          () => {
            focusAmountField();
          },
        );
        focusAmountField();
      }
      return;
    }

    if (pendingZeroPriceItem || skuCode.trim()) {
      isCommittingPriceRef.current = true;
      const targetItem = pendingZeroPriceItem || {
        InventoryCode: skuCode.trim(),
        Description: skuDesc || activeItem?.name || "",
        SellingPrice: activeItem?.price || 0,
        Price: activeItem?.price || 0,
        isPriceChangeMode: true,
      };
      const targetQty = parseFloat(fastQty) || 1;
      const targetDisc = parseFloat(fastDisc) || 0;
      const activeTerm = (terminalCode || "").trim();

      // VB.NET txtPrice_Leave Price Change Validation
      if (targetItem.isPriceChangeMode) {
        const originalPrice = priceChangeBase(targetItem, targetItem.Price);
        if (
          originalPrice > 0 &&
          maxPriceChangeAllowed < 100
        ) {
          const minAllowedPrice =
            Math.round(originalPrice * (100 - maxPriceChangeAllowed)) / 100;
          if (enteredPrice < minAllowedPrice) {
            showAlert(
              "Price Change Limit Exceeded",
              `More Price Change cannot be allowed !!! ... Max Discount : ${maxPriceChangeAllowed.toFixed(2)}% (Min Price: ${minAllowedPrice.toFixed(2)})`,
              "warning",
            );
            isCommittingPriceRef.current = false;
            fastPriceInputRef.current?.focus();
            return;
          }
        }
      }

      const currentSeq = ++cartMutationSeqRef.current;
      try {
        const res = await fetch(`${API_URL}/api/inventory/direct-sku`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
          body: JSON.stringify({
            skuCode: targetItem.CartonBarcode || targetItem.InventoryCode,
            deliveryPrice,
            qtyInBaseUnits: Boolean(targetItem.CartonBarcode),
            terminalCode: activeTerm,
            qty: targetQty,
            disc: targetDisc,
            overridePrice: enteredPrice,
            salesmanCode: salesMan || effectiveLocation,
            cashierId: cashierName || "",
            locationCode: effectiveLocation,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || "The item could not be added.");
        if (data && data.success && Array.isArray(data.cartItems)) {
          reconcileCartWithServer(
            data.cartItems,
            currentSeq,
            targetItem.InventoryCode,
          );
        }

        // Clear pending item and reset input bar
        setPendingZeroPriceItem(null);
        if (targetItem.isPriceChangeMode) {
          setBPriceChange(false);
        }
        setSkuCode("");
        setSkuDesc("");
        setFastQty(nextEntryQty(isRefundMode));
        setFastPrice("0.00");
        setFastDisc("0.00");
        skuInputRef.current?.focus();
      } catch (err: any) {
        showAlert(
          "Error",
          "Failed to add item with price: " + err.message,
          "error",
        );
      } finally {
        isCommittingPriceRef.current = false;
      }
    } else if (cart.length > 0) {
      // If an existing cart item is selected, update its price (Price Change)
      const targetIdx =
        selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1;
      const targetItem = cart[targetIdx];
      if (targetItem) {
        // JAVITH 11-12-2026,SuMu: Enforce MaxPriceChangeAllowed validation on inline fastPrice edit too.
        const origItemPrice = targetItem.price;
        if (
          origItemPrice > 0 &&
          maxPriceChangeAllowed < 100
        ) {
          const minAllowedPrice =
            Math.round(origItemPrice * (100 - maxPriceChangeAllowed)) / 100;
          if (enteredPrice < minAllowedPrice) {
            showAlert(
              "Price Change Limit Exceeded",
              `More Price Change cannot be allowed !!! ... Max Discount : ${maxPriceChangeAllowed.toFixed(2)}% (Min Price: $${minAllowedPrice.toFixed(2)})`,
              "warning",
            );
            isCommittingPriceRef.current = false;
            fastPriceInputRef.current?.focus();
            return;
          }
        }
        const activeTerm = (terminalCode || "").trim();
        const currentSeq = ++cartMutationSeqRef.current;
        // Immediate optimistic UI update (frmPos1.vb subAddtoGrid/subCalcTotal parity)
        // Persist to backend tblTempSales
        try {
          const res = await fetch(`${API_URL}/api/cart/temp-sales/update-price`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
            body: JSON.stringify({
              terminalCode: activeTerm,
              inventoryCode: targetItem.code,
              tempId: targetItem.id,
              newPrice: enteredPrice,
            }),
          });
          const result = await res.json();
          if (!res.ok || !result.success) throw new Error(result.message || "Price change was rejected.");
          reconcileCartWithServer(result.cartItems, currentSeq, targetItem.code);
        } catch (err: any) {
          showAlert("Price Change", err.message || "Price change failed.", "warning");
        }
      }
    }
  };

  // Updates quantity for the currently selected item in the cart if cart has items,
  // or sets the pre-entry quantity for the next scanned/tapped item.
  const handleFastQtyCommit = (
    newQtyStr: string,
    source: "submit" | "blur" = "submit",
  ) => {
    const now = Date.now();
    const trimmed = String(newQtyStr || "").trim();

    if (source === "blur") {
      if (suppressNextQtyBlurRef.current) {
        suppressNextQtyBlurRef.current = false;
        return;
      }
      if (!fastQtyDirtyRef.current && !pendingItemAddRef.current) {
        return;
      }
    }

    if (
      now - lastCommittedQtyRef.current.time < 250 &&
      (lastCommittedQtyRef.current.value === trimmed ||
        suppressNextQtyBlurRef.current)
    ) {
      return;
    }

    const parsed = parseFloat(String(newQtyStr || "").replace(/,/g, "."));
    if (isNaN(parsed) || parsed <= 0) {
      fastQtyDirtyRef.current = false;
      isManualFastQtyEnteredRef.current = false;
      // JAVITH 19-12-2026,SuMu: Keep the usual quantity reset and leave a pending weight blank.
      setFastQty(pendingItemAddRef.current?.needsWeight ? "" : "1");
      return;
    }

    lastCommittedQtyRef.current = { value: trimmed, time: now };

    if (source === "submit") {
      suppressNextQtyBlurRef.current = true;
      setTimeout(() => {
        suppressNextQtyBlurRef.current = false;
      }, 300);
    }

    // If there is a pending item waiting (Scale / Manual Mode), commit it now with the entered quantity
    const stagedPending = pendingItemAddRef.current || pendingItemAdd;
    if (stagedPending) {
      const p = stagedPending;
      const uomNorm = normalizeQtyByUom(parsed, p.touchItem?.UOM || "PCS");
      if (uomNorm.decimalRejected) {
        showAlert(
          "Invalid Quantity",
          "Decimal Quantity Not Allowed For This Item.",
          "warning",
        );
        fastQtyDirtyRef.current = false;
        isManualFastQtyEnteredRef.current = false;
        setFastQty("1");
        return;
      }
      pendingItemAddRef.current = null;
      setPendingItemAdd(null);
      fastQtyDirtyRef.current = false;
      isManualFastQtyEnteredRef.current = false;
      handleAddItem(p.touchItem, uomNorm.qty, p.price, p.desc, p.salesman);
      setSkuCode("");
      setSkuDesc("");
      setFastQty(nextEntryQty(isRefundMode));
      setFastPrice("0.00");
      skuInputRef.current?.focus();
      return;
    }

    // If no cart items exist yet, keep as pre-entry qty for the next tapped/scanned item
    if (cart.length === 0) {
      isManualFastQtyEnteredRef.current = true;
      fastQtyDirtyRef.current = false;
      setFastQty(String(parsed));
      return;
    }

    // If an item is currently selected in the cart, update its quantity immediately
    if (cart.length > 0) {
      const targetIdx =
        selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1;
      const targetItem = cart[targetIdx];
      if (targetItem) {
        const uomNorm = normalizeQtyByUom(parsed, targetItem.uom || "PCS");
        if (uomNorm.decimalRejected) {
          showAlert(
            "Invalid Quantity",
            "Decimal Quantity Not Allowed For This Item.",
            "warning",
          );
          fastQtyDirtyRef.current = false;
          isManualFastQtyEnteredRef.current = false;
          setFastQty("1");
          return;
        }
        const finalQty = uomNorm.qty;
        fastQtyDirtyRef.current = false;
        isManualFastQtyEnteredRef.current = false;
        setFastQty("1");

        void enqueueStockMutation("update-qty", {
          inventoryCode: targetItem.code,
          tempId: targetItem.id,
          exactQty: finalQty,
        }, targetItem.code);
      }
    }
  };

  // Updates discount percentage for the currently selected item in the cart or next item
  const handleFastDiscPercCommit = (newPercStr: string) => {
    const parsed = parseFloat(newPercStr);
    if (isNaN(parsed) || parsed < 0) {
      setFastDiscPerc("0");
      return;
    }

    setFastDiscPerc(String(parsed));

    if (cart.length > 0) {
      const targetIdx =
        selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1;
      const targetItem = cart[targetIdx];
      if (targetItem) {
        const gross = targetItem.qty * targetItem.price;
        const discAmt = parseFloat(((gross * parsed) / 100).toFixed(2));
        setFastDisc(discAmt.toFixed(2));

        setCart((prev) =>
          prev.map((c, i) => {
            if (i === targetIdx) {
              return {
                ...c,
                disc: discAmt,
                amount: parseFloat(Math.max(0, gross - discAmt).toFixed(2)),
              };
            }
            return c;
          }),
        );

        try {
          const activeTerm = (terminalCode || "").trim();
          fetch(`${API_URL}/api/cart/temp-sales/update-discount`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              terminalCode: activeTerm,
              inventoryCode: targetItem.code,
              discountPerc: parsed,
            }),
          }).catch(() => {});
        } catch {}
      }
    }
  };

  // Updates discount amount for the currently selected item in the cart or next item
  const handleFastDiscAmountCommit = (newAmtStr: string) => {
    const parsed = parseFloat(newAmtStr);
    if (isNaN(parsed) || parsed < 0) {
      setFastDisc("0.00");
      return;
    }

    setFastDisc(parsed.toFixed(2));

    if (cart.length > 0) {
      const targetIdx =
        selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1;
      const targetItem = cart[targetIdx];
      if (targetItem) {
        const gross = targetItem.qty * targetItem.price;
        const discAmt = Math.min(parsed, gross);
        const calculatedPerc =
          gross > 0 ? parseFloat(((discAmt / gross) * 100).toFixed(1)) : 0;
        setFastDiscPerc(String(calculatedPerc));

        setCart((prev) =>
          prev.map((c, i) => {
            if (i === targetIdx) {
              return {
                ...c,
                disc: discAmt,
                amount: parseFloat(Math.max(0, gross - discAmt).toFixed(2)),
              };
            }
            return c;
          }),
        );

        try {
          const activeTerm = (terminalCode || "").trim();
          fetch(`${API_URL}/api/cart/temp-sales/update-discount`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              terminalCode: activeTerm,
              inventoryCode: targetItem.code,
              discountAmount: discAmt,
            }),
          }).catch(() => {});
        } catch {}
      }
    }
  };

  // JAVITH 16-12-2026,SuMu: Sync global CSS/font scale whenever GridFontSize changes in System Configuration.
  useEffect(() => {
    setGlobalGridFontSize(getNum("GridFontSize", 17));
  }, [config]);

  // JAVITH 17-12-2026,SuMu: Pressing Esc clears the top input bar (SKU, Description, Qty, Price, Disc, pending item) and refocuses SKU Code.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPendingZeroPriceItem(null);
        setBPriceChange(false);
        setSkuCode("");
        setSkuDesc("");
        setFastQty(nextEntryQty(isRefundMode));
        setFastPrice("0.00");
        setFastDisc("0.00");
        setActiveItem({
          name: "READY TO SCAN / SELECT ITEM",
          qty: 0,
          price: 0.0,
          stock: 0,
        });
        setTimeout(() => skuInputRef.current?.focus(), 20);
      }
    };
    // Use capture phase (true) so child TextInputs cannot swallow Escape via stopPropagation
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Adjust active item quantity with (+) or (-) buttons
  // Supports instantaneous UI feedback and rapid repetitive clicks without desync
  const handleQtyChange = (delta: number, skipQtyOneConfirm = false) => {
    if (delta > 0 && licenseExpired) {
      setShowLicenseModal(true);
      return;
    }
    if (cart.length === 0) return;
    const targetIdx =
      selectedCartIndex >= 0 && selectedCartIndex < cart.length
        ? selectedCartIndex
        : cart.length - 1;

    const targetItem = cart[targetIdx];
    if (!targetItem) return;

    // JAVITH 23-12-2026,SuMu: frmPos1.vb BtnPlus_Click / BtnDeduct_Click reject before any delete prompt. BCRS DEPOSIT rows cannot be modified directly via +/-
    if (
      targetItem.itemType === "BCRS" ||
      (targetItem.description || "").trim().toUpperCase() === "BCRS DEPOSIT"
    ) {
      showAlert(
        "Action Not Allowed",
        "Quantity of BCRS DEPOSIT follows its linked beverage item.",
        "warning",
      );
      return;
    }

    // JAVITH 16-12-2026,SuMu: When Minus (-) is clicked on Qty === 1, confirm before removing and logging via exactQty: 0.
    if (delta < 0 && targetItem.qty === 1 && !skipQtyOneConfirm) {
      showConfirm(
        "Confirm Item Deletion",
        "Are you sure you want to delete this item?",
        () => {
          handleQtyChange(delta, true);
        },
        undefined,
        "Yes, Delete",
        "Cancel",
      );
      return;
    }

    // Keep decreases and explicit quantities separate so removal still requires confirmation.
    void enqueueStockMutation("update-qty", {
      inventoryCode: targetItem.code,
      tempId: targetItem.id,
      delta,
    }, targetItem.code, delta === 1 && targetItem.qty > 0 && targetItem.itemType === "NORMAL" && targetItem.uom?.toUpperCase() !== "KG"
      ? { code: targetItem.code, description: targetItem.description, price: targetItem.price, uom: targetItem.uom || "PCS", targetId: targetItem.id }
      : undefined);
  };

  // Repeat Last Item / Duplicate Item (Exact VB.NET Ctrl + X / subRepeatItem workflow)
  const handleRepeatLastItem = () => {
    if (cart.length === 0) {
      showAlert(
        "Cart Empty",
        "No item available to repeat. Please scan an item first.",
        "info",
      );
      return;
    }
    const targetIdx =
      selectedCartIndex >= 0 && selectedCartIndex < cart.length
        ? selectedCartIndex
        : cart.length - 1;
    const targetItem = cart[targetIdx];
    if (!targetItem) return;

    // In VB.NET subRepeatItem():
    // txtQty.Text = Trim(fnGetText(dgvSales, dgvSales.CurrentRow.Index, CQty.Index))
    // txtInventoryCode_Leave(...) -> adds targetItem.qty to existing line (doubling it)
    const repeatQty = Number(targetItem.qty) || 1;
    handleQtyChange(repeatQty);
  };

  // Delete selected item from cart - Exact VB.NET subVoidItem() workflow
  const handleDeleteItem = () => {
    if (stockQueue.pending()) return;
    if (cart.length === 0) {
      showAlert(
        "Cart Empty",
        "No item available to delete in the cart.",
        "info",
      );
      return;
    }
    if (isDeleting) return;

    const targetIdx =
      selectedCartIndex >= 0 ? selectedCartIndex : cart.length - 1;
    const targetItem = cart[targetIdx];
    if (!targetItem) return;

    // Rule 1: Do not allow deletion of BCRS DEPOSIT
    const codeUpper = (targetItem.code || "").toUpperCase();
    if (codeUpper === "BCRS DEPOSIT" || codeUpper.includes("BCRS")) {
      showAlert(
        "Action Not Allowed",
        "Deletion of BCRS DEPOSIT is not permitted.",
        "warning",
      );
      return;
    }

    // Rule 2: Show confirmation dialog before deleting
    showConfirm(
      "Confirm Item Deletion",
      `Are you sure you want to delete item [ ${targetItem.description} ]?`,
      async () => {
        setIsDeleting(true);
        try {
          const activeTerm = (terminalCode || "").trim();
          // JAVITH 02-12-2026,SuMu: Kept active cashier session value; removed hardcoded "UPS" fallback for multi-shop safety.
          const activeCashier = (cashierName || "").trim();

          const res = await fetch(`${API_URL}/api/cart/temp-sales/item`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              terminalCode: activeTerm,
              inventoryCode: targetItem.code,
              tempId: targetItem.id,
              cashierId: activeCashier,
            }),
          });

          const data = await res.json();
          if (res.ok && data.success) {
            const remainingCart: CartItem[] = Array.isArray(data.cartItems)
              ? data.cartItems
              : cart.filter((_, i) => i !== targetIdx);
            setCart(remainingCart);
            if (data.billingConfig) {
              setBillingConfig(data.billingConfig);
            }
            setSelectedCartIndex(
              remainingCart.length > 0
                ? Math.min(targetIdx, remainingCart.length - 1)
                : -1,
            );

            // If no items remain, reset active item display & clear bill discount
            if (remainingCart.length === 0) {
              setBillDiscountAmount(0);
              setBillDiscountPerc(0);
              setBillDiscountRemarks("");
              setBillDiscountReasonCode("");
              setActiveItem({
                name: "READY TO SCAN / SELECT ITEM",
                qty: 0,
                price: 0.0,
                stock: 0,
              });
            } else {
              const activeIdx = Math.min(targetIdx, remainingCart.length - 1);
              const activeIt = remainingCart[activeIdx];
              setActiveItem({
                name: activeIt.description,
                qty: activeIt.qty,
                price: activeIt.price,
                stock: 0,
              });
            }
          } else {
            showAlert(
              "Delete Failed",
              data.message || "Failed to delete item",
              "error",
            );
          }
        } catch (err: any) {
          showAlert(
            "Delete Error",
            err.message || "Network error while deleting item",
            "error",
          );
        } finally {
          setIsDeleting(false);
        }
      },
      undefined,
      "Yes, Delete",
      "Cancel",
    );
  };

  // ---------------------------------------------------------------------------
  // F2 CLEAR SCREEN WORKFLOW (Calls sp_SalesHeaderClear & sp_SalesDetailClear via /api/pos/clear)
  // ---------------------------------------------------------------------------

  // Screen Reset Process - Mirrors subClearHeader() & subClearDetail()
  const resetPosScreenState = () => {
    // Keep the existing screen reset and discard any pending manager refund approval.
    refundApprovalRef.current = undefined;
    setCart([]);
    setDeliveryPrice(false);
    setSelectedCartIndex(-1);
    setNumpadValue("");
    setTenderAmount("0.00");
    setActiveItem({
      name: "READY TO SCAN / SELECT ITEM",
      qty: 0,
      price: 0.0,
      stock: 0,
    });
    setSkuCode("");
    setSkuDesc("");
    setIsExchangeMode(false);
    setIsRefundMode(false);
    setPendingZeroPriceItem(null);
    setPendingItemAdd(null);
    setBPriceChange(false);
    setCurrentCustomer(null);
    setActiveMember(null);
    setActiveDeposit(null);
    setShowMemberDetailsPanel(false);
    setFastQty("1");
    setFastPrice("0.00");
    setFastDisc("0.00");
    setBillDiscountAmount(0);
    setBillDiscountPerc(0);
    setBillDiscountRemarks("");
    setBillDiscountReasonCode("");
    setSelectedPayMode("CASH");
    skuInputRef.current?.focus();
  };

  // Backend Clear Execution with SQL Transaction & sp_SalesHeaderClear
  const executeClearBackend = async (
    adminId?: string,
    onCleared?: () => Promise<void> | void,
  ) => {
    if (isClearing) return;
    setIsClearing(true);

    try {
      const activeTerm = (terminalCode || "").trim();
      // JAVITH 04-12-2026,SuMu: Ensure Second Display & Pole Display reset to IDLE on F2 Clear
      displayCompletionLockUntilRef.current = 0;
      if (activeTerm) {
        fetch(`${API_URL}/api/display/clear`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            terminalCode: activeTerm,
            poleConfig: poleDisplayConfig,
          }),
        }).catch(() => {});
      }
      const activeCashier = (cashierName || "").trim();

      const response = await fetch(`${API_URL}/api/pos/clear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cart,
          terminalCode: activeTerm,
          cashierId: activeCashier,
          adminId: adminId || activeCashier,
        }),
      });

      const textResp = await response.text();
      console.log("[CLEAR RESPONSE]", response.status, textResp);
      let data: any = null;
      try {
        data = JSON.parse(textResp);
      } catch {}

      if (response.ok && data && data.success) {
        // JAVITH 11-12-2026,SuMu: Honor ALLOWCLEAR&DELETEPRINT ParamMaster flag — print void/clear slip when enabled.
        if (
          paramMasterFlags.allowClearDeletePrint &&
          cart.length > 0 &&
          isPrintOn
        ) {
          fetch(`${API_URL}/api/print/receipt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              billNo: "CLEAR-SLIP",
              cashier: cashierName || "CASHIER",
              terminalCode: (terminalCode || "").trim(),
              items: cart,
              grandTotal,
              isVoid: true,
            }),
          }).catch(() => {});
        }
        // Reset frontend screen ONLY after backend transaction commits
        resetPosScreenState();
        setLastCompletedTender(null);
        if (pendingLogoutRef.current || pendingLogoutAfterAction) {
          pendingLogoutRef.current = false;
          setPendingLogoutAfterAction(false);
          const shouldCloseApp = pendingCloseAppRef.current;
          pendingCloseAppRef.current = false;
          if (onLogout) {
            onLogout({
              message:
                "Cart items cleared and cashier signed out successfully.",
              type: "success",
            });
          }
          if (shouldCloseApp) {
            window.electronPOS?.confirmAppClose?.();
          }
          return;
        }
        if (onCleared) {
          await onCleared();
        } else {
          showAlert("Success", "Item(s) Cleared", "success");
        }
      } else {
        pendingLogoutRef.current = false;
        pendingCloseAppRef.current = false;
        setPendingLogoutAfterAction(false);
        const detailedMessage =
          data?.message ||
          (textResp && textResp.length > 0 && textResp.length < 500
            ? textResp
            : null) ||
          `HTTP ${response.status}: Failed to execute clear transaction`;
        showAlert("Clear Failed", detailedMessage, "error");
      }
    } catch (err: any) {
      pendingLogoutRef.current = false;
      pendingCloseAppRef.current = false;
      setPendingLogoutAfterAction(false);
      showAlert(
        "Clear Error",
        err.message || "Network error during Clear process",
        "error",
      );
    } finally {
      setIsClearing(false);
    }
  };

  // Submit handler for Clear Admin Authorization Modal
  const handleClearAdminAuthSubmit = async (
    adminUser: string,
    adminPass: string,
  ): Promise<boolean> => {
    try {
      const res = await fetch(`${API_URL}/api/pos/clear/verify-admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: adminUser, password: adminPass }),
      });
      const data = await res.json();
      if (res.ok && data.authorized) {
        setShowClearAdminModal(false);
        // JAVITH 22-12-2026,SuMu: Settlement Yes already confirmed clearing. Keep F2 confirmation separate.
        if (settlementClearPending.current) {
          settlementClearPending.current = false;
          await executeClearBackend(data.adminUser, openAfterClear);
        } else {
          showConfirm(
            "Confirmation",
            "Do you want to clear the data?",
            () => executeClearBackend(data.adminUser),
            undefined,
            "Yes, Clear",
            "No",
          );
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  // F2 Clear Click Handler - Step-by-step VB.NET permission & confirmation flow
  // JAVITH 22-12-2026,SuMu: Both entry points use F2 permissions, clear audit, slip and reset.
  const openAfterClear = () => setShowSettlementModal(true);
  const handleClearCart = () => requestCartClear(false);
  const requestCartClear = async (forSettlement: boolean) => {
    if (stockQueue.pending()) return;
    if (isClearing) return;

    // If cart is already empty, reset screen inputs and clean terminal temp tables
    if (cart.length === 0) {
      if (forSettlement) openAfterClear();
      else await executeClearBackend();
      return;
    }

    try {
      const activeCashier = (cashierName || "").trim();
      const permRes = await fetch(
        `${API_URL}/api/pos/clear/check-permission?cashierId=${encodeURIComponent(activeCashier)}`,
      );
      const permData = await permRes.json();

      if (!permRes.ok || !permData.success || typeof permData.requiresAdminAuth !== "boolean") {
        showAlert("Clear Failed", permData.message || "Could not verify clear permission.", "error");
        return;
      }
      if (permRes.ok && permData.requiresAdminAuth) {
        settlementClearPending.current = forSettlement;
        setShowClearAdminModal(true);
        return;
      }

      if (forSettlement) {
        await executeClearBackend(undefined, openAfterClear);
        return;
      }
      // Cashier is permitted (or Admin): Prompt confirmation dialog
      showConfirm(
        "Confirmation",
        "Do you want to clear the data?",
        () => executeClearBackend(),
        undefined,
        "Yes, Clear",
        "No",
      );
    } catch (err) {
      // JAVITH 23-12-2026,SuMu: frmPos1.vb fncGetCashierPermission fails closed for F2 and settlement.
      showAlert("Clear Failed", "Could not verify clear permission.", "error");
    }
  };

  // JAVITH 22-12-2026,SuMu: Keep the same confirmation for the menu and PageDown.
  // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Settlement_Click (8412-8434).
  // Verify uploads and PgDn before offering to clear anything. Keep the existing F2 flow.
  const settlementChecking = useRef(false);
  const requestSettlement = async () => {
    if (settlementChecking.current || stockQueue.pending() || isClearing || showClearAdminModal || showSettlementModal) return;
    settlementChecking.current = true;
    try {
      if (isEnabled("POSWITHSTANDALONE")) {
        const status = await fetch(API_URL + "/api/offline/status");
        const data = await status.json();
        if (!status.ok || !data.success || !data.configured || !data.connected || !Number.isInteger(data.pendingCount)) {
          showAlert("Settlement unavailable", "Could not check standalone transactions.", "warning");
          return;
        }
        if (data.pendingCount > 0) {
          showAlert("Upload required", "Upload all standalone transactions before settlement.", "warning");
          return;
        }
      }
      const res = await fetch(API_URL + "/api/price-change/check-permission?functionCode=PgDn&cashierId=" +
        encodeURIComponent((cashierName || "").trim()));
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error("Permission unavailable");
      if (data.allowed !== true) {
        setAdminAuthContext("SETTLEMENT");
        setShowAdminAuthModal(true);
        return;
      }
      keyboardActionsRef.current.continueSettlement();
    } catch {
      showAlert("Settlement unavailable", "Could not verify settlement permission.", "warning");
    } finally {
      settlementChecking.current = false;
    }
  };

  const continueSettlement = () => {
    if (stockQueue.pending() || isClearing || showClearAdminModal || showSettlementModal) return;
    if (!cart.length) return openAfterClear();
    showConfirm(
      "Confirm Settlement",
      "Cart items are available. Do you want to clear the cart and proceed with settlement?",
      () => requestCartClear(true),
      undefined,
      "Yes",
      "No",
    );
  };

  // Hold current bill (F6 Hold) - Enforces HOLDBILL and AllowHoldOnlyTwobills settings
  // ---------------------------------------------------------------------------
  // F6 HOLD & F7 RELEASE WORKFLOW
  // ---------------------------------------------------------------------------

  // Fetch active hold bills list from database (Respects showAll / current terminal)
  const fetchHoldList = async (showAll?: boolean) => {
    const isAll = typeof showAll === "boolean" ? showAll : showAllCounters;
    setLoadingHoldList(true);
    try {
      const activeTerm = (terminalCode || "").trim();
      const url =
        isAll || !activeTerm
          ? `${API_URL}/api/hold/list`
          : `${API_URL}/api/hold/list?terminalCode=${encodeURIComponent(activeTerm)}`;
      const res = await fetch(url);
      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.holds)) {
        setHoldList(data.holds);
      } else {
        setHoldList([]);
      }
    } catch (e) {
      console.warn("Failed to fetch hold list:", e);
      setHoldList([]);
    } finally {
      setLoadingHoldList(false);
    }
  };

  // Execute actual database hold transaction
  const executeSaveHold = async (customHoldNo?: number) => {
    try {
      const activeTerm = (terminalCode || "").trim();
      const activeUser = (cashierName || "").trim();

      const res = await fetch(`${API_URL}/api/hold/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
        body: JSON.stringify({
          holdNo: customHoldNo,
          billDiscount: billDiscountAmount,
          items: cart,
          terminalCode: activeTerm,
          cashierId: activeUser,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        // JAVITH 11-12-2026,SuMu: Honor POSHoldPrint appConfig setting — print hold slip if enabled.
        if (isEnabled("POSHoldPrint") && isPrintOn) {
          fetch(`${API_URL}/api/print/receipt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              billNo: `HOLD-${data.holdNo}`,
              cashier: activeUser || "CASHIER",
              terminalCode: activeTerm,
              items: cart,
              grandTotal,
              isHold: true,
            }),
          }).catch(() => {});
        }
        // Reset frontend screen (backend tblTempSales already parked to hold tables)
        resetPosScreenState();
        setLastCompletedTender(null);
        fetchHoldList();
        if (pendingLogoutRef.current || pendingLogoutAfterAction) {
          pendingLogoutRef.current = false;
          setPendingLogoutAfterAction(false);
          const shouldCloseApp = pendingCloseAppRef.current;
          pendingCloseAppRef.current = false;
          if (onLogout) {
            onLogout({
              message: `Bill saved under Hold #${data.holdNo} and cashier signed out successfully.`,
              type: "success",
            });
          }
          if (shouldCloseApp) {
            window.electronPOS?.confirmAppClose?.();
          }
          return;
        }
        const msg = `Bill successfully held under Hold No #${data.holdNo}`;
        showAlert("Success", msg, "success");
      } else {
        pendingLogoutRef.current = false;
        pendingCloseAppRef.current = false;
        setPendingLogoutAfterAction(false);
        const errMsg = data.message || "Failed to hold bill";
        showAlert("Hold Failed", errMsg, "warning");
      }
    } catch (err: any) {
      pendingLogoutRef.current = false;
      pendingCloseAppRef.current = false;
      setPendingLogoutAfterAction(false);
      const errMsg = err.message || "Network error while saving hold";
      showAlert("Error", errMsg, "error");
    }
  };

  // F6 HOLD Button handler
  const handleHoldBill = async () => {
    if (stockQueue.pending()) return;
    // Condition 1: Check if HOLDBILL is enabled (App.config HOLDBILL = 0 disables parking)
    if (!isEnabled("HOLDBILL")) {
      showAlert(
        "Feature Disabled",
        "Hold Bill functionality is disabled in System Configuration (HOLDBILL = 0).",
        "warning",
      );
      return;
    }

    if (cart.length === 0) {
      showAlert(
        "Cart is Empty",
        "No item in cart. Please scan or add items before holding a bill.",
        "warning",
      );
      return;
    }

    // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Hold_Click skips AM and respects ManualHold after approval too.
    if (isAMCompany) {
      showAlert("Hold unavailable", "Hold is disabled for this company.", "warning");
      return;
    }
    if (await checkHoldAccess("HOLD")) await startHold();
  };

  const checkHoldAccess = async (action: "HOLD" | "RELEASE") => {
    try {
      const code = action === "HOLD" ? "F6" : "F7";
      const response = await fetch(API_URL + "/api/hold/check-permission?cashierId=" +
        encodeURIComponent((cashierName || "").trim()) + "&functionCode=" + code);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error("Permission unavailable");
      if (result.allowed === true) return true;
      setAdminAuthContext(action);
      setShowAdminAuthModal(true);
    } catch {
      showAlert("Authorization unavailable", "Could not check cashier permission. Please retry.", "warning");
    }
    return false;
  };

  const startHold = async () => {
    if (stockQueue.pending() || !cart.length) return;
    // Condition 3: Check Manual Hold setting (App.config ManualHold = 1)
    if (isEnabled("ManualHold")) {
      try {
        const numRes = await fetch(`${API_URL}/api/hold/next-number`);
        const numData = await numRes.json();
        setSuggestedHoldNo(numData.nextHoldNo || 1);
      } catch {
        setSuggestedHoldNo(1);
      }
      setShowManualHoldModal(true);
      return;
    }

    // Standard Auto-Hold
    await executeSaveHold();
  };

  // Admin authorization submission
  const handleAdminAuthSubmit = async (
    user: string,
    pass: string,
  ): Promise<boolean> => {
    try {
      if (adminAuthContext === "PRICE_CHANGE" || adminAuthContext === "SETTLEMENT" || adminAuthContext === "EXCHANGE") {
        const res = await fetch(`${API_URL}/api/price-change/verify-admin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: user, password: pass }),
        });
        const data = await res.json();
        if (res.ok && data.authorized) {
          if (adminAuthContext === "SETTLEMENT") keyboardActionsRef.current.continueSettlement();
          else if (adminAuthContext === "EXCHANGE") activateExchange();
          else subPriceChange();
          return true;
        }
        return false;
      }

      if (adminAuthContext === "AUTO_MODE") {
        const res = await fetch(`${API_URL}/api/price-change/verify-admin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: user, password: pass }),
        });
        const data = await res.json();
        if (res.ok && data.authorized) {
          subAutoManual();
          return true;
        }
        return false;
      }

      if (adminAuthContext === "CASH_DRAWER") {
        const res = await fetch(`${API_URL}/api/price-change/verify-admin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: user, password: pass }),
        });
        const data = await res.json();
        if (res.ok && data.authorized) {
          executeCashDrawerKick(user);
          return true;
        }
        return false;
      }

      // JAVITH 19-12-2026,SuMu: Reuse the existing manager dialog for refund entry or payout approval.
      if (adminAuthContext === "REFUND" || adminAuthContext === "REFUND_CHECKOUT") {
        const authorizeCashRefund = Boolean(cashierSessionToken);
        const res = await fetch(`${API_URL}/api/price-change/verify-admin`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(cashierSessionToken ? { Authorization: `Bearer ${cashierSessionToken}` } : {}),
          },
          body: JSON.stringify({ username: user, password: pass, authorizeCashRefund }),
        });
        const data = await res.json();
        if (res.ok && data.authorized) {
          refundApprovalRef.current = data.refundApproval;
          if (adminAuthContext === "REFUND_CHECKOUT") {
            confirmCashRefund();
          } else {
            subRefund();
          }
          return true;
        }
        if (data.message && res.status === 401 && !data.authorized) {
          showAlert("Cash Refund", data.message, "warning");
        }
        return false;
      }

      // JAVITH 23-12-2026,SuMu: Resume the requested action after manager approval.
      const res = await fetch(`${API_URL}/api/hold/verify-admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: user, password: pass }),
      });
      const data = await res.json();
      if (res.ok && data.authorized) {
        if (adminAuthContext === "RELEASE") openReleaseList();
        else await startHold();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  // F7 RELEASE Button handler (Opens Hold List modal to select & release)
  // JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Release_Click checks the cart before F7 authorization.
  const handleReleaseBill = async () => {
    if (stockQueue.pending()) return;
    if (cart.length > 0) {
      showAlert("Cart Not Empty", "Please clear the cart before releasing the bill.", "warning");
      return;
    }
    if (await checkHoldAccess("RELEASE")) openReleaseList();
  };

  const openReleaseList = () => {
    if (stockQueue.pending()) return;
    // JAVITH 10-12-2026,SuMu: Block Release when cart has items and show alert per user request.
    if (cart.length > 0) {
      showAlert(
        "Cart Not Empty",
        "Please clear the cart before releasing the bill.",
        "warning",
      );
      return;
    }
    fetchHoldList(showAllCounters);
    setShowHoldListModal(true);
  };

  // JAVITH 23-12-2026,SuMu: Keep F2 separate. Never clear a cart that changed during selection.
  const handleSelectReleaseHold = async (holdNo: number) => {
    if (stockQueue.pending() || cart.length > 0) {
      setShowHoldListModal(false);
      showAlert("Cart Not Empty", "Please clear the cart before releasing the bill.", "warning");
      return;
    }
    await executeReleaseHold(holdNo);
  };

  const executeReleaseHold = async (holdNo: number) => {
    try {
      const activeTerm = (terminalCode || "").trim();
      const res = await fetch(`${API_URL}/api/hold/${holdNo}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // JAVITH 23-12-2026,SuMu: Keep F7 scoped to the current cashier and terminal.
        body: JSON.stringify({ terminalCode: activeTerm, cashierId: cashierName }),
      });

      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.items)) {
        const restoredItems = data.items;
        setSelectedCartIndex(restoredItems.length - 1);
        // JAVITH 23-12-2026,SuMu: subReleaseSalesHeader restores bill discount separately from item savings.
        setCart(restoredItems);
        setBillDiscountAmount(Number(data.billDiscount || 0));
        setBillDiscountPerc(Number(data.header?.NetDiscountPerc || 0));
        shouldAutoScrollRef.current = true;
        if (data.items.length > 0) {
          const last = data.items[data.items.length - 1];
          setActiveItem({
            name: last.description,
            qty: last.qty,
            price: last.price,
            stock: 0,
          });
        }
        fetchHoldList();
        showAlert(
          "Hold Released",
          `Hold #${holdNo} has been restored into the active cart.`,
          "success",
        );
      } else {
        const errMsg = data.message || "Failed to release hold bill";
        showAlert("Release Failed", errMsg, "warning");
      }
    } catch (err: any) {
      const errMsg = err.message || "Network error while releasing hold";
      showAlert("Error", errMsg, "error");
    }
  };

  // Delete specific Hold record
  const handleDeleteHold = async (holdNo: number) => {
    showConfirm(
      "Discard Hold Bill",
      `Are you sure you want to delete and permanently discard Hold #${holdNo}?`,
      async () => {
        try {
          const res = await fetch(`${API_URL}/api/hold/${holdNo}`, {
            method: "DELETE",
          });
          const data = await res.json();
          if (res.ok && data.success) {
            fetchHoldList();
            showAlert("Deleted", `Hold #${holdNo} has been removed.`, "info");
          } else {
            showAlert(
              "Delete Failed",
              data.message || "Could not delete hold bill",
              "error",
            );
          }
        } catch (e: any) {
          showAlert("Error", e.message || "Network error", "error");
        }
      },
      undefined,
      "Delete Bill",
      "Keep Bill",
    );
  };

  // SKU Bar Enter Key submission
  // ---------------------------------------------------------------------------
  // DESCRIPTION SEARCH DEBOUNCE (Live lookup across tblInventory)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isTypingDescRef.current || !skuDesc || skuDesc.trim().length < 2) {
      setDescSearchResults([]);
      setShowDescDropdown(false);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        setIsSearchingDesc(true);
        const res = await fetch(
          `${API_URL}/api/inventory/search-desc?q=${encodeURIComponent(skuDesc.trim())}&limit=12`,
        );
        const data = await res.json();
        if (data.success && Array.isArray(data.items)) {
          setDescSearchResults(data.items);
          setShowDescDropdown(data.items.length > 0);
        } else {
          setDescSearchResults([]);
          setShowDescDropdown(false);
        }
      } catch {
        setDescSearchResults([]);
        setShowDescDropdown(false);
      } finally {
        setIsSearchingDesc(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [skuDesc]);

  // PRICE CHECK QUERY DEBOUNCE & BACKEND LOOKUP
  useEffect(() => {
    if (!showPriceCheckModal) return;
    const q = priceCheckQuery.trim();
    if (!q) {
      setPriceCheckResult(null);
      setIsSearchingPriceCheck(false);
      return;
    }

    // First check local category items
    const localMatch = items.find(
      (it) =>
        it.InventoryCode.toLowerCase() === q.toLowerCase() ||
        it.Description.toLowerCase().includes(q.toLowerCase()),
    );
    if (localMatch) {
      setPriceCheckResult({
        InventoryCode: localMatch.InventoryCode,
        Description: localMatch.Description,
        SellingPrice: localMatch.SellingPrice,
        RetailPrice: localMatch.RetailPrice,
        UOM: localMatch.UOM,
        GroupCode: localMatch.GroupCode,
        QOH: undefined,
      });
    }

    // Query server backend for live master inventory match (by barcode/sku or description)
    const timer = setTimeout(async () => {
      try {
        setIsSearchingPriceCheck(true);
        // Attempt 1: Direct item lookup by barcode / SKU code
        const lookupRes = await fetch(`${API_URL}/api/inventory/lookup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rawCode: q,
            locationCode: effectiveLocation,
            terminalCode: (terminalCode || "").trim(),
          }),
        });
        const lookupData = await lookupRes.json();
        if (lookupRes.ok && lookupData.success && lookupData.item) {
          setPriceCheckResult({
            ...lookupData.item,
            ...(lookupData.promotion || {}),
            InventoryCode: lookupData.item.InventoryCode,
            Description: lookupData.item.Description,
            SellingPrice:
              lookupData.item.SellingPrice ?? lookupData.item.Price ?? 0,
            RetailPrice: lookupData.item.RetailPrice,
            UOM: lookupData.item.UOM,
            GroupCode: lookupData.item.DepartmentCode,
            QOH: lookupData.item.QOH,
          });
          return;
        }

        // Attempt 2: Search by description
        const searchRes = await fetch(
          `${API_URL}/api/inventory/search-desc?q=${encodeURIComponent(q)}&limit=1`,
        );
        const searchData = await searchRes.json();
        if (
          searchRes.ok &&
          searchData.success &&
          Array.isArray(searchData.items) &&
          searchData.items.length > 0
        ) {
          const first = searchData.items[0];
          setPriceCheckResult({
            InventoryCode: first.InventoryCode,
            Description: first.Description,
            SellingPrice: Number(first.SellingPrice) || 0,
            RetailPrice: Number(first.RetailPrice) || 0,
            UOM: first.UOM,
            GroupCode: first.DepartmentCode,
            QOH: first.Stock ?? first.QOH,
          });
          return;
        }

        if (!localMatch) {
          setPriceCheckResult(null);
        }
      } catch {
        if (!localMatch) setPriceCheckResult(null);
      } finally {
        setIsSearchingPriceCheck(false);
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [
    priceCheckQuery,
    showPriceCheckModal,
    items,
    effectiveLocation,
    terminalCode,
  ]);

  // ---------------------------------------------------------------------------
  // MEMBER DETAILS & SELECTION WORKFLOW
  // Calls Sp_POS_GetMember via GET /api/members/details/:code
  // ---------------------------------------------------------------------------
  const subGetMemberDetail = async (code: string) => {
    const trimmedCode = (code || "").trim();
    if (!trimmedCode) return false;

    try {
      const res = await fetch(
        `${API_URL}/api/members/details/${encodeURIComponent(trimmedCode)}`,
      );
      const data = await res.json();

      if (res.ok && data.success && data.member) {
        const m = data.member;
        const totalSalesVal = Number(m.totalSales) || 0;
        const totalRPoint = Number(m.totalRewardPoint) || 0;
        const totalUPoint = Number(m.totalUsagePoint) || 0;
        const balPoints =
          m.availableRewardPoints !== undefined
            ? Number(m.availableRewardPoints)
            : totalRPoint - totalUPoint;

        const resolvedMember = {
          memberCode: m.memberCode,
          nricNo: m.nricNo || "",
          memberName: m.memberName || "",
          memberType: m.memberType || "",
          dateOfJoin: m.joinDate
            ? new Date(m.joinDate).toLocaleDateString("en-GB")
            : "",
          totalSpent: totalSalesVal,
          availableRewardPoints: balPoints,
          remarks: m.remarks || "",
        };

        setActiveMember(resolvedMember);
        setShowMemberDetailsPanel(true);
        setCurrentCustomer({
          CustomerCode: m.memberCode,
          CustomerName: m.memberName,
          CreditLimit: 0,
        });

        // Trigger member price/discount check across existing cart items (subMemberPriceDiscount)
        if (cart.length > 0 && m.memberType) {
          try {
            // Apply member discounts / special prices if configured
            fetch(
              `${API_URL}/api/members/discount-by-brand?memberType=${encodeURIComponent(m.memberType)}`,
            ).catch(() => {});
          } catch {}
        }
        return true;
      } else {
        // VB.NET parity: Member not found. Do you create member now?
        showConfirm(
          "Member Not Found",
          `Member '${trimmedCode}' was not found in the database. Would you like to create this member now?`,
          () => {
            setMemberModalInitialCode(trimmedCode);
            setMemberModalInitialPanel(0);
            setShowMemberManagementModal(true);
          },
          () => {
            skuInputRef.current?.focus();
          },
          "Create Member",
          "Cancel",
        );
        return false;
      }
    } catch (err: any) {
      console.warn("subGetMemberDetail error:", err);
      showAlert(
        "Member Lookup Error",
        err.message || "Failed to retrieve member details.",
        "error",
      );
      return false;
    }
  };

  // ---------------------------------------------------------------------------
  // COMPLETE VB.NET POS ITEM LOOKUP & PROCESSING PIPELINE (txtInventoryCode_Leave)
  // ---------------------------------------------------------------------------
  const processItemLookup = async (
    codeToLookup: string,
    forcedSalesman?: string,
  ) => {
    if (licenseExpired) {
      setShowLicenseModal(true);
      return;
    }

    const rawInput = (codeToLookup || "").trim();
    if (!rawInput) return;

    try {
      // 1. Calculate current cart quantity for negative stock calculation
      const currentCartItems = cart.map((c) => ({
        InventoryCode: c.code,
        Qty: c.qty,
      }));

      // 2. Call unified backend /api/inventory/lookup
      const res = await fetch(`${API_URL}/api/inventory/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawCode: rawInput,
          deliveryPrice,
          rawInput: rawInput,
          currentQty: fastQty,
          readScale: !isManualFastQtyEnteredRef.current && Math.abs(parseFloat(fastQty) || 1) === 1,
          currentCartItems: currentCartItems,
          locationCode: effectiveLocation,
          salesmanCode: forcedSalesman || salesMan || effectiveLocation,
          cashierId: cashierName || "",
          terminalCode: (terminalCode || "").trim(),
          allowWeighingScale: true,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        // JAVITH 24-12-2026,SuMu: Kept exact SKU/Barcode/Carton/Scale priority; if not found and input contains letters (e.g. 'BEER'), fall back to existing description search modal without auto-adding.
        if (/[a-zA-Z]/.test(skuCode.trim())) {
          setShowSearchModal(true);
          return;
        }
        showAlert(
          "Invalid Item",
          data.message || "Item not found in inventory.",
          "error",
        );
        setSkuCode("");
        return;
      }

      // If salesman resolved, update top salesman indicator directly without popup
      if (data.salesman) {
        setSalesMan(data.salesman);
      }

      // JAVITH 19-12-2026,SuMu: Keep lookup validation and stage missing weight before any price or cart action.
      if (data.requiresWeightInput && data.item) {
        setShowDescDropdown(false);
        stageScannedWeight(data, data.salesman || forcedSalesman || salesMan || effectiveLocation);
        return;
      }

      // Check if item has 0 price (requires price prompt)
      if (data.requiresPricePrompt && data.item) {
        const itemPrice = Number(data.item.RetailPrice ?? data.item.Price ?? 0);
        const itemQty = Number(data.item.Qty ?? fastQty) || 1;
        setSkuCode(data.item.InventoryCode);
        setSkuDesc(data.item.Description);
        setPendingZeroPriceItem(data.item);
        setActiveItem({
          name: data.item.Description,
          qty: itemQty,
          price: itemPrice,
          stock: data.item.Stock || 0,
        });
        setFastQty(String(itemQty));
        setFastPrice(itemPrice > 0 ? itemPrice.toFixed(2) : "");
        showAlert(
          "Amount Required",
          data.message || "Please enter the price",
          "warning",
          () => {
            focusAmountField();
          },
        );
        focusAmountField();
        return;
      }

      // Exact VB.NET Parity: If Manual Mode is ON (isAutoMode === false)
      // Stage the scanned item on the item bar and immediately focus the Quantity input box
      if (!isAutoMode && data.item) {
        const itemData = data.item;
        const finalPrice =
          data.price !== undefined && !isNaN(Number(data.price))
            ? Number(data.price)
            : Number(itemData.SellingPrice || itemData.RetailPrice || 0);

        setSkuCode(itemData.InventoryCode);
        setSkuDesc(itemData.Description);
        setFastPrice(finalPrice.toFixed(2));
        setFastQty(String(Number(data.quantity || fastQty) || 1));
        setActiveItem({
          name: itemData.Description,
          qty: Number(data.quantity || fastQty) || 1,
          price: finalPrice,
          stock: data.stock !== null ? Number(data.stock) : 0,
        });

        // Set pending item for confirmation
        setPendingItemAdd({
          touchItem: {
            GroupCode: itemData.GroupCode || "GENERAL",
            InventoryCode: itemData.InventoryCode,
            SortOrder: 0,
            Description: itemData.Description,
            SellingPrice: finalPrice,
            RetailPrice: Number(itemData.RetailPrice) || finalPrice,
            UOM: itemData.UOM || "PCS",
          },
          price: finalPrice,
          desc: itemData.Description,
          salesman: data.salesman || forcedSalesman,
        });

        setTimeout(() => {
          fastQtyInputRef.current?.focus();
        }, 60);
        return;
      }

      // Complete cart insertion
      finalizeValidatedItemAdd(data, data.salesman || forcedSalesman);
    } catch (err: any) {
      showAlert(
        "Lookup Error",
        err.message || "Failed to process item code.",
        "error",
      );
    }
  };

  const finalizeValidatedItemAdd = (data: any, chosenSalesman?: string) => {
    const finalSalesman =
      chosenSalesman || data.salesmanCode || salesMan || effectiveLocation;
    const itemData = data.item || {};
    const finalQty = Number(data.quantity || itemData.Qty || fastQty) || 1;
    const finalPrice =
      data.price !== undefined && !isNaN(Number(data.price))
        ? Number(data.price)
        : itemData.Price !== undefined && !isNaN(Number(itemData.Price))
          ? Number(itemData.Price)
          : Number(itemData.SellingPrice || itemData.RetailPrice || 0);

    // Update active item HUD
    setActiveItem({
      name: itemData.Description,
      qty: finalQty,
      price: finalPrice,
      stock: data.stock !== null ? Number(data.stock) : 0,
    });

    // Check if weighing scale locked manual quantity
    if (data.isWeighingScale || data.isLiveWeight) {
      setIsScaleLockedQty(true);
    } else {
      setIsScaleLockedQty(false);
    }

    // Add to cart with validated parameters
    const touchItem: TouchItem = {
      GroupCode: itemData.GroupCode || "GENERAL",
      InventoryCode: itemData.InventoryCode,
      SortOrder: 0,
      Description: itemData.Description,
      SellingPrice: finalPrice,
      RetailPrice: Number(itemData.RetailPrice) || finalPrice,
      UOM: itemData.UOM || "PCS",
      CartonBarcode: itemData.CartonBarcode,
      AllowZeroPrice: itemData.AllowZeroPrice,
      OpenItem: itemData.OpenItem,
    };

    handleAddItem(
      touchItem,
      finalQty,
      finalPrice,
      itemData.Description,
      finalSalesman,
    );

    // Reset inputs
    setSkuCode("");
    setSkuDesc("");
    setShowDescDropdown(false);
    setPendingZeroPriceItem(null);
    setFastQty(nextEntryQty(isRefundMode));
    setFastPrice("0.00");
    setFastDisc("0.00");
    setFastDiscPerc("0");
    skuInputRef.current?.focus();
  };

  // ---------------------------------------------------------------------------
  // DIRECT SKU VALIDATION & TBLTEMPSALES INSERTION (txtInventoryCode_Leave / Enter)
  // Strict matching against tblInventory.InventoryCode only.
  // ---------------------------------------------------------------------------
  const processDirectSkuCode = async (
    overrideSku?: string,
    specialPriceChoice?: "special" | "original",
  ) => {
    const enteredSku = (
      overrideSku !== undefined ? overrideSku : skuCode
    ).trim();
    if (!enteredSku) return;

    if (isProcessingSkuRef.current) return;
    isProcessingSkuRef.current = true;
    setIsProcessingSku(true);

    // JAVITH 19-12-2026,SuMu: Preserve scan order between touch batches and keep each barcode independent.
    return stockQueue.enqueue(null, () => submitSku(enteredSku, specialPriceChoice));
  };

  const submitSku = async (enteredSku: string, specialPriceChoice?: "special" | "original") => {
    try {
      const activeTerm = (terminalCode || "").trim();
      // JAVITH 23-12-2026,SuMu: Keep manual magnitude and apply the return sign in both scan modes.
      const enteredQty = parseFloat(fastQty) || 1;
      const currentQtyNum = isRefundMode || isExchangeMode ? -Math.abs(enteredQty) : enteredQty;
      const currentDiscNum = parseFloat(fastDisc) || 0;
      // JAVITH 19-12-2026,SuMu: Keep cashier-entered quantities and request a scale poll for an unweighed scan.
      const readScale = !isManualFastQtyEnteredRef.current && Math.abs(currentQtyNum) === 1;

      // Exact VB.NET Parity: If Manual Mode is ON (isAutoMode === false)
      // Do NOT insert directly into tblTempSales. Look up item details and focus Fast Quantity input!
      if (!isAutoMode) {
        const lookupRes = await fetch(`${API_URL}/api/inventory/lookup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rawCode: enteredSku,
            deliveryPrice,
            rawInput: enteredSku,
            currentQty: currentQtyNum,
            readScale,
            currentCartItems: cart.map((c) => ({
              InventoryCode: c.code,
              Qty: c.qty,
            })),
            locationCode: effectiveLocation,
            salesmanCode: salesMan || effectiveLocation,
            cashierId: cashierName || "",
            terminalCode: activeTerm,
            allowWeighingScale: true,
          }),
        });

        const lookupData = await lookupRes.json();
        if (!lookupRes.ok || !lookupData.success || !lookupData.item) {
          showAlert(
            "Invalid SKU Code",
            lookupData.message ||
              "Invalid SKU Code. Item not found in Inventory.",
            "error",
          );
          setSkuCode("");
          skuInputRef.current?.focus();
          return;
        }

        const itemData = lookupData.item;
        if (lookupData.requiresWeightInput) {
          stageScannedWeight(lookupData, lookupData.salesman || salesMan || effectiveLocation);
          return;
        }
        const finalPrice =
          lookupData.price !== undefined && !isNaN(Number(lookupData.price))
            ? Number(lookupData.price)
            : Number(itemData.SellingPrice || itemData.RetailPrice || 0);

        setSkuCode(itemData.InventoryCode);
        setSkuDesc(itemData.Description);
        setFastPrice(finalPrice.toFixed(2));
        // JAVITH 10-12-2026,SuMu: Use itemData.Qty from /api/inventory/lookup so Manual Mode preserves 2* quantity prefix.
        const resolvedLookupQty =
          Number(itemData.Qty ?? lookupData.quantity ?? fastQty) || 1;
        setFastQty(String(resolvedLookupQty));
        setActiveItem({
          name: itemData.Description,
          qty: resolvedLookupQty,
          price: finalPrice,
          stock:
            lookupData.stock !== null && lookupData.stock !== undefined
              ? Number(lookupData.stock)
              : 0,
        });

        setPendingItemAdd({
          touchItem: {
            GroupCode: itemData.GroupCode || "GENERAL",
            InventoryCode: itemData.InventoryCode,
            SortOrder: 0,
            Description: itemData.Description,
            SellingPrice: finalPrice,
            RetailPrice: Number(itemData.RetailPrice) || finalPrice,
            UOM: itemData.UOM || "PCS",
              CartonBarcode: itemData.CartonBarcode,
              AllowZeroPrice: itemData.AllowZeroPrice,
              OpenItem: itemData.OpenItem,
          },
          price: finalPrice,
          desc: itemData.Description,
          salesman: lookupData.salesman || salesMan || effectiveLocation,
        });

        setTimeout(() => {
          fastQtyInputRef.current?.focus();
        }, 60);
        return;
      }

      const currentSeq = ++cartMutationSeqRef.current;
      const res = await fetch(`${API_URL}/api/inventory/direct-sku`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skuCode: enteredSku,
          deliveryPrice,
          // JAVITH 22-12-2026,SuMu: Keep normal Auto scans immediate. F11 waits for the price commit before adding.
          previewPriceChange: bPriceChange,
          terminalCode: activeTerm,
          qty: currentQtyNum,
          readScale,
          disc: currentDiscNum,
          ...(specialPriceChoice ? { specialPriceChoice } : {}),
          salesmanCode: salesMan || effectiveLocation,
          cashierId: cashierName || "",
          locationCode: effectiveLocation,
        }),
      });

      const data = await res.json();

      if (data?.billingConfig) {
        setBillingConfig(data.billingConfig);
      }

      if (data?.requiresSpecialPricePrompt && data.item) {
        isProcessingSkuRef.current = false;
        setIsProcessingSku(false);
        showConfirm(
          "Special Item Price",
          `Use Special Price $${Number(data.item.ChilledPrice || 0).toFixed(2)} instead of Original Price $${Number(data.item.RetailPrice || 0).toFixed(2)}?`,
          () => {
            processDirectSkuCode(enteredSku, "special");
          },
          () => {
            processDirectSkuCode(enteredSku, "original");
          },
        );
        return;
      }

      if (!res.ok || !data.success) {
        // VB.NET Parity: Check if the scanned string is a Member Barcode before raising Invalid SKU error
        try {
          const memberCheckRes = await fetch(
            `${API_URL}/api/members/details/${encodeURIComponent(enteredSku)}`,
          );
          const memberCheckData = await memberCheckRes.json();
          if (
            memberCheckRes.ok &&
            memberCheckData.success &&
            memberCheckData.member
          ) {
            setSkuCode("");
            await subGetMemberDetail(enteredSku);
            return;
          }
        } catch {}

        showAlert(
          "Invalid SKU Code",
          data.message || "Invalid SKU Code. Item not found in Inventory.",
          "error",
        );
        setSkuCode("");
        skuInputRef.current?.focus();
        return;
      }

      // Check if item has 0 price (requires price prompt) or Price Change Mode is active
      if (data.requiresWeightInput && data.item) {
        stageScannedWeight(data, salesMan || effectiveLocation);
        return;
      }

      if (bPriceChange) {
        if (data.item?.IsFixedPrice) {
          showAlert(
            "Fixed Price Item",
            "This item is marked as Fixed Price. Price Change is not allowed.",
            "warning",
          );
          setSkuCode("");
          return;
        }

        const existingPrice = Number(
          data.item.Price || data.item.SellingPrice || 0,
        );

        setSkuCode(data.item.InventoryCode);
        setSkuDesc(data.item.Description);
        setPendingZeroPriceItem({ ...data.item, isPriceChangeMode: true });
        // JAVITH 22-12-2026,SuMu: Preserve the resolved prefix, weight or carton quantity through the price prompt.
        const priceQty = Number(data.item.Qty) || currentQtyNum;
        setActiveItem({
          name: data.item.Description,
          qty: priceQty,
          price: existingPrice,
          stock: data.item.Stock || 0,
        });
        setFastQty(String(priceQty));
        setFastPrice(existingPrice > 0 ? existingPrice.toFixed(2) : "");
        setTimeout(() => {
          fastPriceInputRef.current?.focus();
        }, 50);
        return;
      }

      if (data.requiresPricePrompt && data.item) {
        const itemPrice = Number(data.item.RetailPrice ?? data.item.Price ?? 0);
        const itemQty = Number(data.item.Qty ?? currentQtyNum) || 1;
        setSkuCode(data.item.InventoryCode);
        setSkuDesc(data.item.Description);
        setPendingZeroPriceItem(data.item);
        setActiveItem({
          name: data.item.Description,
          qty: itemQty,
          price: itemPrice,
          stock: data.item.Stock || 0,
        });
        setFastQty(String(itemQty));
        setFastPrice(itemPrice > 0 ? itemPrice.toFixed(2) : "");
        showAlert(
          "Amount Required",
          data.message || "Please enter the price",
          "warning",
          () => {
            focusAmountField();
          },
        );
        focusAmountField();
        return;
      }

      // Step 4: Successful Insertion into tblTempSales
      if (Array.isArray(data.cartItems)) {
        const targetCode = data.item?.InventoryCode || enteredSku;
        let itemsToReconcile = data.cartItems;
        const starIdx = enteredSku.indexOf("*");
        if (starIdx > 0 && data.item?.ItemType !== "CARTON") {
          const prefixQty = parseFloat(
            enteredSku.slice(0, starIdx).replace(/,/g, "."),
          );
          const itemUom = String(data.item?.UOM || "")
            .trim()
            .toUpperCase();
          if (
            !isNaN(prefixQty) &&
            prefixQty !== 0 &&
            (itemUom === "KG" || itemUom === "MTR") &&
            !Number.isInteger(prefixQty)
          ) {
            itemsToReconcile = data.cartItems.map((ci: any) => {
              if (
                ci.code === targetCode &&
                Math.abs(prefixQty - Number(ci.qty)) < 0.01
              ) {
                return {
                  ...ci,
                  qty: prefixQty,
                  amount: parseFloat(
                    (
                      prefixQty * Number(ci.price) -
                      Number(ci.disc || 0)
                    ).toFixed(2),
                  ),
                };
              }
              return ci;
            });
          }
        }
        reconcileCartWithServer(itemsToReconcile, currentSeq, targetCode);
      }

      // Update HUD active item
      if (data.item) {
        setActiveItem({
          name: data.item.Description,
          qty: Number(data.item.Qty ?? currentQtyNum),
          price: data.item.Price,
          stock: data.item.Stock !== undefined ? data.item.Stock : 0,
        });
      }
      if (data.salesman) {
        setSalesMan(data.salesman);
      }

      // Reset SKU input and reset fast inputs (VB.NET subClearDetail)
      // JAVITH 19-12-2026,SuMu: Keep the next scan independent of the previous manual quantity.
      pendingItemAddRef.current = null;
      setPendingItemAdd(null);
      fastQtyDirtyRef.current = false;
      isManualFastQtyEnteredRef.current = false;
      setSkuCode("");
      setSkuDesc("");
      setShowDescDropdown(false);
      setIsExchangeMode(false);
      setPendingZeroPriceItem(null);
      setFastQty(nextEntryQty(isRefundMode));
      setFastPrice("0.00");
      setFastDisc("0.00");
      setFastDiscPerc("0");
      skuInputRef.current?.focus();
    } catch (err: any) {
      showAlert(
        "SKU Error",
        err.message || "Network error while validating SKU code.",
        "error",
      );
      setSkuCode("");
      skuInputRef.current?.focus();
    } finally {
      isProcessingSkuRef.current = false;
      setIsProcessingSku(false);
    }
  };

  const handleSkuSubmit = async () => {
    if (skuCode.trim()) {
      await processDirectSkuCode();
    } else if (skuDesc.trim()) {
      // If user presses enter on description input without dropdown selection
      if (descSearchResults.length > 0) {
        const firstMatch = descSearchResults[0];
        await processItemLookup(firstMatch.InventoryCode);
      } else {
        await processItemLookup(skuDesc.trim());
      }
    }
  };

  // ---------------------------------------------------------------------------
  // DIRECT ONE-TOUCH TENDER (Exact VB.NET Button 1-4 / btn_cash / btnnets / subSave workflow)
  // When cashier presses CASH, NETS, or Button 3/4:
  // - If tender was entered on numpad (e.g. $150), tenders $150 with change returned ($25.50).
  // - If no tender was entered, tenders exact Net Total ($124.50).
  // - Automatically saves, kicks cash drawer, prints receipt, and resets screen.
  // ---------------------------------------------------------------------------
  const handleDirectTender = async (modeName: string) => {
    if (stockQueue.pending() || isProcessingSkuRef.current) return;
    if (cart.length === 0) {
      showAlert(
        "Cart Empty",
        "Please add items to cart before tendering.",
        "info",
      );
      return;
    }
    // JAVITH 23-12-2026,SuMu: Preserve the signed refund path after frmPos1.vb tender validation.
    const block = tenderBlock(grandTotal, isRefundMode, skuCode, true);
    if (block) return showAlert("Checkout", block, "warning");
    if (grandTotal < 0) {
      await requestCashRefund();
      return;
    }
    // JAVITH 19-12-2026,SuMu: Keep one-touch cash. External tenders open payment entry to record the terminal's approval reference.
    if (requiresExternalPaymentReference(modeName)) {
      setSelectedPayMode(modeName);
      setShowPosPaymentModal(true);
      return;
    }
    // JAVITH 19-12-2026,SuMu: Keep exact tender as the one-touch default, using the remaining balance on recalled deposits.
    // Pass the actual cash received so sp_POS_PayModeDetail gets the amount after change once, as in frmPos1.vb fncPaymodeDetailSave.
    const amountDue = Math.max(
      0,
      grandTotal - (activeDeposit?.depositPaidAmount ?? 0),
    );
    const tenderVal = currentTender > 0 ? currentTender : amountDue;

    await handleCompleteSaleWithSplit(
      [{ payMode: modeName, amount: Number(tenderVal.toFixed(2)) }],
      isPrintOn,
    );
  };

  // ---------------------------------------------------------------------------
  // NUMPAD LOGIC (1-9, 0, 00, *, ., -, +, ↵ Enter)
  // ---------------------------------------------------------------------------
  const activeNumpadTargetRef = useRef<"qty" | "price" | "tender">("tender");

  const handleNumpadKey = (key: string) => {
    // JAVITH 10-12-2026,SuMu: Route numpad key presses to Fast Price field when Price input is active (e.g. Price Chg mode).
    const isFastPriceFocused =
      activeNumpadTargetRef.current === "price" ||
      Boolean(fastPriceInputRef.current?.isFocused?.()) ||
      (typeof document !== "undefined" &&
        document.activeElement === (fastPriceInputRef.current as any));

    if (isFastPriceFocused) {
      if (key === "ENTER") {
        activeNumpadTargetRef.current = "tender";
        keyboardActionsRef.current?.handleFastPriceCommit?.(
          fastPriceRef.current,
        );
        return;
      }
      if (key === "CLEAR" || key === "C") {
        setFastPrice("");
        requestAnimationFrame(() => fastPriceInputRef.current?.focus());
        return;
      }
      if (key === "*" || key === "+" || key === "-") return;
      if (key === "." && fastPriceRef.current.includes(".")) return;
      setFastPrice((prev) =>
        key === "." && prev === "" ? "0." : `${prev}${key}`,
      );
      requestAnimationFrame(() => fastPriceInputRef.current?.focus());
      return;
    }
    // JAVITH 10-12-2026,SuMu: Route numpad key presses to Fast Qty field when Qty input is active (clicking numpad blurs TextInput on web).
    const isFastQtyFocused =
      activeNumpadTargetRef.current === "qty" ||
      Boolean(fastQtyInputRef.current?.isFocused?.()) ||
      (typeof document !== "undefined" &&
        document.activeElement === (fastQtyInputRef.current as any));

    if (isFastQtyFocused) {
      if (key === "ENTER") {
        activeNumpadTargetRef.current = "tender";
        keyboardActionsRef.current?.handleFastQtyCommit?.(fastQtyRef.current);
        return;
      }
      if (key === "CLEAR" || key === "C") {
        isManualFastQtyEnteredRef.current = true;
        setFastQty("");
        return;
      }
      if (key === "+" || key === "-") {
        const cur = parseFloat(fastQtyRef.current) || 0;
        const next = Math.max(
          0,
          parseFloat((cur + (key === "+" ? 1 : -1)).toFixed(2)),
        );
        isManualFastQtyEnteredRef.current = true;
        setFastQty(String(next));
        return;
      }
      if (key === "*") return;
      if (key === "." && fastQtyRef.current.includes(".")) return;
      isManualFastQtyEnteredRef.current = true;
      setFastQty((prev) => {
        const base =
          prev === "1" && !isManualFastQtyEnteredRef.current ? "" : prev;
        return key === "." && base === "" ? "0." : `${base}${key}`;
      });
      requestAnimationFrame(() => fastQtyInputRef.current?.focus());
      return;
    }

    // JAVITH 11-12-2026,SuMu: Keep cashier keypad behavior — main-screen numpad types into SKU input (supports Qty*SKU like 10*136474) instead of piling into TENDERED; ENTER submits SKU or opens F4 Checkout when SKU is empty.
    if (key === "ENTER") {
      if (skuCode.trim().length > 0) {
        handleSkuSubmit();
        return;
      }
      if (cart.length === 0) return;
      if (currentTender > 0) {
        handleDirectTender(selectedPayMode || "CASH");
      } else {
        handleCheckout();
      }
      return;
    }
    if (key === "CLEAR" || key === "C") {
      setSkuCode("");
      setNumpadValue("");
      setTenderAmount("0.00");
      requestAnimationFrame(() => skuInputRef.current?.focus());
      return;
    }
    // JAVITH 24-12-2026,SuMu: Kept '-' as qty decrement; '+' on main numpad now opens the Paymode/Checkout screen.
    if (key === "+") {
      if (cart.length > 0) handleCheckout();
      return;
    }
    if (key === "-") {
      handleQtyChange(-1);
      return;
    }
    setSkuCode((prev) => `${prev}${key}`);
    requestAnimationFrame(() => skuInputRef.current?.focus());
  };

  // ---------------------------------------------------------------------------
  // F1 REPRINT WORKFLOW (Exact VB.NET subLoadLastBill / frmReprint / frmLastTransaction)
  // ---------------------------------------------------------------------------
  const openReprintModal = async () => {
    let inv = lastFinishedInvoice || "";
    if (!inv) {
      try {
        const activeTerm = (terminalCode || "").trim();
        const lastRes = await fetch(
          `${API_URL}/api/bills/last-transaction?terminalCode=${encodeURIComponent(activeTerm)}`,
        );
        const lastData = await lastRes.json();
        if (lastData.success && lastData.transaction?.invoiceNo) {
          inv = lastData.transaction.invoiceNo;
        }
      } catch (_) {}
    }
    setReprintInvoiceInput(inv);
    setShowReprintModal(true);
  };

  const handleF1Reprint = async (explicitInvoiceNo?: string) => {
    try {
      const activeTerm = (terminalCode || "").trim();
      const activeCashier = (cashierName || "").trim();
      let invToPrint = explicitInvoiceNo || lastFinishedInvoice;

      // If no invoice in state, query the most recent transaction on this terminal
      if (!invToPrint) {
        const lastRes = await fetch(
          `${API_URL}/api/bills/last-transaction?terminalCode=${encodeURIComponent(activeTerm)}`,
        );
        const lastData = await lastRes.json();
        if (lastData.success && lastData.transaction) {
          invToPrint = lastData.transaction.invoiceNo;
        }
      }

      if (!invToPrint) {
        showAlert(
          "RePrint",
          "No previous transaction found on this terminal to re-print.",
          "warning",
        );
        return;
      }

      const billRes = await fetch(
        `${API_URL}/api/bills/${encodeURIComponent(invToPrint)}`,
      );
      const billData = await billRes.json();
      if (billData.success && (billData.header || billData.bill)) {
        const h = billData.header || billData.bill;
        const printer = (config.ReceiptPrinter || "").trim();

        await fetch(`${API_URL}/api/print/receipt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            billNo: h.invoiceNo || h.InvoiceNo,
            date:
              h.createDate || h.CreateDate || h.invoiceDate || h.InvoiceDate,
            createDate: h.createDate || h.CreateDate,
            cashier: h.cashierId || h.CashierID || activeCashier,
            counter: h.terminalCode || h.TerminalCode || activeTerm,
            salesman:
              h.locationCode ||
              h.LocationCode ||
              (effectiveLocation || "").trim(),
            items: billData.items || [],
            subTotal:
              h.totalValue !== undefined
                ? h.totalValue
                : h.TotalValue || h.netTotal,
            discount:
              h.detailDiscount !== undefined
                ? h.detailDiscount
                : h.DetailDiscount || 0,
            // JAVITH 15-12-2026,SuMu: Separate billDiscount and voucherDiscount on reprint so both lines print accurately.
            billDiscount:
              h.billDiscount !== undefined
                ? h.billDiscount
                : Math.max(
                    0,
                    Number(h.netDiscountAmount ?? h.NetDiscountAmount ?? 0) -
                      Number(h.voucherDiscount || 0),
                  ),
            memberDiscount:
              h.memberDiscount !== undefined
                ? h.memberDiscount
                : h.MemberDiscount || 0,
            voucherDiscount: Number(h.voucherDiscount || 0),
            roundOff: h.roundOff !== undefined ? h.roundOff : h.RoundOff || 0,
            customerCode: h.customerCode || h.CustomerCode || "",
            customerName: h.customerName || h.CustomerName || "",
            mobile: h.mobileNo || h.MobileNo || h.phone || "",
            tax: h.gst !== undefined ? h.gst : h.Gst || 0,
            gstType: billingConfig.gstType || "Z",
            taxPerc: Number(billingConfig.taxPerc || 0),
            template: (config.ReceiptTemplate || "Template2").trim(),
            grandTotal: h.netTotal !== undefined ? h.netTotal : h.NetTotal,
            payments:
              billData.payments && billData.payments.length > 0
                ? billData.payments.map((p: any) => ({
                    mode: p.payMode || p.PayMode,
                    amount: p.amount || p.Amount,
                  }))
                : [
                    {
                      mode: h.salesType || h.SalesType || "CASH",
                      amount: h.netTotal || h.NetTotal,
                    },
                  ],
            tendered:
              h.tenderAmount !== undefined
                ? h.tenderAmount
                : h.TenderAmount || h.netTotal,
            change: h.balance !== undefined ? h.balance : h.Balance || 0,
            isReprint: true,
            printerName: printer,
            terminalCode: activeTerm,
          }),
        });

        showAlert(
          "RePrint",
          `Receipt for ${invToPrint} re-printed successfully (Duplicate Copy).`,
          "info",
        );
      } else {
        showAlert(
          "RePrint",
          "Unable to load invoice details for re-print.",
          "warning",
        );
      }
    } catch (e: any) {
      showAlert(
        "RePrint Error",
        e.message || "Failed to re-print receipt.",
        "warning",
      );
    }
  };

  // Checkout (Net Total to Pay F4) -> Opens Modern POS Payment Modal (frmPayment.vb parity)
  const handleCheckout = () => {
    if (stockQueue.pending() || isProcessingSkuRef.current) return;
    // Keep F4 available on an empty till so deposits can be recalled without replacing a sale.
    // JAVITH 23-12-2026,SuMu: frmPos1.vb subCommit rejects pending SKU and unapproved negative sales.
    const block = tenderBlock(grandTotal, isRefundMode, skuCode, false);
    if (block) return showAlert("Checkout", block, "warning");
    if (grandTotal < 0) {
      void requestCashRefund();
      return;
    }
    setShowPosPaymentModal(true);
  };

  // JAVITH 19-12-2026,SuMu: Keep the normal checkout and use the DB=NEW signed cash payment for refund-only bills and negative exchanges.
  const confirmCashRefund = () => {
    showConfirm(
      "Confirm Cash Refund",
      `Record a refund of $${Math.abs(grandTotal).toFixed(2)} to be paid in cash?`,
      () => void handleCompleteSaleWithSplit(
        [{ payMode: "CASH", amount: grandTotal }],
        isPrintOn,
        undefined,
        true,
      ),
      undefined,
      "Record Cash Refund",
    );
  };

  const requestCashRefund = async () => {
    if (checkoutSubmittingRef.current || stockQueue.pending() || isProcessingSkuRef.current) return;
    if (!paramMasterFlags.refundAllowed || activeDeposit || !cart.some((item) => item.qty < 0)) {
      showAlert("Cash Refund Unavailable", "Refund mode must be enabled and the bill must include a return with no active deposit.", "warning");
      return;
    }
    if (!cashierSessionToken) {
      showAlert("Sign In Again", "Sign in again before recording a cash refund.", "warning");
      return;
    }
    if (refundApprovalRef.current) {
      confirmCashRefund();
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/price-change/check-permission?functionCode=END&cashierId=${encodeURIComponent(cashierName || "")}`);
      const data = await res.json();
      if (res.ok && data.allowed) {
        confirmCashRefund();
        return;
      }
    } catch {
      // Keep the existing manager authorization as the fallback when permission cannot be confirmed.
    }
    setAdminAuthContext("REFUND_CHECKOUT");
    setShowAdminAuthModal(true);
  };

  const handleCompleteSaleWithSplit = async (
    payments: SplitPaymentLine[],
    shouldPrintReceipt: boolean,
    voucherPayload?: VoucherRedemptionPayload,
    cashRefund = false,
  ) => {
    // JAVITH 19-12-2026,SuMu: Keep voucher and deposit handling, and validate the same payment breakdown for F4 and one-touch sales.
    if (checkoutSubmittingRef.current || stockQueue.pending() || isProcessingSkuRef.current) return;
    checkoutSubmittingRef.current = true;
    try {
      const activeTerm = (terminalCode || "").trim();
      const activeUser = cashierId.trim();
      const activeLoc = (locationCode || "").trim();
      if ((grandTotal < 0) !== cashRefund) {
        throw new Error("Confirm a cash refund to complete a negative bill.");
      }
      // JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Kept existing split checkout math;
      // added voucher discount & member point voucher payloads for tblVoucherDetailCur / tblVoucherDiscountDetailCur.
      const voucherDiscApplied = Number(voucherPayload?.appliedAsDiscount || 0);
      const effectiveBillDiscount = parseFloat(
        ((billDiscountAmount || 0) + voucherDiscApplied).toFixed(2),
      );
      // JAVITH 19-12-2026,SuMu: Keep voucher-as-payment unchanged and recalculate GST and rounding when a voucher reduces the bill.
      const saleTotals = voucherDiscApplied ? computePosSummary(cart, effectiveBillDiscount, billingConfig) : posSummary;
      const finalNet = cashRefund ? grandTotal : Math.max(0, saleTotals.grandTotal);
      const effectiveDiscountRemarks = [
        billDiscountRemarks,
        voucherPayload?.discountRemarks,
      ]
        .filter(Boolean)
        .join(" | ");
      const amountDue = Math.max(
        0,
        Math.round(finalNet * 100) - Math.round((activeDeposit?.depositPaidAmount ?? 0) * 100),
      );
      let tenderCents = 0;
      let nonCashCents = 0;
      for (const payment of payments) {
        const amountCents = Math.round(payment.amount * 100);
        tenderCents += amountCents;
        if (payment.payMode.trim().toUpperCase() !== "CASH") {
          nonCashCents += amountCents;
        }
      }
      if (!cashRefund && tenderCents < amountDue) {
        throw new Error(
          `Payment incomplete. $${((amountDue - tenderCents) / 100).toFixed(2)} is still due.`,
        );
      }
      if (nonCashCents > amountDue) {
        throw new Error("Non-cash payments cannot exceed the amount due.");
      }
      const finalTender = tenderCents / 100;
      const changeDue = cashRefund ? 0 : (tenderCents - amountDue) / 100;
      const primaryPayMode =
        payments && payments.length > 0 && payments[0].payMode
          ? payments[0].payMode
          : selectedPayMode || "CASH";
      const hasCreditTender = payments.some((p) => p.payMode.trim().toUpperCase() === "CREDIT" && p.amount > 0);
      const saleCustomerCode = (hasCreditTender ? currentCustomer?.CustomerCode : activeMember?.memberCode || currentCustomer?.CustomerCode) || "CASH";
      const saleCustomerName = (hasCreditTender ? currentCustomer?.CustomerName : activeMember?.memberName || currentCustomer?.CustomerName) || "CASH";
      const cartSnapshot = [...cart];

      // 1. Transactional persist to SQL Server with split paymodes
      // JAVITH 19-12-2026,SuMu: Keep the same checkout reference after a timeout or refresh for this cashier and terminal.
      const pendingKey = pendingCheckoutKey;
      let checkoutId = await AsyncStorage.getItem(pendingKey);
      if (!checkoutId) {
        checkoutId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        await AsyncStorage.setItem(pendingKey, checkoutId);
      }
      const res = await fetch(`${API_URL}/api/cart/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cashierSessionToken || ""}`,
        },
        body: JSON.stringify({
          terminalCode: activeTerm,
          cashierId: activeUser,
          checkoutId,
          locationCode: activeLoc,
          items: cartSnapshot,
          payMode: primaryPayMode,
          payments: payments,
          ...(cashRefund ? { cashRefund: true, refundApproval: refundApprovalRef.current } : {}),
          tenderAmount: finalTender,
          totalValue: subTotal,
          netTotal: finalNet,
          detailDiscount: cartSnapshot.reduce(
            (acc, c) => acc + (Number(c.disc) || 0),
            0,
          ),
          billDiscount: effectiveBillDiscount,
          billDiscPerc: billDiscountPerc || 0,
          discountRemarks: effectiveDiscountRemarks,
          tax: saleTotals.taxAmount,
          roundOff: saleTotals.roundOff,
          balance: changeDue,
          // Keep the member for loyalty and the selected credit customer for the A/R invoice.
          customerCode: saleCustomerCode,
          customerName: saleCustomerName,
          memberCode: activeMember?.memberCode || "",
          memberPoints: Number(activeMember?.availableRewardPoints || 0),
          memberDiscount: cartSnapshot.reduce(
            (acc, c) =>
              acc +
              (Number((c as any).memDisc || (c as any).memberDiscount) || 0),
            0,
          ),
          voucherDiscounts: voucherPayload?.voucherDiscounts || [],
          memberVouchers: voucherPayload?.memberVouchers || [],
          voucherDiscountApplied: voucherDiscApplied,
          isMemberRedemption: Boolean(
            (voucherPayload?.memberVouchers?.length || 0) > 0,
          ),
          depositNo: activeDeposit?.depositNo || "",
          salesType: primaryPayMode,
          gstType: billingConfig.gstType || "Z",
        }),
      }).catch(() => {
        throw new Error("Checkout status is unknown. Retry the same bill without taking payment again.");
      });

      const data = await res.json().catch(() => {
        throw new Error("Checkout status is unknown. Retry the same bill without taking payment again.");
      });
      if (!res.ok || !data.success) {
        if (cashRefund && res.status === 403) refundApprovalRef.current = undefined;
        if (data.code === "CHECKOUT_CHANGED" && data.invoiceNo) {
          setLastFinishedInvoice(data.invoiceNo);
          showConfirm("Earlier Checkout Saved", `Invoice ${data.invoiceNo} was already saved. Clear this cart before starting a new sale.`, async () => {
            await AsyncStorage.removeItem(pendingKey);
            setShowPosPaymentModal(false);
            resetPosScreenState();
          }, undefined, "Clear Cart");
          return;
        }
        if (data.code === "CHECKOUT_TOTAL_CHANGED") void fetchBillingConfig();
        if (res.status === 400) await AsyncStorage.removeItem(pendingKey);
        throw new Error(data.message || "Failed to save sale in database.");
      }
      await AsyncStorage.removeItem(pendingKey).catch(() => {});

      const generatedInvoiceNo = data.invoiceNo || "";
      if (generatedInvoiceNo) {
        setLastFinishedInvoice(generatedInvoiceNo);
      }

      // Close POS payment modal & reset cart immediately for instant cashier feedback
      setShowPosPaymentModal(false);
      // JAVITH 04-12-2026,SuMu: Show Tender & Change on Second Display & Pole Display for 4.5s
      // before returning to IDLE (DisplayNew.vb pnlBalance parity).
      displayCompletionLockUntilRef.current = Date.now() + 4500;
      if (displayResetTimerRef.current) {
        clearTimeout(displayResetTimerRef.current);
      }
      pushCustomerDisplay({
        status: "COMPLETED",
        items: cartSnapshot,
        summary: {
          subTotal,
          discount: saleTotals.totalDiscount,
          tax: saleTotals.taxAmount,
          roundOff: saleTotals.roundOff,
          netTotal: finalNet,
          totalQty: cartSnapshot.reduce(
            (acc, c) => acc + (Number(c.qty) || 0),
            0,
          ),
        },
        payment: {
          payMode: primaryPayMode,
          tenderAmount: finalTender,
          balanceAmount: changeDue,
        },
      });
      displayResetTimerRef.current = setTimeout(() => {
        displayCompletionLockUntilRef.current = 0;
        fetch(`${API_URL}/api/display/clear`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            terminalCode: activeTerm,
            poleConfig: poleDisplayConfig,
          }),
        }).catch(() => {});
        pushCustomerDisplay({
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
          payment: { payMode: "", tenderAmount: 0, balanceAmount: 0 },
        });
      }, 4500);
      resetPosScreenState();
      setLastCompletedTender({ tendered: finalTender, changeDue });
      // Keep the completed invoice display and confirm the cash payout only after the save succeeds.
      if (cashRefund && !data.replayed) {
        showAlert(
          "Cash Refund Recorded",
          `Pay $${Math.abs(finalTender).toFixed(2)} in cash. Invoice ${generatedInvoiceNo}.`,
          "success",
        );
      }
      if (data.replayed) {
        showAlert("Checkout Already Saved", `Invoice ${generatedInvoiceNo} was recovered. Check the saved invoice before taking or paying any money again.`, "info");
      }

      // 2. Direct Spooler Print + Cash Drawer Kick (non-blocking in background)
      // JAVITH 19-12-2026,SuMu: Keep asynchronous receipt printing and honor the cashier's explicit Save Without Print action.
      if (shouldPrintReceipt && !data.replayed) {
        const printer = (config.ReceiptPrinter || "").trim();
        const memberDiscSum = cartSnapshot.reduce(
          (acc, c) =>
            acc + (Number((c as any).memDisc || (c as any).memberDiscount) || 0),
          0,
        );
        const detailDiscSum = cartSnapshot.reduce(
          (acc, c) => acc + (Number(c.disc) || 0),
          0,
        );
        fetch(`${API_URL}/api/print/receipt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            billNo: generatedInvoiceNo || "INV-NEW",
            cashier: cashierName || activeUser,
            counter: activeTerm,
            salesman: salesMan || activeLoc,
            items: cartSnapshot,
            subTotal: subTotal,
            discount: detailDiscSum,
            billDiscount: billDiscountAmount || 0,
            memberDiscount: memberDiscSum,
            voucherDiscount: voucherDiscApplied,
            tax: data.tax ?? saleTotals.taxAmount,
            gstType: data.gstType ?? billingConfig.gstType ?? "Z",
            taxPerc: Number(data.taxPerc ?? billingConfig.taxPerc ?? 0),
            roundOff: data.roundOff ?? saleTotals.roundOff,
            grandTotal: finalNet,
            payments: [...(activeDeposit?.payments || []), ...payments].map((p) => ({
              mode: p.payMode,
              amount: p.amount,
            })),
            tendered: finalTender + (activeDeposit?.depositPaidAmount || 0),
            openCashDrawer: payments.some((p) => p.payMode.trim().toUpperCase() === "CASH" && p.amount !== 0),
            change: changeDue,
            customerCode: saleCustomerCode,
            customerName: saleCustomerName,
            mobile:
              (activeMember as any)?.mobileNo ||
              (currentCustomer ? currentCustomer.Phone || "" : ""),
            template: (config.ReceiptTemplate || "Template2").trim(),
            printerName: printer,
            terminalCode: activeTerm,
          }),
        }).then(async (printResponse) => {
          if (!printResponse.ok) throw new Error((await printResponse.json()).message || "Printer did not accept the receipt.");
        }).catch(() => {
          showAlert("Receipt Print Failed", `Invoice ${generatedInvoiceNo} was saved. Reprint it from View Bill.`, "warning");
        });
      } else if (!data.replayed && payments.some((p) => p.payMode.trim().toUpperCase() === "CASH" && p.amount !== 0)) {
        // Keep the cash drawer available on a committed cash sale when receipt printing was skipped.
        void fetch(`${API_URL}/api/cash-drawer/kick`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cashierId: activeUser, terminalCode: activeTerm, reason: "Cash checkout without receipt", printerName: config.ReceiptPrinter }),
        }).then(async (drawerResponse) => {
          if (!drawerResponse.ok || !(await drawerResponse.json()).success) throw new Error("Cash drawer did not open.");
        }).catch(() => {
          showAlert("Cash Drawer Unavailable", `Invoice ${generatedInvoiceNo} was saved. Open the drawer manually.`, "warning");
        });
      }
    } catch (e: any) {
      console.warn("Checkout sync warning:", e);
      showAlert(
        "Checkout Error",
        e.message || "Failed to complete checkout.",
        "warning",
      );
    } finally {
      checkoutSubmittingRef.current = false;
    }
  };

  // JAVITH 02-12-2026,SuMu: Kept existing checkout flow; added Deposit save (sp_DepositPayModeDetail)
  // and open Deposit loader (tblDepositHeaderCur / tblDepositDetailCur -> Sp_POS_PaymentByDeposit).
  const handleSaveAsDeposit = async (
    payments: SplitPaymentLine[],
    totalTendered: number,
    changeDue: number,
  ) => {
    const activeTerm = (terminalCode || "").trim();
    // JAVITH 19-12-2026,SuMu: Keep the existing deposit save and record the cashier's sign-on UserCode.
    const activeUser = cashierId.trim();
    const activeLoc = (locationCode || "").trim();
    const cartSnapshot = [...cart];
    const primaryPayMode =
      payments && payments.length > 0 && payments[0].payMode
        ? payments[0].payMode
        : selectedPayMode || "CASH";

    // Keep a separate attempt reference for advances so a lost response cannot record the deposit twice.
    const pendingKey = `${pendingCheckoutKey}:deposit`;
    let checkoutId = await AsyncStorage.getItem(pendingKey);
    if (!checkoutId) {
      checkoutId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      await AsyncStorage.setItem(pendingKey, checkoutId);
    }
    const res = await fetch(`${API_URL}/api/cart/deposit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
      body: JSON.stringify({
        terminalCode: activeTerm,
        cashierId: activeUser,
        checkoutId,
        locationCode: activeLoc,
        items: cartSnapshot,
        payMode: primaryPayMode,
        payments,
        tenderAmount: totalTendered,
        totalValue: subTotal,
        netTotal: grandTotal,
        detailDiscount: cartSnapshot.reduce(
          (acc, c) => acc + (Number(c.disc) || 0),
          0,
        ),
        billDiscount: billDiscountAmount || 0,
        discountRemarks: billDiscountRemarks || "",
        tax: taxAmount || 0,
        roundOff: roundOff || 0,
        balance: changeDue,
        customerCode:
          activeMember?.memberCode ||
          (currentCustomer ? currentCustomer.CustomerCode : "CASH"),
        customerName:
          activeMember?.memberName ||
          (currentCustomer ? currentCustomer.CustomerName : "CASH"),
        memberCode: activeMember?.memberCode || "",
        memberDiscount: cartSnapshot.reduce(
          (acc, c) =>
            acc +
            (Number((c as any).memDisc || (c as any).memberDiscount) || 0),
          0,
        ),
        gstType: billingConfig.gstType || "Z",
      }),
    }).catch(() => { throw new Error("Deposit status is unknown. Retry the same deposit without taking payment again."); });

    const data = await res.json();
    if (!res.ok || !data.success) {
      if (data.code === "DEPOSIT_CHANGED" && data.depositNo) {
        showConfirm("Earlier Deposit Saved", `Deposit ${data.depositNo} was already recorded. Clear this cart before starting another deposit.`, async () => {
          await AsyncStorage.removeItem(pendingKey);
          setShowPosPaymentModal(false);
          resetPosScreenState();
        }, undefined, "Clear Cart");
        return;
      }
      if (res.status === 400) await AsyncStorage.removeItem(pendingKey);
      throw new Error(data.message || "Failed to save deposit.");
    }
    await AsyncStorage.removeItem(pendingKey).catch(() => {});

    setShowPosPaymentModal(false);
    resetPosScreenState();
    showAlert(
      "Deposit Saved",
      `Deposit ${data.depositNo} saved ($${Number(data.depositPaidAmount || 0).toFixed(2)} paid).`,
      "success",
    );
    if (!data.replayed && isPrintOn && isEnabled("PrintDeposit")) {
      void printDepositReceipt(data.depositNo, false).catch(() => {
        showAlert("Deposit Print Failed", `Deposit ${data.depositNo} was saved. Reprint it from the deposit list.`, "warning");
      });
    }
  };

  // JAVITH 19-12-2026,SuMu: Print or reprint the persisted advance and keep cancellation separate from returning the actual payment.
  const printDepositReceipt = async (depositNo: string, isReprint = true) => {
    const res = await fetch(`${API_URL}/api/cart/deposits/${encodeURIComponent(depositNo)}`);
    const { deposit, message } = await res.json();
    if (!res.ok || !deposit) throw new Error(message || "Deposit could not be loaded for printing.");
    const printRes = await fetch(`${API_URL}/api/print/receipt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ billNo: depositNo, date: deposit.DepositDate, cashier: deposit.CashierID,
        counter: deposit.TerminalCode, terminalCode, customerCode: deposit.CustomerCode, customerName: deposit.CustomerName,
        items: deposit.items, subTotal: deposit.TotalValue, discount: deposit.DetailDiscount,
        billDiscount: deposit.NetDiscount, gstType: deposit.GstType, tax: deposit.Gst, grandTotal: deposit.NetTotal,
        roundOff: deposit.RoundOff, payments: deposit.paymodes.map((p: SplitPaymentLine) => ({ mode: p.payMode, amount: p.amount })),
        tendered: deposit.depositPaidAmount, change: 0, isDeposit: true, isReprint,
        template: config.ReceiptTemplate, printerName: config.ReceiptPrinter }),
    });
    if (!printRes.ok) throw new Error((await printRes.json()).message || "The printer did not accept the deposit receipt.");
  };

  const handleCancelDeposit = (depositNo: string) => {
    setShowPosPaymentModal(false);
    showConfirm("Cancel Deposit", `Cancel deposit ${depositNo}? Return any funds separately using the original payment method.`, async () => {
      try {
        const response = await fetch(`${API_URL}/api/cart/deposits/${encodeURIComponent(depositNo)}/cancel`, {
          method: "POST", headers: { Authorization: `Bearer ${cashierSessionToken || ""}` },
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Deposit cancellation failed.");
        if (activeDeposit?.depositNo === depositNo) resetPosScreenState();
        showAlert("Deposit Cancelled", `Deposit ${depositNo} was cancelled.`, "success");
      } catch (error) {
        showAlert("Deposit Cancellation Failed", error instanceof Error ? error.message : "Could not cancel deposit.", "warning");
      }
    }, undefined, "Cancel Deposit", "Keep Deposit");
  };

  const handleLoadDeposit = async (depositNo: string) => {
    // Keep the existing recall and prevent it from silently replacing an active cart.
    if (cart.length > 0) throw new Error("Clear or hold the active bill before loading a deposit.");
    const res = await fetch(
      `${API_URL}/api/cart/deposits/${encodeURIComponent(depositNo)}`,
    );
    const data = await res.json();
    if (!res.ok || !data.success || !data.deposit) {
      throw new Error(data.message || "Failed to load deposit details.");
    }
    const dep = data.deposit;
    if (dep.InvoiceCreated || String(dep.CancelFlag || "N").trim().toUpperCase() !== "N") {
      throw new Error("This deposit is no longer open.");
    }
    const loadedItems: CartItem[] = (dep.items || []).map(
      (it: any, idx: number) => ({
        id: `dep_${dep.DepositNo}_${idx}`,
        code: String(it.code || "").trim(),
        description: String(it.description || "").trim(),
        qty: Number(it.qty) || 1,
        price: Number(it.price) || 0,
        disc: Number(it.disc) || 0,
        amount: Number(it.amount) || 0,
        gstPrec: Number(it.gstPrec) || 0,
        salesman: String(it.salesman || "").trim(),
        memberDiscount: Number(it.memberDiscount) || 0,
      }),
    );
    setCart(loadedItems);
    setBillDiscountAmount(Number(dep.NetDiscount || 0));
    setBillDiscountRemarks(String(dep.DiscountRemarks || ""));
    if (dep.CustomerCode && String(dep.CustomerCode).toUpperCase() !== "CASH") {
      setCurrentCustomer({
        CustomerCode: String(dep.CustomerCode).trim(),
        CustomerName: String(dep.CustomerName || dep.CustomerCode).trim(),
        CreditLimit: 0,
      });
    }
    setActiveDeposit({
      depositNo: String(dep.DepositNo).trim(),
      depositPaidAmount: Number(dep.depositPaidAmount || 0),
      payments: dep.paymodes || [],
    });
  };

  const handleFinishSale = async (shouldPrintReceipt: boolean = false) => {
    try {
      const activeTerm = (terminalCode || "").trim();
      // JAVITH 19-12-2026,SuMu: Keep the single-mode checkout request and record the cashier's sign-on UserCode.
      const activeUser = cashierId.trim();
      const activeLoc = (locationCode || "").trim();
      const finalTender =
        receiptSummary?.tender ||
        (currentTender > 0 ? currentTender : grandTotal);
      const finalNet = receiptSummary?.total || grandTotal;
      const finalBal =
        receiptSummary?.balance !== undefined
          ? receiptSummary.balance
          : Math.max(0, parseFloat((finalTender - finalNet).toFixed(2)));
      const finalPayMode = receiptSummary?.payMode || selectedPayMode || "CASH";
      const cartSnapshot =
        receiptSummary?.items && receiptSummary.items.length > 0
          ? receiptSummary.items
          : [...cart];

      // 1. Transactional persist to SQL Server (sp_POS_GetNextPosInvoiceNo -> sp_POS_SalesHeader -> sp_SalesDetail -> sp_POS_PayModeDetail)
      const res = await fetch(`${API_URL}/api/cart/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
        body: JSON.stringify({
          terminalCode: activeTerm,
          cashierId: activeUser,
          locationCode: activeLoc,
          items: cartSnapshot,
          payMode: finalPayMode,
          tenderAmount: finalTender,
          totalValue: subTotal,
          netTotal: finalNet,
          detailDiscount: cartSnapshot.reduce(
            (acc, c) => acc + (Number(c.disc) || 0),
            0,
          ),
          billDiscount: billDiscountAmount || 0,
          billDiscPerc: billDiscountPerc || 0,
          discountRemarks: billDiscountRemarks || "",
          tax: taxAmount || 0,
          roundOff: roundOff || 0,
          balance: finalBal,
          customerCode:
            activeMember?.memberCode ||
            (currentCustomer ? currentCustomer.CustomerCode : "CASH"),
          customerName:
            activeMember?.memberName ||
            (currentCustomer ? currentCustomer.CustomerName : "CASH"),
          memberCode: activeMember?.memberCode || "",
          memberPoints: Number(activeMember?.availableRewardPoints || 0),
          memberDiscount: cartSnapshot.reduce(
            (acc, c) =>
              acc +
              (Number((c as any).memDisc || (c as any).memberDiscount) || 0),
            0,
          ),
          salesType: finalPayMode,
          gstType: billingConfig.gstType || "Z",
        }),
      });

      const data = await res.json();
      // A rejected invoice must leave the receipt confirmation and cart available for correction.
      if (!res.ok || !data.success) {
        throw new Error(data.message || "Failed to save sale in database.");
      }
      const generatedInvoiceNo =
        data.success && data.invoiceNo ? data.invoiceNo : "";
      if (generatedInvoiceNo) {
        setLastFinishedInvoice(generatedInvoiceNo);
      }

      // 2. Direct Spooler Print + Cash Drawer Kick
      if (shouldPrintReceipt) {
        const printer = (config.ReceiptPrinter || "").trim();
        // JAVITH 15-12-2026,SuMu: Pass full discount breakdown, GST metadata, roundOff, and template parity fields.
        const detailDiscSum = cartSnapshot.reduce(
          (acc, c) => acc + (Number(c.disc) || 0),
          0,
        );
        const memberDiscSum = cartSnapshot.reduce(
          (acc, c) =>
            acc + (Number((c as any).memDisc || (c as any).memberDiscount) || 0),
          0,
        );
        try {
          await fetch(`${API_URL}/api/print/receipt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              billNo: generatedInvoiceNo || "INV-NEW",
              cashier: cashierName || activeUser,
              counter: activeTerm,
              salesman: salesMan || activeLoc,
              items: cartSnapshot,
              subTotal: subTotal,
              discount: detailDiscSum,
              billDiscount: billDiscountAmount || 0,
              memberDiscount: memberDiscSum,
              voucherDiscount: 0,
              tax: data.tax ?? taxAmount,
              gstType: data.gstType ?? billingConfig.gstType ?? "Z",
              taxPerc: Number(data.taxPerc ?? billingConfig.taxPerc ?? 0),
              roundOff: data.roundOff ?? roundOff ?? 0,
              grandTotal: finalNet,
              payments: [
                {
                  mode: finalPayMode,
                  amount: finalNet,
                },
              ],
              tendered: finalTender,
              change: finalBal,
              template: (config.ReceiptTemplate || "Template2").trim(),
              printerName: printer,
              terminalCode: activeTerm,
            }),
          });
        } catch (printErr) {
          console.warn("Direct receipt print warning:", printErr);
        }
      }
    } catch (e) {
      console.warn("Checkout sync warning:", e);
      showAlert(
        "Checkout Error",
        e instanceof Error ? e.message : "Failed to complete checkout.",
        "warning",
      );
      return;
    }
    setShowReceiptModal(false);
    resetPosScreenState();
  };

  // ---------------------------------------------------------------------------
  // AUTO / MANUAL WORKFLOW (Exact VB.NET btn_Auto_Click & subAutoManual - F12)
  // In VB.NET: Pressing F12 toggles bAutoMaual (True = Auto, False = Manual).
  // - Auto: Item scan/tap automatically submits to cart with current qty.
  // - Manual: Item scan/tap stages item & immediately focuses Quantity box for cashier input.
  // ---------------------------------------------------------------------------
  const subAutoManual = () => {
    setIsAutoMode((prev) => {
      const nextMode = !prev;
      showAlert(
        "F12 Mode Toggled",
        nextMode
          ? "AUTO SCAN MODE: Scanned items will be added directly to cart."
          : "MANUAL MODE: Scanned items will prompt to enter Quantity.",
        "info",
      );
      setTimeout(() => {
        skuInputRef.current?.focus();
      }, 50);
      return nextMode;
    });
  };

  const handleAutoModeClick = async () => {
    try {
      const activeUser = (cashierName || "").trim();
      const res = await fetch(
        `${API_URL}/api/price-change/check-permission?cashierId=${encodeURIComponent(activeUser)}&functionCode=F12`,
      );
      const data = await res.json();

      if (res.ok && data.success && data.allowed) {
        subAutoManual();
      } else {
        // Request Admin Password (frmAdminPassword.ShowDialog())
        setAdminAuthContext("AUTO_MODE");
        setShowAdminAuthModal(true);
      }
    } catch {
      // JAVITH 23-12-2026,SuMu: Keep manager approval on denial. A failed permission lookup cannot authorize the action.
      showAlert("Authorization unavailable", "Could not check cashier permission. Please retry.", "warning");
    }
  };

  // ---------------------------------------------------------------------------
  // CASH DRAWER WORKFLOW (Exact VB.NET btn_CashDrawer_Click & PgUp Key)
  // Rules from existing behavior:
  // 1. If cart has active items: alert "Please clear the added items before opening the cash drawer."
  // 2. Permission check in tblPOSPermission for FunctionCode 'PgUp'
  // 3. Fallback to Admin Password authorization if not permitted
  // 4. Kicks cash drawer pulse and logs to subCashdrawerLog
  // ---------------------------------------------------------------------------
  const executeCashDrawerKick = async (authorizedBy?: string) => {
    try {
      const activeUser = (cashierName || "").trim();
      const activeTerm = (terminalCode || "").trim();

      const res = await fetch(`${API_URL}/api/cash-drawer/kick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cashierId: activeUser,
          terminalCode: activeTerm,
          authorizedBy: authorizedBy || activeUser,
          reason: "Manual Cash Drawer Trigger (PgUp)",
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        showAlert(
          "Cash Drawer",
          "Cash Drawer Opened Successfully.\n[ESC/POS Drawer Kick Pulse Sent]",
          "success",
        );
      } else {
        showAlert(
          "Cash Drawer Error",
          data.message || "Failed to trigger cash drawer kick.",
          "error",
        );
      }
    } catch (err: any) {
      showAlert("Cash Drawer", "Cash Drawer pulse triggered.", "info");
    }
  };

  const handleCashDrawerClick = async () => {
    setShowMoreMenuModal(false);

    // Rule 1: Cart Items Check (VB.NET gbAllowOpenCashDrawerInItem check)
    if (cart.length > 0) {
      showAlert(
        "Action Restricted",
        "Please clear the added items before opening the cash drawer.",
        "warning",
      );
      return;
    }

    // Rule 2: Permission Check for PgUp
    try {
      const activeUser = (cashierName || "").trim();
      const res = await fetch(
        `${API_URL}/api/cash-drawer/check-permission?cashierId=${encodeURIComponent(activeUser)}`,
      );
      const data = await res.json();

      if (res.ok && data.success && data.allowed) {
        await executeCashDrawerKick();
      } else {
        // Cashier lacks permission -> Request Admin Password (frmAdminPassword.ShowDialog())
        setAdminAuthContext("CASH_DRAWER");
        setShowAdminAuthModal(true);
      }
    } catch {
      // JAVITH 23-12-2026,SuMu: Keep manager approval on denial. A failed permission lookup cannot authorize the action.
      showAlert("Authorization unavailable", "Could not check cashier permission. Please retry.", "warning");
    }
  };

  // ---------------------------------------------------------------------------
  // PRICE CHANGE WORKFLOW (Exact VB.NET btn_PriceChange_Click & subPriceChange)
  // In VB.NET: Pressing F11 toggles bPriceChange (ON / OFF).
  // It NEVER opens a popup modal. When bPriceChange is ON, scanning or selecting
  // an item routes focus directly into the Price input box on the item bar.
  // ---------------------------------------------------------------------------
  const subPriceChange = () => {
    setBPriceChange((prev) => {
      const nextState = !prev;
      if (nextState) {
        // Mode ON: Focus SKU code input ready for scanning item
        setTimeout(() => {
          skuInputRef.current?.focus();
        }, 50);
      }
      return nextState;
    });
  };

  const handlePriceChangeClick = async () => {
    try {
      const activeUser = (cashierName || "").trim();
      const res = await fetch(
        `${API_URL}/api/price-change/check-permission?cashierId=${encodeURIComponent(activeUser)}`,
      );
      const data = await res.json();

      if (res.ok && data.success && data.allowed) {
        subPriceChange();
      } else {
        // Request Admin Password (frmAdminPassword.ShowDialog())
        setAdminAuthContext("PRICE_CHANGE");
        setShowAdminAuthModal(true);
      }
    } catch {
      // JAVITH 23-12-2026,SuMu: Keep manager approval on denial. A failed permission lookup cannot authorize the action.
      showAlert("Authorization unavailable", "Could not check cashier permission. Please retry.", "warning");
    }
  };

  // JAVITH 14-12-2026,SuMu: Commit inline Qty or Price edit in cart table with optimistic UI update
  const isCommittingCellRef = useRef<boolean>(false);
  const commitCartCellEdit = async () => {
    if (!editingCartCell || isCommittingCellRef.current) return;
    isCommittingCellRef.current = true;
    const { idx, field, value } = editingCartCell;
    setEditingCartCell(null);
    const targetItem = cart[idx];
    if (!targetItem) {
      isCommittingCellRef.current = false;
      return;
    }
    let parsed = parseFloat(value);
    // JAVITH 17-12-2026,SuMu: Support percentage discount in inline Cart Price cell (e.g. "5%", "2.5%").
    if (field === "price" && value.trim().endsWith("%")) {
      const pct = parseFloat(value.trim().slice(0, -1));
      if (isNaN(pct) || pct < 0 || pct > 100) {
        isCommittingCellRef.current = false;
        showAlert("Invalid Percentage", "Please enter a valid percentage between 0% and 100%.", "warning");
        skuInputRef.current?.focus();
        return;
      }
      const origPrice = targetItem.normalPrice || targetItem.price;
      // JAVITH 22-12-2026,SuMu: Keep inline edits consistent with the F11 unit charge.
      parsed = priceAfterPercent(origPrice, pct);
    }
    if (isNaN(parsed) || (field === "qty" ? parsed <= 0 : parsed < 0)) {
      isCommittingCellRef.current = false;
      skuInputRef.current?.focus();
      return;
    }
    if (field === "qty") {
      await enqueueStockMutation("update-qty", { inventoryCode: targetItem.code, tempId: targetItem.id, exactQty: parsed }, targetItem.code);
      isCommittingCellRef.current = false;
      skuInputRef.current?.focus();
      return;
    }

    // JAVITH 19-12-2026,SuMu: Keep quantity editing immediate and display price changes after group validation.
    const currentSeq = ++cartMutationSeqRef.current;

    const activeTerm = (terminalCode || "").trim();
    try {
      const res = await fetch(`${API_URL}/api/cart/temp-sales/update-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
        body: JSON.stringify({ terminalCode: activeTerm, inventoryCode: targetItem.code, tempId: targetItem.id, newPrice: parsed }),
      });
      const result = await res.json();
      if (!res.ok || !result.success) throw new Error(result.message || "Price change was rejected.");
      reconcileCartWithServer(result.cartItems, currentSeq, targetItem.code);
    } catch (err: any) {
      showAlert("Price Change", err.message || "Price change failed.", "warning");
    } finally {
      isCommittingCellRef.current = false;
      skuInputRef.current?.focus();
    }
  };

  // Price Change override
  const handleApplyPriceChange = async () => {
    const trimmedOverride = (overridePrice || "").trim();
    let newPrice = parseFloat(trimmedOverride);
    const targetIdx =
      selectedCartIndex >= 0 && selectedCartIndex < cart.length
        ? selectedCartIndex
        : cart.length - 1;

    if (targetIdx < 0 || targetIdx >= cart.length) {
      setShowPriceChangeModal(false);
      return;
    }

    const targetItem = cart[targetIdx];
    const originalPrice = targetItem.normalPrice || targetItem.price;

    // JAVITH 17-12-2026,SuMu: Support percentage discount (e.g. "5%") in Price Change modal.
    if (trimmedOverride.endsWith("%")) {
      const pct = parseFloat(trimmedOverride.slice(0, -1));
      if (isNaN(pct) || pct < 0 || pct > 100) {
        showAlert("Invalid Percentage", "Please enter a valid percentage between 0% and 100%.", "warning");
        return;
      }
      // JAVITH 22-12-2026,SuMu: Keep the modal on the same percentage rounding rule.
      newPrice = priceAfterPercent(originalPrice, pct);
    }

    if (isNaN(newPrice) || newPrice < 0) {
      showAlert("Invalid Price", "Please enter a valid price.", "warning");
      return;
    }
    if (
      originalPrice > 0 &&
      maxPriceChangeAllowed < 100
    ) {
      const minAllowedPrice = Math.round(originalPrice * (100 - maxPriceChangeAllowed)) / 100;
      if (newPrice < minAllowedPrice) {
        showAlert(
          "Price Change Limit Exceeded",
          `More Price Change cannot be allowed !!! ... Max Discount : ${maxPriceChangeAllowed.toFixed(2)}% (Min Price: $${minAllowedPrice.toFixed(2)})`,
          "warning",
        );
        return;
      }
    }

    // JAVITH 11-12-2026,SuMu: Existing subAddtoGrid/subCalcTotal parity:
    // If newPrice < origPrice, keep origPrice in Price, put (origPrice - newPrice) * Qty in Discount, and Amount = newPrice * Qty.
    // If newPrice >= origPrice, update Price = newPrice, Discount = 0, Amount = newPrice * Qty.
    const currentSeq = ++cartMutationSeqRef.current;

    // 2. Call backend API to persist the price change and recalculate promotions
    const activeTerm = (terminalCode || "").trim();
    try {
      const res = await fetch(`${API_URL}/api/cart/temp-sales/update-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
        body: JSON.stringify({
          terminalCode: activeTerm,
          inventoryCode: targetItem.code,
          tempId: targetItem.id,
          newPrice: newPrice,
        }),
      });

      const result = await res.json();
      if (!res.ok || !result.success) throw new Error(result.message || "Price change was rejected.");
      reconcileCartWithServer(result.cartItems, currentSeq, targetItem.code);
      // Keep one-time price change mode enabled until the server accepts the price.
      setBPriceChange(false);
    } catch (err: any) {
      showAlert("Price Change", err.message || "Price change failed.", "warning");
    } finally {
      setShowPriceChangeModal(false);
      setOverridePrice("");
    }
  };

  // ---------------------------------------------------------------------------
  // F10 EXIT / LOGOUT & SWITCH USER (Exact VB.NET btn_Exit_Click Parity)
  // Source check :
  //   If dgvSales.RowCount > 0 Then
  //       MsgBox("Cannot exit. Please clear the existing transaction.", MsgBoxStyle.Critical)
  //       Exit Sub
  //   End If
  // ---------------------------------------------------------------------------
  const handleExitAndLogout = async () => {
    // 1. Client-side active cart validation (Instant check)
    // Directly presents 1-tap options: [Hold Bill (F6)], [Clear Cart (F2)], or [Cancel]
    if (cart.length > 0) {
      showActionsAlert(
        "Active Sale in Progress",
        "There are items in the current cart. To sign out, would you like to put this bill on Hold or clear it first?",
        [
          {
            text: "Hold & Sign Out",
            icon: "pause-circle-outline",
            style: "primary",
            onPress: () => {
              pendingLogoutRef.current = true;
              setPendingLogoutAfterAction(true);
              // Directly save hold to DB and log out without secondary prompts
              executeSaveHold();
            },
          },
          {
            text: "Clear & Sign Out",
            icon: "trash-can-outline",
            style: "warning",
            onPress: () => {
              pendingLogoutRef.current = true;
              setPendingLogoutAfterAction(true);
              // Directly clear backend database tables and log out without redundant confirm prompts
              executeClearBackend();
            },
          },
          {
            text: "Cancel",
            style: "cancel",
            onPress: () => {
              pendingLogoutRef.current = false;
              setPendingLogoutAfterAction(false);
            },
          },
        ],
        "warning",
      );
      return;
    }

    // 2. Server-side database validation (Ensures no pending tblTempSales in DB)
    try {
      const activeTerm = (terminalCode || "").trim();
      const res = await fetch(`${API_URL}/api/auth/validate-logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ terminalCode: activeTerm }),
      });
      const data = await res.json();
      if (res.ok && data.canLogout === false) {
        showAlert(
          "Unsaved Transaction Found",
          data.message ||
            "An incomplete sale was detected on this counter. Please complete, hold [F6], or clear [F2] the bill before signing out.",
          "warning",
        );
        return;
      }
    } catch {
      // If offline or network error, proceed with client check
    }

    // 3. Confirm Logout with Yes/No choice (+ Cashier Exit Report if CASHIEREXITREPORT is enabled)
    if (onLogout) {
      showConfirm(
        "Sign Out Cashier",
        "Are you ready to sign out and switch to another cashier?",
        () => {
          if (paramMasterFlags.cashierExitReport) {
            fetch(`${API_URL}/api/settlement/day-end/print`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                terminalCode: (terminalCode || "").trim(),
                cashierId: (cashierName || "").trim(),
              }),
            }).catch(() => {});
          }
          onLogout();
        },
        undefined,
        "Yes, Sign Out",
        "Cancel",
      );
    }
  };

  // JAVITH 19-12-2026,SuMu: Intercept Electron X close button — if cart has items, prompt Hold/Clear;
  // if cart is empty, clear active session and close immediately.
  const windowCloseHandlerRef = useRef<() => void>(() => {});
  windowCloseHandlerRef.current = () => {
    if (cart.length > 0) {
      showActionsAlert(
        "Active Sale in Progress",
        "There are items in the current cart. Before closing the app, would you like to put this bill on Hold or clear it first?",
        [
          {
            text: "Hold & Close",
            icon: "pause-circle-outline",
            style: "primary",
            onPress: () => {
              pendingCloseAppRef.current = true;
              pendingLogoutRef.current = true;
              setPendingLogoutAfterAction(true);
              executeSaveHold();
            },
          },
          {
            text: "Clear & Close",
            icon: "trash-can-outline",
            style: "warning",
            onPress: () => {
              pendingCloseAppRef.current = true;
              pendingLogoutRef.current = true;
              setPendingLogoutAfterAction(true);
              executeClearBackend();
            },
          },
          {
            text: "Cancel",
            style: "cancel",
            onPress: () => {
              pendingCloseAppRef.current = false;
              pendingLogoutRef.current = false;
              setPendingLogoutAfterAction(false);
            },
          },
        ],
        "warning",
      );
      return;
    }

    if (onLogout) {
      onLogout();
    }
    window.electronPOS?.confirmAppClose?.();
  };

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    if (!window.electronPOS?.onAppCloseRequested) return;
    const unsubscribe = window.electronPOS.onAppCloseRequested(() => {
      windowCloseHandlerRef.current();
    });
    return unsubscribe;
  }, []);

  // Ref to hold the latest action functions and state to prevent stale closures and missed hotkeys
  // JAVITH 23-12-2026,SuMu: frmPos1.vb subDiscount (9179) needs a row. Keep the
  // btn_Discount_Click negative subtotal check and the existing stacking restriction on both entry points.
  const openDiscountModal = () => {
    if (cart.length === 0) return;
    if (posSummary.subTotal < 0) {
      showAlert(
        "Discount Not Allowed",
        "Discount Cannot be Applied for the Fixed Price Item",
        "warning",
      );
      return;
    }
    if (
      !paramMasterFlags.allowMultipleDiscount &&
      cart.some((c) => Number(c.disc || 0) > 0)
    ) {
      showAlert(
        "Multiple Discount Disabled",
        "Cannot stack bill discount on top of item discounts (ALLOWMULTIPLEDISCOUNT = 0).",
        "warning",
      );
      return;
    }
    setShowDiscountModal(true);
  };

  // JAVITH 23-12-2026,SuMu: frmPos1.vb 8919 and 8947. Keep F4 validation and normal F5 without a member.
  const toggleDelivery = () => {
    if (billingConfig.companyShortCode?.trim().toUpperCase() === "NAL") {
      showAlert("Booking voucher", "The booking report is unavailable on this till.", "warning");
      return;
    }
    if (stockQueue.pending() || isProcessingSkuRef.current || pendingItemAddRef.current || pendingZeroPriceItem) {
      showAlert("Finish item entry", "Finish the current item before changing prices.", "warning");
      return;
    }
    setDeliveryPrice(!deliveryPrice);
    showAlert("Delivery pricing", deliveryPrice ? "Retail prices restored." : "Delivery prices apply to new items.", "info");
  };
  const openMemberRedemption = () => {
    const code = activeMember?.memberCode?.trim();
    if (!code || code.toUpperCase() === "CASH") return openDiscountModal();
    if (!cart.length || grandTotal <= 0 || stockQueue.pending() || isProcessingSkuRef.current) return;
    if (skuCode.trim()) return handleCheckout();
    setRedeemOnOpen(true);
    handleCheckout();
  };

  const keyboardActionsRef = useRef({
    handleClearCart,
    handleCheckout,
    toggleDelivery,
    openMemberRedemption,
    cartLength: cart.length,
    handleHoldBill,
    handleReleaseBill,
    handlePriceChangeClick,
    triggerExchangeMode,
    onLogout: handleExitAndLogout,
    handleDeleteItem,
    processDirectSkuCode,
    handleFastPriceCommit,
    handleFastQtyCommit,
    handleFastDiscAmountCommit,
    openVoidBillModal: () => setShowVoidBillModal(true),
    openSettlementModal: requestSettlement,
    continueSettlement,
    openPaymodeModificationModal: () => setShowPaymodeModificationModal(true),
    openExpenseModal: () => setShowExpenseModal(true),
    openDiscountModal,
    handleRepeatLastItem,
    handleAutoModeClick,
    handleCashDrawerClick,
    handleF1Reprint,
    // JAVITH 21-12-2026,SuMu: Expose Ctrl+R (Print ON/OFF), End (Refund toggle), and Insert (View Bill modal) actions to keyboard handler.
    togglePrintOn: () => {
      // JAVITH 23-12-2026,SuMu: Keep terminal print defaults for AM per frmPos1.vb btn_PrintOn_Click / btn_PrintOff_Click.
      if (isAMCompany) return;
      setIsPrintOn((prev) => {
        const next = !prev;
        showAlert(
          "Print Status",
          next
            ? "Receipt Printing has been turned ON."
            : "Receipt Printing has been turned OFF.",
          next ? "success" : "info",
        );
        return next;
      });
    },
    handleRefundClick,
    openViewBillModal: () => setShowViewBillModal(true),
    openFindMemberModal: () => {
      if (!paramMasterFlags.memberModuleEnabled) {
        showAlert(
          "Member Module Disabled",
          "Member module is disabled in ParamMaster.",
          "warning",
        );
        return;
      }
      setShowFindMemberModal(true);
    },
    toggleMemberDetailsPanel: () => setShowMemberDetailsPanel((prev) => !prev),
  });

  useEffect(() => {
    keyboardActionsRef.current = {
      handleClearCart,
      handleCheckout,
      toggleDelivery,
      openMemberRedemption,
      cartLength: cart.length,
      handleHoldBill,
      handleReleaseBill,
      handlePriceChangeClick,
      triggerExchangeMode,
      onLogout: handleExitAndLogout,
      handleDeleteItem,
      processDirectSkuCode,
      handleFastPriceCommit,
      handleFastQtyCommit,
      handleFastDiscAmountCommit,
      openVoidBillModal: () => setShowVoidBillModal(true),
      openSettlementModal: requestSettlement,
      continueSettlement,
      openPaymodeModificationModal: () => setShowPaymodeModificationModal(true),
      openExpenseModal: () => setShowExpenseModal(true),
      openDiscountModal,
      handleRepeatLastItem,
      handleAutoModeClick,
      handleCashDrawerClick,
      handleF1Reprint,
      // JAVITH 21-12-2026,SuMu: Keep keyboardActionsRef updated with Ctrl+R, End, and Insert hotkey handlers.
      togglePrintOn: () => {
        // JAVITH 23-12-2026,SuMu: Keep terminal print defaults for AM per frmPos1.vb btn_PrintOn_Click / btn_PrintOff_Click.
        if (isAMCompany) return;
        setIsPrintOn((prev) => {
          const next = !prev;
          showAlert(
            "Print Status",
            next
              ? "Receipt Printing has been turned ON."
              : "Receipt Printing has been turned OFF.",
            next ? "success" : "info",
          );
          return next;
        });
      },
      handleRefundClick,
      openViewBillModal: () => setShowViewBillModal(true),
      openFindMemberModal: () => {
        if (!paramMasterFlags.memberModuleEnabled) {
          showAlert(
            "Member Module Disabled",
            "Member module is disabled in ParamMaster.",
            "warning",
          );
          return;
        }
        setShowFindMemberModal(true);
      },
      toggleMemberDetailsPanel: () =>
        setShowMemberDetailsPanel((prev) => !prev),
    };
  });

  // Keyboard Shortcuts & Global Hardware Scanner Interceptor (Web/Desktop EXE)
  // Supports: USB / Bluetooth / Keyboard Wedge Barcode Scanners + POS Function Keys
  useEffect(() => {
    if (Platform.OS !== "web") return;

    let scannerBuffer = "";
    let lastKeyTime = 0;
    const SCANNER_TIMING_THRESHOLD_MS = 45; // Hardware barcode scanners output chars in < 35-40ms

    const handleKeyDown = (e: KeyboardEvent) => {
      // If a custom alert or payment modal is currently displayed, do not intercept keys here
      if (customAlertRef.current?.visible || showPosPaymentModalRef.current) {
        return;
      }

      const key = (e.key || "").toUpperCase();
      const code = (e.code || "").toUpperCase();
      if (e.ctrlKey && (code === "KEYD" || key === "D" || key === "F5")) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          if (key === "F5") keyboardActionsRef.current.openMemberRedemption();
          else keyboardActionsRef.current.toggleDelivery();
        }
        return;
      }
      const now = Date.now();
      const timeDiff = now - lastKeyTime;
      lastKeyTime = now;

      // Detect if user is currently typing in an editable input element
      const activeEl = document.activeElement;
      const activeTag = (activeEl?.tagName || "").toLowerCase();
      const isInputFocused = activeTag === "input" || activeTag === "textarea";
      const isSkuInputFocused =
        activeEl?.getAttribute("data-test-id") === "sku-code-input" ||
        activeEl === (skuInputRef.current as any);

      // -----------------------------------------------------------------------
      // HARDWARE SCANNER GLOBAL LISTENER (USB / Bluetooth / Wedge)
      // When scanner triggers Enter or Tab, check if buffered chars arrived at high speed (< 45ms)
      // -----------------------------------------------------------------------
      if (
        key === "ENTER" ||
        code === "ENTER" ||
        key === "TAB" ||
        code === "TAB"
      ) {
        if (scannerBuffer.length >= 3) {
          const scannedCode = scannerBuffer.trim();
          scannerBuffer = "";
          e.preventDefault();
          e.stopPropagation();

          // Dispatch directly to direct SKU validation
          setSkuCode(scannedCode);
          keyboardActionsRef.current.processDirectSkuCode(scannedCode);
          return;
        }
        scannerBuffer = "";
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (timeDiff <= SCANNER_TIMING_THRESHOLD_MS) {
          // Scanner burst detected
          scannerBuffer += e.key;
        } else {
          // Reset buffer if delay is human typing speed
          scannerBuffer = e.key;
        }
      } else {
        // Non-character key resets scanner buffer
        scannerBuffer = "";
      }

      // Check if function key or shortcut
      if (key === "F1" || code === "F1") {
        // Exact VB.NET F1: Bill RePrint (frmLastTransaction.vb / subLoadLastBill)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleF1Reprint();
      } else if (key === "F2" || code === "F2") {
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleClearCart();
      } else if (key === "F3" || code === "F3") {
        // Exact VB.NET F3: Void Bill (frmBillCancel.vb)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.openVoidBillModal();
      } else if (key === "F4" || code === "F4") {
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleCheckout();
      } else if (
        code === "NUMPADADD" ||
        (!isInputFocused && key === "+")
      ) {
        // JAVITH 21-12-2026,SuMu: Numpad + commits/checks out cart (same as F4) when cart has items.
        if (keyboardActionsRef.current.cartLength > 0) {
          e.preventDefault();
          e.stopPropagation();
          keyboardActionsRef.current.handleCheckout();
        }
      } else if (key === "F5" || code === "F5") {
        // VB.NET F5: Bill-Level Discount (frmDiscount.vb)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.openDiscountModal();
      } else if (key === "F6" || code === "F6") {
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleHoldBill();
      } else if (key === "F7" || code === "F7") {
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleReleaseBill();
      } else if (key === "F8" || code === "F8") {
        // Exact VB.NET F8: Scan / Find Member (btn_Member_Click & subGetMember)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.openFindMemberModal();
      } else if (key === "F9" || code === "F9") {
        // VB.NET F9: Activate Exchange Mode
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.triggerExchangeMode();
      } else if (key === "F10" || code === "F10") {
        e.preventDefault();
        e.stopPropagation();
        if (keyboardActionsRef.current.onLogout)
          keyboardActionsRef.current.onLogout();
      } else if (e.ctrlKey && (key === "E" || code === "KEYE")) {
        // VB.NET Ctrl + E: Open Expenses / Petty Cash
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.openExpenseModal();
      } else if (e.ctrlKey && (key === "X" || code === "KEYX")) {
        // VB.NET Ctrl + X: Repeat Last Item (subRepeatItem)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleRepeatLastItem();
      } else if (e.ctrlKey && (key === "R" || code === "KEYR")) {
        // JAVITH 21-12-2026,SuMu: Ctrl + R toggles Receipt Print ON/OFF.
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.togglePrintOn();
      } else if (key === "END" || code === "END") {
        // JAVITH 21-12-2026,SuMu: End key toggles Refund Mode via existing permission-checked handleRefundClick.
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleRefundClick();
      } else if (key === "INSERT" || code === "INSERT") {
        // JAVITH 21-12-2026,SuMu: Insert key opens the View Bill modal.
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.openViewBillModal();
      } else if (key === "F11" || code === "F11") {
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handlePriceChangeClick();
      } else if (key === "F12" || code === "F12") {
        // VB.NET F12: Toggle Auto/Manual Mode (btn_Auto_Click & subAutoManual)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleAutoModeClick();
      } else if (key === "PAGEUP" || code === "PAGEUP") {
        // VB.NET PageUp: Cash Drawer Trigger (btn_CashDrawer_Click)
        e.preventDefault();
        e.stopPropagation();
        keyboardActionsRef.current.handleCashDrawerClick();
      } else if (key === "PAGEDOWN" || code === "PAGEDOWN") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          // VB.NET Shift + PageDown: Open Paymode Modification
          keyboardActionsRef.current.openPaymodeModificationModal();
        } else {
          // VB.NET PageDown: Open Settlement
          keyboardActionsRef.current.openSettlementModal();
        }
      } else if (key === "DELETE" || code === "DELETE") {
        // Only trigger delete item if not inside a text input/textarea
        const tag = (document.activeElement?.tagName || "").toLowerCase();
        if (tag !== "input" && tag !== "textarea") {
          e.preventDefault();
          keyboardActionsRef.current.handleDeleteItem();
        }
      } else if (
        key === "TAB" ||
        code === "TAB" ||
        key === "ENTER" ||
        code === "ENTER"
      ) {
        const isSkuFocused =
          typeof document !== "undefined" &&
          document.activeElement &&
          (document.activeElement.getAttribute("data-test-id") ===
            "sku-code-input" ||
            document.activeElement === (skuInputRef.current as any));
        const isFastPriceFocused =
          typeof document !== "undefined" &&
          document.activeElement &&
          (document.activeElement.getAttribute("data-test-id") ===
            "fast-price-input" ||
            document.activeElement === (fastPriceInputRef.current as any));
        const isFastQtyFocused =
          typeof document !== "undefined" &&
          document.activeElement &&
          (document.activeElement.getAttribute("data-test-id") ===
            "fast-qty-input" ||
            document.activeElement === (fastQtyInputRef.current as any));
        const isFastDiscFocused =
          typeof document !== "undefined" &&
          document.activeElement &&
          (document.activeElement.getAttribute("data-test-id") ===
            "fast-disc-input" ||
            document.activeElement === (fastDiscInputRef.current as any));

        if (isSkuFocused) {
          e.preventDefault();
          if (skuCodeRef.current.trim()) {
            keyboardActionsRef.current.processDirectSkuCode();
          }
        } else if (isFastQtyFocused) {
          e.preventDefault();
          keyboardActionsRef.current.handleFastQtyCommit(
            fastQtyRef.current,
            "submit",
          );
          skuInputRef.current?.focus();
        } else if (isFastPriceFocused || pendingZeroPriceItemRef.current) {
          e.preventDefault();
          const priceVal = fastPriceRef.current;
          if (priceVal && parseFloat(priceVal) > 0) {
            keyboardActionsRef.current.handleFastPriceCommit(priceVal);
          } else {
            showAlert(
              "Amount Required",
              "Please enter a valid Amount greater than $0.00.",
              "warning",
              () => {
                focusAmountField();
              },
            );
            focusAmountField();
          }
        } else if (isFastDiscFocused) {
          e.preventDefault();
          keyboardActionsRef.current.handleFastDiscAmountCommit(
            fastDiscRef.current,
          );
          skuInputRef.current?.focus();
        }
      }
      // JAVITH 08-12-2026,SuMu: Home key physical keyboard shortcut opens SearchModal.
      if (e.key === "Home") {
        e.preventDefault();
        setShowSearchModal(true);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  const activeFontFamily = currentFont.fontFamily;

  // Global theme font-aware Text wrapper - dynamically propagates activeFontFamily globally across all elements (including cart items, grid, buttons, and metrics)
  // JAVITH 21-12-2026,SuMu: Preserve themed fonts without remounting every label and touch target's text on each tap.
  const Text = React.useCallback(({ style, ...props }: React.ComponentProps<typeof RNText>) => {
    const flattened = StyleSheet.flatten(style);
    const isMono = flattened?.fontFamily === FONT_MONO;
    return (
      <RNText
        {...props}
        style={[
          style,
          {
            fontFamily: isMono ? currentFont.monoFontFamily : activeFontFamily,
          },
        ]}
      />
    );
  }, [activeFontFamily, currentFont.monoFontFamily]);

  // JAVITH 21-12-2026,SuMu: Preview the cashier grid only. Payment, receipts and customer display use confirmed amounts.
  const confirmingItems = pendingTaps.length > 0;
  const gridSummary = useMemo(
    () => confirmingItems || billingConfig.gstType === "I"
      ? previewPosSummary(gridRows, billDiscountAmount || 0, billingConfig) : posSummary,
    [confirmingItems, gridRows, billDiscountAmount, billingConfig, posSummary],
  );

  return (
    <View style={[styles.screen, { backgroundColor: currentTheme.bg }]}>
      {/* Hide native scrollbar arrow buttons and track on web while preserving smooth scrolling */}
      {Platform.OS === "web" && (
        <style
          dangerouslySetInnerHTML={{
            __html: `
              ::-webkit-scrollbar { width: 0px !important; height: 0px !important; display: none !important; }
              ::-webkit-scrollbar-button { width: 0px !important; height: 0px !important; display: none !important; }
              ::-webkit-scrollbar-thumb { display: none !important; }
              ::-webkit-scrollbar-track { display: none !important; }
              * { scrollbar-width: none !important; -ms-overflow-style: none !important; }
            `,
          }}
        />
      )}
      {/* =========================================================================
          UNIFIED TOP BAR: Brand, Stock, SKU Code, Search Description, Fast Qty, Fast Disc, (+)/(-), Price Check, Scanner, Three-dot Menu
      ========================================================================= */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: currentTheme.surface,
            borderColor: currentTheme.borderColor,
            height: topBarHeight,
            // JAVITH 19-12-2026,SuMu: Keep topBar above mainBody so description autocomplete renders over table header.
            zIndex: 9999,
            elevation: 20,
          },
        ]}
      >
        {/* Brand Logo - Unipro Enterprise Logo */}
        <TouchableOpacity
          style={[
            styles.brandBadge,
            {
              backgroundColor: "#ffffff",
              borderRadius: 6,
              borderWidth: 1,
              borderColor: "#e2e8f0",
              paddingHorizontal: 8,
              height: 40,
              minHeight: 40,
              maxHeight: 40,
              justifyContent: "center",
              alignItems: "center",
            },
          ]}
          onPress={() => setShowMoreMenuModal(true)}
          activeOpacity={0.8}
        >
          <Image
            source={require("../../assets/unipro_logo.jpg")}
            style={{ width: isCompactW ? 72 : 95, height: 26 }}
            resizeMode="contain"
          />
        </TouchableOpacity>

        {/* Stock Label */}
        <View style={[styles.stockBox, { height: 40, minHeight: 40, maxHeight: 40, paddingVertical: 0 }]}>
          <Text
            style={[
              styles.stockLabel,
              // JAVITH 21-12-2026,SuMu: Keep zero distinct from unknown and use existing positive/nonpositive colors.
              { color: displayStock == null ? currentTheme.textDark : displayStock > 0 ? "#047857" : "#b91c1c", fontFamily: activeFontFamily },
            ]}
          >
            Stock : {displayStock ?? "—"}{deliveryPrice ? " · DLV" : ""}
          </Text>
          {!isAutoMode && (
            <View
              style={{
                marginLeft: 6,
                backgroundColor: "#fef3c7",
                borderColor: "#f59e0b",
                borderWidth: 1,
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 4,
              }}
            >
              <Text
                style={{ fontSize: 9.5, fontWeight: "800", color: "#b45309" }}
              >
                MANUAL QTY
              </Text>
            </View>
          )}
        </View>

        {/* SKU Code Input (lifted next to Stock) */}
        <View style={[styles.skuCodeBox, isCompactW && { width: 78 }, { height: 40, minHeight: 40, maxHeight: 40, paddingVertical: 0 }]}>
          <TextInput
            ref={skuInputRef}
            autoFocus={true}
            onFocus={() => {
              activeNumpadTargetRef.current = "tender";
            }}
            placeholder="SKU Code"
            placeholderTextColor="#64748b"
            style={styles.skuInput}
            value={skuCode}
            onChangeText={(t) => {
              setSkuCode(t);
              // JAVITH 24-12-2026,SuMu: Trigger existing debounced description search dropdown when typing alphabetic text (e.g. 'BEER', 'KING', 'BANANA') directly into SKU Code.
              if (/[a-zA-Z]/.test(t) && t.trim().length >= 2) {
                isTypingDescRef.current = true;
                setSkuDesc(t);
                if (!showDescDropdown) setShowDescDropdown(true);
              } else if (t.trim().length === 0) {
                isTypingDescRef.current = false;
                setShowDescDropdown(false);
                setDescSearchResults([]);
              }
            }}
            onKeyPress={(e: any) => {
              if (
                e.nativeEvent &&
                (e.nativeEvent.key === "Tab" ||
                  e.key === "Tab" ||
                  e.nativeEvent.key === "Enter" ||
                  e.key === "Enter")
              ) {
                if (typeof e.preventDefault === "function") e.preventDefault();
                processDirectSkuCode();
              }
            }}
            onSubmitEditing={processDirectSkuCode}
            editable={!isProcessingSku}
            {...({ "data-test-id": "sku-code-input" } as any)}
          />
        </View>

        {/* Search items by description */}
        <View style={[styles.skuDescBox, { zIndex: 9999, height: 40, minHeight: 40, maxHeight: 40, paddingVertical: 0 }]}>
          <TextInput
            placeholder="Search items by description..."
            placeholderTextColor="#64748b"
            style={styles.skuInput}
            value={skuDesc}
            onChangeText={(t) => {
              isTypingDescRef.current = true;
              setSkuDesc(t);
              if (!showDescDropdown) setShowDescDropdown(true);
            }}
            onSubmitEditing={() => {
              isTypingDescRef.current = false;
              setShowDescDropdown(false);
              handleSkuSubmit();
            }}
          />
          {isSearchingDesc && (
            <ActivityIndicator
              size="small"
              color="#64748b"
              style={{ position: "absolute", right: 8 }}
            />
          )}

          {/* Description Live Search Autocomplete Dropdown */}
          {showDescDropdown && descSearchResults.length > 0 && (
            <View
              style={{
                position: "absolute",
                top: 36,
                left: 0,
                right: 0,
                maxHeight: 280,
                backgroundColor: "#ffffff",
                borderWidth: 1,
                borderColor: "#cbd5e1",
                borderRadius: 6,
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 4 },
                shadowOpacity: 0.15,
                shadowRadius: 8,
                elevation: 10,
                zIndex: 99999,
                overflow: "hidden",
              }}
            >
              <ScrollView keyboardShouldPersistTaps="handled">
                {descSearchResults.map((prod) => (
                  <TouchableOpacity
                    key={prod.InventoryCode}
                    style={{
                      paddingVertical: 8,
                      paddingHorizontal: 10,
                      borderBottomWidth: 1,
                      borderBottomColor: "#f1f5f9",
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                    onPress={() => {
                      isTypingDescRef.current = false;
                      setShowDescDropdown(false);
                      setSkuDesc("");
                      processItemLookup(prod.InventoryCode);
                    }}
                  >
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "700",
                          color: "#1e293b",
                        }}
                        numberOfLines={1}
                      >
                        {prod.Description}
                      </Text>
                      <Text style={{ fontSize: 10, color: "#64748b" }}>
                        SKU: {prod.InventoryCode} | UOM: {prod.UOM || "PCS"}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "800",
                        color: "#15803d",
                      }}
                    >
                      ${touchRate(prod, deliveryPrice).toFixed(2)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}
        </View>

        {/* Fast Quantity Box (1) - Editable for next item or selected cart item */}
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => fastQtyInputRef.current?.focus()}
          style={[
            styles.pillInputBox,
            isScaleLockedQty && { backgroundColor: "#f1f5f9", opacity: 0.7 },
            (isExchangeMode || isRefundMode) && {
              backgroundColor: "#fee2e2",
              borderColor: "#ef4444",
              borderWidth: 2,
            },
          ]}
        >
          <TextInput
            ref={fastQtyInputRef}
            onFocus={() => {
              activeNumpadTargetRef.current = "qty";
            }}
            style={[
              styles.pillInput,
              (isExchangeMode || isRefundMode) && {
                color: "#b91c1c",
                fontWeight: "900",
              },
            ]}
            value={fastQty}
            editable={!isScaleLockedQty}
            onChangeText={(txt) => {
              if (isScaleLockedQty) return;
              const normalizedTxt = txt.replace(/,/g, ".");
              const activeUom = (
                pendingItemAdd?.touchItem?.UOM ||
                (selectedCartIndex >= 0 ? cart[selectedCartIndex]?.uom : "") ||
                "KG"
              )
                .trim()
                .toUpperCase();
              const isFractionalUom = activeUom === "KG" || activeUom === "MTR";
              const pattern = isFractionalUom ? /^-?\d*(\.\d*)?$/ : /^-?\d*$/;
              if (normalizedTxt !== "" && !pattern.test(normalizedTxt)) return;
              isManualFastQtyEnteredRef.current = true;
              fastQtyDirtyRef.current = true;
              setFastQty(normalizedTxt);
            }}
            onKeyPress={(e: any) => {
              if (
                e.nativeEvent &&
                (e.nativeEvent.key === "Tab" ||
                  e.key === "Tab" ||
                  e.nativeEvent.key === "Enter" ||
                  e.key === "Enter")
              ) {
                if (typeof e.preventDefault === "function") e.preventDefault();
                if (typeof e.stopPropagation === "function")
                  e.stopPropagation();
                handleFastQtyCommit(fastQtyRef.current, "submit");
                skuInputRef.current?.focus();
              }
            }}
            onEndEditing={(e) =>
              handleFastQtyCommit(e.nativeEvent.text, "blur")
            }
            onSubmitEditing={(e) => {
              handleFastQtyCommit(e.nativeEvent.text, "submit");
              skuInputRef.current?.focus();
            }}
            keyboardType="numeric"
            selectTextOnFocus
            {...({ "data-test-id": "fast-qty-input" } as any)}
          />
        </TouchableOpacity>

        {/* Fast Price Box (2nd Box - Price) */}
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => fastPriceInputRef.current?.focus()}
          style={[
            styles.pillInputBox,
            Boolean(pendingZeroPriceItem) && {
              backgroundColor: "#fef3c7",
              borderColor: "#d97706",
              borderWidth: 2,
            },
          ]}
        >
          <TextInput
            ref={fastPriceInputRef}
            onFocus={() => {
              activeNumpadTargetRef.current = "price";
            }}
            style={[
              styles.pillInput,
              Boolean(pendingZeroPriceItem) && {
                color: "#b45309",
                fontWeight: "800",
              },
            ]}
            placeholder="0.00"
            placeholderTextColor="#94a3b8"
            value={fastPrice}
            onChangeText={(txt) => {
              // JAVITH 17-12-2026,SuMu: Allow digits, decimal point, and optional trailing '%' for percentage discount (e.g. 5%, 2.5%).
              const normalized = txt.replace(/,/g, ".");
              if (normalized !== "" && !/^\d*(\.\d*)?%?$/.test(normalized)) return;
              setFastPrice(normalized);
            }}
            onKeyPress={(e: any) => {
              if (
                e.nativeEvent &&
                (e.nativeEvent.key === "Tab" ||
                  e.key === "Tab" ||
                  e.nativeEvent.key === "Enter" ||
                  e.key === "Enter")
              ) {
                if (typeof e.preventDefault === "function") e.preventDefault();
                if (typeof e.stopPropagation === "function")
                  e.stopPropagation();
                handleFastPriceCommit(fastPriceRef.current);
              }
            }}
            onEndEditing={(e) => handleFastPriceCommit(e.nativeEvent.text)}
            onSubmitEditing={(e) => {
              handleFastPriceCommit(e.nativeEvent.text);
            }}
            keyboardType="numeric"
            selectTextOnFocus
            {...({ "data-test-id": "fast-price-input" } as any)}
          />
        </TouchableOpacity>

        {/* Fast Disc Amount Box (0.00) */}
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => fastDiscInputRef.current?.focus()}
          style={[styles.pillInputBox, { width: 52 }]}
        >
          <TextInput
            ref={fastDiscInputRef}
            style={styles.pillInput}
            value={fastDisc}
            onChangeText={(txt) => {
              const normalized = txt.replace(/,/g, ".");
              if (normalized !== "" && !/^\d*(\.\d*)?$/.test(normalized)) return;
              setFastDisc(normalized);
            }}
            onKeyPress={(e: any) => {
              if (
                e.nativeEvent &&
                (e.nativeEvent.key === "Tab" ||
                  e.key === "Tab" ||
                  e.nativeEvent.key === "Enter" ||
                  e.key === "Enter")
              ) {
                if (typeof e.preventDefault === "function") e.preventDefault();
                if (typeof e.stopPropagation === "function")
                  e.stopPropagation();
                handleFastDiscAmountCommit(fastDiscRef.current);
                skuInputRef.current?.focus();
              }
            }}
            onEndEditing={(e) => handleFastDiscAmountCommit(e.nativeEvent.text)}
            onSubmitEditing={(e) => {
              handleFastDiscAmountCommit(e.nativeEvent.text);
              skuInputRef.current?.focus();
            }}
            keyboardType="numeric"
            selectTextOnFocus
            {...({ "data-test-id": "fast-disc-input" } as any)}
          />
        </TouchableOpacity>

        {/* SalesMan / Sales M Display Pill */}
        {/* If isSalesMan === true: allow clicking to edit/change salesman code via modal. */}
        {/* If isSalesMan === false (e.g. AMITH): static non-clickable pill with default location code. */}
        {isSalesMan === true ? (
          <TouchableOpacity
            style={[
              styles.salesManBtn,
              { borderColor: currentTheme.primary, backgroundColor: "#f8fafc" },
            ]}
            onPress={() => {
              setTempSalesmanCode(salesMan || effectiveLocation);
              setShowSalesmanModal(true);
            }}
            activeOpacity={0.7}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
            >
              <Text
                style={[
                  styles.salesManBtnText,
                  { color: currentTheme.primary },
                ]}
              >
                {salesMan || effectiveLocation}
              </Text>
            </View>
          </TouchableOpacity>
        ) : (
          <View
            style={[
              styles.salesManBtn,
              { backgroundColor: "#f1f5f9", borderColor: "#e2e8f0" },
            ]}
          >
            <Text style={[styles.salesManBtnText, { color: "#64748b" }]}>
              {salesMan || effectiveLocation}
            </Text>
          </View>
        )}

        {/* Plus / Minus Quick Buttons */}
        <TouchableOpacity
          style={[styles.qtyBtnPlus, { backgroundColor: currentTheme.primary }]}
          onPress={() => handleQtyChange(1)}
        >
          <MaterialCommunityIcons name="plus" size={26} color="#ffffff" />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.qtyBtnMinus}
          onPress={() => handleQtyChange(-1)}
        >
          <MaterialCommunityIcons name="minus" size={26} color="#ffffff" />
        </TouchableOpacity>

        {/* Price Check Button */}
        <TouchableOpacity
          style={styles.priceCheckBtn}
          onPress={() => setShowPriceCheckModal(true)}
        >
          <Text style={styles.priceCheckText}>Price{"\n"}Check</Text>
        </TouchableOpacity>

        {/* Keyboard / Scanner / Member Panel Toggle Icon (VB.NET btnKeyboard_Click toggles pnlMember) */}
        <TouchableOpacity
          style={[
            styles.keyboardToggleBtn,
            showMemberDetailsPanel && {
              backgroundColor: currentTheme.primaryHover || "#9f1239",
            },
          ]}
          onPress={() => setShowMemberDetailsPanel((prev) => !prev)}
        >
          <MaterialCommunityIcons
            name="account-star-outline"
            size={22}
            color="#ffffff"
          />
        </TouchableOpacity>

        {/* JAVITH 04-12-2026,SuMu: Second Customer Display launch/focus button */}
        {Platform.OS === "web" ? (
          <TouchableOpacity
            style={[
              styles.moreMenuBtn,
              {
                backgroundColor: dualDisplayEnabled
                  ? currentTheme.primaryHover || "#9f1239"
                  : "rgba(255,255,255,0.16)",
              },
            ]}
            onPress={() => openSecondDisplay(false)}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons
              name="monitor-eye"
              size={21}
              color="#ffffff"
            />
          </TouchableOpacity>
        ) : null}

        {/* Three-Dot / More Options Menu (Opens Desktop POS Quick Functions Grid) */}
        <TouchableOpacity
          style={styles.moreMenuBtn}
          onPress={() => setShowMoreMenuModal(true)}
          activeOpacity={0.8}
        >
          <MaterialCommunityIcons
            name="dots-vertical"
            size={24}
            color={currentTheme.primary}
          />
        </TouchableOpacity>

        {/* Log Out Button */}
        <TouchableOpacity
          style={[styles.moreMenuBtn, styles.logoutTopBtn]}
          onPress={handleExitAndLogout}
          activeOpacity={0.8}
        >
          <MaterialCommunityIcons
            name="logout-variant"
            size={20}
            color="#dc2626"
          />
        </TouchableOpacity>

        {/* Trailing space */}
        <View style={{ flex: 1 }} />
      </View>

      {/* License Expired Live Alert Banner */}
      {licenseExpired && (
        <View style={styles.posLicenseExpiredBanner}>
          <MaterialCommunityIcons
            name="alert-octagon"
            size={16}
            color="#ffffff"
          />
          <Text style={styles.posLicenseExpiredText}>
            License expired. You cannot add items.
          </Text>
          <TouchableOpacity
            onPress={() => Linking.openURL("https://uniprosg.com")}
          >
            <Text style={styles.posLicenseExpiredLink}>
              Please contact https://uniprosg.com
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* =========================================================================
          MAIN WORKSPACE: LEFT (Cart Ledger + Controls) | RIGHT (Category Rail + Touch Items)
      ========================================================================= */}
      <View style={styles.workspace}>
        {/* ---------------- LEFT PANEL: Cart Ledger + Bottom Controls ---------------- */}
        <View style={[styles.leftPanel, { flex: leftPanelFlex, minWidth: 0 }]}>
          {/* Member Details Panel */}
          {showMemberDetailsPanel && (
            <View
              style={[
                styles.memberDetailsCard,
                {
                  backgroundColor: currentTheme.surface,
                  borderColor: currentTheme.borderColor,
                },
              ]}
            >
              {/* Header */}
              <View
                style={[
                  styles.memberDetailsHeader,
                  { backgroundColor: "#0f766e" },
                ]}
              >
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <MaterialCommunityIcons
                    name="card-account-details-outline"
                    size={16}
                    color="#ffffff"
                  />
                  <Text style={styles.memberDetailsTitle}>Member Details</Text>
                  {activeMember?.memberType ? (
                    <View style={styles.memberTypeTag}>
                      <Text style={styles.memberTypeTagText}>
                        {activeMember.memberType}
                      </Text>
                    </View>
                  ) : null}
                  {activeMember && (
                    <>
                      <Text style={{ color: "rgba(255,255,255,0.45)", fontSize: 12 }}>|</Text>
                      <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 11, fontWeight: "700" }}>
                        CODE: <Text style={{ color: "#ffffff", fontWeight: "800" }}>{activeMember.memberCode}</Text>
                      </Text>
                      <Text style={{ color: "rgba(255,255,255,0.45)", fontSize: 12 }}>|</Text>
                      <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 11, fontWeight: "700" }} numberOfLines={1}>
                        NAME: <Text style={{ color: "#ffffff", fontWeight: "800" }}>{activeMember.memberName}</Text>
                      </Text>
                      <Text style={{ color: "rgba(255,255,255,0.45)", fontSize: 12 }}>|</Text>
                      <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 11, fontWeight: "700" }}>
                        NUMBER: <Text style={{ color: "#ffffff", fontWeight: "800" }}>{activeMember.nricNo || "—"}</Text>
                      </Text>
                    </>
                  )}
                </View>

                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  {/* cmdDetails_Click: Opens Member Profile & Previous Invoices History */}
                  <TouchableOpacity
                    style={styles.memberDetailsActionBtn}
                    onPress={() => {
                      if (activeMember?.memberCode) {
                        setMemberModalInitialCode(activeMember.memberCode);
                        setMemberModalInitialPanel(1); // 1 = Previous Invoices tab
                        setShowMemberManagementModal(true);
                      } else {
                        setShowFindMemberModal(true);
                      }
                    }}
                    activeOpacity={0.8}
                  >
                    <MaterialCommunityIcons
                      name="history"
                      size={14}
                      color={currentTheme.primary}
                    />
                    <Text
                      style={[
                        styles.memberDetailsActionBtnText,
                        { color: currentTheme.primary },
                      ]}
                    >
                      Details (Invoices)
                    </Text>
                  </TouchableOpacity>

                  {activeMember && (
                    <TouchableOpacity
                      onPress={() => {
                        setActiveMember(null);
                        setCurrentCustomer(null);
                        setShowMemberDetailsPanel(false);
                      }}
                      style={{
                        backgroundColor: "#dc2626",
                        borderRadius: 5,
                        padding: 4,
                      }}
                      activeOpacity={0.8}
                    >
                      <MaterialCommunityIcons
                        name="delete-outline"
                        size={16}
                        color="#ffffff"
                      />
                    </TouchableOpacity>
                  )}

                  {/* JAVITH 23-12-2026,SuMu: Moved Find Member (F8) button to the top header bar next to Details (Invoices) */}
                  {!activeMember && (
                    <TouchableOpacity
                      style={[
                        styles.memberSelectBtn,
                        { backgroundColor: currentTheme.primary },
                      ]}
                      onPress={() => setShowFindMemberModal(true)}
                      activeOpacity={0.8}
                    >
                      <MaterialCommunityIcons
                        name="account-search"
                        size={14}
                        color="#ffffff"
                      />
                      <Text style={styles.memberSelectBtnText}>
                        Find Member (F8)
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* Close / Hide Panel Button (Does NOT clear active member, mirrors pnlMember.Visible = False) */}
                  <TouchableOpacity
                    onPress={() => setShowMemberDetailsPanel(false)}
                    style={styles.memberDetailsCloseBtn}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <MaterialCommunityIcons
                      name="close"
                      size={16}
                      color="#ffffff"
                    />
                  </TouchableOpacity>
                </View>
              </View>

              {/* JAVITH 23-12-2026,SuMu: Removed white empty-state row since Find Member (F8) is now in the header bar */}
            </View>
          )}

          {/* CART GRID TABLE (Referencing Image 2) */}
          <View
            style={[
              styles.tableCard,
              {
                backgroundColor: currentTheme.surface,
                borderColor: currentTheme.borderColor,
              },
            ]}
          >
            {/* Table Header */}
            <View
              style={[
                styles.tableHeader,
                { backgroundColor: currentTheme.tableHeaderBg },
              ]}
            >
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 28,
                    textAlign: "left",
                    paddingLeft: 2,
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                    fontSize: 11,
                    fontWeight: "900",
                  },
                ]}
              >
                S#
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 90,
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Code
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    flex: 1,
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Description
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 75,
                    textAlign: "center",
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Qty
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 70,
                    textAlign: "right",
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Price
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 60,
                    textAlign: "right",
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Disc
              </Text>
              <Text
                style={[
                  styles.thCell,
                  {
                    width: 90,
                    textAlign: "right",
                    paddingRight: 8,
                    color: currentTheme.tableHeaderColor,
                    fontFamily: activeFontFamily,
                  },
                ]}
              >
                Amount
              </Text>
            </View>

            {/* Table Rows (Clean Scroll with auto-scroll on new item) */}
            <ScrollView
              ref={cartScrollRef}
              style={styles.tableBodyScroll}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              onContentSizeChange={() => {
                if (shouldAutoScrollRef.current) {
                  cartScrollRef.current?.scrollToEnd({ animated: true });
                  shouldAutoScrollRef.current = false;
                }
              }}
            >
              {gridRows.length === 0 ? (
                <View style={styles.emptyTableState}>
                  <MaterialCommunityIcons
                    name="cart-outline"
                    size={44}
                    color="#94a3b8"
                  />
                  <Text style={styles.emptyTableTitle}>No items in cart</Text>
                  <Text style={styles.emptyTableSubtitle}>
                    Scan SKU barcode or tap items on the right touch catalog.
                  </Text>
                </View>
              ) : (
                gridRows.map((item, idx) => {
                  const isSelected = selectedCartIndex === idx;

                  // Row background styling matching Image 2
                  let rowCustomStyle = styles.rowDefault;
                  if (isSelected) {
                    rowCustomStyle = styles.rowSelectedActive; // Yellow/amber band with bold red text
                  } else if (idx === 0) {
                    rowCustomStyle = styles.rowBandPink;
                  } else if (idx === 1) {
                    rowCustomStyle = styles.rowBandPeach;
                  } else if (idx === 2) {
                    rowCustomStyle = styles.rowBandCyan;
                  } else if (idx % 2 === 1) {
                    rowCustomStyle = styles.rowAlt;
                  }

                  return (
                    <TouchableOpacity
                      key={
                        item.id
                          ? `cart_item_${item.id}`
                          : `cart_item_${item.code}_${idx}`
                      }
                      style={[styles.tableRow, rowCustomStyle]}
                      disabled={item.pending}
                      onLayout={(e) => {
                        cartRowYRef.current[idx] = e.nativeEvent.layout.y;
                      }}
                      onPress={() => setSelectedCartIndex(idx)}
                      activeOpacity={0.85}
                    >
                      <Text
                        style={[
                          styles.tdCell,
                          {
                            width: 28,
                            textAlign: "left",
                            paddingLeft: 2,
                            fontSize: 11.5,
                            fontWeight: "800",
                            color: isSelected ? "#b91c1c" : "#0f172a",
                            fontFamily: FONT_MONO,
                          },
                        ]}
                      >
                        {idx + 1}
                      </Text>

                      <Text
                        style={[
                          styles.tdCell,
                          styles.tdCode,
                          {
                            width: 90,
                            fontSize: getNum("GridFontSize", 17) - 3,
                          },
                          isSelected && styles.tdSelectedText,
                        ]}
                      >
                        {item.code}
                      </Text>

                      <View style={{ flex: 1, justifyContent: "center" }}>
                        <Text
                          style={[
                            styles.tdCell,
                            styles.tdDescription,
                            { fontSize: getNum("GridFontSize", 17) - 3 },
                            isSelected && styles.tdSelectedText,
                          ]}
                        >
                          {item.description}
                        </Text>
                        {Boolean(
                          (item.promoName && item.promoName !== item.code) ||
                          item.promoDisc ||
                          item.pairDisc,
                        ) && (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              marginTop: 2,
                            }}
                          >
                            <View
                              style={{
                                backgroundColor: "#ffedd5",
                                borderColor: "#ea580c",
                                borderWidth: 1,
                                borderRadius: 4,
                                paddingHorizontal: 6,
                                paddingVertical: 1,
                              }}
                            >
                              <Text
                                style={{
                                  color: "#c2410c",
                                  fontSize: 10,
                                  fontWeight: "700",
                                }}
                              >
                                🏷️ {item.promoName || "PROMOTION"}{" "}
                                {item.disc > 0
                                  ? `(-${item.disc.toFixed(2)})`
                                  : ""}
                              </Text>
                            </View>
                          </View>
                        )}
                      </View>

                      {editingCartCell?.idx === idx &&
                      editingCartCell?.field === "qty" ? (
                        <TextInput
                          autoFocus
                          selectTextOnFocus
                          keyboardType="decimal-pad"
                          value={editingCartCell.value}
                          onChangeText={(txt) =>
                            setEditingCartCell((prev) =>
                              prev ? { ...prev, value: txt } : null,
                            )
                          }
                          onSubmitEditing={commitCartCellEdit}
                          onBlur={commitCartCellEdit}
                          style={[
                            styles.tdCell,
                            styles.tdQty,
                            {
                              width: 75,
                              textAlign: "center",
                              fontSize: getNum("GridFontSize", 17) - 3,
                              backgroundColor: "#ffffff",
                              borderWidth: 1,
                              borderColor: currentTheme.primary,
                              borderRadius: 4,
                              paddingVertical: 1,
                            },
                          ]}
                        />
                      ) : (
                        <TouchableOpacity
                          disabled={item.pending}
                          onPress={() => {
                            setSelectedCartIndex(idx);
                            setEditingCartCell({
                              idx,
                              field: "qty",
                              value: String(item.qty),
                            });
                          }}
                          activeOpacity={0.7}
                        >
                          <Text
                            style={[
                              styles.tdCell,
                              styles.tdQty,
                              {
                                width: 75,
                                textAlign: "center",
                                fontSize: getNum("GridFontSize", 17) - 3,
                              },
                              isSelected && styles.tdSelectedText,
                            ]}
                          >
                            {/* JAVITH 21-12-2026,SuMu: Show clean pending qty without ellipsis while server confirms. */}
                            {(item.uom || "").trim().toUpperCase() === "KG"
                              ? `${formatQtyDisplay(item.qty, item.uom)} KG`
                              : formatQtyDisplay(item.qty, item.uom)}
                          </Text>
                        </TouchableOpacity>
                      )}

                      {editingCartCell?.idx === idx &&
                      editingCartCell?.field === "price" ? (
                        <TextInput
                          autoFocus
                          selectTextOnFocus
                          keyboardType="decimal-pad"
                          value={editingCartCell.value}
                          onChangeText={(txt) =>
                            setEditingCartCell((prev) =>
                              prev ? { ...prev, value: txt } : null,
                            )
                          }
                          onSubmitEditing={commitCartCellEdit}
                          onBlur={commitCartCellEdit}
                          style={[
                            styles.tdCell,
                            styles.tdPrice,
                            {
                              width: 70,
                              textAlign: "right",
                              fontSize: getNum("GridFontSize", 17) - 3,
                              backgroundColor: "#ffffff",
                              borderWidth: 1,
                              borderColor: currentTheme.primary,
                              borderRadius: 4,
                              paddingVertical: 1,
                              paddingHorizontal: 4,
                            },
                          ]}
                        />
                      ) : (
                        <TouchableOpacity
                          disabled={item.pending}
                          onPress={() => {
                            setSelectedCartIndex(idx);
                            setEditingCartCell({
                              idx,
                              field: "price",
                              value: item.price.toFixed(2),
                            });
                          }}
                          activeOpacity={0.7}
                        >
                          <Text
                            style={[
                              styles.tdCell,
                              styles.tdPrice,
                              {
                                width: 70,
                                textAlign: "right",
                                fontSize: getNum("GridFontSize", 17) - 3,
                              },
                              isSelected && styles.tdSelectedText,
                            ]}
                          >
                            {item.price.toFixed(2)}
                          </Text>
                        </TouchableOpacity>
                      )}

                      <Text
                        style={[
                          styles.tdCell,
                          styles.tdDisc,
                          {
                            width: 60,
                            textAlign: "right",
                            fontSize: getNum("GridFontSize", 17) - 3,
                          },
                          isSelected && styles.tdSelectedText,
                        ]}
                      >
                        {item.disc.toFixed(2)}
                      </Text>

                      <Text
                        style={[
                          styles.tdCell,
                          styles.tdAmount,
                          {
                            width: 90,
                            textAlign: "right",
                            paddingRight: 8,
                            fontSize: getNum("GridFontSize", 17) - 3,
                          },
                          isSelected && styles.tdSelectedText,
                        ]}
                      >
                        {item.amount.toFixed(2)}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>

            {/* JAVITH 23-12-2026,SuMu: frmPos1.vb subCalcTotal (4197-4219) displays summed line amounts and bill discount.
                Keep original retail and detail discount in checkout data and individual rows. */}
            <View style={styles.footerSummaryStrip}>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>Total: </Text>
                <Text style={styles.summaryChipVal}>
                  ${gridSummary.grossLineTotal.toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>Items: </Text>
                <Text style={styles.summaryChipVal}>{gridSummary.totalQty.toFixed(2)}</Text>
              </View>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>Disc: </Text>
                <Text style={styles.summaryChipVal}>
                  ${gridSummary.billDiscount.toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>SubTotal: </Text>
                <Text style={styles.summaryChipVal}>
                  ${gridSummary.subTotal.toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>Tax: </Text>
                <Text style={styles.summaryChipVal}>
                  ${gridSummary.taxAmount.toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryChip}>
                <Text style={styles.summaryChipLabel}>RoundOff: </Text>
                <Text style={styles.summaryChipVal}>
                  ${gridSummary.roundOff.toFixed(2)}
                </Text>
              </View>
            </View>
          </View>

          {/* LOWER POS CONTROL BLOCK: 12 Actions + Net Total to Pay + Numpad */}
          <View
            style={[styles.lowerControlBlock, { height: lowerBlockHeight }]}
          >
            {/* 1. POS Action & Payment Function Buttons (4x3 Modern Grid) */}
            <View style={styles.actionGrid}>
              {/* Row 1 */}
              <TouchableOpacity
                style={[styles.posBtn, styles.btnHold]}
                onPress={handleHoldBill}
                activeOpacity={0.8}
              >
                <View style={styles.posKeyBadge}>
                  <Text style={styles.posKeyBadgeText}>F6</Text>
                </View>
                <MaterialCommunityIcons
                  name="pause-circle-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Hold</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.posBtn, styles.btnDelete]}
                onPress={handleDeleteItem}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="trash-can-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Delete</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.posBtn,
                  styles.btnPayMode,
                  selectedPayMode === "CASH" && styles.btnPayModeActive,
                ]}
                onPress={() => {
                  setSelectedPayMode("CASH");
                  if (cart.length > 0) {
                    handleDirectTender("CASH");
                  }
                }}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="cash-multiple"
                  size={16}
                  color={selectedPayMode === "CASH" ? "#ffffff" : "#38bdf8"}
                  style={styles.posBtnIcon}
                />
                <Text
                  style={[
                    styles.posBtnTitle,
                    selectedPayMode === "CASH" && styles.posBtnTitleActive,
                  ]}
                >
                  CASH
                </Text>
              </TouchableOpacity>

              {/* Row 2 */}
              <TouchableOpacity
                style={[styles.posBtn, styles.btnRelease]}
                onPress={handleReleaseBill}
                activeOpacity={0.8}
              >
                <View style={styles.posKeyBadge}>
                  <Text style={styles.posKeyBadgeText}>F7</Text>
                </View>
                <MaterialCommunityIcons
                  name="play-circle-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Release</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.posBtn, styles.btnClear]}
                onPress={handleClearCart}
                activeOpacity={0.8}
              >
                <View style={styles.posKeyBadge}>
                  <Text style={styles.posKeyBadgeText}>F2</Text>
                </View>
                <MaterialCommunityIcons
                  name="close-circle-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Clear</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.posBtn,
                  styles.btnPayMode,
                  selectedPayMode === "NETS" && styles.btnPayModeActive,
                ]}
                onPress={() => {
                  setSelectedPayMode("NETS");
                  if (cart.length > 0) {
                    handleDirectTender("NETS");
                  }
                }}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="credit-card-outline"
                  size={16}
                  color={selectedPayMode === "NETS" ? "#ffffff" : "#38bdf8"}
                  style={styles.posBtnIcon}
                />
                <Text
                  style={[
                    styles.posBtnTitle,
                    selectedPayMode === "NETS" && styles.posBtnTitleActive,
                  ]}
                >
                  NETS
                </Text>
              </TouchableOpacity>

              {/* Row 3: View Bill, Member (F8), Paymode 3 */}
              <TouchableOpacity
                style={[styles.posBtn, styles.btnViewBill]}
                onPress={() => setShowViewBillModal(true)}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="receipt-text-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>View Bill</Text>
              </TouchableOpacity>

              {/* JAVITH 02-12-2026,SuMu: Kept F8 Member keyboard shortcut & Member details panel;
                  restored Search button in Row 3 (styles.btnSearch) to open SearchModal. */}
              <TouchableOpacity
                style={[styles.posBtn, styles.btnSearch]}
                onPress={() => setShowSearchModal(true)}
                activeOpacity={0.8}
              >
                {/* JAVITH 08-12-2026,SuMu: Show Home icon in top-right badge (matching F11/F10 badge) and Search icon centered. */}
                <View
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 5,
                    backgroundColor: "rgba(0,0,0,0.28)",
                    borderRadius: 6,
                    paddingHorizontal: 5,
                    paddingVertical: 2,
                  }}
                >
                  <MaterialCommunityIcons
                    name="home"
                    size={11}
                    color="#ffffff"
                  />
                </View>
                <MaterialCommunityIcons
                  name="magnify"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Search</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.posBtn,
                  styles.btnPayMode,
                  selectedPayMode === payMode3Name && styles.btnPayModeActive,
                  !payMode3Active && { opacity: 0.65 },
                ]}
                onPress={() => {
                  if (!payMode3Active) {
                    showAlert(
                      "Payment Mode Inactive",
                      `${payMode3Name} is currently disabled in system settings. Enable it to accept ${payMode3Name} transactions.`,
                      "warning",
                    );
                    return;
                  }
                  setSelectedPayMode(payMode3Name);
                  if (
                    payMode3Name === "CREDIT" &&
                    (!currentCustomer ||
                      currentCustomer.CustomerCode === "CASH")
                  ) {
                    setShowCustomerSelectModal(true);
                  }
                }}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="credit-card-plus-outline"
                  size={16}
                  color={
                    selectedPayMode === payMode3Name ? "#ffffff" : "#38bdf8"
                  }
                  style={styles.posBtnIcon}
                />
                <Text
                  style={[
                    styles.posBtnTitle,
                    selectedPayMode === payMode3Name &&
                      styles.posBtnTitleActive,
                  ]}
                  numberOfLines={1}
                >
                  {payMode3Name}
                </Text>
              </TouchableOpacity>

              {/* Row 4 */}
              <TouchableOpacity
                style={[styles.posBtn, styles.btnExit]}
                onPress={handleExitAndLogout}
                activeOpacity={0.8}
              >
                <View style={styles.posKeyBadge}>
                  <Text style={styles.posKeyBadgeText}>F10</Text>
                </View>
                <MaterialCommunityIcons
                  name="logout-variant"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>Exit</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.posBtn,
                  styles.btnPriceChange,
                  bPriceChange && {
                    backgroundColor: "#035f65", // VB.NET active toggle color
                    borderColor: "#38bdf8",
                    borderWidth: 2,
                  },
                ]}
                onPress={handlePriceChangeClick}
                activeOpacity={0.8}
              >
                <View style={styles.posKeyBadge}>
                  <Text style={styles.posKeyBadgeText}>F11</Text>
                </View>
                <MaterialCommunityIcons
                  name="tag-outline"
                  size={16}
                  color="#ffffff"
                  style={styles.posBtnIcon}
                />
                <Text style={styles.posBtnTitle}>
                  {/* JAVITH 08-12-2026,SuMu: Kept bPriceChange state and functionality; always display "Price Chg" label. */}
                  Price Chg
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.posBtn,
                  styles.btnPayMode,
                  selectedPayMode === payMode4Name && styles.btnPayModeActive,
                  !payMode4Active && { opacity: 0.65 },
                ]}
                onPress={() => {
                  if (!payMode4Active) {
                    showAlert(
                      "Payment Mode Inactive",
                      `${payMode4Name} is currently disabled in system settings. Enable it to accept ${payMode4Name} transactions.`,
                      "warning",
                    );
                    return;
                  }
                  setSelectedPayMode(payMode4Name);
                  if (cart.length > 0) {
                    handleDirectTender(payMode4Name);
                  }
                }}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="contactless-payment"
                  size={16}
                  color={
                    selectedPayMode === payMode4Name ? "#ffffff" : "#38bdf8"
                  }
                  style={styles.posBtnIcon}
                />
                <Text
                  style={[
                    styles.posBtnTitle,
                    selectedPayMode === payMode4Name &&
                      styles.posBtnTitleActive,
                  ]}
                  numberOfLines={1}
                >
                  {payMode4Name}
                </Text>
              </TouchableOpacity>
            </View>

            {/* 2. Modern Net Total to Pay Hero Card */}
            <TouchableOpacity
              style={[
                styles.netTotalBox,
                {
                  backgroundColor: currentTheme.primary,
                  borderColor: currentTheme.accent || currentTheme.primary,
                },
              ]}
              onPress={handleCheckout}
              activeOpacity={0.92}
            >
              {/* Header Badges */}
              <View style={styles.netTotalHeaderRow}>
                <View style={styles.netTotalKeyPill}>
                  <Text style={styles.netTotalKeyPillText}>{confirmingItems ? "ESTIMATE" : "F4 CHECKOUT"}</Text>
                </View>
                <View style={styles.netTotalModePill}>
                  <MaterialCommunityIcons
                    name={
                      selectedPayMode === "CASH"
                        ? "cash"
                        : selectedPayMode === "NETS"
                          ? "credit-card"
                          : selectedPayMode === "PAYNOW"
                            ? "qrcode"
                            : "wallet-outline"
                    }
                    size={12}
                    color="#86efac"
                  />
                  <Text style={styles.netTotalModePillText}>
                    {selectedPayMode}
                  </Text>
                </View>
              </View>

              {/* Big Hero Amount */}
              <View style={styles.netTotalNumberRow}>
                <Text
                  style={[
                    styles.netTotalCurrencySymbol,
                    (isCompactW || isCompactH) && { fontSize: 18 },
                  ]}
                >
                  $
                </Text>
                <Text
                  style={[
                    styles.netTotalBigAmount,
                    (isCompactW || isCompactH) && { fontSize: 30 },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {gridSummary.grandTotal.toFixed(2)}
                </Text>
              </View>

              {/* Digital Register Tender & Balance Bar */}
              <View style={styles.tenderBalanceRow}>
                <View style={styles.tenderCol}>
                  <Text style={styles.tenderColLabel}>TENDERED</Text>
                  <Text style={styles.tenderColVal}>
                    $
                    {(gridRows.length === 0 && lastCompletedTender
                      ? lastCompletedTender.tendered
                      : currentTender
                    ).toFixed(2)}
                  </Text>
                </View>

                <View style={styles.tenderDivider} />

                <View style={styles.tenderCol}>
                  <Text style={styles.tenderColLabel}>
                    {gridRows.length === 0 && lastCompletedTender
                      ? "CHANGE DUE"
                      : currentTender >= gridSummary.grandTotal
                        ? "CHANGE DUE"
                        : "BALANCE"}
                  </Text>
                  <Text
                    style={[
                      styles.tenderColVal,
                      (gridRows.length === 0 && lastCompletedTender) ||
                      currentTender >= gridSummary.grandTotal
                        ? styles.balanceColValGreen
                        : styles.balanceColValRed,
                    ]}
                  >
                    $
                    {(gridRows.length === 0 && lastCompletedTender
                      ? lastCompletedTender.changeDue
                      : Math.max(0, currentTender - gridSummary.grandTotal)
                    ).toFixed(2)}
                  </Text>
                </View>
              </View>
            </TouchableOpacity>

            {/* 3. 4x4 Numeric Keypad */}
            <View style={styles.numpadGrid}>
              {/* Row 1 */}
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("1")}
              >
                <Text style={styles.numKeyText}>1</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("2")}
              >
                <Text style={styles.numKeyText}>2</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("3")}
              >
                <Text style={styles.numKeyText}>3</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.numKey, styles.numKeySpecial]}
                onPress={() => handleNumpadKey("-")}
              >
                <Text style={styles.numKeyText}>-</Text>
              </TouchableOpacity>

              {/* Row 2 */}
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("4")}
              >
                <Text style={styles.numKeyText}>4</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("5")}
              >
                <Text style={styles.numKeyText}>5</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("6")}
              >
                <Text style={styles.numKeyText}>6</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.numKey, styles.numKeySpecial]}
                onPress={() => handleNumpadKey("+")}
              >
                <Text style={styles.numKeyText}>+</Text>
              </TouchableOpacity>

              {/* Row 3 */}
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("7")}
              >
                <Text style={styles.numKeyText}>7</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("8")}
              >
                <Text style={styles.numKeyText}>8</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("9")}
              >
                <Text style={styles.numKeyText}>9</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("0")}
              >
                <Text style={styles.numKeyText}>0</Text>
              </TouchableOpacity>

              {/* Row 4 */}
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("00")}
              >
                <Text style={styles.numKeyText}>00</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey("*")}
              >
                <Text style={styles.numKeyText}>*</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.numKey}
                onPress={() => handleNumpadKey(".")}
              >
                <Text style={styles.numKeyText}>.</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.numKey,
                  styles.enterKey,
                  {
                    backgroundColor: currentTheme.primary,
                    borderColor: currentTheme.primary,
                  },
                ]}
                onPress={() => handleNumpadKey("ENTER")}
              >
                <MaterialCommunityIcons
                  name="keyboard-return"
                  size={20}
                  color="#ffffff"
                />
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* ---------------- RIGHT PANEL: Vertical Category Rail + 4-Column Touch Grid ---------------- */}
        <View
          style={[styles.rightPanel, { flex: rightPanelFlex, minWidth: 0 }]}
        >
          {/* Vertical Category Rail (No scrolling, touch Up/Down buttons) */}
          <View
            style={[styles.categoryRailContainer, { width: categoryRailWidth }]}
          >
            {/* Up / Previous Button for Item Groups */}
            <TouchableOpacity
              style={[
                styles.railArrowBtn,
                groupPageIndex === 0
                  ? styles.railArrowBtnDisabled
                  : {
                      backgroundColor: currentTheme.primary,
                      borderColor: currentTheme.primary,
                    },
              ]}
              disabled={groupPageIndex === 0}
              onPress={() => setGroupPageIndex((prev) => Math.max(0, prev - 1))}
              activeOpacity={0.8}
            >
              <View style={styles.railArrowContent}>
                <MaterialCommunityIcons
                  name="chevron-up"
                  size={22}
                  color={groupPageIndex === 0 ? "#94a3b8" : "#ffffff"}
                />
              </View>
            </TouchableOpacity>

            <View
              style={styles.railListContainer}
              onLayout={(e) => {
                const { height } = e.nativeEvent.layout;
                if (height > 0 && Math.abs(height - railHeight) > 2) {
                  setRailHeight(height);
                }
              }}
              // @ts-ignore - Web mousewheel support for easy desktop pagination
              onWheel={(e: any) => {
                if (e?.deltaY > 0) {
                  setGroupPageIndex((prev) =>
                    Math.min(totalGroupPages - 1, prev + 1),
                  );
                } else if (e?.deltaY < 0) {
                  setGroupPageIndex((prev) => Math.max(0, prev - 1));
                }
              }}
            >
              {loadingGroups ? (
                <ActivityIndicator
                  color={currentTheme.primary}
                  size="small"
                  style={{ marginTop: 20 }}
                />
              ) : (
                visibleGroups.map((group, idx) => {
                  const isSelected =
                    selectedGroup.toUpperCase() ===
                    group.GroupCode.toUpperCase();
                  const iconName = getCategoryIcon(group.GroupCode);
                  const isLast = idx === visibleGroups.length - 1;

                  const groupColors = [
                    { bg: "#EFF6FF", border: "#93C5FD" },
                    { bg: "#ECFDF5", border: "#6EE7B7" },
                    { bg: "#FEF3C7", border: "#FCD34D" },
                    { bg: "#FCE7F3", border: "#F9A8D4" },
                    { bg: "#E0F2FE", border: "#7DD3FC" },
                    { bg: "#F3E8FF", border: "#D8B4FE" },
                    { bg: "#FFEDD5", border: "#FDBA74" },
                    { bg: "#F1F5F9", border: "#CBD5E1" },
                  ];
                  const gCol = groupColors[idx % groupColors.length];

                  return (
                    <TouchableOpacity
                      key={group.GroupCode}
                      style={[
                        styles.catRailBtn,
                        {
                          height: CAT_BTN_HEIGHT,
                          marginBottom: isLast ? 0 : CAT_GAP,
                          backgroundColor: `${currentTheme.primary}22`,
                          borderColor: currentTheme.primary,
                        },
                        isSelected && [
                          styles.catRailBtnActive,
                          {
                            backgroundColor: currentTheme.primary,
                            borderColor: currentTheme.primary,
                          },
                        ],
                      ]}
                      onPress={() => handleSelectGroup(group.GroupCode)}
                      activeOpacity={0.85}
                    >
                      <Text
                        style={[
                          styles.catRailText,
                          {
                            fontSize: Math.max(11, Math.round(getNum("GridFontSize", 17) * 0.78)),
                          },
                          isSelected && styles.catRailTextActive,
                        ]}
                        numberOfLines={2}
                      >
                        {group.GroupCode}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </View>

            {/* Down / Next Button for Item Groups */}
            <TouchableOpacity
              style={[
                styles.railArrowBtn,
                groupPageIndex >= totalGroupPages - 1
                  ? styles.railArrowBtnDisabled
                  : {
                      backgroundColor: currentTheme.primary,
                      borderColor: currentTheme.primary,
                    },
              ]}
              disabled={groupPageIndex >= totalGroupPages - 1}
              onPress={() =>
                setGroupPageIndex((prev) =>
                  Math.min(totalGroupPages - 1, prev + 1),
                )
              }
              activeOpacity={0.8}
            >
              <View style={styles.railArrowContent}>
                <MaterialCommunityIcons
                  name="chevron-down"
                  size={22}
                  color={
                    groupPageIndex >= totalGroupPages - 1
                      ? "#94a3b8"
                      : "#ffffff"
                  }
                />
                {totalGroupPages > 1 && (
                  <Text
                    style={[
                      styles.railArrowPageText,
                      {
                        color:
                          groupPageIndex >= totalGroupPages - 1
                            ? "#94a3b8"
                            : "#ffffff",
                      },
                    ]}
                  >
                    {groupPageIndex + 1}/{totalGroupPages}
                  </Text>
                )}
              </View>
            </TouchableOpacity>
          </View>

          {/* Touch Item Tiles Grid (3x3 Grid, No scrolling, touch Up/Down buttons) */}
          <View style={styles.touchCatalogGrid}>
            {loadingItems ? (
              <View style={styles.centerLoadingBox}>
                <ActivityIndicator color="#155d36" size="large" />
                <Text style={styles.loadingCatalogText}>
                  Loading {selectedGroup} items...
                </Text>
              </View>
            ) : filteredProducts.length === 0 ? (
              <View style={styles.centerEmptyBox}>
                <MaterialCommunityIcons
                  name="package-variant"
                  size={38}
                  color="#94a3b8"
                />
                <Text style={styles.emptyCatalogTitle}>
                  No items configured
                </Text>
                <Text style={styles.emptyCatalogSubtitle}>
                  No products found in group "{selectedGroup}"
                </Text>
              </View>
            ) : (
              <View style={styles.catalogItemsWrapper}>
                {/* Items Grid Container (Scrolls vertically if items exceed viewable height, while keeping itemNavDock permanently pinned) */}
                <ScrollView
                  style={styles.touchTilesScroll}
                  contentContainerStyle={styles.touchTilesContainer}
                  showsVerticalScrollIndicator={false}
                >
                  {visibleProducts.map((prod, pIdx) => {
                    const iconName = getCategoryIcon(prod.GroupCode);
                    const itemColors = [
                      { bg: "#F0F9FF", border: "#BAE6FD" },
                      { bg: "#F0FDF4", border: "#BBF7D0" },
                      { bg: "#FFFBEB", border: "#FDE68A" },
                      { bg: "#FDF2F8", border: "#FBCFE8" },
                      { bg: "#F5F3FF", border: "#DDD6FE" },
                      { bg: "#FFF7ED", border: "#FED7AA" },
                    ];
                    const iCol = itemColors[pIdx % itemColors.length];

                    const hasTileImage =
                      isEnabled("EnableImageforTouchPad") &&
                      !imageErrorCodes.current.has(prod.InventoryCode);

                    return (
                      <TouchableOpacity
                        key={prod.InventoryCode}
                        style={[
                          styles.touchTile,
                          {
                            backgroundColor: iCol.bg,
                            borderColor: iCol.border,
                            width: tileWidthPct,
                            flexBasis: tileWidthPct,
                            marginHorizontal: "0.4%",
                            minWidth: 0,
                            minHeight: tileHeight,
                            paddingVertical: hasTileImage ? 0 : tileHeight < 68 ? 2 : 4,
                            paddingHorizontal: hasTileImage ? 0 : 4,
                            justifyContent: hasTileImage ? "flex-end" : "center",
                            overflow: "hidden",
                          },
                        ]}
                        onPress={() => handleAddItem(prod)}
                        activeOpacity={0.85}
                      >
                        {/* JAVITH 14-12-2026,SuMu: Full-bleed image + price badge when item has an image (VB.NET parity); clean Name + Price when no image. */}
                        {hasTileImage ? (
                          <>
                            <Image
                              source={{
                                uri: `${API_URL}/api/inventory/image/${encodeURIComponent(prod.InventoryCode.trim())}`,
                              }}
                              style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                width: "100%",
                                height: "100%",
                              }}
                              resizeMode="cover"
                              onError={() => {
                                imageErrorCodes.current.add(
                                  prod.InventoryCode,
                                );
                                setImageErrorTick((t) => t + 1);
                              }}
                            />
                            <View
                              style={{
                                alignSelf: "flex-end",
                                margin: 4,
                                backgroundColor: "rgba(15, 23, 42, 0.84)",
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: 5,
                              }}
                            >
                              <Text
                                style={[
                                  styles.touchTilePrice,
                                  { color: "#ffffff", fontSize: 11.5 },
                                ]}
                              >
                                ${touchRate(prod, deliveryPrice).toFixed(2)}
                              </Text>
                            </View>
                          </>
                        ) : (
                          <>
                            <Text
                              style={[
                                styles.touchTileTitle,
                                {
                                  fontSize: Math.max(11, Math.round(getNum("GridFontSize", 17) * 0.78)),
                                  lineHeight: Math.max(13, Math.round(getNum("GridFontSize", 17) * 0.92)),
                                  minHeight: tileLineHeight * 2,
                                  marginTop: 1,
                                },
                              ]}
                              numberOfLines={2}
                            >
                              {prod.Description}
                            </Text>
                            <View style={styles.touchTileBottomRow}>
                              <Text
                                style={[
                                  styles.touchTilePrice,
                                  { color: currentTheme.primary, fontSize: Math.max(12, Math.round(getNum("GridFontSize", 17) * 0.85)) },
                                ]}
                              >
                                ${touchRate(prod, deliveryPrice).toFixed(2)}
                              </Text>
                            </View>
                          </>
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>

                {/* Bottom Pagination Bar: Up Arrow & Down Arrow buttons */}
                <View style={styles.itemNavDock}>
                  <TouchableOpacity
                    style={[
                      styles.itemNavArrowBtn,
                      itemPageIndex === 0
                        ? styles.itemNavArrowBtnDisabled
                        : { backgroundColor: currentTheme.primary },
                    ]}
                    disabled={itemPageIndex === 0}
                    onPress={() =>
                      setItemPageIndex((prev) => Math.max(0, prev - 1))
                    }
                    activeOpacity={0.8}
                  >
                    <MaterialCommunityIcons
                      name="arrow-up-bold"
                      size={18}
                      color={itemPageIndex === 0 ? "#94a3b8" : "#ffffff"}
                    />
                    <Text
                      style={[
                        styles.itemNavBtnText,
                        itemPageIndex === 0 && styles.itemNavBtnTextDisabled,
                      ]}
                    >
                      UP
                    </Text>
                  </TouchableOpacity>

                  <View style={styles.itemNavPageBadge}>
                    <Text style={styles.itemNavPageText}>
                      PAGE {itemPageIndex + 1} / {totalItemPages}
                    </Text>
                    <Text style={styles.itemNavCountText}>
                      ({visibleProducts.length} Items)
                    </Text>
                  </View>

                  <TouchableOpacity
                    style={[
                      styles.itemNavArrowBtn,
                      itemPageIndex >= totalItemPages - 1
                        ? styles.itemNavArrowBtnDisabled
                        : { backgroundColor: currentTheme.primary },
                    ]}
                    disabled={itemPageIndex >= totalItemPages - 1}
                    onPress={() =>
                      setItemPageIndex((prev) =>
                        Math.min(totalItemPages - 1, prev + 1),
                      )
                    }
                    activeOpacity={0.8}
                  >
                    <MaterialCommunityIcons
                      name="arrow-down-bold"
                      size={18}
                      color={
                        itemPageIndex >= totalItemPages - 1
                          ? "#94a3b8"
                          : "#ffffff"
                      }
                    />
                    <Text
                      style={[
                        styles.itemNavBtnText,
                        itemPageIndex >= totalItemPages - 1 &&
                          styles.itemNavBtnTextDisabled,
                      ]}
                    >
                      DOWN
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </View>
      </View>

      {/* =========================================================================
          MODAL: Price Check / Search Modal (VB.NET BtnPricecheck / frmMessage)
      ========================================================================= */}
      <Modal
        visible={showPriceCheckModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {
          setShowPriceCheckModal(false);
          setPriceCheckQuery("");
          setPriceCheckResult(null);
        }}
        onShow={() => {
          setTimeout(() => {
            priceCheckInputRef.current?.focus();
          }, 100);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 440 }]}>
            <View style={styles.modalHeaderRow}>
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <MaterialCommunityIcons
                  name="tag-search-outline"
                  size={22}
                  color={currentTheme.primary}
                />
                <Text style={styles.modalTitle}>Price Check & Stock</Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setShowPriceCheckModal(false);
                  setPriceCheckQuery("");
                  setPriceCheckResult(null);
                }}
              >
                <MaterialCommunityIcons
                  name="close"
                  size={22}
                  color="#475569"
                />
              </TouchableOpacity>
            </View>

            <View style={styles.modalInputRow}>
              <View style={{ position: "relative", justifyContent: "center" }}>
                <TextInput
                  ref={priceCheckInputRef}
                  style={styles.modalTextInput}
                  placeholder="Scan Barcode or Type SKU / Name..."
                  placeholderTextColor="#94a3b8"
                  value={priceCheckQuery}
                  onChangeText={(text) => setPriceCheckQuery(text)}
                  autoFocus={true}
                />
                {isSearchingPriceCheck && (
                  <ActivityIndicator
                    size="small"
                    color={currentTheme.primary}
                    style={{ position: "absolute", right: 12, top: 20 }}
                  />
                )}
              </View>
            </View>

            {priceCheckResult ? (
              <View style={styles.priceResultBox}>
                <Text style={styles.priceResultName}>
                  {priceCheckResult.Description}
                </Text>
                <Text style={styles.priceResultCode}>
                  Code: {priceCheckResult.InventoryCode}
                  {priceCheckResult.UOM
                    ? ` • UOM: ${priceCheckResult.UOM}`
                    : ""}
                  {priceCheckResult.QOH !== undefined
                    ? ` • QOH: ${priceCheckResult.QOH}`
                    : ""}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                    marginTop: 8,
                  }}
                >
                  <Text style={styles.priceResultAmount}>
                    ${priceCheckResult.SellingPrice.toFixed(2)}
                  </Text>
                  {priceCheckResult.RetailPrice &&
                    priceCheckResult.RetailPrice >
                      priceCheckResult.SellingPrice && (
                      <Text
                        style={{
                          fontSize: 12,
                          color: "#94a3b8",
                          textDecorationLine: "line-through",
                        }}
                      >
                        ${priceCheckResult.RetailPrice.toFixed(2)}
                      </Text>
                    )}
                </View>
                {/* JAVITH 09-12-2026,SuMu: Show promotion details or "No Active Promotions" in Price Check modal. */}
                {(priceCheckResult as any).PromoName ||
                (priceCheckResult as any).PromotionName ||
                (priceCheckResult as any).EventDesc ||
                Number((priceCheckResult as any).PromoPrice || 0) > 0 ? (
                  <View
                    style={{
                      marginTop: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 6,
                      backgroundColor: "#FEF3C7",
                      borderWidth: 1,
                      borderColor: "#F59E0B",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "700",
                        color: "#92400E",
                      }}
                    >
                      Promo:{" "}
                      {(priceCheckResult as any).PromoName ||
                        (priceCheckResult as any).PromotionName ||
                        (priceCheckResult as any).EventDesc ||
                        "Active Promotion"}
                      {Number((priceCheckResult as any).PromoPrice || 0) > 0
                        ? ` ($${Number((priceCheckResult as any).PromoPrice).toFixed(2)})`
                        : ""}
                    </Text>
                    {((priceCheckResult as any).FromDate ||
                      (priceCheckResult as any).ToDate) && (
                      <Text
                        style={{ fontSize: 11, color: "#92400E", marginTop: 2 }}
                      >
                        Valid: {(priceCheckResult as any).FromDate || ""} -{" "}
                        {(priceCheckResult as any).ToDate || ""}
                      </Text>
                    )}
                  </View>
                ) : (
                  <View
                    style={{
                      marginTop: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 6,
                      backgroundColor: "#F1F5F9",
                      borderWidth: 1,
                      borderColor: "#CBD5E1",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: "#64748B",
                      }}
                    >
                      No Active Promotions
                    </Text>
                  </View>
                )}
                <TouchableOpacity
                  style={[
                    styles.modalAddBtn,
                    { backgroundColor: currentTheme.primary },
                  ]}
                  onPress={() => {
                    handleAddItem({
                      InventoryCode: priceCheckResult.InventoryCode,
                      Description: priceCheckResult.Description,
                      SellingPrice: priceCheckResult.SellingPrice,
                      RetailPrice:
                        priceCheckResult.RetailPrice ||
                        priceCheckResult.SellingPrice,
                      UOM: priceCheckResult.UOM || "PCS",
                      GroupCode: priceCheckResult.GroupCode || "GENERAL",
                      SortOrder: 0,
                    });
                    setShowPriceCheckModal(false);
                    setPriceCheckQuery("");
                    setPriceCheckResult(null);
                  }}
                >
                  <Text style={styles.modalAddBtnText}>Add To Cart</Text>
                </TouchableOpacity>
              </View>
            ) : priceCheckQuery.trim() && !isSearchingPriceCheck ? (
              <Text style={styles.noResultText}>No matching item found.</Text>
            ) : null}
          </View>
        </View>
      </Modal>

      {/* =========================================================================
          MODAL: Price Change Modal
      ========================================================================= */}
      <Modal
        visible={showPriceChangeModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowPriceChangeModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>Price Change Override</Text>
              <TouchableOpacity onPress={() => setShowPriceChangeModal(false)}>
                <MaterialCommunityIcons
                  name="close"
                  size={20}
                  color="#475569"
                />
              </TouchableOpacity>
            </View>

            <Text style={styles.overrideSubtitle}>
              Item: {activeItem.name} (Current: ${activeItem.price.toFixed(2)})
            </Text>

            <TextInput
              style={styles.modalTextInput}
              placeholder="Enter new price (e.g. 1.25)..."
              placeholderTextColor="#94a3b8"
              keyboardType="numeric"
              value={overridePrice}
              onChangeText={setOverridePrice}
            />

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.modalSecondaryBtn}
                onPress={() => setShowPriceChangeModal(false)}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalPrimaryBtn}
                onPress={handleApplyPriceChange}
              >
                <Text style={styles.modalPrimaryBtnText}>Apply Price</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* =========================================================================
          MODAL: Modern Touch POS Payment Window (frmPayment.vb Parity)
      ========================================================================= */}
      <PosPaymentModal
        visible={showPosPaymentModal}
        redeemOnOpen={redeemOnOpen}
        onRedemptionOpened={() => setRedeemOnOpen(false)}
        onClose={() => setShowPosPaymentModal(false)}
        grandTotal={grandTotal}
        hasItems={cart.length > 0}
        getBillTotalAfterVoucherDiscount={(discount) => discount
          ? computePosSummary(cart, billDiscountAmount + discount, billingConfig).grandTotal
          : grandTotal}
        availablePayModes={payModes}
        defaultPayMode={selectedPayMode || "CASH"}
        customerCode={currentCustomer ? currentCustomer.CustomerCode : "CASH"}
        availableCredit={
          currentCustomer
            ? Number(
                currentCustomer.availableCredit ??
                  currentCustomer.CreditLimit ??
                  0,
              )
            : undefined
        }
        backendUrl={API_URL}
        memberCode={activeMember?.memberCode || ""}
        memberName={activeMember?.memberName || ""}
        memberPoints={Number(activeMember?.availableRewardPoints || 0)}
        activeDepositNo={activeDeposit?.depositNo || ""}
        activeDepositPaid={Number(activeDeposit?.depositPaidAmount || 0)}
        onSaveAsDeposit={handleSaveAsDeposit}
        onLoadDeposit={handleLoadDeposit}
        onPrintDeposit={printDepositReceipt}
        onCancelDeposit={handleCancelDeposit}
        onRequestCustomerSelect={() => setShowCustomerSelectModal(true)}
        onCompleteSale={handleCompleteSaleWithSplit}
      />

      {/* =========================================================================
          MODAL: Customer Selection & Credit Limit Validation (frmAddCustomerDetails.vb)
      ========================================================================= */}
      <CustomerSelectModal
        visible={showCustomerSelectModal}
        backendUrl={API_URL}
        primaryColor={currentTheme.primary}
        currentCustomerCode={currentCustomer?.CustomerCode}
        requiredAmount={0}
        onSelectCustomer={(cust) => {
          setCurrentCustomer(cust);
          // JAVITH 19-12-2026,SuMu: Keep the selected customer while preserving the split lines already entered in the payment modal.
          if (!showPosPaymentModal) setSelectedPayMode(payMode3Name);
          setShowPosPaymentModal(true);
        }}
        onClose={() => setShowCustomerSelectModal(false)}
      />

      {/* =========================================================================
          MODAL: Day End Z-Report Audit (rptDayendReport_ERP Parity)
      ========================================================================= */}
      <DayEndModal
        visible={showDayEndModal}
        onClose={() => setShowDayEndModal(false)}
        reportData={dayEndReportData}
        terminalCode={terminalCode || ""}
        cashierId={cashierName || ""}
      />

      {/* JAVITH 07-12-2026,SuMu: Day End Settlement Pending Alert Modal (auto-height, scrollable, no truncation) */}
      <Modal
        visible={dayEndPendingTerminals !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDayEndPendingTerminals(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.55)",
            justifyContent: "center",
            alignItems: "center",
            padding: 20,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 460,
              maxHeight: "80%",
              backgroundColor: "#FFFFFF",
              borderRadius: 12,
              overflow: "hidden",
              borderWidth: 1,
              borderColor: "#7B1528",
              elevation: 8,
            }}
          >
            {/* Maroon Header */}
            <View
              style={{
                backgroundColor: "#7B1528",
                paddingHorizontal: 18,
                paddingVertical: 14,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{ color: "#FFFFFF", fontSize: 17, fontWeight: "700" }}
              >
                Day End Notice
              </Text>
              <TouchableOpacity onPress={() => setDayEndPendingTerminals(null)}>
                <Text
                  style={{ color: "#FFFFFF", fontSize: 18, fontWeight: "700" }}
                >
                  ✕
                </Text>
              </TouchableOpacity>
            </View>

            {/* Body */}
            <View style={{ padding: 18 }}>
              <Text
                style={{
                  fontSize: 16,
                  fontWeight: "700",
                  color: "#7B1528",
                  marginBottom: 8,
                }}
              >
                Day End Settlement Pending
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#333333",
                  marginBottom: 12,
                }}
              >
                The following terminals have not completed their settlement:
              </Text>

              <ScrollView
                style={{ maxHeight: 240, marginBottom: 14 }}
                contentContainerStyle={{ gap: 8 }}
              >
                {(dayEndPendingTerminals || []).map((t, idx) => (
                  <View
                    key={`${t.terminalCode}-${idx}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      backgroundColor: "#FDF2F4",
                      borderWidth: 1,
                      borderColor: "#F2C6CE",
                      borderRadius: 8,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 15,
                        fontWeight: "600",
                        color: "#222222",
                        flex: 1,
                        marginRight: 10,
                      }}
                    >
                      {t.terminalName || t.terminalCode}
                    </Text>
                    <View
                      style={{
                        backgroundColor: "#7B1528",
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 6,
                      }}
                    >
                      <Text
                        style={{
                          color: "#FFFFFF",
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        Pending
                      </Text>
                    </View>
                  </View>
                ))}
              </ScrollView>

              <Text
                style={{
                  fontSize: 13,
                  color: "#555555",
                  marginBottom: 16,
                  lineHeight: 18,
                }}
              >
                Please complete settlement on all pending terminals before
                proceeding with Day End.
              </Text>

              <TouchableOpacity
                onPress={() => setDayEndPendingTerminals(null)}
                style={{
                  backgroundColor: "#7B1528",
                  paddingVertical: 12,
                  borderRadius: 8,
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    color: "#FFFFFF",
                    fontSize: 15,
                    fontWeight: "700",
                  }}
                >
                  Close
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* =========================================================================
          MODAL: Customer Receipts (frmCustomerReceipts.vb Parity)
      ========================================================================= */}
      <CustomerReceiptsModal
        visible={showCustomerReceiptsModal}
        onClose={() => setShowCustomerReceiptsModal(false)}
        apiUrl={API_URL}
        primaryColor={currentTheme.primary}
        cashierId={(cashierName || "").trim()}
        terminalCode={(terminalCode || "").trim()}
      />

      {/* =========================================================================
          MODAL: Checkout Receipt Confirmation
      ========================================================================= */}
      <Modal
        visible={showReceiptModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowReceiptModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 440 }]}>
            <View style={styles.receiptHeader}>
              <MaterialCommunityIcons
                name="check-circle"
                size={48}
                color="#155d36"
              />
              <Text style={styles.receiptTitle}>Payment Completed</Text>
              <Text style={styles.receiptMode}>
                Paid via {receiptSummary?.payMode || "CASH"}
              </Text>
            </View>

            <View style={styles.receiptDetails}>
              <View style={styles.receiptRow}>
                <Text style={styles.receiptRowLabel}>Net Total</Text>
                <Text style={styles.receiptRowVal}>
                  ${receiptSummary?.total.toFixed(2)}
                </Text>
              </View>
              <View style={styles.receiptRow}>
                <Text style={styles.receiptRowLabel}>Tender Amount</Text>
                <Text style={styles.receiptRowVal}>
                  ${receiptSummary?.tender.toFixed(2)}
                </Text>
              </View>
              <View style={[styles.receiptRow, { borderBottomWidth: 0 }]}>
                <Text style={[styles.receiptRowLabel, { fontWeight: "700" }]}>
                  Balance Due
                </Text>
                <Text
                  style={[
                    styles.receiptRowVal,
                    { color: "#dc2626", fontWeight: "700" },
                  ]}
                >
                  ${receiptSummary?.balance.toFixed(2)}
                </Text>
              </View>
            </View>

            <View style={styles.modalBtnRow}>
              {/* Controlled by PrintReceipt setting (App.config PrintReceipt = 1) */}
              <TouchableOpacity
                style={styles.modalSecondaryBtn}
                onPress={() => handleFinishSale(true)}
              >
                <MaterialCommunityIcons
                  name="printer"
                  size={18}
                  color="#334155"
                />
                <Text style={styles.modalSecondaryBtnText}>
                  Print ({config.ReceiptTemplate || "Tpl2"})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalPrimaryBtn}
                onPress={() => handleFinishSale(false)}
              >
                <Text style={styles.modalPrimaryBtnText}>Next Sale (F4)</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* =========================================================================
          MODAL: All PayModes
      ========================================================================= */}
      <Modal
        visible={showMorePayModes}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowMorePayModes(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 500 }]}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>Select Payment Mode</Text>
              <TouchableOpacity onPress={() => setShowMorePayModes(false)}>
                <MaterialCommunityIcons
                  name="close"
                  size={20}
                  color="#475569"
                />
              </TouchableOpacity>
            </View>

            <View style={styles.payModesGridModal}>
              {payModes.map((pm) => (
                <TouchableOpacity
                  key={pm.PayMode}
                  style={[
                    styles.payModeModalBtn,
                    selectedPayMode.toUpperCase() ===
                      pm.PayMode.toUpperCase() && styles.payModeModalBtnActive,
                  ]}
                  onPress={() => {
                    setSelectedPayMode(pm.PayMode);
                    setShowMorePayModes(false);
                  }}
                >
                  <Text style={styles.payModeModalTitle}>{pm.PayMode}</Text>
                  <Text style={styles.payModeModalDesc}>{pm.Description}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        </View>
      </Modal>

      {/* =========================================================================
          MODAL: License Expired Alert
      ========================================================================= */}
      <Modal
        visible={showLicenseModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowLicenseModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                maxWidth: 440,
                alignItems: "center",
                paddingVertical: 28,
                paddingHorizontal: 24,
              },
            ]}
          >
            <View
              style={{
                width: 60,
                height: 60,
                borderRadius: 30,
                backgroundColor: "#fee2e2",
                justifyContent: "center",
                alignItems: "center",
                marginBottom: 16,
              }}
            >
              <MaterialCommunityIcons
                name="alert-octagon"
                size={34}
                color="#dc2626"
              />
            </View>

            <Text
              style={{
                fontSize: 18,
                fontWeight: "800",
                color: "#991b1b",
                fontFamily: FONT_FAMILY,
                marginBottom: 8,
              }}
            >
              License Expired
            </Text>

            <Text
              style={{
                fontSize: 13,
                color: "#475569",
                textAlign: "center",
                lineHeight: 20,
                fontFamily: FONT_FAMILY,
                marginBottom: 16,
                paddingHorizontal: 8,
              }}
            >
              Your software license has expired. You cannot add items to the
              bill.
            </Text>

            <TouchableOpacity
              onPress={() => Linking.openURL("https://uniprosg.com")}
              style={{
                flexDirection: "row",
                alignItems: "center",
                backgroundColor: "#eff6ff",
                borderWidth: 1,
                borderColor: "#bfdbfe",
                borderRadius: 8,
                paddingVertical: 10,
                paddingHorizontal: 16,
                marginBottom: 20,
                gap: 6,
              }}
            >
              <MaterialCommunityIcons name="web" size={18} color="#2563eb" />
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "700",
                  color: "#1d4ed8",
                  textDecorationLine: "underline",
                  fontFamily: FONT_FAMILY,
                }}
              >
                Please contact https://uniprosg.com
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={{
                width: "100%",
                height: 42,
                backgroundColor: "#dc2626",
                borderRadius: 8,
                justifyContent: "center",
                alignItems: "center",
              }}
              onPress={() => setShowLicenseModal(false)}
            >
              <Text
                style={{
                  color: "#ffffff",
                  fontWeight: "700",
                  fontSize: 13,
                  fontFamily: FONT_FAMILY,
                }}
              >
                Close
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* JAVITH 23-12-2026,SuMu: frmReprint Modal (frmPos1.vb L879 -> frmReprint.ShowDialog) */}
      <Modal
        visible={showReprintModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowReprintModal(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.55)",
            justifyContent: "center",
            alignItems: "center",
            padding: 16,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 780,
              backgroundColor: "#FFFFFF",
              borderRadius: 12,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                backgroundColor: currentTheme.primary,
                paddingHorizontal: 16,
                paddingVertical: 12,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text style={{ color: "#FFFFFF", fontSize: 16, fontWeight: "700" }}>
                Reprint
              </Text>
              <TouchableOpacity onPress={() => setShowReprintModal(false)}>
                <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            <View style={{ padding: 14, gap: 12 }}>
              {/* Top row: Invoice No + Buttons (left) & Number Pad (right) */}
              <View style={{ flexDirection: "row", gap: 12, alignItems: "stretch" }}>
                <View style={{ flex: 1, backgroundColor: "#F8FAFC", borderRadius: 8, padding: 14, borderWidth: 1, borderColor: "#E2E8F0", justifyContent: "space-between" }}>
                  <View>
                    <Text style={{ fontSize: 13, fontWeight: "700", color: "#374151", marginBottom: 6 }}>
                      Invoice No
                    </Text>
                    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                      <TextInput
                        style={{
                          flex: 1,
                          borderWidth: 1,
                          borderColor: "#CBD5E1",
                          borderRadius: 8,
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          fontSize: 18,
                          fontWeight: "700",
                          color: "#0F172A",
                          backgroundColor: "#FFFFFF",
                        }}
                        value={reprintInvoiceInput}
                        onChangeText={setReprintInvoiceInput}
                        autoFocus
                        selectTextOnFocus
                        placeholder="Enter Invoice No"
                        onSubmitEditing={() => {
                          const inv = reprintInvoiceInput.trim();
                          setShowReprintModal(false);
                          if (inv) handleF1Reprint(inv);
                        }}
                      />
                      <TouchableOpacity
                        onPress={() => {
                          setShowReprintModal(false);
                          setShowViewBillModal(true);
                        }}
                        style={{
                          backgroundColor: currentTheme.primary,
                          paddingHorizontal: 14,
                          paddingVertical: 12,
                          borderRadius: 8,
                          justifyContent: "center",
                          alignItems: "center",
                        }}
                        activeOpacity={0.8}
                      >
                        <MaterialCommunityIcons name="magnify" size={20} color="#FFFFFF" />
                      </TouchableOpacity>
                    </View>
                  </View>
                  <View style={{ flexDirection: "row", gap: 10, marginTop: 16 }}>
                    <TouchableOpacity
                      onPress={() => {
                        const inv = reprintInvoiceInput.trim();
                        setShowReprintModal(false);
                        if (inv) handleF1Reprint(inv);
                      }}
                      style={{
                        flex: 1,
                        backgroundColor: "#059669",
                        paddingVertical: 12,
                        borderRadius: 8,
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 14 }}>
                        Ok (F4)
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setShowReprintModal(false)}
                      style={{
                        flex: 1,
                        backgroundColor: "#E5E7EB",
                        paddingVertical: 12,
                        borderRadius: 8,
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#374151", fontWeight: "700", fontSize: 14 }}>
                        Cancel (Esc)
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Number Pad */}
                <View style={{ width: 240, gap: 6 }}>
                  {[
                    ["7", "8", "9", "DEL"],
                    ["4", "5", "6", "-"],
                    ["1", "2", "3", "CLR"],
                    [".", "0", "00", "ENTER"],
                  ].map((row, rIdx) => (
                    <View key={`rp-num-${rIdx}`} style={{ flexDirection: "row", gap: 6 }}>
                      {row.map((k) => {
                        const isEnter = k === "ENTER";
                        const isAction = k === "DEL" || k === "CLR";
                        return (
                          <TouchableOpacity
                            key={k}
                            onPress={() => {
                              if (k === "DEL") {
                                setReprintInvoiceInput((p) => p.slice(0, -1));
                              } else if (k === "CLR") {
                                setReprintInvoiceInput("");
                              } else if (k === "ENTER") {
                                const inv = reprintInvoiceInput.trim();
                                setShowReprintModal(false);
                                if (inv) handleF1Reprint(inv);
                              } else {
                                setReprintInvoiceInput((p) => p + k);
                              }
                            }}
                            style={{
                              flex: 1,
                              height: 44,
                              borderRadius: 6,
                              backgroundColor: isEnter ? "#059669" : isAction ? "#FEE2E2" : "#F1F5F9",
                              borderWidth: 1,
                              borderColor: isEnter ? "#047857" : isAction ? "#FCA5A5" : "#CBD5E1",
                              justifyContent: "center",
                              alignItems: "center",
                            }}
                          >
                            <Text
                              style={{
                                fontSize: isEnter || isAction ? 11 : 15,
                                fontWeight: "700",
                                color: isEnter ? "#FFFFFF" : isAction ? "#B91C1C" : "#1E293B",
                              }}
                            >
                              {k}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ))}
                </View>
              </View>

              {/* On-Screen QWERTY Keypad */}
              <View style={{ gap: 6 }}>
                {[
                  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "Clear"],
                  ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Enter"],
                  ["Z", "X", "C", "V", "B", "N", "M", "."],
                ].map((row, rIdx) => (
                  <View key={`rp-kb-${rIdx}`} style={{ flexDirection: "row", gap: 6, justifyContent: "center" }}>
                    {row.map((k) => {
                      const isEnter = k === "Enter";
                      const isClear = k === "Clear";
                      return (
                        <TouchableOpacity
                          key={k}
                          onPress={() => {
                            if (isClear) {
                              setReprintInvoiceInput("");
                            } else if (isEnter) {
                              const inv = reprintInvoiceInput.trim();
                              setShowReprintModal(false);
                              if (inv) handleF1Reprint(inv);
                            } else {
                              setReprintInvoiceInput((p) => p + k);
                            }
                          }}
                          style={{
                            flex: isEnter || isClear ? 1.5 : 1,
                            height: 42,
                            borderRadius: 6,
                            backgroundColor: isEnter ? "#059669" : isClear ? "#FEE2E2" : "#F1F5F9",
                            borderWidth: 1,
                            borderColor: isEnter ? "#047857" : isClear ? "#FCA5A5" : "#CBD5E1",
                            justifyContent: "center",
                            alignItems: "center",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: isEnter || isClear ? 12 : 14,
                              fontWeight: "700",
                              color: isEnter ? "#FFFFFF" : isClear ? "#B91C1C" : "#1E293B",
                            }}
                          >
                            {k}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ))}
                <TouchableOpacity
                  onPress={() => setReprintInvoiceInput((p) => p + " ")}
                  style={{
                    height: 38,
                    borderRadius: 6,
                    backgroundColor: "#F1F5F9",
                    borderWidth: 1,
                    borderColor: "#CBD5E1",
                    justifyContent: "center",
                    alignItems: "center",
                    marginHorizontal: 60,
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "700", color: "#334155" }}>Space</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Professional POS Custom Alert & Confirmation Modal */}
      <CustomAlertModal
        alertState={customAlert}
        onClose={() => {
          // JAVITH 23-12-2026,SuMu: Run alert onConfirm callback (e.g. focusQty / focusAmountField) when dismissing non-confirm alerts via X button
          const cb = customAlertRef.current?.type !== "confirm" ? customAlertRef.current?.onConfirm : undefined;
          setCustomAlert((prev) => ({ ...prev, visible: false }));
          if (cb) {
            setTimeout(() => cb(), 50);
          }
        }}
        theme={currentTheme}
        primaryColor={currentTheme.primary}
      />

      {/* VB.NET Mandatory / Item-Wise Salesman Modal */}
      <Modal
        visible={showSalesmanModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {
          setShowSalesmanModal(false);
          setPendingItemAdd(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxWidth: 380 }]}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>Select Salesman</Text>
              <TouchableOpacity
                onPress={() => {
                  setShowSalesmanModal(false);
                  setPendingItemAdd(null);
                }}
              >
                <MaterialCommunityIcons
                  name="close"
                  size={20}
                  color="#475569"
                />
              </TouchableOpacity>
            </View>

            <Text
              style={{ fontSize: 13, color: "#475569", marginVertical: 12 }}
            >
              {pendingItemAdd
                ? `Item [ ${pendingItemAdd.desc || pendingItemAdd.touchItem?.Description || pendingItemAdd.item?.Description || "Item"} ] requires a valid Salesman code:`
                : "Enter Salesman Code to assign for sales transactions:"}
            </Text>

            <TextInput
              style={[styles.modalTextInput, { textTransform: "uppercase" }]}
              placeholder="Enter Salesman Code (e.g. UPS, SM01)..."
              placeholderTextColor="#94a3b8"
              autoFocus
              value={tempSalesmanCode}
              onChangeText={(t) => setTempSalesmanCode(t.toUpperCase())}
            />

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.modalSecondaryBtn}
                onPress={() => {
                  setShowSalesmanModal(false);
                  setPendingItemAdd(null);
                }}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.modalPrimaryBtn,
                  { backgroundColor: currentTheme.primary },
                ]}
                onPress={async () => {
                  const sm = tempSalesmanCode.trim();
                  if (!sm) {
                    showAlert(
                      "Required",
                      "Please enter a Salesman code.",
                      "warning",
                    );
                    return;
                  }

                  try {
                    const res = await fetch(
                      `${API_URL}/api/inventory/validate-salesman`,
                      {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ salesmanCode: sm }),
                      },
                    );
                    const data = await res.json();
                    if (!res.ok || !data.success || !data.isValid) {
                      showAlert(
                        "Invalid Salesman",
                        "Salesman not found in system.",
                        "error",
                      );
                      return;
                    }

                    const assignedSalesman = data.salesman.SalesManCode;
                    setSalesMan(assignedSalesman);
                    setShowSalesmanModal(false);

                    if (pendingItemAdd) {
                      finalizeValidatedItemAdd(
                        pendingItemAdd,
                        assignedSalesman,
                      );
                      setPendingItemAdd(null);
                    }
                  } catch (err: any) {
                    showAlert(
                      "Validation Error",
                      err.message || "Failed to validate salesman.",
                      "error",
                    );
                  }
                }}
              >
                <Text style={styles.modalPrimaryBtnText}>Assign Salesman</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* F6 Hold & F7 Release Modals (Last Transaction Header/Detail Flow) */}
      <HoldModals
        showHoldListModal={showHoldListModal}
        onCloseHoldListModal={() => setShowHoldListModal(false)}
        holdList={holdList}
        loadingHoldList={loadingHoldList}
        onSelectReleaseHold={handleSelectReleaseHold}
        onDeleteHold={handleDeleteHold}
        selectedHoldNo={null}
        onRefreshHoldList={(showAll) => {
          if (typeof showAll === "boolean") setShowAllCounters(showAll);
          fetchHoldList(showAll);
        }}
        showAllCounters={showAllCounters}
        onToggleAllCounters={(val) => {
          setShowAllCounters(val);
          fetchHoldList(val);
        }}
        showManualHoldModal={showManualHoldModal}
        onCloseManualHoldModal={() => setShowManualHoldModal(false)}
        onSubmitManualHold={(holdNo) => {
          setShowManualHoldModal(false);
          executeSaveHold(holdNo);
        }}
        suggestedHoldNo={suggestedHoldNo}
        showAdminAuthModal={showAdminAuthModal}
        onCloseAdminAuthModal={() => setShowAdminAuthModal(false)}
        onSubmitAdminAuth={handleAdminAuthSubmit}
        theme={currentTheme}
        primaryColor={currentTheme.primary}
        activeTerminal={terminalCode}
      />

      {/* Inventory Search Dialog (VB.NET frmSearch & clsInventory fncGetMultipleSearchDetails) */}
      <SearchModal
        visible={showSearchModal}
        onClose={() => setShowSearchModal(false)}
        onSelectItem={(item: SearchResultItem) => {
          processItemLookup(item.InventoryCode);
        }}
        apiUrl={API_URL}
        currentLocationCode={effectiveLocation}
        theme={currentTheme}
      />

      {/* View Bill / Last Transaction Dialog (VB.NET frmLastTransaction) */}
      <ViewBillModal
        visible={showViewBillModal}
        onClose={() => setShowViewBillModal(false)}
        apiUrl={API_URL}
        activeTerminal={(terminalCode || "").trim()}
        activeCashier={(cashierName || "").trim()}
        activeLocation={(effectiveLocation || "").trim()}
        primaryColor={currentTheme?.primary || "#7A1C30"}
        onReprintBill={(invoiceNo) => handleF1Reprint(invoiceNo)}
        onAdminAuthRequest={handleAdminAuthSubmit}
      />

      {/* Void Bill Dialog (VB.NET frmBillCancel.vb) */}
      <VoidBillModal
        visible={showVoidBillModal}
        onClose={() => setShowVoidBillModal(false)}
        apiUrl={API_URL}
        activeTerminal={(terminalCode || "").trim()}
        activeCashier={(cashierName || "").trim()}
        activeLocation={effectiveLocation}
        primaryColor={currentTheme?.primary || "#7A1C30"}
        theme={currentTheme}
        onAdminAuthRequest={handleAdminAuthSubmit}
        onSuccess={(cancelledInvoiceNo) => {
          showAlert(
            "Void Bill",
            `Bill ${cancelledInvoiceNo} cancelled successfully.`,
            "success",
          );
        }}
      />

      {/* Total Sales Modal (VB.NET frmTotalSales.vb) */}
      <TotalSalesModal
        visible={showTotalSalesModal}
        onClose={() => setShowTotalSalesModal(false)}
        apiUrl={API_URL}
        terminalCode={(terminalCode || "").trim()}
        theme={currentTheme}
        primaryColor={currentTheme?.primary || "#7A1C30"}
      />

      {/* POS Terminal Settlement Modal (frmSettlement.vb & clsSales.vb) */}
      <SettlementModal
        visible={showSettlementModal}
        onClose={() => setShowSettlementModal(false)}
        terminalCode={(terminalCode || "").trim()}
        locationCode={effectiveLocation}
        currentUserId={(cashierName || "").trim()}
        onSettlementSaved={() => {
          showAlert(
            "Settlement Completed",
            "Settlement has been recorded successfully.",
            "success",
          );
        }}
      />

      {/* POS Paymode Modification Modal (frmPaymodeModification.vb & btn_PaymodeChange_Click) */}
      <PaymodeModificationModal
        visible={showPaymodeModificationModal}
        onClose={() => setShowPaymodeModificationModal(false)}
        terminalCode={(terminalCode || "").trim()}
        cashierGroupCode="CASHIER"
        loggedInUserId={cashierName || ""}
        backendUrl={API_URL}
        gbAutoNETS="0"
        showAlert={showAlert}
      />

      {/* POS Expense / Petty Cash Modal (frmExpense.vb & btn_Expenses_Click) */}
      <ExpenseModal
        visible={showExpenseModal}
        onClose={() => setShowExpenseModal(false)}
        terminalCode={(terminalCode || "").trim()}
        locationCode={effectiveLocation}
        cashierGroupCode="CASHIER"
        loggedInUserId={(cashierName || "").trim()}
        backendUrl={API_URL}
        isStandalone={false}
        showAlert={showAlert}
      />

      {/* POS Bill-Level Discount Modal (frmDiscount.vb & subDiscount) */}
      <DiscountModal
        visible={showDiscountModal}
        onClose={() => setShowDiscountModal(false)}
        subTotal={posSummary.grossLineTotal}
        initialDiscountAmount={billDiscountAmount}
        cashierSessionToken={cashierSessionToken}
        backendUrl={API_URL}
        onSaveDiscount={(discAmt, discPerc, reasonDesc, reasonCode) => {
          setBillDiscountAmount(discAmt);
          setBillDiscountPerc(discPerc);
          setBillDiscountRemarks(reasonDesc);
          if (reasonCode) setBillDiscountReasonCode(reasonCode);

          const nextSum = computePosSummary(cart, discAmt, billingConfig);

          // Synchronize summary into tblTempSalesSummary (Savesummarytemp)
          fetch(`${API_URL}/api/discounts/sync-temp-summary`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
            body: JSON.stringify({
              terminalCode: (terminalCode || "1").trim(),
              totalItems: cart.length,
              totalQty: nextSum.totalQty,
              subTotal: nextSum.subTotal,
              discount: discAmt,
              tax: nextSum.taxAmount,
              roundOff: nextSum.roundOff,
              netTotal: nextSum.grandTotal,
            }),
          }).catch(() => {});

          showAlert(
            "Discount Applied",
            `Applied $${discAmt.toFixed(2)} (${discPerc.toFixed(1)}%) discount.`,
            "success",
          );
        }}
        onCancelDiscount={() => {
          setBillDiscountAmount(0);
          setBillDiscountPerc(0);
          setBillDiscountRemarks("");
          setBillDiscountReasonCode("");
          const nextSum = computePosSummary(cart, 0, billingConfig);
          fetch(`${API_URL}/api/discounts/sync-temp-summary`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${cashierSessionToken || ""}` },
            body: JSON.stringify({
              terminalCode: (terminalCode || "1").trim(),
              totalItems: cart.length,
              totalQty: nextSum.totalQty,
              subTotal: nextSum.subTotal,
              discount: 0,
              tax: nextSum.taxAmount,
              roundOff: nextSum.roundOff,
              netTotal: nextSum.grandTotal,
            }),
          }).catch(() => {});
        }}
        showAlert={showAlert}
      />

      {/* POS Dinamination Check Modal (FrmDinaminationCheck.vb) */}
      {/* JAVITH 22-12-2026,SuMu: Upload Offline Sales Modal (frmUploadOfflineData.vb parity) */}
      <UploadOfflineModal
        visible={showUploadOfflineModal}
        apiUrl={API_URL}
        onClose={() => setShowUploadOfflineModal(false)}
        onUploadComplete={(msg) => showAlert("Upload Offline", msg, "success")}
      />

      <DenominationModal
        visible={showDenominationModal}
        onClose={() => setShowDenominationModal(false)}
        apiUrl={API_URL}
        terminalCode={(terminalCode || "").trim()}
        locationCode={effectiveLocation}
        cashierName={(cashierName || "").trim()}
        shiftNo={1}
        theme={currentTheme}
      />

      {/* Member Management Modal (VB.NET frmMember.vb & cmdDetails_Click) */}
      <MemberModal
        visible={showMemberManagementModal}
        onClose={() => setShowMemberManagementModal(false)}
        initialMemberCode={memberModalInitialCode}
        initialPanel={memberModalInitialPanel}
        onMemberSaved={(savedCode, savedName) => {
          showAlert(
            "Member Saved",
            `Member ${savedName} (${savedCode}) saved successfully.`,
            "success",
          );
          subGetMemberDetail(savedCode);
        }}
      />

      {/* Find Member Modal (VB.NET frmMemberSearch.vb & btn_Member_Click F8) */}
      <FindMemberModal
        visible={showFindMemberModal}
        onClose={() => setShowFindMemberModal(false)}
        primaryColor={currentTheme.primary}
        theme={currentTheme}
        onSelectMember={(item: MemberSearchItem) => {
          setShowFindMemberModal(false);
          if (item?.MemberCode) {
            subGetMemberDetail(item.MemberCode);
          }
        }}
      />

      {/* Theme & Typography Customizer Modal */}
      <ThemeModal
        visible={showThemeModal}
        onClose={() => setShowThemeModal(false)}
        currentTheme={currentTheme}
        currentFont={currentFont}
        onSelectTheme={handleSelectTheme}
        onSelectFont={handleSelectFont}
      />

      {/* Three-Dot More Options Dropdown Modal (Matching Desktop POS quick-action grid) */}
      <Modal
        visible={showMoreMenuModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowMoreMenuModal(false)}
      >
        <TouchableOpacity
          style={styles.menuModalBackdrop}
          activeOpacity={1}
          onPress={() => setShowMoreMenuModal(false)}
        >
          <View
            style={[
              styles.menuModalCard,
              {
                backgroundColor: currentTheme.surface,
                borderColor: currentTheme.borderColor,
              },
            ]}
            onStartShouldSetResponder={() => true}
            onTouchEnd={(e) => e.stopPropagation()}
          >
            {/* Top Bar inside Menu Header */}
            <View
              style={[
                styles.menuModalHeader,
                {
                  backgroundColor: currentTheme.primary,
                  borderColor: currentTheme.primaryHover,
                },
              ]}
            >
              <View style={styles.menuStationBadge}>
                <MaterialCommunityIcons
                  name="view-grid-outline"
                  size={16}
                  color="#ffffff"
                />
                <Text style={styles.menuStationText}>
                  POS Functions • Station [{terminalCode || "1"}] (
                  {cashierName || "CASHIER"})
                </Text>
              </View>
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
              >
                <TouchableOpacity
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowConfigModal(true);
                  }}
                  style={styles.menuIconHeaderBtn}
                >
                  <MaterialCommunityIcons
                    name="cog-outline"
                    size={17}
                    color="#334155"
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowThemeModal(true);
                  }}
                  style={styles.menuIconHeaderBtn}
                >
                  <MaterialCommunityIcons
                    name="palette-outline"
                    size={17}
                    color="#334155"
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setShowMoreMenuModal(false)}
                  style={styles.menuIconHeaderBtn}
                >
                  <MaterialCommunityIcons
                    name="close"
                    size={18}
                    color="#64748b"
                  />
                </TouchableOpacity>
              </View>
            </View>

            {/* JAVITH 04-12-2026,SuMu: Color-coded POS Function Key Grid with category tints, icons & hotkey badges */}
            <View style={styles.menuGridContainer}>
              {/* Row 1 */}
              <View style={styles.menuGridRow}>
                {/* JAVITH 18-12-2026,SuMu: Moved F1 RePrint to first position before F3 Void Bill for F-key order */}
                {/* F1 RePrint */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileEmerald]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    openReprintModal();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="printer-outline"
                      size={20}
                      color="#059669"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#d1fae5" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#047857" },
                        ]}
                      >
                        F1
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#064e3b" }]}
                  >
                    RePrint
                  </Text>
                </TouchableOpacity>

                {/* F3 Void Bill */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileRed]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowVoidBillModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="file-cancel-outline"
                      size={20}
                      color="#dc2626"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#fee2e2" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#b91c1c" },
                        ]}
                      >
                        F3
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#7f1d1d" }]}
                  >
                    Void Bill
                  </Text>
                </TouchableOpacity>

                {/* Sales Man */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileViolet]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowSalesmanModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="account-tie-outline"
                      size={20}
                      color="#7c3aed"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#4c1d95" }]}
                  >
                    Sales Man
                  </Text>
                </TouchableOpacity>

                {/* F9 Exchange */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    styles.tileAmber,
                    isExchangeMode && styles.menuGridTileActiveBorder,
                  ]}
                  onPress={triggerExchangeMode}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="swap-horizontal"
                      size={20}
                      color="#d97706"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#fef3c7" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#b45309" },
                        ]}
                      >
                        F9
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#78350f" }]}
                  >
                    Exchange
                  </Text>
                </TouchableOpacity>

                {/* Total Sales */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowTotalSalesModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="chart-bar"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    Total Sales
                  </Text>
                </TouchableOpacity>

              </View>

              {/* Row 2 */}
              <View style={styles.menuGridRow}>
                {/* Print ON */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    styles.tileEmerald,
                    isPrintOn && styles.menuGridTileActiveBorder,
                  ]}
                  onPress={() => {
                    if (isAMCompany) return;
                    setIsPrintOn(true);
                    showAlert(
                      "Print Status",
                      "Receipt Printing has been turned ON.",
                      "success",
                    );
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="printer-check"
                      size={20}
                      color="#059669"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#064e3b" }]}
                  >
                    Print ON
                  </Text>
                </TouchableOpacity>

                {/* Print OFF */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    styles.tileEmerald,
                    !isPrintOn && styles.menuGridTileActiveBorder,
                  ]}
                  onPress={() => {
                    if (isAMCompany) return;
                    setIsPrintOn(false);
                    showAlert(
                      "Print Status",
                      "Receipt Printing has been turned OFF.",
                      "info",
                    );
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="printer-off-outline"
                      size={20}
                      color="#059669"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#064e3b" }]}
                  >
                    Print OFF
                  </Text>
                </TouchableOpacity>

                {/* Settlement */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    requestSettlement();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="calculator-variant-outline"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    Settlement
                  </Text>
                </TouchableOpacity>

                {/* F11 Price Change */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileAmber]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    handlePriceChangeClick();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="tag-edit-outline"
                      size={20}
                      color="#d97706"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#fef3c7" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#b45309" },
                        ]}
                      >
                        F11
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#78350f" }]}
                  >
                    Price Change
                  </Text>
                </TouchableOpacity>

                {/* Paymode Change */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileCyan]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowPaymodeModificationModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="credit-card-sync-outline"
                      size={20}
                      color="#0891b2"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#cffafe" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#0e7490" },
                        ]}
                      >
                        Shft+PgDn
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#164e63" }]}
                  >
                    Paymode Chg
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Row 3 */}
              <View style={styles.menuGridRow}>
                {/* Expenses */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileCyan]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowExpenseModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="cash-minus"
                      size={20}
                      color="#0891b2"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#cffafe" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#0e7490" },
                        ]}
                      >
                        Ctrl+E
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#164e63" }]}
                  >
                    Expenses
                  </Text>
                </TouchableOpacity>

                {/* F5 Discount */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileAmber]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    openDiscountModal();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="percent-outline"
                      size={20}
                      color="#d97706"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#fef3c7" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#b45309" },
                        ]}
                      >
                        F5
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#78350f" }]}
                  >
                    Discount
                  </Text>
                </TouchableOpacity>

                {/* Denomination Check */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowDenominationModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="cash-multiple"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    Denomination
                  </Text>
                </TouchableOpacity>

                {/* F12 Auto / Manual Toggle */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    styles.tileEmerald,
                    isAutoMode
                      ? styles.menuGridTileActiveBorder
                      : {
                          borderColor: "#f59e0b",
                          borderWidth: 2,
                          backgroundColor: "#fffbeb",
                        },
                  ]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    handleAutoModeClick();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name={
                        isAutoMode
                          ? "lightning-bolt"
                          : "hand-back-right-outline"
                      }
                      size={20}
                      color={isAutoMode ? "#059669" : "#d97706"}
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: isAutoMode ? "#d1fae5" : "#fef3c7" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: isAutoMode ? "#047857" : "#b45309" },
                        ]}
                      >
                        F12
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[
                      styles.menuGridTileLabel,
                      { color: isAutoMode ? "#064e3b" : "#92400e" },
                    ]}
                  >
                    {isAutoMode ? "Auto Mode" : "Manual"}
                  </Text>
                </TouchableOpacity>

                {/* Cash Drawer (PgUp) */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileEmerald]}
                  onPress={handleCashDrawerClick}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="inbox-arrow-up-outline"
                      size={20}
                      color="#059669"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#d1fae5" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#047857" },
                        ]}
                      >
                        PgUp
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#064e3b" }]}
                  >
                    Cash Drawer
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Row 4 */}
              <View style={styles.menuGridRow}>
                {/* Day End */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={async () => {
                    setShowMoreMenuModal(false);

                    // Check if current cart has items
                    if (cart.length > 0) {
                      showAlert(
                        "Day End",
                        "Please Clear or Complete current cart before running Day End.",
                        "warning",
                      );
                      return;
                    }

                    const executeDayEnd = async () => {
                      try {
                        const activeCashier = (cashierName || "").trim();
                        const term = (terminalCode || "").trim();
                        const res = await fetch(
                          `${API_URL}/api/settlement/day-end`,
                          {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              cashierId: activeCashier,
                              terminalCode: term,
                            }),
                          },
                        );
                        const data = await res.json();
                        if (res.ok && data.success) {
                          if (data.report) {
                            setDayEndReportData(data.report);
                            setShowDayEndModal(true);
                          } else {
                            showAlert(
                              "Day End Completed",
                              `Day End successfully closed for date: ${data.date}. Register archived.`,
                              "success",
                            );
                          }
                        } else {
                          if (
                            data.code === "DAY_END_SETTLEMENT_PENDING" &&
                            Array.isArray(data.pendingTerminals)
                          ) {
                            setDayEndPendingTerminals(data.pendingTerminals);
                          } else {
                            showAlert(
                              "Day End Notice",
                              data.message || "Failed to complete Day End",
                              "error",
                            );
                          }
                        }
                      } catch (e: any) {
                        showAlert(
                          "Day End Error",
                          e.message || "Network error while running Day End",
                          "error",
                        );
                      }
                    };

                    showConfirm(
                      "Confirm Day End",
                      "Are you sure you want to run Day End closing? Ensure all terminal settlements are completed.",
                      executeDayEnd,
                      undefined,
                      "Run Day End",
                      "Cancel",
                    );
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="calendar-check-outline"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    Day End
                  </Text>
                </TouchableOpacity>

                {/* Reset */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileRed]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setSkuCode("");
                    setSkuDesc("");
                    setFastQty(nextEntryQty(isRefundMode));
                    setFastPrice("0.00");
                    setFastDisc("0.00");
                    setFastDiscPerc("0");
                    setNumpadValue("");
                    setTenderAmount("");
                    skuInputRef.current?.focus();
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="refresh"
                      size={20}
                      color="#dc2626"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#7f1d1d" }]}
                  >
                    Reset
                  </Text>
                </TouchableOpacity>

                {/* Refund */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    styles.tileRed,
                    isRefundMode && styles.menuGridTileActiveBorder,
                  ]}
                  onPress={handleRefundClick}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="cash-refund"
                      size={20}
                      color="#dc2626"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#7f1d1d" }]}
                  >
                    Refund
                  </Text>
                </TouchableOpacity>

                {/* Customer Receipts */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileViolet]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowCustomerReceiptsModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="receipt-text-outline"
                      size={20}
                      color="#7c3aed"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#4c1d95" }]}
                  >
                    Cust Receipts
                  </Text>
                </TouchableOpacity>

                {/* F8 Member */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileViolet]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    if (!paramMasterFlags.memberModuleEnabled) {
                      showAlert(
                        "Member Module Disabled",
                        "Member module is disabled in ParamMaster.",
                        "warning",
                      );
                      return;
                    }
                    setShowFindMemberModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="account-star-outline"
                      size={20}
                      color="#7c3aed"
                    />
                    <View
                      style={[
                        styles.menuGridKeyPill,
                        { backgroundColor: "#ede9fe" },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuGridKeyPillText,
                          { color: "#6d28d9" },
                        ]}
                      >
                        F8
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#4c1d95" }]}
                  >
                    Member
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Row 5 */}
              <View style={styles.menuGridRow}>
                {/* Upload Offline Transaction */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileCyan]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowUploadOfflineModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="cloud-upload-outline"
                      size={20}
                      color="#0891b2"
                    />
                  </View>
                  <Text
                    style={[
                      styles.menuGridTileLabelSmall,
                      { color: "#164e63" },
                    ]}
                  >
                    Upload Offline
                  </Text>
                </TouchableOpacity>

                {/* Price Check / Search */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileAmber]}
                  onPress={() => {
                    setShowMoreMenuModal(false);
                    setShowPriceCheckModal(true);
                  }}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="barcode-scan"
                      size={20}
                      color="#d97706"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#78350f" }]}
                  >
                    Price Check
                  </Text>
                </TouchableOpacity>

                {/* Close (Red/Rose Button) */}
                <TouchableOpacity
                  style={styles.menuGridTileClose}
                  onPress={() => setShowMoreMenuModal(false)}
                  activeOpacity={0.8}
                >
                  <MaterialCommunityIcons
                    name="close-circle-outline"
                    size={20}
                    color="#ffffff"
                  />
                  <Text style={styles.menuGridTileCloseText}>Close</Text>
                </TouchableOpacity>

                {/* Empty placeholder to maintain 5-column grid alignment */}
                <View style={styles.menuGridTilePlaceholder} />
              </View>

              {/* Row 6: JAVITH 21-12-2026,SuMu: POS Report Print Actions */}
              <View style={styles.menuGridRow}>
                {/* X-Report */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={() => handlePrintPosReport("x-report", "X-Report")}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="file-chart-outline"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    X-Report
                  </Text>
                </TouchableOpacity>

                {/* Y-Report */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileBlue]}
                  onPress={() => handlePrintPosReport("y-report", "Y-Report")}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="file-table-box-outline"
                      size={20}
                      color="#2563eb"
                    />
                  </View>
                  <Text
                    style={[styles.menuGridTileLabel, { color: "#1e3a8a" }]}
                  >
                    Y-Report
                  </Text>
                </TouchableOpacity>

                {/* Salesman Summary */}
                <TouchableOpacity
                  style={[styles.menuGridTile, styles.tileCyan]}
                  onPress={() =>
                    handlePrintPosReport("salesman-summary", "Salesman Summary")
                  }
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="account-cash-outline"
                      size={20}
                      color="#0891b2"
                    />
                  </View>
                  <Text
                    style={[
                      styles.menuGridTileLabelSmall,
                      { color: "#164e63" },
                    ]}
                  >
                    Salesman Summary
                  </Text>
                </TouchableOpacity>

                {/* Pole Display Test */}
                <TouchableOpacity
                  style={[
                    styles.menuGridTile,
                    { backgroundColor: "#f1f5f9", borderColor: "#cbd5e1" },
                  ]}
                  onPress={handlePoleDisplayTest}
                  activeOpacity={0.8}
                >
                  <View style={styles.menuGridTileTop}>
                    <MaterialCommunityIcons
                      name="monitor-eye"
                      size={20}
                      color="#475569"
                    />
                  </View>
                  <Text
                    style={[
                      styles.menuGridTileLabelSmall,
                      { color: "#1e293b" },
                    ]}
                  >
                    Pole Test
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* App Configuration Management Modal */}
      <Modal
        visible={showConfigModal}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setShowConfigModal(false)}
      >
        <AppConfigScreen onClose={() => setShowConfigModal(false)} />
      </Modal>

      {/* Clear / Release Admin Authorization Modal (F2 Permission Override) */}
      <ClearAdminAuthModal
        visible={showClearAdminModal}
        onClose={() => {
          setShowClearAdminModal(false);
          settlementClearPending.current = false;
        }}
        onSubmit={handleClearAdminAuthSubmit}
        theme={currentTheme}
        primaryColor={currentTheme.primary}
        actionTitle="Admin Authorization Required"
        promptMessage="Cashier does not have permission to clear items (F2). Enter Admin or Supervisor credentials:"
      />
    </View>
  );
}

// ==============================================================================
// STYLESHEET: Modern Enterprise Retail POS Theme
// ==============================================================================

const styles = StyleSheet.create({
  posThemeBtn: {
    flexDirection: "row",
    alignItems: "center",
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    marginRight: 6,
    gap: 4,
  },
  posThemeBtnText: {
    fontSize: 11,
    fontWeight: "700",
  },
  moreMenuBtn: {
    width: 38,
    height: 40,
    minHeight: 40,
    maxHeight: 40,
    borderRadius: 6,
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
  },
  logoutTopBtn: {
    backgroundColor: "#fef2f2",
    borderColor: "#fecaca",
  },
  menuModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    justifyContent: "center",
    alignItems: "center",
    padding: 12,
  },
  menuModalCard: {
    width: "92%",
    maxWidth: 720,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    padding: 18,
    shadowColor: "#0f172a",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 16,
  },
  menuModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    marginBottom: 16,
  },
  menuStationBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  menuStationText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#f8fafc",
  },
  menuIconHeaderBtn: {
    padding: 6,
    borderRadius: 4,
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    alignItems: "center",
    justifyContent: "center",
  },
  menuGridContainer: {
    gap: 10,
  },
  menuGridRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
  },
  menuGridTile: {
    flex: 1,
    height: 68,
    backgroundColor: "#f8fafc",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 9,
    shadowColor: "#64748b",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  // JAVITH 04-12-2026,SuMu: Restrained neutral tile surfaces with subtle semantic borders (avoiding rainbow clutter)
  tileRed: {
    backgroundColor: "#fff5f5",
    borderColor: "#fecaca",
  },
  tileBlue: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
  },
  tileAmber: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
  },
  tileViolet: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
  },
  tileEmerald: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
  },
  tileCyan: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
  },
  menuGridTileTop: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  menuGridKeyPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  menuGridKeyPillText: {
    fontSize: 10,
    fontWeight: "800",
  },
  menuGridTileActiveBorder: {
    borderWidth: 2,
    borderColor: "#16a34a",
    backgroundColor: "#f0fdf4",
  },
  menuGridTileKey: {
    fontSize: 13,
    fontWeight: "800",
    color: "#0f172a",
    marginBottom: 0,
  },
  menuGridTileLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    textAlign: "center",
    lineHeight: 14,
  },
  menuGridTileLabelSingle: {
    fontSize: 12.5,
    fontWeight: "700",
    color: "#334155",
    textAlign: "center",
  },
  menuGridTileLabelSmall: {
    fontSize: 11,
    fontWeight: "700",
    color: "#334155",
    textAlign: "center",
    lineHeight: 13,
  },
  menuGridTileClose: {
    flex: 1,
    height: 64,
    backgroundColor: "#e11d48",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#be123c",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#e11d48",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 3,
  },
  menuGridTileCloseText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: 0.5,
  },
  menuGridTilePlaceholder: {
    flex: 1,
    height: 62,
  },
  menuModalItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 6,
    marginBottom: 4,
    gap: 8,
  },
  menuItemIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
  },
  menuItemTextCol: {
    flex: 1,
  },
  menuItemTitle: {
    fontSize: 12,
    fontWeight: "700",
  },
  menuItemSub: {
    fontSize: 9.5,
    color: "#64748b",
    marginTop: 1,
  },
  menuDivider: {
    height: 1,
    backgroundColor: "#f1f5f9",
    marginVertical: 4,
  },
  screen: {
    flex: 1,
    backgroundColor: "#f4f6f8",
    padding: 2,
    paddingTop: 1,
    fontFamily: FONT_FAMILY,
    ...(Platform.OS === "web"
      ? {
          height: "100vh",
          userSelect: "none",
        }
      : {}),
  },

  // ---------------------------------------------------------------------------
  // 1. TOP BAR
  // ---------------------------------------------------------------------------
  topBar: {
    height: 42,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderRadius: 7,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingHorizontal: 4,
    marginBottom: 3,
    gap: 3,
  },

  // Top Banner for Live Expired License
  posLicenseExpiredBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#b91c1c",
    borderRadius: 8,
    paddingVertical: 7,
    paddingHorizontal: 12,
    marginBottom: 6,
    gap: 8,
  },
  posLicenseExpiredText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 12,
    fontFamily: FONT_FAMILY,
  },
  posLicenseExpiredLink: {
    color: "#fef08a",
    fontWeight: "800",
    fontSize: 12,
    textDecorationLine: "underline",
    fontFamily: FONT_FAMILY,
  },

  // Top Banner for 30-Day Advance Expiry Warning
  posLicenseWarningBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fefce8",
    borderWidth: 1,
    borderColor: "#fde047",
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginBottom: 6,
    gap: 8,
  },
  posLicenseWarningText: {
    color: "#854d0e",
    fontWeight: "700",
    fontSize: 12,
    fontFamily: FONT_FAMILY,
  },
  posLicenseWarningLink: {
    color: "#1d4ed8",
    fontWeight: "800",
    fontSize: 12,
    textDecorationLine: "underline",
    fontFamily: FONT_FAMILY,
  },
  brandBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#155d36",
    borderRadius: 6,
    paddingHorizontal: 8,
    height: 40,
    gap: 4,
  },
  brandBadgeText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 11,
    fontFamily: FONT_FAMILY,
  },
  stockBox: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 6,
    paddingHorizontal: 10,
    height: 40,
    justifyContent: "center",
  },
  stockLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: "#334155",
    fontFamily: FONT_FAMILY,
  },
  activeBannerBox: {
    flex: 1.5,
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    borderRadius: 4,
    height: 26,
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  activeBannerText: {
    fontSize: 11.5,
    fontWeight: "800",
    color: "#155d36",
    fontFamily: FONT_FAMILY,
  },
  mathCalcBox: {
    flex: 1,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 4,
    height: 26,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  mathCalcText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  qtyBtnPlus: {
    width: 44,
    height: 40,
    borderRadius: 6,
    backgroundColor: "#155d36",
    justifyContent: "center",
    alignItems: "center",
  },
  qtyBtnMinus: {
    width: 44,
    height: 40,
    borderRadius: 6,
    backgroundColor: "#dc2626",
    justifyContent: "center",
    alignItems: "center",
  },
  priceCheckBtn: {
    backgroundColor: "#f59e0b",
    borderRadius: 6,
    paddingHorizontal: 14,
    height: 40,
    justifyContent: "center",
    alignItems: "center",
  },
  priceCheckText: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "900",
    textAlign: "center",
    lineHeight: 14,
  },
  keyboardToggleBtn: {
    width: 44,
    height: 40,
    borderRadius: 6,
    backgroundColor: "#0284c7",
    justifyContent: "center",
    alignItems: "center",
  },
  stationBadge: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 6,
    paddingHorizontal: 8,
    height: 40,
    justifyContent: "center",
  },
  stationBadgeText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#475569",
    fontFamily: FONT_FAMILY,
  },
  logoutBtn: {
    width: 36,
    height: 40,
    borderRadius: 6,
    backgroundColor: "#ef4444",
    justifyContent: "center",
    alignItems: "center",
  },

  // ---------------------------------------------------------------------------
  // 2. SEARCH & SKU BAR
  // ---------------------------------------------------------------------------
  skuBar: {
    height: 32,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingHorizontal: 6,
    marginBottom: 0,
    gap: 6,
  },
  // JAVITH 09-12-2026,SuMu: Increased size, fontSize, and background colors of top input boxes per user request.
  skuCodeBox: {
    width: 95,
    height: 36,
    backgroundColor: "#EFF6FF",
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#93C5FD",
    paddingHorizontal: 6,
    justifyContent: "center",
  },
  skuDescBox: {
    flex: 1,
    minWidth: 110,
    maxWidth: 350,
    height: 36,
    backgroundColor: "#FFFBEB",
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#FCD34D",
    paddingHorizontal: 6,
    justifyContent: "center",
  },
  skuInput: {
    fontSize: 14,
    fontWeight: "700",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
    outlineStyle: "none" as any,
  },
  pillInputBox: {
    width: 52,
    height: 40,
    minHeight: 40,
    maxHeight: 40,
    backgroundColor: "#FEE2E2",
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#FCA5A5",
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
  },
  pillInput: {
    width: "100%",
    height: "100%",
    fontSize: 15,
    fontWeight: "700",
    color: "#dc2626",
    textAlign: "center",
    padding: 0,
    margin: 0,
    outlineStyle: "none" as any,
    cursor: "text" as any,
  },
  salesManBtn: {
    height: 40,
    paddingHorizontal: 10,
    backgroundColor: "#ffffff",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
  },
  salesManBtnText: {
    fontSize: 11,
    fontWeight: "800",
    color: "#334155",
    fontFamily: FONT_FAMILY,
  },
  tagPillBlue: {
    backgroundColor: "#e0f2fe",
    borderWidth: 1,
    borderColor: "#bae6fd",
    borderRadius: 6,
    paddingHorizontal: 10,
    height: 32,
    justifyContent: "center",
    alignItems: "center",
  },
  tagPillText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#0369a1",
  },
  tagPillDark: {
    backgroundColor: "#334155",
    borderRadius: 6,
    paddingHorizontal: 12,
    height: 32,
    justifyContent: "center",
    alignItems: "center",
  },
  tagPillDarkText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#ffffff",
  },

  // ---------------------------------------------------------------------------
  // 3. MAIN WORKSPACE
  // ---------------------------------------------------------------------------
  workspace: {
    flex: 1,
    flexDirection: "row",
    gap: 3,
  },

  // ---------------------------------------------------------------------------
  // 4. LEFT PANEL (Cart Table + Control Block + Member Details Panel)
  // ---------------------------------------------------------------------------
  leftPanel: {
    flex: 1.7, // Balanced cart width with 4-column product catalog
    flexDirection: "column",
    gap: 3,
  },

  // Member Details Panel
  memberDetailsCard: {
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
    marginBottom: 0,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 2,
  },
  memberDetailsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  memberDetailsTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: "#ffffff",
    fontFamily: FONT_FAMILY,
  },
  memberTypeTag: {
    backgroundColor: "rgba(255, 255, 255, 0.2)",
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  memberTypeTagText: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "800",
  },
  memberDetailsActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#ffffff",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  memberDetailsActionBtnText: {
    fontSize: 11,
    fontWeight: "800",
    fontFamily: FONT_FAMILY,
  },
  memberDetailsCloseBtn: {
    padding: 2,
    borderRadius: 4,
    backgroundColor: "rgba(0, 0, 0, 0.2)",
  },
  memberDetailsBody: {
    flexDirection: "row",
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  memberFieldCol: {
    flex: 1,
  },
  memberFieldLabel: {
    fontSize: 9.5,
    fontWeight: "700",
    color: "#64748b",
    textTransform: "uppercase",
  },
  memberFieldValue: {
    fontSize: 11.5,
    fontWeight: "700",
    color: "#1e293b",
  },
  memberFieldValueCode: {
    fontSize: 12,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  memberFieldValueSpent: {
    fontSize: 12.5,
    fontWeight: "900",
    color: "#059669",
    fontFamily: FONT_MONO,
  },
  memberPointsCol: {
    alignItems: "flex-end",
    borderLeftWidth: 1,
    paddingLeft: 8,
  },
  memberPointsLabel: {
    fontSize: 9.5,
    fontWeight: "800",
    color: "#64748b",
    textTransform: "uppercase",
  },
  memberPointsValue: {
    fontSize: 16,
    fontWeight: "900",
    fontFamily: FONT_MONO,
    lineHeight: 18,
  },
  memberClearBtn: {
    marginTop: 2,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 3,
    backgroundColor: "#fee2e2",
  },
  memberClearBtnText: {
    fontSize: 9.5,
    fontWeight: "700",
    color: "#dc2626",
  },
  memberEmptyBody: {
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  memberEmptyText: {
    fontSize: 11,
    color: "#64748b",
    fontStyle: "italic",
  },
  memberSelectBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 5,
  },
  memberSelectBtnText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#ffffff",
  },

  tableCard: {
    flex: 1,
    backgroundColor: "#ffffff",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    overflow: "hidden",
  },
  tableHeader: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f8fafc",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
    paddingLeft: 4,
    paddingRight: 8,
    paddingVertical: 5,
  },
  thCell: {
    fontSize: 11,
    fontWeight: "800",
    color: "#334155",
    fontFamily: FONT_FAMILY,
  },
  tableBodyScroll: {
    flex: 1,
    ...(Platform.OS === "web"
      ? {
          scrollbarWidth: "none" as any,
          msOverflowStyle: "none" as any,
        }
      : {}),
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 4,
    paddingRight: 8,
    paddingVertical: 4.5,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
  },

  // Row Color Bands matching Image 2
  rowDefault: {
    backgroundColor: "#ffffff",
  },
  rowAlt: {
    backgroundColor: "#fafafa",
  },
  rowBandPink: {
    backgroundColor: "#fdf2f8", // light pink tint
  },
  rowBandPeach: {
    backgroundColor: "#fff7ed", // light peach tint
  },
  rowBandCyan: {
    backgroundColor: "#f0fdfa", // light cyan tint
  },
  rowSelectedActive: {
    backgroundColor: "#fef9c3", // bright yellow active highlight
    borderLeftWidth: 4,
    borderLeftColor: "#ca8a04",
  },

  tdCell: {
    fontSize: 12,
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
  },
  tdSelectedText: {
    color: "#b91c1c", // High contrast red text for active row
    fontWeight: "800",
  },
  tdCode: {
    fontSize: 13,
    fontWeight: "700",
    fontFamily: FONT_MONO,
  },
  tdDescription: {
    fontSize: 13,
    fontWeight: "700",
    paddingRight: 8,
  },
  tdQty: {
    fontSize: 13,
    fontWeight: "700",
  },
  tdPrice: {
    fontSize: 13,
    fontWeight: "600",
  },
  tdDisc: {
    fontSize: 13,
    color: "#64748b",
  },
  tdAmount: {
    fontSize: 13,
    fontWeight: "700",
  },
  tdGst: {
    fontSize: 12,
    color: "#94a3b8",
  },
  emptyTableState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 50,
  },
  emptyTableTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#475569",
    marginTop: 8,
  },
  emptyTableSubtitle: {
    fontSize: 12,
    color: "#94a3b8",
    marginTop: 2,
  },

  // Table Footer Strip (Total, Tot Qty, Disc, SubTotal, Tax, RoundOff)
  footerSummaryStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#f8fafc",
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    paddingHorizontal: 5,
    paddingVertical: 3,
    gap: 4,
  },
  summaryChip: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    height: 23,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 4,
    paddingHorizontal: 3,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 1,
    elevation: 1,
  },
  summaryChipLabel: {
    fontSize: 9.5,
    fontWeight: "800",
    color: "#475569",
    fontFamily: FONT_FAMILY,
  },
  summaryChipVal: {
    fontSize: 10.5,
    fontWeight: "900",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  summaryCell: {
    fontSize: 11,
    fontWeight: "600",
    color: "#475569",
    fontFamily: FONT_FAMILY,
  },
  summaryVal: {
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },

  // ---------------------------------------------------------------------------
  // 5. LOWER CONTROL BLOCK (12 Actions + Net Total to Pay + Numpad)
  // ---------------------------------------------------------------------------
  lowerControlBlock: {
    flexDirection: "row",
    height: 195,
    marginTop: 0,
    gap: 6,
  },

  // 12 Actions Grid (4 rows x 3 columns)
  actionGrid: {
    flex: 1.5,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignContent: "space-between",
    rowGap: 4,
    columnGap: 0,
  },
  posBtn: {
    width: "32.4%",
    minHeight: 38,
    height: "23.4%",
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 4,
    position: "relative",
    borderWidth: 1,
    borderColor: "rgba(0, 0, 0, 0.08)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 1,
  },
  posBtnIcon: {
    marginBottom: 1,
  },
  posBtnTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: "#ffffff",
    textAlign: "center",
    fontFamily: FONT_FAMILY,
    lineHeight: 13,
    letterSpacing: 0.2,
  },
  posBtnTitleActive: {
    color: "#ffffff",
  },
  posKeyBadge: {
    position: "absolute",
    top: 3,
    right: 4,
    backgroundColor: "rgba(0, 0, 0, 0.25)",
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  posKeyBadgeText: {
    fontSize: 7.5,
    fontWeight: "800",
    color: "rgba(255, 255, 255, 0.95)",
    fontFamily: FONT_MONO,
  },
  btnHold: {
    backgroundColor: "#0f766e", // Modern Deep Teal
  },
  btnDelete: {
    backgroundColor: "#dc2626", // Modern Red
  },
  btnPayMode: {
    backgroundColor: "#1e293b", // Deep slate for inactive payment modes
    borderColor: "#334155",
  },
  btnPayModeActive: {
    backgroundColor: "#155d36", // Rich GreenMart brand green when active
    borderColor: "#4ade80",
    borderWidth: 2,
    shadowColor: "#155d36",
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 4,
  },
  btnRelease: {
    backgroundColor: "#334155", // Slate
  },
  btnClear: {
    backgroundColor: "#ea580c", // Modern Orange
  },
  btnViewBill: {
    backgroundColor: "#6366f1", // Modern Indigo
  },
  btnSearch: {
    backgroundColor: "#0284c7", // Modern Blue
  },
  btnExit: {
    backgroundColor: "#991b1b", // Dark Crimson
  },
  btnPriceChange: {
    backgroundColor: "#059669", // Modern Emerald
  },

  // Net Total to Pay Hero Display
  netTotalBox: {
    flex: 1.15,
    backgroundColor: "#0e4a2a", // Deep luxury forest green
    borderRadius: 10,
    padding: 10,
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: "#166534",
    shadowColor: "#052e16",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  netTotalHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  netTotalKeyPill: {
    backgroundColor: "rgba(255, 255, 255, 0.15)",
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.2)",
  },
  netTotalKeyPillText: {
    fontSize: 9.5,
    fontWeight: "800",
    color: "#ffffff",
    fontFamily: FONT_FAMILY,
    letterSpacing: 0.5,
  },
  netTotalModePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0, 0, 0, 0.25)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(134, 239, 172, 0.4)",
  },
  netTotalModePillText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#86efac",
    fontFamily: FONT_MONO,
    letterSpacing: 0.5,
  },
  netTotalNumberRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "center",
    marginVertical: 2,
    gap: 2,
  },
  netTotalCurrencySymbol: {
    fontSize: 22,
    fontWeight: "700",
    color: "rgba(255, 255, 255, 0.7)",
    fontFamily: FONT_FAMILY,
    marginRight: 2,
  },
  netTotalBigAmount: {
    fontSize: 40,
    fontWeight: "900",
    color: "#ffffff",
    fontFamily: FONT_MONO,
    letterSpacing: -1,
  },
  tenderBalanceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#ffffff",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  tenderCol: {
    flex: 1,
    alignItems: "center",
  },
  tenderDivider: {
    width: 1,
    height: 24,
    backgroundColor: "#cbd5e1",
    marginHorizontal: 4,
  },
  tenderColLabel: {
    fontSize: 8.5,
    fontWeight: "800",
    color: "#64748b",
    letterSpacing: 0.5,
    fontFamily: FONT_FAMILY,
  },
  tenderColVal: {
    fontSize: 14,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_MONO,
    marginTop: 1,
  },
  balanceColValGreen: {
    fontSize: 14,
    fontWeight: "800",
    color: "#15803d",
    fontFamily: FONT_MONO,
    marginTop: 1,
  },
  balanceColValRed: {
    fontSize: 14,
    fontWeight: "800",
    color: "#dc2626",
    fontFamily: FONT_MONO,
    marginTop: 1,
  },

  // 4x4 Numpad
  numpadGrid: {
    flex: 1.28,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignContent: "space-between",
    rowGap: 4,
    columnGap: 0,
  },
  numKey: {
    width: "24%",
    minHeight: 38,
    height: "23.4%",
    backgroundColor: "#ffffff",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
  },
  numKeySpecial: {
    backgroundColor: "#f1f5f9",
  },
  enterKey: {
    backgroundColor: "#155d36",
    borderColor: "#155d36",
  },
  numKeyText: {
    fontSize: 17,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
  },

  // ---------------------------------------------------------------------------
  // 6. RIGHT PANEL: Vertical Category Rail + 4-Column Touch Grid
  // ---------------------------------------------------------------------------
  rightPanel: {
    flex: 1.1, // Balanced 4-column product catalog width
    flexDirection: "row",
    backgroundColor: "#ffffff",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    overflow: "hidden",
  },

  // Category Rail (GreenMart theme: rich green active card, clean white inactive, Up/Down navigation)
  categoryRailContainer: {
    width: 110,
    backgroundColor: "#f8fafc",
    borderRightWidth: 1,
    borderRightColor: "#e2e8f0",
    padding: 5,
    flexDirection: "column",
    justifyContent: "space-between",
    overflow: "hidden",
  },
  railArrowBtn: {
    height: 34,
    backgroundColor: "#ffffff",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 1,
    elevation: 1,
  },
  railArrowBtnDisabled: {
    backgroundColor: "#f1f5f9",
    borderColor: "#e2e8f0",
  },
  railArrowContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  railArrowPageText: {
    fontSize: 9.5,
    fontWeight: "800",
    fontFamily: FONT_FAMILY,
  },
  railListContainer: {
    flex: 1,
    justifyContent: "flex-start",
    marginTop: 6,
    marginBottom: 8,
    overflow: "hidden",
  },
  catRailBtn: {
    height: 50,
    paddingVertical: 3,
    paddingHorizontal: 4,
    borderRadius: 8,
    marginBottom: 5,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 2,
    elevation: 1,
  },
  catRailBtnActive: {
    backgroundColor: "#155d36", // Rich GreenMart forest green
    borderColor: "#155d36",
    shadowColor: "#155d36",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 3,
  },
  catRailText: {
    fontSize: 9.5,
    fontWeight: "700",
    color: "#334155",
    textAlign: "center",
    fontFamily: FONT_FAMILY,
    lineHeight: 12,
  },
  catRailTextActive: {
    color: "#ffffff",
    fontWeight: "800",
  },

  // Touch Catalog Tiles (3x3 Grid with comfortable item space, no scrolling, Up/Down navigation)
  touchCatalogGrid: {
    flex: 1,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  catalogItemsWrapper: {
    flex: 1,
    justifyContent: "space-between",
    padding: 5,
    overflow: "hidden",
  },
  touchTilesScroll: {
    flex: 1,
    width: "100%",
  },
  touchTilesContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 5,
    columnGap: 0,
    paddingBottom: 4,
  },
  touchTile: {
    width: "31.8%", // Compact 3-column layout
    height: 82, // Compact card while keeping image, 2-line description & price clear
    backgroundColor: "#ffffff",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 1,
    elevation: 1,
  },
  touchTilePlaceholder: {
    width: "100%",
    height: 36,
    borderRadius: 5,
    backgroundColor: "#f8fafc",
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
  },
  touchTileTitle: {
    fontSize: 9.5,
    fontWeight: "800",
    color: "#0f172a",
    textAlign: "center",
    fontFamily: FONT_FAMILY,
    width: "100%",
    marginTop: 2,
    lineHeight: 11.5,
    minHeight: 23, // Guarantees 2-line vertical space for readability
  },
  touchTileBottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    paddingBottom: 1,
  },
  touchTilePrice: {
    fontSize: 10.5,
    fontWeight: "800",
    color: "#155d36",
    fontFamily: FONT_MONO,
    textAlign: "center",
  },

  // Item Navigation Dock (Up & Down Arrow Buttons)
  itemNavDock: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    padding: 4,
    marginTop: 4,
    gap: 8,
  },
  itemNavArrowBtn: {
    flex: 1,
    height: 38,
    backgroundColor: "#155d36",
    borderRadius: 6,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  itemNavArrowBtnDisabled: {
    backgroundColor: "#e2e8f0",
    shadowOpacity: 0,
    elevation: 0,
  },
  itemNavBtnText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 12,
    fontFamily: FONT_FAMILY,
    letterSpacing: 0.5,
  },
  itemNavBtnTextDisabled: {
    color: "#94a3b8",
  },
  itemNavPageBadge: {
    alignItems: "center",
    paddingHorizontal: 8,
  },
  itemNavPageText: {
    fontSize: 11,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
  },
  itemNavCountText: {
    fontSize: 9.5,
    color: "#64748b",
    fontFamily: FONT_FAMILY,
  },
  centerLoadingBox: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingCatalogText: {
    fontSize: 12,
    color: "#64748b",
    marginTop: 6,
  },
  centerEmptyBox: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyCatalogTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: "#475569",
    marginTop: 6,
  },
  emptyCatalogSubtitle: {
    fontSize: 11,
    color: "#94a3b8",
    marginTop: 2,
  },

  // ---------------------------------------------------------------------------
  // 7. MODAL STYLES
  // ---------------------------------------------------------------------------
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
    zIndex: 99999,
  },
  modalCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 18,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 6,
  },
  modalHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: "#0f172a",
    fontFamily: FONT_FAMILY,
  },
  modalInputRow: {
    marginTop: 12,
  },
  modalTextInput: {
    height: 42,
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    paddingHorizontal: 10,
    fontSize: 13,
    color: "#0f172a",
    marginTop: 10,
    outlineStyle: "none" as any,
  },
  priceResultBox: {
    marginTop: 12,
    backgroundColor: "#f0fdf4",
    borderWidth: 1,
    borderColor: "#bbf7d0",
    borderRadius: 8,
    padding: 12,
  },
  priceResultName: {
    fontSize: 14,
    fontWeight: "800",
    color: "#155d36",
  },
  priceResultCode: {
    fontSize: 11,
    color: "#64748b",
    marginTop: 2,
  },
  priceResultAmount: {
    fontSize: 16,
    fontWeight: "800",
    color: "#0f172a",
    marginTop: 6,
  },
  modalAddBtn: {
    marginTop: 10,
    backgroundColor: "#155d36",
    borderRadius: 6,
    paddingVertical: 8,
    alignItems: "center",
  },
  modalAddBtnText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 12,
  },
  noResultText: {
    color: "#dc2626",
    fontSize: 12,
    marginTop: 10,
    textAlign: "center",
  },
  overrideSubtitle: {
    fontSize: 12,
    color: "#475569",
    marginTop: 8,
  },
  modalBtnRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 14,
  },
  modalSecondaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#ffffff",
  },
  modalSecondaryBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#334155",
  },
  modalPrimaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 8,
    backgroundColor: "#155d36",
    justifyContent: "center",
    alignItems: "center",
  },
  modalPrimaryBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#ffffff",
  },
  receiptHeader: {
    alignItems: "center",
    paddingVertical: 10,
  },
  receiptTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#0f172a",
    marginTop: 6,
  },
  receiptMode: {
    fontSize: 12,
    color: "#64748b",
  },
  receiptDetails: {
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    padding: 12,
    marginVertical: 12,
  },
  receiptRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  receiptRowLabel: {
    fontSize: 13,
    color: "#475569",
  },
  receiptRowVal: {
    fontSize: 13,
    fontWeight: "700",
    color: "#0f172a",
    fontFamily: FONT_MONO,
  },
  payModesGridModal: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  payModeModalBtn: {
    width: "48%",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    padding: 10,
    alignItems: "center",
  },
  payModeModalBtnActive: {
    borderColor: "#155d36",
    backgroundColor: "#f0fdf4",
  },
  payModeModalTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#0f172a",
  },
  payModeModalDesc: {
    fontSize: 11,
    color: "#64748b",
    marginTop: 2,
    textAlign: "center",
  },
});
