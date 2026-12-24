# DFI Manufacturing ERP — Company Workflow Training Simulator

A beginner-friendly **Manufacturing ERP Training Simulator** built with **React + Vite + Firebase Authentication + Cloud Firestore + Firebase Hosting** using completely fictional company data.

- **Live Deployed App:** [https://erp-training-dummy.web.app](https://erp-training-dummy.web.app) *(also served at [https://erp-training-dummy.firebaseapp.com](https://erp-training-dummy.firebaseapp.com))*
- **GitHub Repository:** [https://github.com/dharmanayuvaraju/dfi-erp](https://github.com/dharmanayuvaraju/dfi-erp)
- **Firebase Cloud Project:** `erp-training-dummy` ([Firebase Console](https://console.firebase.google.com/project/erp-training-dummy/overview))

> **Training Safety Notice:** This project uses the dedicated dummy Firebase Cloud project (`erp-training-dummy`) and strictly fictional data (`@gmail.com` demo accounts, dummy vendors, and sample battery pack SKUs). Never add production credentials or real company records.

---

## Live Deployment & Modules

- **Phase 1 — Foundation:** Firebase Cloud configuration, Firestore Security Rules, 7-role RBAC login, Dreamfly Innovations branding, and live executive dashboard.
- **Phase 2 — Procurement & Receiving:** Item Master / SKU (duplicate prevention), Suppliers, sequential Purchase Orders (`PO-0001`), and GRN (`GR-0001`, without stock mutation).
- **Phase 3 — Quality & Raw Inventory:** IQC inspection (`IQC-0001`), Raw Material Inward (batch/bin + `rawLog` ledger), Rejections (`REJ-0001`), and approval-based Material Returns (`RET-0001`).
- **Phase 4 — Production & Issue:** Bill of Materials (BOM) calculator, Work Orders (`WO-0001`), single-open Material Requests (`MR-0001` + `mrItems`), and transactional Material Issue.
- **Phase 5 — Finished Goods & Dispatch:** Finished Goods Inward with unique serial numbers (`FG-DFI-BP-0001`) + `fgLog`, Sales Dispatch Requests (`DSP-0001`), and transactional GDN dispatch (`GD-0001`).
- **Phase 6 — Reporting, Diagnostics & Training:** 9 CSV-exportable reports, live `onSnapshot` subscriptions, reference & counter diagnostics, audited admin repairs (`DATA_REPAIR`), audited full dataset reset (`DEMO_DATA_RESET`), immutable audit logs, and 10 interactive training scenarios.

---

## Project Folder Structure

```text
my-firebase-project/
├── frontend/                  # React UI, styles, pages, components, context & public assets
│   ├── public/
│   │   └── favicon.svg
│   ├── src/
│   │   ├── components/        # Layout, Sidebar, Topbar, DreamflyLogo, StartupSplash, ConfirmDialog, etc.
│   │   ├── constants/         # Navigation module definitions & RBAC roles
│   │   ├── context/           # AuthContext & ToastContext providers
│   │   ├── pages/             # All 18 ERP pages (Dashboard, PO, GRN, IQC, Inventory, WO, MR, GDN, Admin, Training...)
│   │   ├── styles/            # ERP design system & animations (erp.css)
│   │   ├── utils/             # Shared date/clock & work-order label formatters
│   │   ├── App.jsx
│   │   └── main.jsx
│   └── index.html
├── backend/
│   └── services/              # 20 modular ERP business logic, transaction, diagnostic & seed services
├── firebase/
│   ├── collections.js         # Central Firestore collection name constants
│   ├── config.js              # Firebase Auth & Cloud Firestore initialization
│   ├── firestore.indexes.json # Firestore composite indexes
│   ├── firestore.rules        # Role-based Firestore Security Rules
│   └── realtime.js            # Shared Firestore onSnapshot subscription helper
├── firebase.json              # Hosting (dist/) & Firestore rules/indexes config
├── vite.config.js             # Vite build/dev config (root = frontend, build -> dist/)
├── eslint.config.js           # ESLint configuration
├── .env.example               # Template for Firebase Web App config (copy to .env.local)
└── package.json
```

---

## 1. Prerequisites

- **Node.js** (v18+ recommended)
- **Firebase CLI** (`npm install -g firebase-tools`) for deploying updates to `erp-training-dummy`

---

## 2. Configure, Build & Deploy

1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/dharmanayuvaraju/dfi-erp.git
   cd dfi-erp
   npm install
   ```

2. Create `.env.local` from `.env.example` and fill in your Firebase Cloud Web App keys from [Firebase Console → Project Settings](https://console.firebase.google.com/project/erp-training-dummy/settings/general):
   ```bash
   cp .env.example .env.local
   ```
   *(`.env.local` is git-ignored via `.gitignore` and must never be committed.)*

3. Lint, build, and deploy to Firebase Hosting & Firestore Rules:
   ```bash
   npm run lint
   npm run build
   firebase deploy --only hosting,firestore:rules --project erp-training-dummy
   ```

   *(On Windows PowerShell where `.ps1` script execution is restricted, use `npm.cmd` and `firebase.cmd`.)*

---

## 3. Training Users & Roles

Open **[https://erp-training-dummy.web.app](https://erp-training-dummy.web.app)** and click **Enter training demo** or select any role card on the sign-in page (self-registration is restricted to non-admin roles):

| Role | Display Name | Email | Department |
|---|---|---|---|
| `admin` | Aarav Mehta | `admin.erp.demo@gmail.com` | Administration & IT *(Full Access & Repairs)* |
| `purchase` | Priya Nair | `purchase.erp.demo@gmail.com` | Procurement |
| `stores` | Karthik Rao | `stores.erp.demo@gmail.com` | Warehouse & Inventory |
| `quality` | Divya Menon | `quality.erp.demo@gmail.com` | Quality Control (IQC) |
| `production` | Rohan Kulkarni | `production.erp.demo@gmail.com` | Manufacturing Shop Floor |
| `dispatch` | Sneha Verma | `dispatch.erp.demo@gmail.com` | Shipping & Logistics |
| `accounts` | Vikram Joshi | `accounts.erp.demo@gmail.com` | Finance & Costing *(Read-Only)* |

---

## 4. Firestore Collection Structure

All collection names are defined centrally in [`firebase/collections.js`](firebase/collections.js):

| Collection | Purpose | Mutability / Rules |
|---|---|---|
| `users` | User profiles, role, department, active flag | Role escalation blocked in [`firebase/firestore.rules`](firebase/firestore.rules) |
| `suppliers` | Fictional vendor master | Master data |
| `items` | Raw & FG SKUs (`CEL-001`, `CBL-001`, `PCB-001`, `CASE-001`, `FG-DFI-BP`) | Master data |
| `boms` | Bill of Materials (e.g., DFI Battery Pack recipe) | Master data |
| `purchaseOrders` | Sequential POs (`PO-0001`, ...) | Transactional |
| `grn` | Goods Receipt Notes (`GR-0001`, ...) — **no stock change** | Transactional |
| `iqc` | Incoming Quality Control records (`IQC-0001`, ...) — **no stock change** | Transactional |
| `rawStock` | Current raw stock balance by item, batch, and bin | Balance (never negative) |
| `rawLog` | Raw material inward/outward ledger | Append-only (admin repair/reset audited) |
| `productionOrders` | Work Orders (`WO-0001`, ...) | Transactional |
| `mr` / `mrItems` | Material Requests (`MR-0001`, ...) and request lines | Transactional |
| `fgStock` | Finished goods inventory & unique serial numbers | Balance (never negative) |
| `fgLog` | Finished goods inward/dispatch ledger | Append-only (admin repair/reset audited) |
| `salesDispatch` | Customer dispatch requests (`DSP-0001`, ...) | Transactional |
| `gdn` | Goods Dispatch Notes (`GD-0001`, ...) | Transactional |
| `rejections` | Rejected material (`REJ-0001`) & returns (`RET-0001`) | Transactional |
| `counters` | Atomic sequential counters (`PO`, `GR`, `IQC`, `REJ`, `RET`, `WO`, `MR`, `DSP`, `GD`, `FG_SERIAL`) | Collision-safe transactions |
| `auditLogs` | Authentication, business actions, `DATA_REPAIR`, `DEMO_DATA_RESET` | **Strictly immutable (`allow update, delete: if false;`)** |
| `meta` | Seed version tracking (`seedVersion`) | Admin-managed |

---

## 5. Module Workflow & Core Business Rules

```text
PO (Purchase) → GRN (Stores) → IQC (Quality) → Raw Inward (Stores)
                                                      ↓
GDN (Dispatch) ← FG Inward (Production) ← Issue (Stores) ← WO / MR (Production)
```

1. **GRN ≠ Stock:** Receiving material against a PO records pending inspection without adding available stock.
2. **IQC ≠ Stock:** Quality approves/rejects quantities; only accepted material becomes eligible for inward.
3. **Raw Inward = +Raw Stock** (creates `rawLog` `INWARD` row and updates linked GRN/IQC atomically).
4. **Material Issue = −Raw Stock** (max one open MR per Work Order; uses Firestore transactions + `rawLog` `ISSUE` row).
5. **FG Inward = +FG Stock** (requires `Completed` Work Order; allocates unique serial numbers & `fgLog` row).
6. **GDN Dispatch = −FG Stock** (removes exact dispatched serial numbers atomically & creates `fgLog` row).
7. **Returns** require approval before crediting stock.
8. **Ledgers & Audit Trail:** `auditLogs` is immutable for every role; admin repairs and demo resets write `DATA_REPAIR` and `DEMO_DATA_RESET` audit entries.

---

## 6. Resetting & Reconciling Demo Data

Sign in as **Admin** on [https://erp-training-dummy.web.app](https://erp-training-dummy.web.app) and open **Admin & Diagnostics** (or **Training Scenarios**):

1. Click **Reset Demo Data**, read the warning, and type `RESET` to confirm.
2. Before modifying Firestore, the app verifies the staged dataset with full diagnostics, clears all training documents & ledgers, writes clean opening `INWARD` (`OPENING-DEMO`) ledger entries, aligns all `counters` (including `FG_SERIAL`), and records a `DEMO_DATA_RESET` audit log.
3. Click **Run Diagnostics** anytime to verify reference integrity, supplier matching, serial counts, counters, and raw/FG ledger reconciliation.
