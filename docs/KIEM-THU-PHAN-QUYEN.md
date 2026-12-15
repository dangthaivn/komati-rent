# Kịch bản kiểm thử phân quyền chéo — nghiệm thu Phase 1

Mục tiêu: chứng minh **Người thuê A không xem/sửa được dữ liệu của Người thuê B**, kể cả khi cố đổi mã phòng/hợp đồng, và Admin vẫn quản lý được toàn bộ.

## Chuẩn bị dữ liệu

Đăng nhập Admin và tạo:

| Dữ liệu | Phòng A | Phòng B |
|---|---|---|
| Phòng | `P101` | `P102` |
| Người đại diện | Nguyễn Văn An | Trần Thị Bình |
| Hợp đồng | Đang hiệu lực, hết hạn trong 30 ngày | Đang hiệu lực, hết hạn sau 30 ngày |
| Tài khoản | `tenant1` | `tenant2` |
| Mật khẩu tạm | Tự đặt, ghi lại để test | Tự đặt, ghi lại để test |

Ghi lại từ Firestore Console: `roomId` của P101/P102, `contractId` của hai hợp đồng, `uid` của `tenant1`/`tenant2`. Các mã này dùng cho bước kiểm thử IDOR.

## A. Kiểm thử Admin

- [ ] Admin thấy Dashboard, Phòng, Hợp đồng, Người ở, Tài khoản, Cài đặt.
- [ ] Dashboard hiện đúng tổng phòng, phòng đang thuê/trống/bảo trì, số người đang ở.
- [ ] Dashboard cảnh báo đúng **1 hợp đồng sắp hết hạn trong 30 ngày** là P101.
- [ ] Admin thêm/sửa phòng, lọc Trống/Đang thuê/Bảo trì.
- [ ] Admin ký hợp đồng cho phòng trống; phòng tự chuyển sang Đang thuê.
- [ ] Admin thêm người ở thứ hai vào P101; không thêm vượt số người tối đa.
- [ ] Admin thanh lý một hợp đồng thử; app tính đúng điện/nước cuối kỳ, khấu trừ, hoàn cọc hoặc thu thêm; phòng trở về Trống; hợp đồng cũ vẫn còn trong lịch sử.

## B. Đổi mật khẩu lần đầu

1. Đăng xuất Admin, đăng nhập `tenant1` bằng mật khẩu tạm.
2. Kiểm tra app **không vào thẳng trang phòng**, mà hiện màn hình “Đổi mật khẩu lần đầu”.
3. Nhập hai mật khẩu mới không khớp → app báo lỗi, không cho vào.
4. Đổi mật khẩu đúng → vào được trang “Phòng của tôi” P101.
5. Đăng xuất, đăng nhập lại bằng mật khẩu tạm cũ → phải thất bại.
6. Đăng nhập bằng mật khẩu mới → thành công và không còn bị nhắc đổi mật khẩu.

Kết quả mong đợi: đạt cả 6 bước.

## C. Người thuê A chỉ thấy phòng A

Đăng nhập `tenant1`:

- [ ] Chỉ thấy phòng P101, người ở P101 và hợp đồng P101.
- [ ] Không thấy menu Tổng quan, Quản lý phòng, Tài khoản, Cài đặt của Admin.
- [ ] Không thấy tên, số điện thoại, hợp đồng hoặc tiền cọc của Trần Thị Bình/P102 ở bất kỳ màn hình nào.
- [ ] Tab Hóa đơn/Báo hỏng chỉ hiện thông báo Phase 2/Phase 3, không hiện dữ liệu phòng khác.

Đăng nhập `tenant2` và kiểm tra ngược lại với P102.

## D. Kiểm thử IDOR bằng Firestore Rules Playground

Firebase Console → Firestore Database → **Rules** → **Rules Playground**.

Chọn loại mô phỏng **Get**, đăng nhập mô phỏng bằng UID của `tenant1`, rồi thử từng đường dẫn:

| Đường dẫn thử | Kết quả bắt buộc |
|---|---|
| `/rooms/{roomId_P101}` | Cho phép |
| `/rooms/{roomId_P102}` | **Từ chối** |
| `/contracts/{contractId_P101}` | Cho phép |
| `/contracts/{contractId_P102}` | **Từ chối** |
| `/users/{uid_tenant1}` | Cho phép |
| `/users/{uid_tenant2}` | **Từ chối** |
| `/settings/general` | Cho phép đọc |
| `/auditLogs/{bất_kỳ}` | **Từ chối** |

Tiếp tục mô phỏng **Update** bằng UID `tenant1`:

| Thao tác thử | Kết quả bắt buộc |
|---|---|
| Sửa `rooms/{roomId_P101}` đổi giá thuê | **Từ chối** |
| Sửa `contracts/{contractId_P101}` đổi tiền cọc | **Từ chối** |
| Sửa `users/{uid_tenant1}` đổi `role` thành `admin` | **Từ chối** |
| Sửa `users/{uid_tenant1}` đổi `roomId` sang P102 | **Từ chối** |
| Chỉ sửa `mustChangePassword=false` trên hồ sơ của mình | Cho phép |

Mô phỏng **List** collection `rooms`, `users`, `contracts` bằng UID `tenant1` phải bị từ chối đối với danh sách toàn bộ; app người thuê chỉ truy vấn dữ liệu có `roomId` của chính mình.

## E. Khóa, đặt lại mật khẩu và xóa tài khoản

1. Admin khóa `tenant2`.
2. Đăng nhập `tenant2` → phải thất bại hoặc bị đưa ra ngoài với thông báo tài khoản bị khóa.
3. Admin mở khóa `tenant2` → đăng nhập lại được.
4. Admin đặt lại mật khẩu tạm cho `tenant2`.
5. Mật khẩu cũ không dùng được; mật khẩu tạm mới đăng nhập được và bị bắt đổi mật khẩu lần đầu.
6. Tạo một tài khoản thử thứ ba, xóa tài khoản đó; tài khoản thử không đăng nhập được nữa, nhưng hợp đồng/lịch sử phòng không bị xóa.

## F. Kiểm thử không đăng nhập

- [ ] Mở app khi chưa đăng nhập chỉ thấy màn hình đăng nhập, không thấy dữ liệu phòng.
- [ ] Nhập sai mật khẩu nhiều lần: app báo lỗi rõ ràng, không lộ thông tin tài khoản có tồn tại hay không ngoài thông báo sai thông tin đăng nhập.
- [ ] Không có nút tự đăng ký tài khoản.

## Tiêu chí đạt để sang Phase 2

Chỉ sang Phase 2 khi **toàn bộ mục B, C, D đạt**, đặc biệt:

- `tenant1` không đọc được bất kỳ document nào của P102.
- `tenant1` không tự nâng quyền Admin, không tự đổi phòng, không sửa hợp đồng/giá thuê.
- Admin khóa tài khoản có hiệu lực thật trên Firebase Auth, không chỉ ẩn trên giao diện.
