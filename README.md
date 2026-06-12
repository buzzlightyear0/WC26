# World Cup 2026 kèo lon

Ứng dụng web local-first chuyển từ workbook `WorldCup2026_BaiToanXacSuat.xlsx`.

## Chay local

Can Node.js 18+.

```powershell
npm start
```

Mở:

```text
http://localhost:5173
```

Neu port 5173 bi trung:

```powershell
$env:PORT=5180
npm start
```

Dữ liệu thật được tạo ở `data/state.json` trong lần chạy đầu tiên. File này được ignore để mỗi máy có state riêng.

## Cach dung

- Người chơi nhập tên của mình để đăng nhập. App giới hạn tối đa 12 tên đăng nhập; nếu nhập PIN trong lần đầu, PIN đó sẽ được gán cho tên đó trên máy local.
- Sau khi đăng nhập, người chơi có thể tự đổi tên trong khung “Tên của bạn”. BXH và các thông tin cược đều dùng tên đăng nhập, không dùng vị trí.
- Quản trị đăng nhập bằng PIN quản trị. Lần đầu tiên, PIN quản trị nhập vào sẽ được lưu.
- Quản trị nhập đội cho các trận knock-out, nhập kèo trước giờ bóng lăn, và nhập tỉ số sau trận.
- Người chơi chỉ đặt/xóa dự đoán khi trận còn mở và đã có kèo. Số lon hợp lệ: 1-4.
- BXH tính theo workbook: thắng cả `+1`, thắng nửa `+0.5`, hòa `0`, thua nửa `-0.5`, thua cả `-1`, nhân với số lon.

## Đồng bộ khi có internet

App dùng operation log. Mỗi máy lưu local trước, rồi đẩy/kéo thao tác với một URL đồng bộ chung.

1. Chọn một máy/server làm hub đồng bộ và chạy cùng app này.
2. Đảm bảo các máy khác truy cập được URL của hub, ví dụ `https://wc26.example.com` hoặc `http://192.168.1.10:5173`.
3. Trên từng máy: vào Quản trị, nhập “Địa chỉ đồng bộ”, bấm “Lưu đồng bộ”.
4. App tự đồng bộ mỗi 15 giây; có thể bấm “Đồng bộ ngay”.

Lưu ý: khi offline, app khóa cược dựa trên đồng hồ máy local và timestamp thao tác. Nếu cần chống gian lận chặt chẽ, nên bắt buộc đặt cược qua hub đồng bộ online với đồng hồ server.

## Kiem thu

```powershell
npm run verify
```

Script verify tạo state test riêng, kiểm API, scoring, seed 104 trận, luồng đăng ký người chơi theo tên, và static assets. Có thể thử browser screenshot bằng:

```powershell
$env:VERIFY_BROWSER=1
npm run verify
```
