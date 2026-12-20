function integerSetting(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}
export const reservationTtlSeconds = integerSetting('RESERVATION_TTL_SECONDS', 300, 1, 3600);
export const expiryIntervalMs = integerSetting('RESERVATION_SWEEP_INTERVAL_MS', 5000, 100, 60000);
