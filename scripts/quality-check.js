const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = process.cwd();
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const checks = [];
function check(name, fn) {
  try { fn(); checks.push({name, ok:true}); }
  catch (error) { checks.push({name, ok:false, error:error.message}); }
}

const html = read('index.html');
const importer = read('importer.js');
const rateManagement = read('rate-management.js');

check('Main HTML contains the application shell', () => {
  for (const token of ['<main>', 'id="view"', 'id="refreshData"', 'id="dataFreshness"']) {
    if (!html.includes(token)) throw new Error('Missing '+token);
  }
});

check('All inline JavaScript blocks parse', () => {
  const blocks = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)]
    .map(match => match[1]).filter(source => source.trim());
  if (!blocks.length) throw new Error('No inline scripts found');
  blocks.forEach((source, index) => new vm.Script(source, {filename:'index.html:inline-script-'+(index+1)}));
});

check('Importer JavaScript parses', () => new vm.Script(importer, {filename:'importer.js'}));
check('Rate Management JavaScript parses', () => new vm.Script(rateManagement, {filename:'rate-management.js'}));

check('Date helper is explicitly Philippine-time based', () => {
  const helper = html.match(/const today = \\(\\) => \\{[\\s\\S]*?\\n\\};/);
  if (!helper || !helper[0].includes("timeZone: 'Asia/Manila'")) {
    throw new Error('today() must derive its date using Asia/Manila');
  }
});

check('Pace selector is relative to the current calendar month', () => {
  const start = html.indexOf('function pace(){');
  const end = html.indexOf('/* Day grid (bookings received', start);
  if (start < 0 || end < 0) throw new Error('Pace function not found');
  const pace = html.slice(start, end);
  for (const token of ['const current=today().slice(0,7)', 'monthAt(i)', 'This month', 'Next month', 'uploadMonthDays']) {
    if (!pace.includes(token)) throw new Error('Pace missing '+token);
  }
});

check('ADR parser reads Accommodations Booked by report year', () => {
  if (!importer.includes("'accommodationsbooked' + y")) {
    throw new Error('ADR Accommodations Booked year mapping not found');
  }
});

check('Calendar rollover resets month-based pages and filters', () => {
  const start = html.indexOf('/* Poll Supabase while the app is open.');
  const end = html.indexOf('/* Shared property filter', start);
  const rollover = html.slice(start, end);
  for (const token of ['S.reportMonth=now.slice(0,7)', 'S.reportEntryMonth=now.slice(0,7)', 'S.logDate=now', 'S.resBookingMonth=now.slice(0,7)', 'S.paceOffset=0', 'S.f.year=+now.slice(0,4)', 'S.f.month=+now.slice(5,7)']) {
    if (!rollover.includes(token)) throw new Error('Rollover missing '+token);
  }
});

const failed = checks.filter(item => !item.ok);
for (const item of checks) {
  console.log((item.ok ? 'PASS ' : 'FAIL ')+item.name+(item.error ? ': '+item.error : ''));
}
console.log('\\n'+(checks.length-failed.length)+'/'+checks.length+' checks passed.');
if (failed.length) process.exitCode = 1;
