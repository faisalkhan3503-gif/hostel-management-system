# Hostel Manager (Vite + Firebase)

A small web app for one hostel owner: 3 floors x 4 rooms x 3 beds = 36 beds.
Features: login, availability view, student registration, bed allocation with
no double booking, room moves, monthly fees, deposits, receipts, check-out,
complaints, reports and an audit log. Students have no login in this version.

## System design summary
- **Frontend:** Vite and plain JavaScript. `views.js` renders HTML and `main.js` handles events.
- **Auth:** Firebase email/password. A user is the owner only if `admins/{uid}` exists.
  Rules block all writes to `admins`, so nobody can grant themselves a role.
- **Double-booking rule:** each bed document holds a `bookings` list of active and
  future date ranges. Allocating or moving runs a Firestore **transaction** that reads
  the bed, rejects any overlap (ranges are [start, end), so a new student can start on
  the day the previous one leaves), then writes the allocation, the booking and the
  student together. If two attempts hit the same bed at once, Firestore retries the
  loser and it sees the conflict. Firestore has no native overlap constraint, so the
  guarantee comes from the transaction plus rules. The rules require every allocation
  to be created together with exactly one new booking on its bed, and allow only the
  owner to write.
- **Money:** `payments` is append-only (no update or delete). A mistake is fixed with a
  reversal whose ID is `rev-<paymentId>`, so it can happen only once. Dues are computed
  from allocations (rent x months billed) minus net rent paid. Check-out blocks unpaid
  dues unless they are adjusted against the deposit, and the deposit can be refunded once.
- **Student status:** Applied (this is the waiting list), Allocated, Active, Left. The
  rules allow only valid transitions. Students are never deleted.
- **Login lockout:** 5 wrong passwords lock the login form for 5 minutes (client-side).
  Firebase Auth also throttles repeated failures on its servers. Use a strong password.
- **Backups:** Firebase console -> Firestore -> Disaster recovery, or run a scheduled
  `gcloud firestore export` (needs the Blaze plan).

## Folder layout
```
src/firebase.js  Firebase init (only place that reads VITE_FIREBASE_*)
src/data.js      All Firestore reads/writes and transactions
src/views.js     HTML for each screen
src/main.js      Login, tabs, event handling
src/util.js      Dates, overlap check, billing months, validation helper
firestore.rules  Security rules   firestore.indexes.json  Indexes (none needed)
```

## Firestore collections
| Collection | Document ID | Main fields |
|---|---|---|
| `admins` | Firebase Auth UID (created in the console) | `role` |
| `students` | student ID, e.g. `D-1001` | name, university, phone, guardianName, guardianPhone, idNumber, status, currentAllocationId, currentBedId, createdAt |
| `idNumbers` | sanitized ID number | studentId (lock so an ID number is unique) |
| `rooms` | `101`..`304` | floor, number, monthlyRent, underMaintenance |
| `beds` | `101-A`..`304-C` | roomId, floor, label, active, bookings[] {allocationId, studentId, studentName, start, end} |
| `allocations` | auto | studentId, studentName, bedId, roomId, start, end, monthlyRent, deposit, status (open/closed), depositRefunded, closeReason |
| `payments` | auto, or `rev-<id>` for reversals | studentId, allocationId, type (deposit/rent/refund/reversal), amount, method, date, note, reverses, reversesType, createdAt |
| `complaints` | auto | studentId, text, status, createdAt |
| `auditLog` | auto | action, ref, detail, by, at |

No composite indexes are needed because every query filters on one field or sorts on one field.
If you add one later, put it in `firestore.indexes.json` and deploy it (step 4).

## Setup

### 1. Firebase project and web config
1. Go to https://console.firebase.google.com -> **Add project**.
2. **Build -> Authentication -> Get started -> Sign-in method -> Email/Password -> Enable**.
3. **Build -> Firestore Database -> Create database** (production mode, choose a region).
4. **Project settings (gear) -> Your apps -> Web (`</>`)** -> register the app. Copy the `firebaseConfig` values.
5. In the project folder run:
   ```
   cp .env.example .env.local
   ```
   Fill `.env.local`: `apiKey` -> `VITE_FIREBASE_API_KEY`, `authDomain` -> `VITE_FIREBASE_AUTH_DOMAIN`,
   `projectId` -> `VITE_FIREBASE_PROJECT_ID`, `storageBucket` -> `VITE_FIREBASE_STORAGE_BUCKET`,
   `messagingSenderId` -> `VITE_FIREBASE_MESSAGING_SENDER_ID`, `appId` -> `VITE_FIREBASE_APP_ID`.

### 2. Rules, first user, sample data, run locally
```
npm install
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules,firestore:indexes --project YOUR_PROJECT_ID
```
1. **Authentication -> Users -> Add user**: enter the owner's email and a strong password, then copy the **User UID**.
2. **Firestore Database -> Start collection** `admins` -> Document ID = the UID -> field `role` (string) = `owner`.
3. Run `npm run dev` and open the printed URL (usually http://localhost:5173). Log in.
4. On **Availability**, click **Create 12 rooms and 36 beds**, then **Load demo data** (fictional students, three allocations, some payments).

### 3. GitHub and Vercel
```
git init
git add .
git commit -m "Hostel app"
git branch -M main
git remote add origin https://github.com/YOUR_USER/hostel-app.git
git push -u origin main
```
`.env.local` is ignored by Git. Then:
1. https://vercel.com -> **Add New -> Project -> import** the GitHub repo.
2. Framework preset **Vite**, build command `npm run build`, output directory `dist` (also set in `vercel.json`).
3. Add the six `VITE_FIREBASE_*` variables under **Environment Variables** (Production and Preview), then **Deploy**.
4. **Settings -> Git -> Production Branch = `main`**.
5. In Firebase: **Authentication -> Settings -> Authorized domains -> Add domain** `your-app.vercel.app`. Without this, login fails on the live site.

### 4. Verify and maintain
- **Login works:** open the live URL and sign in as the owner. The five tabs appear.
- **Allowed action:** Students -> register a student -> Open -> Allocate a free bed. The bed shows as occupied on Availability.
- **Denied action (two ways):**
  1. Open any student's recorded payment and click **Reverse**, then click **Reverse** again on the same payment.
     The second attempt is blocked by the rules ("already reversed").
  2. Create a second Auth user with no `admins` document and log in. You are signed out with "not authorized".
- **Double-booking test:** open the app in two tabs and allocate the same bed for overlapping dates. The second attempt is refused with a message naming the existing student.
- **Confirm a push updates the live site:** change the header text in `src/main.js`, then
  `git commit -am "test" && git push`. Watch **Vercel -> Deployments** for a new Production build, then reload the site.
- **Deploy later rule or index changes (separate from Vercel):**
  ```
  firebase deploy --only firestore:rules --project YOUR_PROJECT_ID
  firebase deploy --only firestore:indexes --project YOUR_PROJECT_ID
  ```
  Pushing to GitHub never changes the rules, and deploying rules never changes the site.
