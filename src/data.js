import {
  collection, doc, getDoc, getDocs, limit, orderBy, query, runTransaction,
  serverTimestamp, where, writeBatch,
} from 'firebase/firestore';
import { auth, db } from './firebase.js';
import { addDays, isDate, monthsDue, need, overlaps, today } from './util.js';

const FIELDS = ['studentId', 'name', 'university', 'phone', 'guardianName', 'guardianPhone', 'idNumber'];
const rows = (s) => s.docs.map((d) => ({ id: d.id, ...d.data() }));

// Works with both a batch and a transaction (both have .set).
const audit = (w, action, ref, detail) =>
  w.set(doc(collection(db, 'auditLog')), {
    action, ref, detail: String(detail).slice(0, 200), by: auth.currentUser.uid, at: serverTimestamp(),
  });

export async function loadAll() {
  const names = ['rooms', 'beds', 'students', 'allocations', 'payments', 'complaints'];
  const snaps = await Promise.all(names.map((n) => getDocs(collection(db, n))));
  return Object.fromEntries(names.map((n, i) => [n, rows(snaps[i])]));
}

export async function loadAudit() {
  return rows(await getDocs(query(collection(db, 'auditLog'), orderBy('at', 'desc'), limit(15))));
}

async function fresh(studentId) {
  const get = (c) => getDocs(query(collection(db, c), where('studentId', '==', studentId))).then(rows);
  const [allocs, pays] = await Promise.all([get('allocations'), get('payments')]);
  return { allocs, pays };
}

export function summary(allocs, pays, asOf = today()) {
  const sum = (f) => pays.filter(f).reduce((n, p) => n + p.amount, 0);
  const billed = allocs.reduce((n, a) => n + monthsDue(a.start, a.end, asOf) * a.monthlyRent, 0);
  const rentPaid = sum((p) => p.type === 'rent') - sum((p) => p.type === 'reversal' && p.reversesType === 'rent');
  const depositHeld =
    sum((p) => p.type === 'deposit') - sum((p) => p.type === 'reversal' && p.reversesType === 'deposit') -
    sum((p) => p.type === 'refund');
  return { billed, rentPaid, dues: Math.max(0, billed - rentPaid), depositHeld };
}

// ---------- rooms and beds ----------
export async function seedRoomsAndBeds(rent) {
  need(Number.isFinite(rent) && rent > 0, 'Monthly rent must be greater than zero.');
  const b = writeBatch(db);
  for (let f = 1; f <= 3; f++) {
    for (let n = 1; n <= 4; n++) {
      const roomId = `${f}0${n}`;
      b.set(doc(db, 'rooms', roomId), { floor: f, number: roomId, monthlyRent: rent, underMaintenance: false });
      for (const label of ['A', 'B', 'C']) {
        b.set(doc(db, 'beds', `${roomId}-${label}`), { roomId, floor: f, label, active: true, bookings: [] });
      }
    }
  }
  audit(b, 'rooms.seed', 'rooms', '12 rooms, 36 beds');
  await b.commit();
}

export async function setRent(roomId, rent) {
  need(Number.isFinite(rent) && rent > 0, 'Rent must be greater than zero.');
  const b = writeBatch(db);
  b.update(doc(db, 'rooms', roomId), { monthlyRent: rent });
  audit(b, 'room.rent', `rooms/${roomId}`, rent);
  await b.commit();
}

export async function toggleMaintenance(roomId, flag) {
  const b = writeBatch(db);
  b.update(doc(db, 'rooms', roomId), { underMaintenance: flag });
  audit(b, 'room.maintenance', `rooms/${roomId}`, flag ? 'blocked' : 'reopened');
  await b.commit();
}

// ---------- students ----------
export async function registerStudent(f) {
  const s = {};
  for (const k of FIELDS) s[k] = String(f[k] ?? '').trim().slice(0, 100);
  need(/^[A-Za-z0-9-]{3,20}$/.test(s.studentId), 'Student ID must be 3-20 letters, numbers or dashes.');
  need(s.name.length >= 2, 'Name is required.');
  need(s.university.length >= 2, 'University is required.');
  need(s.phone.length >= 4, 'Phone is required.');
  need(s.guardianPhone.length >= 4, "Guardian's phone is required.");
  need(s.idNumber.length >= 4, 'ID number is required.');
  const key = s.idNumber.toLowerCase().replace(/[^a-z0-9]/g, '-');
  const b = writeBatch(db);
  b.set(doc(db, 'students', s.studentId), {
    ...s, status: 'Applied', currentAllocationId: null, currentBedId: null, createdAt: serverTimestamp(),
  });
  b.set(doc(db, 'idNumbers', key), { studentId: s.studentId });
  audit(b, 'student.create', `students/${s.studentId}`, s.name);
  try {
    await b.commit();
  } catch (e) {
    if (e.code === 'permission-denied') throw new Error('This student ID or ID number is already registered.');
    throw e;
  }
}

function freeCheck(bed, room, bedId, start, end) {
  need(bed.active && !room.underMaintenance, `Bed ${bedId} is under maintenance.`);
  const c = bed.bookings.find((x) => overlaps(start, end, x.start, x.end));
  need(!c, `Bed ${bedId} is already booked by ${c?.studentName} from ${c?.start} to ${c?.end}.`);
}

// The no-double-booking rule: read the bed, check overlaps, write the booking.
// Firestore retries the transaction if another write touches the bed first,
// so two simultaneous attempts cannot both succeed.
export async function allocate({ studentId, bedId, start, end, monthlyRent, deposit }) {
  need(isDate(start) && isDate(end), 'Enter valid start and end dates.');
  need(end > start, 'The end date must be after the start date.');
  need(Number.isFinite(monthlyRent) && monthlyRent > 0, 'Monthly rent must be greater than zero.');
  need(Number.isFinite(deposit) && deposit >= 0, 'Security deposit cannot be negative.');
  return runTransaction(db, async (tx) => {
    const sRef = doc(db, 'students', studentId);
    const bRef = doc(db, 'beds', bedId);
    const s = (await tx.get(sRef)).data();
    const bed = (await tx.get(bRef)).data();
    need(s, 'Student not found.');
    need(bed, 'Bed not found.');
    const room = (await tx.get(doc(db, 'rooms', bed.roomId))).data();
    need(s.name && s.phone && s.guardianPhone && s.idNumber, 'Complete the student record first.');
    need(!s.currentAllocationId, 'This student already has a bed. Use Move instead.');
    freeCheck(bed, room, bedId, start, end);
    const aRef = doc(collection(db, 'allocations'));
    tx.set(aRef, {
      studentId, studentName: s.name, bedId, roomId: bed.roomId, start, end, monthlyRent, deposit,
      status: 'open', depositRefunded: false, createdAt: serverTimestamp(),
    });
    tx.update(bRef, { bookings: [...bed.bookings, { allocationId: aRef.id, studentId, studentName: s.name, start, end }] });
    tx.update(sRef, { status: 'Allocated', currentAllocationId: aRef.id, currentBedId: bedId });
    audit(tx, 'allocation.create', `allocations/${aRef.id}`, `${s.name} -> ${bedId} ${start}..${end}`);
    return aRef.id;
  });
}

export async function moveStudent({ studentId, newBedId, moveDate }) {
  need(isDate(moveDate), 'Enter a valid move date.');
  return runTransaction(db, async (tx) => {
    const sRef = doc(db, 'students', studentId);
    const s = (await tx.get(sRef)).data();
    need(s && s.currentAllocationId, 'This student has no current bed to move from.');
    const aRef = doc(db, 'allocations', s.currentAllocationId);
    const a = (await tx.get(aRef)).data();
    need(newBedId !== a.bedId, 'Choose a different bed.');
    need(moveDate >= a.start && moveDate < a.end, 'The move date must fall inside the current allocation dates.');
    const oldRef = doc(db, 'beds', a.bedId);
    const newRef = doc(db, 'beds', newBedId);
    const oldBed = (await tx.get(oldRef)).data();
    const newBed = (await tx.get(newRef)).data();
    need(newBed, 'Bed not found.');
    const room = (await tx.get(doc(db, 'rooms', newBed.roomId))).data();
    freeCheck(newBed, room, newBedId, moveDate, a.end);
    const nRef = doc(collection(db, 'allocations'));
    tx.update(aRef, { status: 'closed', end: moveDate, closeReason: 'moved' }); // old record is kept
    tx.update(oldRef, { bookings: oldBed.bookings.filter((x) => x.allocationId !== aRef.id) });
    tx.set(nRef, {
      studentId, studentName: s.name, bedId: newBedId, roomId: newBed.roomId, start: moveDate, end: a.end,
      monthlyRent: a.monthlyRent, deposit: a.deposit, status: 'open', depositRefunded: false, createdAt: serverTimestamp(),
    });
    tx.update(newRef, {
      bookings: [...newBed.bookings, { allocationId: nRef.id, studentId, studentName: s.name, start: moveDate, end: a.end }],
    });
    tx.update(sRef, { currentAllocationId: nRef.id, currentBedId: newBedId });
    audit(tx, 'allocation.move', `students/${studentId}`, `${a.bedId} -> ${newBedId} on ${moveDate}`);
  });
}

export async function markActive(studentId) {
  const s = (await getDoc(doc(db, 'students', studentId))).data();
  need(s?.status === 'Allocated', 'Only an allocated student can be made active.');
  const { allocs, pays } = await fresh(studentId);
  const a = allocs.find((x) => x.id === s.currentAllocationId);
  need(a && a.monthlyRent > 0, 'The allocation needs a monthly rent.');
  need(summary(allocs, pays).depositHeld >= a.deposit, `Record the security deposit (${a.deposit}) first.`);
  const b = writeBatch(db);
  b.update(doc(db, 'students', studentId), { status: 'Active' });
  audit(b, 'student.active', `students/${studentId}`, 'Marked Active');
  await b.commit();
}

// ---------- payments ----------
export async function addPayment(p) {
  need(['deposit', 'rent'].includes(p.type), 'Choose deposit or rent.');
  need(Number.isFinite(p.amount) && p.amount > 0, 'Amount must be greater than zero.');
  need(isDate(p.date), 'Enter a valid payment date.');
  need(p.allocationId, 'This student has no allocation, so no payment can be recorded.');
  const b = writeBatch(db);
  const ref = doc(collection(db, 'payments'));
  b.set(ref, {
    studentId: p.studentId, allocationId: p.allocationId, type: p.type, amount: p.amount,
    method: p.method, date: p.date, note: (p.note || '').slice(0, 200), createdAt: serverTimestamp(),
  });
  audit(b, 'payment.create', `payments/${ref.id}`, `${p.type} ${p.amount}`);
  await b.commit();
  return ref.id;
}

export async function reversePayment(p) {
  need(['deposit', 'rent'].includes(p.type), 'Only rent and deposit payments can be reversed.');
  const b = writeBatch(db);
  b.set(doc(db, 'payments', `rev-${p.id}`), {
    studentId: p.studentId, allocationId: p.allocationId, type: 'reversal', amount: p.amount,
    method: 'reversal', date: today(), note: `Reverses ${p.id}`, reverses: p.id, reversesType: p.type,
    createdAt: serverTimestamp(),
  });
  audit(b, 'payment.reverse', `payments/${p.id}`, `${p.type} ${p.amount}`);
  try {
    await b.commit();
  } catch (e) {
    if (e.code === 'permission-denied') throw new Error('This payment was already reversed (Firestore rules block a second reversal).');
    throw e;
  }
}

// ---------- check-out ----------
export async function checkOut({ studentId, date, adjust }) {
  need(isDate(date), 'Enter a valid check-out date.');
  const { allocs, pays } = await fresh(studentId);
  return runTransaction(db, async (tx) => {
    const sRef = doc(db, 'students', studentId);
    const s = (await tx.get(sRef)).data();
    need(s && s.currentAllocationId, 'This student has no active allocation.');
    const aRef = doc(db, 'allocations', s.currentAllocationId);
    const a = (await tx.get(aRef)).data();
    const bRef = doc(db, 'beds', a.bedId);
    const bed = (await tx.get(bRef)).data();
    need(date >= a.start, 'Check-out cannot be before the start date.');
    need(!a.depositRefunded, 'The deposit was already refunded.');
    const end = date < a.end ? date : a.end;
    const sm = summary(allocs.map((x) => (x.id === aRef.id ? { ...x, end } : x)), pays);
    need(sm.dues === 0 || adjust, `Unpaid dues of ${sm.dues.toFixed(2)}. Collect them, or tick "adjust against deposit".`);
    need(sm.dues <= sm.depositHeld, 'Dues are larger than the deposit held. Collect the balance first.');
    const pay = (type, amount, method, note) =>
      tx.set(doc(collection(db, 'payments')), {
        studentId, allocationId: aRef.id, type, amount, method, date, note, createdAt: serverTimestamp(),
      });
    if (sm.dues > 0) {
      pay('rent', sm.dues, 'deposit adjustment', 'Dues settled from deposit');
      pay('refund', sm.dues, 'deposit adjustment', 'Deposit used for dues');
    }
    const refund = sm.depositHeld - sm.dues;
    if (refund > 0) pay('refund', refund, 'refund', 'Deposit refund at check-out');
    tx.update(aRef, { status: 'closed', end, depositRefunded: true, closeReason: 'check-out' });
    tx.update(bRef, { bookings: bed.bookings.filter((x) => x.allocationId !== aRef.id) });
    tx.update(sRef, { status: 'Left', currentAllocationId: null, currentBedId: null });
    audit(tx, 'student.checkout', `students/${studentId}`, `${s.name} left ${a.bedId}; refund ${refund.toFixed(2)}`);
    return `Checked out. Deposit refunded: ${refund.toFixed(2)}.`;
  });
}

// ---------- complaints ----------
export async function addComplaint({ studentId, text }) {
  need(studentId, 'Choose a student.');
  need(String(text).trim().length >= 3, 'Describe the complaint (at least 3 characters).');
  const b = writeBatch(db);
  const ref = doc(collection(db, 'complaints'));
  b.set(ref, { studentId, text: String(text).trim().slice(0, 500), status: 'open', createdAt: serverTimestamp() });
  audit(b, 'complaint.create', `complaints/${ref.id}`, studentId);
  await b.commit();
}

export async function resolveComplaint(id) {
  const b = writeBatch(db);
  b.update(doc(db, 'complaints', id), { status: 'resolved' });
  audit(b, 'complaint.resolve', `complaints/${id}`, 'resolved');
  await b.commit();
}

// ---------- fictional demo data ----------
export async function seedDemo(rooms) {
  const rent = rooms[0].monthlyRent;
  const start = addDays(today(), -35);
  const end = `${new Date().getFullYear() + 1}-06-30`;
  const people = [['D-1001', 'Alex Rivera'], ['D-1002', 'Sam Okafor'], ['D-1003', 'Priya Nair'], ['D-1004', 'Liam Chen'], ['D-1005', 'Maya Haddad']];
  for (const [studentId, name] of people) {
    await registerStudent({
      studentId, name, university: 'Northfield University', phone: `555-010${studentId.slice(-1)}`,
      guardianName: 'Demo Guardian', guardianPhone: `555-020${studentId.slice(-1)}`, idNumber: `DEMO-ID-${studentId.slice(-4)}`,
    });
  }
  for (const [studentId, bedId, paid] of [['D-1001', '101-A', true], ['D-1002', '101-B', true], ['D-1003', '102-A', false]]) {
    const allocationId = await allocate({ studentId, bedId, start, end, monthlyRent: rent, deposit: rent });
    if (paid) {
      await addPayment({ studentId, allocationId, type: 'deposit', amount: rent, method: 'cash', date: start, note: 'Demo' });
      await addPayment({ studentId, allocationId, type: 'rent', amount: rent, method: 'cash', date: start, note: 'Demo' });
      await markActive(studentId);
    }
  }
}
