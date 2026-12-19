import { useEffect } from 'react';
import { orderApi } from '../services/apiService';
import {
  getReminders, getSeenOrderIds, setSeenOrderIds, showNotification, registerServiceWorker,
} from '../utils/orderAlerts';

const POLL_MS = 45000;
const RESOLVED = new Set(['processing', 'shipped', 'delivered', 'cancelled', 'canceled', 'returned', 'refunded', 'completed']);

// Polls orders: notifies new orders and due "call back" reminders.
export default function useOrderAlerts(enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    registerServiceWorker();
    let stopped = false;

    const checkReminders = () => {
      const r = getReminders();
      let changed = false;
      Object.values(r).forEach((x) => {
        if (!x.notified && x.remindAt <= Date.now()) {
          showNotification(
            `📞 Rappeler le client — commande ${x.orderNumber}`,
            `${x.customer || ''} ${x.phone || ''}\nN'a pas répondu (${x.attempts} essai${x.attempts > 1 ? 's' : ''}). C'est l'heure de rappeler.`,
            `/orders/${x.id}`, `callback-${x.id}`,
          );
          x.notified = true; changed = true;
        }
      });
      if (changed) {
        localStorage.setItem('ms_callback_reminders', JSON.stringify(r));
        window.dispatchEvent(new Event('ms-reminders-changed'));
      }
    };

    const checkOrders = async () => {
      try {
        const res = await orderApi.getAll({}, { background: true });
        const list = Array.isArray(res) ? res : (res?.data || []);
        if (stopped || !list.length) return;
        // Order confirmed/rejected elsewhere (PC or another phone): drop its reminder here too
        const rem = getReminders();
        let cleaned = false;
        list.forEach((o) => {
          const k = String(o.id);
          const done = RESOLVED.has(String(o.status || '').toLowerCase())
            || ['confirmed', 'failed'].includes(o.phone_confirmation_status);
          if (rem[k] && done) { delete rem[k]; cleaned = true; }
        });
        if (cleaned) {
          localStorage.setItem('ms_callback_reminders', JSON.stringify(rem));
          window.dispatchEvent(new Event('ms-reminders-changed'));
        }
        const ids = list.map((o) => String(o.id));
        const seen = getSeenOrderIds();
        if (seen === null) { setSeenOrderIds(ids); return; } // first run: no flood
        const seenSet = new Set(seen);
        const fresh = list.filter((o) => !seenSet.has(String(o.id)));
        fresh.slice(0, 5).forEach((o) => {
          const total = o.total ?? o.total_amount;
          showNotification(
            `🛒 Nouvelle commande ${o.orderNumber || o.order_number || o.id}`,
            `${o.customerName || o.customer?.name || ''}${total ? ` — ${Number(total).toLocaleString('fr-DZ')} DA` : ''}\nÀ confirmer par téléphone.`,
            `/orders/${o.id}`, `order-${o.id}`,
          );
        });
        if (fresh.length) setSeenOrderIds([...seen, ...fresh.map((o) => String(o.id))]);
      } catch { /* offline or session expired: retry next tick */ }
    };

    checkOrders(); checkReminders();
    const a = setInterval(checkOrders, POLL_MS);
    const b = setInterval(checkReminders, 20000);
    const onVisible = () => { if (!document.hidden) { checkOrders(); checkReminders(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearInterval(a); clearInterval(b); document.removeEventListener('visibilitychange', onVisible); };
  }, [enabled]);
}
