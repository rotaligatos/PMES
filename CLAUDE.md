# ModCraft PMES — notes for Claude

Production Manufacturing Execution System for MSSI / WCLI / CWLI (modular furniture). Single-file-style
HTML/JS/CSS PWA on Supabase project `nkpekroogqsmfilypowd` (shared with ModCraft and the Admin app).
Full context: `PRODUCTION_CONTEXT.md` and `PMES_Responsibility_Workspaces.md` in the claude.ai project
"Modcraft Product Manufacturing Execution System (PMES)".

## How PMES is organised (Rommel, 2026-11-30 / 12-03)
- **Per responsibility, one process at a time in flow order:** Receiving → QA inspection → Review & plan →
  Production → QA & release. Each person opens their own workspace (home screen); other processes are hidden
  (only the job's 5-step strip / "Waiting on…" line stays visible to everyone).
- Receiving workspace: `screens-receiving.js` (role `materials` → tab and home `receiving`; supervisors and up
  via More). Per JO, three groups: **Supplied by the client → Purchased / outsourced → Stock transfer (STS)**.
- Person access only adds to the role; piece marking granted per stage (`pmes_users.stations`).
- Manila first; CWLI (Cebu, own joinery) gets its own flow later — `pmes_production_jobs.plant`.

## Data PMES takes from the ModCraft / Admin side (repo `rotaligatos/modcraft-app`)
Changes made there can break Receiving — check the database before building, not only this repo.
- `adm_material_requests` / `adm_mr_lines`: stream (warehouse / purchase), status (incl. `awaiting_so`),
  `qty_issued` (= **Expected** on Receiving), item / colour / thickness / unit / category, and the Stock Transfer
  Slip refs `transfer_flow`, `order_form_no`, `so_number`, `sts_no` (shown as-is; `STS-TMP-…` is a placeholder),
  `si_number`, `ticket_ref`. Admin functions: `adm_transfer_flow`, `adm_xfer_set_so`, `adm_xfer_transferred`.
- Client-supplied: `quotation_states.state.clientSupplyMat` / `clientSupplyMatList` → `pmes_client_materials`
  (`pmes_client_materials_seed`; blank lines kept with `details_missing`).
- Read through `pmes_job_mrs(job)` and `pmes_materials_inbox(company)` (security definer); receiving writes go
  through `pmes_mr_receive` (onto the MRF line — the single receiving record) and `pmes_client_mat_receive`.

## Working rules
- Delivery: push to `main` (Rommel's workflow). Before pushing, `git fetch` and rebase — Rommel and other
  sessions also push to `main`.
- Migrations: test inside a rolled-back transaction first; additive changes; keep each function's existing
  `security definer` / `search_path` / volatility when replacing it.
- Test jobs (`QT-X…` quotations) are hidden from non-admins. Admins can **Test as** a `…@pmes-test.local`
  account (View as that can act). Demo jobs for Receiving: `pmes_demo_receiving_reset()` (admin) or the
  "↺ Reset demo jobs" button on the Receiving screen.
- No barcode scanner on the floor yet: paper process JOs, encoded by office staff.
- Deferred (flag, don't build): Cabinet Vision live API, Odoo sync, full PPIC, schedule extension approvals,
  consumables tracking. Production routes always come from ModCraft's service spec.
