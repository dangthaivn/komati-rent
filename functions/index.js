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
    throw new HttpsError('permission-denied', 'Chỉ Admin chủ trọ mới được thực hiện thao tác này.');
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
  if (typeof password !== 'string' || password.length < 6) {
    throw new HttpsError('invalid-argument', 'Mật khẩu tạm phải có ít nhất 6 ký tự.');
  }
}

async function writeAudit(actorUid, action, targetId, summary) {
  await db.collection('auditLogs').add({
    actorUid,
    actorRole: 'admin',
    action,
    targetType: 'users',
    targetId,
    summary,
    createdAt: FieldValue.serverTimestamp(),
  });
}

exports.createTenantAccount = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { username, password, displayName, phone, roomId, contractId } = request.data || {};
  requirePassword(password);
  if (!displayName || !roomId) {
    throw new HttpsError('invalid-argument', 'Thiếu họ tên người thuê hoặc phòng.');
  }

  const roomSnap = await db.collection('rooms').doc(roomId).get();
  if (!roomSnap.exists) throw new HttpsError('not-found', 'Không tìm thấy phòng.');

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
    await auth.setCustomUserClaims(userRecord.uid, { role: 'tenant', roomId });
    await db.collection('users').doc(userRecord.uid).set({
      username: String(username).trim().toLowerCase(),
      email,
      displayName: String(displayName).trim(),
      phone: String(phone || '').trim(),
      role: 'tenant',
      status: 'active',
      roomId,
      contractId: contractId || null,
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
    `Cấp tài khoản ${username} cho phòng ${roomSnap.data().code || roomId}`);
  return { uid: userRecord.uid };
});

exports.setTenantAccountStatus = onCall(FUNCTION_OPTIONS, async (request) => {
  await requireAdmin(request);
  const { uid, status } = request.data || {};
  if (!uid || !['active', 'locked'].includes(status)) {
    throw new HttpsError('invalid-argument', 'Thiếu tài khoản hoặc trạng thái không hợp lệ.');
  }
  const profileSnap = await db.collection('users').doc(uid).get();
  if (!profileSnap.exists || profileSnap.data().role !== 'tenant') {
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
  if (!profileSnap.exists || profileSnap.data().role !== 'tenant') {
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
  if (!profileSnap.exists || profileSnap.data().role !== 'tenant') {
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
async function serverAudit(action, targetType, targetId, data, summary) {
  await db.collection('auditLogs').add({
    actorUid: data?.updatedBy || data?.createdBy || data?.deletedBy || 'server',
    actorRole: 'admin', action, targetType, targetId, summary,
    createdAt: FieldValue.serverTimestamp(),
  });
}
const auditTrigger = (collection, action, summarize) => ({
  created: onDocumentCreated({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const data = event.data?.data() || {};
    await serverAudit(`${action}.create`, collection, event.params.id, data, summarize(data, event.params.id));
  }),
  updated: onDocumentUpdated({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const before = event.data?.before?.data() || {};
    const after = event.data?.after?.data() || {};
    const label = collection === 'contracts' && before.status !== 'ended' && after.status === 'ended'
      ? 'contract.liquidate' : `${action}.update`;
    await serverAudit(label, collection, event.params.id, after, summarize(after, event.params.id));
  }),
  deleted: onDocumentDeleted({ document: `${collection}/{id}`, ...FUNCTION_OPTIONS }, async (event) => {
    const data = event.data?.data() || {};
    await serverAudit(`${action}.delete`, collection, event.params.id, data, summarize(data, event.params.id));
  }),
});
const invoiceAudit = auditTrigger('invoices', 'invoice', (d, id) => `Hóa đơn ${id} kỳ ${d.period || ''} tổng ${d.total || 0} đã thu ${d.paidAmount || 0}`);
exports.auditInvoiceCreated = invoiceAudit.created;
exports.auditInvoiceUpdated = invoiceAudit.updated;
exports.auditInvoiceDeleted = invoiceAudit.deleted;
const paymentAudit = auditTrigger('payments', 'payment', (d, id) => `Thu tiền ${id} hóa đơn ${d.invoiceId || ''} số tiền ${d.amount || 0}`);
exports.auditPaymentCreated = paymentAudit.created;
exports.auditPaymentUpdated = paymentAudit.updated;
exports.auditPaymentDeleted = paymentAudit.deleted;
const contractAudit = auditTrigger('contracts', 'contract', (d, id) => `Hợp đồng ${id} phòng ${d.roomId || ''} trạng thái ${d.status || ''}`);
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
