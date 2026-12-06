import { esc, money, today } from './util.js';
import { summary } from './data.js';

const STEPS = ['Applied', 'Allocated', 'Active', 'Left'];
const occ = (b, day) => b.bookings.find((x) => x.start <= day && day < x.end);
const nextBk = (b, day) => b.bookings.filter((x) => x.start > day).sort((a, c) => a.start.localeCompare(c.start))[0];
const byId = (a, b) => a.id.localeCompare(b.id);
const chip = (status) => `<span class="chip s-${esc(status.toLowerCase())}">${esc(status)}</span>`;
const sumsFor = (d, id) => summary(d.allocations.filter((a) => a.studentId === id), d.payments.filter((p) => p.studentId === id));
const withSums = (d) => d.students.map((s) => ({ s, sm: sumsFor(d, s.id) }));
const meter = (n, total) => `<div class="meter" aria-hidden="true"><span style="width:${total ? Math.round((n / total) * 100) : 0}%"></span></div>`;
const dateField = (name, label, val = '') => `<label>${label}<input type="date" name="${name}" value="${val}" required></label>`;

function table(caption, heads, rows, empty) {
  if (!rows.length) return `<p class="empty">${empty}</p>`;
  return `<div class="scroll"><table><caption class="sr">${caption}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

export function counts(d) {
  const owing = withSums(d).filter((x) => x.sm.dues > 0);
  return {
    waiting: d.students.filter((s) => s.status === 'Applied').length,
    owing: owing.length,
    owed: owing.reduce((n, x) => n + x.sm.dues, 0),
    open: d.complaints.filter((c) => c.status === 'open').length,
  };
}

// ---------- Rooms and beds ----------
export function availability(d) {
  if (!d.rooms.length) {
    return `<h2 tabindex="-1">Set up your rooms</h2><section class="panel narrow">
      <p>Create the 12 rooms (3 floors, 4 rooms each) and 36 beds (A, B and C in every room). You can change the rent of any room afterwards.</p>
      <form data-form="seed" class="fields"><label>Monthly rent per bed
      <input name="rent" type="number" min="1" step="any" value="100" required></label>
      <button class="primary">Create 12 rooms and 36 beds</button>
      <p class="hint">100 is only a placeholder. Enter your real rent.</p></form></section>`;
  }
  const day = today();
  const busy = d.beds.filter((b) => occ(b, day)).length;
  const c = counts(d);
  const items = [];
  if (c.waiting) items.push(`<button class="attn" data-tab="students"><b>${c.waiting}</b> waiting for a bed</button>`);
  if (c.owing) items.push(`<button class="attn" data-tab="fees"><b>${c.owing}</b> with unpaid dues (${money(c.owed)})</button>`);
  if (c.open) items.push(`<button class="attn" data-tab="complaints"><b>${c.open}</b> open complaint${c.open === 1 ? '' : 's'}</button>`);
  const floors = [1, 2, 3].map((f) => {
    const beds = d.beds.filter((b) => b.floor === f);
    const n = beds.filter((b) => occ(b, day)).length;
    return `<section class="floor" aria-labelledby="floor-${f}"><h3 id="floor-${f}">Floor ${f} <small>${n} of ${beds.length} beds occupied</small></h3>
      <div class="rooms">${d.rooms.filter((r) => r.floor === f).sort(byId).map((r) => room(d, r, day)).join('')}</div></section>`;
  }).join('');
  const demo = d.students.length ? '' : `<p class="empty">No students yet. Register the first one under Students, or try the workflow with fictional demo data.
    <button class="small" data-act="demo">Load fictional demo data</button></p>`;
  return `<h2 tabindex="-1">Rooms and beds</h2>
    <div class="summary"><p class="big">${busy} of ${d.beds.length} <small>beds occupied today</small></p>${meter(busy, d.beds.length)}</div>
    <div class="attention">${items.length ? items.join('') : '<span class="hint">Nothing needs your attention right now.</span>'}</div>
    ${demo}
    <p class="legend"><span><i class="dot" style="border:2px solid var(--free-line)"></i> Free: select to allocate</span>
    <span><i class="dot" style="background:var(--busy-line)"></i> Occupied: select to open the student</span>
    <span><i class="dot" style="background:repeating-linear-gradient(45deg,#666,#666 2px,#ddd 2px,#ddd 4px)"></i> Blocked for maintenance</span></p>
    ${floors}`;
}

function bedButton(b, r, day) {
  const o = occ(b, day);
  const n = nextBk(b, day);
  const blocked = !b.active || r.underMaintenance;
  const kind = blocked ? 'maint' : o ? 'busy' : 'free';
  const text = blocked ? 'Blocked<small>maintenance</small>'
    : o ? `${esc(o.studentName)}<small>until ${esc(o.end)}</small>`
      : `Free<small>${n ? `booked from ${esc(n.start)}` : 'Allocate a student'}</small>`;
  const label = blocked ? `Bed ${b.id}, blocked for maintenance`
    : o ? `Bed ${b.id}, occupied by ${o.studentName} until ${o.end}. Open student.`
      : `Bed ${b.id}, free${n ? `, booked from ${n.start}` : ''}. Allocate a student.`;
  return `<button type="button" class="bed ${kind}" data-act="bed" data-kind="${kind}" data-bed="${esc(b.id)}"
    ${o ? `data-student="${esc(o.studentId)}"` : ''} ${blocked ? 'disabled' : ''} aria-label="${esc(label)}">
    <span class="dot" aria-hidden="true"></span><span class="code">${esc(b.id)}</span><span class="who">${text}</span></button>`;
}

function room(d, r, day) {
  const beds = d.beds.filter((b) => b.roomId === r.id).sort((a, b) => a.label.localeCompare(b.label)).map((b) => bedButton(b, r, day)).join('');
  return `<article class="room" aria-labelledby="room-${esc(r.id)}"><header><h4 id="room-${esc(r.id)}">Room ${esc(r.id)}</h4>
    <small>${money(r.monthlyRent)} per bed</small></header>${beds}
    <details><summary>Room settings</summary><div class="actions">
    <button type="button" class="small" data-act="rent" data-id="${esc(r.id)}">Change rent</button>
    <button type="button" class="small" data-act="maint" data-id="${esc(r.id)}" data-flag="${!r.underMaintenance}">${r.underMaintenance ? 'Reopen room' : 'Block for maintenance'}</button>
    </div></details></article>`;
}

export function allocateDialog(d, bedId) {
  const bed = d.beds.find((b) => b.id === bedId);
  const room = d.rooms.find((r) => r.id === bed.roomId);
  const elig = d.students.filter((s) => !s.currentAllocationId && ['Applied', 'Left'].includes(s.status)).sort(byId);
  const booked = bed.bookings.length
    ? `<p class="hint">Already booked: ${bed.bookings.map((x) => `${esc(x.studentName)}, ${esc(x.start)} to ${esc(x.end)}`).join('; ')}.</p>` : '';
  const body = elig.length ? `<form data-form="allocateBed" class="fields">
      <input type="hidden" name="bedId" value="${esc(bedId)}">
      <label>Student<select name="studentId">${elig.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.id)}${s.status === 'Left' ? ', returning' : ''})</option>`).join('')}</select></label>
      ${dateField('start', 'Start date', today())}${dateField('end', 'Expected end date')}
      <label>Monthly rent<input name="rent" type="number" min="1" step="any" value="${room.monthlyRent}" required></label>
      <label>Security deposit<input name="deposit" type="number" min="0" step="any" value="${room.monthlyRent}" required></label>
      <p class="hint">Use the end of the semester or academic year. A new student may start on the day the previous one leaves.</p>
      <p class="err dlg-err" role="alert"></p>
      <div class="actions"><button class="primary">Allocate bed</button><button type="button" data-act="closeDlg">Cancel</button></div></form>`
    : `<p>No student is waiting for a bed. Register the student first.</p>
      <div class="actions"><button class="primary" data-act="toStudents">Go to Students</button><button type="button" data-act="closeDlg">Cancel</button></div>`;
  return `<dialog aria-labelledby="dlg-title"><h3 id="dlg-title">Allocate bed ${esc(bedId)}</h3>${booked}${body}</dialog>`;
}

// ---------- Students ----------
const FIELDS = [['studentId', 'Student ID', 1], ['name', 'Name', 1], ['university', 'University', 1], ['phone', 'Phone', 1],
  ['guardianName', 'Guardian name (optional)', 0], ['guardianPhone', 'Guardian phone', 1], ['idNumber', 'ID number', 1]];

export function students(d, sel) {
  const reg = `<details class="panel" ${d.students.length ? '' : 'open'}><summary>Register a new student</summary>
    <form data-form="register" class="fields">${FIELDS.map(([k, l, req]) =>
    `<label>${l}<input name="${k}" maxlength="100" ${req ? 'required' : ''}></label>`).join('')}
    <button class="primary">Register student</button></form>
    <p class="hint">Student ID: 3 to 20 letters, numbers or dashes. Student ID and ID number must be unique.</p></details>`;
  const rows = [...d.students].sort((a, b) => STEPS.indexOf(a.status) - STEPS.indexOf(b.status) || a.name.localeCompare(b.name)).map((s) =>
    `<tr><td>${esc(s.id)}</td><td>${esc(s.name)}</td><td>${chip(s.status)}</td><td>${esc(s.currentBedId || '-')}</td>
     <td><button class="small" data-act="open" data-id="${esc(s.id)}">Open</button></td></tr>`);
  return `<h2 tabindex="-1">Students</h2>${reg}
    <p class="hint">Applied students have no bed yet. They are your waiting list.</p>
    ${table('Students', ['ID', 'Name', 'Status', 'Bed', '<span class="sr">Actions</span>'], rows, 'No students yet. Open "Register a new student" above.')}
    ${sel ? detail(d, sel) : ''}`;
}

const TYPE = { deposit: 'Security deposit', rent: 'Monthly rent', refund: 'Refund', reversal: 'Reversal' };

function detail(d, id) {
  const s = d.students.find((x) => x.id === id);
  if (!s) return '';
  const day = today();
  const allocs = d.allocations.filter((a) => a.studentId === id).sort((a, b) => b.start.localeCompare(a.start));
  const pays = d.payments.filter((p) => p.studentId === id).sort((a, b) => b.date.localeCompare(a.date));
  const cur = allocs.find((a) => a.id === s.currentAllocationId);
  const sm = summary(allocs, pays);
  const idx = STEPS.indexOf(s.status);
  const rent = d.rooms[0]?.monthlyRent ?? 0;
  const bedOpts = (skip) => d.beds.filter((b) => b.active && b.id !== skip).sort(byId)
    .map((b) => `<option value="${esc(b.id)}">${esc(b.id)}${occ(b, day) ? ' (occupied now)' : ''}</option>`).join('');
  const ds = `data-id="${esc(id)}"`;

  const steps = `<ol class="steps" aria-label="Student status">${STEPS.map((n, i) =>
    `<li class="${i < idx ? 'done' : i === idx ? 'now' : ''}" ${i === idx ? 'aria-current="step"' : ''}>${n}</li>`).join('')}</ol>`;

  const allocate = cur ? '' : `<h4>Allocate a bed</h4>
    <form data-form="allocate" ${ds} class="fields"><label>Bed<select name="bedId">${bedOpts('')}</select></label>
    ${dateField('start', 'Start date', day)}${dateField('end', 'Expected end date')}
    <label>Monthly rent<input name="rent" type="number" min="1" step="any" value="${rent}" required></label>
    <label>Security deposit<input name="deposit" type="number" min="0" step="any" value="${rent}" required></label>
    <button class="primary">Allocate</button></form>`;

  const manage = !cur ? '' : `<p>Bed <b>${esc(cur.bedId)}</b>, ${esc(cur.start)} to ${esc(cur.end)}. Rent ${money(cur.monthlyRent)}, deposit ${money(cur.deposit)}.</p>
    ${s.status === 'Allocated' ? `<p class="hint">Record the security deposit below, then mark the student active.</p>
    <button class="primary" data-act="activate" ${ds}>Mark active</button>` : ''}
    <h4>Move to another bed</h4>
    <form data-form="move" ${ds} class="fields"><label>New bed<select name="bedId">${bedOpts(cur.bedId)}</select></label>
    ${dateField('date', 'Move date', day)}<button>Move student</button></form>
    <h4>Check out</h4>
    <form data-form="checkout" ${ds} class="fields">${dateField('date', 'Check-out date', day)}
    <label class="check"><input type="checkbox" name="adjust"> Adjust unpaid dues against the deposit</label>
    <button class="danger">Check out and refund deposit</button></form>`;

  const payForm = allocs.length ? `<h4>Record a payment</h4>
    <form data-form="payment" ${ds} data-alloc="${esc((cur || allocs[0]).id)}" class="fields">
    <label>Payment for<select name="type"><option value="deposit">Security deposit</option><option value="rent">Monthly rent</option></select></label>
    <label>Amount<input name="amount" type="number" min="0.01" step="any" required></label>
    <label>Method<input name="method" value="cash" maxlength="30"></label>${dateField('date', 'Date paid', day)}
    <label>Note (optional)<input name="note" maxlength="200"></label><button class="primary">Record payment</button></form>`
    : '<p class="hint">Allocate a bed before recording payments.</p>';

  const payRows = pays.map((p) => `<tr><td>${esc(p.date)}</td><td>${p.type === 'reversal' ? chip('Reversal') : esc(TYPE[p.type])}</td><td>${money(p.amount)}</td>
    <td>${esc(p.method)}</td><td><code>${esc(p.id.slice(0, 8))}</code></td><td>
    <button class="small" data-act="receipt" data-id="${esc(p.id)}">Print receipt</button>
    ${['rent', 'deposit'].includes(p.type) ? `<button class="small" data-act="reverse" data-id="${esc(p.id)}">Reverse</button>` : ''}</td></tr>`);
  const allocRows = allocs.map((a) => `<tr><td>${esc(a.bedId)}</td><td>${esc(a.start)}</td><td>${esc(a.end)}</td>
    <td>${esc(a.status)}${a.closeReason ? ` (${esc(a.closeReason)})` : ''}</td></tr>`);

  return `<section class="panel" id="detail" aria-labelledby="detail-title">
    <div class="detail-head"><div><h3 id="detail-title" tabindex="-1" data-focus>${esc(s.name)} <small>${esc(s.id)}</small></h3>
    <p>${esc(s.university)} | phone ${esc(s.phone)} | guardian ${esc(s.guardianName || '-')} ${esc(s.guardianPhone)} | ID ${esc(s.idNumber)}</p></div>
    <button class="small" data-act="close">Close</button></div>
    ${steps}
    <dl class="stats"><div><dt>Billed so far</dt><dd>${money(sm.billed)}</dd></div><div><dt>Rent paid</dt><dd>${money(sm.rentPaid)}</dd></div>
    <div class="${sm.dues > 0 ? 'bad' : ''}"><dt>Unpaid dues</dt><dd>${money(sm.dues)}</dd></div><div><dt>Deposit held</dt><dd>${money(sm.depositHeld)}</dd></div></dl>
    ${allocate}${manage}${payForm}
    <h4>Payments</h4>${table('Payments', ['Date', 'Type', 'Amount', 'Method', 'Receipt no.', '<span class="sr">Actions</span>'], payRows, 'No payments recorded yet.')}
    <h4>Bed history</h4>${table('Bed history', ['Bed', 'Start', 'End', 'Status'], allocRows, 'No beds allocated yet.')}</section>`;
}

// ---------- Fees ----------
export function fees(d) {
  const all = withSums(d).filter((x) => x.s.status !== 'Applied').sort((a, b) => b.sm.dues - a.sm.dues);
  const owed = all.reduce((n, x) => n + x.sm.dues, 0);
  const held = all.reduce((n, x) => n + x.sm.depositHeld, 0);
  const rows = all.map(({ s, sm }) => `<tr><td>${esc(s.name)}</td><td>${esc(s.currentBedId || '-')}</td><td>${chip(s.status)}</td>
    <td>${money(sm.billed)}</td><td>${money(sm.rentPaid)}</td>
    <td>${sm.dues > 0 ? `<span class="chip s-overdue">Overdue</span> ${money(sm.dues)}` : 'Paid up'}</td><td>${money(sm.depositHeld)}</td>
    <td><button class="small" data-act="open" data-id="${esc(s.id)}">Record payment</button></td></tr>`);
  return `<h2 tabindex="-1">Fees</h2>
    <dl class="stats"><div class="${owed > 0 ? 'bad' : ''}"><dt>Unpaid dues, all students</dt><dd>${money(owed)}</dd></div><div><dt>Deposits held</dt><dd>${money(held)}</dd></div></dl>
    ${table('Fees by student, most overdue first', ['Student', 'Bed', 'Status', 'Billed', 'Rent paid', 'Dues', 'Deposit held', '<span class="sr">Actions</span>'], rows, 'No allocated students yet. Fees appear here once a student has a bed.')}`;
}

// ---------- Complaints ----------
export function complaints(d) {
  const opts = [...d.students].sort(byId).map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.id)})</option>`).join('');
  const form = d.students.length ? `<form data-form="complaint" class="fields"><label>Student<select name="studentId">${opts}</select></label>
    <label>What happened or what needs fixing<textarea name="text" rows="2" maxlength="500" required></textarea></label>
    <button class="primary">Log complaint</button></form>` : '<p class="empty">Register a student before logging a complaint.</p>';
  const rows = [...d.complaints].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).map((c) => {
    const s = d.students.find((x) => x.id === c.studentId);
    return `<tr><td>${esc(s ? s.name : c.studentId)}</td><td>${esc(c.text)}</td><td>${c.status === 'open' ? '<span class="chip s-applied">Open</span>' : '<span class="chip s-left">Resolved</span>'}</td>
      <td>${c.status === 'open' ? `<button class="small" data-act="resolve" data-id="${esc(c.id)}">Mark resolved</button>` : ''}</td></tr>`;
  });
  return `<h2 tabindex="-1">Complaints and maintenance</h2>${form}
    ${table('Complaints', ['Student', 'Details', 'Status', '<span class="sr">Actions</span>'], rows, 'No complaints logged.')}`;
}

// ---------- Reports ----------
export function reports(d, audit) {
  const day = today();
  const busy = d.beds.filter((b) => occ(b, day));
  const floors = [1, 2, 3].map((f) => {
    const n = busy.filter((b) => b.floor === f).length;
    return `<div><p>Floor ${f}: ${n} of 12 beds occupied</p>${meter(n, 12)}</div>`;
  }).join('');
  const months = {};
  for (const p of d.payments) {
    const m = p.date.slice(0, 7);
    if (p.type === 'rent' || p.type === 'deposit') months[m] = (months[m] || 0) + p.amount;
    if (p.type === 'reversal') months[m] = (months[m] || 0) - p.amount;
  }
  const monthRows = Object.keys(months).sort().reverse().map((m) => `<tr><td>${m}</td><td>${money(months[m])}</td></tr>`);
  const dueRows = withSums(d).filter((x) => x.sm.dues > 0).map((x) => `<tr><td>${esc(x.s.name)}</td><td>${money(x.sm.dues)}</td></tr>`);
  const log = audit.map((a) => `<tr><td>${a.at ? esc(a.at.toDate().toLocaleString()) : ''}</td><td>${esc(a.action)}</td><td>${esc(a.detail)}</td></tr>`);
  return `<h2 tabindex="-1">Reports</h2>
    <h3>Occupancy today: ${busy.length} of ${d.beds.length} beds</h3><div class="summary">${floors}</div>
    <h3>Monthly collection <small>rent and deposits, net of reversals</small></h3>${table('Monthly collection', ['Month', 'Collected'], monthRows, 'No payments recorded yet.')}
    <h3>Pending dues</h3>${table('Pending dues', ['Student', 'Dues'], dueRows, 'No unpaid dues.')}
    <h3>Latest audit log entries</h3>${table('Audit log', ['When', 'Action', 'Detail'], log, 'No activity logged yet.')}`;
}
