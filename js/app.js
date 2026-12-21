import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';
import {
  BANKS, bankBinFor, calculateInvoice, calculateSettlement, contractStatusLabel, currentPeriod, daysUntil,
  escapeHtml, expiringContracts, formatMoneyInput, invoiceIdFor, invoiceStatus, invoiceStatusLabel, money,
  monthlyRevenue, parseMoney, periodLabel, roomStatusLabel, ticketStatusLabel, usernameToEmail, vietQrUrl,
} from './logic.js';

const $ = (selector, root = document) => root.querySelector(selector);
const appEl = $('#app');
const modalRoot = $('#modal-root');
const toastRoot = $('#toast-root');
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const addDaysIso = (days) => {
  const date = new Date(); date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
};
const addYearsIso = (iso, years) => {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y + years, m - 1, d));
  return date.toISOString().slice(0, 10);
};
const uid = () => globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const esc = escapeHtml;
const APP_VERSION = 'v55';

const state = {
  fb: null,
  authUser: null,
  profile: null,
  view: 'dashboard',
  rooms: [], occupants: [], contracts: [], users: [],
  invoices: [], payments: [], maintenanceTickets: [], settings: {}, monthlyExpenses: [], ownerInfo: {}, dashYear: new Date().getFullYear(), memberSearch: '', memberSort: 'room', memberFilter: 'active',
  roomFilter: 'all', search: '', loading: true, period: currentPeriod(), auditLogs: [],
};

function memberNotifyForm(user) {
  if (!user) return;
  const nowVN = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
  const hh = String(nowVN.getHours()).padStart(2, '0');
  const mm = String(nowVN.getMinutes()).padStart(2, '0');
  const templates = [
    ['Giữ yên lặng', `Bây giờ là ${hh}h${mm}, vui lòng giữ yên lặng.`],
    ['Giữ gìn vệ sinh chung', 'Dọn dẹp trước phòng mình gọn gàng, đổ rác đúng nơi quy định.'],
    ['Đảm bảo an ninh', 'Luôn đóng cổng khi ra vào, để xe đúng nơi quy định.'],
  ];
  openModal(`<h2>Gửi thông báo — ${esc(user.displayName || user.username || '')}</h2>
  <div class="notify-templates">${templates.map(([label, text], i) =>
    `<button type="button" class="btn soft notify-tpl" data-text="${esc(text)}">${label}</button>`).join('')}</div>
  <div class="field" style="margin-top:12px"><label>Nội dung gửi</label>
  <textarea class="input" id="notify-text" rows="3" placeholder="Chọn mẫu ở trên hoặc tự ghi nội dung cần nhắc…"></textarea></div>
  <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button type="button" class="btn primary" id="notify-send">Gửi tin</button></div>`);
  document.querySelectorAll('.notify-tpl').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('.notify-tpl').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    $('#notify-text').value = btn.dataset.text;
  }));
  $('#notify-send').addEventListener('click', async () => {
    const text = $('#notify-text').value.trim();
    if (!text) return toast('Hãy chọn mẫu hoặc nhập nội dung.', 'error');
    try {
      const res = await callFunction('sendMemberNotification', { uid: user.id, text });
      if (res?.sent) { closeModal(); toast(`Đã gửi thông báo tới ${res.sent} thiết bị.`); }
      else toast('Người thuê chưa bật thông báo trên app nên chưa gửi được.', 'error');
    } catch (e) { toast(e.message || 'Chưa gửi được thông báo.', 'error'); }
  });
}
async function sendInvoicePush(invoiceId) {
  try {
    const res = await callFunction('sendInvoiceNotification', { invoiceId });
    toast(res?.sent ? `Đã gửi phiếu tới ${res.sent} thiết bị của người thuê.` : 'Người thuê chưa bật thông báo trên app nên chưa gửi được.', res?.sent ? 'ok' : 'error');
  } catch (e) { toast(e.message || 'Chưa gửi được phiếu.', 'error'); }
}
async function enablePush() {
  try {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) throw new Error('Thiết bị/trình duyệt chưa hỗ trợ thông báo.');
    const vapidKey = state.settings.fcmVapidKey;
    if (!vapidKey) throw new Error('Chủ trọ chưa cài khóa thông báo (VAPID) trong Cài đặt.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Bạn chưa cho phép nhận thông báo.');
    const msgMod = await import('https://www.gstatic.com/firebasejs/10.12.5/firebase-messaging.js');
    const messaging = msgMod.getMessaging(state.fb.auth.app);
    const registration = await navigator.serviceWorker.register('firebase-messaging-sw.js');
    const token = await msgMod.getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
    if (!token) throw new Error('Chưa lấy được mã thiết bị.');
    const tokens = [...new Set([...(state.profile.fcmTokens || []), token])];
    await state.fb.updateDoc(state.fb.doc(state.fb.db, 'users', state.profile.id), { fcmTokens: tokens, updatedAt: new Date().toISOString() });
    state.profile.fcmTokens = tokens;
    toast('Đã bật thông báo hóa đơn trên thiết bị này.');
    render();
  } catch (e) { toast(e.message || 'Chưa bật được thông báo.', 'error'); }
}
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
  const [appMod, authMod, fsMod, fnMod, stMod] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-firestore.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-functions.js`),
    import(`https://www.gstatic.com/firebasejs/${version}/firebase-storage.js`),
  ]);
  const app = appMod.initializeApp(firebaseConfig);
  state.fb = {
    auth: authMod.getAuth(app),
    db: fsMod.getFirestore(app),
    functions: fnMod.getFunctions(app, 'asia-southeast1'),
    storage: stMod.getStorage(app),
    ...authMod, ...fsMod, ...fnMod, ...stMod,
  };
  state.fb.onAuthStateChanged(state.fb.auth, async (user) => {
    state.authUser = user;
    if (!user) { state.profile = null; state.loading = false; render(); return; }
    try {
      const snap = await state.fb.getDoc(state.fb.doc(state.fb.db, 'users', user.uid));
      if (!snap.exists()) throw new Error('Tài khoản chưa được Chủ trọ cấp hồ sơ trong hệ thống.');
      const profile = { id: snap.id, ...snap.data() };
      if (profile.status === 'locked') {
        await state.fb.signOut(state.fb.auth);
        toast('Tài khoản đã bị khóa. Vui lòng liên hệ chủ trọ.', 'error');
        return;
      }
      state.profile = profile;
      state.view = ['admin', 'manager'].includes(profile.role) ? 'dashboard' : 'home';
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
  if (p.role === 'admin' || p.role === 'manager') {
    const [rooms, occupants, contracts, users, invoices, payments, tickets, settings, audits, expenses] = await Promise.all([
      fb.getDocs(col('rooms')), fb.getDocs(col('occupants')), fb.getDocs(col('contracts')),
      p.role === 'admin' ? fb.getDocs(col('users')) : Promise.resolve({ docs: [] }), fb.getDocs(col('invoices')), fb.getDocs(col('payments')),
      fb.getDocs(col('maintenanceTickets')), fb.getDoc(fb.doc(fb.db, 'settings', 'general')), p.role === 'admin' ? fb.getDocs(col('auditLogs')).catch(() => ({ docs: [] })) : Promise.resolve({ docs: [] }),
      p.role === 'admin' ? fb.getDocs(col('monthlyExpenses')).catch(() => ({ docs: [] })) : Promise.resolve({ docs: [] }),
    ]);
    state.rooms = rows(rooms); state.occupants = rows(occupants); state.contracts = rows(contracts);
    state.users = rows(users); state.invoices = rows(invoices); state.payments = rows(payments);
    state.maintenanceTickets = rows(tickets);
    state.settings = settings.exists() ? { id: 'general', ...settings.data() } : {};
    state.monthlyExpenses = rows(expenses);
    if (p.role === 'admin') { const own = await fb.getDoc(fb.doc(fb.db, 'privateSettings', 'owner')).catch(() => null);
      state.ownerInfo = own?.exists() ? own.data() : {}; }
    state.auditLogs = rows(audits).sort((a,b)=>String(b.createdAt?.seconds||b.createdAt||'').localeCompare(String(a.createdAt?.seconds||a.createdAt||''))).slice(0,50);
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
  state.rooms.sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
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

function openModal(html, wide = false) {
  // Không đóng khi bấm ra vùng tối: chỉ đóng bằng nút Hủy/Đóng hoặc dấu X.
  modalRoot.innerHTML = `<div class="modal-backdrop"><section class="modal${wide ? ' modal-wide' : ''}" role="dialog" aria-modal="true">
    <button type="button" class="modal-x" data-action="close-modal" aria-label="Đóng">×</button>${html}</section></div>`;
  const y = window.scrollY; document.body.dataset.scrollY = y;
  Object.assign(document.body.style, { position: 'fixed', top: `-${y}px`, left: '0', right: '0', width: '100%', overflow: 'hidden' });
}
function closeModal() { modalRoot.innerHTML = '';
  const y = Number(document.body.dataset.scrollY || 0);
  Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '', overflow: '' });
  window.scrollTo(0, y); }
const MONEY_FIELDS = new Set(['defaultElectricPrice','defaultWaterPrice','defaultServiceFee','garbageFee','wifiFee',
  'amount','otherFee','repairCost','baseRent','deposit','rent','electricPrice','waterPrice','monthlyServiceFee',
  'cleaningFee','deductions','otherCharges','tax','electric','water','vsmt','depreciation','serviceFee']);
const EYE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const eyeBtn = () => `<button type="button" class="eye-btn" data-eye aria-label="Hiện mật khẩu">${EYE_SVG}</button>`;
document.addEventListener('submit', (event) => {
  const form = event.target;
  if (form.dataset.submitting) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  form.dataset.submitting = '1';
  form.querySelectorAll('button[type="submit"], button:not([type])').forEach((b) => {
    b.disabled = true; b.dataset.label = b.textContent; b.textContent = 'Đang lưu…';
  });
  setTimeout(() => { if (document.body.contains(form)) {
    delete form.dataset.submitting;
    form.querySelectorAll('button:disabled').forEach((b) => { b.disabled = false;
      if (b.dataset.label) b.textContent = b.dataset.label; });
  } }, 15000);
}, true);
document.addEventListener('click', async (event) => {
  const cp = event.target.closest('[data-copy-phone]');
  if (cp) { try { await navigator.clipboard.writeText(cp.dataset.copyPhone); toast('Đã copy số điện thoại ' + cp.dataset.copyPhone); }
    catch { const ta = document.createElement('textarea'); ta.value = cp.dataset.copyPhone;
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast('Đã copy số điện thoại ' + cp.dataset.copyPhone); } return; }
  const eyeC = event.target.closest('[data-toggle-cccd]');
  if (eyeC) { const s = eyeC.parentElement.querySelector('[data-cccd-full]');
    if (s) s.textContent = s.textContent === s.dataset.cccdFull ? s.dataset.cccdMasked : s.dataset.cccdFull;
    return; }
  const btn = event.target.closest('[data-eye]');
  if (!btn) return;
  const input = btn.parentElement.querySelector('input');
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.setAttribute('aria-label', show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
  btn.classList.toggle('on', show);
  input.focus();
});
function field(label, name, value = '', attrs = '', type = 'text') {
  if (MONEY_FIELDS.has(name)) {
    const cleanAttrs = attrs.replace(/min="[^"]*"/g, '').trim();
    return `<div class="field"><label>${esc(label)}</label><input class="input money-input" name="${name}" type="text" inputmode="numeric" autocomplete="off" value="${esc(formatMoneyInput(value))}" ${cleanAttrs}></div>`;
  }
  if (type === 'password') {
    return `<div class="field"><label>${esc(label)}</label><div class="pw-wrap"><input class="input pw-input" name="${name}" type="password" value="${esc(value)}" ${attrs}>${eyeBtn()}</div></div>`;
  }
  return `<div class="field"><label>${esc(label)}</label><input class="input" name="${name}" type="${type}" value="${esc(value)}" ${attrs}></div>`;
}
const moneyInputHtml = (name, value, disabled = '') =>
  `<input class="input meter-input money-input" name="${name}" type="text" inputmode="numeric" autocomplete="off" value="${esc(formatMoneyInput(value))}" ${disabled}>`;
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
  return ['admin', 'manager'].includes(state.profile.role) ? renderAdmin() : renderTenant();
}

function renderLogin() {
  appEl.innerHTML = `
  <main class="login-wrap"><section class="login-card">
    <img class="brand-logo" src="icons/icon-192.png" alt="KOMATI Rent">
    <h1>KOMATI Rent</h1><p class="login-slogan">Chuẩn hóa vận hành, an tâm lưu trú.</p>
    <form id="login-form">
      ${field('Tên đăng nhập hoặc số điện thoại', 'username', '', 'required autocomplete="username" placeholder="Ví dụ: tenant1"')}
      ${field('Mật khẩu', 'password', '', 'required autocomplete="current-password"', 'password')}
      <label class="check-row"><input type="checkbox" name="remember" checked> Ghi nhớ đăng nhập</label>
      <button class="btn primary block" type="submit">Đăng nhập</button>
    </form>
    <div class="login-version"><span>Phiên bản ${APP_VERSION}</span><button type="button" class="btn ghost small" id="check-update">Kiểm tra phiên bản mới</button></div>
  </section></main>`;
  $('#login-form').addEventListener('submit', onLogin);
  $('#check-update').addEventListener('click', checkForUpdate);
}

async function onLogin(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const username = String(form.get('username')).trim().toLowerCase();
  const password = String(form.get('password'));
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true; button.textContent = 'Đang đăng nhập…';
  try {
    await state.fb.setPersistence(state.fb.auth,
      form.get('remember') ? state.fb.browserLocalPersistence : state.fb.browserSessionPersistence);
    await state.fb.signInWithEmailAndPassword(state.fb.auth, usernameToEmail(username), password);
  } catch (error) {
    toast(friendlyAuthError(error), 'error');
    button.disabled = false; button.textContent = 'Đăng nhập';
  }
}

async function checkForUpdate() {
  const btn = $('#check-update');
  if (!('serviceWorker' in navigator)) return toast('Trình duyệt không hỗ trợ kiểm tra phiên bản.', 'error');
  btn.disabled = true; btn.textContent = 'Đang kiểm tra…';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) { toast(`Đã là phiên bản mới nhất (${APP_VERSION}).`); return; }
    await reg.update();
    const worker = reg.waiting || reg.installing;
    if (!worker) { toast(`Đã là phiên bản mới nhất (${APP_VERSION}).`); return; }
    toast('Có phiên bản mới, đang cập nhật…');
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    worker.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(() => location.reload(), 600);
  } catch (error) {
    toast('Không kiểm tra được phiên bản mới. Vui lòng thử lại.', 'error');
  } finally {
    if (document.contains(btn)) { btn.disabled = false; btn.textContent = 'Kiểm tra phiên bản mới'; }
  }
}
const PASSWORD_GUIDE = `<div class="pw-guide"><b>Mật khẩu mạnh gồm:</b><ul>
  <li>Ít nhất 8 ký tự</li><li>Chữ in hoa (A–Z) và chữ thường (a–z)</li>
  <li>Ít nhất 1 chữ số (0–9) và 1 ký tự đặc biệt (!@#$%^&*)</li>
  <li>Không khoảng trắng, không dấu tiếng Việt</li></ul></div>`;
function strongPasswordError(pw) {
  if (pw.length < 8) return 'Mật khẩu phải có ít nhất 8 ký tự.';
  if (!/[A-Z]/.test(pw)) return 'Mật khẩu thiếu chữ in hoa (A–Z).';
  if (!/[a-z]/.test(pw)) return 'Mật khẩu thiếu chữ thường (a–z).';
  if (!/[0-9]/.test(pw)) return 'Mật khẩu thiếu chữ số (0–9).';
  if (!/[!@#$%^&*]/.test(pw)) return 'Mật khẩu thiếu ký tự đặc biệt (!@#$%^&*).';
  if (/\s/.test(pw)) return 'Mật khẩu không được chứa khoảng trắng.';
  if (/[^A-Za-z0-9!@#$%^&*]/.test(pw)) return 'Mật khẩu không được chứa dấu tiếng Việt hoặc ký tự ngoài !@#$%^&*.';
  return '';
}
function friendlyAuthError(error) {
  const code = error?.code || '';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'Sai tên đăng nhập hoặc mật khẩu (mật khẩu cũ không đúng).';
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
    ${PASSWORD_GUIDE}<form id="change-password-form">
      ${field('Mật khẩu mới', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      <button class="btn primary block" type="submit">Đổi mật khẩu và vào app</button>
    </form>
    <button class="btn ghost block" data-action="logout" style="margin-top:10px">Đăng xuất</button>
  </section></main>`;
  $('#change-password-form').addEventListener('submit', (event) => changePassword(event, true));
}

async function changePassword(event, firstTime = false) {
  event.preventDefault();
  const formEl = event.currentTarget;
  const form = new FormData(formEl);
  const password = String(form.get('password') || '');
  const button = formEl.querySelector('button[type="submit"]');
  const oldText = button?.textContent;
  const pwErr = strongPasswordError(password); if (pwErr) return toast(pwErr, 'error');
  if (password !== String(form.get('confirm') || '')) return toast('Hai mật khẩu mới chưa khớp.', 'error');
  if (formEl.querySelector('[name="currentPassword"]') && !String(form.get('currentPassword') || '')) {
    return toast('Vui lòng nhập mật khẩu cũ.', 'error');
  }
  if (button) { button.disabled = true; button.textContent = 'Đang đổi mật khẩu…'; }
  try {
    const currentPassword = String(form.get('currentPassword') || '');
    if (currentPassword) {
      const credential = state.fb.EmailAuthProvider.credential(state.fb.auth.currentUser.email, currentPassword);
      await state.fb.reauthenticateWithCredential(state.fb.auth.currentUser, credential);
    }
    await state.fb.updatePassword(state.fb.auth.currentUser, password);
    await state.fb.updateDoc(state.fb.doc(state.fb.db, 'users', state.profile.id), {
      mustChangePassword: false, passwordChangedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    state.profile.mustChangePassword = false;
    toast(firstTime ? 'Đã đổi mật khẩu. Chào mừng bạn vào app.' : 'Đã đổi mật khẩu thành công.');
    formEl.reset();
    await loadData(); render();
  } catch (error) {
    toast(error.code?.includes('requires-recent-login')
      ? 'Phiên đăng nhập đã cũ. Vui lòng đăng xuất, đăng nhập lại rồi đổi mật khẩu.'
      : friendlyAuthError(error), 'error');
  } finally {
    if (button && document.contains(button)) { button.disabled = false; button.textContent = oldText; }
  }
}


const NAV_ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  rooms: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1Z"/>',
  invoices: '<path d="M5 3h14v18l-2.3-1.5L14.4 21l-2.4-1.5L9.6 21l-2.3-1.5L5 21Z"/><path d="M8.5 8h7M8.5 12h7"/>',
  maintenance: '<path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3Z"/>',
  contracts: '<path d="M6 2h9l5 5v15H6Z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  members: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.6M18.5 15.4c1.6.7 2.7 2.2 3 4.6"/>',
  accounts: '<circle cx="8" cy="15" r="4.5"/><path d="m11.2 11.8 9.3-9.3M17 5l3 3M14 8l2.5 2.5"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1Z"/>',
  contract: '<path d="M6 2h9l5 5v15H6Z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  account: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c1-3.8 4-5.7 7.5-5.7s6.5 1.9 7.5 5.7"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
};
const navIcon = (view) => `<span class="nav-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICONS[view] || ''}</svg></span>`;
const ADMIN_NAV = [
  ['dashboard', 'Tổng quan'], ['rooms', 'Danh sách phòng'], ['members', 'Thành viên'],
  ['invoices', 'Hóa đơn'], ['settings', 'Cài đặt'],
];
const MANAGER_NAV = [
  ['dashboard', 'Tổng quan'], ['rooms', 'Danh sách phòng'], ['members', 'Thành viên'],
  ['invoices', 'Hóa đơn'],
];
const TENANT_NAV = [
  ['home', 'Phòng của tôi'], ['contract', 'Hợp đồng'], ['invoices', 'Hóa đơn'],
  ['maintenance', 'Báo hỏng'], ['account', 'Tài khoản'],
];

function shell(nav, title, subtitle, content) {
  const navHtml = nav.map(([view, label]) =>
    `<button class="${state.view === view ? 'active' : ''}" data-action="nav" data-view="${view}">${navIcon(view)}<span class="nav-label">${label}</span></button>`).join('');
  appEl.innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <div class="logo" data-action="nav" data-view="dashboard" role="button" title="Về Tổng quan" style="cursor:pointer"><img class="logo-img" src="icons/icon-192.png" alt=""><div><strong>KOMATI Rent</strong><span>${state.profile.role === 'admin' ? 'Chủ trọ' : state.profile.role === 'manager' ? 'Quản lý' : 'Người thuê'}</span></div></div>
      <nav class="nav">${navHtml}</nav>
      <div class="sidebar-foot">
        <div class="user-chip"><b>${esc(state.profile.displayName || state.profile.username || '')}</b><br>${esc(state.profile.username || state.profile.phone || '')}</div>
        <button class="btn ghost block" data-action="logout">Đăng xuất</button>
      </div>
    </aside>
    <main class="main">
      <div class="topbar"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div>
      </div>
      ${content}
    </main>
  </div>
  <nav class="mobile-nav">${navHtml}<button data-action="logout">${navIcon('logout')}<span class="nav-label">Thoát</span></button></nav>`;
  $('#admin-password-btn')?.addEventListener('click', onAdminPasswordClick);
  $('#preview-k80')?.addEventListener('click', previewK80);
  $('#my-password-form')?.addEventListener('submit', (e) => changePassword(e, false));
  $('#dash-year')?.addEventListener('change', (e) => { state.dashYear = Number(e.target.value); render(); });
  $('#member-search')?.addEventListener('input', (e) => { state.memberSearch = e.target.value; const pos = e.target.selectionStart; render(); const el = $('#member-search'); el.focus(); el.setSelectionRange(pos, pos); });
  $('#member-sort')?.addEventListener('change', (e) => { state.memberSort = e.target.value; render(); });
  $('#member-filter')?.addEventListener('change', (e) => { state.memberFilter = e.target.value; render(); });
  $('#contract-template-file')?.addEventListener('change', uploadContractTemplate);
}

function renderAdmin() {
  const views = {
    dashboard: ['Tổng quan', 'Tình hình phòng, người ở và hợp đồng sắp hết hạn', adminDashboardV15],
    rooms: ['Danh sách phòng', 'Quản lý phòng và xử lý báo hỏng', adminRooms],
    members: ['Thành viên', 'Người ở, tài khoản và hợp đồng', adminMembers],
    contracts: ['Hợp đồng', 'Ký mới, thanh lý và lịch sử hợp đồng', adminContracts],
    occupants: ['Người ở', 'Danh sách người đang ở và đã chuyển đi', adminOccupants],
    accounts: ['Tài khoản', 'Chủ trọ cấp, khóa, đặt lại mật khẩu hoặc xóa tài khoản', adminAccounts],
    invoices: ['Hóa đơn & thu tiền', 'Chốt điện nước, VietQR, công nợ, in phiếu và xuất báo cáo', adminInvoices],
    maintenance: ['Báo hỏng', 'Tiếp nhận, sửa chữa và ghi chi phí', adminMaintenance],
    settings: ['Cài đặt', 'Đơn giá, phí cố định, ngân hàng VietQR và bảo mật Chủ trọ', adminSettings],
    myaccount: ['Tài khoản của tôi', 'Đổi mật khẩu của chính bạn', myAccountView],
  };
  const isManager = state.profile.role === 'manager';
  if (isManager && state.view === 'settings') state.view = 'dashboard';
  if (['contracts', 'occupants', 'accounts'].includes(state.view)) state.view = 'members';
  if (state.view === 'maintenance') state.view = 'rooms';
  const [title, subtitle, fn] = views[state.view] || views.dashboard;
  shell(state.profile.role === 'manager' ? MANAGER_NAV : ADMIN_NAV, title, subtitle, fn());
}

function myAccountView() {
  return `<article class="card"><h2>Đổi mật khẩu</h2>
  ${PASSWORD_GUIDE}<form id="my-password-form"><div class="form-grid one">
    ${field('Mật khẩu cũ', 'currentPassword', '', 'required autocomplete="current-password"', 'password')}
    ${field('Mật khẩu mới', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
    ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="8" autocomplete="new-password"', 'password')}
  </div><button class="btn primary" type="submit">Đổi mật khẩu</button></form></article>`;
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

  ${(() => { const rev = monthlyRevenue(state.invoices, state.payments, 6); const max = Math.max(1, ...rev.map(x=>Math.max(x.billed,x.collected)));
    const cur = state.invoices.filter(i=>i.period===currentPeriod());
    const rentSum = cur.reduce((s,i)=>s+Number(i.rent||0),0), elecSum = cur.reduce((s,i)=>s+Number(i.electricAmount||0),0), waterSum = cur.reduce((s,i)=>s+Number(i.waterAmount||0),0);
    const tot = Math.max(1, rentSum+elecSum+waterSum);
    const debt = state.invoices.reduce((s,i)=>s+Math.max(0,Number(i.total||0)-Number(i.paidAmount||0)),0);
    return `<section class="grid-2"><article class="card"><div class="section-head"><h2>Doanh thu 6 tháng</h2><span class="badge">Công nợ ${money(debt)}</span></div>
    <div class="chart">${rev.map(x=>`<div class="chart-col"><div class="chart-bars"><div class="bar billed" style="height:${Math.round(x.billed/max*120)}px" title="Hóa đơn ${money(x.billed)}"></div><div class="bar collected" style="height:${Math.round(x.collected/max*120)}px" title="Đã thu ${money(x.collected)}"></div></div><span>${x.label}</span><small>${money(x.collected)}</small></div>`).join('')}</div>
    <div class="muted small">Cột nhạt: tổng hóa đơn · Cột đậm: tiền đã thu theo ngày thu.</div></article>
    <article class="card"><h2>Tỷ trọng ${periodLabel(currentPeriod())}</h2>
    ${[['Tiền phòng',rentSum,'#0f766e'],['Điện',elecSum,'#f59e0b'],['Nước',waterSum,'#175cd3']].map(([n,v,c])=>`<div class="share"><span>${n}</span><div class="progress"><div style="width:${Math.round(v/tot*100)}%;background:${c}"></div></div><b>${money(v)} (${Math.round(v/tot*100)}%)</b></div>`).join('')}
    ${cur.length?'':'<div class="muted small">Chưa có hóa đơn tháng này. Vào tab Hóa đơn để chốt điện nước.</div>'}</article></section>`; })()}
  <section class="grid-2">
    <article class="card"><div class="section-head"><h2>Doanh thu dự kiến tháng này</h2><button class="btn soft" data-action="nav" data-view="invoices">Chốt hóa đơn</button></div>
      <div class="kpi"><div class="value">${money(expectedRent)}</div><div class="sub">Tiền phòng + phí dịch vụ cố định của hợp đồng đang hiệu lực, chưa gồm điện nước tháng này.</div></div>
    </article>
    <article class="card"><div class="section-head"><h2>Phòng trống</h2><button class="btn soft" data-action="nav" data-view="rooms">Xem phòng</button></div>
      ${vacant ? `<div class="list">${state.rooms.filter((r) => r.status === 'vacant').map((r) => `<div class="list-item"><div><b>${esc(r.code)}</b><div class="muted small">${esc(r.area || '—')} m² · tối đa ${esc(r.maxOccupants || '—')} người</div></div><b>${money(r.baseRent)}</b></div>`).join('')}</div>` : '<div class="empty">Hiện không có phòng trống.</div>'}
    </article>
  </section>`;
}

function roomLabelHtml(code) {
  const m = String(code || '').trim().match(/^P\.?\s*(.+)$/i);
  if (!m) return esc(code || '');
  return `<span class="room-full">Phòng ${esc(m[1])}</span><span class="room-short">P.${esc(m[1])}</span>`;
}
function adminRooms() {
  const keyword = state.search.trim().toLowerCase();
  const rooms = state.rooms.filter((room) =>
    (state.roomFilter === 'all' || room.status === state.roomFilter) &&
    (!keyword || `${room.code} ${room.floor}`.toLowerCase().includes(keyword)))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
  return `
  <div class="toolbar room-toolbar">
    <input class="input" id="room-search" placeholder="Tìm mã phòng…" value="${esc(state.search)}">
    ${['all', 'vacant', 'occupied'].map((status) =>
      `<button class="btn ${state.roomFilter === status ? 'primary' : 'ghost'}" data-action="room-filter" data-filter="${status}">${status === 'all' ? 'Tất cả' : roomStatusLabel(status)}</button>`).join('')}
    <span class="spacer"></span><button class="btn primary" data-action="room-add">+ Thêm phòng</button>
  </div>
  ${rooms.length ? `<section class="rooms">${rooms.map((room) => {
    const contract = activeContractForRoom(room.id);
    const people = activeOccupants(room.id);
    return `<article class="card room-card ${esc(room.status)}">
      <div class="section-head"><span class="room-code">${roomLabelHtml(room.code)}</span>${statusBadge(room.status)}</div>
      <div class="room-meta">
        <span class="room-line">Giá thuê: <b>${money(room.baseRent)}/tháng</b></span>
        <span class="room-line">Tầng ${esc(room.floor || '—')} • Diện tích ${esc(room.area || '—')} m²</span>
        <span class="room-line">Tối đa ${esc(room.maxOccupants || '—')} người • Đang ở ${people.length} người</span>
        <span class="room-people"><span>Đang ở:</span><span class="room-names">${people.length ? people.map((p) => `<span>${esc(p.fullName)}</span>`).join('') : '<span>—</span>'}</span></span>
        <span class="room-line">${contract ? `Hợp đồng đến ${dateText(contract.endDate)}${daysUntil(contract.endDate) <= 30 && daysUntil(contract.endDate) >= 0 ? ` <span class="badge amber">còn ${daysUntil(contract.endDate)} ngày</span>` : ''}` : 'Chưa có hợp đồng'}</span>
      </div>
      <div class="room-actions">
        <button class="btn soft" data-action="room-detail" data-id="${room.id}">Chi tiết</button>
        <button class="btn ghost" data-action="room-edit" data-id="${room.id}">Sửa</button>
        ${room.status === 'vacant' ? `<button class="btn primary" data-action="contract-sign" data-room="${room.id}">Thêm người ở</button>` : ''}
        ${contract ? `<button class="btn warn" data-action="contract-liquidate" data-id="${contract.id}">Thanh lý</button>` : ''}
      </div>
      ${(() => { const open = state.maintenanceTickets.filter((x) => x.roomId === room.id && x.status !== 'done')
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return open.length ? `<div class="room-ticket"><span><b>Báo hỏng:</b> ${esc(open[0].title || open[0].description || '')}${open.length > 1 ? ` <span class="badge amber">(+${open.length - 1})</span>` : ''}</span>
        <button class="btn soft" data-action="ticket-update" data-id="${open[0].id}">Xử lý</button></div>` : ''; })()}
      </article>`;
  }).join('')}</section>` : '<div class="empty">Không có phòng phù hợp. Bấm “Thêm phòng” để tạo phòng đầu tiên.</div>'}`;
}

function adminContracts() {
  return `
  <div class="toolbar"><span class="muted">${state.contracts.filter((c) => c.status === 'active').length} hợp đồng đang hiệu lực · ${expiringContracts(state.contracts, 30).length} sắp hết hạn trong 30 ngày</span>
  <span class="spacer"></span><button class="btn soft" data-action="contract-template">Tải hợp đồng mẫu</button>
  <button class="btn primary" data-action="contract-sign">+ Ký hợp đồng mới</button></div>
  ${state.contracts.length ? `<div class="table-wrap"><table><thead><tr><th>Phòng</th><th>Người đại diện</th><th>Thời hạn</th><th>Tiền phòng / Cọc</th><th>Điện · Nước</th><th>Trạng thái</th><th></th></tr></thead>
  <tbody>${state.contracts.map((c) => `<tr>
    <td><b>${esc(roomById(c.roomId)?.code || c.roomId)}</b></td>
    <td>${esc(c.representativeName || '')}<div class="muted small">${esc(c.representativePhone || '')}</div></td>
    <td>${dateText(c.startDate)} → ${dateText(c.endDate)}${c.status === 'active' && daysUntil(c.endDate) >= 0 && daysUntil(c.endDate) <= 30 ? `<div><span class="badge amber">còn ${daysUntil(c.endDate)} ngày</span></div>` : ''}</td>
    <td>${money(c.rent)}<div class="muted small">Cọc ${money(c.deposit)}</div></td>
    <td>${money(c.electricPrice)}/kWh<div class="muted small">${money(c.waterPrice)}/m³</div></td>
    <td><span class="badge ${c.status === 'active' ? '' : 'gray'}">${contractStatusLabel(c.status)}</span>
    ${c.settlement ? `<div class="muted small">${c.settlement.refundAmount ? `Hoàn cọc ${money(c.settlement.refundAmount)}` : c.settlement.extraAmount ? `Thu thêm ${money(c.settlement.extraAmount)}` : 'Không hoàn/thu thêm'}</div>` : ''}</td>
    <td><button class="btn soft" data-action="contract-view" data-id="${c.id}">Xem hợp đồng</button>
    ${c.status === 'active' ? `<button class="btn warn" data-action="contract-liquidate" data-id="${c.id}">Thanh lý</button>` : ''}</td>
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
  const tenants = state.users.filter((user) => ['tenant', 'manager'].includes(user.role));
  return `
  <div class="toolbar"><span class="muted">${tenants.length} tài khoản</span><span class="spacer"></span>
  <button class="btn primary" data-action="account-add">+ Cấp tài khoản</button></div>
  ${tenants.length ? `<div class="table-wrap"><table><thead><tr><th>Họ tên</th><th>Tên đăng nhập</th><th>Vai trò / Phòng</th><th>Trạng thái</th><th></th></tr></thead><tbody>
  ${tenants.map((user) => `<tr><td><b>${esc(user.displayName || '')}</b><div class="muted small">${esc(user.phone || '')}</div></td>
    <td>${esc(user.username || '')}${user.mustChangePassword ? '<div><span class="badge amber">chưa đổi mật khẩu đầu</span></div>' : ''}</td>
    <td>${user.role === 'manager' ? '<span class="badge">Quản lý</span>' : esc(roomById(user.roomId)?.code || user.roomId || '—')}</td>
    <td><span class="badge ${user.status === 'locked' ? 'red' : ''}">${user.status === 'locked' ? 'Đã khóa' : 'Hoạt động'}</span></td>
    <td><button class="btn ghost" data-action="account-reset" data-id="${user.id}">Đặt lại mật khẩu</button>
    <button class="btn ${user.status === 'locked' ? 'soft' : 'warn'}" data-action="account-toggle" data-id="${user.id}">${user.status === 'locked' ? 'Mở khóa' : 'Khóa'}</button>
    <button class="btn danger" data-action="account-delete" data-id="${user.id}">Xóa</button></td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">Chưa cấp tài khoản nào.</div>'}`;
}

function activityText(l) {
  const s = String(l.summary || '');
  const legacyInvoice = s.match(/^Hóa đơn (\S+) kỳ (\d{4})-(\d{2}) tổng (\d+) đã thu (\d+)$/);
  if (legacyInvoice) return `${l.actorName || 'Chủ trọ'} đã cập nhật hóa đơn tháng ${Number(legacyInvoice[3])}/${legacyInvoice[2]} — tổng ${money(Number(legacyInvoice[4]))}, đã thu ${money(Number(legacyInvoice[5]))}`;
  const legacyContract = s.match(/^Hợp đồng \S+ phòng (\S+) trạng thái (\w+)$/);
  if (legacyContract) return `${l.actorName || 'Chủ trọ'} đã ${legacyContract[2] === 'ended' ? 'thanh lý' : 'cập nhật'} hợp đồng`;
  if (s && !/^(invoice|payment|contract|tenantAccount|cleanup)\./.test(s)) return s;
  const map = { 'invoice.create': 'đã tạo hóa đơn', 'invoice.update': 'đã cập nhật hóa đơn', 'invoice.delete': 'đã xóa hóa đơn',
    'payment.create': 'đã thu tiền', 'payment.update': 'đã sửa giao dịch thu', 'payment.delete': 'đã xóa giao dịch thu',
    'contract.create': 'đã ký hợp đồng', 'contract.update': 'đã cập nhật hợp đồng', 'contract.liquidate': 'đã thanh lý hợp đồng',
    'password.change': 'đã đổi mật khẩu' };
  return `${l.actorName || 'Chủ trọ'} ${map[l.action] || 'đã thực hiện thao tác'}${l.summary ? ` — ${l.summary}` : ''}`;
}
function activityTime(l) {
  const s = l.createdAt?.seconds;
  if (!s) return '';
  return new Date(s * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
}
function adminSettings() {
  const s = state.settings;
  return `<section class="settings-grid">
  <form id="settings-form" class="settings-side">
  <article class="card"><h2>Thông tin</h2>
    <div class="house-info-grid">
      ${field('Tên nhà trọ', 'houseName', s.houseName || 'KOMATI Rent', 'required')}
      ${field('Số điện thoại', 'phone', s.phone || '', 'inputmode="tel" autocomplete="tel"')}
      ${field('Địa chỉ nhà trọ', 'address', s.address || '')}
    </div>
    <div class="template-upload">
      <button type="button" class="btn soft" data-action="owner-info">Nhập thông tin chủ nhà</button>
      <span class="muted small">${state.ownerInfo?.fullName ? `Bên A: ${esc(state.ownerInfo.fullName)}` : 'Chưa nhập thông tin Bên A.'}</span>
    </div>
    <div class="template-upload">
      <label class="btn soft">Tải lên file hợp đồng (mẫu) (.docx)<input type="file" id="contract-template-file" accept=".docx" hidden></label>
      <span class="muted small" id="template-status">${s.contractTemplateName ? `Đã tải: ${esc(s.contractTemplateName)}` : 'Chưa tải file mẫu, dùng mẫu mặc định.'}</span>
    </div>
    <input type="hidden" name="fcmVapidKey" value="${esc(s.fcmVapidKey || '')}">
  </article>
  <article class="card"><h2>Đơn giá và Thuế</h2>
    <div class="money-grid money-grid-5">
      ${field('Giá điện', 'defaultElectricPrice', s.defaultElectricPrice ?? 3500, 'required', 'number')}
      ${field('Giá nước', 'defaultWaterPrice', s.defaultWaterPrice ?? 15000, 'required', 'number')}
      ${field('Phí vệ sinh', 'garbageFee', s.garbageFee ?? 0, 'required', 'number')}
      ${field('Phí Wifi', 'wifiFee', s.wifiFee ?? 0, 'required', 'number')}
      ${field('Phí dịch vụ', 'defaultServiceFee', s.defaultServiceFee ?? 100000, 'required', 'number')}
    </div>
    <div class="percent-grid">
      <div class="field"><label>Thuế</label><div class="pct-wrap"><input class="input" name="taxRate" type="number" min="0" step="1" placeholder="Để trống nếu chưa cài" value="${esc(state.ownerInfo?.taxRate ?? '')}"><span>%</span></div></div>
      <div class="field"><label>Khấu hao tài sản</label><div class="pct-wrap"><input class="input" name="depreciationRate" type="number" min="0" step="1" placeholder="Để trống nếu chưa cài" value="${esc(state.ownerInfo?.depreciationRate ?? '')}"><span>%</span></div></div>
    </div>
  </article>
  <div class="bank-print-grid">
  <article class="card"><h2>Thông tin chuyển khoản ngân hàng</h2>
    <div class="form-grid one">
      ${selectField('Ngân hàng', 'bankName', [['', '— Chọn ngân hàng —'], ...BANKS.map(([name]) => [name, name])], s.bankName || '')}
      ${field('Số tài khoản', 'bankAccount', s.bankAccount || '', 'inputmode="numeric"')}
      ${field('Tên chủ tài khoản', 'accountHolder', s.accountHolder || '')}
    </div></article>
  <article class="card"><h2>Cài đặt in ấn</h2>
    <div class="form-grid one">
      ${field('Tiêu đề phiếu in', 'printTitle', s.printTitle || 'PHIẾU THU TIỀN PHÒNG')}
      ${field('Lời cảm ơn / ghi chú cuối phiếu', 'printFooter', s.printFooter || 'Cảm ơn quý khách!')}
      ${selectField('Cỡ chữ in', 'printFontSize', [['small','Nhỏ'],['medium','Vừa'],['large','Lớn']], s.printFontSize || 'medium')}
      <label class="check-row"><input type="checkbox" name="printQr" ${s.printQr === false ? '' : 'checked'}> In mã VietQR trên phiếu</label>
      <button type="button" class="btn primary" id="preview-k80">Xem mẫu hóa đơn</button>
    </div></article>
  </div>
    <button class="btn primary" type="submit">Lưu cài đặt</button>
    ${vietQrUrl(s, 0, 'KOMATI RENT') ? `<div class="qr-box"><img alt="VietQR mẫu" src="${esc(vietQrUrl(s, 0, 'KOMATI RENT'))}"><span>${esc(s.bankName || '')} · ${esc(s.bankAccount || '')}<br>${esc(s.accountHolder || '')}</span></div>` : '<p class="muted small">Chọn ngân hàng + nhập số tài khoản để hóa đơn tự hiện mã VietQR đúng số tiền.</p>'}
  </form>
  <div class="settings-side">
    <article class="card"><h2>Đổi mật khẩu</h2>
      <p class="muted">Nhập mật khẩu cũ để xác thực lại, rồi nhập mật khẩu mới.</p>
      ${PASSWORD_GUIDE}
      <div class="form-grid one">
        <div class="field"><label>Mật khẩu cũ</label><div class="pw-wrap"><input class="input pw-input" id="admin-current-password" type="password" autocomplete="current-password">${eyeBtn()}</div></div>
        <div class="field"><label>Mật khẩu mới</label><div class="pw-wrap"><input class="input pw-input" id="admin-new-password" type="password" autocomplete="new-password">${eyeBtn()}</div></div>
        <div class="field"><label>Nhập lại mật khẩu mới</label><div class="pw-wrap"><input class="input pw-input" id="admin-confirm-password" type="password" autocomplete="new-password">${eyeBtn()}</div></div>
      </div>
      <div class="password-actions">
        <button class="btn primary" type="button" id="admin-password-btn">Đổi mật khẩu</button>
        <button class="btn danger" type="button" data-action="wipe-all">Xóa toàn bộ dữ liệu</button>
      </div>
      <div id="admin-password-status" class="password-status" role="status" aria-live="polite"></div>
    </article>
    <article class="card"><h2>Hoạt động gần đây</h2>
      ${state.auditLogs.length ? `<div class="list">${state.auditLogs.slice(0,15).map(l=>`<div class="list-item"><div>${esc(activityText(l))}<div class="muted small">${esc(activityTime(l))}</div></div></div>`).join('')}</div>` : '<div class="muted">Chưa có hoạt động.</div>'}
    </article>
  </div></section>`;
}
async function onAdminPasswordClick() {
  const btn = $('#admin-password-btn');
  const status = $('#admin-password-status');
  const show = (msg, ok = false) => {
    if (status) { status.textContent = msg; status.className = `password-status show ${ok ? 'ok' : 'error'}`; }
    toast(msg, ok ? 'ok' : 'error');
  };
  const current = $('#admin-current-password')?.value || '';
  const password = $('#admin-new-password')?.value || '';
  const confirm = $('#admin-confirm-password')?.value || '';
  if (!current) return show('Vui lòng nhập mật khẩu cũ.');
  const pwErr = strongPasswordError(password); if (pwErr) return show(pwErr);
  if (password !== confirm) return show('Hai mật khẩu mới chưa khớp.');
  if (!state.fb?.auth?.currentUser) return show('Phiên đăng nhập đã hết. Vui lòng đăng nhập lại rồi đổi mật khẩu.');
  btn.disabled = true; btn.textContent = 'Đang đổi mật khẩu…';
  if (status) { status.textContent = 'Đang xác thực mật khẩu cũ…'; status.className = 'password-status show'; }
  try {
    const user = state.fb.auth.currentUser;
    const credential = state.fb.EmailAuthProvider.credential(user.email, current);
    await state.fb.reauthenticateWithCredential(user, credential);
    await state.fb.updatePassword(user, password);
    await state.fb.updateDoc(state.fb.doc(state.fb.db, 'users', state.profile.id), {
      mustChangePassword: false, passwordChangedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }).catch(() => {});
    $('#admin-current-password').value = ''; $('#admin-new-password').value = ''; $('#admin-confirm-password').value = '';
    show('Đã đổi mật khẩu thành công.', true);
  } catch (error) {
    show(error?.code?.includes('requires-recent-login')
      ? 'Phiên đăng nhập đã cũ. Vui lòng đăng xuất, đăng nhập lại rồi đổi mật khẩu.'
      : friendlyAuthError(error));
  } finally {
    btn.disabled = false; btn.textContent = 'Đổi mật khẩu';
  }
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
      <article class="card"><h2>Thông tin cần biết</h2><p class="muted">Bạn chỉ xem được dữ liệu của phòng mình. Xem hóa đơn/VietQR ở tab Hóa đơn, gửi báo hỏng kèm ảnh ở tab Báo hỏng.</p>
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
    const list = [...state.invoices].sort((a,b)=>String(b.period).localeCompare(String(a.period)));
    content = `<div style="margin-bottom:12px"><button class="btn primary" data-action="enable-push">Bật thông báo hóa đơn trên điện thoại</button></div>`
      + (list.length ? `<section class="rooms">${list.map((i) => `<article class="card">
      <div class="section-head"><h2>Hóa đơn ${periodLabel(i.period)}</h2><span class="badge ${i.status==='paid'?'':i.status==='partial'?'amber':'red'}">${invoiceStatusLabel(i.status)}</span></div>
      <div class="room-meta"><span>Tổng: <b>${money(i.total)}</b></span><span>Đã trả: ${money(i.paidAmount)} · Còn nợ: <b>${money(invoiceDebt(i))}</b></span></div>
      <button class="btn primary" data-action="invoice-detail-tenant" data-id="${i.id}">Xem chi tiết & VietQR</button></article>`).join('')}</section>`
      : '<div class="empty">Chưa có hóa đơn nào.</div>');
    shell(TENANT_NAV, 'Hóa đơn', 'Hóa đơn tiền phòng, điện và nước', content);
  } else if (state.view === 'maintenance') {
    const list = [...state.maintenanceTickets].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
    content = `<div class="toolbar"><span class="muted">${list.length} phiếu báo hỏng</span><span class="spacer"></span>
      <button class="btn primary" data-action="ticket-add">+ Báo hỏng mới</button></div>
      ${list.length ? `<section class="rooms">${list.map((t) => ticketCard(t, false)).join('')}</section>` : '<div class="empty">Chưa có phiếu báo hỏng nào.</div>'}`;
    shell(TENANT_NAV, 'Báo hỏng', 'Gửi yêu cầu sửa chữa kèm ảnh', content);
  } else {
    content = `<article class="card" style="max-width:620px"><h2>Đổi mật khẩu</h2>
      <form id="account-password-form">
      ${field('Mật khẩu cũ', 'currentPassword', '', 'required autocomplete="current-password"', 'password')}
      ${field('Mật khẩu mới', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      <button class="btn primary" type="submit">Đổi mật khẩu</button></form></article>`;
    shell(TENANT_NAV, 'Tài khoản', state.profile.displayName || '', content);
    $('#account-password-form')?.addEventListener('submit', (event) => changePassword(event));
  }
}

/* ---------------- Phase 2: Hóa đơn ---------------- */
const invoicePayments = (invoiceId) => state.payments.filter((x) => x.invoiceId === invoiceId)
  .sort((a, b) => String(a.paidAt).localeCompare(String(b.paidAt)));
const invoiceDebt = (i) => Math.max(0, Number(i.total || 0) - Number(i.paidAmount || 0));
function previousReadings(contract, period) {
  const prev = state.invoices.filter((i) => i.contractId === contract.id && i.period < period)
    .sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
  return prev ? { electricOld: prev.electricNew, waterOld: prev.waterNew }
    : { electricOld: contract.initialElectricReading || 0, waterOld: contract.initialWaterReading || 0 };
}
function qrHtml(invoice, amount) {
  const room = roomById(invoice.roomId);
  const info = `${room?.code || ''} ${periodLabel(invoice.period)}`.trim();
  const url = vietQrUrl(state.settings, amount, info);
  if (!url) return '<p class="muted small">Chưa cấu hình ngân hàng VietQR trong Cài đặt.</p>';
  return `<div class="qr-box"><img alt="Mã VietQR" src="${esc(url)}">
    <span><b>${money(amount)}</b><br>${esc(state.settings.bankName || '')} · ${esc(state.settings.bankAccount || '')}<br>${esc(state.settings.accountHolder || '')}<br>Nội dung: ${esc(info)}</span></div>`;
}
function invoiceDetailHtml(i, isAdmin) {
  const room = roomById(i.roomId);
  const rows = [
    ['Tiền phòng', i.rent], [`Điện ${i.electricOld} → ${i.electricNew} (${i.electricUsed} kWh × ${money(i.electricPrice)})`, i.electricAmount],
    [`Nước ${i.waterOld} → ${i.waterNew} (${i.waterUsed} m³ × ${money(i.waterPrice)})`, i.waterAmount],
    ['Phí dịch vụ', i.serviceFee], ['Phí vệ sinh', i.garbageFee], ['Phí wifi', i.wifiFee], ['Khoản khác', i.otherFee],
  ].filter(([, v]) => Number(v || 0) !== 0);
  return `<div class="detail-grid">
    <div class="detail"><span>Phòng / kỳ</span><b>${esc(room?.code || i.roomId)} · ${periodLabel(i.period)}</b></div>
    <div class="detail"><span>Trạng thái</span><b>${invoiceStatusLabel(i.status)}</b></div>
    <div class="detail"><span>Tổng hóa đơn</span><b>${money(i.total)}</b></div>
    <div class="detail"><span>Đã thu / còn nợ</span><b>${money(i.paidAmount)} / ${money(invoiceDebt(i))}</b></div></div>
    <div class="list">${rows.map(([n, v]) => `<div class="list-item"><span>${esc(n)}</span><b>${money(v)}</b></div>`).join('')}</div>
    ${i.note ? `<div class="alert info">Ghi chú: ${esc(i.note)}</div>` : ''}
    ${invoiceDebt(i) > 0 ? qrHtml(i, invoiceDebt(i)) : '<div class="alert info">Hóa đơn đã thu đủ.</div>'}
    <h3>Lịch sử thu tiền</h3>
    ${invoicePayments(i.id).length ? `<div class="list">${invoicePayments(i.id).map((pay) => `<div class="list-item"><div><b>${money(pay.amount)}</b> · ${pay.method === 'transfer' ? 'Chuyển khoản' : 'Tiền mặt'}<div class="muted small">${dateText(pay.paidAt)} ${esc(pay.note || '')}</div></div>
      ${isAdmin ? `<span><button class="btn ghost" data-action="payment-edit" data-id="${pay.id}">Sửa</button> <button class="btn danger" data-action="payment-delete" data-id="${pay.id}">Xóa</button></span>` : ''}</div>`).join('')}</div>` : '<div class="muted">Chưa thu khoản nào.</div>'}`;
}
function adminInvoices() {
  const period = state.period;
  const list = state.invoices.filter((i) => i.period === period)
    .sort((a, b) => String(roomById(a.roomId)?.code).localeCompare(String(roomById(b.roomId)?.code), 'vi', { numeric: true }));
  const total = list.reduce((s, i) => s + Number(i.total || 0), 0);
  const collected = list.reduce((s, i) => s + Number(i.paidAmount || 0), 0);
  return `<div class="toolbar invoice-toolbar">
    <input class="input" type="month" id="period-input" value="${esc(period)}">
    <span class="muted">${list.length} hóa đơn · Tổng ${money(total)} · Đã thu ${money(collected)} · Còn nợ <b>${money(total - collected)}</b></span>
    <span class="spacer"></span>
    <button class="btn ghost" data-action="export-excel">Xuất Excel</button>
    <button class="btn ghost" data-action="export-pdf">Xuất PDF</button>
    <button class="btn primary" data-action="meter-entry">Chốt điện nước & tạo hóa đơn</button></div>
  ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Phòng</th><th>Điện</th><th>Nước</th><th>Tổng</th><th>Đã thu / nợ</th><th>Trạng thái</th><th></th></tr></thead><tbody>
    ${list.map((i) => `<tr><td><b>${esc(roomById(i.roomId)?.code || i.roomId)}</b><div class="muted small">${esc(i.representativeName || '')}</div></td>
    <td>${i.electricOld} → ${i.electricNew}<div class="muted small">${money(i.electricAmount)}</div></td>
    <td>${i.waterOld} → ${i.waterNew}<div class="muted small">${money(i.waterAmount)}</div></td>
    <td><b>${money(i.total)}</b></td><td>${money(i.paidAmount)}<div class="muted small">Nợ ${money(invoiceDebt(i))}</div></td>
    <td><span class="badge ${i.status === 'paid' ? '' : i.status === 'partial' ? 'amber' : 'red'}">${invoiceStatusLabel(i.status)}</span></td>
    <td class="nowrap"><button class="btn soft" data-action="invoice-send" data-id="${i.id}">Gửi phiếu</button>
    <button class="btn ghost" data-action="invoice-print" data-id="${i.id}">In phiếu</button>
    <button class="btn ghost" data-action="invoice-edit" data-id="${i.id}">Sửa</button>
    ${invoiceDebt(i) > 0 ? `<button class="btn primary" data-action="payment-add" data-id="${i.id}">Thu tiền</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : `<div class="empty">Chưa có hóa đơn ${periodLabel(period)}. Bấm “Chốt điện nước & tạo hóa đơn”.</div>`}`;
}
async function readMeterPhoto(file, oldValue = null) {
  if (!window.Tesseract) await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = resolve; s.onerror = reject; document.head.appendChild(s);
  });
  const bmp = await createImageBitmap(file);
  const W = bmp.width, H = bmp.height;
  const probe = document.createElement('canvas');
  probe.width = 400; probe.height = Math.round(400 * H / W);
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  pctx.drawImage(bmp, 0, 0, probe.width, probe.height);
  const pd = pctx.getImageData(0, 0, probe.width, probe.height).data;
  const gray = (x, y) => { const i = (y * probe.width + x) * 4;
    return 0.3 * pd[i] + 0.59 * pd[i + 1] + 0.11 * pd[i + 2]; };
  const rowDark = (y) => { let d = 0;
    for (let x = 0; x < probe.width; x += 2) if (gray(x, y) < 70) d += 1; return d; };
  let best = null;
  for (let y = 0; y < probe.height * 0.6; y += 2) {
    const dark = rowDark(y);
    if (dark < probe.width * 0.45 && (!best || dark > best.dark)) best = { y, dark };
  }
  const strips = [];
  if (best && best.dark > probe.width * 0.12) {
    let y0 = best.y, y1 = best.y;
    while (y0 > 0 && rowDark(y0 - 2) > probe.width * 0.10) y0 -= 2;
    while (y1 < probe.height - 2 && rowDark(y1 + 2) > probe.width * 0.10) y1 += 2;
    const midY = Math.round((y0 + y1) / 2);
    let x0 = probe.width, x1 = 0;
    for (let x = 0; x < probe.width; x += 2) {
      if (gray(x, midY) < 70) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    }
    strips.push([Math.max(0, x0 / probe.width - 0.02), y0 / probe.height,
      Math.min(1, x1 / probe.width + 0.02), y1 / probe.height]);
    strips.push([0.08, y0 / probe.height, 0.92, y1 / probe.height]);
  }
  strips.push([0.15, 0.10, 0.85, 0.32]);
  const candidates = [];
  for (const [x0, y0, x1, y1] of strips) {
    const w = Math.round(W * (x1 - x0)), h = Math.round(H * (y1 - y0));
    if (w < 60 || h < 10) continue;
    const scale = 4;
    const pad = Math.round(h * scale * 0.35);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale) + pad * 2;
    canvas.height = Math.round(h * scale) + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, W * x0, H * y0, w, h, pad, pad, Math.round(w * scale), Math.round(h * scale));
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const g = 0.3 * img.data[i] + 0.59 * img.data[i + 1] + 0.11 * img.data[i + 2];
      const v = g > 110 ? 0 : 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    for (const psm of ['7', '6']) {
      const { data } = await window.Tesseract.recognize(canvas, 'eng',
        { tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: psm });
      const digits = String(data.text || '').replace(/\D/g, '');
      if (digits.length === 6) candidates.push(digits.slice(0, -1));
      else if (digits.length === 5) candidates.push(digits);
    }
  }
  const counts = {};
  candidates.forEach((d) => { counts[d] = (counts[d] || 0) + 1; });
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < 2) return null;
  const value = parseInt(ranked[0][0], 10);
  if (oldValue != null && (value < oldValue || value - oldValue > 3000)) return null;
  return value;
}
function meterEntryForm() {
  const occupied = state.rooms.filter((r) => r.status === 'occupied' && activeContractForRoom(r.id))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true }));
  if (!occupied.length) return toast('Chưa có phòng đang thuê.', 'error');
  const period = state.period;
  openModal(`<h2>Chốt điện nước ${periodLabel(period)}</h2>
  <p class="muted meter-desc">Chỉ số cũ tự lấy từ hóa đơn tháng trước (hoặc chỉ số đầu hợp đồng). Phí vệ sinh/wifi/phí dịch vụ điền sẵn từ Cài đặt, sửa trực tiếp từng dòng được. Phòng đã có hóa đơn tháng này bị khóa, không tạo trùng.</p>
  <form id="meter-form"><input class="input meter-search" id="meter-search" placeholder="Tìm mã phòng...">
  <div class="table-wrap meter-wrap"><table class="meter-table"><thead><tr>
    <th>Phòng</th><th>Điện cũ → mới</th><th>Nước cũ → mới</th><th>Phí vệ sinh</th><th>Wifi</th><th>Phí dịch vụ</th><th>Tổng tiền</th><th>Ghi chú</th></tr></thead><tbody>
  ${occupied.map((room) => {
    const contract = activeContractForRoom(room.id);
    const old = previousReadings(contract, period);
    const exists = state.invoices.some((i) => i.id === invoiceIdFor(room.id, period));
    const dis = exists ? 'disabled' : '';
    const cleaning = state.settings.garbageFee ?? contract.cleaningFee ?? 0;
    const wifi = state.settings.wifiFee ?? contract.wifiFee ?? 0;
    const service = state.settings.defaultServiceFee ?? contract.monthlyServiceFee ?? 0;
    return `<tr data-room-code="${esc(room.code)}"><td><b>Phòng ${esc(room.code)}</b>${exists ? '<div><span class="badge amber">Đã có hóa đơn</span></div>' : ''}</td>
    <td class="nowrap" data-label="Điện cũ → mới">${old.electricOld} → <input class="input meter-input" name="e_${room.id}" type="number" step="1" min="0" value="${old.electricOld}" ${dis}> <button type="button" class="btn ghost ocr-btn" data-ocr="e_${room.id}" title="Chụp/tải ảnh đồng hồ điện" ${dis}>📷</button></td>
    <td class="nowrap" data-label="Nước cũ → mới">${old.waterOld} → <input class="input meter-input" name="w_${room.id}" type="number" step="1" min="0" value="${old.waterOld}" ${dis}> <button type="button" class="btn ghost ocr-btn" data-ocr="w_${room.id}" title="Chụp/tải ảnh đồng hồ nước" ${dis}>📷</button></td>
    <td data-label="Phí vệ sinh">${moneyInputHtml(`c_${room.id}`, cleaning, dis)}</td>
    <td data-label="Wifi">${moneyInputHtml(`wf_${room.id}`, wifi, dis)}</td>
    <td data-label="Phí dịch vụ">${moneyInputHtml(`o_${room.id}`, service, dis)}</td>
    <td class="nowrap" data-label="Tổng tiền"><b data-meter-total="${room.id}">—</b></td>
    <td data-label="Ghi chú"><input class="input meter-note" name="n_${room.id}" placeholder="Ghi chú" ${dis}></td></tr>`;
  }).join('')}</tbody></table></div>
  <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Tạo hóa đơn</button></div></form>`, true);
  const recalcMeter = () => {
    const form = $('#meter-form'); if (!form) return;
    const data = Object.fromEntries(new FormData(form));
    occupied.forEach((room) => {
      const el = form.querySelector(`[data-meter-total="${room.id}"]`); if (!el) return;
      try {
        const contract = activeContractForRoom(room.id);
        const old = previousReadings(contract, period);
        const calc = calculateInvoice(contract, state.settings, { ...old,
          electricNew: Number(data[`e_${room.id}`]) || old.electricOld,
          waterNew: Number(data[`w_${room.id}`]) || old.waterOld,
          garbageFee: parseMoney(data[`c_${room.id}`]), wifiFee: parseMoney(data[`wf_${room.id}`]),
          serviceFee: parseMoney(data[`o_${room.id}`]), otherFee: 0 });
        el.textContent = money(calc.total);
      } catch (e) { el.textContent = '—'; }
    });
  };
  $('#meter-search').addEventListener('input', (e) => {
    const kw = e.target.value.trim().toLowerCase();
    $('#meter-form').querySelectorAll('tr[data-room-code]').forEach((tr) => {
      tr.style.display = !kw || tr.dataset.roomCode.toLowerCase().includes(kw) ? '' : 'none';
    });
  });
  $('#meter-form').addEventListener('input', recalcMeter);
  $('#meter-form').querySelectorAll('[data-ocr]').forEach((btn) => btn.addEventListener('click', () => {
    const picker = document.createElement('input');
    picker.type = 'file'; picker.accept = 'image/*'; picker.setAttribute('capture', 'environment');
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]; if (!file) return;
      btn.disabled = true; btn.textContent = '⏳';
      try {
        const input0 = $('#meter-form').elements[btn.dataset.ocr];
        const value = await readMeterPhoto(file, Number(input0.value) || null);
        if (value == null) toast('Chưa đọc được chỉ số, Sếp kiểm tra ảnh hoặc nhập tay giúp Sen.', 'error');
        else { const input = $('#meter-form').elements[btn.dataset.ocr]; input.value = value; recalcMeter();
          toast(`Đã đọc chỉ số ${value}. Sếp kiểm tra lại trước khi tạo hóa đơn.`); }
      } catch (e) { toast('Chưa đọc được ảnh, Sếp nhập tay giúp Sen.', 'error'); }
      btn.disabled = false; btn.textContent = '📷';
    });
    picker.click();
  }));
  recalcMeter();
  $('#meter-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const writes = [];
    try {
      for (const room of occupied) {
        const id = invoiceIdFor(room.id, period);
        if (state.invoices.some((i) => i.id === id)) continue;
        const contract = activeContractForRoom(room.id);
        const old = previousReadings(contract, period);
        const calc = calculateInvoice(contract, state.settings, {
          ...old, electricNew: Number(data[`e_${room.id}`]), waterNew: Number(data[`w_${room.id}`]),
          garbageFee: parseMoney(data[`c_${room.id}`]), wifiFee: parseMoney(data[`wf_${room.id}`]),
          serviceFee: parseMoney(data[`o_${room.id}`]), otherFee: 0, note: data[`n_${room.id}`] || '',
        });
        writes.push({ collection: 'invoices', id, data: {
          roomId: room.id, contractId: contract.id, period, representativeName: contract.representativeName || '',
          ...calc, paidAmount: 0, status: 'unpaid', dueDay: 5,
          createdBy: state.profile.id, updatedBy: state.profile.id, createdAt: new Date().toISOString(),
        } });
      }
    } catch (error) { return toast(error.message, 'error'); }
    if (!writes.length) return toast('Tất cả phòng đã có hóa đơn tháng này.', 'error');
    await applyWrites(writes);
    closeModal(); render(); toast(`Đã tạo ${writes.length} hóa đơn ${periodLabel(period)}.`);
  });
}
function invoiceDetailModal(invoice, isAdmin) {
  openModal(`<h2>Hóa đơn phòng ${esc(roomById(invoice.roomId)?.code || '')} · ${periodLabel(invoice.period)}</h2>
  ${invoiceDetailHtml(invoice, isAdmin)}
  <div class="modal-actions">${isAdmin && invoiceDebt(invoice) > 0 ? `<button class="btn primary" data-action="payment-add" data-id="${invoice.id}">Thu tiền</button>` : ''}
  <button class="btn ghost" data-action="invoice-print" data-id="${invoice.id}">In phiếu thu</button>
  <button class="btn ghost" data-action="close-modal">Đóng</button></div>`);
}
async function recalcInvoicePaid(invoiceId) {
  await loadData();
  const invoice = state.invoices.find((i) => i.id === invoiceId);
  if (!invoice) return;
  const paid = invoicePayments(invoiceId).reduce((s, x) => s + Number(x.amount || 0), 0);
  await applyWrites([{ collection: 'invoices', id: invoiceId, data: {
    paidAmount: paid, status: invoiceStatus(invoice.total, paid), updatedBy: state.profile.id,
  } }]);
}
function paymentForm(invoice, payment = null) {
  const debt = invoiceDebt(invoice);
  openModal(`<h2>${payment ? 'Sửa giao dịch thu tiền' : 'Thu tiền'} phòng ${esc(roomById(invoice.roomId)?.code || '')}</h2>
  <p class="muted">Hóa đơn ${periodLabel(invoice.period)} · Tổng ${money(invoice.total)} · Còn nợ <b>${money(debt)}</b></p>
  <div id="payment-qr" style="display:${(payment?.method || 'transfer') === 'transfer' ? 'block' : 'none'}">${qrHtml(invoice, payment ? payment.amount : debt)}</div>
  <form id="payment-form"><div class="form-grid">
    ${selectField('Hình thức', 'method', [['cash', 'Tiền mặt'], ['transfer', 'Chuyển khoản']], payment?.method || 'transfer')}
    ${field('Số tiền thu', 'amount', payment?.amount ?? debt, 'required min="1" data-money="1"')}
    ${field('Ngày thu', 'paidAt', payment?.paidAt || todayIso(), 'required', 'date')}
    ${field('Ghi chú', 'note', payment?.note || '')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu thu tiền</button></div></form>`);
  $('#payment-form').method.addEventListener('change', (e) => {
    $('#payment-qr').style.display = e.target.value === 'transfer' ? 'block' : 'none';
  });
  $('#payment-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const amount = parseMoney(data.amount);
    const maxAllowed = debt + (payment ? Number(payment.amount) : 0);
    if (!(amount > 0) || amount > maxAllowed) return toast(`Số tiền phải từ 1 đến ${money(maxAllowed)}.`, 'error');
    const id = payment?.id || uid();
    await applyWrites([{ collection: 'payments', id, data: {
      invoiceId: invoice.id, roomId: invoice.roomId, contractId: invoice.contractId, period: invoice.period,
      amount, method: data.method, paidAt: data.paidAt, note: data.note.trim(),
      createdBy: payment?.createdBy || state.profile.id, updatedBy: state.profile.id,
      createdAt: payment?.createdAt || new Date().toISOString(),
    } }]);
    await recalcInvoicePaid(invoice.id);
    closeModal(); render(); toast('Đã ghi nhận thu tiền.');
  });
}
function invoiceEditForm(invoice) {
  const contract = state.contracts.find((c) => c.id === invoice.contractId) || {};
  openModal(`<h2>Sửa hóa đơn phòng ${esc(roomById(invoice.roomId)?.code || '')} · ${periodLabel(invoice.period)}</h2>
  <p class="muted">Đã thu ${money(invoice.paidAmount)}. Tổng mới không được nhỏ hơn số đã thu.</p>
  <form id="invoice-edit-form"><div class="form-grid">
    ${field('Chỉ số điện cũ', 'electricOld', invoice.electricOld, 'required min="0" step="1"', 'number')}
    ${field('Chỉ số điện mới', 'electricNew', invoice.electricNew, 'required min="0" step="1"', 'number')}
    ${field('Chỉ số nước cũ', 'waterOld', invoice.waterOld, 'required min="0" step="1"', 'number')}
    ${field('Chỉ số nước mới', 'waterNew', invoice.waterNew, 'required min="0" step="1"', 'number')}
    ${field('Phí vệ sinh', 'garbageFee', invoice.garbageFee || 0, 'required', 'number')}
    ${field('Phí wifi', 'wifiFee', invoice.wifiFee || 0, 'required', 'number')}
    ${field('Phí dịch vụ', 'serviceFee', invoice.serviceFee || 0, 'required', 'number')}
    <div class="field full"><label>Ghi chú</label><input class="input" name="note" value="${esc(invoice.note || '')}"></div>
  </div><div class="modal-actions">
    ${Number(invoice.paidAmount || 0) === 0 ? `<button type="button" class="btn danger" data-action="invoice-delete" data-id="${invoice.id}">Xóa hóa đơn</button>` : ''}
    <button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
    <button class="btn primary" type="submit">Lưu hóa đơn</button></div></form>`);
  $('#invoice-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const calc = calculateInvoice({ ...contract, rent: invoice.rent, electricPrice: invoice.electricPrice,
        waterPrice: invoice.waterPrice, monthlyServiceFee: invoice.serviceFee },
        {},
        { electricOld: Number(data.electricOld), electricNew: Number(data.electricNew),
          waterOld: Number(data.waterOld), waterNew: Number(data.waterNew),
          garbageFee: parseMoney(data.garbageFee), wifiFee: parseMoney(data.wifiFee),
          serviceFee: parseMoney(data.serviceFee), otherFee: invoice.otherFee || 0, note: data.note });
      if (calc.total < Number(invoice.paidAmount || 0)) throw new Error('Tổng mới nhỏ hơn số đã thu. Hãy sửa giao dịch thu tiền trước.');
      await applyWrites([{ collection: 'invoices', id: invoice.id, data: {
        ...calc, status: invoiceStatus(calc.total, invoice.paidAmount), updatedBy: state.profile.id,
      } }]);
      closeModal(); render(); toast('Đã sửa hóa đơn.');
    } catch (error) { toast(error.message, 'error'); }
  });
}
function printHtml(title, body) {
  let root = $('#print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.append(root); }
  root.innerHTML = `<div class="print-page"><h1>${esc(state.settings.houseName || 'KOMATI Rent')}</h1>
    <p>${esc(state.settings.address || '')}</p><h2>${esc(title)}</h2>${body}
    <div class="print-sign"><span>Người nộp<br><br><br>___________</span><span>Người thu<br><br><br>___________</span></div></div>`;
  window.print();
}
function k80ReceiptHtml(invoice, s, roomCode) {
  const line = (label, value) => `<div class="k80-row"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
  const fee = (label, value) => Number(value || 0) > 0 ? line(label, money(value)) : '';
  const qrUrl = s.printQr === false ? '' : vietQrUrl(s, invoiceDebt(invoice), `${roomCode || ''} ${periodLabel(invoice.period)}`);
  return `<div class="print-k80 font-${esc(s.printFontSize || 'medium')}">
    <div class="k80-center k80-house">${esc(s.houseName || 'KOMATI Rent')}</div>
    ${s.phone ? `<div class="k80-center">SĐT: ${esc(s.phone)}</div>` : ''}
    <div class="k80-center k80-title">${esc(s.printTitle || 'PHIẾU THU TIỀN PHÒNG')}</div>
    <div class="k80-sep"></div>
    ${line('Phòng', roomCode || '')}
    ${line('Tháng', periodLabel(invoice.period).replace('tháng ', ''))}
    ${invoice.representativeName ? line('Người thuê', invoice.representativeName) : ''}
    <div class="k80-sep"></div>
    ${line('Tiền phòng', money(invoice.rent))}
    ${line(`Điện ${invoice.electricOld}→${invoice.electricNew}`, money(invoice.electricAmount))}
    ${line(`Nước ${invoice.waterOld}→${invoice.waterNew}`, money(invoice.waterAmount))}
    ${fee('Phí vệ sinh', invoice.garbageFee)}${fee('Phí wifi', invoice.wifiFee)}
    ${fee('Phí dịch vụ', invoice.serviceFee)}${fee('Chi phí khác', invoice.otherFee)}
    <div class="k80-sep"></div>
    ${line('TỔNG TIỀN', money(invoice.total))}
    ${line('Đã thu', money(invoice.paidAmount))}
    ${line('Còn nợ', money(invoiceDebt(invoice)))}
    ${qrUrl && invoiceDebt(invoice) > 0 ? `<div class="k80-center"><img class="k80-qr" src="${esc(qrUrl)}" alt="VietQR"><div>${esc(s.bankName || '')} · ${esc(s.bankAccount || '')}</div></div>` : ''}
    ${s.printFooter ? `<div class="k80-center k80-footer">${esc(s.printFooter)}</div>` : ''}
  </div>`;
}
function printInvoice(invoice) {
  let root = $('#print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.append(root); }
  root.innerHTML = k80ReceiptHtml(invoice, state.settings, roomById(invoice.roomId)?.code || '');
  window.print();
}
function previewK80() {
  const form = $('#settings-form');
  const get = (name) => form?.querySelector(`[name="${name}"]`);
  const s = { ...state.settings,
    printTitle: get('printTitle')?.value || 'PHIẾU THU TIỀN PHÒNG',
    printFooter: get('printFooter')?.value || '',
    printFontSize: get('printFontSize')?.value || 'medium',
    printQr: Boolean(get('printQr')?.checked),
    bankName: get('bankName')?.value || state.settings.bankName || '',
    bankAccount: (get('bankAccount')?.value || state.settings.bankAccount || '').replace(/\s/g, ''),
    accountHolder: get('accountHolder')?.value || state.settings.accountHolder || '',
    houseName: get('houseName')?.value || state.settings.houseName || 'KOMATI Rent',
    phone: get('phone')?.value || state.settings.phone || '',
  };
  s.bankBin = bankBinFor(s.bankName);
  const sample = { period: currentPeriod(), representativeName: 'Nguyễn Văn Mẫu', rent: 2500000,
    electricOld: 1200, electricNew: 1300, electricAmount: 350000,
    waterOld: 80, waterNew: 90, waterAmount: 150000,
    garbageFee: 10000, wifiFee: 20000, serviceFee: Number(s.defaultServiceFee ?? 100000), otherFee: 0,
    total: 3030000 + Number(s.defaultServiceFee ?? 100000), paidAmount: 0 };
  openModal(`<h2>Mẫu phiếu thu K80</h2><p class="muted small">Dữ liệu mẫu — tùy chọn đang chỉnh được áp dụng ngay, chưa cần lưu.</p>
    <div class="k80-preview">${k80ReceiptHtml(sample, s, 'P101')}</div>
    <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Đóng</button></div>`);
}
function reportRows() {
  return state.invoices.filter((i) => i.period === state.period).map((i) => ({
    'Phòng': roomById(i.roomId)?.code || i.roomId, 'Kỳ': i.period, 'Người đại diện': i.representativeName || '',
    'Tiền phòng': i.rent, 'Điện (kWh)': i.electricUsed, 'Tiền điện': i.electricAmount,
    'Nước (m³)': i.waterUsed, 'Tiền nước': i.waterAmount, 'Dịch vụ': i.serviceFee,
    'Vệ sinh': i.garbageFee || 0, 'Wifi': i.wifiFee || 0, 'Khác': i.otherFee || 0,
    'Tổng': i.total, 'Đã thu': i.paidAmount, 'Còn nợ': invoiceDebt(i), 'Trạng thái': invoiceStatusLabel(i.status),
  }));
}
function exportExcel() {
  const rows = reportRows();
  if (!rows.length) return toast('Chưa có hóa đơn trong kỳ để xuất.', 'error');
  const heads = Object.keys(rows[0]);
  const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>
    <h2>Báo cáo hóa đơn ${periodLabel(state.period)} — ${esc(state.settings.houseName || 'KOMATI Rent')}</h2>
    <table border="1"><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
    ${rows.map((r) => `<tr>${heads.map((h) => `<td>${esc(r[h])}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel' }));
  a.download = `komati-rent-hoa-don-${state.period}.xls`; a.click();
  URL.revokeObjectURL(a.href);
}
function exportPdf() {
  const rows = reportRows();
  if (!rows.length) return toast('Chưa có hóa đơn trong kỳ để xuất.', 'error');
  const heads = Object.keys(rows[0]);
  printHtml(`Báo cáo hóa đơn & doanh thu ${periodLabel(state.period)}`,
    `<table class="report-table"><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
     <tbody>${rows.map((r) => `<tr>${heads.map((h) => `<td>${esc(typeof r[h] === 'number' ? money(r[h]) : r[h])}</td>`).join('')}</tr>`).join('')}</tbody></table>
     <p><b>Tổng hóa đơn: ${money(rows.reduce((s, r) => s + Number(r['Tổng'] || 0), 0))} · Đã thu: ${money(rows.reduce((s, r) => s + Number(r['Đã thu'] || 0), 0))} · Còn nợ: ${money(rows.reduce((s, r) => s + Number(r['Còn nợ'] || 0), 0))}</b></p>`);
}

/* ---------------- Phase 3: Báo hỏng ---------------- */
function ticketCard(t, isAdmin) {
  return `<article class="card"><div class="section-head"><h2>${esc(roomById(t.roomId)?.code || '')} · ${esc(t.title || 'Báo hỏng')}</h2>
    <span class="badge ${t.status === 'done' ? '' : t.status === 'in_progress' ? 'blue' : 'amber'}">${ticketStatusLabel(t.status)}</span></div>
    <p>${esc(t.description || '')}</p>
    <div class="muted small">${esc(t.reporterName || '')} · ${dateText(String(t.createdAt || '').slice(0, 10))}${t.repairCost ? ` · Chi phí sửa ${money(t.repairCost)}` : ''}</div>
    ${t.imageUrl ? `<img class="ticket-img" src="${esc(t.imageUrl)}" alt="Ảnh báo hỏng">` : ''}
    ${t.adminNote ? `<div class="alert info">${esc(t.adminNote)}</div>` : ''}
    ${isAdmin ? `<button class="btn primary" data-action="ticket-update" data-id="${t.id}">Cập nhật xử lý</button>` : ''}
  </article>`;
}
function adminMaintenance() {
  const list = [...state.maintenanceTickets].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return list.length ? `<section class="rooms">${list.map((t) => ticketCard(t, true)).join('')}</section>`
    : '<div class="empty">Chưa có phiếu báo hỏng nào.</div>';
}
async function compressImage(file, maxBytes = 800 * 1024) {
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const quality = Math.max(0.35, 0.85 - attempt * 0.08);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size < maxBytes) return blob;
    scale *= 0.75;
  }
  throw new Error('Không nén được ảnh xuống dưới 800KB. Vui lòng chọn ảnh khác.');
}
function ticketForm() {
  openModal(`<h2>Báo hỏng phòng ${esc(state.rooms[0]?.code || '')}</h2>
  <form id="ticket-form"><div class="form-grid">
    ${field('Tiêu đề', 'title', '', 'required maxlength="120" placeholder="VD: Vòi nước bị rò"')}
    ${selectField('Loại sự cố', 'category', [['electric', 'Điện'], ['water', 'Nước'], ['furniture', 'Nội thất'], ['other', 'Khác']], 'other')}
    <div class="field full"><label>Mô tả</label><textarea class="input" name="description" required maxlength="2000" rows="4"></textarea></div>
    <div class="field full"><label>Ảnh minh họa (tự nén dưới 800KB trước khi tải lên)</label>
    <input class="input" name="photo" type="file" accept="image/*"></div>
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Gửi báo hỏng</button></div></form>`);
  $('#ticket-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true; button.textContent = 'Đang gửi…';
    try {
      let imageUrl = ''; let imagePath = ''; let imageSize = 0;
      const file = form.photo.files?.[0];
      if (file) {
        const blob = await compressImage(file);
        imageSize = blob.size;
        imagePath = `maintenance/${state.profile.roomId}/${state.profile.id}/${Date.now()}.jpg`;
        const ref = state.fb.ref(state.fb.storage, imagePath);
        await state.fb.uploadBytes(ref, blob, { contentType: 'image/jpeg' });
        imageUrl = await state.fb.getDownloadURL(ref);
      }
      await applyWrites([{ collection: 'maintenanceTickets', id: uid(), data: {
        roomId: state.profile.roomId, contractId: state.profile.contractId || null,
        createdBy: state.profile.id, reporterName: state.profile.displayName || state.profile.username || '',
        title: data.title.trim(), category: data.category, description: data.description.trim(),
        imageUrl, imagePath, imageSize, status: 'pending', repairCost: 0, adminNote: '',
        createdAt: new Date().toISOString(),
      } }]);
      closeModal(); render(); toast('Đã gửi báo hỏng. Chủ trọ sẽ tiếp nhận sớm.');
    } catch (error) {
      button.disabled = false; button.textContent = 'Gửi báo hỏng';
      toast(error.message || 'Chưa gửi được báo hỏng.', 'error');
    }
  });
}
function ticketUpdateForm(ticket) {
  openModal(`<h2>Xử lý báo hỏng phòng ${esc(roomById(ticket.roomId)?.code || '')}</h2>
  <p><b>${esc(ticket.title || '')}</b> — ${esc(ticket.description || '')}</p>
  ${ticket.imageUrl ? `<img class="ticket-img" src="${esc(ticket.imageUrl)}" alt="Ảnh báo hỏng">` : ''}
  <form id="ticket-update-form"><div class="form-grid">
    ${selectField('Trạng thái', 'status', [['pending', 'Chờ tiếp nhận'], ['in_progress', 'Đang sửa'], ['done', 'Hoàn thành']], ticket.status)}
    ${field('Chi phí sửa chữa', 'repairCost', ticket.repairCost || 0, 'required min="0"', 'number')}
    <div class="field full"><label>Ghi chú cho người thuê</label><textarea class="input" name="adminNote" rows="3">${esc(ticket.adminNote || '')}</textarea></div>
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu xử lý</button></div></form>`);
  $('#ticket-update-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    await applyWrites([{ collection: 'maintenanceTickets', id: ticket.id, data: {
      status: data.status, repairCost: parseMoney(data.repairCost), adminNote: data.adminNote.trim(),
      updatedBy: state.profile.id,
    } }]);
    closeModal(); render(); toast('Đã cập nhật phiếu báo hỏng.');
  });
}

/* ---------------- Hợp đồng: xem / in / tải Word ---------------- */
function contractLines(contract = null) {
  const room = contract ? roomById(contract.roomId) : null;
  const members = contract ? state.occupants.filter((o) => o.contractId === contract.id && o.status === 'active') : [];
  const rep = members.find((o) => o.isRepresentative);
  const v = (x, fallback = '………………………………') => (x === 0 || x ? String(x) : fallback);
  const dv = (x) => (x ? dateText(x) : '………………………………');
  const now = new Date();
  const addrParts = String(state.settings.address || '').split(',').map((s) => s.trim()).filter(Boolean);
  const cityPart = addrParts.find((s) => /^(thành phố|tỉnh|tp\.?)/i.test(s)) || addrParts[addrParts.length - 1] || '';
  const cityRaw = cityPart.replace(/^(thành phố|tỉnh|tp\.?)/i, '').trim();
  const city = /[A-Za-zÀ-ỹ]/.test(cityRaw) ? cityRaw.replace(/[.,\s]+$/, '') : '………………';
  return [
    'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM', 'Độc lập - Tự do - Hạnh phúc', '',
    'HỢP ĐỒNG CHO THUÊ PHÒNG TRỌ', '',
    'BÊN CHO THUÊ (gọi là bên A):',
    `Ông/bà: ${v(contract?.ownerName || state.ownerInfo?.fullName)} — Sinh ngày: ${dv(contract?.ownerDateOfBirth || state.ownerInfo?.dateOfBirth)}`,
    `Số CCCD: ${v(contract?.ownerCccd || state.ownerInfo?.cccd)}. Cấp ngày: ${dv(contract?.ownerCccdIssueDate || state.ownerInfo?.cccdIssueDate)} tại Cục cảnh sát QLHC về TTXH`,
    `Địa chỉ thường trú: ${v(contract?.ownerAddress || state.ownerInfo?.address)}`,
    `Điện thoại liên hệ: ${v(contract?.ownerPhone || state.ownerInfo?.phone)}`, '',
    'BÊN THUÊ (sau đây gọi là bên B):',
    `Ông/bà: ${v(contract?.representativeName)} — Sinh ngày: ${dv(contract?.representativeDateOfBirth)}`,
    `Số CCCD: ${v(contract?.representativeCccd || rep?.cccdFull || rep?.cccdMasked)}. Cấp ngày: ${dv(contract?.representativeCccdIssueDate)} tại Cục cảnh sát QLHC về TTXH`,
    `Địa chỉ thường trú: ${v(contract?.representativeAddress)}`,
    `Điện thoại: ${v(contract?.representativePhone)}`, '',
    'Sau khi thỏa thuận, hai bên thống nhất như sau:',
    `ĐIỀU 1: Bên A đồng ý cho bên B thuê phòng số ${v(roomNum(room?.code || contract?.roomCode || ''))} tại căn nhà số ${v(state.settings.address)} với thời hạn là 12 tháng, kể từ ngày ${dv(contract?.startDate)} chưa bao gồm chi phí điện nước và các dịch vụ khác.`,
    `ĐIỀU 2: Giá tiền thuê là ${contract?.rent ? `${money(contract.rent)}` : '………………………………'}/tháng. Bên thuê đặt tiền thế chân 1 tháng, tiền thế chân sẽ được trả lại đầy đủ cho bên B khi hết hợp đồng thuê và đã thanh toán tất cả các chi phí cho bên A.`,
    'Tiền phòng và các chi phí khác bên B sẽ thanh toán cho bên A từ ngày 1 – 3 dương lịch đầu tháng. Nếu bên B ngừng hợp đồng trước thời hạn thì phải chịu mất tiền thế chân. Bên B tuân thủ các nội quy chung trong khu trọ, nếu bên B vi phạm một trong những nội quy chung mà bên A đã đề ra cho khu trọ, Bên A có quyền ngừng hợp đồng và yêu cầu bên B rời đi mà không cần hoàn trả tiền thế chân.',
    'ĐIỀU 3: TRÁCH NHIỆM BÊN A',
    'Bàn giao phòng và trang thiết bị trong phòng cho bên B đúng ngày thỏa thuận. Hướng dẫn cho bên B chấp hành đúng các quy định của địa phương, hỗ trợ thủ tục đăng ký tạm trú cho bên B. Đảm bảo nhà cho thuê không có tranh chấp, khiếu kiện.',
    'ĐIỀU 4: TRÁCH NHIỆM BÊN B',
    'Thanh toán tiền thuê phòng hàng tháng theo đúng hợp đồng. Chỉ sử dụng phòng trọ vào mục đích ở, không được tự ý cải tạo mà chưa có sự đồng ý của bên A. Đảm bảo các thiết bị và sửa chữa các hư hỏng trong phòng trong quá trình sử dụng.',
    'ĐIỀU 5: ĐIỀU KHOẢN CHUNG',
    'Bên A và bên B thực hiện đúng các điều khoản trong hợp đồng.',
    'Hợp đồng được lập thành 02 bản có giá trị ngang nhau, mỗi bên giữ 01 bản.', '',
    `${city}, ngày ${now.getDate()} tháng ${now.getMonth() + 1} năm ${now.getFullYear()}`, '',
    'ĐẠI DIỆN BÊN A          ĐẠI DIỆN BÊN B',
  ];
}
function contractBodyLines(contract) {
  return contractLines(contract).filter((line) =>
    !line.startsWith('ĐẠI DIỆN') && !/, ngày \d+ tháng \d+ năm \d+$/.test(line));
}
function contractDateLine(contract) {
  return contractLines(contract).find((line) => /, ngày \d+ tháng \d+ năm \d+$/.test(line)) || '';
}
function contractFooterHtml(contract) {
  const col = (label, sig, name) => `<div class="contract-sign-col"><b>${label}</b>
    <div class="contract-sign-img">${sig ? `<img src="${sig}" alt="Chữ ký ${label}">` : ''}</div>
    <b>${esc(name || '')}</b></div>`;
  return `<div class="contract-footer">
    <div class="contract-date-row"><span></span><span class="contract-date-text">${esc(contractDateLine(contract))}</span></div>
    <div class="contract-sign-grid">
      ${col('ĐẠI DIỆN BÊN A', contract?.signatureA, contract?.ownerName || state.ownerInfo?.fullName || '')}
      ${col('ĐẠI DIỆN BÊN B', contract?.signatureB, contract?.representativeName || '')}
    </div></div>`;
}
function contractPrintLine(line) {
  return `<p>${esc(line) || '&nbsp;'}</p>`;
}
function signatureBlockHtml(contract) { return contractFooterHtml(contract); }
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(files) {
  const enc = new TextEncoder(); const chunks = []; const central = []; let offset = 0;
  for (const [name, text] of files) {
    const nameBytes = enc.encode(name); const data = text instanceof Uint8Array ? text : enc.encode(text); const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true); head.setUint16(8, 0, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(head.buffer), nameBytes, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true); cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)],
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
function downloadContractDocx(contract = null) {
  const xmlEsc = (s) => esc(s);
  const paras = contractBodyLines(contract).map((line, i) => {
    const bold = i < 4 || line.startsWith('ĐIỀU') || line.startsWith('BÊN');
    const center = i < 4;
    return `<w:p>${center ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : ''}<w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r></w:p>`;
  }).join('');
  const sigs = [['signatureA', 'rId10', contract?.ownerName || state.ownerInfo?.fullName || ''],
    ['signatureB', 'rId11', contract?.representativeName || '']].filter(([k]) => contract?.[k]);
  const imgRun = (rid) => `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="2286000" cy="1143000"/><wp:docPr id="${rid}" name="${rid}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="${rid}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="2286000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const centerP = (inner) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${inner}</w:p>`;
  const boldRun = (text) => `<w:r><w:rPr><w:b/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
  const cell = (label, key, rid, name) => `<w:tc><w:tcPr><w:tcW w:w="4675" w:type="dxa"/></w:tcPr>`
    + centerP(boldRun(label))
    + centerP(contract?.[key] ? imgRun(rid) : boldRun(''))
    + centerP(boldRun(name)) + '</w:tc>';
  const sigXml = `<w:p><w:pPr><w:ind w:left="4675"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:i/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">${xmlEsc(contractDateLine(contract))}</w:t></w:r></w:p>`
    + '<w:tbl><w:tblPr><w:tblW w:w="9350" w:type="dxa"/><w:tblBorders>'
    + ['top','left','bottom','right','insideH','insideV'].map((b) => `<w:${b} w:val="nil"/>`).join('')
    + '</w:tblBorders></w:tblPr><w:tr>'
    + cell('ĐẠI DIỆN BÊN A', 'signatureA', 'rId10', contract?.ownerName || state.ownerInfo?.fullName || '')
    + cell('ĐẠI DIỆN BÊN B', 'signatureB', 'rId11', contract?.representativeName || '')
    + '</w:tr></w:tbl>';
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}${sigXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:bottom="1134" w:left="1417" w:right="1417"/></w:sectPr></w:body></w:document>`],
  ];
  if (sigs.length) {
    files.push(['word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sigs.map(([, rid]) => `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${rid}.png"/>`).join('')}</Relationships>`]);
    sigs.forEach(([key, rid]) => {
      const b64 = String(contract[key]).split(',')[1] || '';
      files.push([`word/media/${rid}.png`, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);
    });
  }
  const blob = zipStore(files);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = contract ? `hop-dong-phong-${roomById(contract.roomId)?.code || contract.id}.docx` : 'hop-dong-thue-tro-mau.docx';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function contractViewModal(contract) {
  openModal(`<h2>Hợp đồng phòng ${esc(roomById(contract.roomId)?.code || '')}</h2>
  <div class="contract-paper">${contractBodyLines(contract).map((line, i) =>
    `<p class="${i < 4 ? 'center' : ''} ${i === 3 ? 'contract-title' : ''}">${esc(line) || '&nbsp;'}</p>`).join('')}${contractFooterHtml(contract)}</div>
  <div class="modal-actions">
    <button class="btn soft" data-action="contract-print" data-id="${contract.id}">In</button>
    <button class="btn primary" data-action="contract-download" data-id="${contract.id}">Tải về (.docx)</button>
    <button class="btn ghost" data-action="close-modal">Đóng</button></div>`, true);
}

/* ---------------- Forms ---------------- */
function roomForm(room = {}) {
  openModal(`<h2>${room.id ? 'Sửa phòng' : 'Thêm phòng'}</h2><p class="muted">Phòng đang có hợp đồng không đổi trạng thái tại đây; hãy thanh lý hợp đồng trước.</p>
  <form id="room-form"><div class="form-grid">
    ${field('Mã phòng', 'code', room.code || '', 'required placeholder="101"')}
    ${field('Tầng', 'floor', room.floor || '', 'min="0" step="1"', 'number')}
    ${field('Diện tích (m²)', 'area', room.area ?? '', 'min="0" step="1"', 'number')}
    ${field('Số người tối đa', 'maxOccupants', room.maxOccupants ?? '', 'required min="1" step="1" placeholder="Nhập số người"', 'number')}
    ${field('Giá thuê/tháng', 'baseRent', room.baseRent ?? 0, 'required min="0"', 'number')}
    ${room.id && activeContractForRoom(room.id)
      ? selectField('Trạng thái (khóa khi đang có hợp đồng)', 'status', [['occupied', 'Đang thuê']], 'occupied')
      : selectField('Trạng thái', 'status', [['vacant', 'Trống'], ['maintenance', 'Đang bảo trì']], room.status === 'maintenance' ? 'maintenance' : 'vacant')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu phòng</button></div></form>`);
  $('#room-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (!Number.isInteger(Number(data.maxOccupants)) || Number(data.maxOccupants) < 1) {
      return toast('Số người tối đa phải là số nguyên từ 1 trở lên.', 'error');
    }
    const id = room.id || uid();
    const payload = {
      code: data.code.trim(), floor: data.floor.trim(), area: Number(data.area || 0),
      maxOccupants: Number(data.maxOccupants), baseRent: parseMoney(data.baseRent),
      status: data.status, currentContractId: room.currentContractId || null, updatedBy: state.profile.id,
      createdAt: room.createdAt || new Date().toISOString(),
    };
    if (state.rooms.some((r) => r.id !== id && r.code.toLowerCase() === payload.code.toLowerCase())) {
      return toast('Mã phòng đã tồn tại.', 'error');
    }
    await applyWrites([{ collection: 'rooms', id, data: payload }]);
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
    ${!contract && state.profile.role === 'admin' ? `<button class="btn danger" data-action="room-delete" data-id="${room.id}">Xóa phòng</button>` : ''}
    <button class="btn ghost" data-action="close-modal">Đóng</button>
  </div>`);
}

function occupantForm(occupant = {}, presetRoomId = '') {
  const occupiedRooms = state.rooms.filter((room) => room.status === 'occupied');
  if (!occupiedRooms.length) return toast('Chưa có phòng đang thuê để thêm người ở.', 'error');
  openModal(`<h2>${occupant.id ? 'Sửa người ở' : 'Thêm người ở'}</h2>
  <p class="muted">Danh sách ngoài hiện dạng che ******1234; ô này hiện số đã lưu để sửa khi nhập sai.</p>
  <form id="occupant-form"><div class="form-grid">
    ${selectField('Phòng', 'roomId', occupiedRooms.map((r) => [r.id, r.code]), occupant.roomId || presetRoomId)}
    ${field('Họ tên', 'fullName', occupant.fullName || '', 'required')}
    ${field('Số điện thoại', 'phone', occupant.phone || '', 'inputmode="tel"')}
    ${field('Số CCCD', 'cccd', occupant.cccdFull || occupant.cccdMasked || '', 'inputmode="numeric" maxlength="12" placeholder="Số CCCD"')}
    ${field('Ngày vào ở', 'moveInDate', occupant.moveInDate || todayIso(), 'required', 'date')}
    ${selectField('Vai trò', 'isRepresentative', [['false', 'Người ở'], ['true', 'Người đại diện']], String(Boolean(occupant.isRepresentative)))}
  </div>
  ${occupant.id ? (() => { const acc = state.users.find((u) => u.role === 'tenant' && u.roomId === occupant.roomId);
    return acc && state.profile.role === 'admin' ? `<div class="danger-zone">
    <button type="button" class="btn ${acc.status === 'locked' ? 'soft' : 'warn'}" data-action="account-toggle" data-id="${acc.id}">${acc.status === 'locked' ? 'Mở khóa' : 'Tạm khóa'}</button>
    <button type="button" class="btn ghost" data-action="account-reset" data-id="${acc.id}">Đặt lại MK</button>
    <button type="button" class="btn danger" data-action="account-delete" data-id="${acc.id}">Xóa TK</button></div>` : ''; })() : ''}
  <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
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
      cccdMasked: data.cccd && !data.cccd.includes('*') ? maskCccd(data.cccd) : (occupant.cccdMasked || maskCccd(data.cccd)),
      cccdFull: data.cccd && !data.cccd.includes('*') ? data.cccd.trim() : (occupant.cccdFull || ''),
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
    ${selectField('Phòng trống', 'roomId', vacant.map((r) => [r.id, r.code]), presetRoomId || vacant[0].id)}
    ${field('Họ tên người đại diện', 'representativeName', '', 'required')}
    ${field('Số điện thoại', 'representativePhone', '', 'required inputmode="tel"')}
    ${field('Số CCCD người đại diện', 'cccd', '', 'placeholder="Chỉ lưu dạng đã che"')}
    <div class="field full"><label>Thành viên ở chung</label><div id="member-rows"></div>
      <button type="button" class="btn soft" id="add-member">+ Thêm thành viên</button></div>
    ${field('Ngày bắt đầu', 'startDate', todayIso(), 'required', 'date')}
    ${field('Ngày kết thúc', 'endDate', addYearsIso(todayIso(), 1), 'required', 'date')}
    ${field('Giá phòng', 'rent', vacant.find((r) => r.id === presetRoomId)?.baseRent || vacant[0].baseRent || 0, 'required', 'number')}
    ${field('Tiền cọc', 'deposit', 0, 'required', 'number')}
    ${field('Đơn giá điện', 'electricPrice', s.defaultElectricPrice ?? 3500, 'required', 'number')}
    ${field('Đơn giá nước', 'waterPrice', s.defaultWaterPrice ?? 15000, 'required', 'number')}
    ${field('Phí vệ sinh', 'cleaningFee', s.garbageFee ?? 0, 'required', 'number')}
    ${field('Phí wifi', 'wifiFee', s.wifiFee ?? 0, 'required', 'number')}
    ${field('Chỉ số điện ban đầu', 'initialElectricReading', 0, 'required min="0" step="1"', 'number')}
    ${field('Chỉ số nước ban đầu', 'initialWaterReading', 0, 'required min="0" step="1"', 'number')}
    ${field('Chi phí khác', 'otherFee', 0, 'required', 'number')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Ký hợp đồng</button></div></form>`);
  $('#contract-form [name="roomId"]').addEventListener('change', (event) => {
    const selected = vacant.find((r) => r.id === event.target.value);
    if (selected) $('#contract-form [name="rent"]').value = formatMoneyInput(selected.baseRent || 0);
  });
  let endDateEdited = false;
  $('#contract-form [name="endDate"]').addEventListener('input', () => { endDateEdited = true; });
  $('#contract-form [name="startDate"]').addEventListener('change', (event) => {
    if (!endDateEdited && event.target.value) {
      $('#contract-form [name="endDate"]').value = addYearsIso(event.target.value, 1);
    }
  });
  let memberSeq = 0;
  $('#add-member').addEventListener('click', () => {
    memberSeq += 1;
    const start = $('#contract-form [name="startDate"]').value || todayIso();
    const row = document.createElement('div');
    row.className = 'member-row';
    row.innerHTML = `
      <input class="input" name="memberName_${memberSeq}" placeholder="Họ và tên" required>
      <input class="input" name="memberPhone_${memberSeq}" placeholder="Số điện thoại" inputmode="tel">
      <input class="input" name="memberCccd_${memberSeq}" placeholder="Số CCCD (lưu dạng đã che)">
      <input class="input" name="memberMoveIn_${memberSeq}" type="date" value="${start}" required>
      <button type="button" class="btn danger member-remove" aria-label="Xóa thành viên">×</button>`;
    row.querySelector('.member-remove').addEventListener('click', () => row.remove());
    $('#member-rows').append(row);
    row.querySelector('input')?.focus();
  });
  $('#contract-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.endDate <= data.startDate) return toast('Ngày kết thúc phải sau ngày bắt đầu.', 'error');
    const members = Object.keys(data).filter((k) => k.startsWith('memberName_')).map((k) => {
      const seq = k.split('_')[1];
      return { fullName: String(data[k] || '').trim(), phone: String(data[`memberPhone_${seq}`] || '').trim(),
        cccd: data[`memberCccd_${seq}`] || '', moveInDate: data[`memberMoveIn_${seq}`] || data.startDate };
    }).filter((m) => m.fullName);
    const maxPeople = Number(roomById(data.roomId)?.maxOccupants || 99);
    if (1 + members.length > maxPeople) return toast(`Phòng chỉ ở tối đa ${maxPeople} người.`, 'error');
    const contractId = uid(); const occupantId = uid(); const now = new Date().toISOString();
    const contract = {
      roomId: data.roomId, representativeName: data.representativeName.trim(),
      representativePhone: data.representativePhone.trim(), startDate: data.startDate, endDate: data.endDate,
      deposit: parseMoney(data.deposit), rent: parseMoney(data.rent), electricPrice: parseMoney(data.electricPrice),
      waterPrice: parseMoney(data.waterPrice), monthlyServiceFee: parseMoney(s.defaultServiceFee ?? 100000),
      cleaningFee: parseMoney(data.cleaningFee), wifiFee: parseMoney(data.wifiFee), otherFee: parseMoney(data.otherFee),
      initialElectricReading: Number(data.initialElectricReading), initialWaterReading: Number(data.initialWaterReading),
      status: 'active', createdAt: now, createdBy: state.profile.id, updatedBy: state.profile.id,
    };
    await applyWrites([
      { collection: 'contracts', id: contractId, data: contract },
      { collection: 'occupants', id: occupantId, data: {
        roomId: data.roomId, contractId, fullName: contract.representativeName, phone: contract.representativePhone,
        cccdMasked: maskCccd(data.cccd), moveInDate: data.startDate, moveOutDate: null,
        isRepresentative: true, status: 'active', createdAt: now,
      } },
      ...members.map((m) => ({ collection: 'occupants', id: uid(), data: {
        roomId: data.roomId, contractId, fullName: m.fullName, phone: m.phone,
        cccdMasked: maskCccd(m.cccd), moveInDate: m.moveInDate, moveOutDate: null,
        isRepresentative: false, status: 'active', createdAt: now,
      } })),
      { collection: 'rooms', id: data.roomId, data: { status: 'occupied', currentContractId: contractId } },
    ]);
    closeModal(); state.view = 'contracts'; render(); toast('Đã ký hợp đồng, phòng chuyển sang Đang thuê.');
  });
}

function contractLiquidateForm(contract) {
  const room = roomById(contract.roomId);
  openModal(`<h2>Thanh lý hợp đồng phòng ${esc(room?.code || '')}</h2>
  <p class="muted">Hệ thống tính điện/nước cuối kỳ từ chỉ số ban đầu của hợp đồng, cộng khấu trừ và đối trừ tiền cọc.</p>
  <form id="liquidate-form"><div class="form-grid">
    ${field('Chỉ số điện cuối kỳ', 'finalElectricReading', contract.initialElectricReading, `required min="${contract.initialElectricReading}" step="1"`, 'number')}
    ${field('Chỉ số nước cuối kỳ', 'finalWaterReading', contract.initialWaterReading, `required min="${contract.initialWaterReading}" step="1"`, 'number')}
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
      { collection: 'contracts', id: contract.id, data: { status: 'ended', endedAt: now, settlement, liquidationNote: data.note || '', updatedBy: state.profile.id } },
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
    closeModal(); state.view = 'contracts'; render();
    toast(settlement.refundAmount ? `Đã thanh lý. Hoàn cọc ${money(settlement.refundAmount)}.` : settlement.extraAmount ? `Đã thanh lý. Thu thêm ${money(settlement.extraAmount)}.` : 'Đã thanh lý hợp đồng.');
  });
}

function accountForm() {
  const occupied = state.rooms.filter((room) => room.status === 'occupied');
  openModal(`<h2>Cấp tài khoản</h2>
  <p class="muted">Mật khẩu dưới đây là mật khẩu tạm, bắt buộc đổi ở lần đăng nhập đầu tiên.</p>
  <form id="account-form"><div class="form-grid">
    ${selectField('Vai trò', 'role', [['tenant', 'Người thuê'], ['manager', 'Quản lý']])}
    ${selectField('Phòng (chỉ Người thuê)', 'roomId', occupied.map((r) => [r.id, r.code]))}
    ${field('Họ tên', 'displayName', '', 'required')}
    ${field('Tên đăng nhập', 'username', '', 'required pattern="[a-zA-Z0-9._-]+" placeholder="Ví dụ: 0901000001"')}
    ${field('Số điện thoại', 'phone', '', 'inputmode="tel"')}
    ${field('Mật khẩu tạm', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Cấp tài khoản</button></div></form>`);
  $('#account-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const contract = activeContractForRoom(data.roomId);
    try {
      await callFunction('createTenantAccount', {
        username: data.username.trim().toLowerCase(), password: data.password,
        displayName: data.displayName.trim(), phone: data.phone.trim(), role: data.role,
        roomId: data.role === 'manager' ? null : data.roomId,
        contractId: data.role === 'manager' ? null : (contract?.id || null),
      });
      closeModal(); render(); toast('Đã cấp tài khoản. Người dùng sẽ phải đổi mật khẩu ở lần đăng nhập đầu.');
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
document.addEventListener('focusin', (event) => {
  const el = event.target;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  if (['date', 'checkbox', 'radio', 'file', 'hidden'].includes(el.type)) return;
  setTimeout(() => {
    try { const len = el.value.length; el.setSelectionRange(len, len); } catch { /* number inputs */ }
  }, 0);
});
document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const { action, id, view, filter, room } = target.dataset;
  try {
    if (action === 'close-modal') closeModal();
    if (action === 'nav') { state.view = view; render(); }
    if (action === 'logout') {
      await state.fb.signOut(state.fb.auth);
    }
    if (action === 'room-filter') { state.roomFilter = filter; render(); }
    if (action === 'room-add') roomForm();
    if (action === 'room-delete') {
      const room = roomById(id);
      if (activeContractForRoom(id)) return toast('Phòng đang có hợp đồng, hãy thanh lý trước khi xóa.', 'error');
      confirmModal('Xóa phòng', `Xóa phòng ${room?.code || ''}? Hợp đồng/hóa đơn cũ liên quan vẫn giữ trong lịch sử.`, 'Xóa phòng', async () => {
        await applyWrites([{ collection: 'rooms', id, type: 'delete' }]);
        closeModal(); render(); toast('Đã xóa phòng.');
      });
    }
    if (action === 'room-edit') roomForm(roomById(id));
    if (action === 'room-detail') roomDetail(roomById(id));
    if (action === 'occupant-add') occupantForm({}, room || '');
    if (action === 'occupant-edit') occupantForm(state.occupants.find((o) => o.id === id));
    if (action === 'occupant-moveout') {
      const occupant = state.occupants.find((o) => o.id === id);
      confirmModal('Trả phòng?', `${occupant.fullName} sẽ trả phòng ${roomById(occupant.roomId)?.code || ''}. Lịch sử vẫn được lưu.`, 'Trả phòng', async () => {
        await applyWrites([{ collection: 'occupants', id, data: { status: 'moved_out', moveOutDate: todayIso() } }]);
        render(); toast('Đã ghi nhận chuyển đi.');
      });
    }
    if (action === 'contract-sign') memberAddForm(room || '');
    if (action === 'contract-template') downloadContractDocx(null);
    if (action === 'contract-view') contractViewModal(state.contracts.find((c) => c.id === id));
    if (action === 'contract-download') downloadContractDocx(state.contracts.find((c) => c.id === id));
    if (action === 'contract-print') {
      const contract = state.contracts.find((c) => c.id === id);
      printHtml(`Hợp đồng phòng ${roomById(contract.roomId)?.code || ''}`,
        contractBodyLines(contract).map((line) => contractPrintLine(line)).join('') + contractFooterHtml(contract));
    }
    if (action === 'contract-liquidate') contractLiquidateForm(state.contracts.find((c) => c.id === id));
    if (action === 'account-add') accountForm();
    if (action === 'member-add') memberAddForm();
    if (action === 'manager-add') managerAddForm();
    if (action === 'owner-info') ownerInfoForm();
    if (action === 'expense-edit') expenseForm();
    if (action === 'my-password') { openModal(`<h2>Đổi mật khẩu</h2>${PASSWORD_GUIDE}<form id="my-password-form"><div class="form-grid one">
      ${field('Mật khẩu cũ', 'currentPassword', '', 'required autocomplete="current-password"', 'password')}
      ${field('Mật khẩu mới', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      ${field('Nhập lại mật khẩu mới', 'confirm', '', 'required minlength="8" autocomplete="new-password"', 'password')}
      </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
      <button class="btn primary" type="submit">Đổi mật khẩu</button></div></form>`);
      $('#my-password-form').addEventListener('submit', (e) => changePassword(e, false)); }
    if (action === 'meter-entry') meterEntryForm();
    if (action === 'invoice-send') sendInvoicePush(id);
    if (action === 'enable-push') enablePush();
    if (action === 'member-notify') memberNotifyForm(state.users.find((u) => u.id === id));
    if (action === 'invoice-detail-tenant') invoiceDetailModal(state.invoices.find((i) => i.id === id), false);
    if (action === 'invoice-edit') invoiceEditForm(state.invoices.find((i) => i.id === id));
    if (action === 'invoice-delete') {
      const invoice = state.invoices.find((i) => i.id === id);
      confirmModal('Xóa hóa đơn?', `Xóa hóa đơn phòng ${roomById(invoice.roomId)?.code || ''} ${periodLabel(invoice.period)}. Chỉ xóa được khi chưa thu tiền.`, 'Xóa hóa đơn', async () => {
        await applyWrites([{ collection: 'invoices', id, type: 'delete' }]);
        closeModal(); render(); toast('Đã xóa hóa đơn.');
      });
    }
    if (action === 'invoice-print') printInvoice(state.invoices.find((i) => i.id === id));
    if (action === 'payment-add') paymentForm(state.invoices.find((i) => i.id === id));
    if (action === 'payment-edit') {
      const payment = state.payments.find((x) => x.id === id);
      paymentForm(state.invoices.find((i) => i.id === payment.invoiceId), payment);
    }
    if (action === 'payment-delete') {
      const payment = state.payments.find((x) => x.id === id);
      confirmModal('Xóa giao dịch thu tiền?', `Xóa khoản thu ${money(payment.amount)} ngày ${dateText(payment.paidAt)}. Công nợ hóa đơn sẽ tính lại.`, 'Xóa giao dịch', async () => {
        await applyWrites([{ collection: 'payments', id, type: 'delete' }]);
        await recalcInvoicePaid(payment.invoiceId);
        closeModal(); render(); toast('Đã xóa giao dịch thu tiền.');
      });
    }
    if (action === 'export-excel') exportExcel();
    if (action === 'export-pdf') exportPdf();
    if (action === 'ticket-add') ticketForm();
    if (action === 'ticket-update') ticketUpdateForm(state.maintenanceTickets.find((x) => x.id === id));
    if (action === 'wipe-all') {
      openModal(`<h2>Xóa toàn bộ dữ liệu</h2>
      <p class="muted"><b>Cảnh báo:</b> xóa sạch Phòng, Người ở, Hợp đồng, Hóa đơn, Thanh toán, Báo hỏng, ảnh, Hoạt động gần đây và toàn bộ tài khoản Quản lý/Người thuê. <b>Giữ lại</b> tài khoản Chủ trọ và cấu hình Cài đặt. Không thể hoàn tác.</p>
      <form id="wipe-form">${field('Nhập lại mật khẩu Chủ trọ để xác nhận', 'password', '', 'required autocomplete="current-password"', 'password')}
      <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
      <button class="btn danger" type="submit">Xóa toàn bộ dữ liệu</button></div></form>`);
      $('#wipe-form').addEventListener('submit', async (submitEvent) => {
        submitEvent.preventDefault();
        const pw = new FormData(submitEvent.currentTarget).get('password');
        try {
          const user = state.fb.auth.currentUser;
          const credential = state.fb.EmailAuthProvider.credential(user.email, pw);
          await state.fb.reauthenticateWithCredential(user, credential);
          const result = await callFunction('wipeAllData', {});
          closeModal(); state.view = 'dashboard'; render();
          toast(`Đã xóa toàn bộ dữ liệu: ${result.rooms || 0} phòng, ${result.accounts || 0} tài khoản.`);
        } catch (error) { toast(friendlyAuthError(error), 'error'); }
      });
    }
    if (action === 'account-toggle') {
      const user = state.users.find((item) => item.id === id);
      const next = user.status === 'locked' ? 'active' : 'locked';
      await callFunction('setTenantAccountStatus', { uid: id, status: next });
      render(); toast(next === 'locked' ? 'Đã khóa tài khoản.' : 'Đã mở khóa tài khoản.');
    }
    if (action === 'account-reset') {
      const user = state.users.find((item) => item.id === id);
      openModal(`<h2>Đặt lại mật khẩu</h2><p class="muted">Đặt mật khẩu tạm mới cho <b>${esc(user.displayName || user.username)}</b>. Người thuê sẽ phải đổi lại ở lần đăng nhập tiếp theo.</p>
      <form id="reset-form">${field('Mật khẩu tạm mới', 'password', '', 'required minlength="8" autocomplete="new-password"', 'password')}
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
  if (event.target.classList?.contains('money-input')) {
    const el = event.target;
    const digitsBefore = el.value.slice(0, el.selectionStart || 0).replace(/\D/g, '').length;
    el.value = formatMoneyInput(el.value);
    let pos = 0; let seen = 0;
    while (pos < el.value.length && seen < digitsBefore) { if (/\d/.test(el.value[pos])) seen += 1; pos += 1; }
    try { el.setSelectionRange(pos, pos); } catch {}
    return;
  }
  if (event.target.id === 'period-input' && event.target.value) { state.period = event.target.value; render(); return; }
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
    houseName: data.houseName.trim(), address: data.address.trim(), phone: (data.phone || '').trim(),
    defaultElectricPrice: parseMoney(data.defaultElectricPrice), defaultWaterPrice: parseMoney(data.defaultWaterPrice),
    defaultServiceFee: parseMoney(data.defaultServiceFee), garbageFee: parseMoney(data.garbageFee),
    wifiFee: parseMoney(data.wifiFee),
    bankBin: bankBinFor(data.bankName), bankName: data.bankName.trim(),
    bankAccount: data.bankAccount.replace(/\s/g, ''), accountHolder: data.accountHolder.trim().toUpperCase(),
    printTitle: (data.printTitle || 'PHIẾU THU TIỀN PHÒNG').trim(),
    printFooter: (data.printFooter || '').trim(), printFontSize: data.printFontSize || 'medium',
    printQr: Boolean(data.printQr), fcmVapidKey: (data.fcmVapidKey || '').trim(),
  } }]);
  await applyWrites([{ collection: 'privateSettings', id: 'owner', data: {
    taxRate: data.taxRate === '' ? null : Math.max(0, Number(data.taxRate)),
    depreciationRate: data.depreciationRate === '' ? null : Math.max(0, Number(data.depreciationRate)) } }]);
  render(); toast('Đã lưu cài đặt.');
});

/* ---------------- v15 ---------------- */
const roomNum = (code) => String(code || '').replace(/^P\.?\s*/i, '');
function adminDashboardV15() {
  const total = state.rooms.length;
  const occupied = state.rooms.filter((r) => r.status === 'occupied').length;
  const vacantRooms = state.rooms.filter((r) => r.status === 'vacant');
  const occupancy = total ? Math.round((occupied / total) * 100) : 0;
  const occupants = state.occupants.filter((o) => o.status === 'active').length;
  const expiring = expiringContracts(state.contracts, 30);
  const openTickets = state.maintenanceTickets.filter((t) => t.status !== 'done');
  const ticketByRoom = {};
  openTickets.forEach((t) => { const c = roomNum(roomById(t.roomId)?.code || t.roomId); ticketByRoom[c] = (ticketByRoom[c] || 0) + 1; });
  const debtInvoices = state.invoices.filter((i) => invoiceDebt(i) > 0);
  const debt = debtInvoices.reduce((s, i) => s + invoiceDebt(i), 0);
  const debtRooms = [...new Set(debtInvoices.map((i) => roomNum(roomById(i.roomId)?.code || i.roomId)))];
  const year = state.dashYear || new Date().getFullYear();
  const years = [...new Set([new Date().getFullYear(), ...state.invoices.map((i) => Number(String(i.period).slice(0, 4))).filter(Boolean)])].sort();
  const months = Array.from({ length: 12 }, (_, m) => {
    const period = `${year}-${String(m + 1).padStart(2, '0')}`;
    return { m: m + 1,
      billed: state.invoices.filter((i) => i.period === period).reduce((s, i) => s + Number(i.total || 0), 0),
      collected: state.payments.filter((x) => String(x.paidAt || '').slice(0, 7) === period).reduce((s, x) => s + Number(x.amount || 0), 0) };
  });
  const maxRev = Math.max(1, ...months.map((x) => Math.max(x.billed, x.collected)));
  const cur = state.invoices.filter((i) => i.period === currentPeriod());
  const active = state.contracts.filter((c) => c.status === 'active');
  const sumInv = (k) => cur.reduce((s, i) => s + Number(i[k] || 0), 0);
  const expected = {
    rent: active.reduce((s, c) => s + Number(c.rent || 0), 0),
    wifi: active.reduce((s, c) => s + Number(c.wifiFee ?? state.settings.wifiFee ?? 0), 0),
    garbage: active.reduce((s, c) => s + Number(c.cleaningFee ?? state.settings.garbageFee ?? 0), 0),
    service: active.reduce((s, c) => s + Number(c.monthlyServiceFee ?? state.settings.defaultServiceFee ?? 0), 0),
  };
  const shareRows = [
    ['Tiền phòng', Math.max(sumInv('rent'), expected.rent), '#0f766e'],
    ['Điện', sumInv('electricAmount'), '#f59e0b'],
    ['Nước', sumInv('waterAmount'), '#175cd3'],
    ['Wifi', Math.max(sumInv('wifiFee'), expected.wifi), '#7c3aed'],
    ['Vệ sinh', Math.max(sumInv('garbageFee'), expected.garbage), '#0891b2'],
    ['Dịch vụ', Math.max(sumInv('serviceFee'), expected.service), '#db2777'],
    ['Thu khác', sumInv('otherFee'), '#64748b'],
  ].filter(([, v]) => v > 0);
  const shareTot = Math.max(1, shareRows.reduce((s, [, v]) => s + v, 0));
  const prevPeriod = previousPeriod(currentPeriod());
  const prevInv = state.invoices.filter((i) => i.period === prevPeriod);
  const sumPrev = (k) => prevInv.reduce((s, i) => s + Number(i[k] || 0), 0);
  const exp = state.monthlyExpenses.find((e) => e.id === prevPeriod || e.period === prevPeriod) || {};
  const thu = { rent: sumPrev('rent') || expected.rent, electric: sumPrev('electricAmount'), water: sumPrev('waterAmount'),
    wifi: sumPrev('wifiFee') || expected.wifi, garbage: sumPrev('garbageFee') || expected.garbage,
    other: sumPrev('otherFee') + (sumPrev('serviceFee') || expected.service) };
  const chiKeys = [['Thuế', 'tax'], ['Điện', 'electric'], ['Nước', 'water'], ['Wifi', 'wifi'], ['Phí VSMT', 'vsmt'], ['Khấu hao tài sản', 'depreciation']];
  const thuRows = [['Tiền phòng', thu.rent], ['Điện', thu.electric], ['Nước', thu.water], ['Wifi', thu.wifi], ['Tiền vệ sinh', thu.garbage], ['Thu khác', thu.other]];
  const thuTot = thuRows.reduce((s, [, v]) => s + v, 0);
  const chiTot = chiKeys.reduce((s, [, k]) => s + Number(exp[k] || 0), 0);
  const isOwner = state.profile.role === 'admin';
  return `
  ${expiring.length ? `<div class="alert warn"><strong>⚠ ${expiring.length} hợp đồng sắp hết hạn trong 30 ngày tới.</strong>
    ${expiring.map((c) => `<div>Phòng <b>${esc(roomById(c.roomId)?.code || c.roomId)}</b> · ${esc(c.representativeName || '')} · hết hạn ${dateText(c.endDate)} (còn ${daysUntil(c.endDate)} ngày)</div>`).join('')}
  </div>` : '<div class="alert info">Không có hợp đồng nào hết hạn trong 30 ngày tới.</div>'}
  <section class="kpis kpis-5">
    <article class="card kpi"><div class="label">Tổng số phòng</div><div class="value">${total}</div><div class="sub">${occupied} phòng thuê, đạt ${occupancy}%</div></article>
    <article class="card kpi"><div class="label">Người đang ở</div><div class="value">${occupants}</div><div class="sub">Trên ${occupied} phòng đang thuê</div></article>
    <article class="card kpi"><div class="label">Phiếu báo sửa chữa</div><div class="value">${openTickets.length} phiếu</div></article>
    <article class="card kpi"><div class="label">Phòng trống</div><div class="value">${vacantRooms.length}</div></article>
    <article class="card kpi"><div class="label">Công nợ</div><div class="value">${money(debt)}</div></article>
  </section>
  <section class="grid-2">
    <article class="card"><div class="section-head"><h2>Doanh thu 12 tháng</h2>
      <select class="input year-select" id="dash-year">
      <option value="${new Date().getFullYear()}" ${year === new Date().getFullYear() ? 'selected' : ''}>Năm ${new Date().getFullYear()}</option>
      <option value="${new Date().getFullYear() - 1}" ${year === new Date().getFullYear() - 1 ? 'selected' : ''}>Năm ${new Date().getFullYear() - 1}</option>
      <option value="${new Date().getFullYear() - 2}" ${year === new Date().getFullYear() - 2 ? 'selected' : ''}>Năm ${new Date().getFullYear() - 2}</option>
      </select></div>
      <div class="chart chart-12">${months.map((x) => `<div class="chart-col"><div class="chart-bars">
        <div class="bar billed" style="height:${Math.round(x.billed / maxRev * 120)}px" title="Hóa đơn ${money(x.billed)}"></div>
        <div class="bar collected" style="height:${Math.round(x.collected / maxRev * 120)}px" title="Đã thu ${money(x.collected)}"></div></div>
        <span class="month-full">Tháng ${x.m}</span><span class="month-short">T${x.m}</span></div>`).join('')}</div>
      <div class="muted small chart-note">Cột nhạt: tổng hóa đơn · Cột đậm: tiền đã thu.</div></article>
    <article class="card"><h2>Tỷ trọng trong ${periodLabel(currentPeriod())}</h2>
      ${shareRows.length ? shareRows.map(([n, v, c]) => `<div class="share"><span>${n}</span><div class="progress"><div style="width:${Math.round(v / shareTot * 100)}%;background:${c}"></div></div><b>${money(v)} (${Math.round(v / shareTot * 100)}%)</b></div>`).join('') : '<div class="muted small">Chưa có số liệu tháng này.</div>'}
    </article>
  </section>
  <article class="card expense-card"><div class="section-head"><h2>Chi phí ${periodLabel(prevPeriod)}</h2>
    ${isOwner ? '<button class="btn soft" data-action="expense-edit">Nhập chi phí tháng</button>' : ''}</div>
    <div class="thu-chi">
      <div class="tc-head">THU</div><div class="tc-head">CHI</div><div class="tc-head">Chênh lệch</div>
      ${thuRows.map(([n, v], idx) => { const chi = Number(exp[chiKeys[idx][1]] || 0); const diff = v - chi;
        return `<div class="tc-row"><span>${n}</span><b>${money(v)}</b></div>
        <div class="tc-row"><span>${chiKeys[idx][0]}</span><b>${money(chi)}</b></div>
        <div class="tc-row"><b class="${diff >= 0 ? 'diff-pos' : 'diff-neg'}">${diff >= 0 ? '+' : '-'}${money(Math.abs(diff))}</b></div>`; }).join('')}
      <div class="tc-row tc-total"><span>Tổng</span><b>${money(thuTot)}</b></div>
      <div class="tc-row tc-total"><span>Tổng</span><b>${money(chiTot)}</b></div>
      <div class="tc-row tc-total"><b class="${thuTot - chiTot >= 0 ? 'diff-pos' : 'diff-neg'}">${thuTot - chiTot >= 0 ? '+' : '-'}${money(Math.abs(thuTot - chiTot))}</b></div>
    </div>
  </article>`;
}
function previousPeriod(period) {
  const [y, m] = String(period).split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function expenseForm() {
  const period = previousPeriod(currentPeriod());
  const saved = state.monthlyExpenses.find((e) => e.id === period);
  const rentCollected = state.invoices.filter((i) => i.period === period)
    .reduce((s, i) => s + Number(i.rent || 0), 0)
    || state.contracts.filter((c) => c.status === 'active').reduce((s, c) => s + Number(c.rent || 0), 0);
  const taxRate = state.ownerInfo?.taxRate; const depRate = state.ownerInfo?.depreciationRate;
  const exp = saved || { tax: taxRate == null ? 0 : Math.round(rentCollected * taxRate / 100),
    depreciation: depRate == null ? 0 : Math.round(rentCollected * depRate / 100) };
  const fields = [['Thuế', 'tax'], ['Điện', 'electric'], ['Nước', 'water'], ['Wifi', 'wifi'], ['Phí VSMT', 'vsmt'], ['Khấu hao tài sản', 'depreciation']];
  openModal(`<h2>Nhập chi phí ${periodLabel(period)}</h2>
  <form id="expense-form"><div class="form-grid">
  ${fields.map(([label, name]) => field(label, name, exp[name] || 0, 'required', 'number')).join('')}
  </div>
  <p class="muted small">Thuế/Khấu hao theo % đã cài trong Cài đặt × tổng tiền phòng (${money(rentCollected)}), sửa tay được.</p>
  <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  ${saved ? '<button type="button" class="btn soft" id="expense-recalc">Tính lại theo % mặc định</button>' : ''}
  <button class="btn primary" type="submit">Lưu chi phí</button></div></form>`);
  $('#expense-recalc')?.addEventListener('click', () => {
    const f = $('#expense-form');
    f.tax.value = formatMoneyInput(state.ownerInfo?.taxRate == null ? 0 : Math.round(rentCollected * state.ownerInfo.taxRate / 100));
    f.depreciation.value = formatMoneyInput(state.ownerInfo?.depreciationRate == null ? 0 : Math.round(rentCollected * state.ownerInfo.depreciationRate / 100));
  });
  $('#expense-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const payload = { period };
    fields.forEach(([, name]) => { payload[name] = parseMoney(data[name]); });
    await applyWrites([{ collection: 'monthlyExpenses', id: period, data: payload }]);
    closeModal(); render(); toast('Đã lưu chi phí tháng.');
  });
}

const stripAccents = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
function adminMembers() {
  const isOwner = state.profile.role === 'admin';
  const kw = stripAccents(state.memberSearch || '').toLowerCase();
  let rows = state.occupants.filter((o) => state.memberFilter === 'all' ? true : o.status === 'active');
  if (kw) rows = rows.filter((o) => stripAccents(`${o.fullName} ${roomById(o.roomId)?.code || ''} ${o.phone || ''} ${o.cccdMasked || ''}`).toLowerCase().includes(kw));
  const sort = state.memberSort || 'az';
  rows = [...rows].sort((a, b) => sort === 'new' ? String(b.moveInDate || b.createdAt || '').localeCompare(String(a.moveInDate || a.createdAt || ''))
    : sort === 'old' ? String(a.moveInDate || a.createdAt || '').localeCompare(String(b.moveInDate || b.createdAt || ''))
    : sort === 'room' ? String(roomById(a.roomId)?.code || '').localeCompare(String(roomById(b.roomId)?.code || ''), 'vi', { numeric: true })
    : String(a.fullName).localeCompare(String(b.fullName), 'vi'));
  const managers = state.users.filter((u) => u.role === 'manager');
  const ended = state.contracts.filter((c) => c.status === 'ended');
  const accountOf = (o) => state.users.find((u) => u.role === 'tenant' && u.roomId === o.roomId && stripAccents(u.displayName || '').toLowerCase() === stripAccents(o.fullName).toLowerCase())
    || state.users.find((u) => u.role === 'tenant' && u.roomId === o.roomId);
  return `
  <div class="toolbar member-toolbar">
    <input class="input" id="member-search" placeholder="Tìm họ tên, số phòng, SĐT, CCCD…" value="${esc(state.memberSearch || '')}">
    <select class="input" id="member-sort">
      ${[['az', 'A → Z'], ['new', 'Mới nhất'], ['old', 'Cũ nhất'], ['room', 'Số phòng']].map(([v, l]) => `<option value="${v}" ${sort === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>
    <select class="input" id="member-filter">
      ${[['active', 'Đang ở'], ['all', 'Tất cả'], ['managers', 'Quản lý'], ['ended', 'Hợp đồng đã thanh lý']].map(([v, l]) => `<option value="${v}" ${state.memberFilter === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>
    <span class="spacer"></span>
    ${isOwner ? '<button class="btn soft" data-action="manager-add">+ Thêm quản lý</button><button class="btn primary" data-action="member-add">+ Thêm người ở</button>' : '<button class="btn soft" data-action="my-password">Đổi mật khẩu của tôi</button>'}
  </div>
  ${state.memberFilter === 'managers' ? (managers.length ? `<div class="table-wrap"><table><thead><tr><th>Họ tên</th><th>Tên đăng nhập</th><th>Trạng thái</th><th></th></tr></thead><tbody>
    ${managers.map((u) => `<tr><td><b>${esc(u.displayName || '')}</b><div class="muted small">${esc(u.phone || '')}</div></td><td>${esc(u.username || '')}</td>
    <td><span class="badge ${u.status === 'locked' ? 'red' : ''}">${u.status === 'locked' ? 'Đã khóa' : 'Hoạt động'}</span></td>
    <td>${isOwner ? `<button class="btn ghost" data-action="account-reset" data-id="${u.id}">Đặt lại mật khẩu</button>
    <button class="btn ${u.status === 'locked' ? 'soft' : 'warn'}" data-action="account-toggle" data-id="${u.id}">${u.status === 'locked' ? 'Mở khóa' : 'Khóa'}</button>
    <button class="btn danger" data-action="account-delete" data-id="${u.id}">Xóa</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Chưa có tài khoản Quản lý.</div>')
  : state.memberFilter === 'ended' ? (ended.length ? `<div class="table-wrap"><table><thead><tr><th>Phòng</th><th>Người đại diện</th><th>Thời hạn</th><th></th></tr></thead><tbody>
    ${ended.map((c) => `<tr><td><b>${esc(roomById(c.roomId)?.code || '')}</b></td><td>${esc(c.representativeName || '')}</td>
    <td>${dateText(c.startDate)} → ${dateText(c.endDate)}</td>
    <td><button class="btn soft" data-action="contract-view" data-id="${c.id}">Xem hợp đồng</button></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Chưa có hợp đồng đã thanh lý.</div>')
  : rows.length ? `<div class="table-wrap member-wrap"><table class="member-table"><thead><tr><th>Họ tên</th><th>Phòng</th><th>Liên hệ</th><th>Tài khoản</th><th>Hợp đồng</th><th></th></tr></thead><tbody>
    ${rows.map((o) => { const acc = accountOf(o); const contract = state.contracts.find((c) => c.id === o.contractId) || activeContractForRoom(o.roomId);
      return `<tr><td><div class="member-cell member-name"><b>${esc(o.fullName)}</b>${o.isRepresentative ? '<span class="badge">Đại diện</span>' : ''}</div>
      <div class="muted small member-movein">Vào ở ${dateText(o.moveInDate)}${o.status !== 'active' ? ' · Đã chuyển đi' : ''}</div></td>
      <td><div class="member-cell"><span class="member-strong">${esc(roomById(o.roomId)?.code || o.roomId)}</span></div></td>
      <td><div class="member-cell"><span class="member-strong member-phone">${esc(o.phone || '')}</span> <button type="button" class="icon-btn" data-copy-phone="${esc(o.phone || '')}" title="Copy số điện thoại"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button><div class="muted small">CCCD <span data-cccd-masked="${esc(o.cccdMasked || '—')}" data-cccd-full="${esc(o.cccdFull || o.cccdMasked || '—')}">${esc(o.cccdMasked || '—')}</span> <button type="button" class="icon-btn" data-toggle-cccd title="Xem số CCCD"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg></button></div></div></td>
      <td><div class="member-cell">${acc ? `<span class="member-tk-desktop">${esc(acc.username || '')}<div class="muted small">${acc.status === 'locked' ? 'Đã khóa' : 'Hoạt động'}${acc.mustChangePassword ? ' · chưa đổi mật khẩu đầu' : ''}</div></span><span class="member-tk-mobile"><span class="member-strong">${esc(acc.username || '')}</span> <span class="muted">- ${acc.status === 'locked' ? 'Đã khóa' : 'Hoạt động'}</span>${acc.mustChangePassword ? '<div class="muted small">Chưa đổi mật khẩu</div>' : ''}</span>` : '<span class="muted">Chưa cấp</span>'}</div></td>
      <td><div class="member-cell"><span class="member-strong">${contract ? `Đến ${dateText(contract.endDate)}` : '—'}</span></div></td>
      <td class="member-actions">
      ${contract ? `<button class="btn soft" data-action="contract-view" data-id="${contract.id}">Hợp đồng</button>` : ''}
      <button class="btn ghost" data-action="occupant-edit" data-id="${o.id}">Sửa</button>
      ${acc ? `<button class="btn ghost" data-action="member-notify" data-id="${acc.id}">Gửi thông báo</button>` : ''}
      ${o.status === 'active' ? `<button class="btn danger" data-action="occupant-moveout" data-id="${o.id}">Trả phòng</button>` : ''}
      </td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty">Chưa có thành viên phù hợp.</div>'}`;
}
let vnAdminCache = null;
async function loadVnAdmin() {
  if (vnAdminCache) return vnAdminCache;
  const res = await fetch('data/vn-admin.json');
  vnAdminCache = await res.json();
  return vnAdminCache;
}
function ownerInfoForm() {
  const o = state.ownerInfo || {};
  openModal(`<h2>Nhập thông tin chủ nhà</h2>
  <form id="owner-form"><div class="form-grid">
    ${field('Họ và Tên', 'fullName', o.fullName || '', 'required')}
    ${field('Địa chỉ thường trú', 'address', o.address || '')}
    ${field('Số điện thoại', 'phone', o.phone || '', 'inputmode="tel"')}
    ${field('CCCD', 'cccd', o.cccd || '', 'inputmode="numeric" maxlength="12"')}
    ${field('Ngày tháng năm sinh', 'dateOfBirth', o.dateOfBirth || '', '', 'date')}
    ${field('Ngày cấp CCCD', 'cccdIssueDate', o.cccdIssueDate || '', '', 'date')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Lưu thông tin chủ nhà</button></div></form>`);
  $('#owner-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const d = Object.fromEntries(new FormData(event.currentTarget));
    await applyWrites([{ collection: 'privateSettings', id: 'owner', data: {
      fullName: d.fullName.trim(), address: d.address.trim(), phone: d.phone.trim(), cccd: d.cccd.trim(), dateOfBirth: d.dateOfBirth || '', cccdIssueDate: d.cccdIssueDate || '' } }]);
    closeModal(); render(); toast('Đã lưu thông tin chủ nhà.');
  });
}
function managerAddForm() {
  openModal(`<h2>Thêm quản lý</h2>
  <form id="manager-form"><div class="form-grid">
    ${field('Họ và Tên', 'fullName', '', 'required')}
    ${field('Số điện thoại', 'phone', '', 'required inputmode="tel"')}
    ${field('Tên đăng nhập', 'username', '', 'required pattern="[A-Za-z0-9._-]+"')}
    ${field('Mật khẩu', 'password', 'Ko12345@', 'required minlength="8" autocomplete="new-password"', 'password')}
  </div><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit">Tạo tài khoản Quản lý</button></div></form>`);
  const form = $('#manager-form');
  const autoUser = () => {
    const name = form.fullName.value.trim().split(/\s+/).pop() || '';
    const digits = form.phone.value.replace(/\D/g, '');
    if (name && digits.length >= 3 && !form.username.dataset.edited) {
      form.username.value = stripAccents(name).replace(/[^A-Za-z0-9]/g, '') + digits.slice(-3);
    }
  };
  form.fullName.addEventListener('input', autoUser);
  form.phone.addEventListener('input', autoUser);
  form.username.addEventListener('input', () => { form.username.dataset.edited = '1'; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const pwErr = strongPasswordError(d.password || '');
    if (pwErr) return toast(pwErr, 'error');
    try {
      await callFunction('createTenantAccount', { username: d.username.trim(), password: d.password,
        displayName: d.fullName.trim(), phone: d.phone.trim(), role: 'manager', roomId: null, contractId: null });
      closeModal(); render(); toast('Đã tạo tài khoản Quản lý.');
    } catch (e) { toast(e.message || 'Chưa tạo được tài khoản.', 'error'); }
  });
}
async function memberAddForm(preselectRoomId = '', prefill = {}) {
  const provinces = await loadVnAdmin().catch(() => []);
  const vacant = state.rooms.filter((r) => r.status === 'vacant');
  const occupied = state.rooms.filter((r) => r.status === 'occupied');
  openModal(`<h2>Thêm người mới, cấp tài khoản</h2>
  <form id="member-form"><div class="form-grid">
    <div class="field"><label>Phòng</label><select class="input" name="roomId">
      <option value="">— Chọn phòng —</option>
      ${[...vacant, ...occupied].sort((a, b) => String(a.code).localeCompare(String(b.code), 'vi', { numeric: true })).map((r) => `<option value="${r.id}" ${r.id === preselectRoomId ? 'selected' : ''}>${esc(r.code)} (${r.status === 'vacant' ? 'trống' : 'ở ghép'})</option>`).join('')}
    </select></div>
    ${field('Họ và Tên', 'fullName', prefill.fullName || '', 'required')}
    ${field('Số điện thoại', 'phone', prefill.phone || '', 'required inputmode="tel"')}
    ${field('Số CCCD', 'cccd', prefill.cccd || '', 'inputmode="numeric" maxlength="12"')}
    ${field('Ngày tháng năm sinh', 'dateOfBirth', prefill.dateOfBirth || '', '', 'date')}
    ${field('Ngày cấp CCCD', 'cccdIssueDate', prefill.cccdIssueDate || '', '', 'date')}
    <div class="field full"><label>Địa chỉ</label><div class="address-grid">
      <input class="input" name="street" placeholder="Số nhà và tên đường" value="${esc(prefill.street || '')}">
      <select class="input" name="province" id="member-province"><option value="">Tỉnh / Thành phố</option>
      ${provinces.map((p) => `<option value="${esc(p.name)}" ${p.name === prefill.province ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <select class="input" name="ward" id="member-ward"><option value="">Xã / Phường</option></select>
    </div></div>
    ${field('Ngày vào ở', 'moveInDate', prefill.moveInDate || todayIso(), 'required', 'date')}
    <input type="hidden" name="role" value="tenant">
    ${field('Tên đăng nhập', 'username', prefill.username || '', 'required pattern="[A-Za-z0-9._-]+"')}
    ${field('Mật khẩu', 'password', prefill.password || 'Ko12345@', 'required minlength="8" autocomplete="new-password"', 'password')}
  </div>
  <div class="modal-actions">
    <button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
    <button type="button" class="btn soft" id="member-save-only">Lưu</button>
    <button type="button" class="btn primary" id="member-sign">Ký hợp đồng mới</button>
  </div></form>`, true);
  const form = $('#member-form');
  if (prefill.ward) { const p0 = provinces.find((x) => x.name === prefill.province);
    $('#member-ward').innerHTML = '<option value="">Xã / Phường</option>' + (p0 ? p0.wards.map((w) => `<option value="${esc(w)}" ${w === prefill.ward ? 'selected' : ''}>${esc(w)}</option>`).join('') : ''); }
  if (prefill.username) form.username.dataset.edited = '1';
  $('#member-province').addEventListener('change', (e) => {
    const p = provinces.find((x) => x.name === e.target.value);
    $('#member-ward').innerHTML = '<option value="">Xã / Phường</option>' + (p ? p.wards.map((w) => `<option value="${esc(w)}">${esc(w)}</option>`).join('') : '');
  });
  const autoUser = () => {
    const name = form.fullName.value.trim().split(/\s+/).pop() || '';
    const digits = form.phone.value.replace(/\D/g, '');
    if (name && digits.length >= 3 && !form.username.dataset.edited) {
      form.username.value = stripAccents(name).replace(/[^A-Za-z0-9]/g, '') + digits.slice(-3);
    }
  };
  form.fullName.addEventListener('input', autoUser);
  form.phone.addEventListener('input', autoUser);
  form.username.addEventListener('input', () => { form.username.dataset.edited = '1'; });
  const collect = () => {
    const d = Object.fromEntries(new FormData(form));
    if (!d.fullName?.trim() || !d.phone?.trim()) { toast('Vui lòng nhập Họ và Tên và Số điện thoại.', 'error'); return null; }
    if (!d.roomId) { toast('Người thuê bắt buộc chọn Phòng.', 'error'); return null; }
    const pwErr = strongPasswordError(d.password || '');
    if (pwErr) { toast(pwErr, 'error'); return null; }
    d.address = [d.street, d.ward, d.province].filter(Boolean).join(', ');
    return d;
  };
  $('#member-save-only').addEventListener('click', async (e) => {
    const btn = e.currentTarget; if (btn.disabled) return;
    const d = collect(); if (!d) return;
    btn.disabled = true; const old = btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span> Đang thêm người mới…';
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { await saveMember(d, null); closeModal(); render(); toast('Đã thêm thành viên và cấp tài khoản.'); }
    catch (err) { toast(err.message || 'Chưa lưu được.', 'error');
      form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); btn.innerHTML = old; }
  });
  $('#member-sign').addEventListener('click', () => {
    const d = collect(); if (!d) return;
    contractSignPreview(d);
  });
}
async function saveMember(d, contractData) {
  const now = new Date().toISOString();
  let contractId = null;
  if (contractData) {
    contractId = uid();
    const occupantId = uid();
    await applyWrites([
      { collection: 'contracts', id: contractId, data: { ...contractData, roomId: d.roomId,
        representativeName: d.fullName.trim(), representativePhone: d.phone.trim(),
        representativeCccd: (d.cccd || '').trim(), representativeAddress: d.address || '',
        ownerName: state.ownerInfo?.fullName || '', ownerAddress: state.ownerInfo?.address || '',
        ownerPhone: state.ownerInfo?.phone || '', ownerCccd: state.ownerInfo?.cccd || '',
        ownerDateOfBirth: state.ownerInfo?.dateOfBirth || '', ownerCccdIssueDate: state.ownerInfo?.cccdIssueDate || '',
        representativeDateOfBirth: d.dateOfBirth || '', representativeCccdIssueDate: d.cccdIssueDate || '',
        status: 'active', createdAt: now, createdBy: state.profile.id, updatedBy: state.profile.id } },
      { collection: 'occupants', id: occupantId, data: { roomId: d.roomId, contractId, fullName: d.fullName.trim(),
        phone: d.phone.trim(), cccdMasked: maskCccd(d.cccd), cccdFull: (d.cccd || '').trim(), address: d.address || '',
        moveInDate: d.moveInDate, moveOutDate: null, isRepresentative: true, status: 'active', createdAt: now } },
      { collection: 'rooms', id: d.roomId, data: { status: 'occupied', currentContractId: contractId, updatedBy: state.profile.id } },
    ]);
  } else if (d.role === 'tenant' && d.roomId) {
    await applyWrites([{ collection: 'occupants', id: uid(), data: { roomId: d.roomId, contractId: activeContractForRoom(d.roomId)?.id || null,
      fullName: d.fullName.trim(), phone: d.phone.trim(), cccdMasked: maskCccd(d.cccd), cccdFull: (d.cccd || '').trim(), address: d.address || '',
      moveInDate: d.moveInDate, moveOutDate: null, isRepresentative: false, status: 'active', createdAt: now } }]);
  }
  await callFunction('createTenantAccount', { username: d.username.trim(), password: d.password,
    displayName: d.fullName.trim(), phone: d.phone.trim(), role: d.role,
    roomId: d.role === 'manager' ? null : d.roomId, contractId });
  return contractId;
}
async function contractTemplateText(values) {
  try {
    const ref = state.fb.ref(state.fb.storage, 'templates/contract.docx');
    const url = await state.fb.getDownloadURL(ref);
    const buf = await (await fetch(url)).arrayBuffer();
    const text = await docxToText(buf);
    if (text.trim()) return fillPlaceholders(text, values);
  } catch (e) { /* chưa tải mẫu */ }
  return null;
}
function fillPlaceholders(text, values) {
  return Object.entries(values).reduce((out, [k, v]) => out.split(`{{${k}}}`).join(String(v ?? '')), text);
}
async function docxToText(buf) {
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= 0; i -= 1) { if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return '';
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n += 1) {
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(new Uint8Array(buf, offset + 46, nameLen));
    if (name === 'word/document.xml') {
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const comp = new Uint8Array(buf, start, compSize);
      let xml;
      if (method === 0) xml = decoder.decode(comp);
      else {
        const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        xml = await new Response(stream).text();
      }
      return xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => `${[...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')}\n`)
        .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return '';
}
function setupSignPad(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(300, rect.width) * dpr;
  canvas.height = 150 * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111827';
  let drawing = false; let ink = false; let enabled = false; let last = null;
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => {
    if (!enabled) return;
    drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId);
    ctx.beginPath(); ctx.moveTo(last.x, last.y);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing || !enabled) return;
    const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; ink = true;
    pad.onChange?.();
  });
  const stop = () => { drawing = false; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  const pad = {
    onChange: null,
    setEnabled: (v) => { enabled = v; },
    hasInk: () => ink,
    clear: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); ink = false; },
    toPng: () => canvas.toDataURL('image/png'),
  };
  return pad;
}
async function contractSignPreview(d) {
  const room = roomById(d.roomId);
  const s = state.settings;
  const start = d.moveInDate || todayIso();
  const values = { TEN_CHU_TRO: state.ownerInfo?.fullName || '', DIA_CHI_CHU_TRO: state.ownerInfo?.address || s.address || '',
    SDT_CHU_TRO: state.ownerInfo?.phone || s.phone || '', CCCD_CHU_TRO: state.ownerInfo?.cccd || '', TEN_NGUOI_THUE: d.fullName, SDT_NGUOI_THUE: d.phone,
    CCCD_NGUOI_THUE: d.cccd || '', DIA_CHI_NGUOI_THUE: d.address || '', SO_PHONG: roomNum(room?.code || ''),
    NGAY_SINH_CHU_TRO: dateText(state.ownerInfo?.dateOfBirth), NGAY_CAP_CCCD_CHU_TRO: dateText(state.ownerInfo?.cccdIssueDate),
    NGAY_SINH_NGUOI_THUE: dateText(d.dateOfBirth), NGAY_CAP_CCCD_NGUOI_THUE: dateText(d.cccdIssueDate),
    DIA_CHI_NHA_TRO: s.address || '', THANH_PHO_NHA_TRO: String(s.address || '').split(',').map((x) => x.trim()).filter(Boolean).pop() || '',
    NGAY: new Date().getDate(), THANG: new Date().getMonth() + 1, NAM: new Date().getFullYear(),
    GIA_PHONG: money(room?.baseRent || 0), TIEN_COC: money(room?.baseRent || 0),
    NGAY_BAT_DAU: dateText(start), NGAY_KET_THUC: dateText(addYearsIso(start, 1)) };
  const custom = await contractTemplateText(values);
  const body = custom || contractLines({ roomId: d.roomId, representativeName: d.fullName, representativePhone: d.phone, representativeCccd: d.cccd || '', representativeAddress: d.address || '', representativeDateOfBirth: d.dateOfBirth || '', representativeCccdIssueDate: d.cccdIssueDate || '',
    startDate: start, endDate: addYearsIso(start, 1), rent: room?.baseRent || 0, deposit: room?.baseRent || 0,
    electricPrice: s.defaultElectricPrice ?? 3500, waterPrice: s.defaultWaterPrice ?? 15000,
    cleaningFee: s.garbageFee ?? 0, wifiFee: s.wifiFee ?? 0, monthlyServiceFee: s.defaultServiceFee ?? 0, otherFee: 0 }).join('\n');
  openModal(`<h2>Ký hợp đồng mới — ${esc(room?.code || '')}</h2>
  <form id="sign-preview-form"><div class="form-grid">
    ${field('Giá phòng', 'rent', room?.baseRent || 0, 'required', 'number')}
    ${field('Tiền cọc', 'deposit', room?.baseRent || 0, 'required', 'number')}
    ${field('Chỉ số điện ban đầu', 'initialElectricReading', 0, 'required min="0" step="1"', 'number')}
    ${field('Chỉ số nước ban đầu', 'initialWaterReading', 0, 'required min="0" step="1"', 'number')}
    ${field('Ngày bắt đầu', 'startDate', start, 'required', 'date')}
    ${field('Ngày kết thúc', 'endDate', addYearsIso(start, 1), 'required', 'date')}
  </div>
  <pre class="contract-preview">${esc(body)}</pre>
  <div class="sign-grid">
    <div class="sign-col">
      <label class="check-row"><input type="checkbox" id="agree-a"> Đồng ý Bên A</label>
      <div class="sign-pad-wrap locked" id="pad-a-wrap"><canvas id="pad-a" class="sign-pad"></canvas><span class="sign-hint">Tích Đồng ý để ký</span></div>
      <button type="button" class="btn ghost small-btn" id="clear-a" disabled>Ký lại</button>
      <b>${esc(state.ownerInfo?.fullName || '')}</b>
    </div>
    <div class="sign-col">
      <label class="check-row"><input type="checkbox" id="agree-b"> Đồng ý Bên B</label>
      <div class="sign-pad-wrap locked" id="pad-b-wrap"><canvas id="pad-b" class="sign-pad"></canvas><span class="sign-hint">Tích Đồng ý để ký</span></div>
      <button type="button" class="btn ghost small-btn" id="clear-b" disabled>Ký lại</button>
      <b>${esc(d.fullName)}</b>
    </div>
  </div>
  <div class="modal-actions"><button type="button" class="btn ghost" id="sign-back">Trở lại</button>
  <button type="button" class="btn ghost" data-action="close-modal">Hủy</button>
  <button class="btn primary" type="submit" id="sign-save" disabled>Lưu</button></div></form>`, true);
  $('#sign-back').addEventListener('click', () => memberAddForm(d.roomId, d));
  const pads = { a: setupSignPad($('#pad-a')), b: setupSignPad($('#pad-b')) };
  const updateBtn = () => {
    $('#sign-save').disabled = !($('#agree-a').checked && $('#agree-b').checked && pads.a.hasInk() && pads.b.hasInk());
  };
  const bindAgree = (side) => {
    const check = $(`#agree-${side}`);
    check.addEventListener('change', () => {
      $(`#pad-${side}-wrap`).classList.toggle('locked', !check.checked);
      $(`#clear-${side}`).disabled = !check.checked;
      pads[side].setEnabled(check.checked);
      updateBtn();
    });
    $(`#clear-${side}`).addEventListener('click', () => { pads[side].clear(); updateBtn(); });
    pads[side].onChange = updateBtn;
  };
  bindAgree('a'); bindAgree('b');
  $('#sign-preview-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const contractId = await saveMember(d, { startDate: f.startDate, endDate: f.endDate,
        rent: parseMoney(f.rent), deposit: parseMoney(f.deposit),
        electricPrice: Number(s.defaultElectricPrice ?? 3500), waterPrice: Number(s.defaultWaterPrice ?? 15000),
        monthlyServiceFee: Number(s.defaultServiceFee ?? 0), cleaningFee: Number(s.garbageFee ?? 0),
        wifiFee: Number(s.wifiFee ?? 0), otherFee: 0,
        initialElectricReading: Number(f.initialElectricReading), initialWaterReading: Number(f.initialWaterReading),
        signatureA: pads.a.toPng(), signatureB: pads.b.toPng() });
      const contract = state.contracts.find((c) => c.id === contractId);
      openModal(`<h2>Đã ký hợp đồng ${esc(room?.code || '')}</h2>
      <p class="muted">Đã lưu hợp đồng, tạo tài khoản ${esc(d.username)} và chuyển phòng sang Đang thuê.</p>
      <div class="modal-actions">
        <button type="button" class="btn soft" id="sign-print">In A4</button>
        <button type="button" class="btn soft" id="sign-docx">Tải về (.docx)</button>
        <button type="button" class="btn primary" data-action="close-modal">Đóng</button>
      </div>`);
      $('#sign-print').addEventListener('click', () => printHtml(`Hợp đồng phòng ${room?.code || ''}`,
        contractLines(contract).slice(4).map((line) => `<p>${esc(line) || '&nbsp;'}</p>`).join('')));
      $('#sign-docx').addEventListener('click', () => downloadContractDocx(contract));
      render();
    } catch (e) { toast(e.message || 'Chưa lưu được hợp đồng.', 'error'); }
  });
}

async function uploadContractTemplate(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.docx')) return toast('Chỉ nhận file .docx.', 'error');
  try {
    const ref = state.fb.ref(state.fb.storage, 'templates/contract.docx');
    await state.fb.uploadBytes(ref, file, { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    await applyWrites([{ collection: 'settings', id: 'general', data: { contractTemplateName: file.name } }]);
    render(); toast('Đã tải lên file hợp đồng mẫu.');
  } catch (e) { toast(e.message || 'Chưa tải lên được file mẫu.', 'error'); }
}
function downloadStandardTemplate() {
  const lines = [
    'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM', 'Độc lập - Tự do - Hạnh phúc', '',
    'HỢP ĐỒNG THUÊ PHÒNG TRỌ', '',
    'Bên A (Chủ trọ): {{TEN_CHU_TRO}}', 'Địa chỉ: {{DIA_CHI_CHU_TRO}}', 'Số điện thoại: {{SDT_CHU_TRO}}', '',
    'Bên B (Người thuê): {{TEN_NGUOI_THUE}}', 'Số điện thoại: {{SDT_NGUOI_THUE}}',
    'Số CCCD: {{CCCD_NGUOI_THUE}}', 'Địa chỉ: {{DIA_CHI_NGUOI_THUE}}', '',
    'Phòng thuê: {{SO_PHONG}}', 'Giá phòng: {{GIA_PHONG}}/tháng', 'Tiền cọc: {{TIEN_COC}}',
    'Thời hạn: từ {{NGAY_BAT_DAU}} đến {{NGAY_KET_THUC}}', '',
    'Hai bên thỏa thuận ký hợp đồng với các điều khoản về giá thuê, tiền cọc, điện nước và trách nhiệm của mỗi bên.',
  ];
  downloadDocxLines(lines, 'hop-dong-mau-chuan.docx');
}
function downloadDocxLines(lines, filename) {
  const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = lines.map((l) => `<w:p><w:r><w:t xml:space="preserve">${escXml(l)}</w:t></w:r></w:p>`).join('');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const blob = zipStore([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rels],
    ['word/document.xml', documentXml],
  ]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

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
