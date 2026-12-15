# Hướng dẫn cấu hình Firebase — KOMATI Rent Phase 1

> Project Firebase này phải **riêng hoàn toàn**, không dùng project KOMATI.
> Không chia sẻ mật khẩu Admin, không đưa file khóa tài khoản dịch vụ lên GitHub.

## 1. Tạo Firebase Project riêng

1. Vào Firebase Console → **Add project**.
2. Đặt tên, ví dụ `komati-rent`.
3. Có thể tắt Google Analytics.
4. Nâng cấp gói **Blaze** để dùng Cloud Functions và Storage.
5. Vào Google Cloud Billing → tạo **Budget alert** (cảnh báo ngân sách), ví dụ 100.000đ/tháng. Cảnh báo ngân sách chỉ gửi email, không tự dừng dịch vụ; giới hạn chi phí chính trong code là `maxInstances: 2`.

## 2. Bật Authentication

1. Firebase Console → **Authentication** → **Get started**.
2. Tab **Sign-in method** → bật **Email/Password**.
3. Không bật đăng ký công khai trong app. App không có màn hình tự đăng ký.
4. Tab **Users** → **Add user** để tạo Admin đầu tiên:
   - Email: `admin@komatirent.local`
   - Mật khẩu: mật khẩu mạnh do chủ trọ tự đặt.
5. Sao chép **User UID** của Admin, dùng ở bước tạo hồ sơ Admin bên dưới.

Tên đăng nhập trong app được đổi thành email nội bộ theo quy ước:

- `admin` → `admin@komatirent.local`
- `0901000001` → `0901000001@komatirent.local`
- Nếu nhập email thật có dấu `@`, app giữ nguyên email đó.

## 3. Tạo Firestore Database

1. Firebase Console → **Firestore Database** → **Create database**.
2. Chọn **Production mode**.
3. Chọn vị trí **`asia-southeast1` (Singapore)**. Vị trí này không đổi được sau khi tạo.
4. Tạo collection `users`, tạo document có **Document ID đúng bằng User UID của Admin**, với các field:

| Field | Kiểu | Giá trị |
|---|---|---|
| `username` | string | `admin` |
| `email` | string | `admin@komatirent.local` |
| `displayName` | string | `Chủ trọ` |
| `role` | string | `admin` |
| `status` | string | `active` |
| `mustChangePassword` | boolean | `false` |

Không tạo thêm field mật khẩu trong Firestore. Mật khẩu chỉ nằm trong Firebase Authentication.

## 4. Đăng ký Web app và điền cấu hình

1. Project settings → **Your apps** → biểu tượng Web `</>`.
2. Đặt tên `komati-rent-web`, không cần Firebase Hosting nếu dùng GitHub Pages.
3. Sao chép `firebaseConfig`.
4. Mở `js/firebase-config.js`, thay toàn bộ giá trị `YOUR_...` bằng cấu hình thật.
5. App không có chế độ DEMO; sau khi điền đúng mới đăng nhập Firebase thật được.

`apiKey` của Firebase Web không phải mật khẩu bí mật; quyền truy cập dữ liệu do Authentication + Security Rules quyết định. Tuy vậy, nên giới hạn API key theo tên miền GitHub Pages trong Google Cloud Console sau khi có link chính thức.

## 5. Publish Security Rules

Cách dùng Firebase CLI:

```bash
npm install -g firebase-tools
firebase login
cp .firebaserc.example .firebaserc
# sửa YOUR_FIREBASE_PROJECT_ID trong .firebaserc
firebase deploy --only firestore:rules,storage
```

Hoặc dán thủ công:

- Nội dung `firestore.rules` vào Firestore Database → **Rules** → Publish.
- Nội dung `storage.rules` vào Storage → **Rules** → Publish.

Không dùng rule kiểu `allow read, write: if request.auth != null`, vì người thuê đã đăng nhập sẽ đọc được dữ liệu phòng khác.

## 6. Bật Storage

1. Firebase Console → **Storage** → **Get started**.
2. Chọn cùng khu vực Singapore nếu được hỏi.
3. Publish `storage.rules`.
4. Ảnh báo hỏng Phase 3 sẽ lưu theo đường dẫn `maintenance/{roomId}/{uid}/{fileName}`, tối đa 5 MB, chỉ JPG/PNG/WebP.

## 7. Deploy Cloud Functions

Cloud Functions dùng để Admin tạo/khóa/mở khóa/đặt lại mật khẩu/xóa tài khoản người thuê. Client không tự làm các thao tác này.

```bash
cd functions
npm install
cd ..
firebase deploy --only functions
```

Cấu hình kiểm soát chi phí đã có trong `functions/index.js`:

```js
setGlobalOptions({
  region: 'asia-southeast1',
  maxInstances: 2,
  memory: '256MiB',
  timeoutSeconds: 30,
  concurrency: 10,
});
```

Mỗi function cũng khai báo riêng `maxInstances: 2`. Không tăng số này nếu chưa có nhu cầu thật.

## 8. Đưa app lên GitHub Pages

1. Tạo repo riêng, ví dụ `komati-rent`.
2. Đẩy toàn bộ thư mục app lên repo, trừ `.firebaserc` nếu không muốn công khai project ID.
3. Repo → **Settings** → **Pages** → Source: branch `main`, thư mục `/ (root)`.
4. Mở link GitHub Pages, đăng nhập `admin` bằng mật khẩu Admin đã tạo.
5. Vào **Cài đặt** nhập tên nhà trọ, đơn giá điện/nước và phí dịch vụ mặc định.
6. Tạo phòng → ký hợp đồng → vào **Tài khoản** cấp tài khoản người thuê.

## 9. Cấu trúc 9 collection

| Collection | Nội dung |
|---|---|
| `users` | Hồ sơ Admin/người thuê, vai trò, phòng, hợp đồng, trạng thái, cờ đổi mật khẩu đầu |
| `rooms` | Phòng, giá, diện tích, trạng thái, hợp đồng hiện tại |
| `occupants` | Người ở, CCCD đã che, ngày vào/ra |
| `contracts` | Hợp đồng, cọc, đơn giá, chỉ số đầu/cuối, kết quả thanh lý |
| `invoices` | Hóa đơn tháng (Phase 2) |
| `payments` | Các lần thu tiền (Phase 2) |
| `maintenanceTickets` | Phiếu báo hỏng (Phase 3) |
| `settings` | Cấu hình nhà trọ, document `general` |
| `auditLogs` | Nhật ký thao tác nhạy cảm, client không sửa/xóa được |

## 10. Kiểm tra nhanh sau triển khai

- [ ] Đăng nhập Admin thành công bằng Firebase thật.
- [ ] Tạo được phòng trống và ký hợp đồng; phòng tự chuyển `Đang thuê`.
- [ ] Dashboard báo hợp đồng hết hạn trong 30 ngày.
- [ ] Cấp được tài khoản người thuê; lần đầu đăng nhập bị yêu cầu đổi mật khẩu.
- [ ] Khóa tài khoản người thuê thì tài khoản đó không vào được nữa.
- [ ] Hoàn thành kịch bản trong `docs/KIEM-THU-PHAN-QUYEN.md` trước Phase 2.
