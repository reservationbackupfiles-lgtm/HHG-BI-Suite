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

check('Pace month selector is anchored to current month', () => {
  const start = html.indexOf('function pace(){');
  const end = html.indexOf('/* Day grid (bookings received', start);
  if (start < 0 || end < 0) throw new Error('Pace function not found');
  const pace = html.slice(start, end);
  for (const token of ["const now=today(),captureMonth=now.slice(0,7)", 'paceMonthOffset', 'This month', 'Next month', 'captureDays', 'Added since last upload', 'completeCapture']) {
    if (!pace.includes(token)) throw new Error('Pace missing '+token);
  }
});

check('Pace prefers detailed daily Cloudbeds snapshots over monthly ADR aggregates', () => {
  const start = html.indexOf('function pace(){');
  const end = html.indexOf('/* Day grid (bookings received', start);
  const pace = html.slice(start, end);
  const loadStart = html.indexOf('async function load(){');
  const loadEnd = html.indexOf('const refreshBtn', loadStart);
  const loader = html.slice(loadStart, loadEnd);
  for (const token of ['const paceDaily = new Map()', "source_type:'cloudbeds_daily'", 'paceMonthly.forEach((item,key)=>{if(!paceDaily.has(key))paceDaily.set(key,item);})']) {
    if (!loader.includes(token)) throw new Error('Daily snapshot precedence missing '+token);
  }
  if (!pace.includes('Number(r.row_count)===daysInStayMonth')) throw new Error('Full stay-month coverage is required');
  if (!pace.includes('Number(r.first_stay_day)===1') || !pace.includes('Number(r.last_stay_day)===daysInStayMonth')) throw new Error('Capture boundary validation missing');
  if (!pace.includes('if(!completeCapture)return;')) throw new Error('Incomplete capture is not excluded before map creation');
  if (pace.includes("Number(r.row_count)>0")) throw new Error('Partial snapshots must not be accepted');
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

const failed = checks.filter(item => !item.ok);
for (const item of checks) {
  process.stdout.write((item.ok ? 'PASS ' : 'FAIL ')+item.name+(item.error ? ': '+item.error : '')+'\\n');
}
process.stdout.write((checks.length-failed.length)+'/'+checks.length+' checks passed.\\n');
if (failed.length) process.exitCode = 1;
