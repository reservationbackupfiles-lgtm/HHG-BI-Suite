const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const importer = fs.readFileSync('importer.js', 'utf8');
const rateManagement = fs.readFileSync('rate-management.js', 'utf8');
const checks = [];

function check(name, fn) {
  try {
    fn();
    checks.push({name, ok:true});
  } catch (error) {
    checks.push({name, ok:false, error:error.stack || error.message});
  }
}

check('Application shell is present', () => {
  for (const token of ['<main>', 'id="view"', 'id="refreshData"', 'id="dataFreshness"']) {
    if (!html.includes(token)) throw new Error('Missing '+token);
  }
});

check('Inline JavaScript parses', () => {
  let cursor = 0, count = 0;
  while (true) {
    const open = html.indexOf('<script', cursor);
    if (open < 0) break;
    const start = html.indexOf('>', open);
    const end = html.indexOf('</script>', start);
    if (start < 0 || end < 0) throw new Error('Unclosed script element');
    const source = html.slice(start + 1, end);
    if (source.trim()) {
      count++;
      new vm.Script(source, {filename:'index.html:inline-script-'+count});
    }
    cursor = end + 9;
  }
  if (!count) throw new Error('No inline scripts found');
});

check('Importer JavaScript parses', () => new vm.Script(importer, {filename:'importer.js'}));
check('Rate Management JavaScript parses', () => new vm.Script(rateManagement, {filename:'rate-management.js'}));

check('All application date helpers use Philippine local calendar date', () => {
  if (!html.includes("timeZone: 'Asia/Manila'")) {
    throw new Error('Main application today() must use Asia/Manila');
  }
  if (!rateManagement.includes("timeZone:'Asia/Manila'")) {
    throw new Error('Rate Management today() must use Asia/Manila');
  }
});

check('Pace uses room-level Cloudbeds assignments for current OTB', () => {
  const start = html.indexOf('async function pace(){');
  const end = html.indexOf('/* Day grid (bookings received', start);
  if (start < 0 || end < 0) throw new Error('Pace function not found');
  const pace = html.slice(start, end);
  for (const token of ["sb.rpc('get_live_pace_room_counts'", 'room-level Cloudbeds data', 'Live on-the-books by stay date', 'S.res', 'S.cancellations', 'booking_date', 'cancellation_date']) {
    if (!pace.includes(token)) throw new Error('Live Pace missing '+token);
  }
  if (pace.includes('list.length') || pace.includes('S.adrPace') || pace.includes('S.paceOccupancyDaily') || pace.includes('byCapture')) {
    throw new Error('Pace must count room-level assignments, not reservation rows or snapshots');
  }
});
check('Pace stays anchored to current month and future stay-month selector', () => {
  const start = html.indexOf('async function pace(){');
  const end = html.indexOf('/* Day grid (bookings received', start);
  const pace = html.slice(start, end);
  for (const token of ['const now=today()', 'paceMonthOffset', 'This month', 'Next month']) {
    if (!pace.includes(token)) throw new Error('Pace missing '+token);
  }
});
 
check('ADR parser maps Accommodations Booked by year', () => {
  if (!importer.includes("'accommodationsbooked' + y")) {
    throw new Error('ADR Accommodations Booked year mapping not found');
  }
});

check('Calendar rollover resets month-based views', () => {
  const start = html.indexOf('/* Poll Supabase while the app is open.');
  const end = html.indexOf('/* Shared property filter', start);
  const rollover = html.slice(start, end);
  for (const token of ['S.reportMonth=now.slice(0,7)', 'S.reportEntryMonth=now.slice(0,7)', 'S.logDate=now', 'S.resBookingMonth=now.slice(0,7)', 'S.paceOffset=0', 'S.f.year=+now.slice(0,4)', 'S.f.month=+now.slice(5,7)']) {
    if (!rollover.includes(token)) throw new Error('Rollover missing '+token);
  }
});

check('Idle activity guard', () => {
  const marker = html.indexOf('/* Enforced 15-minute inactivity timeout.');
  const start = html.indexOf('(()=> {', marker);
  const end = html.indexOf('})();', start);
  if (marker < 0 || start < 0 || end < 0) throw new Error('Idle block not found');
  let now = 1000000, auth, signOuts = 0;
  const storage = new Map(), listeners = {};
  const session = {user:{id:'test-user'}};
  const context = {Date:{now:()=>now}, localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}, document:{hidden:false,addEventListener:(e,fn)=>{listeners[e]=fn}}, setTimeout:()=>1, clearTimeout:()=>{}, sb:{auth:{onAuthStateChange:fn=>{auth=fn},getSession:()=>Promise.resolve({data:{session:null}}),signOut:()=>{signOuts++;return Promise.resolve({error:null})}}}, $:()=>({hidden:false,value:''}),toast:()=>{},console};
  context.window = {addEventListener:()=>{}};
  vm.runInNewContext(html.slice(start, end + 5), context);
  auth('SIGNED_IN', session);
  const initial = [...storage.values()][0];
  if (initial !== String(now)) throw new Error('Sign in did not set activity');
  now += 600000; auth('TOKEN_REFRESHED', session); auth('SIGNED_IN', session);
  if ([...storage.values()][0] !== initial) throw new Error('Reconfirmation reset activity');
  now += 300000; listeners.click();
  if (signOuts !== 1) throw new Error('Expired activity did not sign out');
  new Promise(resolve=>setImmediate(resolve)).then(async()=>{now+=1000;auth('SIGNED_IN',session);const stamp=[...storage.values()][0];if(stamp!==String(now))throw new Error('No fresh idle stamp');context.sb.auth.signOut=()=>Promise.resolve({error:new Error('offline')});now+=900000;listeners.click();await new Promise(resolve=>setImmediate(resolve));if([...storage.values()][0]!==stamp)throw new Error('Failed sign-out erased idle timestamp');}).then(()=>console.log('PASS Idle sign-out failure')).catch(error=>{console.error('FAIL Idle sign-out failure',error);process.exitCode=1;});
});
const failed = checks.filter(item => !item.ok);
for (const item of checks) {
  process.stdout.write((item.ok ? 'PASS ' : 'FAIL ')+item.name+(item.error ? ': '+item.error : '')+'\\n');
}
process.stdout.write((checks.length-failed.length)+'/'+checks.length+' checks passed.\\n');
if (failed.length) process.exitCode = 1;
