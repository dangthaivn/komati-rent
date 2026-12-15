# KOMATI Rent — Phase 1

PWA standalone tiếng Việt cho chủ trọ (Admin) và người thuê (Tenant), tách biệt hoàn toàn với KOMATI.

## Đã làm trong Phase 1

- Đăng nhập Admin/Người thuê, không mở tự đăng ký.
- Người thuê bắt buộc đổi mật khẩu tạm ở lần đăng nhập đầu tiên.
- Dashboard: tổng phòng, đang thuê/trống/bảo trì, tỷ lệ lấp đầy, số người đang ở, doanh thu dự kiến, cảnh báo hợp đồng sắp hết hạn trong 30 ngày.
- Quản lý phòng dạng lưới, lọc trạng thái, tìm mã phòng, chi tiết phòng.
- Quản lý người ở, thêm/bớt người trong phòng, CCCD chỉ lưu dạng đã che.
- Ký hợp đồng mới cho phòng trống; phòng tự chuyển sang Đang thuê.
- Thanh lý hợp đồng: chỉ số điện/nước cuối kỳ, khấu trừ, tự tính hoàn cọc/thu thêm, giữ lịch sử, gợi ý khóa tài khoản người thuê.
- Admin cấp/khóa/mở khóa/đặt lại mật khẩu/xóa tài khoản người thuê qua Cloud Functions.
- Firestore Rules chống IDOR: người thuê chỉ đọc dữ liệu đúng `roomId` của mình.
- Cloud Functions giới hạn `maxInstances: 2`, region `asia-southeast1`, để kiểm soát chi phí Blaze.
- Cấu trúc đủ 9 collection: `users`, `rooms`, `occupants`, `contracts`, `invoices`, `payments`, `maintenanceTickets`, `settings`, `auditLogs`.

## Chưa làm (đúng lộ trình)

- Phase 2: chốt điện nước, hóa đơn tháng, thu tiền một phần/toàn bộ, QR chuyển khoản, in phiếu thu, biểu đồ doanh thu.
- Phase 3: báo hỏng kèm ảnh, theo dõi sửa chữa, nhắc hạn đóng tiền, xuất báo cáo.

## Chạy thử giao diện

Mở thư mục bằng một máy chủ tĩnh, ví dụ:

```bash
python3 -m http.server 8000
```

Rồi mở `http://localhost:8000`. App không có chế độ DEMO và không chứa mật khẩu cứng; cần điền Firebase config thật trong `js/firebase-config.js` mới đăng nhập được.

## Triển khai thật

Đọc `docs/HUONG-DAN-FIREBASE.md`, sau đó nghiệm thu bằng `docs/KIEM-THU-PHAN-QUYEN.md` trước khi sang Phase 2.
