function orderSlotEndMs(startMs, durationMinutes) {
  if (durationMinutes === undefined || durationMinutes === null) return startMs;
  const minutes = Number(durationMinutes);
  if (!Number.isFinite(minutes)) return Infinity;
  return startMs + minutes * 60 * 1000;
}

module.exports = { orderSlotEndMs };
