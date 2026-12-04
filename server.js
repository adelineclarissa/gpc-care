import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual, scryptSync, createHash } from 'node:crypto';
import { openStorage } from './storage.js';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demo, empty } from './seed.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)),'public');

const production = Boolean(process.env.CRM_USERS);
const roles = new Set(['Admin', 'Elder', 'Staff']);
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
function validate(data, state, users){
  if(!data || ['members','attendance','followups','interactions'].some(key=>!Array.isArray(data[key]))) fail('Invalid church records.');
  const date = value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
  const str = (value,max=250)=>typeof value==='string' && value.length<=max;
  const id = value=>str(value,100) && Boolean(value);
  const owner = value=>value==='' || users.some(user=>user.id===value);
  const unique = values=>new Set(values).size===values.length;
  if(data.members.some(m=>!m || !id(m.id) || !str(m.name) || !m.name.trim() || !str(m.email) || !str(m.phone) || !date(m.created) || (m.birthday!=='' && !date(m.birthday)) || !owner(m.owner) || !['Active','New member','Inactive'].includes(m.status)) || !unique(data.members.map(m=>m.id))) fail('Check member details.');
  const members=new Set(data.members.map(m=>m.id));
  if(data.attendance.some(a=>!a || !date(a.date) || a.date>day() || !str(a.label) || !a.label.trim() || !Array.isArray(a.present) || !unique(a.present) || a.present.some(m=>!members.has(m)) || (a.sample!==undefined && (production || !Number.isInteger(a.sample) || a.sample<0))) || !unique(data.attendance.map(a=>a.date))) fail('Check attendance details.');
  if(data.followups.some(f=>!f || !id(f.id) || !members.has(f.member) || !str(f.reason,1000) || !f.reason.trim() || !isFollowupOwner(f.owner,users,members) || (f.due!=='' && !date(f.due)) || !['Open','In progress','Complete','Overdue'].includes(f.status)) || !unique(data.followups.map(f=>f.id))) fail('Check follow-up details.');
  if(data.interactions.some(i=>!i || !id(i.id) || !members.has(i.member) || !str(i.note,5000) || !i.note.trim() || !['Call','Message','Visit','Other'].includes(i.type) || !date(i.date) || !id(i.author) || (!owner(i.author) && !state.interactions.some(old=>old.id===i.id && old.author===i.author))) || !unique(data.interactions.map(i=>i.id))) fail('Check interaction details.');
  const optionalText = (record, fields) => fields.every(key=>record[key]===undefined || str(record[key],5000));
  const optionalDates = (record, fields) => fields.every(key=>record[key]===undefined || record[key]==='' || date(record[key]));
  const snapshot = value=>value==null || (Number.isInteger(value) && value>=0 && value<=4);
  if(data.members.some(m=>!optionalText(m,['gender','membershipStatus','maritalStatus','ministry','address','anniversary','sourceFollowupStatus','sourceNote'])
    || !optionalDates(m,['joined','lastAttendance','regularLastAttendance','profileLastAttendance']) || !snapshot(m.attendanceSnapshot))) fail('Check member profile details.');
  if(data.followups.some(f=>!optionalText(f,['priority','contactStage','nextStep','conversationNote','context'])
    || !optionalDates(f,['contacted','met','lastAttendance']) || !snapshot(f.attendanceSnapshot))) fail('Check tracker details.');
  for(const key of ['members','attendance','followups','interactions']) state[key]=data[key];
}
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
    if(path==='/api/state' && req.method==='GET'){
      const row=await read(), {subscriptions,preferences,alerts,...records}=JSON.parse(row.state);
      return json(200,{...records,version:row.version,users:authUsers.map(({id,name,role})=>({id,name,role})),user:{id:user.id,name:user.name,role:user.role},
        demo:!production,canChangePassword:Boolean(storage.changePassword),canCreateUsers:user.role==='Admin' && Boolean(storage.createUser),today:day(),vapid:vapid ? process.env.VAPID_PUBLIC_KEY : null,telegramAvailable:!!process.env.TELEGRAM_BOT_TOKEN,
        preferences:{birthdays:true,inactivity:true,followups:true,telegram:'',...preferences[user.id]}});
    }
    if(path==='/api/followups/assign' && req.method==='PUT'){
      const input=await body(req);
      const ids=input?.ids;
      if(!Array.isArray(ids) || !ids.length || ids.some(id=>typeof id!=='string')) fail('Select at least one follow-up.');
      const row=await read(), state=JSON.parse(row.state), selected=new Set(ids);
      if(input.version!==row.version) conflict();
      if(!isFollowupOwner(input.owner,authUsers,new Set(state.members.map(member=>member.id)))) fail('Choose a valid assignee.');
      const matches=state.followups.filter(followup=>selected.has(followup.id));
      if(matches.length!==selected.size) fail('A selected follow-up no longer exists.',409);
      for(const followup of matches) followup.owner=input.owner;
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1});
    }
    if(path==='/api/state' && req.method==='PUT'){
      const incoming=await body(req), row=await read(), state=JSON.parse(row.state);
      if(incoming.version!==row.version) conflict();
      validate(incoming,state,authUsers);
      if(!await write(state,row.version)) conflict();
      return json(200,{version:row.version+1});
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
    if(!publicFiles.has(path) || req.method!=='GET') return json(404,{error:'Page not found.'});
    const file=path==='/' ? '/index.html' : path;
    const contents=await readFile(join(publicDir,file));
    res.writeHead(200,{'Content-Type':types[extname(file)],'Cache-Control':'no-cache','Content-Length':contents.byteLength});
    res.end(contents);
  }catch(error){if(!error.status) console.error(error); if(!res.headersSent) json(error.status || 500,{error:error.status ? error.message : 'Something went wrong.'}); else res.end();}
}).listen(process.env.PORT || 3000,'0.0.0.0',()=>console.log('ChurchCare listening on port '+(process.env.PORT || 3000)));

function pendingAlerts(state,today){
  const result=[];
  for(const m of state.members){
    if(m.status==='Inactive') continue;
    if((m.birthday?.slice(5)===today.slice(5) || (m.birthday?.endsWith('-02-29') && today.endsWith('-03-01') && new Date(today.slice(0,4)+'-02-29T12:00:00Z').getUTCMonth()===2))) result.push({kind:'birthdays',key:'birthday:'+m.id+':'+today,owner:m.owner,title:'Birthday reminder'});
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
      if(alert.member && !state.alerts['task:'+alert.key]){
        await update(s=>{
          if(!s.followups.some(f=>f.member===alert.member && f.reason==='Missed 3 services' && f.status!=='Complete')){
            s.followups.push({id:randomBytes(12).toString('hex'),member:alert.member,owner:alert.owner,due:today,reason:'Missed 3 services',status:'Open'});
          }
          s.alerts['task:'+alert.key]=today;
        });
      }
      if(alert.owner?.startsWith('member:')) continue;
      for(const user of authUsers.filter(u=>!authUsers.some(a=>a.id===alert.owner) || alert.owner===u.id)){
        const p=state.preferences[user.id] || {}, key=user.id+':'+alert.key;
        if(p[alert.kind]===false || state.alerts[key]) continue;
        const message='Open ChurchCare for details.';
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
