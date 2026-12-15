import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';
import {
  calculateSettlement, contractStatusLabel, daysUntil, escapeHtml, expiringContracts,
  money, roomStatusLabel, usernameToEmail,
} from './logic.js';

const $ = (selector, root = document) => root.querySelector(selector);
const appEl = $('#app');
const modalRoot = $('#modal-root');
const toastRoot = $('#toast-root');
const todayIso = () => new Date().toISOString().slice(0, 10);
const addDaysIso = (days) => {
  const date = new Date(); date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
};
const uid = () => globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const esc = escapeHtml;

const state = {
  fb: null,
  authUser: null,
  profile: null,
  view: 'dashboard',
  rooms: [], occupants: [], contracts: [], users: [],
  invoices: [], payments: [], maintenanceTickets: [], settings: {},
  roomFilter: 'all', search: '', loading: true,
};

function toast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.textContent = message;
  toastRoot.append(el);
  setTimeout(() => el.remove(), 4500);
}

function maskCccd(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits ? `******${digits.slice(-4)}` : '';
}

/* ---------------- Firebase ---------------- */
async function initFirebase() {
  const version = '10.12.5';
  const [appMod, authMod, fsMod, fnMod] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-firestore.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-functions.js`),
  ]);
  const app = appMod.initializeApp(firebaseConfig);
  state.fb = {
    auth: authMod.getAuth(app),
    db: fsMod.getFirestore(app),
    functions: fnMod.getFunctions(app, 'asia-southeast1'),
    ...authMod, ...fsMod, ...fnMod,
  };
  state.fb.onAuthStateChanged(state.fb.auth, async (user) => {
    state.authUser = user;
    if (!user) { state.profile = null; state.loading = false; render(); return; }
    try {
      const snap = await state.fb.getDoc(state.fb.doc(state.fb.db, 'users', user.uid));
      if (!snap.exists()) throw new Error('Tài khoản chưa được Admin cấp hồ sơ trong hệ thống.');
      const profile = { id: snap.id, ...snap.data() };
      if (profile.status === 'locked') {
        await state.fb.signOut(state.fb.auth);
        toast('Tài khoản đã bị khóa. Vui lòng liên hệ chủ trọ.', 'error');
        return;
      }
      state.profile = profile;
      state.view = profile.role === 'admin' ? 'dashboard' : 'home';
      await loadData();
    } catch (error) {
      toast(error.message || 'Không tải được hồ sơ tài khoản.', 'error');
      await state.fb.signOut(state.fb.auth).catch(() => {});
    } finally {
      state.loading = false;
      render();
    }
  });
}

async function loadData() {
  const fb = state.fb; const p = state.profile;
  const rows = (snap) => snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const col = (name) => fb.collection(fb.db, name);
  const ownQuery = (name) => fb.query(col(name), fb.where('roomId', '==', p.roomId));
  if (p.role === 'admin') {
    const [rooms, occupants, contracts, users, invoices, payments, tickets, settings] = await Promise.all([
      fb.getDocs(col('rooms')), fb.getDocs(col('occupants')), fb.getDocs(col('contracts')),
      fb.getDocs(col('users')), fb.getDocs(col('invoices')), fb.getDocs(col('payments')),
      fb.getDocs(col('maintenanceTickets')), fb.getDoc(fb.doc(fb.db, 'settings', 'general')),
    ]);
    state.rooms = rows(rooms); state.occupants = rows(occupants); state.contracts = rows(contracts);
    state.users = rows(users); state.invoices = rows(invoices); state.payments = rows(payments);
    state.maintenanceTickets = rows(tickets);
    state.settings = settings.exists() ? { id: 'general', ...settings.data() } : {};
  } else {
    const [room, occupants, contracts, invoices, payments, tickets, settings] = await Promise.all([
      fb.getDoc(fb.doc(fb.db, 'rooms', p.roomId)), fb.getDocs(ownQuery('occupants')),
      fb.getDocs(ownQuery('contracts')), fb.getDocs(ownQuery('invoices')),
      fb.getDocs(ownQuery('payments')), fb.getDocs(ownQuery('maintenanceTickets')),
      fb.getDoc(fb.doc(fb.db, 'settings', 'general')),
    ]);
    state.rooms = room.exists() ? [{ id: room.id, ...room.data() }] : [];
    state.occupants = rows(occupants); state.contracts = rows(contracts);
    state.invoices = rows(invoices); state.payments = rows(payments);
    state.maintenanceTickets = rows(tickets); state.users = [p];
    state.settings = settings.exists() ? { id: 'general', ...settings.data() } : {};
  }
  state.rooms.sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi'));
  state.contracts.sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
}

async function applyWrites(writes) {
  const fb = state.fb;
  const batch = fb.writeBatch(fb.db);
  for (const write of writes) {
    const ref = fb.doc(fb.db, write.collection, write.id);
    if (write.type === 'delete') batch.delete(ref);
    else batch.set(ref, { ...write.data, updatedAt: new Date().toISOString() }, { merge: true });
  }
  await batch.commit();
  await loadData();
}

async function audit(action, targetType, targetId, summary) {
  if (state.profile?.role !== 'admin') return;
  const id = uid();
  await applyWrites([{
    collection: 'auditLogs', id,
    data: { actorUid: state.profile.id, actorRole: 'admin', action, targetType, targetId, summary, createdAt: new Date().toISOString() },
  }]).catch(() => {});
}

async function callFunction(name, data) {
  const callable = state.fb.httpsCallable(state.fb.functions, name);
  const result = await callable(data);
  await loadData();
  return result.data;
}


/* ---------------- Helpers giao diện ---------------- */
const roomById = (id) => state.rooms.find((room) => room.id === id);
const activeContractForRoom = (roomId) => state.contracts.find((c) => c.roomId === roomId && c.status === 'active');
const activeOccupants = (roomId) => state.occupants.filter((o) => o.roomId === roomId && o.status === 'active');
const statusBadge = (status) => {
  const cls = status === 'occupied' || status === 'active' ? '' : status === 'maintenance' ? 'amber' : 'gray';
  return `<span class="badge ${cls}">${esc(roomStatusLabel(status))}</span>`;
};
const dateText = (value) => value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString('vi-VN') : '—';

function openModal(html) {
  modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop"><section class="modal" role="dialog" aria-modal="true">${html}</section></div>`;
  modalRoot.querySelector('input,select,textarea,button')?.focus();
}
function closeModal() { modalRoot.innerHTML = ''; }
function field(label, name, value = '', attrs = '', type = 'text') {
  return `<div class="field"><label>${esc(label)}</label><input class="input" name="${name}" type="${type}" value="${esc(value)}" ${attrs}></div>`;
}
function selectField(label, name, options, value = '') {
  return `<div class="field"><label>${esc(label)}</label><select class="input" name="${name}">${options.map(([v, text]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></div>`;
}

function render() {
  if (state.loading) {
    appEl.innerHTML = '<div class="login-wrap"><div class="login-card"><h1>KOMATI Rent</h1><p class="muted">Đang tải…</p></div></div>';
    return;
  }
  if (!state.profile) return renderLogin();
  if (state.profile.mustChangePassword) return renderForceChangePassword();
  return state.profile.role === 'admin' ? renderAdmin() : renderTenant();
}

function renderLogin() {
  appEl.innerHTML = `
  <main class="login-wrap"><section class="login-card">
    <div class="brand-mark">⌂</div>
    <h1>KOMATI Rent</h1>
    <p class="muted">Đăng nhập bằng tài khoản do chủ trọ cấp. Hệ thống không mở đăng ký tự do.</p>
    <form id="login-form">
      ${field('Tên đăng nhập hoặc số điện thoại', 'username', '', 'required autocomplete="username" placeholder="Ví dụ: tenant1"')}
      ${field('Mật khẩu', 'password', '', 'required autocomplete="current-password"', 'password')}
      <button class="btn primary block" type="submit">Đăng nhập</button>
    </form>
  </section></main>`;
  $('#login-form').addEventListener('submit', onLogin);
}

async function onLogin(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const username = String(form.get('username')).trim().toLowerCase();
  const password = String(form.get('password'));
  const button = event.currentTarget.querySelector('button');
  button.disabled = true; button.textContent = 'Đang đăng nhập…';
  try {
    await state.fb.signInWithEmailAndPassword(state.fb.auth, usernameToEmail(username), password);
  } catch (error) {
    toast(friendlyAuthError(error), 'error');
    button.disabled = false; button.textContent = 'Đăng nhập';
  }
}

function friendlyAuthError(error) {
  const code = error?.code || '';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'Sai tên đăng nhập hoặc mật khẩu.';
  if (code.includes('too-many-requests')) return 'Đăng nhập sai quá nhiều lần. Vui lòng chờ một lúc rồi thử lại.';
  if (code.includes('user-disabled')) return 'Tài khoản đã bị khóa. Vui lòng liên hệ chủ trọ.';
  return error?.message || 'Không đăng nhập được.';
}

function renderForceChangePassword() {
  appEl.innerHTML = `
  <main class="login-wrap"><section class="login-card">
    <div class="brand-mark">🔐</div>
    <h1>Đổi mật khẩu lần đầu</h1>
    <p class="muted">Xin chào <b>${esc(state.profile.displayName || state.profile.username || '')}</b>. Đây là mật khẩu tạm do chủ trọ cấp, vui lòng đổi thành mật khẩu riêng trước khi vào app.</p>
    <form id="change-password-form">
      ${field('Mật khẩu mới', 'password', '', 'required minlength="6" autocomplete="new-password"', 'password')}
      ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="6" autocomplete="new-password"', 'password')}
      <button class="btn primary block" type="submit">Đổi mật khẩu và vào app</button>
    </form>
    <button class="btn ghost block" data-action="logout" style="margin-top:10px">Đăng xuất</button>
  </section></main>`;
  $('#change-password-form').addEventListener('submit', (event) => changePassword(event, true));
}

async function changePassword(event, firstTime = false) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const password = String(form.get('password'));
  if (password !== String(form.get('confirm'))) return toast('Hai mật khẩu chưa khớp.', 'error');
  try {
    await state.fb.updatePassword(state.fb.auth.currentUser, password);
    await state.fb.updateDoc(state.fb.doc(state.fb.db, 'users', state.profile.id), {
      mustChangePassword: false, passwordChangedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    state.profile.mustChangePassword = false;
    toast(firstTime ? 'Đã đổi mật khẩu. Chào mừng bạn vào app.' : 'Đã đổi mật khẩu.');
    await loadData(); render();
  } catch (error) {
    toast(error.code?.includes('requires-recent-login')
      ? 'Phiên đăng nhập đã cũ. Vui lòng đăng xuất, đăng nhập lại rồi đổi mật khẩu.'
      : friendlyAuthError(error), 'error');
  }
}

const ADMIN_NAV = [
  ['dashboard', '▦', 'Tổng quan'], ['rooms', '⌂', 'Phòng'], ['contracts', '▤', 'Hợp đồng'],
  ['occupants', '👥', 'Người ở'], ['accounts', '🔑', 'Tài khoản'], ['settings', '⚙', 'Cài đặt'],
];
const TENANT_NAV = [
  ['home', '⌂', 'Phòng của tôi'], ['contract', '▤', 'Hợp đồng'], ['invoices', '🧾', 'Hóa đơn'],
  ['maintenance', '🛠', 'Báo hỏng'], ['account', '👤', 'Tài khoản'],
];

function shell(nav, title, subtitle, content) {
  const navHtml = nav.map(([view, icon, label]) =>
    `<button class="${state.view === view ? 'active' : ''}" data-action="nav" data-view="${view}"><span>${icon}</span>${label}</button>`).join('');
  appEl.innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <div class="logo"><div class="logo-icon">⌂</div><div><strong>KOMATI Rent</strong><span>${state.profile.role === 'admin' ? 'Chủ trọ / Admin' : 'Người thuê'}</span></div></div>
      <nav class="nav">${navHtml}</nav>
      <div class="sidebar-foot">
        <div class="user-chip"><b>${esc(state.profile.displayName || state.profile.username || '')}</b><br>${esc(state.profile.username || state.profile.phone || '')}</div>
        <button class="btn ghost block" data-action="logout">Đăng xuất</button>
      </div>
    </aside>
    <main class="main">
      <div class="topbar"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div>
      <span class="badge">KOMATI Rent</span></div>
      ${content}
    </main>
  </div>
  <nav class="mobile-nav">${navHtml}<button data-action="logout"><span>⎋</span>Thoát</button></nav>`;
}

function renderAdmin() {
  const views = {
    dashboard: ['Tổng quan', 'Tình hình phòng, người ở và hợp đồng sắp hết hạn', adminDashboard],
    rooms: ['Quản lý phòng', 'Thêm, sửa, lọc trạng thái và xem người đang ở', adminRooms],
    contracts: ['Hợp đồng', 'Ký mới, thanh lý và lịch sử hợp đồng', adminContracts],
    occupants: ['Người ở', 'Danh sách người đang ở và đã chuyển đi', adminOccupants],
    accounts: ['Tài khoản người thuê', 'Admin cấp, khóa, đặt lại mật khẩu hoặc xóa tài khoản', adminAccounts],
    settings: ['Cài đặt', 'Thông tin nhà trọ và đơn giá mặc định', adminSettings],
  };
  const [title, subtitle, fn] = views[state.view] || views.dashboard;
  shell(ADMIN_NAV, title, subtitle, fn());
}

function adminDashboard() {
  const total = state.rooms.length;
  const occupied = state.rooms.filter((r) => r.status === 'occupied').length;
  const vacant = state.rooms.filter((r) => r.status === 'vacant').length;
  const maintenanceRooms = state.rooms.filter((r) => r.status === 'maintenance').length;
  const occupants = state.occupants.filter((o) => o.status === 'active').length;
  const occupancy = total ? Math.round((occupied / total) * 100) : 0;
  const expiring = expiringContracts(state.contracts, 30);
  const expectedRent = state.contracts.filter((c) => c.status === 'active')
    .reduce((sum, c) => sum + Number(c.rent || 0) + Number(c.monthlyServiceFee || 0), 0);
  const pendingTickets = state.maintenanceTickets.filter((t) => ['pending', 'in_progress'].includes(t.status)).length;
  return `
  ${expiring.length ? `<div class="alert warn"><strong>⚠ ${expiring.length} hợp đồng sắp hết hạn trong 30 ngày tới.</strong>
    ${expiring.map((c) => `<div>Phòng <b>${esc(roomById(c.roomId)?.code || c.roomId)}</b> · ${esc(c.representativeName || '')} · hết hạn ${dateText(c.endDate)} (còn ${daysUntil(c.endDate)} ngày)</div>`).join('')}
  </div>` : '<div class="alert info">Không có hợp đồng nào hết hạn trong 30 ngày tới.</div>'}
  <section class="kpis">
    <article class="card kpi"><div class="label">Tổng số phòng</div><div class="value">${total}</div><div class="sub">${occupied} đang thuê · ${vacant} trống · ${maintenanceRooms} bảo trì</div></article>
    <article class="card kpi"><div class="label">Tỷ lệ lấp đầy</div><div class="value">${occupancy}%</div><div class="progress"><div style="width:${occupancy}%"></div></div></article>
    <article class="card kpi"><div class="label">Người đang ở</div><div class="value">${occupants}</div><div class="sub">Trên ${occupied} phòng đang thuê</div></article>
    <article class="card kpi"><div class="label">Hợp đồng sắp hết hạn</div><div class="value">${expiring.length}</div><div class="sub">Trong 30 ngày tới · ${pendingTickets} phiếu báo hỏng đang chờ</div></article>
  </section>
  <section class="grid-2">
    <article class="card"><div class="section-head"><h2>Doanh thu dự kiến tháng này</h2><span class="badge blue">Phase 2 chốt hóa đơn</span></div>
      <div class="kpi"><div class="value">${money(expectedRent)}</div><div class="sub">Tiền phòng + phí dịch vụ cố định của hợp đồng đang hiệu lực. Điện, nước và thực thu sẽ tính khi chốt hóa đơn ở Phase 2.</div></div>
    </article>
    <article class="card"><div class="section-head"><h2>Phòng trống</h2><button class="btn soft" data-action="nav" data-view="rooms">Xem phòng</button></div>
      ${vacant ? `<div class="list">${state.rooms.filter((r) => r.status === 'vacant').map((r) => `<div class="list-item"><div><b>${esc(r.code)}</b><div class="muted small">${esc(r.area || '—')} m² · tối đa ${esc(r.maxOccupants || '—')} người</div></div><b>${money(r.baseRent)}</b></div>`).join('')}</div>` : '<div class="empty">Hiện không có phòng trống.</div>'}
    </article>
  </section>`;
}

function adminRooms() {
  const keyword = state.search.trim().toLowerCase();
  const rooms = state.rooms.filter((room) =>
    (state.roomFilter === 'all' || room.status === state.roomFilter) &&
    (!keyword || `${room.code} ${room.floor}`.toLowerCase().includes(keyword)));
  return `
  <div class="toolbar">
    <input class="input" id="room-search" placeholder="Tìm mã phòng…" value="${esc(state.search)}">
    ${['all', 'vacant', 'occupied', 'maintenance'].map((status) =>
      `<button class="btn ${state.roomFilter === status ? 'primary' : 'ghost'}" data-action="room-filter" data-filter="${status}">${status === 'all' ? 'Tất cả' : roomStatusLabel(status)}</button>`).join('')}
    <span class="spacer"></span><button class="btn primary" data-action="room-add">+ Thêm phòng</button>
  </div>
  ${rooms.length ? `<section class="rooms">${rooms.map((room) => {
    const contract = activeContractForRoom(room.id);
    const people = activeOccupants(room.id);
    return `<article class="card room-card ${esc(room.status)}">
      <div class="section-head"><span class="room-code">${esc(room.code)}</span>${statusBadge(room.status)}</div>
      <div class="room-meta">
        <span>Giá thuê: <b>${money(room.baseRent)}/tháng</b></span>
        <span>Diện tích: ${esc(room.area || '—')} m² · Tầng ${esc(room.floor || '—')} · Tối đa ${esc(room.maxOccupants || '—')} người</span>
        <span>${people.length ? `Đang ở: ${people.map((p) => esc(p.fullName)).join(', ')}` : 'Chưa có người ở'}</span>
        ${contract ? `<span>Hợp đồng đến ${dateText(contract.endDate)}${daysUntil(contract.endDate) <= 30 && daysUntil(contract.endDate) >= 0 ? ` <span class="badge amber">còn ${daysUntil(contract.endDate)} ngày</span>` : ''}</span>` : ''}
      </div>
      <div class="room-actions">
        <button class="btn soft" data-action="room-detail" data-id="${room.id}">Chi tiết</button>
        <button class="btn ghost" data-action="room-edit" data-id="${room.id}">Sửa</button>
        ${room.status === 'vacant' ? `<button class="btn primary" data-action="contract-sign" data-room="${room.id}">Ký hợp đồng</button>` : ''}
        ${contract ? `<button class="btn warn" data-action="contract-liquidate" data-id="${contract.id}">Thanh lý</button>` : ''}
      </div></article>`;
  }).join('')}</section>` : '<div class="empty">Không có phòng phù hợp. Bấm “Thêm phòng” để tạo phòng đầu tiên.</div>'}`;
}

function adminContracts() {
  return `
  <div class="toolbar"><span class="muted">${state.contracts.filter((c) => c.status === 'active').length} hợp đồng đang hiệu lực · ${expiringContracts(state.contracts, 30).length} sắp hết hạn trong 30 ngày</span>
  <span class="spacer"></span><button class="btn primary" data-action="contract-sign">+ Ký hợp đồng mới</button></div>
  ${state.contracts.length ? `<div class="table-wrap"><table><thead><tr><th>Phòng</th><th>Người đại diện</th><th>Thời hạn</th><th>Tiền phòng / Cọc</th><th>Điện · Nước</th><th>Trạng thái</th><th></th></tr></thead>
  <tbody>${state.contracts.map((c) => `<tr>
    <td><b>${esc(roomById(c.roomId)?.code || c.roomId)}</b></td>
    <td>${esc(c.representativeName || '')}<div class="muted small">${esc(c.representativePhone || '')}</div></td>
    <td>${dateText(c.startDate)} → ${dateText(c.endDate)}${c.status === 'active' && daysUntil(c.endDate) >= 0 && daysUntil(c.endDate) <= 30 ? `<div><span class="badge amber">còn ${daysUntil(c.endDate)} ngày</span></div>` : ''}</td>
    <td>${money(c.rent)}<div class="muted small">Cọc ${money(c.deposit)}</div></td>
    <td>${money(c.electricPrice)}/kWh<div class="muted small">${money(c.waterPrice)}/m³</div></td>
    <td><span class="badge ${c.status === 'active' ? '' : 'gray'}">${contractStatusLabel(c.status)}</span>
    ${c.settlement ? `<div class="muted small">${c.settlement.refundAmount ? `Hoàn cọc ${money(c.settlement.refundAmount)}` : c.settlement.extraAmount ? `Thu thêm ${money(c.settlement.extraAmount)}` : 'Không hoàn/thu thêm'}</div>` : ''}</td>
    <td>${c.status === 'active' ? `<button class="btn warn" data-action="contract-liquidate" data-id="${c.id}">Thanh lý</button>` : ''}</td>
  </tr>`).join('')}</tbody></table></div>` : '<div class="empty">Chưa có hợp đồng nào.</div>'}`;
}

function adminOccupants() {
  const rows = [...state.occupants].sort((a, b) => String(a.status).localeCompare(String(b.status)));
  return `
  <div class="toolbar"><span class="muted">${rows.filter((o) => o.status === 'active').length} người đang ở</span><span class="spacer"></span>
  <button class="btn primary" data-action="occupant-add">+ Thêm người ở</button></div>
  ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Họ tên</th><th>Phòng</th><th>Liên hệ</th><th>Ngày vào / ra</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${rows.map((o) => `<tr><td><b>${esc(o.fullName)}</b>${o.isRepresentative ? ' <span class="badge">Đại diện</span>' : ''}</td>
    <td>${esc(roomById(o.roomId)?.code || o.roomId)}</td>
    <td>${esc(o.phone || '')}<div class="muted small">CCCD ${esc(o.cccdMasked || '—')}</div></td>
    <td>${dateText(o.moveInDate)}${o.moveOutDate ? ` → ${dateText(o.moveOutDate)}` : ''}</td>
    <td><span class="badge ${o.status === 'active' ? '' : 'gray'}">${o.status === 'active' ? 'Đang ở' : 'Đã chuyển đi'}</span></td>
    <td>${o.status === 'active' ? `<button class="btn ghost" data-action="occupant-edit" data-id="${o.id}">Sửa</button>
      <button class="btn danger" data-action="occupant-moveout" data-id="${o.id}">Chuyển đi</button>` : ''}</td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">Chưa có người ở nào.</div>'}`;
}

function adminAccounts() {
  const tenants = state.users.filter((user) => user.role === 'tenant');
  return `
  <div class="alert info">Tài khoản người thuê do Admin cấp và gắn với một phòng. Lần đăng nhập đầu tiên, người thuê <b>bắt buộc đổi mật khẩu tạm</b> trước khi vào app.</div>
  <div class="toolbar"><span class="muted">${tenants.length} tài khoản người thuê</span><span class="spacer"></span>
  <button class="btn primary" data-action="account-add">+ Cấp tài khoản</button></div>
  ${tenants.length ? `<div class="table-wrap"><table><thead><tr><th>Người thuê</th><th>Tên đăng nhập</th><th>Phòng</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${tenants.map((user) => `<tr><td><b>${esc(user.displayName || '')}</b><div class="muted small">${esc(user.phone || '')}</div></td>
    <td>${esc(user.username || '')}${user.mustChangePassword ? '<div><span class="badge amber">chưa đổi mật khẩu đầu</span></div>' : ''}</td>
    <td>${esc(roomById(user.roomId)?.code || user.roomId || '—')}</td>
    <td><span class="badge ${user.status === 'locked' ? 'red' : ''}">${user.status === 'locked' ? 'Đã khóa' : 'Hoạt động'}</span></td>
    <td><button class="btn ghost" data-action="account-reset" data-id="${user.id}">Đặt lại mật khẩu</button>
    <button class="btn ${user.status === 'locked' ? 'soft' : 'warn'}" data-action="account-toggle" data-id="${user.id}">${user.status === 'locked' ? 'Mở khóa' : 'Khóa'}</button>
    <button class="btn danger" data-action="account-delete" data-id="${user.id}">Xóa</button></td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">Chưa cấp tài khoản người thuê nào.</div>'}`;
}

function adminSettings() {
  const s = state.settings;
  return `<article class="card" style="max-width:820px"><form id="settings-form"><div class="form-grid">
    ${field('Tên nhà trọ', 'houseName', s.houseName || '', 'required')}
    ${field('Địa chỉ', 'address', s.address || '')}
    ${field('Đơn giá điện mặc định (đ/kWh)', 'defaultElectricPrice', s.defaultElectricPrice ?? 3500, 'required min="0"', 'number')}
    ${field('Đơn giá nước mặc định (đ/m³)', 'defaultWaterPrice', s.defaultWaterPrice ?? 15000, 'required min="0"', 'number')}
    ${field('Phí dịch vụ mặc định/tháng', 'defaultServiceFee', s.defaultServiceFee ?? 100000, 'required min="0"', 'number')}
    ${field('Ngày chốt hóa đơn hằng tháng', 'dueDay', s.dueDay ?? 5, 'required min="1" max="28"', 'number')}
  </div><button class="btn primary" type="submit">Lưu cài đặt</button></form></article>`;
}

function renderTenant() {
  const room = state.rooms[0];
  const contract = state.contracts.find((c) => c.id === state.profile.contractId) || activeContractForRoom(state.profile.roomId);
  const people = room ? activeOccupants(room.id) : [];
  let content = '';
  if (state.view === 'home') {
    content = room ? `<section class="grid-2">
      <article class="card"><div class="section-head"><h2>Phòng ${esc(room.code)}</h2>${statusBadge(room.status)}</div>
        <div class="detail-grid">
          <div class="detail"><span>Giá thuê</span><b>${money(contract?.rent ?? room.baseRent)}/tháng</b></div>
          <div class="detail"><span>Diện tích</span><b>${esc(room.area || '—')} m²</b></div>
          <div class="detail"><span>Người đang ở</span><b>${people.map((p) => esc(p.fullName)).join(', ') || '—'}</b></div>
          <div class="detail"><span>Hợp đồng đến</span><b>${dateText(contract?.endDate)}</b></div>
        </div></article>
      <article class="card"><h2>Thông tin cần biết</h2><p class="muted">Bạn chỉ xem được dữ liệu của phòng mình. Hóa đơn điện nước và báo hỏng kèm ảnh sẽ mở ở Phase 2 và Phase 3.</p>
      ${contract && daysUntil(contract.endDate) >= 0 && daysUntil(contract.endDate) <= 30 ? `<div class="alert warn">Hợp đồng còn <b>${daysUntil(contract.endDate)} ngày</b>. Vui lòng liên hệ chủ trọ nếu muốn gia hạn.</div>` : ''}</article>
    </section>` : '<div class="empty">Tài khoản chưa được gắn phòng. Vui lòng liên hệ chủ trọ.</div>';
    shell(TENANT_NAV, 'Phòng của tôi', 'Thông tin phòng đang thuê', content);
  } else if (state.view === 'contract') {
    content = contract ? `<article class="card"><div class="section-head"><h2>Hợp đồng phòng ${esc(room?.code || '')}</h2><span class="badge">${contractStatusLabel(contract.status)}</span></div>
      <div class="detail-grid">
        <div class="detail"><span>Người đại diện</span><b>${esc(contract.representativeName || '')}</b></div>
        <div class="detail"><span>Thời hạn</span><b>${dateText(contract.startDate)} → ${dateText(contract.endDate)}</b></div>
        <div class="detail"><span>Tiền phòng</span><b>${money(contract.rent)}/tháng</b></div>
        <div class="detail"><span>Tiền cọc</span><b>${money(contract.deposit)}</b></div>
        <div class="detail"><span>Điện</span><b>${money(contract.electricPrice)}/kWh · chỉ số đầu ${esc(contract.initialElectricReading)}</b></div>
        <div class="detail"><span>Nước</span><b>${money(contract.waterPrice)}/m³ · chỉ số đầu ${esc(contract.initialWaterReading)}</b></div>
        <div class="detail"><span>Phí dịch vụ</span><b>${money(contract.monthlyServiceFee)}/tháng</b></div>
      </div></article>` : '<div class="empty">Chưa có hợp đồng gắn với tài khoản này.</div>';
    shell(TENANT_NAV, 'Hợp đồng', 'Hợp đồng thuê phòng của bạn', content);
  } else if (state.view === 'invoices') {
    content = state.invoices.length ? `<div class="list">${state.invoices.map((i) => `<div class="list-item"><div><b>Hóa đơn ${esc(i.period)}</b><div class="muted small">Tổng ${money(i.total)} · Đã trả ${money(i.paidAmount)} · Còn ${money(Number(i.total || 0) - Number(i.paidAmount || 0))}</div></div><span class="badge">${esc(i.status)}</span></div>`).join('')}</div>`
      : '<div class="empty">Chưa có hóa đơn. Chốt điện nước, QR chuyển khoản và in phiếu thu thuộc Phase 2.</div>';
    shell(TENANT_NAV, 'Hóa đơn', 'Hóa đơn tiền phòng, điện và nước', content);
  } else if (state.view === 'maintenance') {
    content = '<div class="empty">Báo hỏng kèm hình ảnh và theo dõi sửa chữa thuộc Phase 3. Hiện tại vui lòng liên hệ trực tiếp chủ trọ khi có sự cố.</div>';
    shell(TENANT_NAV, 'Báo hỏng', 'Yêu cầu sửa chữa trong phòng', content);
  } else {
    content = `<article class="card" style="max-width:620px"><h2>Đổi mật khẩu</h2>
      <form id="account-password-form">
      ${field('Mật khẩu mới', 'password', '', 'required minlength="6" autocomplete="new-password"', 'password')}
      ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="6" autocomplete="new-password"', 'password')}
      <button class="btn primary" type="submit">Đổi mật khẩu</button></form></article>`;
    shell(TENANT_NAV, 'Tài khoản', state.profile.displayName || '', content);
    $('#account-password-form')?.addEventListener('submit', (event) => changePassword(event));
  }
}

/* ---------------- Forms ---------------- */
function roomForm(room = {}) {
  openModal(`<h2>${room.id ? 'Sửa phòng' : 'Thêm phòng'}</h2><p class="muted">Phòng đang có hợp đồng không đổi trạng thái tại đây; hãy thanh lý hợp đồng trước.</p>
  <form id="room-form"><div class="form-grid">
    ${field('Mã phòng', 'code', room.code || '', 'required placeholder="P101"')}
    ${field('Tầng', 'floor', room.floor || '')}
    ${field('Diện tích (m²)', 'area', room.area ?? '', 'min="0" step="0.1"', 'number')}
    ${field('Số người tối đa', 'maxOccupants', room.maxOccupants ?? 3, 'required min="1"', 'number')}
    ${field('Giá thuê/tháng', 'baseRent', room.baseRent ?? 0, 'required min="0"', 'number')}
    ${room.id && activeContractForRoom(room.id)
      ? selectField('Trạng thái (khóa khi đang có hợp đồng)', 'status', [['occupied', 'Đang thuê']], 'occupied')
      : selectField('Trạng thái', 'status', [['vacant', 'Trống'], ['maintenance', 'Đang bảo trì']], room.status === 'maintenance' ? 'maintenance' : 'vacant')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu phòng</button></div></form>`);
  $('#room-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const id = room.id || uid();
    const payload = {
      code: data.code.trim(), floor: data.floor.trim(), area: Number(data.area || 0),
      maxOccupants: Number(data.maxOccupants), baseRent: Number(data.baseRent),
      status: data.status, currentContractId: room.currentContractId || null,
      createdAt: room.createdAt || new Date().toISOString(),
    };
    if (state.rooms.some((r) => r.id !== id && r.code.toLowerCase() === payload.code.toLowerCase())) {
      return toast('Mã phòng đã tồn tại.', 'error');
    }
    await applyWrites([{ collection: 'rooms', id, data: payload }]);
    await audit(room.id ? 'room.update' : 'room.create', 'rooms', id, `Phòng ${payload.code}`);
    closeModal(); render(); toast('Đã lưu phòng.');
  });
}

function roomDetail(room) {
  const contract = activeContractForRoom(room.id);
  const people = activeOccupants(room.id);
  openModal(`<h2>Phòng ${esc(room.code)}</h2><p>${statusBadge(room.status)}</p>
  <div class="detail-grid">
    <div class="detail"><span>Giá thuê</span><b>${money(room.baseRent)}/tháng</b></div>
    <div class="detail"><span>Diện tích / tối đa</span><b>${esc(room.area || '—')} m² · ${esc(room.maxOccupants || '—')} người</b></div>
    <div class="detail"><span>Hợp đồng</span><b>${contract ? `${esc(contract.representativeName)} · đến ${dateText(contract.endDate)}` : 'Chưa có'}</b></div>
    <div class="detail"><span>Tiền cọc</span><b>${contract ? money(contract.deposit) : '—'}</b></div>
  </div>
  <h3>Người đang ở (${people.length})</h3>
  ${people.length ? `<div class="list">${people.map((p) => `<div class="list-item"><div><b>${esc(p.fullName)}</b>${p.isRepresentative ? ' <span class="badge">Đại diện</span>' : ''}<div class="muted small">${esc(p.phone || '')} · CCCD ${esc(p.cccdMasked || '—')} · vào ${dateText(p.moveInDate)}</div></div></div>`).join('')}</div>` : '<div class="empty">Chưa có người ở.</div>'}
  <div class="modal-actions">
    ${contract ? `<button class="btn soft" data-action="occupant-add" data-room="${room.id}">+ Thêm người ở</button>
    <button class="btn warn" data-action="contract-liquidate" data-id="${contract.id}">Thanh lý hợp đồng</button>` : ''}
    <button class="btn ghost" data-action="close-modal">Đóng</button>
  </div>`);
}

function occupantForm(occupant = {}, presetRoomId = '') {
  const occupiedRooms = state.rooms.filter((room) => room.status === 'occupied');
  if (!occupiedRooms.length) return toast('Chưa có phòng đang thuê để thêm người ở.', 'error');
  openModal(`<h2>${occupant.id ? 'Sửa người ở' : 'Thêm người ở'}</h2>
  <p class="muted">CCCD chỉ lưu dạng che một phần, ví dụ ******1234.</p>
  <form id="occupant-form"><div class="form-grid">
    ${selectField('Phòng', 'roomId', occupiedRooms.map((r) => [r.id, r.code]), occupant.roomId || presetRoomId)}
    ${field('Họ tên', 'fullName', occupant.fullName || '', 'required')}
    ${field('Số điện thoại', 'phone', occupant.phone || '', 'inputmode="tel"')}
    ${field('Số CCCD', 'cccd', '', 'placeholder="Nhập để lưu 4 số cuối đã che"')}
    ${field('Ngày vào ở', 'moveInDate', occupant.moveInDate || todayIso(), 'required', 'date')}
    ${selectField('Vai trò', 'isRepresentative', [['false', 'Người ở'], ['true', 'Người đại diện']], String(Boolean(occupant.isRepresentative)))}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu người ở</button></div></form>`);
  $('#occupant-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const contract = activeContractForRoom(data.roomId);
    if (!contract) return toast('Phòng chưa có hợp đồng đang hiệu lực.', 'error');
    if (!occupant.id && activeOccupants(data.roomId).length >= Number(roomById(data.roomId)?.maxOccupants || 99)) {
      return toast('Phòng đã đủ số người tối đa.', 'error');
    }
    const id = occupant.id || uid();
    await applyWrites([{ collection: 'occupants', id, data: {
      roomId: data.roomId, contractId: contract.id, fullName: data.fullName.trim(), phone: data.phone.trim(),
      cccdMasked: data.cccd ? maskCccd(data.cccd) : (occupant.cccdMasked || ''),
      moveInDate: data.moveInDate, moveOutDate: null, isRepresentative: data.isRepresentative === 'true',
      status: 'active', createdAt: occupant.createdAt || new Date().toISOString(),
    } }]);
    closeModal(); render(); toast('Đã lưu người ở.');
  });
}

function contractSignForm(presetRoomId = '') {
  const vacant = state.rooms.filter((room) => room.status === 'vacant');
  if (!vacant.length) return toast('Không còn phòng trống để ký hợp đồng.', 'error');
  const s = state.settings;
  openModal(`<h2>Ký hợp đồng mới</h2><p class="muted">Sau khi lưu, phòng tự chuyển sang “Đang thuê”.</p>
  <form id="contract-form"><div class="form-grid">
    ${selectField('Phòng trống', 'roomId', vacant.map((r) => [r.id, `${r.code} · ${money(r.baseRent)}`]), presetRoomId || vacant[0].id)}
    ${field('Họ tên người đại diện', 'representativeName', '', 'required')}
    ${field('Số điện thoại', 'representativePhone', '', 'required inputmode="tel"')}
    ${field('Số CCCD người đại diện', 'cccd', '', 'placeholder="Chỉ lưu dạng đã che"')}
    ${field('Ngày bắt đầu', 'startDate', todayIso(), 'required', 'date')}
    ${field('Ngày kết thúc', 'endDate', addDaysIso(180), 'required', 'date')}
    ${field('Tiền cọc', 'deposit', 0, 'required min="0"', 'number')}
    ${field('Giá phòng/tháng', 'rent', vacant.find((r) => r.id === presetRoomId)?.baseRent || vacant[0].baseRent || 0, 'required min="0"', 'number')}
    ${field('Đơn giá điện (đ/kWh)', 'electricPrice', s.defaultElectricPrice ?? 3500, 'required min="0"', 'number')}
    ${field('Đơn giá nước (đ/m³)', 'waterPrice', s.defaultWaterPrice ?? 15000, 'required min="0"', 'number')}
    ${field('Phí dịch vụ/tháng', 'monthlyServiceFee', s.defaultServiceFee ?? 100000, 'required min="0"', 'number')}
    ${field('Chỉ số điện ban đầu', 'initialElectricReading', 0, 'required min="0" step="0.01"', 'number')}
    ${field('Chỉ số nước ban đầu', 'initialWaterReading', 0, 'required min="0" step="0.01"', 'number')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Ký hợp đồng</button></div></form>`);
  $('#contract-form [name="roomId"]').addEventListener('change', (event) => {
    const selected = vacant.find((r) => r.id === event.target.value);
    if (selected) $('#contract-form [name="rent"]').value = selected.baseRent || 0;
  });
  $('#contract-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.endDate <= data.startDate) return toast('Ngày kết thúc phải sau ngày bắt đầu.', 'error');
    const contractId = uid(); const occupantId = uid(); const now = new Date().toISOString();
    const contract = {
      roomId: data.roomId, representativeName: data.representativeName.trim(),
      representativePhone: data.representativePhone.trim(), startDate: data.startDate, endDate: data.endDate,
      deposit: Number(data.deposit), rent: Number(data.rent), electricPrice: Number(data.electricPrice),
      waterPrice: Number(data.waterPrice), monthlyServiceFee: Number(data.monthlyServiceFee),
      initialElectricReading: Number(data.initialElectricReading), initialWaterReading: Number(data.initialWaterReading),
      status: 'active', createdAt: now,
    };
    await applyWrites([
      { collection: 'contracts', id: contractId, data: contract },
      { collection: 'occupants', id: occupantId, data: {
        roomId: data.roomId, contractId, fullName: contract.representativeName, phone: contract.representativePhone,
        cccdMasked: maskCccd(data.cccd), moveInDate: data.startDate, moveOutDate: null,
        isRepresentative: true, status: 'active', createdAt: now,
      } },
      { collection: 'rooms', id: data.roomId, data: { status: 'occupied', currentContractId: contractId } },
    ]);
    await audit('contract.sign', 'contracts', contractId, `Ký hợp đồng phòng ${roomById(data.roomId)?.code || data.roomId}`);
    closeModal(); state.view = 'contracts'; render(); toast('Đã ký hợp đồng, phòng chuyển sang Đang thuê.');
  });
}

function contractLiquidateForm(contract) {
  const room = roomById(contract.roomId);
  openModal(`<h2>Thanh lý hợp đồng phòng ${esc(room?.code || '')}</h2>
  <p class="muted">Hệ thống tính điện/nước cuối kỳ từ chỉ số ban đầu của hợp đồng, cộng khấu trừ và đối trừ tiền cọc.</p>
  <form id="liquidate-form"><div class="form-grid">
    ${field('Chỉ số điện cuối kỳ', 'finalElectricReading', contract.initialElectricReading, `required min="${contract.initialElectricReading}" step="0.01"`, 'number')}
    ${field('Chỉ số nước cuối kỳ', 'finalWaterReading', contract.initialWaterReading, `required min="${contract.initialWaterReading}" step="0.01"`, 'number')}
    ${field('Khấu trừ hỏng hóc', 'deductions', 0, 'required min="0"', 'number')}
    ${field('Khoản thu khác', 'otherCharges', 0, 'required min="0"', 'number')}
    <div class="field full"><label>Ghi chú thanh lý</label><textarea class="input" name="note" rows="3"></textarea></div>
    <label class="field full"><input type="checkbox" name="lockAccount" checked> Khóa tài khoản người thuê của hợp đồng này sau thanh lý</label>
  </div><div id="settlement-preview"></div>
  <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Xác nhận thanh lý</button></div></form>`);
  const form = $('#liquidate-form');
  const preview = () => {
    const data = Object.fromEntries(new FormData(form));
    const result = calculateSettlement(contract, data);
    $('#settlement-preview').innerHTML = `<div class="alert info">
      Điện: ${result.electricUsed} kWh = ${money(result.electricAmount)} · Nước: ${result.waterUsed} m³ = ${money(result.waterAmount)}<br>
      Tổng khấu trừ/thu: <b>${money(result.totalCharges)}</b> · Cọc: <b>${money(result.deposit)}</b><br>
      <strong>${result.refundAmount ? `Hoàn cọc cho người thuê: ${money(result.refundAmount)}` : result.extraAmount ? `Thu thêm của người thuê: ${money(result.extraAmount)}` : 'Không hoàn cọc, không thu thêm.'}</strong></div>`;
    return result;
  };
  form.addEventListener('input', preview); preview();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const settlement = calculateSettlement(contract, data);
    const now = new Date().toISOString();
    const writes = [
      { collection: 'contracts', id: contract.id, data: { status: 'ended', endedAt: now, settlement, liquidationNote: data.note || '' } },
      { collection: 'rooms', id: contract.roomId, data: { status: 'vacant', currentContractId: null } },
      ...activeOccupants(contract.roomId).map((o) => ({
        collection: 'occupants', id: o.id, data: { status: 'moved_out', moveOutDate: todayIso() },
      })),
    ];
    await applyWrites(writes);
    if (data.lockAccount) {
      const tenant = state.users.find((user) => user.contractId === contract.id && user.role === 'tenant');
      if (tenant) {
        try { await callFunction('setTenantAccountStatus', { uid: tenant.id, status: 'locked' }); }
        catch (error) { toast(`Đã thanh lý nhưng chưa khóa được tài khoản: ${error.message}`, 'error'); }
      }
    }
    await audit('contract.liquidate', 'contracts', contract.id,
      `Thanh lý phòng ${room?.code || contract.roomId}; hoàn ${settlement.refundAmount}, thu thêm ${settlement.extraAmount}`);
    closeModal(); state.view = 'contracts'; render();
    toast(settlement.refundAmount ? `Đã thanh lý. Hoàn cọc ${money(settlement.refundAmount)}.` : settlement.extraAmount ? `Đã thanh lý. Thu thêm ${money(settlement.extraAmount)}.` : 'Đã thanh lý hợp đồng.');
  });
}

function accountForm() {
  const occupied = state.rooms.filter((room) => room.status === 'occupied');
  if (!occupied.length) return toast('Cần có phòng đang thuê trước khi cấp tài khoản.', 'error');
  openModal(`<h2>Cấp tài khoản người thuê</h2>
  <p class="muted">Mật khẩu dưới đây là mật khẩu tạm. Người thuê bắt buộc đổi ở lần đăng nhập đầu tiên.</p>
  <form id="account-form"><div class="form-grid">
    ${selectField('Phòng', 'roomId', occupied.map((r) => [r.id, r.code]))}
    ${field('Họ tên người thuê', 'displayName', '', 'required')}
    ${field('Tên đăng nhập', 'username', '', 'required pattern="[a-zA-Z0-9._-]+" placeholder="Ví dụ: 0901000001"')}
    ${field('Số điện thoại', 'phone', '', 'inputmode="tel"')}
    ${field('Mật khẩu tạm', 'password', '', 'required minlength="6"', 'text')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Cấp tài khoản</button></div></form>`);
  $('#account-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const contract = activeContractForRoom(data.roomId);
    try {
      await callFunction('createTenantAccount', {
        username: data.username.trim().toLowerCase(), password: data.password,
        displayName: data.displayName.trim(), phone: data.phone.trim(),
        roomId: data.roomId, contractId: contract?.id || null,
      });
      closeModal(); render(); toast('Đã cấp tài khoản. Người thuê sẽ phải đổi mật khẩu ở lần đăng nhập đầu.');
    } catch (error) {
      toast(error.message || 'Chưa tạo được tài khoản. Kiểm tra Cloud Functions đã deploy chưa.', 'error');
    }
  });
}

function confirmModal(title, message, confirmText, onConfirm) {
  openModal(`<h2>${esc(title)}</h2><p class="muted">${esc(message)}</p>
  <div class="modal-actions"><button class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" id="confirm-button">${esc(confirmText)}</button></div>`);
  $('#confirm-button').addEventListener('click', async () => { closeModal(); await onConfirm(); });
}

/* ---------------- Actions ---------------- */
document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const { action, id, view, filter, room } = target.dataset;
  try {
    if (action === 'backdrop' && event.target === target) closeModal();
    if (action === 'close-modal') closeModal();
    if (action === 'nav') { state.view = view; render(); }
    if (action === 'logout') {
      await state.fb.signOut(state.fb.auth);
    }
    if (action === 'room-filter') { state.roomFilter = filter; render(); }
    if (action === 'room-add') roomForm();
    if (action === 'room-edit') roomForm(roomById(id));
    if (action === 'room-detail') roomDetail(roomById(id));
    if (action === 'occupant-add') occupantForm({}, room || '');
    if (action === 'occupant-edit') occupantForm(state.occupants.find((o) => o.id === id));
    if (action === 'occupant-moveout') {
      const occupant = state.occupants.find((o) => o.id === id);
      confirmModal('Cho người ở chuyển đi?', `${occupant.fullName} sẽ chuyển khỏi phòng ${roomById(occupant.roomId)?.code || ''}. Lịch sử vẫn được lưu.`, 'Chuyển đi', async () => {
        await applyWrites([{ collection: 'occupants', id, data: { status: 'moved_out', moveOutDate: todayIso() } }]);
        render(); toast('Đã ghi nhận chuyển đi.');
      });
    }
    if (action === 'contract-sign') contractSignForm(room || '');
    if (action === 'contract-liquidate') contractLiquidateForm(state.contracts.find((c) => c.id === id));
    if (action === 'account-add') accountForm();
    if (action === 'account-toggle') {
      const user = state.users.find((item) => item.id === id);
      const next = user.status === 'locked' ? 'active' : 'locked';
      await callFunction('setTenantAccountStatus', { uid: id, status: next });
      render(); toast(next === 'locked' ? 'Đã khóa tài khoản.' : 'Đã mở khóa tài khoản.');
    }
    if (action === 'account-reset') {
      const user = state.users.find((item) => item.id === id);
      openModal(`<h2>Đặt lại mật khẩu</h2><p class="muted">Đặt mật khẩu tạm mới cho <b>${esc(user.displayName || user.username)}</b>. Người thuê sẽ phải đổi lại ở lần đăng nhập tiếp theo.</p>
      <form id="reset-form">${field('Mật khẩu tạm mới', 'password', '', 'required minlength="6"')}
      <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
      <button class="btn primary" type="submit">Đặt lại mật khẩu</button></div></form>`);
      $('#reset-form').addEventListener('submit', async (submitEvent) => {
        submitEvent.preventDefault();
        const password = new FormData(submitEvent.currentTarget).get('password');
        await callFunction('resetTenantPassword', { uid: id, password });
        closeModal(); render(); toast('Đã đặt lại mật khẩu tạm.');
      });
    }
    if (action === 'account-delete') {
      const user = state.users.find((item) => item.id === id);
      confirmModal('Xóa tài khoản người thuê?', `Xóa tài khoản ${user.username || ''}. Hợp đồng và lịch sử phòng vẫn được giữ.`, 'Xóa tài khoản', async () => {
        await callFunction('deleteTenantAccount', { uid: id });
        render(); toast('Đã xóa tài khoản người thuê.');
      });
    }
  } catch (error) {
    toast(error.message || 'Có lỗi xảy ra.', 'error');
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'room-search') {
    state.search = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    const input = $('#room-search');
    input?.focus(); input?.setSelectionRange(cursor, cursor);
  }
});

document.addEventListener('submit', async (event) => {
  if (event.target.id !== 'settings-form') return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target));
  await applyWrites([{ collection: 'settings', id: 'general', data: {
    houseName: data.houseName.trim(), address: data.address.trim(),
    defaultElectricPrice: Number(data.defaultElectricPrice), defaultWaterPrice: Number(data.defaultWaterPrice),
    defaultServiceFee: Number(data.defaultServiceFee), dueDay: Number(data.dueDay),
  } }]);
  render(); toast('Đã lưu cài đặt.');
});

async function start() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (!isFirebaseConfigured) {
    state.loading = false;
    appEl.innerHTML = '<main class="login-wrap"><section class="login-card"><h1>KOMATI Rent</h1><p class="muted">Chưa điền cấu hình Firebase thật trong js/firebase-config.js.</p></section></main>';
    return;
  }
  try {
    await initFirebase();
  } catch (error) {
    state.loading = false;
    appEl.innerHTML = `<main class="login-wrap"><section class="login-card"><h1>Chưa kết nối được Firebase</h1>
    <p class="muted">${esc(error.message || '')}</p><p>Kiểm tra lại <b>js/firebase-config.js</b> và kết nối mạng.</p></section></main>`;
  }
}
start();
