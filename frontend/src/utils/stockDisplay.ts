// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb txtInventoryCode_Leave, subDisplayHeader. Keep app-specific integration separate.
// JAVITH 21-12-2026,SuMu: frmPos1.vb subDisplayHeader calls fncGetQtyByItem. Show on-hand at the till location, never a sum across shops.
export function stockKey(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

export function branchOnHand(
  response: { success: boolean; inventoryCode: string; locations: { LocationCode: string; QtyOnHand: number }[] },
  code: string,
  location: string,
): number | undefined {
  if (!stockKey(code) || !stockKey(location) || !response?.success ||
      stockKey(response.inventoryCode) !== stockKey(code) || !Array.isArray(response.locations)) return;
  let total = 0;
  for (const row of response.locations) {
    if (stockKey(row.LocationCode) !== stockKey(location)) continue;
    if (row.QtyOnHand == null || !Number.isFinite(Number(row.QtyOnHand))) return;
    total += Number(row.QtyOnHand);
  }
  return Number(total.toFixed(6));
}
