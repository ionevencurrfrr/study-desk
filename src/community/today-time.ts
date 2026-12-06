/** Minutes since local midnight for `date` in an IANA time zone. */
export function minutesInZone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute') + get('second') / 60;
}

export function hhmmToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** 24h "HH:MM" → "9:40 AM". */
export function clockLabel(value: string): string {
  const total = hhmmToMinutes(value);
  const h = Math.floor(total / 60), m = total % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Remaining whole minutes and elapsed fraction of a configured class window,
 * computed only from the server-provided start/end and the real clock.
 */
export function windowProgress(start: string, end: string, timeZone: string, now = new Date()) {
  const s = hhmmToMinutes(start), e = hhmmToMinutes(end), n = minutesInZone(now, timeZone);
  const remaining = Math.max(0, Math.ceil(e - n));
  const fraction = e > s ? Math.min(1, Math.max(0, (n - s) / (e - s))) : 0;
  return {remaining, fraction};
}

export function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function dueLabel(dueStatus: string, dueDate: string, dueTime: string | null): string {
  const time = dueTime ? ` · ${clockLabel(dueTime)}` : '';
  if (dueStatus === 'today') return `Due today${time}`;
  if (dueStatus === 'tomorrow') return `Due tomorrow${time}`;
  if (dueStatus === 'overdue') return `Was due ${dueDate}${time}`;
  const [y, m, d] = dueDate.split('-').map(Number);
  const label = y && m && d ? new Date(y, m - 1, d, 12).toLocaleDateString(undefined, {weekday: 'short', month: 'short', day: 'numeric'}) : dueDate;
  return `Due ${label}${time}`;
}
