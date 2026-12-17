importScripts('https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.5/firebase-messaging-compat.js');
firebase.initializeApp({
  apiKey: 'AIzaSyB-JZx44YPQ27hKSkEuPhmket8beHeXIuY',
  authDomain: 'komati-rent.firebaseapp.com',
  projectId: 'komati-rent',
  storageBucket: 'komati-rent.firebasestorage.app',
  messagingSenderId: '1004186016281',
  appId: '1:1004186016281:web:431b8179187e69b537e888',
});
const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || 'KOMATI Rent';
  self.registration.showNotification(title, {
    body: payload.notification?.body || '',
    icon: 'icons/icon-192.png',
    data: { url: payload.data?.url || './' },
  });
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || './'));
});
