// Расчёт свободного времени мастера на конкретный день.
import { config } from './config.js';
import { toMin, fromMin, weekdayOf, addDays } from './util.js';

const DAY = 24 * 60;

/**
 * Возвращает сетку времени на день.
 * slots: [{ time: '10:00', free: true|false }] — прошедшее время и перерыв не показываются.
 * Занятые (кем-то забронированные) слоты показываются с free:false.
 *
 * Ночная смена: если в графике конец позже 24:00 (например «26:00» = 02:00 ночи),
 * то время после полуночи относится к следующему календарному дню.
 * Поэтому день состоит из двух частей: «хвост» вчерашней смены (с 00:00) и своя смена.
 * Запись никогда не переходит через полночь — так она остаётся в одном дне.
 */
export function daySlots(db, masterId, date, duration, now, excludeBookingId = null) {
  if (date < now.date) return { working: false, slots: [] };
  const isOff = (d) => !!db.one('SELECT 1 AS x FROM days_off WHERE master_id = ? AND date = ?', masterId, d);
  const schOf = (d) => db.one('SELECT * FROM schedule WHERE master_id = ? AND weekday = ?', masterId, weekdayOf(d));

  const parts = []; // [{ s, e, bs, be }] в минутах этого дня
  const prevDate = addDays(date, -1);
  const prev = schOf(prevDate);
  let prevLoc = '';
  if (prev && toMin(prev.end) > DAY && !isOff(prevDate)) {
    const shift = (x) => (x ? toMin(x) - DAY : null);
    parts.push({ s: 0, e: toMin(prev.end) - DAY, bs: shift(prev.break_start), be: shift(prev.break_end) });
    prevLoc = prev.location || '';
  }
  const own = schOf(date);
  const sch = own && !isOff(date) ? own : null;
  if (sch) {
    parts.push({
      s: toMin(sch.start), e: Math.min(toMin(sch.end), DAY),
      bs: sch.break_start ? toMin(sch.break_start) : null, be: sch.break_end ? toMin(sch.break_end) : null,
    });
  }
  if (!parts.length) return { working: false, slots: [] };

  const busy = db
    .all("SELECT start, end FROM bookings WHERE master_id = ? AND date = ? AND status <> 'cancelled' AND id <> ?", masterId, date, excludeBookingId ?? 0)
    .map((b) => [toMin(b.start), toMin(b.end)]);

  const slots = [];
  for (const p of parts) {
    for (let t = p.s; t + duration <= p.e; t += config.slotStep) {
      if (p.bs != null && p.be != null && t < p.be && t + duration > p.bs) continue; // перерыв
      if (date === now.date && t <= now.minutes) continue; // уже прошло
      const free = !busy.some(([bS, bE]) => t < bE && t + duration > bS);
      slots.push({ time: fromMin(t), free });
    }
  }
  return {
    working: true,
    start: sch?.start ?? null,
    end: sch?.end ?? null,
    break_start: sch?.break_start ?? null,
    break_end: sch?.break_end ?? null,
    location: (sch ? sch.location : prevLoc) || '',
    slots,
  };
}
