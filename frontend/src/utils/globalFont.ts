// JAVITH 16-12-2026,SuMu: Centralized global GridFontSize utility synced with System Configuration -> General -> Grid Font Size.

let currentGridFontSize = 17;

export function getGlobalGridFontSize(): number {
  return currentGridFontSize;
}

export function getGlobalGridFontScale(): number {
  return currentGridFontSize / 17;
}

export function setGlobalGridFontSize(size: number): void {
  const parsed = Number(size);
  if (!Number.isFinite(parsed) || parsed <= 0) return;
  currentGridFontSize = parsed;

  if (typeof document !== "undefined" && document.documentElement) {
    const scale = parsed / 17;
    document.documentElement.style.setProperty("--pos-grid-font-size", `${parsed}px`);
    document.documentElement.style.setProperty("--pos-grid-font-scale", String(scale));
    document.documentElement.style.fontSize = `${Math.max(12, Math.min(24, parsed * (16 / 17))).toFixed(2)}px`;
  }
}
