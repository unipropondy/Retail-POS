// ==============================================================================
// Author: JAVITH, BAVANI 29-10-2026
// Project: Supermarket Retail POS
// File: src/utils/theme.ts
// Description: Global Theme & Typography Settings for Login & POS Station
// ==============================================================================

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

export interface ThemeConfig {
  id: string;
  name: string;
  primary: string;
  primaryHover: string;
  accent: string;
  bg: string;
  surface: string;
  cardBg: string;
  borderColor: string;
  textDark: string;
  textMuted: string;
  tableHeaderBg: string;
  tableHeaderColor: string;
  isDark?: boolean;
}

export interface FontOption {
  id: string;
  name: string;
  fontFamily: string;
  monoFontFamily: string;
}

export const THEME_STORAGE_KEY = "@pos_theme_setting";
export const FONT_STORAGE_KEY = "@pos_font_setting";

export const THEMES: ThemeConfig[] = [
{
    id: "royal_crimson",
    name: "Royal Crimson (Default)",
    primary: "#881337",
    primaryHover: "#9f1239",
    accent: "#F43F5E",
    bg: "#FFF1F2",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FECDD3",
    textDark: "#4C0519",
    textMuted: "#9F1239",
    tableHeaderBg: "#881337",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "greenmart",
    name: "GreenMart POS",
    primary: "#1b5e20",
    primaryHover: "#2e7d32",
    accent: "#f59e0b",
    bg: "#f4f6f8",
    surface: "#ffffff",
    cardBg: "#ffffff",
    borderColor: "#e2e8f0",
    textDark: "#0f172a",
    textMuted: "#64748b",
    tableHeaderBg: "#1b5e20",
    tableHeaderColor: "#ffffff",
  },
  {
    id: "luxury_warm",
    name: "Warm Luxury",
    primary: "#1E3129",
    primaryHover: "#2d473b",
    accent: "#B88E5E",
    bg: "#F7F5F0",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#E6E0D6",
    textDark: "#1A211C",
    textMuted: "#6B655C",
    tableHeaderBg: "#1E3129",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "ocean_navy",
    name: "Ocean Navy",
    primary: "#0F2942",
    primaryHover: "#183e63",
    accent: "#0284C7",
    bg: "#EFF6FF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#BFDBFE",
    textDark: "#0F172A",
    textMuted: "#475569",
    tableHeaderBg: "#0F2942",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "midnight_dark",
    name: "Midnight Dark",
    primary: "#2563EB",
    primaryHover: "#3b82f6",
    accent: "#38BDF8",
    bg: "#0B1120",
    surface: "#111827",
    cardBg: "#1E293B",
    borderColor: "#334155",
    textDark: "#F8FAFC",
    textMuted: "#94A3B8",
    tableHeaderBg: "#1E293B",
    tableHeaderColor: "#38BDF8",
    isDark: true,
  },
    {
    id: "classic_amber",
    name: "Amber Corporate",
    primary: "#B45309",
    primaryHover: "#D97706",
    accent: "#F59E0B",
    bg: "#FFFBEB",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FDE68A",
    textDark: "#451A03",
    textMuted: "#78350F",
    tableHeaderBg: "#B45309",
    tableHeaderColor: "#FFFFFF",
  },
  // JAVITH 24-12-2026,SuMu: Added extended predefined POS themes while preserving all existing themes.
  {
    id: "burgundy_classic",
    name: "Burgundy Classic",
    primary: "#7A0C2E",
    primaryHover: "#5C0922",
    accent: "#E11D48",
    bg: "#FFF5F7",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FBCFE8",
    textDark: "#3F0516",
    textMuted: "#881337",
    tableHeaderBg: "#7A0C2E",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "royal_blue",
    name: "Royal Blue",
    primary: "#1D4ED8",
    primaryHover: "#1E40AF",
    accent: "#3B82F6",
    bg: "#EFF6FF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#BFDBFE",
    textDark: "#1E3A8A",
    textMuted: "#3B82F6",
    tableHeaderBg: "#1D4ED8",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "sky_blue",
    name: "Sky Blue",
    primary: "#0284C7",
    primaryHover: "#0369A1",
    accent: "#38BDF8",
    bg: "#F0F9FF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#BAE6FD",
    textDark: "#0C4A6E",
    textMuted: "#0369A1",
    tableHeaderBg: "#0284C7",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "emerald_green",
    name: "Emerald Green",
    primary: "#059669",
    primaryHover: "#047857",
    accent: "#10B981",
    bg: "#ECFDF5",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#A7F3D0",
    textDark: "#064E3B",
    textMuted: "#047857",
    tableHeaderBg: "#059669",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "forest_green",
    name: "Forest Green",
    primary: "#166534",
    primaryHover: "#14532D",
    accent: "#22C55E",
    bg: "#F0FDF4",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#BBF7D0",
    textDark: "#052E16",
    textMuted: "#15803D",
    tableHeaderBg: "#166534",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "teal_pos",
    name: "Teal",
    primary: "#0F766E",
    primaryHover: "#115E59",
    accent: "#14B8A6",
    bg: "#F0FDFA",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#99F6E4",
    textDark: "#134E4A",
    textMuted: "#0F766E",
    tableHeaderBg: "#0F766E",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "purple_pos",
    name: "Purple",
    primary: "#7E22CE",
    primaryHover: "#6B21A8",
    accent: "#A855F7",
    bg: "#FAF5FF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#E9D5FF",
    textDark: "#3B0764",
    textMuted: "#6B21A8",
    tableHeaderBg: "#7E22CE",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "violet_pos",
    name: "Violet",
    primary: "#6D28D9",
    primaryHover: "#5B21B6",
    accent: "#8B5CF6",
    bg: "#F5F3FF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#DDD6FE",
    textDark: "#2E1065",
    textMuted: "#5B21B6",
    tableHeaderBg: "#6D28D9",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "rose_pink",
    name: "Rose Pink",
    primary: "#BE185D",
    primaryHover: "#9D174D",
    accent: "#EC4899",
    bg: "#FDF2F8",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FBCFE8",
    textDark: "#500724",
    textMuted: "#9D174D",
    tableHeaderBg: "#BE185D",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "ruby_red",
    name: "Ruby Red",
    primary: "#B91C1C",
    primaryHover: "#991B1B",
    accent: "#EF4444",
    bg: "#FEF2F2",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FECACA",
    textDark: "#450A0A",
    textMuted: "#991B1B",
    tableHeaderBg: "#B91C1C",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "orange_pos",
    name: "Orange",
    primary: "#C2410C",
    primaryHover: "#9A3412",
    accent: "#F97316",
    bg: "#FFF7ED",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FED7AA",
    textDark: "#431407",
    textMuted: "#9A3412",
    tableHeaderBg: "#C2410C",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "golden_yellow",
    name: "Golden Yellow",
    primary: "#A16207",
    primaryHover: "#854D0E",
    accent: "#EAB308",
    bg: "#FEFCE8",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#FEF08A",
    textDark: "#422006",
    textMuted: "#854D0E",
    tableHeaderBg: "#A16207",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "slate_grey",
    name: "Slate Grey",
    primary: "#334155",
    primaryHover: "#1E293B",
    accent: "#64748B",
    bg: "#F8FAFC",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#CBD5E1",
    textDark: "#0F172A",
    textMuted: "#475569",
    tableHeaderBg: "#334155",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "midnight_dark",
    name: "Midnight Dark",
    primary: "#3B82F6",
    primaryHover: "#2563EB",
    accent: "#60A5FA",
    bg: "#0F172A",
    surface: "#1E293B",
    cardBg: "#1E293B",
    borderColor: "#334155",
    textDark: "#F8FAFC",
    textMuted: "#94A3B8",
    tableHeaderBg: "#020617",
    tableHeaderColor: "#F8FAFC",
    isDark: true,
  },
  {
    id: "charcoal_dark",
    name: "Charcoal Dark",
    primary: "#10B981",
    primaryHover: "#059669",
    accent: "#34D399",
    bg: "#18181B",
    surface: "#27272A",
    cardBg: "#27272A",
    borderColor: "#3F3F46",
    textDark: "#FAFAFA",
    textMuted: "#A1A1AA",
    tableHeaderBg: "#09090B",
    tableHeaderColor: "#FAFAFA",
    isDark: true,
  },
  {
    id: "modern_light",
    name: "Modern Light",
    primary: "#111827",
    primaryHover: "#1F2937",
    accent: "#2563EB",
    bg: "#F9FAFB",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#E5E7EB",
    textDark: "#111827",
    textMuted: "#6B7280",
    tableHeaderBg: "#111827",
    tableHeaderColor: "#FFFFFF",
  },
  {
    id: "classic_bw",
    name: "Classic Black & White",
    primary: "#000000",
    primaryHover: "#1F2937",
    accent: "#4B5563",
    bg: "#FFFFFF",
    surface: "#FFFFFF",
    cardBg: "#FFFFFF",
    borderColor: "#000000",
    textDark: "#000000",
    textMuted: "#374151",
    tableHeaderBg: "#000000",
    tableHeaderColor: "#FFFFFF",
  },
];

export const FONTS: FontOption[] = [
  {
    id: "inter",
    name: "Inter / Modern Sans",
    fontFamily: Platform.select({
      web: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      default: "normal",
    }) || "normal",
    monoFontFamily: Platform.select({
      web: '"JetBrains Mono", Consolas, monospace',
      default: "monospace",
    }) || "monospace",
  },
  {
    id: "roboto",
    name: "Roboto Clean",
    fontFamily: Platform.select({
      web: 'Roboto, -apple-system, sans-serif',
      default: "normal",
    }) || "normal",
    monoFontFamily: Platform.select({
      web: '"Roboto Mono", Menlo, monospace',
      default: "monospace",
    }) || "monospace",
  },
  {
    id: "poppins",
    name: "Poppins / Geometric",
    fontFamily: Platform.select({
      web: 'Poppins, -apple-system, sans-serif',
      default: "normal",
    }) || "normal",
    monoFontFamily: Platform.select({
      web: 'monospace',
      default: "monospace",
    }) || "monospace",
  },
  {
    id: "system",
    name: "System Default",
    fontFamily: Platform.select({
      web: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      default: "normal",
    }) || "normal",
    monoFontFamily: Platform.select({
      web: 'monospace',
      default: "monospace",
    }) || "monospace",
  },
  {
    id: "pos_mono",
    name: "POS Terminal Monospace",
    fontFamily: Platform.select({
      web: '"Courier New", Courier, monospace',
      default: "monospace",
    }) || "monospace",
    monoFontFamily: Platform.select({
      web: '"Courier New", Courier, monospace',
      default: "monospace",
    }) || "monospace",
  },
  // JAVITH 24-12-2026,SuMu: Added extended system/web font options while preserving all existing fonts.
  { id: "segoe_ui", name: "Segoe UI", fontFamily: Platform.select({ web: '"Segoe UI", system-ui, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: 'Consolas, monospace', default: "monospace" }) || "monospace" },
  { id: "roboto", name: "Roboto", fontFamily: Platform.select({ web: 'Roboto, Arial, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "arial", name: "Arial", fontFamily: Platform.select({ web: 'Arial, Helvetica, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "verdana", name: "Verdana", fontFamily: Platform.select({ web: 'Verdana, Geneva, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "tahoma", name: "Tahoma", fontFamily: Platform.select({ web: 'Tahoma, Geneva, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "trebuchet", name: "Trebuchet MS", fontFamily: Platform.select({ web: '"Trebuchet MS", Helvetica, sans-serif', default: "System" }) || "System", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "georgia", name: "Georgia", fontFamily: Platform.select({ web: 'Georgia, serif', default: "serif" }) || "serif", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "times", name: "Times New Roman", fontFamily: Platform.select({ web: '"Times New Roman", Times, serif', default: "serif" }) || "serif", monoFontFamily: Platform.select({ web: '"Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "consolas", name: "Consolas", fontFamily: Platform.select({ web: 'Consolas, "Courier New", monospace', default: "monospace" }) || "monospace", monoFontFamily: Platform.select({ web: 'Consolas, "Courier New", monospace', default: "monospace" }) || "monospace" },
  { id: "lucida_console", name: "Lucida Console", fontFamily: Platform.select({ web: '"Lucida Console", Monaco, monospace', default: "monospace" }) || "monospace", monoFontFamily: Platform.select({ web: '"Lucida Console", Monaco, monospace', default: "monospace" }) || "monospace" },
];

// Helper to load theme preferences from AsyncStorage
export async function getSavedTheme(): Promise<ThemeConfig> {
  try {
    const id = await AsyncStorage.getItem(THEME_STORAGE_KEY);
    if (id) {
      const found = THEMES.find((t) => t.id === id);
      if (found) return found;
    }
  } catch (e) {
    console.warn("Could not read saved theme:", e);
  }
  return THEMES[0];
}

// Helper to load font preferences from AsyncStorage
export async function getSavedFont(): Promise<FontOption> {
  try {
    const id = await AsyncStorage.getItem(FONT_STORAGE_KEY);
    if (id) {
      const found = FONTS.find((f) => f.id === id);
      if (found) return found;
    }
  } catch (e) {
    console.warn("Could not read saved font:", e);
  }
  return FONTS[0];
}

// Helper to save theme
export async function saveThemePreference(themeId: string): Promise<void> {
  try {
    await AsyncStorage.setItem(THEME_STORAGE_KEY, themeId);
  } catch (e) {
    console.warn("Could not save theme preference:", e);
  }
}

// Helper to save font
export async function saveFontPreference(fontId: string): Promise<void> {
  try {
    await AsyncStorage.setItem(FONT_STORAGE_KEY, fontId);
  } catch (e) {
    console.warn("Could not save font preference:", e);
  }
}
