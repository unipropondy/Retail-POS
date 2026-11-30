const fetch = globalThis.fetch || require('node-fetch');

async function testCreditCheckout() {
  console.log('Sending test CREDIT checkout to http://localhost:5000/api/cart/checkout...');

  const payload = {
    terminalCode: 'HQPC1',
    cashierId: 'UPS',
    locationCode: 'HQ',
    items: [
      {
        code: '100215',
        description: 'DRINKS',
        qty: 1,
        price: 10.00,
        disc: 0,
        amount: 10.00,
        gstPrec: 0,
      }
    ],
    payMode: 'CREDIT',
    payments: [
      {
        payMode: 'CREDIT',
        amount: 10.00,
        slipNo: 'CR-REF-99'
      }
    ],
    tenderAmount: 10.00,
    totalValue: 10.00,
    netTotal: 10.00,
    detailDiscount: 0,
    billDiscount: 0,
    billDiscPerc: 0,
    tax: 0,
    roundOff: 0,
    balance: 0,
    customerCode: 'HQ000001',
    customerName: 'PRIYA',
    salesType: 'CREDIT',
    gstType: 'Z'
  };

  const res = await fetch('http://localhost:5000/api/cart/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const data = await res.json();
  console.log('Status:', res.status);
  console.log('Response:', data);
}

testCreditCheckout().catch(console.error);
