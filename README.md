# KOMATI Rent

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

## Phase 2 + 3 (đã hoàn thiện)

- Admin đổi mật khẩu có xác thực lại mật khẩu cũ.
- Cài đặt đơn giá điện/nước, phí dịch vụ/rác/wifi, ngày chốt số, ngân hàng VietQR (BIN + số tài khoản + chủ tài khoản).
- Chốt điện nước hàng loạt, chỉ số cũ tự lấy tháng trước; ID hóa đơn cố định `roomId_YYYY-MM` chống trùng phòng/tháng; chỉ số mới nhỏ hơn cũ bị chặn trừ khi tích Thay đồng hồ + ghi chú.
- Thu tiền toàn bộ/một phần, công nợ tự tính, VietQR đúng số tiền/nội dung ở Admin và Người thuê, in phiếu thu A4/A5, sửa/xóa giao dịch thu.
- Dashboard biểu đồ doanh thu 6 tháng + tỷ trọng tiền phòng/điện/nước.
- Báo hỏng kèm ảnh tự nén trên trình duyệt xuống dưới 800KB trước khi lên Storage; Admin cập nhật Chờ tiếp nhận → Đang sửa → Hoàn thành + chi phí.
- Audit log ghi phía máy chủ (Cloud Functions triggers) cho hóa đơn/thu tiền/hợp đồng/tài khoản; xuất báo cáo Excel (.xls) và PDF (in).
- Cài đặt có công cụ xóa dữ liệu mẫu P101/P102/P103/tenant1/tenant2 trước khi nhập dữ liệu thật.

## Chạy thử giao diện

Mở thư mục bằng một máy chủ tĩnh, ví dụ:

```bash
python3 -m http.server 8000
```

Rồi mở `http://localhost:8000`. App không có chế độ DEMO và không chứa mật khẩu cứng; cần điền Firebase config thật trong `js/firebase-config.js` mới đăng nhập được.

## Triển khai thật

Bản thật: https://dangthaivn.github.io/komati-rent/ · Firebase Project `komati-rent` (asia-southeast1, Functions maxInstances 2). Trước go-live: đổi mật khẩu Admin, nhập thông tin ngân hàng VietQR trong Cài đặt, rồi dùng nút Xóa dữ liệu mẫu.
