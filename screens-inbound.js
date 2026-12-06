/* ------------------------- Inbound materials check -------------------------
   Rommel 2026-10-19: every inbound material is checked by the Material Inbound In-charge — quantity,
   quality and that it is the right item — against the MRF from KEYSTONE AND against what the client
   said they would supply. The checker may run the cutting optimizer to see whether what arrived is
   enough, and sends a material concern to the office staff when it is not. The Job Order stays
   flagged until the concern is closed. The whole check prints as one form.
   Database: pmes_client_materials (+ _receive, _add), pmes_material_concerns (+ _raise, _resolve),
   pmes_mr_receive (condition wrong_item). pmes_jo_check refuses while a concern is open. */

const InboundData = {
  // Lines with their delivery history (locked) and what is still to come — pmes_client_mat_lines.
  async client(jobId) { const { data, error } = await sb.rpc('pmes_client_mat_lines', { p_job: jobId }); if (error) throw error; return data || []; },
  async concerns(jobId) { const { data, error } = await sb.from('pmes_material_concerns').select('*').eq('job_id', jobId).order('raised_at', { ascending: false }); if (error) throw error; return data || []; },
  async openConcernJobs() { const { data, error } = await sb.from('pmes_material_concerns').select('job_id').eq('status', 'open'); if (error) return {}; const m = {}; (data || []).forEach((r) => { m[r.job_id] = (m[r.job_id] || 0) + 1; }); return m; },
  async rpc(fn, args) { const { data, error } = await sb.rpc(fn, args); if (error) throw error; return data; },
};
function _inCanCheck() { return pmesAct('receive_materials', (State.me && State.me.role === 'materials') || pmesCan('supervisor')); }
function _inCanResolve() { return (State.me && State.me.role === 'staff') || pmesCan('supervisor'); }
function _inCanRaise() { return (State.me && ['materials', 'staff'].includes(State.me.role)) || pmesCan('supervisor'); }
const IN_COND = { ok: ['green', 'OK'], short: ['amber', 'Short'], damaged: ['red', 'Damaged'], wrong_item: ['red', 'Wrong item'] };
function inCondPill(c) { if (!c) return '<span class="badge gray">Not checked</span>'; const x = IN_COND[c] || ['gray', c]; return '<span class="badge ' + x[0] + '">' + x[1] + '</span>'; }

/* ---- client-supplied materials ---- */
// A line's earlier deliveries — locked, kept for tracking (Rommel 2026-12-06). kind: 'client' | 'mr'.
// A supervisor (and up) can void a wrong entry with a reason; it stays visible, struck through.
function cmHistoryHtml(l, kind) {
  const ds = l.deliveries || [];
  if (!ds.length) return '';
  const canVoid = pmesCan('supervisor');
  const qa = (d) => d.voided_at ? '' : d.qa_result ? (d.qa_result === 'damaged' ? '<span class="badge red">QA: ' + (d.qa_damaged_qty || 0) + ' with quality problem</span>' : '<span class="badge green">QA passed</span>') : '';
  return `<table class="cm-hist"><tbody>${ds.map((d) => `<tr class="${d.voided_at ? 'cm-void' : ''}">
      <td class="cm-hist-n">${d.voided_at ? '✕' : '🔒'} Delivery ${d.delivery_no}</td><td>${fmtDate(d.checked_at)}</td>
      <td><b>${d.qty}</b> ${escapeHtml(l.unit || '')}${d.remaining_before != null ? ' <span class="small">of ' + d.remaining_before + ' expected</span>' : ''}</td>
      <td>${d.voided_at ? '<span class="badge gray">Voided</span>' : inCondPill(d.condition) + ' ' + qa(d)}</td>
      <td class="small">${d.voided_at ? '<b>Voided by ' + escapeHtml(d.voided_by || '') + ', ' + fmtDate(d.voided_at) + ':</b> ' + escapeHtml(d.void_reason || '') + '<br>' : ''}${escapeHtml(d.note || '')}${d.qa_note ? ' · QA: ' + escapeHtml(d.qa_note) : ''}</td>
      <td class="small" style="white-space:nowrap;">${escapeHtml(d.checked_by || '')}${d.photo ? ` <button class="btn outline sm" onclick="viewReceiptPhoto('${encodeURIComponent(d.photo)}')">Photo</button>` : ''}${canVoid && !d.voided_at ? ` <button class="btn outline sm" onclick="receivingVoid('${kind}','${d.id}',${d.delivery_no})">Void…</button>` : ''}</td></tr>`).join('')}
    ${l.qa_result ? `<tr><td colspan="6" class="small">Latest QA on this line: ${l.qa_result === 'damaged' ? 'quality problem — ' + escapeHtml(l.qa_note || '') : 'passed'}</td></tr>` : ''}
  </tbody></table>`;
}
async function receivingVoid(kind, id, no) {
  const reason = prompt('Void delivery ' + no + '? It stays in the history, marked voided, and is left out of the totals.\n\nReason (required):');
  if (reason === null) return;
  if (!reason.trim()) return toast('A reason is required to void a delivery.', 'error');
  try { await InboundData.rpc('pmes_receiving_void', { p_kind: kind, p_delivery: id, p_reason: reason.trim() }); toast('Delivery ' + no + ' voided.', 'success'); render(); }
  catch (e) { toast(e.message, 'error'); }
}
function cmLineDone(l) { return l.remaining != null && Number(l.remaining) <= 0; }

function renderClientMatBlock(jobId, lines) {
  const can = _inCanCheck();
  const head = `<div class="flex-between" style="gap:8px;flex-wrap:wrap;"><strong>Client-supplied materials</strong>
    ${can ? `<button class="btn outline sm" onclick="clientMatAdd('${jobId}')">+ Item arrived that is not listed</button>` : ''}</div>
    <p class="small" style="margin-top:4px;">What the client said they will bring (from the quotation). Each check is saved as a delivery and locked; anything short, wrong or with a quality problem stays open for the next delivery.</p>`;
  if (!lines.length) return `<div class="mr-block">${head}<p class="small">None listed on the quotation.</p></div>`;
  const title = (l) => '<strong>' + escapeHtml(l.item) + '</strong>' + (l.source === 'added' ? ' <span class="small">(added on arrival)</span>' : '')
    + (l.details_missing && !(l.deliveries || []).length ? ' <span class="badge amber">Details missing — write what arrived in the note</span>' : '');
  const doneRow = (l) => `<div class="flex-between" style="gap:8px;flex-wrap:wrap;"><div class="mr-item">${title(l)}</div>
      <span class="badge green">✓ Complete — ${(Number(l.accepted) || 0) - (Number(l.damaged) || 0)} of ${l.qty_expected ?? '—'} ${escapeHtml(l.unit || '')} good</span></div>`;
  const anyOpen = lines.some((l) => !cmLineDone(l));
  return `<div class="mr-block">${head}
    ${lines.map((l) => {
      const ds = l.deliveries || [], next = ds.length + 1;
      const body = cmLineDone(l) || !can ? (cmLineDone(l) ? doneRow(l) : `<div class="mr-item">${title(l)}</div><div class="small">${ds.length ? 'Still to come: ' + (l.remaining ?? '—') + ' ' + escapeHtml(l.unit || '') : 'Not checked yet'}</div>`)
        : (ds.length ? `<div class="small cm-next">Delivery ${next} — still to come</div>` : '')
          + mrLineRow(title(l), l.remaining != null ? l.remaining : l.qty_expected, ds.length ? l.qty_expected : null, l.unit, null, null, '', null);
      return `<div class="mr-line cm-line" data-job="${jobId}" data-line="${l.id}" data-expected="${l.remaining ?? l.qty_expected ?? ''}">${body}${cmHistoryHtml(l, 'client')}</div>`;
    }).join('')}
    ${can && anyOpen ? `<div style="display:flex;justify-content:flex-end;margin-top:10px;"><button class="btn primary sm" onclick="clientMatSubmit('${jobId}')">Confirm this delivery</button></div>` : ''}</div>`;
}
async function clientMatSubmit(jobId) {
  const rows = [...document.querySelectorAll('.cm-line[data-job="' + jobId + '"]')], lines = [];
  for (const row of rows) {
    const qEl = row.querySelector('.mrQty'); if (!qEl || (qEl.value === '' && !row.dataset.cond)) continue;   // done, or nothing entered — skip
    const qty = qEl.value === '' ? 0 : Number(qEl.value);
    const cond = row.dataset.cond || '';
    const item = row.querySelector('strong').textContent;
    if (!cond) return toast('Enter how many arrived for ' + item + '.', 'error');
    let note = row.querySelector('.mrNote').value.trim();
    if (cond === 'short' && !note) note = 'Short — ' + qty + ' of ' + row.dataset.expected + ' arrived';   // the number says it; no typing needed
    if (cond !== 'ok' && !note) return toast('Add a note for ' + item + '.', 'error');
    const line = { id: row.dataset.line, qty, condition: cond, note: note || null };
    if (['damaged', 'wrong_item'].includes(cond)) {
      const f = row.querySelector('.mrPhoto').files[0];
      if (f) {
        const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
        const path = 'client/' + jobId + '/' + row.dataset.line + '/' + Date.now() + '.' + ext;
        const { error } = await sb.storage.from('pmes-receipts').upload(path, f, { contentType: f.type || 'image/jpeg', upsert: false });
        if (error) return toast('Photo upload failed for ' + item + ': ' + error.message, 'error');
        line.photo = path;
      } else if (!row.querySelector('.mrPhotoWrap button')) return toast('Take a photo of ' + item + '.', 'error');
    }
    lines.push(line);
  }
  if (!lines.length) return toast('Enter what arrived for at least one item.', 'error');
  if (!confirm('Save this delivery? Once saved it is locked and kept on record; anything missing stays open for the next delivery.')) return;
  try { await InboundData.rpc('pmes_client_mat_receive', { p_job: jobId, p_lines: lines }); toast('Delivery saved.', 'success'); render(); }
  catch (e) { toast(e.message, 'error'); }
}

/* ---- material concerns ---- */
const CONCERN_KIND = { not_enough: 'Not enough material', damaged: 'Damaged material', wrong_item: 'Wrong item received', short: 'Short delivery', client_supplied: 'Client-supplied problem', other: 'Other' };
function renderConcernBlock(jobId, concerns) {
  const open = concerns.filter((c) => c.status === 'open'), closed = concerns.filter((c) => c.status !== 'open');
  if (!concerns.length) return `<div class="card" style="padding:10px 14px;"><div class="flex-between" style="gap:8px;flex-wrap:wrap;"><span class="small"><strong>Material concerns:</strong> none.</span>${_inCanRaise() ? `<button class="btn outline sm" onclick="concernRaise('${jobId}')">Report a material concern…</button>` : ''}</div></div>`;
  const card = (c) => `<div style="border:1px solid ${c.status === 'open' ? 'var(--red,#c0271d)' : 'var(--border)'};border-radius:10px;padding:10px;margin-top:8px;">
    <div class="flex-between"><strong>${escapeHtml(CONCERN_KIND[c.kind] || c.kind)}</strong>${c.status === 'open' ? '<span class="badge red">Open</span>' : '<span class="badge green">Resolved</span>'}</div>
    <div style="margin-top:4px;">${escapeHtml(c.finding)}</div>
    ${c.analysis && c.analysis.groups ? '<div class="small" style="margin-top:4px;">Optimizer: ' + c.analysis.groups.map((g) => escapeHtml(g.label) + ' — ' + g.pieces + ' pieces, ' + g.realUsed + ' boards used' + (g.extraNeeded ? ', <strong>' + g.extraNeeded + ' more needed</strong>' : ', enough')).join(' · ') + '</div>' : ''}
    <div class="small" style="margin-top:4px;">Raised by ${escapeHtml(c.raised_by_name || c.raised_by || '')}, ${fmtDate(c.raised_at)}${c.resolved_at ? ' · Resolved by ' + escapeHtml(c.resolved_by) + ', ' + fmtDate(c.resolved_at) + ': ' + escapeHtml(c.resolution || '') : ''}</div>
    ${c.status === 'open' && _inCanResolve() ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
      <button class="btn primary sm" onclick="goToBoards('${jobId}','bdOptimize')">Re-run optimizer / request extra</button>
      <button class="btn outline sm" onclick="concernResolve('${c.id}')">Close — say how it was resolved</button></div>` : ''}</div>`;
  return `<div class="card" id="inConcerns"><div class="flex-between"><h2 class="mb-0">Material concerns</h2>
      ${_inCanRaise() ? `<button class="btn outline sm" onclick="concernRaise('${jobId}')">Report a material concern…</button>` : ''}</div>
    <p class="small" style="margin-top:6px;">The materials checker reports what is not right; office staff re-run the optimizer and request extra if needed. The Job Order cannot be checked while a concern is open.</p>
    ${open.length ? open.map(card).join('') : '<p class="small">No open concern.</p>'}
    ${closed.length ? `<details style="margin-top:8px;"><summary class="small">${closed.length} resolved</summary>${closed.map(card).join('')}</details>` : ''}</div>`;
}
async function concernRaise(jobId, analysis, kind) {
  const k = kind || (prompt('What kind of concern?\n1 Not enough material\n2 Damaged material\n3 Wrong item received\n4 Short delivery\n5 Client-supplied problem\n6 Other', '1') || '').trim();
  const map = { 1: 'not_enough', 2: 'damaged', 3: 'wrong_item', 4: 'short', 5: 'client_supplied', 6: 'other' };
  const kk = map[k] || (CONCERN_KIND[k] ? k : null); if (!kk) return;
  const def = analysis && analysis.finding ? analysis.finding : analysis && analysis.groups ? analysis.groups.filter((g) => g.extraNeeded).map((g) => g.label + ': ' + g.extraNeeded + ' more board(s) needed').join('; ') : '';
  const finding = (prompt('Describe what you found (it goes to the office staff):', def) || '').trim(); if (!finding) return;
  try { await InboundData.rpc('pmes_concern_raise', { p_job: jobId, p_kind: kk, p_finding: finding, p_analysis: analysis || null }); toast('Concern sent to the office staff. The Job Order is flagged.', 'success'); render(); }
  catch (e) { toast(e.message, 'error'); }
}
function concernFromRun(jobId) {
  const run = BoardsState.lastRun; if (!run || run.jobId !== jobId) return toast('Run the optimizer first.', 'error');
  const analysis = { at: run.at, groups: run.groups.map((g) => ({ label: g.label, pieces: g.pieces, realUsed: g.realUsed, extraNeeded: g.extraNeeded, rejected: (g.rejected || []).length })) };
  const short = analysis.groups.some((g) => g.extraNeeded);
  concernRaise(jobId, analysis, short ? 'not_enough' : null);
}
async function concernResolve(id) {
  const r = (prompt('How was it resolved? (e.g. extra boards requested, enough after re-running the optimizer, client will bring the rest on …)') || '').trim(); if (!r) return;
  try { await InboundData.rpc('pmes_concern_resolve', { p_id: id, p_resolution: r }); toast('Concern closed.', 'success'); render(); }
  catch (e) { toast(e.message, 'error'); }
}

/* ---- the whole inbound check as one card + printable form ---- */
async function renderInboundCards(job, el, part) {
  let cm = [], cc = [], acks = [], prs = [];
  try { [cm, cc, acks, prs] = await Promise.all([InboundData.client(job.id), InboundData.concerns(job.id), AckData.list(job.id).catch(() => []), AckData.purchases(job.id).catch(() => [])]); }
  catch (e) { el.innerHTML = `<div class="card"><p class="small">Could not load the inbound check: ${escapeHtml(e.message)}</p></div>`; return; }
  const recv = `<div class="card">${renderClientMatBlock(job.id, cm)}${renderAckBlock(job.id, cm, acks)}
    <div style="margin-top:10px;"><button class="btn outline sm" onclick="printInboundForm('${job.id}')">🖨 Print receiving &amp; inspection form</button></div></div>` + renderPurchaseRefBlock(prs);
  el.innerHTML = part === 'receive' ? recv : part === 'concerns' ? renderConcernBlock(job.id, cc) : renderConcernBlock(job.id, cc) + recv;
}
async function printInboundForm(jobId) {
  const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print.', 'error');
  w.document.write('<p style="font-family:sans-serif">Preparing…</p>');
  try {
    const [job, mrs, cm, cc, boards] = await Promise.all([Data.getJob(jobId), Data.listJobMRs(jobId), InboundData.client(jobId), InboundData.concerns(jobId),
      (typeof BoardsData !== 'undefined' ? BoardsData.boards(jobId) : Promise.resolve([])).catch(() => [])]);
    const e = escapeHtml, cond = (c) => c ? (IN_COND[c] || ['', c])[1] : '';
    const row = (cells) => '<tr>' + cells.map((x) => '<td>' + x + '</td>').join('') + '</tr>';
    const mrHtml = (mrs || []).map((m) => `<h3>MRF ${e(m.mr_no || '')} — ${m.stream === 'purchase' ? 'purchase' : 'warehouse'} (${e(String(m.status).replace(/_/g, ' '))})</h3>
      <table><thead><tr><th>#</th><th>Item</th><th>Unit</th><th>Requested</th><th>Processed</th><th>Received</th><th>Condition</th><th>Note</th><th>Checked by</th></tr></thead><tbody>
      ${(m.lines || []).map((l, i) => row([i + 1, '<b>' + e(l.item) + '</b>' + (l.area ? '<br><small>' + e(l.area) + '</small>' : ''), e(l.unit || ''), l.qty, l.issued, l.received, cond(l.condition), e(l.note || ''), e(l.checked_by || '')])).join('')}</tbody></table>`).join('') || '<p>No MRF.</p>';
    const cmHtml = cm.length ? `<table><thead><tr><th>#</th><th>Item</th><th>Expected</th><th>Received</th><th>Condition</th><th>Note</th><th>Checked by</th></tr></thead><tbody>
      ${cm.map((l) => row([l.line_no, '<b>' + e(l.item) + '</b>' + (l.source === 'added' ? ' <small>(added on arrival)</small>' : ''), (l.qty_expected ?? '') + ' ' + e(l.unit || ''), l.condition ? l.qty_received : '', cond(l.condition), e(l.note || ''), e(l.checked_by || '')])).join('')}</tbody></table>` : '<p>None listed.</p>';
    const bdHtml = boards.length ? `<table><thead><tr><th>Board group</th><th>No.</th><th>Status</th><th>Defects</th><th>Inspected by</th></tr></thead><tbody>
      ${boards.map((b) => row([e(b.group_key || ''), b.board_no, e(b.status), e((b.defects || []).map((d) => d.defect_type).join(', ')), e(b.inspected_by || '')])).join('')}</tbody></table>` : '<p>No board inspection recorded.</p>';
    const ccHtml = cc.length ? cc.map((c) => `<p><b>${e(CONCERN_KIND[c.kind] || c.kind)}</b> — ${e(c.finding)} <small>(${e(c.raised_by_name || '')}, ${e(fmtDate(c.raised_at))}; ${c.status === 'open' ? 'OPEN' : 'resolved: ' + e(c.resolution || '')})</small></p>`).join('') : '<p>None.</p>';
    w.document.open();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Inbound inspection ${e(job.job_code)}</title>
      <style>body{font-family:Arial,sans-serif;font-size:11px;color:#000;margin:18px}h1{font-size:16px;margin:0}h2{font-size:13px;margin:14px 0 4px;border-bottom:1px solid #000}h3{font-size:12px;margin:8px 0 4px}
      table{width:100%;border-collapse:collapse}th,td{border:1px solid #444;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eee}
      .sig{display:flex;gap:30px;margin-top:30px}.sig div{flex:1;border-top:1px solid #000;padding-top:3px;text-align:center}@media print{button{display:none}}</style></head><body>
      <button onclick="print()">Print</button>
      <h1>Inbound materials inspection</h1>
      <p><b>Job</b> ${e(job.job_code)} &nbsp; <b>Quotation</b> ${e(job.quotation_serial || '')} &nbsp; <b>Plant</b> ${e(job.destination_company || '')} &nbsp; <b>Printed</b> ${e(new Date().toLocaleString('en-PH'))}</p>
      <h2>1. Materials from KEYSTONE (MRF)</h2>${mrHtml}
      <h2>2. Client-supplied materials</h2>${cmHtml}
      <h2>3. Boards inspected</h2>${bdHtml}
      <h2>4. Material concerns</h2>${ccHtml}
      <div class="sig"><div>Checked by (Material Inbound In-charge)</div><div>Reviewed by (Production staff)</div><div>Noted by (Supervisor)</div></div>
      </body></html>`);
    w.document.close();
  } catch (err) { w.document.body.innerHTML = '<p>Could not prepare the form: ' + escapeHtml(err.message) + '</p>'; }
}

/* ---- Acknowledgement Receipt (FO-ADMN-07) + purchase requests for reference (Rommel, 2026-12-05) ----
   The receipt lists the client-supplied materials checked in (from the quotation's client-supplied list).
   The material receiver or PPIC has the client sign on screen, or prints it for a paper signature.
   Each signing is its own receipt (a client may deliver in several trips). Control numbers are temporary
   (AR-TMP-…) until the paper booklet's series is confirmed. Database: pmes_ack_receipts, pmes_ack_sign.
   Purchase requests: pmes_job_purchases — the PRFs raised for this job, so production knows what to
   withdraw from the Tool Room once it has arrived. No prices. */
const AckData = {
  async list(jobId) { const { data, error } = await sb.from('pmes_ack_receipts').select('*').eq('job_id', jobId).order('signed_at', { ascending: false }); if (error) throw error; return data || []; },
  async purchases(jobId) { const { data, error } = await sb.rpc('pmes_job_purchases', { p_job: jobId }); if (error) throw error; return data || []; },
};
function _ackCanSign() { return !!State.me && (['materials', 'staff'].includes(State.me.role) || pmesCan('supervisor')); }
function renderAckBlock(jobId, cm, acks) {
  const checked = (cm || []).filter((l) => l.condition).length;
  const btn = _ackCanSign() && checked
    ? `<button class="btn primary sm" onclick="ackSignOpen('${jobId}')">✍ Client signs on screen</button> <button class="btn outline sm" onclick="ackPaper('${jobId}')">🖨 Print for paper signature</button>`
    : (!checked && (cm || []).length ? '<span class="small">Check the client materials above first.</span>' : '');
  return `<div class="mr-block" style="margin-top:12px;"><div class="flex-between" style="gap:8px;flex-wrap:wrap;"><strong>Client Material Receiving Slip (Acknowledgement Receipt)</strong><span>${btn}</span></div>
    <p class="small" style="margin-top:4px;">The client signs for the materials they brought, as checked above — on screen, or on the printed slip. A later delivery gets its own slip (-2, -3).</p>
    ${acks.length ? `<table class="comp-table"><thead><tr><th>Control no.</th><th>Signed by (client)</th><th>Received by</th><th>When</th><th></th></tr></thead><tbody>
      ${acks.map((a) => `<tr><td><strong>${escapeHtml(a.control_no)}</strong></td><td>${a.signature_path ? escapeHtml(a.signed_name || '') : '<span class="small">paper signature</span>'}</td><td>${escapeHtml(a.received_by || '')}</td><td>${escapeHtml(fmtDate(a.signed_at))}</td>
        <td><button class="btn outline sm" onclick="ackPrint('${a.id}','${jobId}')">🖨 Print</button></td></tr>`).join('')}</tbody></table>` : '<p class="small">No receipt yet.</p>'}</div>`;
}
function renderPurchaseRefBlock(prs) {
  if (!prs || !prs.length) return '';
  const ST = { pending_manager: 'Waiting for approval', pending_hpo: 'Waiting for approval', approved: 'Approved — to order', ordered: 'Ordered — waiting for goods', closed: 'All arrived at the Tool Room' };
  return `<div class="card"><strong>Purchase requests for this job</strong>
    <p class="small" style="margin-top:4px;">Bought for this job by the Tool Room. Withdraw from the Tool Room what has arrived.</p>
    ${prs.map((p) => `<div class="mr-block" style="margin-top:8px;"><div class="flex-between"><strong>${escapeHtml(p.pr_no || '')}</strong><span class="badge ${p.status === 'closed' ? 'green' : 'amber'}">${escapeHtml(ST[p.status] || p.status)}</span></div>
      ${p.odoo_po ? `<div class="small">Odoo PO ${escapeHtml(p.odoo_po)}</div>` : ''}
      <table class="comp-table"><thead><tr><th>Item</th><th>Qty</th><th>Arrived</th></tr></thead><tbody>
        ${(p.lines || []).map((l) => `<tr><td>${escapeHtml(l.item)}</td><td>${l.qty} ${escapeHtml(l.unit || '')}</td><td>${l.received || 0}</td></tr>`).join('')}</tbody></table></div>`).join('')}</div>`;
}
function ackSignOpen(jobId) {
  document.getElementById('ackOv')?.remove();
  const ov = document.createElement('div'); ov.id = 'ackOv';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px';
  ov.innerHTML = `<div style="background:#fff;color:#000;border-radius:12px;padding:16px;width:min(560px,100%);max-height:95vh;overflow:auto">
    <h3 style="margin:0 0 6px">Client signature — Client Material Receiving Slip</h3>
    <p class="small" style="margin:0 0 10px">Ask the client's representative to check the list, then sign below.</p>
    <label class="small">Name of the person signing<input id="ackName" type="text" style="width:100%;margin-top:4px" placeholder="Full name"></label>
    <canvas id="ackPad" width="520" height="200" style="width:100%;height:200px;border:1px solid #999;border-radius:8px;margin-top:10px;touch-action:none;background:#fff"></canvas>
    <div style="display:flex;gap:8px;justify-content:space-between;margin-top:10px;flex-wrap:wrap">
      <button class="btn outline sm" onclick="ackPadClear()">Clear</button>
      <span><button class="btn outline sm" onclick="document.getElementById('ackOv').remove()">Cancel</button>
      <button class="btn primary sm" id="ackSave" onclick="ackSignSave('${jobId}')">Save receipt</button></span></div></div>`;
  document.body.appendChild(ov);
  const c = document.getElementById('ackPad'), g = c.getContext('2d'); let down = false; c._inked = false;
  g.lineWidth = 2.4; g.lineCap = 'round'; g.strokeStyle = '#000';
  const pt = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.onpointerdown = (e) => { down = true; c.setPointerCapture(e.pointerId); const [x, y] = pt(e); g.beginPath(); g.moveTo(x, y); };
  c.onpointermove = (e) => { if (!down) return; const [x, y] = pt(e); g.lineTo(x, y); g.stroke(); c._inked = true; };
  c.onpointerup = () => { down = false; };
}
function ackPadClear() { const c = document.getElementById('ackPad'); c.getContext('2d').clearRect(0, 0, c.width, c.height); c._inked = false; }
async function ackSignSave(jobId) {
  const name = document.getElementById('ackName').value.trim(), c = document.getElementById('ackPad');
  if (!name) return toast('Type the name of the person signing.', 'error');
  if (!c._inked) return toast('The client has not signed yet.', 'error');
  const b = document.getElementById('ackSave'); b.disabled = true;
  try {
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
    const path = 'ack/' + jobId + '/' + Date.now() + '.png';
    const up = await sb.storage.from('pmes-receipts').upload(path, blob, { contentType: 'image/png', upsert: false });
    if (up.error) throw up.error;
    const { data, error } = await sb.rpc('pmes_ack_sign', { p_job: jobId, p_signed_name: name, p_signature_path: path });
    if (error) throw error;
    document.getElementById('ackOv').remove(); toast('Receiving slip ' + data.control_no + ' saved.', 'success'); render();
  } catch (e) { b.disabled = false; toast(e.message, 'error'); }
}
async function ackPaper(jobId) {
  if (!confirm('Record this delivery and print the slip for the client to sign on paper?')) return;
  try { const { data, error } = await sb.rpc('pmes_ack_sign', { p_job: jobId, p_signed_name: null, p_signature_path: null }); if (error) throw error;
    toast('Receiving slip ' + data.control_no + ' recorded.', 'success');
    const list = await AckData.list(jobId); const a = list.find((x) => x.control_no === data.control_no); if (a) ackPrint(a.id, jobId); render();
  } catch (e) { toast(e.message, 'error'); }
}
/* The ONE client-material form (merged 2026-12-05): Client Material Receiving Slip, laid out as the
   Acknowledgement Receipt FO-ADMN-07. Used before receipt (blank quantities, for the delivery) and after
   (what was received, with the client's signature when signed on screen). */
function ackFormHtml(o) {
  const e = escapeHtml, logo = new URL('icons/labels/co-mssi.png', location.href).href, lines = o.lines || [];
  const rows = lines.map((l) => {
    const got = l.received != null && l.condition ? l.received : '';
    const extra = l.condition && l.condition !== 'ok' ? String(l.condition).replace('_', ' ') + (l.note ? ': ' + l.note : '') : '';
    return `<tr><td class="c">${e(l.expected != null ? String(l.expected) : '')}</td><td class="c"><b>${e(String(got))}</b></td><td class="c">${e(l.unit || '')}</td><td></td><td></td><td>${e(l.item)}${extra ? ' <i>(' + e(extra) + ')</i>' : ''}</td></tr>`;
  }).join('');
  const blanks = Array.from({ length: Math.max(3, 12 - lines.length) }, () => '<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td></tr>').join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(o.no || 'Client Material Receiving Slip')}</title>
    <style>body{font:12px Arial,sans-serif;color:#000;margin:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:5px 7px}.c{text-align:center}
    h1{font-size:18px;margin:0;text-align:center}.sub{text-align:center;font-size:13px;margin-top:2px}.no{border:none}.ln{border:none;border-bottom:1px solid #000}
    .sig td{border:none;padding-top:24px;vertical-align:top}.sig .l{border-top:1px solid #000;padding-top:3px;margin-top:4px}@media print{button{display:none}body{margin:10mm}}</style></head><body>
    <table><tr><td style="width:120px;text-align:center"><img src="${logo}" onerror="this.remove()" style="height:46px"></td>
      <td><h1>CLIENT MATERIAL RECEIVING SLIP</h1><div class="sub">(Acknowledgement Receipt)</div></td>
      <td style="width:220px;font-size:11px">Form Code: FO-ADMN-07<br>Version No: 1.0<br>Effective Date: 10/16/2025</td></tr></table>
    <p style="text-align:center;font-weight:bold;margin:10px 0">88 Jenny's Avenue, Maybunga Pasig City</p>
    <table><tr><td class="no"><b>CLIENT:</b></td><td class="ln">${e(o.client || '')}${o.project ? ' — ' + e(o.project) : ''}</td><td class="no" style="text-align:right"><b>CONTROL NO:</b></td><td class="ln" style="font-size:16px"><b>${e(o.no || '')}</b></td></tr>
      <tr><td class="no"><b>DATE:</b></td><td class="ln">${e(o.date || '')}</td><td class="no" style="text-align:right"><b>JOB / QT:</b></td><td class="ln">${e(o.jobCode || '')} &middot; ${e(o.serial || '')}</td></tr></table>
    <table style="margin-top:10px"><thead><tr><th style="width:80px">REQUIRED</th><th style="width:80px">RECEIVED</th><th style="width:70px">UNIT</th><th style="width:70px">WIDTH</th><th style="width:70px">LENGTH</th><th>PARTICULARS</th></tr></thead><tbody>${rows}${blanks}</tbody></table>
    <table class="sig"><tr><td style="width:45%"><b>RECEIVED FROM:</b><div style="height:60px">${o.sig ? `<img src="${o.sig}" style="height:60px">` : ''}</div><div class="l">${e(o.signedName || '')}&nbsp;</div></td><td></td>
      <td style="width:40%"><b>RECEIVED BY:</b><div style="height:60px"></div><div class="l">${e(o.receivedBy || '')}&nbsp;</div></td></tr></table>
    <p style="margin-top:16px"><button onclick="print()">Print</button></p></body></html>`;
}
async function ackPrint(ackId, jobId) {
  const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print.', 'error');
  try {
    const [list, job] = await Promise.all([AckData.list(jobId), Data.getJob(jobId)]);
    const a = list.find((x) => x.id === ackId); if (!a) throw new Error('Receipt not found');
    let sig = '';
    if (a.signature_path) { const s = await sb.storage.from('pmes-receipts').createSignedUrl(a.signature_path, 600); if (!s.error) sig = s.data.signedUrl; }
    w.document.open();
    w.document.write(ackFormHtml({ no: a.control_no, client: a.client_name, date: new Date(a.signed_at).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }),
      jobCode: job.job_code, serial: job.quotation_serial, lines: a.lines, sig, signedName: a.signed_name, receivedBy: a.received_by }));
    w.document.close();
  } catch (err) { w.document.body.innerHTML = '<p>Could not prepare the slip: ' + escapeHtml(err.message) + '</p>'; }
}
