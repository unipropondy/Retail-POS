// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// File: App.tsx
// Description: Main application root with persistent POS session restore.
//
// Developer Notes:
//   - Problem: Browser page refreshes (F5) reload the JavaScript bundle and wipe
//     in-memory React state (useState), forcing cashiers back to the login screen.
//   - Solution: Use @react-native-async-storage/async-storage to persist the active
//     session (@pos_active_session) across browser reloads and native restarts.
//   - Security: F10 Exit (handleLogout) explicitly deletes the stored session key,
//     ensuring unauthorized users cannot access POS billing after cashier sign-out.
// ==============================================================================

import React, { useState, useEffect } from "react";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View, ActivityIndicator, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import LoginScreen, {
  CashierProfile,
  TerminalProfile,
} from "./src/screens/login";
import PosBillingScreen from "./src/screens/pos_billing";
// JAVITH 04-12-2026,SuMu: Kept existing root session flow; added dedicated CustomerDisplayScreen
// for ?mode=customer-display second-monitor / external customer display URL.
import CustomerDisplayScreen from "./src/screens/CustomerDisplayScreen";
import { ConfigProvider } from "./src/config/ConfigProvider";
import { getBackendBaseUrl } from "./src/config/appConfig";

const API_URL = getBackendBaseUrl();

// Storage key used to store the serialized cashier and terminal session
// Author: JAVITH, BAVANI 28-10-2026: Unique storage key for persistent cashier authentication
const SESSION_STORAGE_KEY = "@pos_active_session";
// JAVITH 19-12-2026,SuMu: sessionStorage tab marker survives F5 refresh but is wiped when .exe/window closes,
// ensuring reopening the app always starts at LoginScreen.
const TAB_ALIVE_KEY = "@pos_tab_alive";

declare global {
  interface Window {
    electronPOS?: {
      onAppCloseRequested?: (cb: () => void) => () => void;
      confirmAppClose?: () => void;
    };
  }
}

export default function App() {
  // Cashier state (null = not authenticated, CashierProfile = logged in)
  const [currentUser, setCurrentUser] = useState<CashierProfile | null>(null);

  // Terminal state matching tblmaTerminal (HQPC1, etc.)
  const [currentTerminal, setCurrentTerminal] =
    useState<TerminalProfile | null>(null);

  // Smooth banner/toast notification on login screen after logout actions
  const [logoutNotice, setLogoutNotice] = useState<{
    message: string;
    type: "success" | "info";
  } | null>(null);

  // Loading state while restoring session from AsyncStorage on cold boot or refresh
  const [isRestoring, setIsRestoring] = useState(true);

  // ---------------------------------------------------------------------------
  // Session Restore on Startup / F5 Page Refresh
  // Author: JAVITH, BAVANI 28-10-2026: Automatically restores cashier and terminal state
  // from storage so the POS billing screen remains open after browser reload.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const restoreSession = async () => {
      try {
        // JAVITH 19-12-2026,SuMu: On Web/Electron, if sessionStorage marker is missing (fresh .exe/window launch),
        // clear stale localStorage session so cashier must log in again (F5 reload still keeps sessionStorage).
        if (Platform.OS === "web" && typeof window !== "undefined") {
          const isSameTab = window.sessionStorage?.getItem(TAB_ALIVE_KEY) === "1";
          if (!isSameTab) {
            await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
            return;
          }
        }
        // Read persisted session JSON from device/browser storage
        const stored = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
        if (stored) {
          const session = JSON.parse(stored);
          if (session && session.user) {
            // Restore cashier profile and terminal info
            let user = session.user;
            // If restored session lacks isSalesMan, fetch fresh user status or check UPS
            if (user.isSalesMan === undefined && user.userName) {
              try {
                const res = await fetch(`${API_URL}/api/auth/cashiers`);
                const data = await res.json();
                if (data.success && Array.isArray(data.cashiers)) {
                  const match = data.cashiers.find(
                    (c: any) =>
                      c.userCode?.toUpperCase() === user.userName?.toUpperCase() ||
                      c.userName?.toUpperCase() === user.userName?.toUpperCase()
                  );
                  if (match) {
                    user = { ...user, isSalesMan: Boolean(match.isSalesMan) };
                  }
                }
              } catch {}
            }
            setCurrentUser(user);
            setCurrentTerminal(session.terminal || null);
          }
        }
      } catch (e) {
        // Fallback gracefully to login screen if storage is corrupt or inaccessible
        console.warn("⚠️ Could not restore cashier session from storage.");
      } finally {
        // Finished checking storage, allow UI to render
        setIsRestoring(false);
      }
    };

    restoreSession();
  }, []);

  // ---------------------------------------------------------------------------
  // Cashier Login Success Handler
  // Author: JAVITH, BAVANI 28-10-2026: Saves authenticated user, terminal & paramMaster to AsyncStorage
  // ---------------------------------------------------------------------------
  const handleLoginSuccess = async (
    user: CashierProfile,
    terminal: TerminalProfile | null,
    paramMaster?: any,
    cashCustomerCode?: string,
  ) => {
    setCurrentUser(user);
    setCurrentTerminal(terminal);
    try {
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.sessionStorage?.setItem(TAB_ALIVE_KEY, "1");
      }
      // Serialize session object and persist across browser reloads
      await AsyncStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          user,
          terminal,
          paramMaster,
          cashCustomerCode,
          savedAt: new Date().toISOString(),
        }),
      );
    } catch (e) {
      console.warn("⚠️ Could not save session to storage.");
    }
  };

  // ---------------------------------------------------------------------------
  // Cashier Logout Handler (F10 Exit)
  // Author: JAVITH, BAVANI 28-10-2026: Deletes session from AsyncStorage to enforce security
  // ---------------------------------------------------------------------------
  const handleLogout = async (notice?: { message: string; type?: "success" | "info" }) => {
    setCurrentUser(null);
    setCurrentTerminal(null);
    if (notice) {
      setLogoutNotice({
        message: notice.message,
        type: notice.type || "success",
      });
    } else {
      setLogoutNotice(null);
    }
    try {
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.sessionStorage?.removeItem(TAB_ALIVE_KEY);
      }
      // Remove stored session key so next page refresh prompts for login credentials
      await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (e) {
      console.warn("⚠️ Could not remove session from storage.");
    }
  };

  // JAVITH 04-12-2026,SuMu: Render dedicated Second Display screen on Web when ?mode=customer-display is set
  const customerDisplayTerminal = React.useMemo(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return null;
    try {
      const params = new URLSearchParams(window.location.search || "");
      if (params.get("mode") === "customer-display") {
        return (params.get("terminal") || currentTerminal?.terminalCode || "").trim().toUpperCase();
      }
    } catch {}
    return null;
  }, [currentTerminal?.terminalCode]);

  // JAVITH 19-12-2026,SuMu: When on LoginScreen (not logged in), allow Electron X close immediately.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    if (currentUser || !window.electronPOS?.onAppCloseRequested) return;
    const unsubscribe = window.electronPOS.onAppCloseRequested(() => {
      window.electronPOS?.confirmAppClose?.();
    });
    return unsubscribe;
  }, [currentUser]);

  // Brief initial load while checking storage
  if (isRestoring) {
    return (
      <View style={[styles.container, styles.centerLoader]}>
        <ActivityIndicator size="large" color="#3d6c46" />
      </View>
    );
  }

  if (customerDisplayTerminal !== null) {
    return (
      <ConfigProvider>
        <View style={styles.container}>
          <CustomerDisplayScreen
            terminalCode={customerDisplayTerminal || currentTerminal?.terminalCode || ""}
          />
          <StatusBar style="light" />
        </View>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider>
      <View style={styles.container}>
        {!currentUser ? (
          <LoginScreen
            onLoginSuccess={handleLoginSuccess}
            logoutNotice={logoutNotice}
            onDismissNotice={() => setLogoutNotice(null)}
          />
        ) : (
          <PosBillingScreen
            onLogout={handleLogout}
            cashierName={currentUser.userName}
            cashierId={
              // JAVITH 19-12-2026,SuMu: Keep the display name and pass the sign-on UserCode for checkout.
              currentUser.userCode
            }
            cashierSessionToken={currentUser.sessionToken}
            terminalCode={currentTerminal?.terminalCode}
            locationCode={currentTerminal?.locationCode}
            isSalesMan={currentUser.isSalesMan}
          />
        )}
        <StatusBar style="dark" />
      </View>
    </ConfigProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f4f6f8",
  },
  centerLoader: {
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#f4f6f8",
  },
});
