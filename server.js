import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual, scryptSync, createHash } from 'node:crypto';
import { openStorage } from './storage.js';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { googleCalendar, googleCalendarSecret, monthEvents } from './google-calendar.js';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demo, empty } from './seed.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)),'public');

const production = Boolean(process.env.CRM_USERS);
const googleCalendarEnabled = production && existsSync(googleCalendarSecret);
const roles = new Set(['Admin', 'Elder', 'Staff']);
const defaultMemberOptions = {
  gender: ['Male','Female'],
  maritalStatus: ['Single','Menikah','Cerai','Janda/duda'],
  membershipStatus: [
    'MEMBER - Active',
    'MEMBER - Inactive - In Transition',
    'MEMBER - Inactive - Need to Confirm',
    'MEMBER - Non Communicant',
    'NON MEMBER',
    'NON MEMBER - NEW',
    'Pindah/Keluar',
  ],
};
const memberOptionKeys = Object.keys(defaultMemberOptions);
const inactiveMember = member => /^MEMBER - Inactive(?: - |$)|^Pindah\/Keluar$/i.test(member.membershipStatus?.trim());
function memberOptionsOrDefault(options){
  return Object.fromEntries(memberOptionKeys.map(key=>[
    key,key==='membershipStatus' && Array.isArray(options?.[key])
      ? [...new Set([
          ...defaultMemberOptions[key],
          ...options[key]
            .map(value=>['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value)?'NON MEMBER - NEW':value)
            .filter(value=>!['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value)),
        ])]
      : Array.isArray(options?.[key]) ? options[key] : defaultMemberOptions[key],
  ]));
}
function validateMemberOptions(input){
  if(!input || typeof input!=='object' || Array.isArray(input)) fail('Enter valid member dropdown options.');
  const options={};
  for(const key of memberOptionKeys){
    const values=input[key];
    if(!Array.isArray(values) || values.length>50) fail('Each member dropdown must have 1–50 options.');
    const clean=values.map(value=>typeof value==='string'?value.trim():'');
    if(clean.some(value=>!value || value.length>100 || /[\u0000-\u001f\u007f]/.test(value))
      || new Set(clean.map(value=>value.toLowerCase())).size!==clean.length) fail('Dropdown options must be unique, non-empty text of 100 characters or fewer.');
    if(!clean.length && key==='membershipStatus') fail('Member status needs at least one option.');
    options[key]=clean;
  }
  return options;
}
if (production && !/^https:\/\/[^/]+$/.test(process.env.CRM_ORIGIN || '')) throw Error('Set CRM_ORIGIN to the public HTTPS origin.');
const demoAdmin = {id:'admin',name:'Admin',email:'admin',password:'admin'};
const users = production ? JSON.parse(process.env.CRM_USERS) : [demoAdmin,...demo.users];
if (production && (!Array.isArray(users) || !users.length || new Set(users.map(u => u.id)).size !== users.length || new Set(users.map(u => u.email?.toLowerCase())).size !== users.length || users.some(u => !u.id || !u.name || !u.email || (!/^[a-f0-9]{128}$/.test(u.passwordHash || '') && (typeof u.password !== 'string' || u.password.length < 12)) || (u.role !== undefined && !roles.has(u.role))))) throw Error('CRM_USERS requires unique IDs and emails, names, valid roles, and a password hash or a password of at least 12 characters.');
const day = () => new Intl.DateTimeFormat('en-CA',{timeZone:process.env.CRM_TIMEZONE || 'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
process.umask(0o077);
const storage = await openStorage(production, production ? empty : demo);
const { read, write } = storage;
const conflict = () => fail('Someone updated the records. Reload and try again.',409);
const update = async fn => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await read(), state = JSON.parse(row.state);
    fn(state);
    if (await write(state,row.version)) return;
  }
  conflict();
};
function isoDate(year,month,day){
  if(year<1000 || year>9999 || month<1 || month>12 || day<1
    || day>new Date(Date.UTC(year,month,0)).getUTCDate()) return '';
  return `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
function parseLegacyAnniversary(value){
  if(typeof value!=='string') return '';
  const text=value.trim();
  let match=text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/);
  if(match) return isoDate(Number(match[1]),Number(match[2]),Number(match[3]));
  match=text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if(match){
    const first=Number(match[1]),second=Number(match[2]),year=Number(match[3]);
    if(first>12 && second<=12) return isoDate(year,second,first);
    if(second>12 && first<=12) return isoDate(year,first,second);
    return '';
  }
  const months={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
  match=text.match(/^(?:[a-z]{3,9},?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9}),?\s+(\d{4})$/i)
    || text.match(/^([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i);
  if(!match) return '';
  const monthFirst=/^[a-z]/i.test(match[1]);
  const month=months[(monthFirst?match[1]:match[2]).slice(0,3).toLowerCase()];
  return month ? isoDate(Number(match[3]),month,Number(monthFirst?match[2]:match[1])) : '';
}
async function normalizeMembershipStatuses(){
  for(let attempt=0;attempt<5;attempt++){
    const row=await read(),state=JSON.parse(row.state);
    let converted=0;
    for(const member of state.members){
      if(Object.hasOwn(member,'status')){
        delete member.status;
        converted++;
      }
      if(['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(member.membershipStatus)){
        member.membershipStatus='NON MEMBER - NEW';
        converted++;
      }
    }
    if(state.memberOptions && Object.hasOwn(state.memberOptions,'status')){
      delete state.memberOptions.status;
      converted++;
    }
    if(Array.isArray(state.memberOptions?.membershipStatus)){
      const normalized=[...new Set(state.memberOptions.membershipStatus
        .map(value=>['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value)?'NON MEMBER - NEW':value)
        .filter(value=>!['NON MEMBER (New Comer)','NON MEMBER - New Comer'].includes(value)))];
      if(normalized.join('\n')!==state.memberOptions.membershipStatus.join('\n')){
        state.memberOptions.membershipStatus=normalized;
        converted++;
      }
    }
    if(!converted) return;
    if(await write(state,row.version)){
      console.log(`Normalized ${converted} member status${converted===1?'':' records or options'}.`);
      return;
    }
  }
  throw Error('Could not normalize member statuses because records kept changing.');
}
await normalizeMembershipStatuses();

async function normalizeAnniversaries(){
  for(let attempt=0;attempt<5;attempt++){
    const row=await read(),state=JSON.parse(row.state);
    let converted=0;
    for(const member of state.members){
      const anniversary=parseLegacyAnniversary(member.anniversary);
      if(anniversary && anniversary!==member.anniversary){
        member.anniversary=anniversary;
        converted++;
      }
    }
    if(!converted) return;
    if(await write(state,row.version)){
      console.log(`Normalized ${converted} anniversary date${converted===1?'':'s'}.`);
      return;
    }
  }
  throw Error('Could not normalize anniversary dates because records kept changing.');
}
await normalizeAnniversaries();
function reconcileSpouseRelationships(state){
  const membersById=new Map(state.members.map(member=>[member.id,member]));
  const membersByName=new Map();
  for(const member of state.members){
    const key=typeof member.name==='string'?member.name.trim().toLowerCase():'';
    if(!key)continue;
    membersByName.set(key,[...(membersByName.get(key)||[]),member]);
  }
  let changed=0;
  const set=(member,key,value)=>{
    if(member[key]!==value){member[key]=value;changed++;}
  };
  for(const member of state.members){
    if(member.maritalStatus!=='Menikah'){
      const spouse=membersById.get(member.spouseId);
      if(spouse?.spouseId===member.id){
        set(spouse,'spouseId','');
        set(spouse,'spouseName','');
      }
      if(member.spouseId)set(member,'spouseId','');
      if(member.spouseName)set(member,'spouseName','');
      continue;
    }
    if(!member.spouseId && typeof member.spouseName==='string' && member.spouseName.trim()){
      const matches=(membersByName.get(member.spouseName.trim().toLowerCase())||[])
        .filter(candidate=>candidate.id!==member.id);
      const candidateSpouseName=matches[0]?.spouseName?.trim().toLowerCase();
      if(matches.length===1 && (!matches[0].spouseId || matches[0].spouseId===member.id)
        && (!candidateSpouseName || candidateSpouseName===member.name.trim().toLowerCase())){
        set(member,'spouseId',matches[0].id);
        set(member,'spouseName','');
      }
    }
  }
  for(const member of state.members){
    const spouse=membersById.get(member.spouseId);
    if(member.maritalStatus!=='Menikah' || !spouse || spouse.id===member.id
      || (spouse.spouseId && spouse.spouseId!==member.id)) continue;
    set(member,'spouseName','');
    set(spouse,'spouseId',member.id);
    set(spouse,'spouseName','');
    set(spouse,'maritalStatus','Menikah');
  }
  return changed;
}
async function normalizeSpouseRelationships(){
  for(let attempt=0;attempt<5;attempt++){
    const row=await read(),state=JSON.parse(row.state);
    const changed=reconcileSpouseRelationships(state);
    if(!changed)return;
    if(await write(state,row.version)){
      console.log(`Reconciled ${changed} spouse relationship field${changed===1?'':'s'}.`);
      return;
    }
  }
  throw Error('Could not reconcile spouse relationships because records kept changing.');
}
await normalizeSpouseRelationships();
const digest = token => createHash('sha256').update(token).digest('hex');
const configuredUsers = users.map(u => ({
  id: u.id, name: u.name, email: u.email, role: u.role ?? 'Admin',
  hash: u.passwordHash ? Buffer.from(u.passwordHash, 'hex') : u.password && scryptSync(u.password, u.id, 64),
}));
async function listAuthUsers() {
  if (!storage.listUsers) return configuredUsers;
  const [managed,passwords] = await Promise.all([storage.listUsers(),storage.listPasswords()]);
  return configuredUsers.concat(managed.map(({passwordHash,...user}) => ({
    ...user, hash: Buffer.from(passwordHash, 'hex'),
  }))).map(user=>{
    const credential = passwords.get(user.id);
    if(!credential) return user;
    const [salt,hash] = credential.split(':');
    return {...user,salt,hash:Buffer.from(hash,'hex'),credential};
  });
}
// GPC Care has one Elder handling follow-ups. Keep ownership tied to his account.
const danielFollowupOwner = production
  ? (await listAuthUsers()).find(user => user.id === '11a8beefc07d946653663b99c4531546' && user.role === 'Elder')?.id
  : undefined;
const vapid = process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY;
const webpush = vapid ? (await import('web-push')).default : null;
if(vapid) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com',process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY);
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.webmanifest':'application/manifest+json'};
const publicFiles=new Set(['/','/index.html','/styles.css','/app.js','/motion.js','/icons.js','/gsap.min.js','/sw.js','/manifest.webmanifest','/icon-192.png','/icon-512.png','/dm-sans.woff2','/manrope.woff2']);
const attempts=new Map();
function fail(message,status=400){throw Object.assign(Error(message),{status});}
async function body(req){
  let data='';
  for await(const chunk of req){data+=chunk;if(data.length>500000)fail('Request too large.',413);}
  try{return JSON.parse(data);}catch{fail('Invalid request.');}
}
function isFollowupOwner(value, users, memberIds) {
  return typeof value==='string' && (value==='' || users.some(user=>user.id===value)
    || (value.startsWith('member:') && memberIds.has(value.slice(7))));
}
function validScheduleDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
}

function twoMonthsAfter(value) {
  const date = new Date(value + 'T00:00:00Z');
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 3, 0);
  date.setUTCDate(Math.min(date.getUTCDate(), dayOfMonth));
  return date.toISOString().slice(0, 10);
}

function ensureSchedule(state, today, previous = null) {
  const previousStatus = new Map((previous || []).map(task => [task.id, task.status]));
  for (const task of state.followups) {
    if (danielFollowupOwner) task.owner = danielFollowupOwner;
    if (task.status === 'Complete' && !task.completedOn && previousStatus.get(task.id) !== 'Complete' && previous !== null) {
      task.completedOn = today;
    }
  }
  const initialSlots = Array.from({length:8}, (_,week) => {
    const date = new Date(today + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + (7-date.getUTCDay())%7 + week*7);
    const due = date.toISOString().slice(0,10);
    return {due,count:state.followups.filter(task => task.status !== 'Complete' && task.due === due).length};
  });
  for (const member of state.members) {
    const tasks = state.followups.filter(task => task.member === member.id);
    const membership = (member.membershipStatus || '').toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s/g,'');
    if (membership !== 'member-active') continue;
    const completed = tasks.filter(task => task.status === 'Complete');
    const contactDate = task => [task.contacted, task.met].filter(validScheduleDate).sort().at(-1) || [task.completedOn,task.due].find(validScheduleDate) || '';
    completed.sort((a,b) => contactDate(b).localeCompare(contactDate(a)));
    const last = completed[0];
    const recentInteraction = state.interactions.filter(item => item.member === member.id).map(item => item.date).sort().at(-1);
    const anchor = [last && contactDate(last), recentInteraction].filter(Boolean).sort().at(-1);
    const limit = twoMonthsAfter(anchor || today);
    const pending = tasks.filter(task => task.status !== 'Complete');
    if (pending.some(task => task.due && task.due <= limit)) continue;
    const routine = pending.find(task => task.reason === 'Follow-up rutin GPC' || task.nextStep === 'Follow-up rutin GPC');
    if (routine) {
      routine.due = limit;
      continue;
    }
    let due = limit;
    if (!anchor && !tasks.length) {
      const slot = initialSlots.reduce((best,item) => item.count < best.count ? item : best);
      due = slot.due;
      slot.count++;
    }
    state.followups.push({id:randomBytes(12).toString('hex'), member:member.id,
      owner:danielFollowupOwner || last?.owner || member.owner || '', due, status:'Open', reason:'Follow-up rutin GPC',
      nextStep:'Follow-up rutin GPC', contactStage:'Belum dihubungi'});
  }
}

// Imported interactions without an account author stay private until attributed.
function pastoralRecords(state,userId){
  const followups=state.followups.filter(task=>task.owner===userId);
  const ownedIds=new Set(followups.map(task=>task.id));
  const interactions=state.interactions.filter(item=>item.author===userId).map(item=>{
    if(!item.followupId || ownedIds.has(item.followupId)) return item;
    const {followupId,...visible}=item;
    return visible;
  });
  const members=state.members.map(({sourceNote,sourceFollowupStatus,...member})=>member);
  return {members,followups,interactions};
}

function mergePastoralRecords(data,state,userId){
  if(!data || ['members','attendance','followups','interactions'].some(key=>!Array.isArray(data[key]))) fail('Invalid church records.');
  const privateFollowups=state.followups.filter(task=>task.owner!==userId);
  const privateInteractions=state.interactions.filter(item=>item.author!==userId);
  const privateTaskIds=new Set(privateFollowups.map(task=>task.id));
  const privateInteractionIds=new Set(privateInteractions.map(item=>item.id));
  if(data.followups.some(task=>!task || task.owner!==userId || privateTaskIds.has(task.id))
    || data.interactions.some(item=>!item || item.author!==userId || privateInteractionIds.has(item.id) || privateTaskIds.has(item.followupId))) {
    fail('You can only change your own pastoral care records.',403);
  }

  const existingInteractions=new Map(state.interactions.map(item=>[item.id,item]));
  for(const item of data.interactions){
    const previous=existingInteractions.get(item.id);
    if(previous?.followupId && privateTaskIds.has(previous.followupId)) item.followupId=previous.followupId;
  }
  const existingMembers=new Map(state.members.map(member=>[member.id,member]));
  for(const member of data.members){
    if(!member) continue;
    for(const key of ['sourceNote','sourceFollowupStatus']){
      delete member[key];
      const previous=existingMembers.get(member.id);
      if(previous && Object.hasOwn(previous,key)) member[key]=previous[key];
    }
  }
  data.followups.push(...privateFollowups);
  data.interactions.push(...privateInteractions);
}

function validate(data, state, users, userId){
  if(!data || ['members','attendance','followups','interactions'].some(key=>!Array.isArray(data[key]))) fail('Invalid church records.');
  const memberOptions=memberOptionsOrDefault(state.memberOptions);
  const date = value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
  const str = (value,max=250)=>typeof value==='string' && value.length<=max;
  const id = value=>str(value,100) && Boolean(value);
  const owner = value=>value==='' || users.some(user=>user.id===value);
  const unique = values=>new Set(values).size===values.length;
  const memberStatus = member=>str(member.membershipStatus,5000) && Boolean(member.membershipStatus.trim())
    && (memberOptions.membershipStatus.includes(member.membershipStatus)
      || state.members.some(previous=>previous.id===member.id && previous.membershipStatus===member.membershipStatus))
    || state.members.some(previous=>previous.id===member.id
      && (previous.membershipStatus==null || previous.membershipStatus==='')
      && (member.membershipStatus==null || member.membershipStatus===''));
  if(data.members.some(m=>!m || !id(m.id) || !str(m.name) || !m.name.trim()
    || (m.email!=null && m.email!=='' && !str(m.email)) || (m.phone!=null && m.phone!=='' && !str(m.phone))
    || !date(m.created) || (m.birthday!=null && m.birthday!=='' && !date(m.birthday))
    || (m.owner!=null && !owner(m.owner))
    || !memberStatus(m))
    || !unique(data.members.map(m=>m.id))) fail('Check member details.');
  const members=new Set(data.members.map(m=>m.id));
  if(data.attendance.some(a=>!a || !date(a.date) || a.date>day() || !str(a.label) || !a.label.trim() || !Array.isArray(a.present) || !unique(a.present) || a.present.some(m=>!members.has(m)) || (a.sample!==undefined && (production || !Number.isInteger(a.sample) || a.sample<0))) || !unique(data.attendance.map(a=>a.date))) fail('Check attendance details.');
  const invalidNextFollowupDate = followup => {
    const previous=state.followups.find(task=>task.id===followup.id);
    return followup.status!=='Complete' && (!previous || previous.due!==followup.due
      || (previous.status==='Complete' && followup.status!=='Complete'))
      && (!followup.due || followup.due<day());
  };
  if(data.followups.some(f=>!f || !id(f.id) || !members.has(f.member) || !str(f.reason,5000) || !f.reason.trim() || !isFollowupOwner(f.owner,users,members) || (f.due!=='' && !date(f.due)) || !['Open','In progress','Complete','Overdue'].includes(f.status)
    || (f.category!==undefined && !['','Routine Follow-up','Specific Follow-up'].includes(f.category)) || invalidNextFollowupDate(f)) || !unique(data.followups.map(f=>f.id))) fail('Check follow-up details.');
  if(data.interactions.some(i=>!i || !id(i.id) || !members.has(i.member) || !str(i.note,5000) || !i.note.trim() || !['Call','Message','Visit','After service','Other'].includes(i.type) || ['prayer','nextAction'].some(key=>i[key]!==undefined && !str(i[key],5000)) || (!date(i.date) && !(i.date==='' && i.id.startsWith('legacy-followup:') && state.interactions.some(old=>old.id===i.id && old.date===''))) || i.date>day() || !id(i.author) || (!owner(i.author) && !state.interactions.some(old=>old.id===i.id && old.author===i.author))
    || (i.followupId!=null && i.followupId!=='' && !data.followups.some(f=>f.id===i.followupId && f.member===i.member))) || !unique(data.interactions.map(i=>i.id))) fail('Check interaction details.');
  const unchangedRecordValue = (record,key,previousRecords) => previousRecords.some(previous=>previous.id===record.id && previous[key]===record[key]);
  const optionalText = (record, fields, previousRecords) => fields.every(key=>record[key]==null || record[key]==='' || str(record[key],5000)
    || unchangedRecordValue(record,key,previousRecords));
  const optionalDates = (record, fields, previousRecords) => fields.every(key=>record[key]==null || record[key]==='' || date(record[key])
    || unchangedRecordValue(record,key,previousRecords));
  const legacyAnniversary = record=>record.anniversary==null || record.anniversary==='' || date(record.anniversary)
    || unchangedRecordValue(record,'anniversary',state.members);
  const optionalMinistries = record=>record.ministry==null || record.ministry==='' || str(record.ministry,5000)
    || (Array.isArray(record.ministry) && record.ministry.length<=50
      && unique(record.ministry) && record.ministry.every(value=>str(value,250)))
    || unchangedRecordValue(record,'ministry',state.members);
  const snapshot = (record,key,previousRecords)=>record[key]==null || (Number.isInteger(record[key]) && record[key]>=0 && record[key]<=4)
    || unchangedRecordValue(record,key,previousRecords);
  const profileIssues=[];
  for(const m of data.members){
    const addIssue=detail=>profileIssues.push(`${m.name} — ${detail}`);
    if(m.spouseId!=null && m.spouseId!=='' && (!id(m.spouseId) || m.spouseId===m.id
      || !data.members.some(person=>person.id===m.spouseId))) addIssue('Husband / wife must be another member in the directory.');
    if(m.spouseName!=null && m.spouseName!=='' && (!str(m.spouseName,250) || !m.spouseName.trim())) addIssue('Husband / wife name must be 250 characters or fewer.');
    if(m.spouseId && m.spouseName) addIssue('Choose a directory member or enter a name, not both.');
    for(const [key,label] of [
      ['gender','Gender'],['maritalStatus','Marital status'],
      ['address','Address'],['sourceFollowupStatus','Source follow-up status'],['sourceNote','Source note'],
    ]){
      if(!optionalText(m,[key],state.members)) addIssue(`${label} must be 5,000 characters or fewer.`);
    }
    for(const [key,label] of [['gender','Gender'],['maritalStatus','Marital status']]){
      const value=m[key];
      if(value!=null && value!=='' && !memberOptions[key].includes(value)
        && !state.members.some(previous=>previous.id===m.id && previous[key]===value)
        && !(key==='maritalStatus' && value==='Menikah' && m.spouseId)) addIssue(`${label} must be a configured option.`);
    }
    if(!optionalMinistries(m)) addIssue('Ministry must be text or a list of up to 50 unique entries (250 characters each).');
    if(!legacyAnniversary(m)) addIssue('Anniversary must be a valid date in YYYY-MM-DD format.');
    for(const [key,label] of [
      ['joined','Joined'],['lastAttendance','Last attended'],
      ['regularLastAttendance','Last regular attendance'],['profileLastAttendance','Last attendance in profile'],
    ]){
      if(!optionalDates(m,[key],state.members)) addIssue(`${label} must be a valid date in YYYY-MM-DD format.`);
    }
    if(!snapshot(m,'attendanceSnapshot',state.members)) addIssue('Attendance snapshot must be a whole number from 0 to 4.');
  }
  if(profileIssues.length){
    const visibleIssues=profileIssues.slice(0,8).join(' ');
    const remaining=profileIssues.length-8;
    fail(`Check member profile details: ${visibleIssues}${remaining>0?` And ${remaining} more issue${remaining===1?'':'s'}.`:''}`);
  }
  if(data.followups.some(f=>!optionalText(f,['priority','contactStage','nextStep','conversationNote','context'],state.followups)
    || !optionalDates(f,['contacted','met','lastAttendance'],state.followups)
    || !snapshot(f,'attendanceSnapshot',state.followups))) fail('Check tracker details.');
  const previousTasks = state.followups;
  const oldInteractions = new Set(state.interactions.map(item => item.id));
  for(const key of ['members','attendance','followups','interactions']) state[key]=data[key];
  for(const member of state.members) delete member.status;
  for(const interaction of state.interactions) delete interaction.meaningful;
  for (const interaction of state.interactions.filter(item => !oldInteractions.has(item.id))) {
    const pending = state.followups.filter(task => task.owner === userId && task.member === interaction.member && task.status !== 'Complete');
    const planned = interaction.followupId
      ? pending.find(task => task.id === interaction.followupId)
      : pending.filter(task => task.due).sort((a,b) => a.due.localeCompare(b.due))[0];
    if(interaction.followupId && (!planned || !previousTasks.some(task => task.id === planned.id && task.member === interaction.member && task.status !== 'Complete'))) {
      fail('This follow-up is no longer open.');
    }
    if (planned) {
      interaction.followupId = planned.id;
      planned.status = 'Complete';
      planned.completedOn = interaction.date;
    }
  }
  ensureSchedule(state, day(), previousTasks);
}
function calendarIcs(state){
  const timestamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//GPC Care//Member Calendar//EN','CALSCALE:GREGORIAN','METHOD:PUBLISH'];
  for(const member of state.members){
    for(const [kind,value,label] of [['birthday',member.birthday,'Birthday'],['anniversary',member.anniversary,'Anniversary']]){
      if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || isNaN(Date.parse(value)) || new Date(value+'T12:00:00Z').toISOString().slice(0,10)!==value) continue;
      const start=value.replaceAll('-','');
      const end=new Date(Date.parse(value+'T12:00:00Z')+86400000).toISOString().slice(0,10).replaceAll('-','');
      const uid=createHash('sha256').update(member.id+':'+kind).digest('hex')+'@churchcare';
      const summary=member.name.replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/([,;])/g,'\\$1');
      lines.push('BEGIN:VEVENT',`UID:${uid}`,`DTSTAMP:${timestamp}`,`DTSTART;VALUE=DATE:${start}`,`DTEND;VALUE=DATE:${end}`,
        'RRULE:FREQ=YEARLY',`SUMMARY:${label}: ${summary}`,'END:VEVENT');
    }
  }
  lines.push('END:VCALENDAR');
  const folded=lines.map(line=>{
    let result='',part='',bytes=0;
    for(const character of line){
      const size=Buffer.byteLength(character);
      if(bytes+size>75){result+=(result?'\r\n':'')+part;part=' '+character;bytes=1+size;}
      else{part+=character;bytes+=size;}
    }
    return result ? result+'\r\n'+part : part;
  });
  return folded.join('\r\n')+'\r\n';
}
await update(state => ensureSchedule(state, day()));
createServer(async(req,res)=>{
  const json=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'");
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    const token=req.headers.cookie?.match(/(?:^|;\s*)crm=([a-f0-9]{64})(?:;|$)/)?.[1];
    const session=token && await storage.session(digest(token),Date.now());
    const authUsers = (session || (path==='/api/login' && req.method==='POST')) ? await listAuthUsers() : [];
    const user=authUsers.find(u=>u.id===session?.user);
    if(path.startsWith('/api/') && req.method!=='GET' && req.headers.origin){
      if(req.headers.origin !== (process.env.CRM_ORIGIN || ('http://'+req.headers.host)) && (production || req.headers['sec-fetch-site']!=='same-origin')) fail('Invalid origin.',403);
    }
    if(path==='/api/login' && req.method==='POST'){
      const {email,password}=await body(req);
      const key=req.socket.remoteAddress;
      const now=Date.now();
      for(const [ip, attempt] of attempts) if(attempt.until<now) attempts.delete(ip);
      const old=attempts.get(key) || {count:0,until:now+600000};
      if(production && old.count>=10) fail('Try again in 10 minutes.',429);
      if(production) attempts.set(key,{...old,count:old.count+1});
      const value=String(email || '').toLowerCase().trim();
      const candidate=authUsers.find(u=>u.email?.toLowerCase()===value || u.id.toLowerCase()===value);
      const hash=scryptSync(String(password || '').slice(0,1024),candidate?.salt || candidate?.id || 'invalid-login',64);
      if(!candidate || !candidate.hash || !timingSafeEqual(hash,candidate.hash)) fail('Invalid email or password.',401);
      attempts.delete(key);
      const newToken=randomBytes(32).toString('hex');
      if(await storage.saveSession(digest(newToken),candidate.id,now,now+604800000,candidate.credential ?? null)===false){
        fail('Invalid email or password.',401);
      }
      res.setHeader('Set-Cookie','crm='+newToken+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800'+(production?'; Secure':''));
      return json(200,{ok:true});
    }
    if(path==='/api/config' && req.method==='GET') return json(200,{demo:!production});
    if(path.startsWith('/api/') && !user) fail('Sign in to continue.',401);
    if(path==='/api/logout' && req.method==='POST'){
      if(token) await storage.deleteSession(digest(token));
      res.setHeader('Set-Cookie','crm=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(production?'; Secure':''));
      return json(200,{ok:true});
    }
    if(path==='/api/password' && req.method==='PUT'){
      if(!storage.changePassword) fail('Password changes are unavailable for this account.',403);
      const {currentPassword,newPassword}=await body(req) ?? {};
      if(typeof currentPassword!=='string' || currentPassword.length>1024 || typeof newPassword!=='string'
        || newPassword.length<12 || newPassword.length>128) fail('Enter your current password and a new password with 12–128 characters.');
      const currentHash=scryptSync(currentPassword,user.salt || user.id,64);
      if(!timingSafeEqual(currentHash,user.hash)) fail('Current password is incorrect.');
      if(newPassword===currentPassword) fail('Choose a password different from your current password.');
      const salt=randomBytes(16).toString('hex');
      const credential=salt+':'+scryptSync(newPassword,salt,64).toString('hex');
      if(!await storage.changePassword(user.id,user.credential ?? null,credential)) fail('Password changed in another session. Sign in again.',409);
      res.setHeader('Set-Cookie','crm=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure');
      return json(200,{ok:true});
    }
    if(path==='/api/users' && req.method==='POST'){
      if(user.role!=='Admin' || !storage.createUser) fail('Only administrators can add accounts.',403);
      const input = await body(req);
      const name = typeof input?.name==='string' ? input.name.trim() : '';
      const email = typeof input?.email==='string' ? input.email.trim().toLowerCase() : '';
      const { role, password } = input ?? {};
      if(!name || name.length>100 || email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !roles.has(role)
        || typeof password!=='string' || password.length<12 || password.length>128) {
        fail('Enter a name, a valid email, a role, and a password with 12–128 characters.');
      }
      if(authUsers.some(account=>account.email?.toLowerCase()===email || account.id.toLowerCase()===email)) fail('That email already has an account.',409);
      const id = randomBytes(16).toString('hex');
      const passwordHash = scryptSync(password,id,64).toString('hex');
      if(!await storage.createUser({id,name,email,role,passwordHash})) fail('That email already has an account.',409);
      return json(201,{id,name,email,role});
    }
    if(path==='/api/member-options' && req.method==='PUT'){
      if(user.role!=='Admin') fail('Only administrators can change member dropdown options.',403);
      const input=await body(req), row=await read(), state=JSON.parse(row.state);
      if(input?.version!==row.version) conflict();
      state.memberOptions=validateMemberOptions(input.options);
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1});
    }
    if(path==='/api/state' && req.method==='GET'){
      const row=await read(), {subscriptions,preferences,alerts,calendarTokens,...records}=JSON.parse(row.state);
      return json(200,{...records,...pastoralRecords(records,user.id),memberOptions:memberOptionsOrDefault(records.memberOptions),version:row.version,users:authUsers.map(({id,name,role})=>({id,name,role})),user:{id:user.id,name:user.name,role:user.role},
        demo:!production,canChangePassword:Boolean(storage.changePassword),canCreateUsers:user.role==='Admin' && Boolean(storage.createUser),canDeleteMember:['Admin','Elder'].includes(user.role),today:day(),vapid:vapid ? process.env.VAPID_PUBLIC_KEY : null,telegramAvailable:!!process.env.TELEGRAM_BOT_TOKEN,
        canManageMemberOptions:user.role==='Admin',
        googleCalendarEnabled,
        calendarUrl:calendarTokens?.[user.id]?'/calendar/'+calendarTokens[user.id]+'.ics':null,
        preferences:{birthdays:true,inactivity:true,followups:true,telegram:'',...preferences[user.id]}});
    }
    if(path==='/api/calendar-events' && req.method==='GET' && googleCalendarEnabled){
      const month=new URL(req.url,'http://localhost').searchParams.get('month');
      if(!/^[2-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month || '')) fail('Invalid calendar month.');
      const events=monthEvents(await googleCalendar(),month);
      res.setHeader('Cache-Control','no-store');
      return json(200,{events});
    }
    if(path==='/api/calendar.ics' && req.method==='GET'){
      const state=JSON.parse((await read()).state);
      const contents=calendarIcs(state);
      res.writeHead(200,{'Content-Type':'text/calendar; charset=utf-8','Content-Disposition':'attachment; filename="churchcare-calendar.ics"','Cache-Control':'no-store'});
      return res.end(contents);
    }
    if(path==='/api/calendar-token' && req.method==='POST'){
      const calendarToken=randomBytes(32).toString('hex');
      await update(state=>{state.calendarTokens={...state.calendarTokens,[user.id]:calendarToken};});
      return json(200,{url:'/calendar/'+calendarToken+'.ics'});
    }
    if(!danielFollowupOwner && path==='/api/followups/assign' && req.method==='PUT'){
      const input=await body(req);
      const ids=input?.ids;
      if(!Array.isArray(ids) || !ids.length || ids.some(id=>typeof id!=='string')) fail('Select at least one follow-up.');
      const row=await read(), state=JSON.parse(row.state), selected=new Set(ids);
      if(input.version!==row.version) conflict();
      if(!authUsers.some(account=>account.id===input.owner)) fail('Choose a user account.');
      const matches=state.followups.filter(followup=>followup.owner===user.id && selected.has(followup.id));
      if(matches.length!==selected.size) fail('A selected follow-up no longer exists.',409);
      for(const followup of matches) followup.owner=input.owner;
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1});
    }
    if(path==='/api/members' && req.method==='DELETE'){
      if(!['Admin','Elder'].includes(user.role)) fail('Only administrators and elders can delete members.',403);
      const {id,version}=await body(req) ?? {};
      const row=await read(), state=JSON.parse(row.state);
      if(version!==row.version) conflict();
      if(!state.members.some(member=>member.id===id)) fail('This member no longer exists.',404);
      if(state.members.some(member=>member.spouseId===id)
        || state.attendance.some(event=>event.present.includes(id))
        || state.followups.some(task=>task.member===id)
        || state.interactions.some(item=>item.member===id)) {
        fail('This member has linked records and cannot be deleted.',409);
      }
      state.members=state.members.filter(member=>member.id!==id);
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1,...pastoralRecords(state,user.id)});
    }
    if(path==='/api/state' && req.method==='PUT'){
      const incoming=await body(req), row=await read(), state=JSON.parse(row.state);
      if(incoming.version!==row.version) conflict();
      mergePastoralRecords(incoming,state,user.id);
      const incomingMemberIds=new Set(incoming.members.map(member=>member?.id));
      if(state.members.some(member=>!incomingMemberIds.has(member.id))) fail('Use Delete Member to remove a member.');
      validate(incoming,state,authUsers,user.id);
      reconcileSpouseRelationships(state);
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1,...pastoralRecords(state,user.id)});
    }
    if(path==='/api/preferences' && req.method==='PUT'){
      const p=await body(req);
      if(['birthdays','inactivity','followups'].some(k=>typeof p[k]!=='boolean') || typeof p.telegram!=='string' || !/^(|[1-9]\d{0,17})$/.test(p.telegram)) fail('Enter a valid private Telegram chat ID.');
      await update(s=>{s.preferences[user.id]={birthdays:p.birthdays,inactivity:p.inactivity,followups:p.followups,telegram:p.telegram};});
      return json(200,{ok:true});
    }
    if(path==='/api/push' && (req.method==='PUT' || req.method==='DELETE')){
      const sub=await body(req);
      if(typeof sub?.endpoint!=='string' || sub.endpoint.length>2048) fail('Invalid push subscription.');
      const url=new URL(sub.endpoint);
      if(url.protocol!=='https:' || url.port || url.username || url.password || !/^(?:fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?push\.apple\.com)$/.test(url.hostname)) fail('Unsupported push service.');
      if(req.method==='PUT' && (!vapid || !/^[\w-]{87}$/.test(sub.keys?.p256dh || '') || !/^[\w-]{22}$/.test(sub.keys?.auth || ''))) fail('Push is unavailable or the subscription is invalid.');
      await update(s=>{
        for(const [id,list] of Object.entries(s.subscriptions)){
          if(req.method==='PUT' || id===user.id) s.subscriptions[id]=list.filter(item=>item.endpoint!==sub.endpoint);
        }
        if(req.method==='PUT') s.subscriptions[user.id]=[...(s.subscriptions[user.id] || []),sub].slice(-10);
      });
      return json(200,{ok:true});
    }
    const calendarMatch=path.match(/^\/calendar\/([a-f0-9]{64})\.ics$/);
    if(calendarMatch && req.method==='GET'){
      const state=JSON.parse((await read()).state);
      if(!Object.values(state.calendarTokens || {}).includes(calendarMatch[1])) fail('Calendar not found.',404);
      const contents=calendarIcs(state);
      res.writeHead(200,{'Content-Type':'text/calendar; charset=utf-8','Cache-Control':'no-cache'});
      return res.end(contents);
    }
    if(!publicFiles.has(path) || req.method!=='GET') return json(404,{error:'Page not found.'});
    const file=path==='/' ? '/index.html' : path;
    const contents=await readFile(join(publicDir,file));
    res.writeHead(200,{'Content-Type':types[extname(file)],'Cache-Control':'no-cache','Content-Length':contents.byteLength});
    res.end(contents);
  }catch(error){if(!error.status) console.error(error); if(!res.headersSent) json(error.status || 500,{error:error.status ? error.message : 'Something went wrong.'}); else res.end();}
}).listen(process.env.PORT || 3000,'0.0.0.0',()=>console.log('GPC Care listening on port '+(process.env.PORT || 3000)));

function pendingAlerts(state,today){
  const result=[];
  const isRecurringDate=(value)=>{
    if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    return value.slice(5)===today.slice(5)
      || (value.endsWith('-02-29') && today.endsWith('-03-01')
        && new Date(today.slice(0,4)+'-02-29T12:00:00Z').getUTCMonth()===1);
  };
  for(const m of state.members){
    if(inactiveMember(m)) continue;
    if(isRecurringDate(m.birthday)) result.push({kind:'birthdays',key:'birthday:'+m.id+':'+today,owner:m.owner,title:'Birthday reminder',member:m.id});
    if(isRecurringDate(m.anniversary)) result.push({kind:'birthdays',key:'anniversary:'+m.id+':'+today,owner:m.owner,title:'Anniversary reminder',member:m.id});
    const missed=state.attendance.filter(a=>a.date>=m.created && a.date<=today).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3);
    if(missed.length===3 && missed.every(a=>!a.present.includes(m.id))){
      const episode=state.attendance.filter(a=>a.date>=m.created && a.date<=today && a.present.includes(m.id)).map(a=>a.date).sort().at(-1) || m.created;
      result.push({kind:'inactivity',key:'inactivity:'+m.id+':'+episode,owner:m.owner,title:'Attendance check-in',member:m.id});
    }
  }
  for(const f of state.followups){
    if(f.due && f.due<=today && f.status!=='Complete') result.push({kind:'followups',key:'followup:'+f.id+':'+f.due,owner:f.owner,title:'Follow-up due'});
  }
  return result;
}
let scanning=false;
async function scan(){
  if(scanning || !production) return;
  scanning=true;
  try{
    const state=JSON.parse((await read()).state), today=day();
    const authUsers = await listAuthUsers();
    for(const alert of pendingAlerts(state,today)){
      if(alert.kind==='inactivity' && alert.member && !state.alerts['task:'+alert.key]){
        await update(s=>{
          if(!s.members.some(member=>member.id===alert.member)) return;
          if(!s.followups.some(f=>f.member===alert.member && f.reason==='Missed 3 services' && f.status!=='Complete')){
            s.followups.push({id:randomBytes(12).toString('hex'),member:alert.member,owner:danielFollowupOwner || alert.owner,due:today,reason:'Missed 3 services',status:'Open'});
          }
          s.alerts['task:'+alert.key]=today;
        });
      }
      if(alert.owner?.startsWith('member:') || (alert.kind==='followups' && !authUsers.some(account=>account.id===alert.owner))) continue;
      for(const user of authUsers.filter(u=>!authUsers.some(a=>a.id===alert.owner) || alert.owner===u.id)){
        const p=state.preferences[user.id] || {}, key=user.id+':'+alert.key;
        if(p[alert.kind]===false || state.alerts[key]) continue;
        const remindedMember=alert.member ? state.members.find(m=>m.id===alert.member) : null;
        const message=remindedMember ? `${remindedMember.name} — Open GPC Care for details.` : 'Open GPC Care for details.';
        let delivered=false;
        for(const sub of vapid ? state.subscriptions[user.id] || [] : []){
          try{await webpush.sendNotification(sub,JSON.stringify({title:alert.title,body:message,tag:alert.key}),{timeout:10000,TTL:3600});delivered=true;}
          catch(error){
            if([404,410].includes(error.statusCode)) await update(s=>{s.subscriptions[user.id]=(s.subscriptions[user.id] || []).filter(item=>item.endpoint!==sub.endpoint);});
          }
        }
        if(!delivered && p.telegram && process.env.TELEGRAM_BOT_TOKEN){
          try{
            const response=await fetch('https://api.telegram.org/bot'+process.env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:p.telegram,text:alert.title+' — '+message}),signal:AbortSignal.timeout(10000)});
            delivered=response.ok;
          }catch{}
        }
        if(delivered) await update(s=>{s.alerts[key]=today;});
      }
    }
  }catch(error){console.error('Alert scan failed:',error.message);}
  finally{scanning=false;}
}
setInterval(scan,60000).unref();
scan();
