// Phone alerts: new orders + "client did not answer" call-back reminders.
// Reminders are stored on this device (localStorage), so each phone/PC keeps its own list.

const REMINDERS_KEY = 'ms_callback_reminders';
const SEEN_KEY = 'ms_seen_order_ids';

export function getReminders() {
  try { return JSON.parse(localStorage.getItem(REMINDERS_KEY) || '{}'); } catch { return {}; }
}

function saveReminders(r) {
  localStorage.setItem(REMINDERS_KEY, JSON.stringify(r));
  window.dispatchEvent(new Event('ms-reminders-changed'));
}

// minutes: delay before the reminder; 'tomorrow' = tomorrow 9:00
export function addNoAnswerReminder(order, minutes) {
  const r = getReminders();
  const id = String(order.id);
  let at;
  if (minutes === 'tomorrow') {
    const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); at = d.getTime();
  } else {
    at = Date.now() + minutes * 60000;
  }
  const prev = r[id];
  r[id] = {
    id,
    orderNumber: order.orderNumber || order.order_number || id,
    customer: order.customerName || order.customer?.name || [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(' ') || '',
    phone: order.customerPhone || order.customer?.phone || '',
    attempts: (prev?.attempts || 0) + 1,
    remindAt: at,
    notified: false,
  };
  saveReminders(r);
  return r[id];
}

export function removeReminder(id) {
  const r = getReminders();
  delete r[String(id)];
  saveReminders(r);
}

export function getSeenOrderIds() {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch { return null; }
}

export function setSeenOrderIds(ids) {
  localStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-500)));
}

let swReg = null;
let swListening = false;
export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return null;
  if (!swListening) {
    swListening = true;
    // Tap on a notification: the service worker asks the page to open the order
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'ms-open' && e.data.url) window.location.hash = '#' + e.data.url;
    });
  }
  try { swReg = await navigator.serviceWorker.register('./sw.js'); } catch { swReg = null; }
  return swReg;
}

export function notificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function askNotificationPermission() {
  if (!notificationsSupported()) return 'unsupported';
  const p = await Notification.requestPermission();
  if (p === 'granted') showNotification('MaxiStore', 'Les notifications sont activées ✅', '/orders');
  return p;
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.18);
    });
  } catch { /* no audio */ }
}

export async function showNotification(title, body, url, tag) {
  beep();
  if (!notificationsSupported() || Notification.permission !== 'granted') return false;
  const options = { body, tag, data: { url }, icon: './icon-192.png', badge: './icon-192.png', vibrate: [200, 100, 200], requireInteraction: true };
  try {
    const reg = swReg || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration());
    if (reg) { await reg.showNotification(title, options); return true; }
  } catch { /* fall back */ }
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); if (url) window.location.hash = '#' + url; n.close(); };
    return true;
  } catch { return false; }
}
