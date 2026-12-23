// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb fncHoldDetailSave, subReleaseSalesDetail. Keep app-specific integration separate.
// JAVITH 22-12-2026,SuMu: billing saves the charged price separately from retail.
// Tag only confirmed price reductions so promotion discounts remain recalculable.
function heldPricing(item, retailPrice) {
  const price = Number(item.price);
  const charge = Number(item.charge);
  const carton = item.itemType === 'CARTON';
  const changed = !carton && item.isPriceChanged === true && charge > 0 && charge < price;
  return {
    price: changed ? charge : price,
    retailPrice: changed ? price : Number(retailPrice) || price,
    remarks: carton ? '[POS:CARTON]' : changed ? '[POS:PRICE]' : '',
  };
}

// JAVITH 22-12-2026,SuMu: Keep the normal and carton paths. Restore the manual discount
// once so both promotion recalculation and a later temp-cart reload use the same charge.
function releasedPricing(row) {
  const tag = String(row.Remarks || '').trim();
  const carton = tag === '[POS:CARTON]';
  const changed = tag === '[POS:PRICE]';
  const price = Number(changed ? row.RetailPrice : row.Price);
  return {
    price,
    charge: carton ? Number(row.TotalValue) / Number(row.Qty) : Number(row.Price),
    isPriceChanged: changed,
    manualDisc: changed || carton ? Number(row.Discount || 0) : undefined,
    itemType: carton ? 'CARTON' : '0',
    gstPrec: carton || changed ? Number(row.TaxPerc || 0) : 0,
  };
}

module.exports = { heldPricing, releasedPricing };
