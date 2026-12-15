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
  const deductions = Math.max(0, Number(input.deductions || 0));
  const otherCharges = Math.max(0, Number(input.otherCharges || 0));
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
