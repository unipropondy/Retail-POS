// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subPrintReceipt_PD. Keep app-specific integration separate.
// JAVITH 21-12-2026,SuMu: Exercise existing receipt and reprint item rows without opening the printer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSaleReceipt } = require('../utils/receiptBuilder');

const sample = [
  { inventoryCode: '106567', description: 'SURAIKAI INDIA (BOTTLE GOURD)', qty: 0.26, price: 7, netAmount: 1.82 },
  { code: '123484', description: 'DESIGN AGAL WITH WAX', qty: 2, price: 6.6 },
  { code: '123597', description: 'AGAL 5 STAR', qty: 1, price: 0.9 },
];

function rawItemSection(template, items = sample, CompanyShortCode = '') {
  const text = buildSaleReceipt({ template, items, company: { CompanyShortCode } }).toString();
  const sep = '-'.repeat(42);
  const afterHeader = text.split(`Amount\n${sep}\n`)[1];
  const body = afterHeader.split(`\n${sep}`)[0].split('\n');
  assert.ok(body.every((line) => line.length <= 42), `Line exceeded 42 chars in ${template}`);
  return body;
}

function rows(template, items = sample, CompanyShortCode = '') {
  return rawItemSection(template, items, CompanyShortCode).map((line) => line.trim().replace(/\s+/g, ' '));
}

test('Template1 shows inventory code and quantity even for fractions and singles', () => {
  const lines = rows('Template1');
  assert.match(lines[0], /^1 106567 SURAIKAI/);
  assert.deepEqual([lines[1], lines[3], lines[5]], ['0.26 1.82', '2 13.20', '1 0.90']);
  assert.equal(rows('Template1', sample, 'LC')[4], '3 AGAL 5 STAR');
});

test('Template2 prints numeric columns without a multiplication symbol', () => {
  const lines = rows('Template2');
  assert.deepEqual([lines[1], lines[3], lines[5]], ['0.26 7.00 1.82', '2 6.60 13.20', '1 0.90 0.90']);
  assert.equal(rows('Template2', sample, 'SMS')[1], '0.26 1.82');
});

test('Template3 keeps long descriptions, deposits and supplied line values', () => {
  assert.deepEqual(rows('Template3').slice(0, 2), ['1 SURAIKAI INDIA (BOTTLE GOURD)', '0.26 1.82']);
  assert.deepEqual(rows('Template3', [{ Description: 'BCRS DEPOSIT', Qty: 1, NetAmount: 0.1 }]), ['1 BCRS DEPOSIT*', '1 0.10']);
  const discounted = { description: 'Tea', qty: 2, price: 5, discount: 1 };
  assert.equal(rows('Template3', [{ ...discounted, amount: 9 }])[1], '2 9.00');
  assert.equal(rows('Template3', [{ ...discounted, totalValue: 10, netAmount: 8 }])[1], '2 9.00');
});

test('STL compact layout suppresses the extra line for 0.26 and 1 unless company rules require it', () => {
  const lines = rows('STL');
  assert.equal(lines.length, 4);
  assert.equal(lines[2], '2 6.60 13.20');
  assert.equal(lines[3], '3 123597 AGAL 5 STAR 0.90');
  assert.equal(rows('STL', sample, 'SMS').length, 6);
  for (const co of ['AIL', 'SRI', 'SVS', 'LAM']) {
    assert.equal(rows('STL', sample, co).length, 6, `Expected 6 lines for STL ${co}`);
  }
});

test('Numeric values stay right-aligned at identical fixed column edges across KG, PCS, and large amounts', () => {
  const kgAndPcs = [
    { code: 'K1', description: 'VEG A', qty: 0.26, price: 7, netAmount: 1.82 },
    { code: 'K2', description: 'VEG B', qty: 0.375, price: 8, netAmount: 3.0 },
    { code: 'K3', description: 'VEG C', qty: 0.5, price: 6, netAmount: 3.0 },
    { code: 'K4', description: 'VEG D', qty: 1, price: 7, netAmount: 7.0 },
    { code: 'K5', description: 'VEG E', qty: 1.25, price: 8, netAmount: 10.0 },
    { code: 'K6', description: 'VEG F', qty: 2, price: 7, netAmount: 14.0 },
    { code: 'P1', description: 'PCS 10', qty: 10, price: 1.5, amount: 15.0 },
    { code: 'P2', description: 'PCS 100', qty: 100, price: 999.99, amount: 99999.0 },
  ];

  // T1 & T3: Qty right-edge = 29, Amount right-edge = 42, no KG suffix.
  for (const tpl of ['Template1', 'Template3']) {
    const raw = rawItemSection(tpl, kgAndPcs);
    assert.ok(!raw.join('\n').includes('KG'), `${tpl} must not append KG suffix`);
    const numLines = raw.filter((_, i) => i % 2 === 1);
    for (const ln of numLines) {
      assert.equal(ln.length, 42);
      assert.ok(ln[28] !== ' ', `${tpl} Qty must end at col 29: "${ln}"`);
      assert.equal(ln[29], ' ', `${tpl} must have gap after Qty col 29: "${ln}"`);
      assert.ok(ln[41] !== ' ', `${tpl} Amount must end at col 42: "${ln}"`);
    }
  }

  // T2: Qty right-edge = 22, U/Price right-edge = 32, Amount right-edge = 42.
  const t2Raw = rawItemSection('Template2', kgAndPcs);
  const t2NumLines = t2Raw.filter((_, i) => i % 2 === 1);
  for (const ln of t2NumLines) {
    assert.equal(ln.length, 42);
    assert.ok(ln[21] !== ' ', `T2 Qty must end at col 22: "${ln}"`);
    assert.equal(ln[22], ' ', `T2 must have gap after Qty col 22: "${ln}"`);
    assert.ok(ln[31] !== ' ', `T2 U/Price must end at col 32: "${ln}"`);
    assert.equal(ln[32], ' ', `T2 must have gap after U/Price col 32: "${ln}"`);
    assert.ok(ln[41] !== ' ', `T2 Amount must end at col 42: "${ln}"`);
  }
});

test('Total Qty avoids JavaScript floating-point noise and T3 indents wrapped descriptions', () => {
  const txt = buildSaleReceipt({
    template: 'Template3',
    items: [
      { code: 'F1', description: 'ITEM ONE WITH A VERY LONG DESCRIPTION THAT WRAPS', qty: 0.1, price: 10, netAmount: 1 },
      { code: 'F2', description: 'ITEM TWO', qty: 0.2, price: 10, netAmount: 2 },
    ],
    company: { CompanyShortCode: '' },
  }).toString();
  assert.ok(!txt.includes('0.30000000000000004'), 'Total Qty must not leak float noise');
  assert.match(txt, /Total Qty\s*:\s*0\.3\b/);
  const lines = rawItemSection('Template3', [
    { code: 'F1', description: 'ITEM ONE WITH A VERY LONG DESCRIPTION THAT WRAPS', qty: 0.1, price: 10, netAmount: 1 },
  ]);
  assert.ok(lines[1].startsWith('     '), `Wrapped T3 continuation line should indent 5 spaces: "${lines[1]}"`);
});

test('Discount lines respect per-template clsPrint.vb rules', () => {
  const discItem = [{ code: 'D1', description: 'DISCOUNTED', qty: 2, price: 5, discount: 1, totalValue: 10 }];
  assert.ok(!rows('Template1', discItem).some((l) => l.includes('Discount')), 'T1 hides item discount line');
  assert.ok(rows('Template2', discItem).some((l) => l.includes('(Discount : -1.00)')), 'T2 shows item discount line');
  assert.ok(rows('Template3', discItem).some((l) => l.includes('(Discount : -1.00)')), 'T3 shows item discount line');
  assert.ok(rows('STL', discItem).some((l) => l.includes('(Discount : -1.00)')), 'STL shows item discount line');
});
