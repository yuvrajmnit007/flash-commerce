import { expiryIntervalMs } from '../config/reservations.js';
import { expireDueReservations } from '../services/reservations.js';

import { expireOrderHolds } from '../services/orderHolds.js';

export function startExpiryWorker() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const sweep of [expireDueReservations, expireOrderHolds]) {
        try { await sweep(); }
        catch (error) { console.error('Reservation expiry failed:', error.code || error.name); }
      }
    } finally { running = false; }
  };
  const timer = setInterval(tick, expiryIntervalMs);
  timer.unref();
  void tick(); // Recover persisted expired holds after a service restart.
  return () => clearInterval(timer);
}
