import {icon} from './icons.js';
import * as motion from './motion.js';

const root=document.querySelector('#app');
const dialog=document.querySelector('#dialog');
let memberQuery='';
let followupQuery='';
let followupSort='conversation', followupDirection=-1;
let memberFilters={};
const memberFilterLabel=()=>{
  const count=Object.values(memberFilters).filter(Boolean).length;
  return count ? `Filters (${count})` : 'Filters';
};
const routes={dashboard:['Dashboard','dashboard'],members:['Members','users'],attendance:['Attendance','checklist'],followups:['Follow-ups','heart'],birthdays:['Birthdays','cake'],calendar:['Calendar','calendar'],settings:['Settings','settings']};
const memberOptionKeys=['gender','maritalStatus','membershipStatus'];
const defaultMemberOptions={
  gender:['Male','Female'],
  maritalStatus:['Single','Menikah','Cerai','Janda/duda'],
  membershipStatus:[
    'MEMBER - Active',
    'MEMBER - Inactive - In Transition',
    'MEMBER - Inactive - Need to Confirm',
    'MEMBER - Non Communicant',
    'NON MEMBER',
    'NON MEMBER - NEW',
    'Pindah/Keluar',
  ],
};
let state, attendanceMonth, calendarOffset=0, followupFilter='all', toastTimer, busy=false, installPrompt;
const esc=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const date=(value,options={month:'short',day:'numeric'})=>value ? new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...options}).format(new Date(value+'T12:00:00Z')) : '—';
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !isNaN(Date.parse(value)) && new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
const uid=()=>crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
const member=id=>state.members.find(m=>m.id===id);
const owner=id=>state.users.find(u=>u.id===id)?.name || (id?.startsWith('member:') ? member(id.slice(7))?.name : '') || 'Unassigned';
const sorted=()=>[...state.attendance].sort((a,b)=>a.date.localeCompare(b.date));
const count=a=>a?.sample ?? a?.present.length ?? 0;
const status=f=>f.status!=='Complete' && f.due && f.due<state.today ? 'Overdue' : f.status==='Overdue' ? 'Open' : f.status;
const pill=s=>`<span class="pill ${s.toLowerCase().replaceAll(' ','-')}">${esc(s)}</span>`;
const avatar=(person={})=>{
  const initials=(person.name || '?').trim().split(/\s+/).slice(0,2).map(n=>n[0]).join('');
  const colors=[person.bg,person.ink].map(c=>/^#[0-9a-f]{6}$/i.test(c || '') ? c : '');
  return `<span class="avatar" ${colors.every(Boolean)?`style="--avatar-bg:${colors[0]};--avatar-ink:${colors[1]}"`:''}>${esc(initials)}</span>`;
};
const btn=(label,action,symbol='',kind='button',id='')=>`<button type="button" class="${kind}" data-action="${action}" data-id="${esc(id)}">${symbol?icon(symbol,16):''}${esc(label)}</button>`;
const personLink=m=>m ? `<button type="button" class="person-link" data-action="member" data-id="${esc(m.id)}">${esc(m.name)}</button>` : 'Unknown member';
const brand=(showName=true)=>`<div class="brand"><span class="brand-logo" role="img" aria-label="Gospel Providence Church"></span>${showName?'<strong>GPC Care</strong>':''}</div>`;
const pageTitle=(title,subtitle,action='',extra='')=>`<header class="page-title">
  ${extra}<div class="page-heading">
    <button type="button" class="icon-button mobile-menu" aria-label="Open navigation" data-action="menu">${icon('menu',18)}</button>
    <h1>${esc(title)}</h1>
    <div class="header-actions">${action}<button type="button" class="icon-button" data-action="notifications" aria-label="Notifications">${icon('bell',18)}${openTasks().length||birthdays(7).length||anniversaries(7).length?'<i class="bell-dot"></i>':''}</button></div>
  </div><p>${esc(subtitle)}</p>
</header>`;
const empty=message=>`<p class="empty">${esc(message)}</p>`;
const menu=(keys,label,current)=>`<div class="nav-group"><div class="nav-caption">${label}</div>${keys.map(key=>`<button class="nav-item ${key===current?'active':''}" ${key===current?'aria-current="page"':''} data-action="go" data-id="${key}">${icon(routes[key][1],18)}${routes[key][0]}</button>`).join('')}</div>`;
let oldestFirst=false;
const route=()=>Object.hasOwn(routes,location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard';
const memberPageHash=(id,care=false)=>'#members/'+encodeURIComponent(id)+(care?'/care':'');
function currentMemberPage(){
  const match=location.hash.match(/^#members\/([^/]+)(\/care(?:\/(conversations|upcoming))?)?$/);
  if(!match)return null;
  try{return {id:decodeURIComponent(match[1]),care:Boolean(match[2]),section:match[3]};}catch{return null;}
}
function navigate(key){if(location.hash==='#'+key) render();else location.hash=key;}
function layout(key,html){
  root.innerHTML=`<div class="layout"><button class="overlay" data-action="menu" aria-label="Close navigation"></button><aside class="sidebar">${brand(false)}<nav aria-label="Main navigation">${menu(['dashboard','followups','members','attendance','calendar'],'WORKSPACE',key)}${menu(['settings'],'PREFERENCES',key)}</nav><div class="sidebar-footer"><button class="profile" data-action="profile">${avatar(state.user)}<span><strong>${esc(state.user.name)}</strong><small>${esc(state.user.role)}</small></span>${icon('down',15)}</button></div></aside><div class="main"><main class="content">${html}</main></div></div>`;
}
const inactiveMember = member => /^MEMBER - Inactive(?: - |$)|^Pindah\/Keluar$/i.test(member.membershipStatus?.trim());
function birthdays(days){
  const today=new Date(state.today+'T12:00:00Z');
  return state.members.filter(m=>m.birthday && !inactiveMember(m)).map(m=>{
    const event=year=>new Date(Date.UTC(year,Number(m.birthday.slice(5,7))-1,Number(m.birthday.slice(8)),12));
    const current=event(today.getUTCFullYear());
    const next=current<today ? event(today.getUTCFullYear()+1) : current;
    return {...m,next:next.toISOString().slice(0,10),days:Math.round((next-today)/86400000)};
  }).filter(m=>m.days<=days).sort((a,b)=>a.days-b.days || a.name.localeCompare(b.name));
}
function anniversaries(days){
  const today=new Date(state.today+'T12:00:00Z');
  return state.members.filter(m=>validDate(m.anniversary) && !inactiveMember(m)).map(m=>{
    const event=year=>new Date(Date.UTC(year,Number(m.anniversary.slice(5,7))-1,Number(m.anniversary.slice(8)),12));
    const current=event(today.getUTCFullYear());
    const next=current<today ? event(today.getUTCFullYear()+1) : current;
    return {...m,next:next.toISOString().slice(0,10),days:Math.round((next-today)/86400000)};
  }).filter(m=>m.days<=days).sort((a,b)=>a.days-b.days || a.name.localeCompare(b.name));
}
function openTasks(){return state.followups.filter(f=>f.status!=='Complete').sort((a,b)=>(a.due || '9999').localeCompare(b.due || '9999'));}
function weeklyAttendance(month){
  const first=new Date(month+'-01T00:00:00Z');
  const firstSunday=1+(7-first.getUTCDay())%7;
  const days=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  const sundays=new Map();
  for(let day=firstSunday;day<=days;day+=7){
    sundays.set(month+'-'+String(day).padStart(2,'0'),{day,total:null});
  }
  for(const service of state.attendance){
    const sunday=sundays.get(service.date);
    if(!sunday || service.date>state.today)continue;
    sunday.total=(sunday.total ?? 0)+count(service);
  }
  return [...sundays.values()];
}
function attendanceChart(month){
  const data=weeklyAttendance(month);
  if(!data.some(week=>week.total!==null))return empty('No Sunday services recorded this month.');
  const upper=Math.max(20,Math.ceil(Math.max(...data.map(week=>week.total))/20)*20);
  const left=32,right=520,top=11,bottom=137;
  const points=data.map((week,i)=>({...week,x:left+(i+.5)*(right-left)/data.length,y:bottom-week.total/upper*(bottom-top)}));
  const segments=[];
  for(const point of points){
    if(point.total===null)continue;
    if(!segments.length || segments.at(-1).at(-1).day+7!==point.day)segments.push([]);
    segments.at(-1).push(point);
  }
  const label=week=>date(month+'-'+String(week.day).padStart(2,'0'));
  const summary=points.map(week=>`${label(week)}: ${week.total ?? 'no services recorded'}`).join('; ');
  return `<div class="chart"><svg viewBox="0 0 534 162" role="img" aria-label="Sunday service attendance. ${esc(summary)}">
    <defs><linearGradient id="attendance-fill" x2="0" y2="1"><stop stop-color="#cbd4b6" stop-opacity=".72"/><stop offset="100%" stop-color="#e8ecdb" stop-opacity=".35"/></linearGradient></defs>
    ${[0,1,2,3,4].map(i=>{
      const y=bottom-i*(bottom-top)/4;
      return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" stroke="#dfe4d4" stroke-dasharray="4 4"/><text x="23" y="${y+4}" text-anchor="end">${upper*i/4}</text>`;
    }).join('')}
    ${segments.filter(segment=>segment.length>1).map(segment=>{
      const line=segment.map(({x,y})=>`${x},${y}`).join(' ');
      return `<polygon points="${segment[0].x},${bottom} ${line} ${segment.at(-1).x},${bottom}" fill="url(#attendance-fill)"/><polyline points="${line}" fill="none" stroke="#5c613d" stroke-width="2.5" stroke-linejoin="round"/>`;
    }).join('')}
    ${points.map(week=>`${week.total===null?'':`<circle cx="${week.x}" cy="${week.y}" r="4" fill="white" stroke="#5c613d" stroke-width="2"><title>${label(week)} · ${week.total} attendees</title></circle>`}<text x="${week.x}" y="155" text-anchor="middle">${label(week)}</text>`).join('')}
    </svg><div class="chart-legend"><i></i> Sunday service attendance</div></div>`;
}
function birthdayRows(list,label='birthdays',emptyMessage=`No ${label} in this period.`){
  if(!list.length)return empty(emptyMessage);
  return `<div class="birthday-list">${list.map(m=>`<div class="birthday-row">${avatar(m)}<div>${personLink(m)}<small>${m.days===0?'Today':m.days===1?'Tomorrow':`In ${m.days} days`}</small></div><span class="birthday-date">${date(m.next)}</span></div>`).join('')}</div>`;
}
function calendarEvents(year,month){
  const events=[];
  for(const m of state.members){
    for(const [kind,value,label] of [['birthday',m.birthday,'Birthday'],['anniversary',m.anniversary,'Anniversary']]){
      if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || isNaN(Date.parse(value)) || new Date(value+'T12:00:00Z').toISOString().slice(0,10)!==value) continue;
      const occurrence=new Date(Date.UTC(year,Number(value.slice(5,7))-1,Number(value.slice(8,10)),12)).toISOString().slice(0,10);
      if(Number(occurrence.slice(5,7))===month) events.push({date:occurrence,kind,label,name:m.name,id:m.id});
    }
  }
  return events.sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind)||a.name.localeCompare(b.name));
}
let googleMonth, googleMonthEvents, googleCalendarError, calendarRequestId=0, calendarLoading=false;
function calendarDate(){
  return new Date(Date.UTC(Number(state.today.slice(0,4)),Number(state.today.slice(5,7))-1+calendarOffset,1));
}
async function refreshGoogleCalendar(){
  const page=route();
  if(!state?.googleCalendarEnabled || !['calendar','dashboard'].includes(page))return;
  const month=page==='dashboard'?state.today.slice(0,7):calendarDate().toISOString().slice(0,7);
  if(calendarLoading && googleMonth===month)return;
  const requestId=++calendarRequestId, currentUser=state.user.id;
  if(googleMonth!==month){googleMonth=month;googleMonthEvents=null;googleCalendarError=null;}
  calendarLoading=true;
  try{
    const {events}=await api('calendar-events?month='+month);
    if(requestId!==calendarRequestId || state?.user.id!==currentUser)return;
    googleMonthEvents=events;
    googleCalendarError=null;
  }catch(error){
    if(requestId!==calendarRequestId || state?.user.id!==currentUser)return;
    googleCalendarError=error.message;
  }finally{
    if(requestId===calendarRequestId){
      calendarLoading=false;
      if(state?.user.id===currentUser){
        if(route()==='calendar')render();
        if(route()==='dashboard'){
          updateDashboardCalendar();
        }
      }
    }
  }
}
function googleEvents(month){
  if(googleMonth!==month)return [];
  const membersByName=new Map();
  for(const m of state.members)membersByName.set(m.name,membersByName.has(m.name)?null:m.id);
  return (googleMonthEvents||[]).map(({date,summary})=>{
    const match=/^(Birthday|Anniversary):\s*(.+)$/i.exec(summary);
    const kind=match?.[1].toLowerCase() || 'event';
    const name=match?.[2] || summary;
    return {date,kind,label:match?.[1] || 'Event',name,id:match?membersByName.get(name):null};
  });
}
function calendarItem(item){
  const title=esc(item.label+': '+item.name);
  const content=(item.kind==='birthday'?'🎂 ':item.kind==='anniversary'?'💑 ':'')+esc(item.name);
  return item.id
    ? '<button class="calendar-event '+item.kind+'" data-action="member" data-id="'+esc(item.id)+'" aria-label="'+title+'" title="'+title+'">'+content+'</button>'
    : '<span class="calendar-event '+item.kind+'" title="'+title+'">'+content+'</span>';
}
function calendarPage(){
  const start=calendarDate();
  const year=start.getUTCFullYear(),month=start.getUTCMonth()+1,monthName=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long',year:'numeric'}).format(start);
  const previousMonth=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long'}).format(new Date(Date.UTC(year,month-2,1)));
  const nextMonth=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long'}).format(new Date(Date.UTC(year,month,1)));
  const firstDay=new Date(Date.UTC(year,month-1,1)).getUTCDay(),days=new Date(Date.UTC(year,month,0)).getUTCDate();
  const google=state.googleCalendarEnabled, monthKey=start.toISOString().slice(0,7);
  const events=google?googleEvents(monthKey):calendarEvents(year,month),byDate=new Map();
  const error=google && googleMonth===monthKey && googleCalendarError;
  const loading=google && (googleMonth!==monthKey || (!googleMonthEvents && !error));
  for(const event of events) byDate.set(event.date,[...(byDate.get(event.date)||[]),event]);
  const cellCount=Math.ceil((firstDay+days)/7)*7;
  const rows=Array.from({length:cellCount/7},(_,week)=>`<tr>${Array.from({length:7},(_,weekday)=>{
    const day=week*7+weekday-firstDay+1;
    if(day<1||day>days)return '<td aria-hidden="true"></td>';
    const key=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`,items=byDate.get(key)||[];
    return `<td class="calendar-day ${key===state.today?'is-today':''}" aria-label="${date(key,{weekday:'long',month:'long',day:'numeric',year:'numeric'})}"><span class="calendar-day-number">${day}</span>${items.slice(0,2).map(calendarItem).join('')}${items.length>2?`<span class="calendar-more">+${items.length-2} more</span>`:''}</td>`;
  }).join('')}</tr>`).join('');
  return pageTitle('Calendar',google?'Events from GPC Members Calendar in Google Calendar.':'Member birthdays and anniversaries, recurring every year.',google?'':btn('Subscribe','calendar-subscribe','calendar'))+
    `<section class="card calendar-card"><div class="calendar-toolbar"><div><h2>${esc(monthName)}</h2><p class="muted">${loading?'Loading events…':events.length+' '+(events.length===1?'event':'events')}</p></div><div class="calendar-actions"><button type="button" class="button" data-action="calendar-prev" aria-label="Previous month: ${esc(previousMonth)}">${icon('left',16)}${esc(previousMonth)}</button>${btn('Today','calendar-today')}<button type="button" class="button" data-action="calendar-next" aria-label="Next month: ${esc(nextMonth)}">${esc(nextMonth)}${icon('right',16)}</button></div></div>
      <div class="calendar-scroll"><table class="calendar-grid" aria-label="${esc(monthName)}"><thead><tr>${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map(label=>`<th scope="col" aria-label="${label}">${label.slice(0,3)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
      ${error?'<p class="error" role="status">'+esc(error)+'</p>':''}
      <div class="calendar-event-list">${events.length?events.map(item=>`<div class="calendar-event-row"><time datetime="${item.date}">${date(item.date,{month:'short',day:'numeric'})}</time><span class="event-kind ${item.kind}" aria-label="${item.label}">${item.kind==='birthday'?'🎂':item.kind==='anniversary'?'💑':''}</span>${item.id?personLink(member(item.id)):esc(item.name)}</div>`).join(''):loading||error?'':empty(google?'No events this month.':'No birthdays or anniversaries this month.')}</div>
    </section>`;
}
function careSummary(id) {
  const tasks = state.followups.filter(task => task.member === id);
  const next = tasks.filter(task => task.status !== 'Complete' && task.due).map(task => task.due).sort()[0];
  const history = state.interactions.filter(item => item.member === id).reverse().map(item => ({day:item.date,type:item.type,note:item.note}));
  for (const task of tasks) {
    const contacted = [task.met,task.contacted].filter(value => validDate(value)).sort().at(-1);
    if (!contacted && task.status !== 'Complete') continue;
    history.push({day:contacted || task.completedOn || '',type:task.met && task.met === contacted ? 'Meeting' : 'Follow-up',note:task.conversationNote});
  }
  history.sort((a,b) => b.day.localeCompare(a.day) || Number(Boolean(b.note))-Number(Boolean(a.note)));
  const last = history[0];
  const fullDate = value => date(value,{year:'numeric',month:'short',day:'numeric'});
  return {next:next ? fullDate(next) : 'Unscheduled', last:last ? [last.day && fullDate(last.day),last.type].filter(Boolean).join(' · ') : 'No contact recorded',
    note:last?.note?.trim() || 'No note recorded'};
}

const careConversations=id=>state.interactions.filter(i=>i.member===id).reverse()
  .sort((a,b)=>b.date.localeCompare(a.date));
const careUpcoming=id=>openTasks().filter(f=>f.member===id && validDate(f.due));
const followupCategory=f=>f.category || ([f.reason,f.nextStep].includes('Follow-up rutin GPC')?'Routine Follow-up':'Specific Follow-up');
function relativeCareDate(value){
  const days=(Date.parse(value)-Date.parse(state.today))/86400000;
  const span=Math.abs(days)+' '+(Math.abs(days)===1?'day':'days');
  return days===0?'today':days<0?span+' ago':'in '+span;
}
function followupRows(rows){
  if(!rows.length)return empty('No follow-ups here.');
  const heading=(label,key)=>`<th scope="col" ${followupSort===key?`aria-sort="${followupDirection===1?'ascending':'descending'}"`:''}><button type="button" data-action="sort-followups" data-id="${key}">${label}</button></th>`;
  return `<div class="table-wrap"><table class="followup-table" aria-label="Follow-ups"><thead><tr>
    ${heading('Member','name')}${heading('Conversation Date','conversation')}
    <th scope="col">Last Conversation</th>
    ${heading('Next Follow-up','due')}<th scope="col">Actions</th>
    </tr></thead><tbody>${rows.map(({f,m,last,due})=>{
      const care=m?esc(memberPageHash(m.id,true)):'';
      const urgency=due && due<state.today?'late':due && Date.parse(due)-Date.parse(state.today)<=7*86400000?'soon':'';
      const dateLabel=value=>`<time datetime="${esc(value)}">${fullDate(value)}</time><small>(${relativeCareDate(value)})</small>`;
      return `<tr>
        <td><div class="person-cell">${avatar(m)}${personLink(m)}</div></td>
        <td>${last?.date?`<div class="followup-detail">${icon('calendar',17)}<span>${dateLabel(last.date)}</span></div>`:'—'}</td>
        <td>${last?`<a class="followup-detail" href="${care}/conversations">${icon('message',17)}<span><strong>${esc(last.type)}</strong><em>${esc(last.note)}</em>${last.prayer?`<small>Prayer request: ${esc(last.prayer)}</small>`:''}</span></a>`:'—'}</td>
        <td>${due?`<a class="followup-detail followup-date ${urgency}" href="${care}/upcoming">${icon('calendar',17)}<span>${dateLabel(due)}</span></a>`:'—'}</td>
        <td>${f?`<button type="button" class="plain-icon" data-action="followup-actions" data-id="${esc(f.id)}" aria-label="Follow-up actions for ${esc(m?.name || 'member')}">${icon('dots',20)}</button>`:`<button type="button" class="plain-icon" data-action="member-task" data-id="${esc(m.id)}" title="Schedule follow-up" aria-label="Schedule follow-up for ${esc(m.name)}">${icon('calendar',20)}</button>`}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}
let dashboardCalendarSelection=null;
function updateDashboardCalendar(){
  const calendar=document.querySelector('.dashboard-calendar');
  if(!calendar)return;
  const focused=calendar.contains(document.activeElement)?document.activeElement:null;
  const dateKey=focused?.dataset.calendarDate;
  const memberId=focused?.dataset.id;
  const wasLink=focused?.matches('a');
  calendar.outerHTML=dashboardCalendar();
  const updated=document.querySelector('.dashboard-calendar');
  const replacement=dateKey?[...updated.querySelectorAll('[data-calendar-date]')].find(button=>button.dataset.calendarDate===dateKey)
    :memberId?[...updated.querySelectorAll('[data-id]')].find(button=>button.dataset.id===memberId)
    :focused?.hasAttribute('data-calendar-today')?updated.querySelector('[data-calendar-today]')
    :wasLink?updated.querySelector('a'):null;
  replacement?.focus({preventScroll:true});
}
function dashboardCalendar(){
  const month=state.today.slice(0,7),start=new Date(month+'-01T00:00:00Z');
  const year=start.getUTCFullYear(),monthIndex=start.getUTCMonth(),offset=start.getUTCDay();
  const days=new Date(Date.UTC(year,monthIndex+1,0)).getUTCDate();
  const monthName=date(month+'-01',{month:'long',year:'numeric'});
  const google=state.googleCalendarEnabled;
  const legend=[['birthday','Birthday'],['anniversary','Anniversary']];
  if(google)legend.push(['event','Other event']);
  const selected=dashboardCalendarSelection?.startsWith(month+'-')?dashboardCalendarSelection:state.today;
  const events=google?googleEvents(month):calendarEvents(year,monthIndex+1);
  const byDate=new Map();
  for(const event of events)byDate.set(event.date,[...(byDate.get(event.date)||[]),event]);
  const rows=Array.from({length:Math.ceil((offset+days)/7)},(_,week)=>`<tr>${Array.from({length:7},(_,weekday)=>{
    const day=week*7+weekday-offset+1;
    if(day<1 || day>days)return '<td></td>';
    const key=month+'-'+String(day).padStart(2,'0'),items=byDate.get(key)||[];
    const dots=legend.filter(([kind])=>items.some(item=>item.kind===kind)).map(([kind])=>`<span class="calendar-dot ${kind}"></span>`).join('');
    return `<td><button type="button" class="dashboard-calendar-day" data-calendar-date="${key}" aria-pressed="${key===selected}" ${key===state.today?'aria-current="date"':''} aria-label="${date(key,{weekday:'long',month:'long',day:'numeric'})}${items.length?', '+items.length+(items.length===1?' event':' events'):''}"><span>${day}</span><span class="calendar-dots" aria-hidden="true">${dots}</span></button></td>`;
  }).join('')}</tr>`).join('');
  const error=google && googleMonth===month && googleCalendarError;
  const loading=google && (googleMonth!==month || (!googleMonthEvents && !error));
  return `<section class="card dashboard-calendar" aria-labelledby="dashboard-calendar-month">
    <div><div class="dashboard-calendar-month"><h2 id="dashboard-calendar-month">${monthName}</h2><button type="button" class="button" data-calendar-today>Today</button></div>
      <table aria-labelledby="dashboard-calendar-month"><thead><tr>${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map(day=>`<th scope="col" aria-label="${day}">${day.slice(0,1)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
    </div>
    <div class="dashboard-calendar-details">
      <div class="dashboard-calendar-header">
        <h3 id="dashboard-calendar-date">${date(selected,{weekday:'long',month:'long',day:'numeric'})}</h3>
        <div class="dashboard-calendar-tools">
          <ul class="dashboard-calendar-legend" aria-label="Event legend">${legend.map(([kind,label])=>`<li><span class="calendar-dot ${kind}" aria-hidden="true"></span>${label}</li>`).join('')}</ul>
          <a href="#calendar">View calendar</a>
        </div>
      </div>
      ${loading?'<p class="muted" role="status">Loading events…</p>':error?'<p class="muted" role="status">Calendar events unavailable.</p>':
        byDate.has(selected)?`<ul class="dashboard-calendar-events" aria-labelledby="dashboard-calendar-date">${byDate.get(selected).map(item=>{
          const label=legend.find(([kind])=>kind===item.kind)[1];
          const person=item.id && member(item.id);
          return `<li class="${item.kind}"><span class="calendar-dot ${item.kind}" aria-hidden="true"></span><div><small>${label}</small>${person?personLink(person):`<strong>${esc(item.name)}</strong>`}</div></li>`;
        }).join('')}</ul>`:'<p class="muted">No events on this date.</p>'}

    </div>
  </section>`;
}
function dashboard(){
  const currentMonth=state.today.slice(0,7);
  const recordedMonths=[...new Set(state.attendance
    .filter(service=>service.date<=state.today && new Date(service.date+'T00:00:00Z').getUTCDay()===0)
    .map(service=>service.date.slice(0,7)))].sort().reverse();
  const months=[...new Set([currentMonth,...recordedMonths])];
  const month=months.includes(attendanceMonth)?attendanceMonth:recordedMonths[0] ?? currentMonth;
  const tasks=openTasks().filter(f=>f.owner===state.user.id), upcoming=birthdays(30);
  const schedule=tasks.filter(f=>validDate(f.due)&&f.due>=state.today);
  return pageTitle('Good morning, '+state.user.name.split(' ')[0]+'!',"Here’s what’s happening in your church community.",btn('Record Attendance','record','plus','button primary'),`<div class="date-line">${icon('calendar',15)}${date(state.today,{weekday:'long',month:'long',day:'numeric',year:'numeric'})}</div>`)+
  `<div class="dashboard-content">${dashboardCalendar()}
  <section class="card table-card"><div class="card-header"><h2>My Upcoming Follow-ups</h2>${btn('View all follow-ups','go','right','button','followups')}</div>
    ${schedule.length?`<ul class="care-tasks dashboard-schedule" role="list">${schedule.map(f=>`<li>
      ${dated(f.due)}
      <div>${personLink(member(f.member))}<p>${esc(f.nextStep || f.reason)}</p></div>
      ${btn('Edit','task','','button',f.id)}
    </li>`).join('')}</ul>`:empty('You have no upcoming follow-ups scheduled.')}</section>
  <div class="overview"><section class="card"><div class="card-header"><div><h2>Attendance Overview</h2><p>Sunday service attendance</p></div><select id="range" class="compact-select" aria-label="Attendance month">${months.map(key=>`<option value="${key}" ${key===month?'selected':''}>${date(key+'-01',{month:'short',year:'numeric'})}</option>`).join('')}</select></div>${attendanceChart(month)}</section><section class="card"><div class="card-header"><div><h2>Upcoming Birthdays</h2><p>Celebrate your church family</p></div><span class="tile purple">${icon('cake',17)}</span></div>${birthdayRows(upcoming.slice(0,3))}<div class="birthday-footer">${btn('View all birthdays','go','right','button ghost','birthdays')}</div></section></div></div>`;
}
function memberAttendanceStats(){
  const month=state.today.slice(0,7);
  const last=new Map(state.members.map(m=>[m.id,validDate(m.lastAttendance)&&m.lastAttendance<=state.today?m.lastAttendance:'']));
  const monthly=new Map(state.members.map(m=>[m.id,0]));
  for(const attendance of state.attendance){
    if(attendance.date>state.today)continue;
    for(const id of attendance.present){
      if(attendance.date>last.get(id))last.set(id,attendance.date);
      if(attendance.date.slice(0,7)===month)monthly.set(id,monthly.get(id)+1);
    }
  }
  return {last,monthly};
}
function memberRows(query='',filters={},stats=memberAttendanceStats()){
  const currentDate=new Date(state.today+'T12:00:00Z');
  const last30=new Date(currentDate),last90=new Date(currentDate);
  last30.setUTCDate(last30.getUTCDate()-30);
  last90.setUTCDate(last90.getUTCDate()-90);
  const choiceFilters=['gender','maritalStatus']
    .filter(key=>filters[key]);
  const list=[...state.members].filter(m=>{
    const last=stats.last.get(m.id)||'';
    const within30=last>=last30.toISOString().slice(0,10);
    const within90=last>=last90.toISOString().slice(0,10);
    const memberStatusMatches=filters.memberStatus==='__unspecified__'
      ? !m.membershipStatus
      : !filters.memberStatus||filters.memberStatus===m.membershipStatus;
    const lastAttendedMatches=!filters.lastAttended
      || (filters.lastAttended==='never'?!last
        :filters.lastAttended==='30'?Boolean(last)&&within30
        :filters.lastAttended==='31-90'?Boolean(last)&&!within30&&within90
        :Boolean(last)&&!within90);
    const ministries=Array.isArray(m.ministry)?m.ministry:m.ministry?[m.ministry]:[];
    return memberStatusMatches
      && choiceFilters.every(key=>filters[key]==='__unspecified__'?!m[key]:m[key]===filters[key])
      && (!filters.ministry || (filters.ministry==='__unspecified__'?!ministries.length:ministries.includes(filters.ministry)))
      && lastAttendedMatches
      && [m.name,m.email,m.phone].some(v=>v?.toLowerCase().includes(query.toLowerCase()));
  }).sort((a,b)=>a.name.localeCompare(b.name));
  if(!list.length)return empty('No members found.');
  return `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Member status</th><th>Phone</th><th>Last attended</th><th>Attendance this month</th><th>Email</th></tr></thead><tbody>${list.map(m=>`<tr><td><div class="person-cell">${avatar(m)}${personLink(m)}</div></td><td>${esc(m.membershipStatus || '—')}</td><td>${esc(m.phone || '—')}</td><td>${date(stats.last.get(m.id))}</td><td>${stats.monthly.get(m.id)||0}</td><td>${esc(m.email || '—')}</td></tr>`).join('')}</tbody></table></div>`;
}
function followupResults(){
  const query=followupQuery.trim().toLowerCase();
  const byMember=new Map();
  const matchingMembers=new Set();
  const [year,month,day]=state.today.split('-').map(Number);
  const lastDayOfNextMonth=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const through=new Date(Date.UTC(year,month,Math.min(day,lastDayOfNextMonth))).toISOString().slice(0,10);
  const since=new Date(Date.UTC(year,month-1,day-14)).toISOString().slice(0,10);
  const candidates=state.followups.filter(f=>{
    if(followupFilter==='all')return true;
    if(followupFilter==='complete')return f.status==='Complete';
    return f.status!=='Complete' && f.due>=state.today && f.due<=through;
  });
  candidates.sort((a,b)=>{
    const aComplete=a.status==='Complete', bComplete=b.status==='Complete';
    return Number(aComplete)-Number(bComplete) || (aComplete
      ? (b.completedOn || b.due || '').localeCompare(a.completedOn || a.due || '')
      : (a.due || '9999').localeCompare(b.due || '9999'));
  });
  for(const f of candidates){
    if(!byMember.has(f.member))byMember.set(f.member,f);
    if(query && [member(f.member)?.name,f.reason,f.nextStep].some(value=>value?.toLowerCase().includes(query))){
      matchingMembers.add(f.member);
    }
  }
  if(followupFilter!=='upcoming'){
    for(const {member:memberId} of state.interactions){
      if(!byMember.has(memberId) && member(memberId))byMember.set(memberId,null);
    }
  }
  const rows=[...byMember].map(([memberId,f])=>{
    const m=member(memberId);
    const last=careConversations(memberId)[0];
    return {f,m,last,name:m?.name || '',conversation:last?.date || '',due:f?.status==='Complete'?careUpcoming(memberId)[0]?.due:f?.due};
  }).filter(row=>followupFilter!=='complete' || (row.conversation>=since && row.conversation<=state.today))
    .filter(({m,f,last,name})=>!query || matchingMembers.has(m?.id || f?.member)
    || [name,last?.note,last?.prayer].some(value=>value?.toLowerCase().includes(query)));
  return followupRows(rows.sort((a,b)=>
    Number(!a[followupSort])-Number(!b[followupSort])
    || followupDirection*(a[followupSort] || '').localeCompare(b[followupSort] || '')
  ));
}
const pages={
  dashboard,
  members:()=>{
    return pageTitle('Members','Browse and manage your church member directory.',btn('Add New Comer','add-newcomer','plus','button')+btn('Add Member','edit-member','plus','button primary'))+
      `<section class="card"><div class="toolbar member-toolbar">
        <div class="search-field">${icon('search',16)}<input type="search" id="member-search" autocomplete="off" value="${esc(memberQuery)}" placeholder="Search members…" aria-label="Search members"><button type="button" id="clear-member-search" class="plain-icon" data-action="clear-member-search" aria-label="Clear member search" ${memberQuery?'':'hidden'}>${icon('close',16)}</button></div>
        <button type="button" id="member-filter-button" class="button" data-action="member-filters" aria-haspopup="dialog">${icon('filter',16)}<span>${memberFilterLabel()}</span></button>
      </div><div id="member-results">${memberRows(memberQuery,memberFilters)}</div></section>`;
  },
  attendance:()=>pageTitle('Attendance','Record and review attendance at church events.',btn('Record Attendance','record','plus','button primary'))+`<section class="card table-card"><div class="card-header"><h2>Event history</h2></div>${state.attendance.length?`<div class="table-wrap"><table><thead><tr><th>Event date</th><th>Event name</th><th>Present</th><th></th></tr></thead><tbody>${sorted().reverse().map(a=>`<tr><td>${date(a.date,{year:'numeric',month:'short',day:'numeric'})}</td><td>${esc(a.label)}</td><td>${count(a)}</td><td>${btn('Edit','record','','button',a.date)}</td></tr>`).join('')}</tbody></table></div>`:empty('No events have been recorded.')}</section>`,
  followups:()=>pageTitle('Follow-ups','Review recent conversations and plan the next follow-up.',btn('New Follow-up','task','plus','button primary'))+`<section class="card"><div class="toolbar followup-toolbar"><label class="search-field">${icon('search',16)}<input type="search" id="followup-search" autocomplete="off" value="${esc(followupQuery)}" placeholder="Search follow-ups…" aria-label="Search follow-ups"></label><select id="followup-filter" class="compact-select" aria-label="Follow-up queue">${[['all','All Follow-ups'],['upcoming','Upcoming Follow-up'],['complete','Completed']].map(([value,label])=>`<option value="${value}" ${value===followupFilter?'selected':''}>${label}</option>`).join('')}</select></div><div id="followup-results">${followupResults()}</div></section>`,
  birthdays:()=>pageTitle('Birthdays','See upcoming birthdays for your church members.')+`<section class="card table-card"><div class="card-header"><h2>Next 12 months</h2></div>${birthdayRows(birthdays(365))}</section>`,
  calendar:calendarPage,
  settings:()=>pageTitle('Settings',state.canManageMemberOptions||state.canCreateUsers?'Manage member fields, user accounts, and notifications.':'Manage your account and notifications.')+`<div class="stack settings-grid">${state.canManageMemberOptions?memberOptionSettings():''}${state.canChangePassword?passwordSettings():''}${state.canCreateUsers?accountSettings():''}<section class="card panel stack"><div><h2>Push notifications</h2><p class="muted">Enable push on each device you want to use. On iPhone or iPad, add GPC Care to your Home Screen from Safari, then open it there.</p></div><div><button class="button primary" data-action="push-enable">Enable on this device</button> <button class="button" data-action="push-disable">Disable on this device</button></div>${installPrompt?btn('Install GPC Care','install') : ''}</section><section class="card panel"><h2>Reminder preferences</h2><form id="preferences" class="stack"><div>${[['birthdays','Birthday and anniversary reminders'],['inactivity','Inactivity alerts'],['followups','Follow-up due dates']].map(([key,label])=>`<label class="check-row"><input type="checkbox" name="${key}" ${state.preferences[key]?'checked':''}> ${label}</label>`).join('')}</div><label class="field">Telegram fallback chat ID<input name="telegram" inputmode="numeric" value="${esc(state.preferences.telegram)}" ${state.telegramAvailable?'':'disabled'} placeholder="${state.telegramAvailable?'Private chat ID':'Telegram is not configured'}"></label><p class="muted">When push delivery fails or no device is subscribed, GPC Care can send your reminder to a private Telegram chat.</p><div><button class="button primary">Save Preferences</button></div></form></section></div>`
};
function memberOptionSettings(){
  const fields=[
    ['gender','Gender'],
    ['maritalStatus','Marital status'],
    ['membershipStatus','Member status'],
  ];
  return `<section class="card panel stack"><div><h2>Member detail dropdowns</h2><p class="muted">Enter one option per line. “Not specified” remains available for gender and marital status. Assigned-to choices come from user accounts.</p></div>
    <form id="member-options" class="stack">${fields.map(([key,label])=>`<label class="field">${label}<textarea name="${key}" rows="4" maxlength="5100" ${key==='membershipStatus'?'required':''}>${esc(state.memberOptions[key].join('\n'))}</textarea></label>`).join('')}
      <p class="error" role="alert"></p><div><button class="button primary">Save dropdown options</button></div>
    </form>
  </section>`;
}
function passwordSettings(){
  return `<section class="card panel stack"><h2>Change password</h2>
    <form id="change-password" class="stack">
      ${passwordField('Current password','currentPassword','current-password')}
      ${passwordField('New password','newPassword','new-password')}
      ${passwordField('Confirm new password','confirmPassword','new-password')}
      <p class="muted">Use at least 12 characters. You’ll sign in again after saving.</p>
      <p class="error" role="alert"></p><div><button class="button primary">Change Password</button></div>
    </form>
  </section>`;
}
function accountSettings(){
  return `<section class="card panel stack"><h2>User accounts</h2>
    <ul class="account-list">${state.users.map(user=>`<li>${esc(user.name)} <span class="muted">${esc(user.role)}</span></li>`).join('')}</ul>
    <form id="create-user" class="stack">
      <label class="field"><span>Full name<span class="required-marker" aria-hidden="true">*</span></span><input name="name" required maxlength="100"></label>
      <label class="field"><span>Email<span class="required-marker" aria-hidden="true">*</span></span><input name="email" type="email" required maxlength="254" autocomplete="off"></label>
      <label class="field"><span>Role<span class="required-marker" aria-hidden="true">*</span></span><select name="role" required><option>Staff</option><option>Elder</option><option>Admin</option></select></label>
      ${passwordField('Initial password','password','new-password')}
      <p class="muted">Use at least 12 characters. Share the password privately with the new user.</p>
      <p class="error" role="alert"></p><div><button class="button primary">Add User</button></div>
    </form>
  </section>`;
}
function render(first=false){if(state){const profile=currentMemberPage(), m=profile && member(profile.id);const key=profile?'members':route();layout(key,profile?renderMemberPage(m,profile.care):pages[key]());scrollToCareSection(profile);document.title=(m?.name || routes[key][0])+' · GPC Care';motion.shellIn(first);motion.pageIn();}}
async function api(path,method='GET',data){
  const response=await fetch('/api/'+path,{method,headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error),{status:response.status});
  if(path==='state'&&method==='GET'){
    const options=result.memberOptions && typeof result.memberOptions==='object' ? result.memberOptions : {};
    result.memberOptions=Object.fromEntries(memberOptionKeys.map(key=>[
      key,key==='membershipStatus'&&Array.isArray(options[key])
        ? [...new Set([
            ...defaultMemberOptions[key],
            ...options[key]
              .map(value=>['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value)?'NON MEMBER - NEW':value)
              .filter(value=>!['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value))
          ])]
        : Array.isArray(options[key])?options[key]:defaultMemberOptions[key],
    ]));
  }
  return result;
}
function notify(text){
  const node=document.querySelector('#toast');node.textContent=text;motion.toastIn();
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>motion.toastOut(()=>{node.textContent='';}),4200);
}
function modal(title,html,kind=''){
  motion.stopModalOut();
  dialog.classList.toggle('member-dialog',kind==='member'||kind==='member-detail');
  dialog.classList.toggle('member-detail-dialog',kind==='member-detail');
  dialog.classList.toggle('attendance-dialog',kind==='attendance');
  dialog.innerHTML=`<header class="modal-head"><h2>${esc(title)}</h2><button class="plain-icon" data-action="close" aria-label="Close dialog">${icon('close')}</button></header><div class="modal-body">${html}</div>`;
  if(!dialog.open)dialog.showModal();
  motion.modalIn();
}
function closeModal(){motion.modalOut(()=>{dialog.close();dialog.classList.remove('member-dialog','member-detail-dialog','attendance-dialog');});}
function form(html,label,extraAction='',submitStyle='primary'){
  return `<form id="editor" class="stack">${html}<p class="error" role="alert"></p><div class="modal-actions">${extraAction}${btn('Cancel','close')}<button class="button ${submitStyle}">${label}</button></div></form>`;
}
function passwordField(label,name,autocomplete='current-password'){
  const id='password-'+autocomplete+'-'+name;
  return `<div class="field"><label for="${id}">${label}<span class="required-marker" aria-hidden="true">*</span></label><div class="password-control">
    <input id="${id}" name="${name}" type="password" required autocomplete="${autocomplete}" ${autocomplete==='new-password'?'minlength="12" maxlength="128"':''}>
    <button type="button" class="plain-icon password-toggle" data-action="toggle-password" aria-controls="${id}" aria-label="Show ${label.toLowerCase()}" title="Show ${label.toLowerCase()}">${icon('eye',18)}</button>
  </div></div>`;
}
const requiredMark='<span class="required-marker" aria-hidden="true">*</span>';
const field=(label,name,value='',type='text',required=false)=>`<label class="field"><span>${label}${required?requiredMark:''}</span><input type="${type}" name="${name}" value="${esc(value)}" ${required?'required':''} ${type==='text'?'maxlength="250"':''}></label>`;
function select(label,name,options,current,required=false){
  return `<label class="field"><span>${label}${required?requiredMark:''}</span><select name="${name}" ${required?'required':''}>${options.map(o=>{const [v,text]=Array.isArray(o)?o:[o,o];return `<option value="${esc(v)}" ${v===current?'selected':''}>${esc(text)}</option>`;}).join('')}</select></label>`;
}
const ministryOptions=['Elder','Staff','CG leader','Music & sound','Usher','Refreshment','Creative','Multimedia','Broadcasting'];
function ministryChoices(value){
  const selected=Array.isArray(value)?value:value?[value]:[];
  const options=[...ministryOptions,...selected.filter(option=>!ministryOptions.includes(option))];
  return `<fieldset class="field choice-group"><legend>Ministry</legend><div class="choice-options">${options.map(option=>`<label class="check-row"><input type="checkbox" name="ministry" value="${esc(option)}" ${selected.includes(option)?'checked':''}> ${esc(option)}</label>`).join('')}</div></fieldset>`;
}
const owners=(current)=>select('Assigned to','owner',[['','Unassigned'],...state.users.map(u=>[u.id,u.name])],current);
let edit;
function editMember(id){
  const m=member(id) || {};
  const legacyAnniversary=m.anniversary && !validDate(m.anniversary)?m.anniversary:'';
  const options=state.memberOptions;
  const statusOptions=[['','Not specified'],...new Set([...options.membershipStatus,...(m.membershipStatus?[m.membershipStatus]:[])])];
  edit={kind:'member',id};
  modal(id?'Edit Member Information':'Add Member',form(`
    <section class="form-section" aria-labelledby="personal-information-heading">
      <h3 id="personal-information-heading">Personal information</h3>
      <div class="form-grid">
        ${field('Full name','name',m.name,'text',true)}
        ${field('Birthday','birthday',m.birthday,'date')}
        ${field('Email','email',m.email,'email')}
        ${field('Phone','phone',m.phone,'tel')}
        ${select('Gender','gender',[
          ['','Not specified'],...new Set([...options.gender,...(m.gender?[m.gender]:[])])
        ],m.gender || '')}
        ${field('Address','address',m.address)}
      </div>
    </section>
    <section class="form-section" aria-labelledby="marital-information-heading">
      <h3 id="marital-information-heading">Marital Information</h3>
      <div class="form-grid">
        ${select('Marital status','maritalStatus',[
          ['','Not specified'],...new Set([...options.maritalStatus,...(m.maritalStatus?[m.maritalStatus]:[])])
        ],m.maritalStatus || '')}
        <label class="field anniversary-field"><span>Anniversary</span><input type="date" name="anniversary" value="${esc(validDate(m.anniversary)?m.anniversary:'')}"></label>
        ${select('Husband / wife','spouseId',[
          ['','Not in member directory'],...[...state.members].filter(person=>person.id!==id).sort((a,b)=>a.name.localeCompare(b.name)).map(person=>[person.id,person.name])
        ],m.spouseId || '')}
        <label class="field spouse-name-field" ${m.spouseId?'hidden':''}><span>Name (if not in member directory)</span><input name="spouseName" value="${esc(m.spouseName || '')}" maxlength="250"></label>
        ${legacyAnniversary?`<input type="hidden" name="legacyAnniversary" value="${esc(legacyAnniversary)}"><p class="muted wide">Previous value “${esc(legacyAnniversary)}” could not be converted automatically. Choose a date to replace it, or leave it blank to keep the original.</p>`:''}
      </div>
    </section>
    <section class="form-section" aria-labelledby="membership-information-heading">
      <h3 id="membership-information-heading">Church Membership information</h3>
      <div class="form-grid">
        ${select('Member status','membershipStatus',statusOptions,m.membershipStatus || '',true)}
        ${field('Joined','joined',m.joined,'date')}
        ${ministryChoices(m.ministry)}
      </div>
    </section>
    ${id && state.canDeleteMember?`<section class="member-danger-zone" aria-labelledby="member-danger-heading">
      <h3 id="member-danger-heading">Danger Zone</h3>
      <p>Only profiles with no linked records can be deleted.</p>
      ${btn('Delete Member','delete-member','trash','button danger',id)}
    </section>`:''}`,'Save Member'),'member');
  syncMemberFamilyFields(dialog.querySelector('#editor'));
}
function addNewcomer(){
  edit={kind:'newcomer',id:''};
  modal('Add New Comer',form(`<div class="stack">${field('Full name','name','','text',true)}<div class="newcomer-indicator"><span>Member status</span>${pill('NON MEMBER - NEW')}</div></div>`,'Add Member'),'member');
}
function syncAnniversaryAvailability(formNode){
  const maritalStatus=formNode.elements.namedItem('maritalStatus');
  const anniversary=formNode.elements.namedItem('anniversary');
  const isMarried=maritalStatus.value==='Menikah';
  anniversary.disabled=!isMarried;
  anniversary.closest('.anniversary-field').classList.toggle('is-disabled',!isMarried);
}
function syncMemberFamilyFields(formNode){
  syncAnniversaryAvailability(formNode);
  const isMarried=formNode.elements.namedItem('maritalStatus').value==='Menikah';
  const spouseId=formNode.elements.namedItem('spouseId');
  const spouseName=formNode.elements.namedItem('spouseName');
  const nameField=spouseName.closest('.spouse-name-field');
  const hasDirectorySpouse=Boolean(spouseId.value);
  spouseId.disabled=!isMarried;
  spouseName.disabled=!isMarried || hasDirectorySpouse;
  nameField.hidden=hasDirectorySpouse;
  nameField.classList.toggle('is-disabled',!isMarried);
  spouseId.closest('.field').classList.toggle('is-disabled',!isMarried);
}
const fullDate=value=>date(value,{day:'numeric',month:'short',year:'numeric'});
const dated=value=>!value?'<span class="muted">Date unknown</span>':`<time datetime="${esc(value)}"><strong>${fullDate(value)}</strong><small>${date(value,{weekday:'short'})}</small></time>`;
const interactionTypes=[['Call','Phone Call'],['Message','Message'],['Visit','Visit'],['After service','Conversation after Sunday Service'],['Other','Other']];
const interactionIcons={Call:'phone',Message:'message',Visit:'users','After service':'church',Other:'message'};
const infoBlock=(label,value)=>`<div class="care-note"><strong>${label}</strong><p>${esc(value)}</p></div>`;
function renderMemberPage(m,care){
  const back='<a class="member-back" href="#members">← Back to Members</a>';
  if(!m)return back+pageTitle('Member unavailable','This member could not be found.');
  const tab=(label,isCare)=>`<a href="${esc(memberPageHash(m.id,isCare))}" ${care===isCare?'aria-current="page"':''}>${label}</a>`;
  return `<div class="member-page" data-member-id="${esc(m.id)}">${back}<div class="member-heading"><div class="person-cell">${avatar(m)}<div><h1>${esc(m.name)}</h1>${m.membershipStatus?pill(m.membershipStatus):''}</div></div><div class="care-actions">${btn('Edit Profile','edit-member','','button',m.id)}${btn('Log Interaction','interaction','plus','button primary',m.id)}</div></div>
    <nav class="member-tabs" aria-label="Member profile">${tab("Member's Information",false)}${tab('Pastoral Care',true)}</nav>
    <div class="member-tab-content">${memberTabContent(m,care)}</div></div>`;
}
function memberTabContent(m,care){
  return care?pastoralCare(m.id):memberInformation(m);
}
function scrollToCareSection(profile){
  if(profile?.section)root.querySelector('#care-'+profile.section)?.scrollIntoView({block:'start'});
}
function updateMemberTab(){
  const profile=currentMemberPage();
  const page=root.querySelector('.member-page');
  if(!profile || page?.dataset.memberId!==profile.id)return false;
  const m=member(profile.id);
  if(!m)return false;
  for(const tab of page.querySelectorAll('.member-tabs a')){
    if(tab.hash===memberPageHash(profile.id,profile.care))tab.setAttribute('aria-current','page');
    else tab.removeAttribute('aria-current');
  }
  page.querySelector('.member-tab-content').innerHTML=memberTabContent(m,profile.care);
  scrollToCareSection(profile);
  return true;
}
function memberInformation(m){
  const spouse=member(m.spouseId);
  const care=careSummary(m.id);
  const memberInfoSections=[
    {title:'Personal information',fields:[
      ['Birthday',m.birthday && date(m.birthday,{month:'long',day:'numeric',year:'numeric'})],
      ['Gender',m.gender],['Address',m.address],['Email',m.email],['Phone',m.phone],
    ]},
    {title:'Marital Information',fields:[
      ['Marital status',m.maritalStatus],
      ['Anniversary',m.anniversary && (validDate(m.anniversary)?date(m.anniversary,{year:'numeric',month:'short',day:'numeric'}):m.anniversary)],
    ],spouse:spouse||m.spouseName},
    {title:'Church Membership information',fields:[
      ['Member status',m.membershipStatus],['Joined',m.joined && date(m.joined,{year:'numeric',month:'short',day:'numeric'})],
      ['Ministry',Array.isArray(m.ministry)?m.ministry.join(', '):m.ministry],
      ['Attendance (25 Oct–15 Nov 2026)',m.attendanceSnapshot==null?'':m.attendanceSnapshot+' of 4'],
      ['Last attended',m.lastAttendance && date(m.lastAttendance,{year:'numeric',month:'short',day:'numeric'})],
      
    ]},
    {title:'Care information',fields:[
      ['Next follow-up',care.next],['Last contact',care.last],
      ['Assigned to',owner(m.owner)],
    ]},
  ].map(section=>{
    const fields=section.fields.filter(([,value])=>value)
      .map(([label,value])=>`<div class="member-info-row"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('');
    const spouseValue=spouse?`<div class="member-spouse-value"><span>${esc(spouse.name)}</span>${btn('View member profile','member','','person-link',spouse.id)}</div>`:esc(m.spouseName);
    const spouseRow=section.spouse?`<div class="member-info-row"><dt>Husband / wife</dt><dd>${spouseValue}</dd></div>`:'';
    return `<section class="member-info-section"><h4>${esc(section.title)}</h4><dl class="member-info">${fields}${spouseRow}</dl></section>`;
  }).join('');
  const attendance=sorted().filter(a=>a.date>=m.created && a.date<=state.today && a.sample===undefined).reverse();
  return `<div>${memberInfoSections}
    <section class="member-info-section"><h2>Attendance History</h2>${attendance.length?attendance.map(a=>`<div class="timeline-item"><strong>${esc(a.label)}</strong><p class="muted">${fullDate(a.date)} · ${a.present.includes(m.id)?'Present':'Absent'}</p></div>`).join(''):empty('No attendance recorded for this member.')}</section></div>`;
}
function pastoralCare(id){
  const tasks=careUpcoming(id);
  const contacts=careConversations(id);
  if(oldestFirst)contacts.reverse();
  return `<div><section class="card care-upcoming" id="care-upcoming">
    <header class="care-section-header">
      <h2>${icon('calendar',18)} Upcoming Follow-ups</h2>
      ${btn('Add Follow-up','member-task','plus','button primary',id)}
    </header>
    ${tasks.length?`<ul class="care-tasks" role="list">${tasks.map(f=>`<li>${dated(f.due)}<div><strong>${esc(followupCategory(f))}</strong> ${status(f)==='Overdue'?pill('Overdue'):''}<p>${esc([f.reason,f.nextStep,f.conversationNote].filter(Boolean).filter((value,index,items)=>items.indexOf(value)===index).join(' · '))}</p></div><div class="care-actions">${btn('Complete','complete-task','check','button care-complete',f.id)}${btn('Reschedule','reschedule-task','calendar','button',f.id)}</div></li>`).join('')}</ul>`:empty('No open follow-ups for this member.')}</section>
    <section class="care-section" id="care-conversations"><header class="care-section-header"><h2>Conversation Timeline</h2><div class="care-actions">
    <select class="compact-select" id="care-order" aria-label="Sort conversations"><option value="newest">Newest First</option><option value="oldest" ${oldestFirst?'selected':''}>Oldest First</option></select></div></header>
    ${contacts.length?`<ol class="care-timeline" role="list">${contacts.map(i=>`<li>
    <span class="care-marker">${icon(interactionIcons[i.type] || 'message',16)}</span>
    <div class="care-date">${dated(i.date)}</div>
    <article class="card care-entry">
      <header class="care-entry-heading">
        <div class="care-entry-details">
          <div class="care-entry-title">
            <h3>${esc(interactionTypes.find(([type])=>type===i.type)?.[1] || i.type)}</h3>
          </div>
          <p class="muted">${i.id.startsWith('legacy-followup:')?'Imported follow-up history':'Contacted by '+esc(owner(i.author))}${i.followupId?' · Follow-up resolved':''}</p>
        </div>
        <details class="care-entry-menu">
          <summary class="icon-button" aria-label="Conversation actions">${icon('dots',18)}</summary>
          <div class="card care-entry-menu-options">
            ${btn('Edit','edit-interaction','','button',i.id)}
            ${btn('Delete','delete-interaction','','button',i.id)}
          </div>
        </details>
      </header>
      ${infoBlock('Conversation Summary',i.note)}
    ${i.prayer || i.nextAction?`<div class="care-notes">${i.prayer?infoBlock('Prayer Requests',i.prayer):''}${i.nextAction?infoBlock('Next Action / Commitment',i.nextAction):''}</div>`:''}</article></li>`).join('')}</ol>`:empty('No interactions recorded for this member.')}</section></div>`;
}
function record(id){
  const a=state.attendance.find(a=>a.date===id);
  edit={kind:'attendance',id};
  const list=[...state.members].filter(m=>!inactiveMember(m)||a?.present.includes(m.id)).sort((a,b)=>a.name.localeCompare(b.name));
  const eventTypes=['Sunday Service','CG gabungan'];
  const eventType=eventTypes.includes(a?.label)?a.label:'Other';
  const customEventName=eventType==='Other'?(a?.label || ''):'';
  modal(a?'Edit Attendance':'Record Attendance',form(`<div class="form-grid"><div class="field"><label for="attendance-date">Event date${requiredMark}</label><input id="attendance-date" type="date" name="date" value="${esc(a?.date || state.today)}" required></div><div class="field"><label for="attendance-event-name">Event name${requiredMark}</label><select id="attendance-event-name" name="eventType" required>${[...eventTypes,'Other'].map(name=>`<option value="${esc(name)}" ${name===eventType?'selected':''}>${esc(name)}</option>`).join('')}</select></div><label class="field wide attendance-custom-event" ${eventType==='Other'?'':'hidden'}><span>Other event name${requiredMark}</span><input type="text" name="customEventName" value="${esc(customEventName)}" maxlength="250" placeholder="Type an event name" ${eventType==='Other'?'required':''}></label></div><div class="attendance-members"><h3>Mark members present</h3><div class="attendance-list">${list.length?list.map(m=>`<label class="check-row"><input type="checkbox" name="present" value="${esc(m.id)}" ${a?.present.includes(m.id)?'checked':''}> ${esc(m.name)}</label>`).join(''):empty('Add members to start taking attendance.')}</div></div>`,'Save Attendance'),'attendance');
}
function task(id,memberId){
  if(!state.members.length){notify('Add a member before creating a follow-up.');return;}
  const f=state.followups.find(f=>f.id===id) || {};
  edit={kind:'task',id};
  const dateField=`<label class="field"><span>Date${requiredMark}</span><input type="date" name="due" value="${esc(f.due || '')}" required ${!id||f.due>=state.today?`min="${state.today}"`:''}></label>`;
  modal(id?'Edit Follow-up':'New Follow-up',form(`<div class="form-grid">${select('Member','member',state.members.map(m=>[m.id,m.name]),f.member || memberId)}${dateField}${select('Follow-up type','category',[['','Specific Follow-up'],'Routine Follow-up'],f.category || (f.reason==='Follow-up rutin GPC' || f.nextStep==='Follow-up rutin GPC'?'Routine Follow-up':''))}</div><label class="field"><span>Pastoral note${requiredMark}</span><textarea name="reason" required maxlength="5000" placeholder="What should happen next?">${esc(f.reason)}</textarea></label>`,'Save Follow-up'));
}
function interaction(memberId,interactionId='',followup){
  const record=state.interactions.find(item=>item.id===interactionId && item.member===memberId);
  if(interactionId&&!record){notify('This activity no longer exists.');return;}
  edit={kind:'interaction',id:interactionId,member:memberId,followupId:followup?.id};
  const next=state.followups.filter(f=>f.member===memberId&&f.status!=='Complete'&&f.due).sort((a,b)=>a.due.localeCompare(b.due))[0];
  const followupNotice=followup
    ?`<p class="muted wide"><strong>Follow-up</strong> · ${esc(followup.reason)}</p>`
    :!interactionId&&next
    ?`<p class="muted wide">This interaction will resolve the next follow-up scheduled for ${date(next.due,{year:'numeric',month:'short',day:'numeric'})}.</p>`
    :record?.followupId?'<p class="muted wide">This interaction resolved a planned next follow-up.</p>':'';
  modal(followup?'Complete Follow-up':interactionId?'Edit Activity':'Log Interaction',
    form(conversationFields(record,followupNotice),followup?'Save and Complete':interactionId?'Save Activity':'Save Interaction'));
}
function conversationFields(record,notice=''){
  const dateField=`<label class="field"><span>Date${requiredMark}</span><input type="date" name="date" value="${esc(record?.date ?? state.today)}" max="${esc(state.today)}" ${record?.date===''?'':'required'}></label>`;
  return `<div class="form-grid">${select('Interaction type','type',interactionTypes,record?.type || 'Call')}${dateField}${notice}</div><label class="field"><span>Conversation Summary${requiredMark}</span><textarea name="note" required maxlength="5000" placeholder="What happened, and what should happen next?">${esc(record?.note)}</textarea></label><label class="field">Prayer Requests<textarea name="prayer" maxlength="5000">${esc(record?.prayer)}</textarea></label>`;
}
function showFollowupActions(id){
  const followup=state.followups.find(f=>f.id===id);
  if(!followup)return;
  modal('Follow-up actions',`<div class="stack">
    ${btn('Edit','edit-followup-row','edit','button',id)}
    ${followup.status==='Complete'?btn('Schedule follow-up','member-task','calendar','button',followup.member):btn('Complete','complete-task','check','button',id)}
  </div>`);
}
function editFollowupRow(id){
  const followup=state.followups.find(f=>f.id===id);
  if(!followup)return;
  const record=careConversations(followup.member)[0];
  const deleteAction=followup.status==='Complete'?'':btn('Delete Follow-up','delete-task','trash','button',id);
  if(!record){
    modal('Edit follow-up',`<div class="stack"><p class="muted">No conversation recorded.</p>
      <div class="modal-actions">${deleteAction}${btn('Close','close')}</div></div>`);
    return;
  }
  edit={kind:'edit-followup-row',id,conversationId:record.id};
  modal('Edit follow-up',form(`<section class="form-section"><h3>Last Conversation</h3>
    ${conversationFields(record)}</section>`,'Save changes',deleteAction));
}
function followupAction(id,kind){
  const f=state.followups.find(f=>f.id===id);
  if(!f || f.status==='Complete')return;
  if(kind==='complete-task'){interaction(f.member,'',f);return;}
  edit={kind,id};
  if(kind==='delete-task'){
    modal('Delete Follow-up',form(`<p>Delete the follow-up for <strong>${esc(member(f.member)?.name || 'this member')}</strong> scheduled for <strong>${fullDate(f.due)}</strong>?</p>`,'Delete Follow-up'));
    return;
  }
  modal('Reschedule Follow-up',form(`<label class="field"><span>New due date${requiredMark}</span><input type="date" name="due" value="${esc(f.due)}" min="${state.today}" required></label>`,'Reschedule',btn('Delete','delete-task','trash','button',id)));
}
function editInteraction(id){
  const record=state.interactions.find(item=>item.id===id);
  if(!record){notify('This activity no longer exists.');return;}
  interaction(record.member,id);
}
async function deleteInteraction(id){
  const record=state.interactions.find(item=>item.id===id);
  if(!record){notify('This activity no longer exists.');return;}
  if(!confirm('Delete this activity? This cannot be undone.'))return;
  const data=structuredClone({version:state.version,members:state.members,attendance:state.attendance,followups:state.followups,interactions:state.interactions.filter(item=>item.id!==id)});
  const followup=record.followupId&&data.followups.find(item=>item.id===record.followupId);
  if(followup?.status==='Complete'){
    followup.status='Open';
    delete followup.completedOn;
  }
  try{
    const result=await api('state','PUT',data);
    Object.assign(state,data,result);
  }catch(error){
    if(error.status===409){
      state=await api('state');
      render();
    }
    throw error;
  }
  render();
  notify('Activity deleted.');
}
async function saveEditor(formNode){
  const fields=new FormData(formNode);
  const values=Object.fromEntries(fields);
  const {kind,id,member:memberId}=edit;
  if(kind==='delete-member'){
    Object.assign(state,await api('members','DELETE',{id,version:state.version}));
    closeModal();
    navigate('members');
    notify('Member deleted.');
    return;
  }
  let savedInteractionId='';
  const data=structuredClone({version:state.version,members:state.members,attendance:state.attendance,followups:state.followups,interactions:state.interactions});
  if(kind==='member'){
    const previous=member(id);
    const married=values.maritalStatus==='Menikah';
    const spouseName=married?(values.spouseName ?? previous?.spouseName ?? '').trim():'';
    let spouseId=married?(values.spouseId ?? previous?.spouseId ?? ''):'';
    if(!spouseId && spouseName){
      const matches=data.members.filter(person=>person.id!==id && person.name.trim().toLowerCase()===spouseName.toLowerCase());
      if(matches.length>1)throw Error('More than one member has that name. Select the husband or wife from the directory list.');
      if(matches.length===1)spouseId=matches[0].id;
    }
    const entry={id:id||uid(),created:state.today,...previous,...values,
      anniversary:values.maritalStatus==='Menikah'
        ? values.anniversary || values.legacyAnniversary || ''
        : previous?.anniversary || values.legacyAnniversary || '',
      spouseId,
      spouseName:spouseId?'':spouseName,
      ministry:fields.getAll('ministry'),name:values.name.trim()};
    delete entry.legacyAnniversary;
    if(previous) data.members=data.members.map(m=>m.id===id?entry:m);
    else data.members.push(entry);
    const unlinkSpouse=(personId,spouseId)=>{
      const spouse=data.members.find(person=>person.id===spouseId);
      if(spouse?.spouseId===personId){
        spouse.spouseId='';
        spouse.spouseName='';
      }
    };
    if(previous?.spouseId && previous.spouseId!==spouseId)unlinkSpouse(entry.id,previous.spouseId);
    if(spouseId){
      const linkedSpouse=data.members.find(person=>person.id===spouseId);
      if(linkedSpouse){
        if(linkedSpouse.spouseId && linkedSpouse.spouseId!==entry.id)unlinkSpouse(linkedSpouse.id,linkedSpouse.spouseId);
        linkedSpouse.spouseId=entry.id;
        linkedSpouse.spouseName='';
        linkedSpouse.maritalStatus='Menikah';
      }
    }
  }
  if(kind==='newcomer'){
    data.members.push({
      id:uid(),
      created:state.today,
      name:values.name.trim(),
      membershipStatus:'NON MEMBER - NEW',
    });
  }
  if(kind==='attendance'){
    if(values.date>state.today) throw Error('Choose today or an earlier event date.');
    if(values.date!==id && data.attendance.some(a=>a.date===values.date)) throw Error('Attendance already exists on that date. Open the event to edit it.');
    const label=values.eventType==='Other'?values.customEventName.trim():values.eventType;
    if(!label) throw Error('Enter an event name.');
    data.attendance=data.attendance.filter(a=>a.date!==id);
    data.attendance.push({date:values.date,label,present:fields.getAll('present')});
  }
  if(kind==='task'){
    const previous=state.followups.find(f=>f.id===id);
    if((!id||values.due!==previous?.due)&&previous?.status!=='Complete'&&(!validDate(values.due)||values.due<state.today)) throw Error('Choose today or a later date for the next follow-up.');
    const entry={...previous,...values,id:id||uid(),owner:previous?.owner ?? state.user.id,status:previous?.status || 'Open'};
    data.followups=data.followups.filter(f=>f.id!==id);
    data.followups.push(entry);
  }
  if(kind==='edit-followup-row'){
    const followup=data.followups.find(f=>f.id===id);
    if(!followup)throw Error('This follow-up no longer exists.');
    const record=data.interactions.find(item=>item.id===edit.conversationId && item.member===followup.member);
    if(!record)throw Error('This conversation no longer exists.');
    const {type,date,note,prayer}=values;
    Object.assign(record,{type,date,note,prayer});
  }
  if(kind==='delete-task'){
    if(!data.followups.some(f=>f.id===id && f.status!=='Complete'))throw Error('This follow-up is no longer open.');
    if(data.interactions.some(item=>item.followupId===id))throw Error('This follow-up is linked to a conversation and cannot be deleted.');
    data.followups=data.followups.filter(f=>f.id!==id);
  }
  if(kind==='reschedule-task'){
    const followup=data.followups.find(f=>f.id===id && f.status!=='Complete');
    if(!followup)throw Error('This follow-up is no longer open.');
    if(!validDate(values.due)||values.due<state.today)throw Error('Choose today or a later date for the next follow-up.');
    followup.due=values.due;
    if(followup.status==='Overdue')followup.status='Open';
  }
  if(kind==='interaction'){
    const previous=data.interactions.find(item=>item.id===id);
    const entry={...previous,...values,id:id||uid(),member:memberId,author:previous?.author || state.user.id};
    if(edit.followupId)entry.followupId=edit.followupId;
    savedInteractionId=entry.id;
    if(previous) data.interactions=data.interactions.map(item=>item.id===id?entry:item);
    else data.interactions.push(entry);
  }
  const result=await api('state','PUT',data);
  Object.assign(state,data,result);
  render();
  closeModal();
  const savedInteraction=kind==='interaction'&&!id&&state.interactions.find(item=>item.id===savedInteractionId);
  if(kind==='delete-task'){
    notify('Follow-up deleted.');
  }else if(savedInteraction?.followupId){
    const scheduled=state.followups.find(task=>task.member===memberId && task.status!=='Complete'
      && !data.followups.some(previous=>previous.id===task.id));
    notify(scheduled
      ? `Follow-up completed. Next routine follow-up scheduled for ${fullDate(scheduled.due)}.`
      : 'Follow-up completed and removed from Upcoming Follow-ups.');
  }else{
    notify(kind==='interaction'&&id?'Activity updated.':'Changes saved.');
  }
}
function profile(){
  modal(state.user.name,`<div class="stack"><p class="muted">${esc(state.user.role)}</p>${btn('Sign Out','logout','logout')}${btn('Notification Settings','go','settings','button','settings')}</div>`);
}
function notifications(){
  const f=openTasks().filter(f=>!f.owner||f.owner===state.user.id);
  const b=birthdays(7).filter(m=>!m.owner||m.owner===state.user.id);
  const a=anniversaries(7).filter(m=>!m.owner||m.owner===state.user.id);
  const todayEvents=[
    ...b.filter(m=>m.days===0).map(person=>({person,type:'Birthday'})),
    ...a.filter(m=>m.days===0).map(person=>({person,type:'Anniversary'}))
  ];
  const todayNotice=todayEvents.length?`<section class="notification-today" aria-labelledby="notification-today-heading"><h3 id="notification-today-heading">Today's events</h3><div class="notification-events">${todayEvents.map(({person,type})=>`<div class="notification-event">${avatar(person)}<div>${personLink(person)}<small>${type}</small></div></div>`).join('')}</div></section>`:'';
  modal('Notifications',`<div class="stack">${todayNotice}<div><h3>Upcoming birthdays</h3>${birthdayRows(b.filter(m=>m.days>0),'birthdays','No upcoming birthdays in this period.')}</div><div><h3>Upcoming anniversaries</h3>${birthdayRows(a.filter(m=>m.days>0),'anniversaries','No upcoming anniversaries in this period.')}</div><div><h3>Assigned follow-ups</h3>${f.length?f.slice(0,5).map(item=>`<div class="timeline-item">${btn(member(item.member)?.name || 'Follow-up','task','','button',item.id)} <span class="muted">${date(item.due)}</span></div>`).join(''):empty('No open follow-ups assigned to you.')}</div>${btn('Notification Settings','go','settings','button','settings')}</div>`);
}
async function push(enable){
  if(!('serviceWorker' in navigator) || !('PushManager' in window))throw Error('Push is unavailable in this browser. On iOS, open GPC Care from your Home Screen.');
  if(enable&&!state.vapid)throw Error('Push needs to be configured on the server first.');
  const registration=await navigator.serviceWorker.getRegistration();
  if(!registration)throw Error('The app is still preparing. Try again in a moment.');
  let subscription=await registration.pushManager.getSubscription();
  if(enable){
    const key=Uint8Array.from(atob(state.vapid.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(state.vapid.length/4)*4,'=')),c=>c.charCodeAt(0));
    if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    await api('push','PUT',subscription.toJSON());
  }else if(subscription){
    await api('push','DELETE',{endpoint:subscription.endpoint});
    await subscription.unsubscribe();
  }
  notify(enable?'Push enabled on this device.':'Push disabled on this device.');
}
function login(){
  root.innerHTML=`<main class="login"><div class="glow glow-a"></div><div class="glow glow-b"></div><section class="card stack">${brand()}<h1>Sign in</h1><p class="muted">Sign in with your GPC Care account.</p><form id="login" class="stack">${field('Email or account ID','email','','text',true)}${passwordField('Password','password')}<p class="error" role="alert"></p><button class="button primary">Sign In</button></form></section></main>`;
  root.querySelector('[name=email]').autocomplete='username';
  motion.loginIn();
}
async function showLogin(){

  memberQuery='';
  followupQuery='';
  memberFilters={};
  state=null;
  dashboardCalendarSelection=null;
  attendanceMonth=undefined;
  calendarRequestId++;
  googleMonth=googleMonthEvents=googleCalendarError=null;
  calendarLoading=false;
  login();
}
async function initialize(first=false){
  try{state=await api('state');render(first);refreshGoogleCalendar();}
  catch(error){if(error.status===401)await showLogin();else root.innerHTML=`<main class="content"><p class="error">${esc(error.message)}</p><button class="button" data-action="refresh">Try Again</button></main>`;}
}
let transitioning=false,pendingTransition=false;
async function transition(){
  if(transitioning){pendingTransition=true;return;}
  transitioning=true;
  await motion.pageOut();
  transitioning=false;
  render();
  refreshGoogleCalendar();
  if(!currentMemberPage()?.section)window.scrollTo(0,0);
  if(pendingTransition){pendingTransition=false;transition();}
}
document.addEventListener('pointerover',event=>{
  const card=event.target.closest('.metric');
  if(card)motion.lift(card,true);
});
document.addEventListener('pointerout',event=>{
  const card=event.target.closest('.metric');
  if(card&&!(event.relatedTarget&&card.contains(event.relatedTarget)))motion.lift(card,false);
});
function toggleMenu(){
  const layoutNode=root.querySelector('.layout');
  if(!layoutNode)return;
  if(layoutNode.classList.contains('nav-open'))motion.drawerOut();
  else motion.drawerIn();
}
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const menu=event.target.closest('.care-entry-menu[open]');
  if(!menu)return;
  menu.open=false;
  menu.querySelector('summary').focus();
});
document.addEventListener('click',async event=>{
  const toggle=event.target.closest('.care-entry-menu summary');
  for(const menu of document.querySelectorAll('.care-entry-menu[open]')){
    if(toggle?.parentElement===menu)continue;
    menu.open=false;
    if(menu.contains(event.target))menu.querySelector('summary').focus();
  }
  const calendarDay=event.target.closest('[data-calendar-date], [data-calendar-today]');
  if(calendarDay){
    dashboardCalendarSelection=calendarDay.dataset.calendarDate ?? state.today;
    updateDashboardCalendar();
    return;
  }
  const button=event.target.closest('[data-action]');
  if(button?.dataset.action==='sort-followups'){
    const key=button.dataset.id;
    followupDirection=key===followupSort?-followupDirection:key==='conversation'?-1:1;
    followupSort=key;
    const results=root.querySelector('#followup-results');
    results.innerHTML=followupResults();

    results.querySelector('[aria-sort] button')?.focus();
    return;
  }
  if(!button)return;
  const {action,id=''}=button.dataset;
  try{
    if(action==='clear-member-search'){
      const search=document.querySelector('#member-search');
      search.value='';
      memberQuery='';
      search.focus();
      filterMembers();
    }
    if(action==='member-filters')showMemberFilters();
    if(action==='clear-member-filters'){
      memberFilters={};
      filterMembers();
      closeModal();
    }
    if(action==='toggle-password'){
      const input=document.getElementById(button.getAttribute('aria-controls'));
      const show=input.type==='password';
      input.type=show?'text':'password';
      const label=button.getAttribute('aria-label').replace(/^(Show|Hide) /,show?'Hide ':'Show ');
      button.setAttribute('aria-label',label);
      button.title=label;
      button.innerHTML=icon(show?'eye-off':'eye',18);
      return;
    }
    if(action==='go'){if(dialog.open)closeModal();navigate(id);}
    if(action==='menu')toggleMenu();
    if(action==='close')closeModal();
    if(action==='record')record(id);
    if(action==='member'){if(dialog.open)closeModal();location.hash=memberPageHash(id);}
    if(action==='edit-member')editMember(id);
    if(action==='delete-member' && state.canDeleteMember && member(id)){
      edit={kind:'delete-member',id};
      modal('Delete Member',form(`<p>Permanently delete <strong>${esc(member(id).name)}</strong> from the member directory?</p>`,'Delete Member','','danger'));
      dialog.querySelector('[data-action="close"][type="button"]')?.focus();
    }
    if(action==='add-newcomer')addNewcomer();
    if(action==='task')task(id);
    if(action==='followup-actions')showFollowupActions(id);
    if(action==='edit-followup-row')editFollowupRow(id);
    if(action==='member-task')task('',id);
    if(['complete-task','reschedule-task','delete-task'].includes(action))followupAction(id,action);
    if(action==='interaction')interaction(id);
    if(action==='edit-interaction')editInteraction(id);
    if(action==='delete-interaction')await deleteInteraction(id);
    if(action==='profile')profile();
    if(action==='notifications')notifications();
    if(action==='calendar-prev'){calendarOffset--;render();refreshGoogleCalendar();}
    if(action==='calendar-next'){calendarOffset++;render();refreshGoogleCalendar();}
    if(action==='calendar-today'){calendarOffset=0;render();refreshGoogleCalendar();}
    if(action==='calendar-subscribe'){
      const googleCalendar=window.open('about:blank','_blank');
      try{
        const calendarUrl=state.calendarUrl || (await api('calendar-token','POST')).url;
        state.calendarUrl=calendarUrl;
        const subscribeUrl=new URL('https://calendar.google.com/calendar/r');
        subscribeUrl.searchParams.set('cid',new URL(calendarUrl,location.origin).href);
        if(googleCalendar){
          googleCalendar.opener=null;
          googleCalendar.location.replace(subscribeUrl.href);
        }else location.assign(subscribeUrl.href);
      }catch(error){
        googleCalendar?.close();
        throw error;
      }
    }
    if(action==='logout'){
      const registration=await navigator.serviceWorker?.getRegistration().catch(()=>null);
      const sub=await registration?.pushManager?.getSubscription().catch(()=>null);
      if(sub)await api('push','DELETE',{endpoint:sub.endpoint});
      await api('logout','POST');closeModal();await showLogin();
    }
    if(action==='push-enable'||action==='push-disable')await push(action==='push-enable');
    if(action==='refresh')await initialize();
    if(action==='install'&&installPrompt){await installPrompt.prompt();installPrompt=null;render();}
  }catch(error){notify(error.message);}
});
document.addEventListener('submit',async event=>{
  const formNode=event.target;
  if(formNode.id==='member-filters'){
    event.preventDefault();
    memberFilters=Object.fromEntries(new FormData(formNode));
    filterMembers();
    closeModal();
    return;
  }
  if(!['editor','preferences','member-options','login','create-user','change-password'].includes(formNode.id))return;
  event.preventDefault();
  if(busy)return;
  busy=true;
  const submit=formNode.querySelector('button:not([type]),button[type="submit"]');
  if(submit)submit.disabled=true;
  try{
    if(formNode.id==='editor')await saveEditor(formNode);
    if(formNode.id==='login'){
      await api('login','POST',Object.fromEntries(new FormData(formNode)));
      if(dialog.open)closeModal();
      await initialize(true);
    }
    if(formNode.id==='change-password'){
      const {currentPassword,newPassword,confirmPassword}=Object.fromEntries(new FormData(formNode));
      if(newPassword!==confirmPassword) throw Error('New passwords do not match.');
      await api('password','PUT',{currentPassword,newPassword});
      await showLogin();
      notify('Password changed. Sign in with your new password.');
    }
    if(formNode.id==='create-user'){
      await api('users','POST',Object.fromEntries(new FormData(formNode)));
      state=await api('state');
      render();notify('User account created.');
    }
    if(formNode.id==='preferences'){
      const values=new FormData(formNode), preferences={telegram:values.get('telegram')?.trim() || '',birthdays:values.has('birthdays'),inactivity:values.has('inactivity'),followups:values.has('followups')};
      await api('preferences','PUT',preferences);
      state=await api('state');
      render();notify('Preferences saved.');
    }
    if(formNode.id==='member-options'){
      const values=new FormData(formNode);
      const options=Object.fromEntries(memberOptionKeys.map(key=>[
        key,values.get(key).split(/\r?\n/).map(value=>value.trim()).filter(Boolean),
      ]));
      await api('member-options','PUT',{version:state.version,options});
      state=await api('state');
      render();notify('Member dropdown options saved.');
    }
  }catch(error){
    if(error.status===409 && formNode.id==='change-password'){
      await showLogin();notify(error.message);
    }else if(error.status===409 && formNode.id!=='create-user') {
      state=await api('state');
      closeModal();render();notify(error.message);
    }else{
      const message=formNode.querySelector('.error');
      if(message){message.textContent=error.message;if(formNode.id==='login')motion.loginError();}
      else notify(error.message);
    }
  }finally{busy=false;if(submit)submit.disabled=false;}
});
function showMemberFilters(){
  const values=key=>[...new Set([...state.memberOptions[key],...state.members.map(m=>m[key]).filter(Boolean)])];
  const choices=(label,key,options,blank='Not specified',filterKey=key)=>select(label,filterKey,[
    ['','Any'],['__unspecified__',blank],...options
  ],memberFilters[filterKey]);
  const ministries=[...new Set([...ministryOptions,...state.members.flatMap(m=>m.ministry || [])])];
  modal('Filter members',`<form id="member-filters" class="stack">
    ${choices('Gender','gender',values('gender'))}
    ${choices('Marital status','maritalStatus',values('maritalStatus'))}
    ${choices('Member status','membershipStatus',values('membershipStatus'),'Not specified','memberStatus')}
    ${choices('Ministry','ministry',ministries,'No ministry')}
    ${select('Last attended','lastAttended',[['','Any time'],['never','Never'],['30','Last 30 days'],['31-90','31–90 days ago'],['90+','Over 90 days ago']],memberFilters.lastAttended)}
    <div class="modal-actions">${btn('Clear filters','clear-member-filters')}<button class="button primary">Apply filters</button></div>
  </form>`);
}
function filterMembers(){
  const rows=document.querySelector('#member-results');
  if(!rows)return;
  rows.innerHTML=memberRows(memberQuery,memberFilters);
  document.querySelector('#clear-member-search').hidden=!memberQuery;
  document.querySelector('#member-filter-button span').textContent=memberFilterLabel();
  motion.listIn();
}
document.addEventListener('input',event=>{
  if(event.target.id==='followup-search'){
    followupQuery=event.target.value;
    document.querySelector('#followup-results').innerHTML=followupResults();

    return;
  }
  if(event.target.id!=='member-search')return;
  memberQuery=event.target.value;
  filterMembers();
});
document.addEventListener('change',event=>{
  if(event.target.id==='attendance-event-name'){
    const customField=event.target.form.querySelector('.attendance-custom-event');
    const customInput=event.target.form.elements.customEventName;
    const isOther=event.target.value==='Other';
    customField.hidden=!isOther;
    customInput.required=isOther;
    if(isOther)customInput.focus();
  }
  if(event.target.name==='maritalStatus' && edit?.kind==='member'){
    syncMemberFamilyFields(event.target.form);
  }
  if(event.target.name==='spouseId' && edit?.kind==='member')syncMemberFamilyFields(event.target.form);
  if(event.target.id==='care-order'){
    oldestFirst=event.target.value==='oldest';
    updateMemberTab();
    document.getElementById('care-order')?.focus({preventScroll:true});
  }
  if(event.target.id==='range'){attendanceMonth=event.target.value;render();document.getElementById("range")?.focus({preventScroll:true});}
  if(event.target.id==='followup-filter'){followupFilter=event.target.value;render();document.getElementById('followup-filter')?.focus({preventScroll:true});}
});
dialog.addEventListener('cancel',event=>{event.preventDefault();closeModal();});
window.addEventListener('hashchange',()=>{
  if(state && !transitioning && updateMemberTab())return;

  transition();
});
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;if(route()==='settings')render();});
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshGoogleCalendar();});
setInterval(()=>{if(!document.hidden)refreshGoogleCalendar();},60_000);
motion.ready();
initialize(true);
