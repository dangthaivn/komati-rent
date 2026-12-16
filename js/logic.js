// Logic thuần, dùng chung cho trình duyệt và kiểm thử Node.
export const DAY_MS = 24 * 60 * 60 * 1000;

export function usernameToEmail(username) {
  const value = String(username || '').trim().toLowerCase();
  if (!value) return '';
  if (value.includes('@')) return value;
  const safe = value.replace(/[^a-z0-9._-]/g, '');
  return safe ? `${safe}@komatirent.local` : '';
}

export function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function daysUntil(value, today = new Date()) {
  const target = parseDate(value);
  if (!target) return null;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const end = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.round((end - start) / DAY_MS);
}

export function isExpiringWithin(contract, days = 30, today = new Date()) {
  if (!contract || contract.status !== 'active') return false;
  const left = daysUntil(contract.endDate, today);
  return left !== null && left >= 0 && left <= days;
}

export function expiringContracts(contracts = [], days = 30, today = new Date()) {
  return contracts
    .filter((contract) => isExpiringWithin(contract, days, today))
    .sort((a, b) => daysUntil(a.endDate, today) - daysUntil(b.endDate, today));
}

export function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const digits = String(value ?? '').replace(/[^0-9-]/g, '');
  const n = Number(digits);
  return Number.isFinite(n) ? n : 0;
}
export function formatMoneyInput(value) {
  const n = parseMoney(value);
  return n ? new Intl.NumberFormat('vi-VN').format(n) : (String(value ?? '').trim() === '0' ? '0' : '');
}
export const BANKS = [
  ['Vietcombank', '970436'], ['BIDV', '970418'], ['VietinBank', '970415'],
  ['Agribank', '970405'], ['MB Bank', '970422'], ['Techcombank', '970407'],
  ['ACB', '970416'], ['VPBank', '970432'], ['TPBank', '970423'],
  ['Sacombank', '970403'], ['HDBank', '970437'], ['VIB', '970441'],
  ['SHB', '970443'], ['MSB', '970426'], ['OCB', '970448'], ['Eximbank', '970431'],
  ['SeABank', '970440'], ['LPBank', '970449'], ['Nam A Bank', '970428'],
  ['ABBank', '970425'], ['Viet Capital Bank', '970454'], ['KienlongBank', '970452'],
];
export function bankBinFor(name) {
  return BANKS.find(([n]) => n.toLowerCase() === String(name || '').trim().toLowerCase())?.[1] || '';
}
export function money(value) {
  const amount = Number(value || 0);
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(amount))}đ`;
}

export function calculateSettlement(contract, input = {}) {
  const finalElectric = Number(input.finalElectricReading ?? contract.initialElectricReading ?? 0);
  const finalWater = Number(input.finalWaterReading ?? contract.initialWaterReading ?? 0);
  const electricUsed = Math.max(0, finalElectric - Number(contract.initialElectricReading || 0));
  const waterUsed = Math.max(0, finalWater - Number(contract.initialWaterReading || 0));
  const electricAmount = electricUsed * Number(contract.electricPrice || 0);
  const waterAmount = waterUsed * Number(contract.waterPrice || 0);
  const deductions = Math.max(0, parseMoney(input.deductions));
  const otherCharges = Math.max(0, parseMoney(input.otherCharges));
  const deposit = Math.max(0, Number(contract.deposit || 0));
  const totalCharges = electricAmount + waterAmount + deductions + otherCharges;
  const balance = deposit - totalCharges; // >0 hoàn cọc, <0 thu thêm
  return {
    finalElectricReading: finalElectric,
    finalWaterReading: finalWater,
    electricUsed,
    waterUsed,
    electricAmount,
    waterAmount,
    deductions,
    otherCharges,
    totalCharges,
    deposit,
    refundAmount: Math.max(0, balance),
    extraAmount: Math.max(0, -balance),
  };
}

export function roomStatusLabel(status) {
  return {
    vacant: 'Trống',
    occupied: 'Đang thuê',
    maintenance: 'Đang bảo trì',
  }[status] || status || '—';
}

export function contractStatusLabel(status) {
  return { active: 'Đang hiệu lực', ended: 'Đã thanh lý' }[status] || status || '—';
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function currentPeriod(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}
export function periodLabel(period) {
  const [y, m] = String(period || '').split('-');
  return y && m ? `tháng ${Number(m)}/${y}` : String(period || '');
}
export function invoiceIdFor(roomId, period) { return `${roomId}_${period}`; }

export function calculateInvoice(contract, settings = {}, input = {}) {
  const electricOld = Number(input.electricOld ?? contract.initialElectricReading ?? 0);
  const waterOld = Number(input.waterOld ?? contract.initialWaterReading ?? 0);
  const electricNew = Number(input.electricNew ?? electricOld);
  const waterNew = Number(input.waterNew ?? waterOld);
  const meterReplaced = Boolean(input.meterReplaced);
  if (!meterReplaced && electricNew < electricOld) throw new Error('Chỉ số điện mới nhỏ hơn chỉ số cũ. Vui lòng kiểm tra lại chỉ số.');
  if (!meterReplaced && waterNew < waterOld) throw new Error('Chỉ số nước mới nhỏ hơn chỉ số cũ. Vui lòng kiểm tra lại chỉ số.');
  if (meterReplaced && !String(input.meterNote || '').trim()) throw new Error('Thay đồng hồ bắt buộc nhập ghi chú.');
  const electricUsed = meterReplaced ? Math.max(0, Number(input.electricUsedOverride ?? electricNew)) : electricNew - electricOld;
  const waterUsed = meterReplaced ? Math.max(0, Number(input.waterUsedOverride ?? waterNew)) : waterNew - waterOld;
  const rent = Number(contract.rent || 0);
  const electricPrice = Number(contract.electricPrice ?? settings.defaultElectricPrice ?? 0);
  const waterPrice = Number(contract.waterPrice ?? settings.defaultWaterPrice ?? 0);
  const electricAmount = Math.round(electricUsed * electricPrice);
  const waterAmount = Math.round(waterUsed * waterPrice);
  const serviceFee = Math.max(0, parseMoney(input.serviceFee ?? settings.defaultServiceFee ?? contract.monthlyServiceFee ?? 0));
  const garbageFee = Math.max(0, parseMoney(input.garbageFee ?? contract.cleaningFee ?? settings.garbageFee ?? 0));
  const wifiFee = Math.max(0, parseMoney(input.wifiFee ?? contract.wifiFee ?? settings.wifiFee ?? 0));
  const otherFee = Math.max(0, parseMoney(input.otherFee ?? contract.otherFee ?? 0));
  const total = rent + electricAmount + waterAmount + serviceFee + garbageFee + wifiFee + otherFee;
  return { electricOld, electricNew, electricUsed, electricPrice, electricAmount,
    waterOld, waterNew, waterUsed, waterPrice, waterAmount,
    rent, serviceFee, garbageFee, cleaningFee: garbageFee, wifiFee, otherFee, total, meterReplaced, note: String(input.note || '').trim(),
    meterNote: String(input.meterNote || '').trim() };
}

export function invoiceStatus(total, paidAmount) {
  if (Number(paidAmount || 0) <= 0) return 'unpaid';
  return Number(paidAmount) >= Number(total) ? 'paid' : 'partial';
}
export function invoiceStatusLabel(status) {
  return { unpaid: 'Chưa thu', partial: 'Thu một phần', paid: 'Đã thu đủ' }[status] || status || '—';
}
export function ticketStatusLabel(status) {
  return { pending: 'Chờ tiếp nhận', in_progress: 'Đang sửa', done: 'Hoàn thành' }[status] || status || '—';
}

export function vietQrUrl(settings = {}, amount = 0, addInfo = '') {
  const bin = String(settings.bankBin || '').replace(/\D/g, '');
  const account = String(settings.bankAccount || '').replace(/\s/g, '');
  if (!bin || !account) return '';
  const params = new URLSearchParams();
  if (Number(amount) > 0) params.set('amount', String(Math.round(Number(amount))));
  if (addInfo) params.set('addInfo', addInfo);
  if (settings.accountHolder) params.set('accountName', settings.accountHolder);
  return `https://img.vietqr.io/image/${bin}-${account}-compact2.png?${params.toString()}`;
}

export function monthlyRevenue(invoices = [], payments = [], months = 6, today = new Date()) {
  const result = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const period = currentPeriod(d);
    const billed = invoices.filter((x) => x.period === period).reduce((s, x) => s + Number(x.total || 0), 0);
    const collected = payments.filter((x) => String(x.paidAt || '').slice(0, 7) === period)
      .reduce((s, x) => s + Number(x.amount || 0), 0);
    result.push({ period, label: `${d.getMonth() + 1}/${d.getFullYear()}`, billed, collected });
  }
  return result;
}
