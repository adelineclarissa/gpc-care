import assert from 'node:assert/strict';
import ICAL from 'ical.js';
import { googleCalendar, monthEvents } from '../google-calendar.js';

const fixture = new ICAL.Component(ICAL.parse([
  'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//GPC//Calendar test//EN',
  'BEGIN:VEVENT','UID:annual','DTSTART;VALUE=DATE:20261208','DTEND;VALUE=DATE:20261209',
  'RRULE:FREQ=YEARLY','SUMMARY:Birthday: Test','END:VEVENT',
  'BEGIN:VEVENT','UID:annual','RECURRENCE-ID;VALUE=DATE:20271208',
  'DTSTART;VALUE=DATE:20280102','DTEND;VALUE=DATE:20280103','SUMMARY:Birthday: Moved','END:VEVENT',
  'BEGIN:VEVENT','UID:timed','DTSTART:20271208T173000Z','DTEND:20271208T180000Z',
  'SUMMARY:Late timed event','END:VEVENT',
  'BEGIN:VEVENT','UID:span','DTSTART;VALUE=DATE:20271130','DTEND;VALUE=DATE:20271203',
  'SUMMARY:Retreat','END:VEVENT','END:VCALENDAR',''
].join('\r\n')));
assert.deepEqual(monthEvents(fixture,'2027-12'),[
  {date:'2027-12-01',summary:'Retreat'},
  {date:'2027-12-02',summary:'Retreat'},
  {date:'2027-12-09',summary:'Late timed event'}
]);
assert.deepEqual(monthEvents(fixture,'2028-01'),[{date:'2028-01-02',summary:'Birthday: Moved'}]);
if(process.argv.includes('--live')){
  const calendar=await googleCalendar();
  const events=Array.from({length:12},(_,index)=>monthEvents(calendar,'2027-'+String(index+1).padStart(2,'0'))).flat();
  assert.equal(events.length,80);
  assert.equal(events.filter(event=>event.summary.startsWith('Birthday:')).length,66);
  console.log('Verified 80 recurring Google Calendar events across 2027.');
}

