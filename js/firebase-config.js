// Cấu hình Web app của Firebase Project riêng KOMATI Rent (komati-rent).
// Đây là cấu hình công khai phía trình duyệt, không phải khóa bí mật.
// Tuyệt đối không dùng cấu hình Firebase của KOMATI.
export const firebaseConfig = {
  apiKey: 'AIzaSyB-JZx44YPQ27hKSkEuPhmket8beHeXIuY',
  authDomain: 'komati-rent.firebaseapp.com',
  projectId: 'komati-rent',
  storageBucket: 'komati-rent.firebasestorage.app',
  messagingSenderId: '1004186016281',
  appId: '1:1004186016281:web:431b8179187e69b537e888',
};

export const isFirebaseConfigured = !Object.values(firebaseConfig).some((value) =>
  String(value).includes('YOUR_'),
);
