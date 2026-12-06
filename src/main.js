import './style.css';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from './firebase.js';
import * as api from './data.js';
import * as v from './views.js';
import { esc, money, today } from './util.js';

const app = document.getElementById('app');
const EMPTY = { rooms: [], beds: [], students: [], allocations: [], payments: [], complaints: [] };
const state = { d: EMPTY, audit: [], tab: 'availability', sel: null, pickBed: null, msg: '', ok: true, loading: false, failed: false, busy: false };
const TABS = [['availability', 'Rooms &amp; beds'], ['students', 'Students'], ['fees', 'Fees'], ['complaints', 'Complaints'], ['reports', 'Reports']];
let notice = '';
let shell = false;
const $ = (id) => document.getElementById(id);

// ---------- login (client-side lockout is a convenience; Firebase also throttles server-side) ----------
const LOCK = 'hostel-lock';
const lockInfo = () => { try { return JSON.parse(localStorage.getItem(LOCK)) || { n: 0, until: 0 }; } catch { return { n: 0, until: 0 }; } };

function showLogin() {
  shell = false;
  app.innerHTML = `<main class="login panel"><h1>Hostel Manager</h1><p class="hint">Owner sign-in</p>
    <form id="login"><label>Email<input name="email" type="email" required autocomplete="username"></label>
    <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
    <p class="err" role="alert">${esc(notice)}</p><button class="primary">Log in</button></form></main>`;
  notice = '';
}

async function login(form) {
  const L = lockInfo();
  if (Date.now() < L.until) {
    notice = `Too many failed attempts. Try again in ${Math.ceil((L.until - Date.now()) / 60000)} minute(s).`;
    return showLogin();
  }
  const { email, password } = Object.fromEntries(new FormData(form));
  const btn = form.querySelector('button');
  btn.disabled = true;
  btn.textContent = 'Signing in...';
  try {
    await signInWithEmailAndPassword(auth, email.trim(), password);
    localStorage.removeItem(LOCK);
  } catch (e) {
    L.n += 1;
    if (L.n >= 5) { L.until = Date.now() + 5 * 60000; L.n = 0; }
    localStorage.setItem(LOCK, JSON.stringify(L));
    notice = e.code === 'auth/too-many-requests'
      ? 'Firebase has temporarily blocked this account after repeated failures. Try again later.'
      : ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(e.code)
        ? 'Wrong email or password.' : e.message;
    showLogin();
  }
}

onAuthStateChanged(auth, async (user) => {
  if (!user) return showLogin();
  let isOwner = false;
  try { isOwner = (await getDoc(doc(db, 'admins', user.uid))).exists(); } catch { /* denied */ }
  if (!isOwner) { notice = 'This account is not authorized to use the system.'; return signOut(auth); }
  boot();
});

async function refresh() {
  state.d = await api.loadAll();
  if (state.tab === 'reports') state.audit = await api.loadAudit();
}

async function boot() {
  state.loading = true; state.failed = false; state.msg = ''; state.ok = true;
  render();
  try { await refresh(); } catch (e) { state.failed = true; state.msg = e.message; state.ok = false; }
  state.loading = false;
  render('view');
}

// ---------- rendering ----------
function body() {
  return {
    availability: () => v.availability(state.d),
    students: () => v.students(state.d, state.sel),
    fees: () => v.fees(state.d),
    complaints: () => v.complaints(state.d),
    reports: () => v.reports(state.d, state.audit),
  }[state.tab]();
}

function render(focus) {
  if (!shell) {
    app.innerHTML = '<div id="top"></div><p id="msg" class="msg" hidden></p><main id="view" tabindex="-1"></main><div id="dlgHost"></div>';
    shell = true;
  }
  const y = window.scrollY;
  const c = v.counts(state.d);
  const badge = { students: c.waiting, fees: c.owing, complaints: c.open };
  $('top').innerHTML = `<header class="bar"><div><b class="brand">Hostel Manager</b><span class="date">${esc(today())}</span></div>
    <div class="who"><span>${esc(auth.currentUser.email)}</span><button type="button" data-act="logout">Log out</button></div></header>
    <nav aria-label="Sections">${TABS.map(([k, label]) => `<button type="button" data-tab="${k}" ${k === state.tab ? 'class="on" aria-current="page"' : ''}>${label}${badge[k] ? `<span class="badge">${badge[k]}</span><span class="sr"> to review</span>` : ''}</button>`).join('')}</nav>`;

  const shown = state.pickBed && !state.ok ? '' : state.msg;
  const m = $('msg');
  m.hidden = !shown;
  m.textContent = shown;
  m.className = 'msg ' + (state.ok ? 'ok' : 'err');
  m.setAttribute('role', state.ok ? 'status' : 'alert');

  const view = $('view');
  view.classList.remove('loading');
  if (state.loading) view.innerHTML = '<p class="empty" role="status">Loading hostel data...</p>';
  else if (state.failed) {
    view.innerHTML = `<section class="panel"><h2 tabindex="-1">Could not load data</h2>
      <p>Check that the Firestore rules are deployed and that this account has a document in the <code>admins</code> collection.</p>
      <button class="primary" data-act="retry">Try again</button></section>`;
  } else view.innerHTML = body();

  const host = $('dlgHost');
  host.innerHTML = state.pickBed && !state.loading ? v.allocateDialog(state.d, state.pickBed) : '';
  const dlg = host.querySelector('dialog');
  if (dlg) {
    dlg.showModal();
    dlg.addEventListener('close', () => { // Esc key
      const id = state.pickBed;
      state.pickBed = null;
      view.querySelector(`[data-bed="${id}"]`)?.focus();
    });
  }

  if (focus === 'tab') { document.querySelector('#top [data-tab].on')?.focus(); window.scrollTo(0, 0); return; }
  if (focus) {
    const t = view.querySelector('[data-focus]') || view.querySelector('h2');
    t?.focus({ preventScroll: true });
    if (focus === 'detail') t?.scrollIntoView({ block: 'start' }); else window.scrollTo(0, y);
    return;
  }
  window.scrollTo(0, y);
}

async function run(fn) {
  if (state.busy) return;
  state.busy = true;
  $('view')?.classList.add('loading');
  const dlgBtn = document.querySelector('dialog form .primary');
  if (dlgBtn) dlgBtn.disabled = true;
  try {
    const m = await fn();
    await refresh();
    state.msg = typeof m === 'string' ? m : 'Done.';
    state.ok = true;
  } catch (e) {
    state.msg = e.code === 'permission-denied' ? 'Firestore rules denied this action.' : e.message;
    state.ok = false;
    const slot = document.querySelector('.dlg-err');
    if (slot) { // keep the dialog and what was typed; show the reason inside it
      slot.textContent = state.msg;
      if (dlgBtn) dlgBtn.disabled = false;
      $('view')?.classList.remove('loading');
      state.busy = false;
      return;
    }
  }
  state.busy = false;
  render(state.pickBed ? undefined : 'view');
}

// ---------- actions ----------
function receipt(id) {
  const p = state.d.payments.find((x) => x.id === id);
  const s = state.d.students.find((x) => x.id === p.studentId);
  const w = window.open('', '_blank');
  if (!w) throw new Error('Allow pop-ups to print receipts.');
  w.document.write(`<title>Receipt ${esc(p.id.slice(0, 8))}</title><style>body{font:16px system-ui;max-width:420px;margin:24px auto}</style>
    <h2>Hostel payment receipt</h2><p>Receipt no: ${esc(p.id)}</p><p>Student: ${esc(s?.name)} (${esc(p.studentId)})</p>
    <p>For: ${esc(p.type)} | Method: ${esc(p.method)} | Date: ${esc(p.date)}</p><h3>Amount: ${money(p.amount)}</h3>`);
  w.document.close();
  w.print();
}

const sync = {
  open: (ds) => { state.sel = ds.id; state.tab = 'students'; state.msg = ''; render('detail'); },
  close: () => { state.sel = null; render('view'); },
  bed: (ds) => {
    state.msg = ''; state.ok = true;
    if (ds.kind === 'free') { state.pickBed = ds.bed; render(); } else if (ds.kind === 'busy') { state.sel = ds.student; state.tab = 'students'; render('detail'); }
  },
  closeDlg: () => { const id = state.pickBed; state.pickBed = null; render(); document.querySelector(`[data-bed="${id}"]`)?.focus(); },
  toStudents: () => { state.pickBed = null; state.tab = 'students'; render('tab'); },
  retry: () => boot(),
};

const actions = {
  demo: () => api.seedDemo(state.d.rooms).then(() => 'Fictional demo data loaded.'),
  rent: (ds) => {
    const val = prompt('New monthly rent for room ' + ds.id + ':');
    if (val === null) return undefined;
    return api.setRent(ds.id, Number(val)).then(() => 'Rent updated.');
  },
  maint: (ds) => api.toggleMaintenance(ds.id, ds.flag === 'true').then(() => 'Room updated.'),
  activate: (ds) => api.markActive(ds.id).then(() => 'Student is now Active.'),
  resolve: (ds) => api.resolveComplaint(ds.id).then(() => 'Complaint resolved.'),
  receipt: (ds) => receipt(ds.id),
  reverse: (ds) => {
    if (!confirm('Reverse this payment? This adds a reversing entry and cannot be undone.')) return undefined;
    return api.reversePayment(state.d.payments.find((p) => p.id === ds.id)).then(() => 'Payment reversed.');
  },
};

const forms = {
  seed: (f) => api.seedRoomsAndBeds(Number(f.rent)).then(() => 'Rooms and beds created.'),
  register: (f) => api.registerStudent(f).then(() => 'Student registered.'),
  allocate: (f, ds) => api.allocate({ studentId: ds.id, bedId: f.bedId, start: f.start, end: f.end, monthlyRent: Number(f.rent), deposit: Number(f.deposit) }).then(() => 'Bed allocated.'),
  allocateBed: (f) => api.allocate({ studentId: f.studentId, bedId: f.bedId, start: f.start, end: f.end, monthlyRent: Number(f.rent), deposit: Number(f.deposit) })
    .then(() => { state.pickBed = null; state.sel = f.studentId; return `Bed ${f.bedId} allocated.`; }),
  move: (f, ds) => api.moveStudent({ studentId: ds.id, newBedId: f.bedId, moveDate: f.date }).then(() => 'Student moved.'),
  checkout: (f, ds) => api.checkOut({ studentId: ds.id, date: f.date, adjust: f.adjust === 'on' }),
  payment: (f, ds) => api.addPayment({ studentId: ds.id, allocationId: ds.alloc, type: f.type, amount: Number(f.amount), method: (f.method || '').trim() || 'cash', date: f.date, note: (f.note || '').trim() }).then(() => 'Payment recorded.'),
  complaint: (f) => api.addComplaint(f).then(() => 'Complaint logged.'),
};

app.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act],[data-tab]');
  if (!el || el.disabled) return;
  if (el.dataset.tab) {
    state.tab = el.dataset.tab; state.msg = ''; state.ok = true;
    try { if (state.tab === 'reports') state.audit = await api.loadAudit(); } catch (err) { state.msg = err.message; state.ok = false; }
    return render('tab');
  }
  const act = el.dataset.act;
  if (act === 'logout') return signOut(auth);
  if (sync[act]) return sync[act](el.dataset);
  return run(() => actions[act](el.dataset));
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.id === 'login') return login(form);
  return run(() => forms[form.dataset.form](Object.fromEntries(new FormData(form)), form.dataset));
});
