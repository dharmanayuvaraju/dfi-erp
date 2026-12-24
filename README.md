# Manufacturing ERP — Company Workflow Training Simulator

A beginner-friendly, **local-only** manufacturing ERP training application built with **React + Vite + Firebase Auth + Cloud Firestore + Firebase Emulator Suite**.

> **Safety First:** This project uses the official `demo-` project ID (`demo-dfi-erp-training`). It connects **only** to your local Firebase Emulator Suite (`127.0.0.1`), contains zero real credentials or production data, and must **never** be deployed to a company or personal production Firebase project.

---

## Development Status — All 6 Phases Complete!

- **Phase 1 (Done):** Project setup, Firebase Emulator / Cloud dual config, Firestore Security Rules, 7-role login (dummy `@gmail.com` accounts), ERP shell, and live Dashboard.
- **Phase 2 (Done):** Item Master / SKU (duplicate prevention), Suppliers, Purchase Orders (`PO-0001`), and GRN (`GR-0001`, no stock impact).
- **Phase 3 (Done):** IQC inspection (no stock impact), Raw Material Inward (batch/bin + `rawLog`), Rejections, and approval-based Material Returns.
- **Phase 4 (Done):** Bill of Materials (BOM) calculator, Production / Work Orders (`WO-0001`), Material Requests (`MR-0001` + `mrItems`), and atomic Material Issue.
- **Phase 5 (Done):** Finished Goods Inward (unique serial numbers + `fgLog`), Sales Dispatch Requests (`DSP-0001`), and atomic GDN (`GD-0001`).
- **Phase 6 (Done):** 9 filterable Reports with CSV export, Admin Diagnostics & Stock Reconciliation, Read-Only Firestore Browser, Audit Logs, and 10 Guided Training Scenarios with emulator-only Reset Demo Data.

---

## 1. Prerequisites

- **Node.js** (v18+ recommended)
- **Java JDK** (required by the local Firestore Emulator)
- **Firebase CLI** (`npm install -g firebase-tools`)

---

## 2. How to Install & Run Locally

Open two terminals inside `my-firebase-project/`.

### Terminal 1 — Start Firebase Emulator Suite
```powershell
cd "c:\Users\user\Desktop\firestore emulator setup\my-firebase-project"
firebase emulators:start --project demo-dfi-erp-training
```
*(Or using the npm script: `npm.cmd run emulators` — on PowerShell where `.ps1` scripts are restricted, use `npm.cmd` and `firebase.cmd`.)*

Want to keep your dummy data between restarts?
```powershell
firebase.cmd emulators:start --project demo-dfi-erp-training --import=./emulator-data --export-on-exit=./emulator-data
```

Emulator ports configured in `firebase.json`:
| Service | URL |
|---|---|
| Emulator UI (Inspect Auth & Firestore) | http://127.0.0.1:4000 |
| Auth Emulator | http://127.0.0.1:9099 |
| Firestore Emulator | http://127.0.0.1:8080 |
| Hosting Emulator (local preview only) | http://127.0.0.1:5000 |

### Terminal 2 — Start the Frontend App
```powershell
cd "c:\Users\user\Desktop\firestore emulator setup\my-firebase-project"
npm.cmd install   # only needed if node_modules is missing
npm.cmd run dev
```
Open the Vite URL shown in the terminal (usually http://localhost:5173).

> **Note:** Firebase Hosting is configured in `firebase.json` for learning purposes (`public: "dist"`). **Do not run `firebase deploy`.**

---

## 3. Test Users & Roles

All 7 sample roles are pre-configured on the Login page as **one-click demo cards** (password for all presets: `Training@123`). Clicking a card automatically creates the user in your local Auth Emulator and creates their profile document in `users/{uid}` if it does not exist yet!

| Role | Display Name | Email | Department |
|---|---|---|---|
| `admin` | Aarav Mehta | `admin.erp.demo@gmail.com` | Administration & IT |
| `purchase` | Priya Nair | `purchase.erp.demo@gmail.com` | Procurement |
| `stores` | Karthik Rao | `stores.erp.demo@gmail.com` | Warehouse & Inventory |
| `quality` | Divya Menon | `quality.erp.demo@gmail.com` | Quality Control (IQC) |
| `production` | Rohan Kulkarni | `production.erp.demo@gmail.com` | Manufacturing Shop Floor |
| `dispatch` | Sneha Verma | `dispatch.erp.demo@gmail.com` | Shipping & Logistics |
| `accounts` | Vikram Joshi | `accounts.erp.demo@gmail.com` | Finance & Costing |

You can also create custom fictional accounts from the **Create Test User** tab on the login page.

> **Security Learning Note:** In `firebase/firestore.rules`, first-time client self-assignment of `role` is allowed **only** for local training convenience. In a real production Firebase app, roles must be assigned server-side using Firebase Admin SDK / Custom Claims.

---

## 3.5 Clean Project Folder Structure

```text
my-firebase-project/
├── frontend/    # React UI: index.html, public/, and src/ (pages, components, context, styles, utils)
├── backend/     # Business logic & Firestore transactions: backend/services/*
└── firebase/    # Firebase config, collection names, realtime helpers, rules, and indexes
```

---

## 4. Firestore Collection Structure

All collection names are defined centrally in [`firebase/collections.js`](firebase/collections.js):

| Collection | Purpose | Ledger / Mutable |
|---|---|---|
| `users` | User profiles, role, department, active flag | Mutable (admin controls roles) |
| `suppliers` | Fictional vendor master | Master data |
| `items` | Raw & FG SKUs (`CEL-001`, `CBL-001`, `PCB-001`, `CASE-001`, `FG-DFI-BP`) | Master data |
| `boms` | Bill of Materials (e.g., DFI Battery Pack recipe) | Master data |
| `purchaseOrders` | Sequential POs (`PO-0001`, ...) | Transactional |
| `grn` | Goods Receipt Notes (`GR-0001`, ...) — **no stock change** | Transactional |
| `iqc` | Incoming Quality Control records — **no stock change** | Transactional |
| `rawStock` | Current raw stock balance by item, batch, and bin | Balance (never negative) |
| `rawLog` | Raw material inward/outward ledger | **Append-only (immutable)** |
| `productionOrders` | Work Orders (`WO-0001`, ...) | Transactional |
| `mr` / `mrItems` | Material Requests (`MR-0001`, ...) and line items | Transactional |
| `fgStock` | Current finished goods balance | Balance (never negative) |
| `fgLog` | Finished goods inward/dispatch ledger | **Append-only (immutable)** |
| `salesDispatch` | Customer dispatch requests | Transactional |
| `gdn` | Goods Dispatch Notes (`GD-0001`, ...) | Transactional |
| `rejections` | Rejected material & return approvals | Transactional |
| `counters` | Atomic sequential number counters (`PO`, `GR`, `WO`, `MR`, `GD`) | Transaction counter |
| `auditLogs` | Every login, seed, and business action | **Append-only (immutable)** |

---

## 5. Module Workflow & Core Business Rules

```
PO (Purchase) → GRN (Stores) → IQC (Quality) → Raw Inward (Stores)
                                                      ↓
GDN (Dispatch) ← FG Inward (Production) ← Issue (Stores) ← WO / MR (Production)
```

1. **GRN ≠ Stock:** Receiving material against a PO records pending inspection; available stock does not change.
2. **IQC ≠ Stock:** Quality approves/rejects quantities; accepted material becomes eligible for inward, but stock still does not change.
3. **Raw Inward = +Raw Stock** (creates `rawLog` entry).
4. **Material Issue = −Raw Stock** (uses Firestore transactions + `rawLog` entry).
5. **FG Inward = +FG Stock** (creates `fgLog` entry).
6. **GDN Dispatch = −FG Stock** (creates `fgLog` entry).
7. **Returns** require approval before crediting stock.
8. **Ledgers (`rawLog`, `fgLog`, `auditLogs`) are immutable** — enforced in `firebase/firestore.rules` (with admin-only repair/reset paths logged to `auditLogs`).

---

## 6. How to Test Phase 1

1. Start Firebase Emulators (`firebase.cmd emulators:start --project demo-dfi-erp-training`).
2. Start Vite (`npm.cmd run dev`) and open the app.
3. On the Login screen, click **Admin (Aarav Mehta)**.
4. Verify in Emulator UI (`http://127.0.0.1:4000`):
   - **Authentication tab:** `admin@dfi-training.local` was created.
   - **Firestore tab:** `users/{uid}` and `auditLogs/{id}` (`USER_PROFILE_CREATED`, `USER_LOGIN`) were created.
5. On the Dashboard, click **Seed Sample Demo Data** and confirm.
6. Refresh and verify:
   - KPI cards update live (Raw stock = `278`, FG stock = `14`, Pending POs = `2`, Pending GRNs = `1`, Pending IQCs = `1`, Active WOs = `1`, Pending MRs = `1`, Pending Dispatches = `1`).
   - Low-Stock Alerts show `CASE-001` as **Out of Stock**, `CEL-001` & `PCB-001` as **Low Stock**, and `CBL-001` as **Healthy**.
   - Recent Activities shows `DEMO_DATA_SEEDED` and your login events.
7. Sign out and sign in as **Purchase (`Priya Nair`)**:
   - Confirm modules like **IQC**, **Material Issue**, and **Admin & Diagnostics** show lock icons and display the **Access Restricted** RBAC screen when clicked.
   - Confirm dashboard KPIs that require other departments show **Role-limited** instead of throwing errors.

---

## 7. How to Reset Dummy Data Safely

Because everything runs in the **local** Firebase Emulator Suite:
- **Full clean reset:** Stop the emulator (`Ctrl+C`) and restart **without** `--import`. Both Auth users and Firestore documents start completely empty.
- **If using `--import=./emulator-data`:** Stop the emulator, delete the local `./emulator-data` folder inside `my-firebase-project/`, and restart the emulator.
- In Phase 6, a dedicated in-app **Reset Demo Data** button will also be added to the Training section (emulator-only).
