import assert from 'node:assert/strict';
import {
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
