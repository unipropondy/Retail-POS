async function testLiveServerCheckout() {
  console.log('Sending real application checkout payload to http://localhost:5000/api/cart/checkout ...');
  try {
    const payload = {
      terminalCode: "HQPC1",
      cashierId: "UPS",
      locationCode: "HQ",
      items: [
        {
          code: "215036",
          description: "VEG $1.20",
          qty: 1,
          price: 4.00,
          disc: 0,
          uom: "PCS"
        }
      ],
      payMode: "CASH",
      payments: [
        {
          payMode: "CASH",
          amount: 4.00,
          slipNo: ""
        }
      ],
      tenderAmount: 10.00,
      totalValue: 4.00,
      netTotal: 4.00,
      detailDiscount: 0,
      billDiscount: 0,
      billDiscPerc: 0,
      tax: 0,
      roundOff: 0,
      balance: 6.00,
      customerCode: "CASH",
      customerName: "CASH",
      salesType: "CASH",
      gstType: "Z"
    };

    const res = await fetch('http://localhost:5000/api/cart/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    console.log('RESPONSE STATUS:', res.status);
    console.log('RESPONSE DATA:', JSON.stringify(data, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('ERROR CALLING LIVE SERVER:', err);
    process.exit(1);
  }
}

testLiveServerCheckout();
