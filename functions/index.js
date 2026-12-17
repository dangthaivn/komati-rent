const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated, onDocumentDeleted } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();

// Kiểm soát chi phí Blaze: mọi function chạy ở Singapore, tối đa 2 instance.
// Một nhà trọ không cần nhiều hơn; tăng số này chỉ khi thật sự có nhiều người dùng đồng thời.
setGlobalOptions({
  region: 'asia-southeast1',
  maxInstances: 2,
  memory: '256MiB',
  timeoutSeconds: 30,
  concurrency: 10,
});

const FUNCTION_OPTIONS = { maxInstances: 2, memory: '256MiB', timeoutSeconds: 30 };
const auth = getAuth();
const db = getFirestore();

async function requireAdmin(request) {
  if (!request.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Bạn chưa đăng nhập.');
  }
  const snap = await db.collection('users').doc(request.auth.uid).get();
  const profile = snap.data();
  if (!snap.exists || profile.role !== 'admin' || profile.status !== 'active') {
    throw new HttpsError('permission-denied', 'Chỉ Chủ trọ mới được thực hiện thao tác này.');
  }
  return profile;
}

function usernameToEmail(username) {
  const value = String(username || '').trim().toLowerCase();
  if (value.includes('@')) return value;
  if (!/^[a-z0-9._-]+$/.test(value)) {
    throw new HttpsError('invalid-argument', 'Tên đăng nhập chỉ gồm chữ không dấu, số, dấu chấm, gạch ngang hoặc gạch dưới.');
  }
  return `${value}@komatirent.local`;
}

function requirePassword(password) {
  const pw = typeof password === 'string' ? password : '';
  const ok = pw.length >= 8 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /[0-9]/.test(pw)
    && /[!@#$%^&*]/.test(pw) && !/[^A-Za-z0-9!@#$%^&*]/.test(pw);
  if (!ok) {
    throw new HttpsError('invalid-argument',
      'Mật khẩu phải có ít nhất 8 ký tự, gồm chữ hoa, chữ thường, chữ số, ký tự đặc biệt (!@#$%^&*), không khoảng trắng/dấu tiếng Việt.');
  }
}

async function actorInfo(uid) {
  if (!uid || uid === 'server') return { actorName: 'Hệ thống', actorRole: 'system' };
  const snap = await db.collection('users').doc(uid).get().catch(() => null);
  const d = snap?.data() || {};
  const roleLabel = d.role === 'admin' ? 'Chủ trọ' : d.role === 'manager' ? 'Quản lý' : d.role === 'tenant' ? 'Người thuê' : '';
  return { actorName: `${roleLabel} ${d.displayName || d.username || ''}`.trim() || 'Không rõ', actorRole: d.role || 'unknown' };
}
async function writeAudit(actorUid, action, targetId, summary) {
  const actor = await actorInfo(actorUid);
  await db.collection('auditLogs').add({
    actorUid, ...actor,
    action,
    targetType: 'users',
    targetId,
    summary: summary.startsWith(actor.actorName) ? summary : `${actor.actorName} ${summary}`,
    createdAt: FieldValue.serverTimestamp(),
  });
}

exports.createTenantAccount = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { username, password, displayName, phone, roomId, contractId, role = 'tenant' } = request.data || {};
  requirePassword(password);
  if (!['tenant', 'manager'].includes(role)) {
    throw new HttpsError('invalid-argument', 'Vai trò không hợp lệ.');
  }
  if (!displayName || (role === 'tenant' && !roomId)) {
    throw new HttpsError('invalid-argument', 'Thiếu họ tên hoặc phòng.');
  }
  let roomSnap = null;
  if (role === 'tenant') {
    roomSnap = await db.collection('rooms').doc(roomId).get();
    if (!roomSnap.exists) throw new HttpsError('not-found', 'Không tìm thấy phòng.');
  }

  if (contractId) {
    const contractSnap = await db.collection('contracts').doc(contractId).get();
    if (!contractSnap.exists || contractSnap.data().roomId !== roomId) {
      throw new HttpsError('invalid-argument', 'Hợp đồng không thuộc phòng đã chọn.');
    }
  }

  const email = usernameToEmail(username);
  let userRecord;
  try {
    userRecord = await auth.createUser({
      email,
      password,
      displayName: String(displayName).trim(),
      disabled: false,
    });
    await auth.setCustomUserClaims(userRecord.uid, role === 'manager' ? { role } : { role, roomId });
    await db.collection('users').doc(userRecord.uid).set({
      username: String(username).trim().toLowerCase(),
      email,
      displayName: String(displayName).trim(),
      phone: String(phone || '').trim(),
      role,
      status: 'active',
      roomId: role === 'manager' ? null : roomId,
      contractId: role === 'manager' ? null : (contractId || null),
      mustChangePassword: true,
      createdBy: request.auth.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch (error) {
    if (userRecord?.uid) await auth.deleteUser(userRecord.uid).catch(() => {});
    if (error.code === 'auth/email-already-exists') {
      throw new HttpsError('already-exists', 'Tên đăng nhập đã tồn tại.');
    }
    throw error;
  }

  await writeAudit(request.auth.uid, 'tenantAccount.create', userRecord.uid,
    role === 'manager' ? `đã cấp tài khoản Quản lý ${username}` : `đã cấp tài khoản ${username} cho phòng ${roomSnap.data().code || roomId}`);
  return { uid: userRecord.uid };
});

exports.setTenantAccountStatus = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { uid, status } = request.data || {};
  if (!uid || !['active', 'locked'].includes(status)) {
    throw new HttpsError('invalid-argument', 'Thiếu tài khoản hoặc trạng thái không hợp lệ.');
  }
  const profileSnap = await db.collection('users').doc(uid).get();
  if (!profileSnap.exists || !['tenant', 'manager'].includes(profileSnap.data().role)) {
    throw new HttpsError('not-found', 'Không tìm thấy tài khoản người thuê.');
  }
  await auth.updateUser(uid, { disabled: status === 'locked' });
  if (status === 'locked') await auth.revokeRefreshTokens(uid);
  await db.collection('users').doc(uid).update({
    status,
    updatedAt: FieldValue.serverTimestamp(),
  });
  await writeAudit(request.auth.uid, `tenantAccount.${status === 'locked' ? 'lock' : 'unlock'}`, uid,
    `${status === 'locked' ? 'Khóa' : 'Mở khóa'} tài khoản ${profileSnap.data().username || uid}`);
  return { ok: true };
});

exports.resetTenantPassword = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { uid, password } = request.data || {};
  requirePassword(password);
  const profileSnap = await db.collection('users').doc(uid).get();
  if (!profileSnap.exists || !['tenant', 'manager'].includes(profileSnap.data().role)) {
    throw new HttpsError('not-found', 'Không tìm thấy tài khoản người thuê.');
  }
  await auth.updateUser(uid, { password });
  await auth.revokeRefreshTokens(uid);
  await db.collection('users').doc(uid).update({
    mustChangePassword: true,
    passwordResetAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await writeAudit(request.auth.uid, 'tenantAccount.resetPassword', uid,
    `Đặt lại mật khẩu tạm cho ${profileSnap.data().username || uid}`);
  return { ok: true };
});

exports.deleteTenantAccount = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { uid } = request.data || {};
  const profileSnap = await db.collection('users').doc(uid).get();
  if (!profileSnap.exists || !['tenant', 'manager'].includes(profileSnap.data().role)) {
    throw new HttpsError('not-found', 'Không tìm thấy tài khoản người thuê.');
  }
  const username = profileSnap.data().username || uid;
  await auth.deleteUser(uid).catch((error) => {
    if (error.code !== 'auth/user-not-found') throw error;
  });
  await db.collection('users').doc(uid).delete();
  await writeAudit(request.auth.uid, 'tenantAccount.delete', uid, `Xóa tài khoản ${username}`);
  return { ok: true };
});


/* ---------- Nhật ký kiểm tra phía máy chủ ---------- */
const fmtMoney = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
async function roomCode(roomId) {
  if (!roomId) return '';
  const snap = await db.collection('rooms').doc(roomId).get().catch(() => null);
  return snap?.data()?.code || roomId;
}
async function serverAudit(action, targetType, targetId, data, summary) {
  const actorUid = data?.updatedBy || data?.createdBy || data?.deletedBy || 'server';
  const actor = await actorInfo(actorUid);
  await db.collection('auditLogs').add({
    actorUid, ...actor, action, targetType, targetId,
    summary: `${actor.actorName} ${summary}`,
    createdAt: FieldValue.serverTimestamp(),
  });
}
const auditTrigger = (collection, action, summarize) => ({
  created: onDocumentCreated({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const data = event.data?.data() || {};
    await serverAudit(`${action}.create`, collection, event.params.id, data, await summarize('create', data, event.params.id));
  }),
  updated: onDocumentUpdated({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const before = event.data?.before?.data() || {};
    const after = event.data?.after?.data() || {};
    const liquidated = collection === 'contracts' && before.status !== 'ended' && after.status === 'ended';
    const label = liquidated ? 'contract.liquidate' : `${action}.update`;
    await serverAudit(label, collection, event.params.id, after,
      await summarize(liquidated ? 'liquidate' : 'update', after, event.params.id));
  }),
  deleted: onDocumentDeleted({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const data = event.data?.data() || {};
    await serverAudit(`${action}.delete`, collection, event.params.id, data, await summarize('delete', data, event.params.id));
  }),
});
const invoiceAudit = auditTrigger('invoices', 'invoice', async (verb, d) => {
  const code = await roomCode(d.roomId);
  const [y, m] = String(d.period || '').split('-');
  const when = m ? `tháng ${Number(m)}/${y}` : '';
  if (verb === 'create') return `đã tạo hóa đơn ${code} ${when} — ${fmtMoney(d.total)}`;
  if (verb === 'delete') return `đã xóa hóa đơn ${code} ${when}`;
  return `đã cập nhật hóa đơn ${code} ${when} — tổng ${fmtMoney(d.total)}, đã thu ${fmtMoney(d.paidAmount)}`;
});
exports.auditInvoiceCreated = invoiceAudit.created;
exports.auditInvoiceUpdated = invoiceAudit.updated;
exports.auditInvoiceDeleted = invoiceAudit.deleted;
const paymentAudit = auditTrigger('payments', 'payment', async (verb, d) => {
  const code = await roomCode(d.roomId);
  if (verb === 'create') return `đã thu ${fmtMoney(d.amount)} phòng ${code}`;
  if (verb === 'delete') return `đã xóa giao dịch thu ${fmtMoney(d.amount)} phòng ${code}`;
  return `đã sửa giao dịch thu ${fmtMoney(d.amount)} phòng ${code}`;
});
exports.auditPaymentCreated = paymentAudit.created;
exports.auditPaymentUpdated = paymentAudit.updated;
exports.auditPaymentDeleted = paymentAudit.deleted;
const contractAudit = auditTrigger('contracts', 'contract', async (verb, d) => {
  const code = await roomCode(d.roomId);
  if (verb === 'liquidate') return `đã thanh lý hợp đồng phòng ${code}`;
  if (verb === 'create') return `đã ký hợp đồng phòng ${code} — ${d.representativeName || ''}`;
  return `đã cập nhật hợp đồng phòng ${code}`;
});
exports.auditContractCreated = contractAudit.created;
exports.auditContractUpdated = contractAudit.updated;

/* ---------- Dọn dữ liệu mẫu P101/P102/P103, tenant1/tenant2 ---------- */
exports.cleanupTestData = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const roomCodes = ['P101', 'P102', 'P103'];
  const usernames = ['tenant1', 'tenant2'];
  const roomsSnap = await db.collection('rooms').where('code', 'in', roomCodes).get();
  const roomIds = roomsSnap.docs.map((d) => d.id);
  let deleted = { rooms: 0, accounts: 0, documents: 0 };
  for (const collection of ['invoices', 'payments', 'maintenanceTickets', 'occupants', 'contracts']) {
    for (const roomId of roomIds) {
      const snap = await db.collection(collection).where('roomId', '==', roomId).get();
      for (const doc of snap.docs) { await doc.ref.delete(); deleted.documents += 1; }
    }
  }
  for (const doc of roomsSnap.docs) { await doc.ref.delete(); deleted.rooms += 1; }
  const usersSnap = await db.collection('users').where('username', 'in', usernames).get();
  for (const doc of usersSnap.docs) {
    if (doc.data().role !== 'tenant' || doc.data().username === 'admin' || doc.id === request.auth.uid) continue; // tuyệt đối không xóa/đổi Admin
    await auth.deleteUser(doc.id).catch(() => {});
    await doc.ref.delete(); deleted.accounts += 1;
  }
  await writeAudit(request.auth.uid, 'cleanup.testData', 'test-data',
    `Xóa dữ liệu mẫu: ${deleted.rooms} phòng, ${deleted.accounts} tài khoản, ${deleted.documents} chứng từ`);
  return deleted;
});

const ticketAudit = auditTrigger('maintenanceTickets', 'ticket', async (verb, d) => {
  const code = await roomCode(d.roomId);
  if (verb === 'create') return `đã gửi báo hỏng phòng ${code}`;
  return `đã cập nhật báo hỏng phòng ${code} (${d.status || ''})`;
});
exports.auditTicketCreated = ticketAudit.created;
exports.auditTicketUpdated = ticketAudit.updated;
exports.auditPasswordChanged = onDocumentUpdated({ document: 'users/{id}', ...FUNCTION_OPTIONS }, async (event) => {
  const before = event.data?.before?.data() || {};
  const after = event.data?.after?.data() || {};
  if (!after.passwordChangedAt || after.passwordChangedAt === before.passwordChangedAt) return;
  const actor = await actorInfo(event.params.id);
  const code = after.roomId ? await roomCode(after.roomId) : '';
  await db.collection('auditLogs').add({
    actorUid: event.params.id, ...actor, action: 'password.change', targetType: 'users',
    targetId: event.params.id,
    summary: `${actor.actorName}${code ? ` (${code})` : ''} đã đổi mật khẩu`,
    createdAt: FieldValue.serverTimestamp(),
  });
});

/* ---------- Xóa toàn bộ dữ liệu vận hành (giữ Chủ trọ + Cài đặt) ---------- */
exports.wipeAllData = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { getStorage } = require('firebase-admin/storage');
  let documents = 0; let rooms = 0; let accounts = 0;
  for (const collection of ['invoices', 'payments', 'maintenanceTickets', 'occupants', 'contracts', 'rooms', 'auditLogs', 'monthlyExpenses']) {
    const snap = await db.collection(collection).get();
    for (const doc of snap.docs) { await doc.ref.delete(); documents += 1; if (collection === 'rooms') rooms += 1; }
  }
  const usersSnap = await db.collection('users').get();
  for (const doc of usersSnap.docs) {
    if (doc.data().role === 'admin' || doc.id === request.auth.uid) continue;
    await auth.deleteUser(doc.id).catch(() => {});
    await doc.ref.delete(); accounts += 1;
  }
  try { await getStorage().bucket().deleteFiles({ prefix: 'maintenance/' }); } catch (e) { /* không có ảnh */ }
  return { rooms, accounts, documents };
});

/* ---------- Thông báo đẩy hóa đơn (FCM) ---------- */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getMessaging } = require('firebase-admin/messaging');

async function requireStaff(request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Bạn chưa đăng nhập.');
  const snap = await db.collection('users').doc(request.auth.uid).get();
  const profile = snap.data();
  if (!snap.exists || !['admin', 'manager'].includes(profile.role) || profile.status !== 'active') {
    throw new HttpsError('permission-denied', 'Chỉ Chủ trọ/Quản lý mới gửi phiếu.');
  }
  return profile;
}

async function pushInvoice(invoice) {
  const debt = Math.max(0, Number(invoice.total || 0) - Number(invoice.paidAmount || 0));
  if (debt <= 0) return 0;
  const usersSnap = await db.collection('users')
    .where('roomId', '==', invoice.roomId).where('role', '==', 'tenant').get();
  const tokens = usersSnap.docs.flatMap((d) => d.data().fcmTokens || []);
  if (!tokens.length) return 0;
  const roomSnap = await db.collection('rooms').doc(invoice.roomId).get();
  const roomCode = roomSnap.exists ? roomSnap.data().code : invoice.roomId;
  const [y, m] = String(invoice.period || '').split('-');
  const amount = new Intl.NumberFormat('vi-VN').format(debt);
  const res = await getMessaging().sendEachForMulticast({
    tokens,
    notification: {
      title: `Hóa đơn phòng ${roomCode} tháng ${Number(m)}/${y}`,
      body: `Tổng cần thanh toán: ${amount}đ. Chạm để xem hóa đơn và mã VietQR.`,
    },
    data: { url: 'https://dangthaivn.github.io/komati-rent/', invoiceId: invoice.id },
    webpush: { fcmOptions: { link: 'https://dangthaivn.github.io/komati-rent/' } },
  });
  return res.successCount;
}

exports.sendInvoiceNotification = onCall({ ...FUNCTION_OPTIONS, region: 'asia-southeast1' }, async (request) => {
  await requireStaff(request);
  const snap = await db.collection('invoices').doc(String(request.data?.invoiceId || '')).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Không tìm thấy hóa đơn.');
  const sent = await pushInvoice({ id: snap.id, ...snap.data() });
  return { sent };
});

exports.remindUnpaidInvoices = onSchedule(
  { ...FUNCTION_OPTIONS, schedule: '0 8 * * *', timeZone: 'Asia/Ho_Chi_Minh' },
  async () => {
    const snap = await db.collection('invoices').where('status', 'in', ['unpaid', 'partial']).get();
    for (const doc of snap.docs) {
      await pushInvoice({ id: doc.id, ...doc.data() });
    }
  },
);

exports.sendMemberNotification = onCall({ ...FUNCTION_OPTIONS, region: 'asia-southeast1' }, async (request) => {
  const actor = await requireStaff(request);
  const uid = String(request.data?.uid || '');
  const text = String(request.data?.text || '').trim().slice(0, 500);
  if (!uid || !text) throw new HttpsError('invalid-argument', 'Thiếu người nhận hoặc nội dung.');
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Không tìm thấy tài khoản người thuê.');
  const target = snap.data();
  const tokens = target.fcmTokens || [];
  let sent = 0;
  if (tokens.length) {
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      notification: { title: 'Thông báo từ chủ trọ', body: text },
      data: { url: 'https://dangthaivn.github.io/komati-rent/' },
      webpush: { fcmOptions: { link: 'https://dangthaivn.github.io/komati-rent/' } },
    });
    sent = res.successCount;
  }
  await db.collection('auditLogs').add({
    action: 'memberNotification', actorId: request.auth.uid,
    actorName: actor.displayName || actor.username || '',
    summary: `Gửi thông báo cho ${target.displayName || target.username || ''}: ${text}${sent ? '' : ' (chưa bật thông báo)'}`,
    createdAt: new Date().toISOString(),
  });
  return { sent };
});
