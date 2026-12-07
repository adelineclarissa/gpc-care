import ICAL from 'ical.js';
import { readFile } from 'node:fs/promises';

export const googleCalendarSecret = '/data/.gpc-google-calendar-url';
const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.CRM_TIMEZONE || 'Asia/Jakarta' });
let calendarRequest, refreshAt = 0;

async function fetchCalendar() {
  const url = new URL((await readFile(googleCalendarSecret, 'utf8')).trim());
  if (url.origin !== 'https://calendar.google.com' || url.username || url.password
    || !/^\/calendar\/ical\/[^/]+\/private-[^/]+\/basic\.ics$/.test(url.pathname)) {
    throw new Error('Invalid Google Calendar configuration');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Google Calendar returned an error');
  const calendar = new ICAL.Component(ICAL.parse(await response.text()));
  if (calendar.name !== 'vcalendar') throw new Error('Invalid Google Calendar response');
  return calendar;
}

export function googleCalendar() {
  if (!calendarRequest || Date.now() >= refreshAt) {
    refreshAt = Infinity;
    calendarRequest = fetchCalendar().then(calendar => {
      refreshAt = Date.now() + 60_000;
      return calendar;
    }, () => {
      refreshAt = Date.now() + 10_000;
      throw Object.assign(new Error('Google Calendar is temporarily unavailable.'), { status: 502 });
    });
  }
  return calendarRequest;
}

function eventDay(time) {
  return time.isDate || time.zone === ICAL.Timezone.localTimezone
    ? time.toString().slice(0, 10)
    : formatter.format(time.toJSDate());
}

export function monthEvents(calendar, month) {
  const from = month + '-01';
  const year = Number(month.slice(0, 4)), number = Number(month.slice(5));
  const until = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  const events = [];
  const components = calendar.getAllSubcomponents('vevent');
  const exceptions = new Map();
  for (const component of components) {
    const recurrenceId = component.getFirstPropertyValue('recurrence-id');
    if (!recurrenceId) continue;
    const uid = component.getFirstPropertyValue('uid');
    if (!exceptions.has(uid)) exceptions.set(uid, new Set());
    exceptions.get(uid).add(recurrenceId.toString());
  }
  function append(event, start, end) {
    const first = eventDay(start);
    const lastMoment = end.clone();
    if (!end.isDate) lastMoment.adjust(0, 0, 0, -1);
    const last = eventDay(lastMoment);
    const inclusiveEnd = end.isDate
      ? new Date(Date.parse(last) - 86400000).toISOString().slice(0, 10)
      : last;
    for (let date = first < from ? from : first; date < until && date <= (inclusiveEnd < first ? first : inclusiveEnd);
      date = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10)) {
      events.push({ date, summary: event.summary || 'Untitled event' });
    }
  }
  for (const component of components) {
    if (component.getFirstPropertyValue('status') === 'CANCELLED' || !component.hasProperty('dtstart')) continue;
    const event = new ICAL.Event(component, { exceptions: [] });
    if (!event.isRecurring() || event.isRecurrenceException()) {
      append(event, event.startDate, event.endDate);
      continue;
    }
    const iterator = event.iterator();
    const ignored = exceptions.get(event.uid);
    for (let start = iterator.next(); start && eventDay(start) < until; start = iterator.next()) {
      if (ignored?.has(start.toString())) continue;
      const end = start.clone();
      end.addDuration(event.duration);
      append(event, start, end);
    }
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.summary.localeCompare(b.summary));
}

