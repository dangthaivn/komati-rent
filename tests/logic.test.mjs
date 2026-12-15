import assert from 'node:assert/strict';
import { parseMoney, formatMoneyInput, bankBinFor, calculateInvoice, invoiceIdFor, invoiceStatus, vietQrUrl, monthlyRevenue,
  calculateSettlement, daysUntil, expiringContracts, usernameToEmail,
} from '../js/logic.js';

assert.equal(usernameToEmail('Admin'), 'admin@komatirent.local');
assert.equal(usernameToEmail('0901000001'), '0901000001@komatirent.local');
assert.equal(usernameToEmail('Sep@Example.com'), 'sep@example.com');

const today = new Date('2026-12-15T12:00:00');
assert.equal(daysUntil('2026-12-15', today), 0);
assert.equal(daysUntil('2027-01-14', today), 30);
assert.equal(daysUntil('2027-01-15', today), 31);

const contracts = [
  { id: 'a', status: 'active', endDate: '2027-01-14' },
  { id: 'b', status: 'active', endDate: '2027-01-15' },
  { id: 'c', status: 'ended', endDate: '2026-12-20' },
  { id: 'd', status: 'active', endDate: '2026-12-14' },
];
assert.deepEqual(expiringContracts(contracts, 30, today).map((c) => c.id), ['a']);

const refund = calculateSettlement({
  deposit: 2500000, electricPrice: 3500, waterPrice: 15000,
  initialElectricReading: 1200, initialWaterReading: 80,
}, { finalElectricReading: 1300, finalWaterReading: 90, deductions: 200000 });
assert.equal(refund.electricAmount, 350000);
assert.equal(refund.waterAmount, 150000);
assert.equal(refund.totalCharges, 700000);
assert.equal(refund.refundAmount, 1800000);
assert.equal(refund.extraAmount, 0);

const extra = calculateSettlement({
  deposit: 1000000, electricPrice: 3500, waterPrice: 15000,
  initialElectricReading: 0, initialWaterReading: 0,
}, { finalElectricReading: 300, finalWaterReading: 20, deductions: 100000 });
assert.equal(extra.totalCharges, 1450000);
assert.equal(extra.refundAmount, 0);
assert.equal(extra.extraAmount, 450000);

console.log('logic.test.mjs: OK');

const inv = calculateInvoice({ rent: 2500000, electricPrice: 3500, waterPrice: 15000, monthlyServiceFee: 100000, initialElectricReading: 1200, initialWaterReading: 80 },
  { garbageFee: 30000, wifiFee: 50000 }, { electricNew: 1300, waterNew: 90 });
assert.equal(inv.electricAmount, 350000); assert.equal(inv.waterAmount, 150000);
assert.equal(inv.total, 2500000 + 350000 + 150000 + 100000 + 30000 + 50000);
assert.throws(() => calculateInvoice({ rent: 1, initialElectricReading: 100, initialWaterReading: 0 }, {}, { electricNew: 99, waterNew: 0 }));
assert.throws(() => calculateInvoice({ rent: 1, initialElectricReading: 100, initialWaterReading: 0 }, {}, { electricNew: 5, waterNew: 0, meterReplaced: true }));
assert.equal(invoiceIdFor('room-p101', '2026-12'), 'room-p101_2026-12');
assert.equal(invoiceStatus(100, 0), 'unpaid'); assert.equal(invoiceStatus(100, 40), 'partial'); assert.equal(invoiceStatus(100, 100), 'paid');
assert.ok(vietQrUrl({ bankBin: '970436', bankAccount: '123456', accountHolder: 'A' }, 1000, 'P101').includes('970436-123456'));
assert.equal(monthlyRevenue([{ period: '2026-12', total: 10 }], [{ paidAt: '2026-12-05', amount: 7 }], 1, new Date('2026-12-15'))[0].collected, 7);
console.log('phase2-3 logic: OK');

assert.equal(parseMoney('3.000.000'), 3000000);
assert.equal(formatMoneyInput(3000000), '3.000.000');
assert.equal(bankBinFor('Vietcombank'), '970436');
assert.equal(bankBinFor('MB Bank'), '970422');
console.log('money/bank: OK');
