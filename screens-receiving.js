/* --------------------------- Screen: Receiving ---------------------------
   Rommel 2026-11-30 / 12-03: PMES per responsibility. The material receiving person opens THIS
   screen, not the Jobs list: only his numbers, one list across jobs, and per job the three material
   streams — Internal (WCLI / warehouse MRF), Outsourced (purchase MRF, bought by MSSI or WCLI) and
   Client-supplied (from the ModCraft quotation, with its Client Material Receiving Slip).
   Nothing from later steps (QA results, JO review, schedule, pieces, packing) is shown here.
   Receiving itself reuses the existing forms and rules: renderMRBlocks → pmes_mr_receive (writes
   onto the MRF line in Admin — the one receiving record), renderClientMatBlock → pmes_client_mat_receive,
   concernRaise → pmes_material_concerns. Data: pmes_materials_inbox (one call). */

const RCV_OPEN = ['partially_issued', 'issued', 'partially_received'];

async function renderReceiving(main) {
  let co = null, showAll = false;
  try { co = localStorage.getItem('pmes_dash_co'); showAll = localStorage.getItem('pmes_rcv_all') === '1'; } catch (e) {}
  if (co === null && typeof _dashCoKey === 'function') co = _dashCoKey(State.me && State.me.company);
  main.innerHTML = `
    <div class="flex-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
      <p class="page-sub" style="margin:0;">Check every delivery against the MRF or the client list — right item, right quantity, good condition. QA inspects quality after you.</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <input type="search" id="rcvQ" placeholder="🔍 Search JO, QT, client, project, MRF…" value="${escapeHtml(State.rcvQ || '')}" style="width:280px;max-width:100%;height:38px;min-height:38px;">
        <label class="small" style="display:flex;gap:6px;align-items:center;"><input type="checkbox" id="rcvAll" ${showAll ? 'checked' : ''}> Show finished jobs too</label>
        ${State.realMe && State.realMe.role === 'admin' ? '<button class="btn outline sm" onclick="rcvDemoReset()" title="Recreate the two demo jobs (DEMO-RCV-01, DEMO-RCV-02) to try Receiving again">↺ Reset demo jobs</button>' : ''}
        <select id="rcvCo" style="width:auto;min-width:140px;"><option value="">All companies</option><option value="MSSI">MSSI</option><option value="WCLI">WCLI</option><option value="CWLI">CWLI</option></select>
      </div>
    </div>
    <div id="rcvHpl"></div>
    <div id="rcvBody"><div class="empty"><p>Loading…</p></div></div>`;
  const sel = document.getElementById('rcvCo'), chk = document.getElementById('rcvAll');
  sel.value = co || '';
  sel.onchange = () => { try { localStorage.setItem('pmes_dash_co', sel.value); } catch (e) {} drawReceiving(); };
  chk.onchange = () => { try { localStorage.setItem('pmes_rcv_all', chk.checked ? '1' : '0'); } catch (e) {} drawReceiving(); };
  const qEl = document.getElementById('rcvQ');
  qEl.oninput = () => { State.rcvQ = qEl.value; if (!State.rcvJobId) rcvRenderList(); };
  drawReceivingGranted();
  await drawReceiving();
}

// Per job: what is open in each stream.
function _rcvJob(j) {
  const mrs = j.mrs || [], cm = j.client_materials || [];
  const internal = mrs.filter((m) => m.stream !== 'purchase'), outsourced = mrs.filter((m) => m.stream === 'purchase');
  const open = (list) => list.filter((m) => RCV_OPEN.includes(m.status)).length;
  const waiting = (list) => list.filter((m) => m.status === 'authorized').length;
  const clientOpen = cm.filter((l) => !l.condition).length;
  const missing = cm.filter((l) => l.details_missing && !l.condition).length;
  return { mrs, cm, internal, outsourced, clientOpen, missing,
    openN: open(mrs) + clientOpen, waitN: waiting(mrs),
    intOpen: open(internal), outOpen: open(outsourced), intWait: waiting(internal), outWait: waiting(outsourced),
    withQa: +j.qa_to_inspect || 0, concerns: (j.concerns || []).length,
    relevant: mrs.length > 0 || cm.length > 0 };
}

async function drawReceiving() {
  const box = document.getElementById('rcvBody'); if (!box) return;
  const co = document.getElementById('rcvCo').value, showAll = document.getElementById('rcvAll').checked;
  const { data, error } = await sb.rpc('pmes_materials_inbox', { p_company: co || null });
  if (error) { box.innerHTML = `<div class="callout blocked">Could not load: ${escapeHtml(error.message)}</div>`; return; }
  const jobs = (data || []).map((j) => Object.assign(j, { _r: _rcvJob(j) })).filter((j) => j._r.relevant);
  // Details of one job (opened from the list)
  if (State.rcvJobId) {
    const j = jobs.find((x) => x.job_id === State.rcvJobId);
    if (j) { box.innerHTML = rcvDetail(j); window.scrollTo(0, 0); return; }
    State.rcvJobId = null;
  }
  State._rcvJobs = jobs;
  rcvRenderList();
}

// Words typed in the search box must all appear in the job's JO, QT, client, project, company, MRF / CMR numbers or items.
function _rcvMatch(j, q) {
  const hay = [j.job_code, j.serial, j.client, j.project, j.company, j.cmr_no,
    ...(j.mrs || []).flatMap((m) => [m.mr_no, ...(m.lines || []).map((l) => [l.item, l.color].join(' '))]),
    ...(j.client_materials || []).map((l) => l.item)].filter(Boolean).join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

function rcvRenderList() {
  const box = document.getElementById('rcvBody'); if (!box || !State._rcvJobs) return;
  const jobs = State._rcvJobs, showAll = document.getElementById('rcvAll').checked, q = (State.rcvQ || '').trim();
  const sum = (k) => jobs.reduce((n, j) => n + j._r[k], 0);
  const tile = (n, lbl, sub, warn) => `<div class="stat-box"${warn && n ? ' style="border:2px solid var(--amber,#d97706);"' : ''}><div class="num">${n}</div><div class="lbl">${lbl}</div><div class="small">${sub}</div></div>`;
  const needs = (j) => j._r.openN > 0 || j._r.concerns > 0;
  // While searching, finished jobs are included too.
  const shown = jobs.filter((j) => q ? _rcvMatch(j, q) : (showAll || needs(j) || j._r.waitN > 0));
  shown.sort((a, b) => (needs(b) - needs(a)));
  box.innerHTML = `
    <div class="stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
      ${tile(sum('openN'), 'To receive now', 'Issued by the warehouse or expected from the client — check it', true)}
      ${tile(sum('waitN'), 'Coming', 'MRF authorized — warehouse has not issued yet', false)}
      ${tile(sum('missing'), 'Client lines missing details', 'No type / colour on the quotation — write down what actually arrives', true)}
      ${tile(sum('withQa'), 'With QA', 'Received by you, waiting for QA inspection', false)}
      ${tile(sum('concerns'), 'Open concerns', 'Short, damaged or wrong — being handled', true)}
    </div>
    ${shown.length ? '<p class="small" style="margin:4px 0 8px;">Tap a job to check its deliveries.</p>' + shown.map(rcvRow).join('')
      : q ? `<div class="empty"><p><strong>No job matches “${escapeHtml(q)}”.</strong></p><p class="small">Search looks in JO, QT, client, project, company, MRF and CMR numbers and item names.</p></div>`
      : `<div class="empty"><div class="ic">✅</div><p><strong>Nothing to receive right now.</strong></p><p class="small">Deliveries appear here when the warehouse issues an MRF or a job expects client materials.</p></div>`}`;
}

function rcvOpen(id) { State.rcvJobId = id; drawReceiving(); }
function rcvBack() { State.rcvJobId = null; drawReceiving(); }

// One row per job in the list.
function rcvRow(j) {
  const r = j._r;
  const chip = (icon, label, open, wait, done) => {
    if (!done && !open && !wait) return '';
    const t = open ? '<b>' + open + '</b> to check' : wait ? '<b>' + wait + '</b> coming' : '✓ done';
    return `<span class="rcv-chip ${open ? 'todo' : ''}">${icon} ${label}: ${t}</span>`;
  };
  const streams = [
    r.internal.length ? chip('🏭', 'Internal', r.intOpen, r.intWait, true) : '',
    r.outsourced.length ? chip('🛒', 'Outsourced', r.outOpen, r.outWait, true) : '',
    r.cm.length ? chip('👤', 'Client', r.clientOpen, 0, true) : '',
  ].join('');
  const flags = [r.missing ? `<span class="badge amber">${r.missing} missing details</span>` : '', r.concerns ? '<span class="badge red">⚠ Concern open</span>' : '',
    r.withQa ? `<span class="badge gray">${r.withQa} with QA</span>` : ''].filter(Boolean).join(' ');
  return `<div class="rcv-row" onclick="rcvOpen('${j.job_id}')">
    <div><strong class="mono">${escapeHtml(j.job_code)}</strong> ${testTag(j)} <span class="badge gray">${escapeHtml(j.company || '')}</span>
      <div class="small">${j.serial ? '<span class="mono">' + escapeHtml(j.serial) + '</span> · ' : ''}${escapeHtml(j.client || '—')}${j.project ? ' — ' + escapeHtml(j.project) : ''}</div></div>
    <div><div class="rcv-streams">${streams}</div>${flags ? '<div style="margin-top:6px;">' + flags + '</div>' : ''}</div>
    <div style="font-size:22px;color:#64748b;">›</div>
  </div>`;
}

// The details of one job: its three streams with the receive forms.
function rcvDetail(j) {
  const r = j._r;
  const stream = (icon, title, sub, body) => `<div class="rcv-stream"><div class="rcv-stream-h"><strong style="font-size:16px;">${icon} ${title}</strong> <span class="small">${sub}</span></div>${body}</div>`;
  const mrSub = (o, w) => [o ? o + ' to check' : '', w ? w + ' coming' : '', !o && !w ? 'done' : ''].filter(Boolean).join(' · ');
  const parts = [];
  if (r.internal.length) parts.push(stream('🏭', 'Internal — WCLI / warehouse', mrSub(r.intOpen, r.intWait), renderMRBlocks(r.internal)));
  if (r.outsourced.length) parts.push(stream('🛒', 'Outsourced — purchased', mrSub(r.outOpen, r.outWait), renderMRBlocks(r.outsourced)));
  if (r.cm.length) parts.push(stream('👤', 'Client-supplied', (j.cmr_no ? escapeHtml(j.cmr_no) + ' · ' : '') + (r.clientOpen ? r.clientOpen + ' to check' : 'done')
      + (r.missing ? ' · <span class="badge amber">' + r.missing + ' missing details</span>' : ''),
    `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;"><button class="btn outline sm" onclick="printCMRSlip('${j.job_id}')">🖨 Client Material Receiving Slip</button></div>`
      + renderClientMatBlock(j.job_id, r.cm)));
  return `<button class="btn outline sm" onclick="rcvBack()" style="margin-bottom:10px;">← All deliveries</button>
  <div class="card">
    <div class="flex-between" style="gap:8px;flex-wrap:wrap;">
      <div><strong class="mono" style="font-size:18px;">${escapeHtml(j.job_code)}</strong> ${testTag(j)} <span class="badge gray">${escapeHtml(j.company || '')}</span>
        <div class="small">${escapeHtml(j.client || '—')}${j.project ? ' — ' + escapeHtml(j.project) : ''}${j.serial ? ' · ' + escapeHtml(j.serial) : ''}</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn outline sm" onclick="concernRaise('${j.job_id}')">Report a problem…</button>
        <button class="btn outline sm" onclick="printInboundForm('${j.job_id}')">🖨 Receiving form</button></div>
    </div>
    ${r.concerns ? '<div class="callout blocked" style="margin-top:8px;"><strong>Open concern:</strong> ' + (j.concerns || []).map((c) => escapeHtml(c.finding)).join('; ') + '</div>' : ''}
    ${parts.join('')}
  </div>`;
}

// Admins: recreate the demo jobs (test quotations QT-XDEMO-…, hidden from non-admins).
async function rcvDemoReset() {
  if (!confirm('Delete and recreate the demo jobs DEMO-RCV-01 and DEMO-RCV-02? Anything you received on them is cleared.')) return;
  const { data, error } = await _pmesRpcAsAdmin('pmes_demo_receiving_reset');   // as the admin, even while testing
  if (error) return toast(error.message, 'error');
  toast(data || 'Demo jobs ready.', 'success'); render();
}

// Work added for this person on top of Receiving (Command Center grant), e.g. HPL lamination.
async function drawReceivingGranted() {
  const el = document.getElementById('rcvHpl'); if (!el) return;
  if (!(pmesFloorLimited() && pmesAct('mark_pieces', false))) { el.innerHTML = ''; return; }
  const st = pmesStations();
  const { data, error } = await sb.rpc('pmes_my_work', { p_company: null });
  if (error) { el.innerHTML = ''; return; }
  const rows = (data || []).map((r) => ({ r, m: (r.mine || []).filter((x) => x.key === 'production') })).filter((x) => x.m.length);
  el.innerHTML = `<div class="card" style="border-left:4px solid var(--blue,#2563eb);border-radius:0 12px 12px 0;">
    <div class="flex-between"><h2 class="mb-0">My ${escapeHtml(st.join(' / ') || 'process')} work</h2><span class="small">added for you</span></div>
    ${rows.length ? rows.map(({ r, m }) => `<div class="flex-between" style="gap:8px;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:8px;margin-top:8px;">
        <div><strong class="mono">${escapeHtml(r.job_code)}</strong> ${r.is_test ? '<span class="badge test-tag">TEST</span>' : ''}
          <div class="small">${m.map((x) => escapeHtml(x.why)).join(' · ')}</div></div>
        <button class="btn primary sm" onclick="goToJob('${r.job_id}','production')">Open</button></div>`).join('')
      : '<p class="small" style="margin-top:6px;">Nothing waiting at your process right now.</p>'}
  </div>`;
}

/* ---- Client Material Receiving Slip (CMR) ----
   Rommel 2026-12-03: client-supplied material had no receiving document. One numbered slip per job
   (CMR-YYMMDD-NNN, pmes_cmr_assign — issued on first print), listing what the quotation says the
   client brings. Signed by whoever delivered it and by Receiving; a copy goes back with the driver. */
async function printCMRSlip(jobId) {
  const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print.', 'error');
  w.document.write('<p style="font-family:sans-serif">Preparing…</p>');
  try {
    let cmr = null;
    try { const { data, error } = await sb.rpc('pmes_cmr_assign', { p_job: jobId }); if (!error) cmr = data; } catch (e) {}
    const [job, lines] = await Promise.all([Data.getJob(jobId), InboundData.client(jobId)]);
    cmr = cmr || job.cmr_no || null;
    let q = {};
    try { const { data } = await sb.from('quotations').select('client_name,project_name,company').eq('serial', job.quotation_serial).maybeSingle(); q = data || {}; } catch (e) {}
    const e = escapeHtml, cond = (c) => c ? (IN_COND[c] || ['', c])[1] : '';
    const body = lines.length ? lines.map((l) => `<tr><td>${l.line_no}</td><td><b>${e(l.item)}</b>${l.details_missing ? '<br><small>Details missing on the quotation — write what actually arrived</small>' : ''}${l.source === 'added' ? ' <small>(added on arrival)</small>' : ''}</td>
        <td>${l.qty_expected ?? ''} ${e(l.unit || '')}</td><td>${l.condition ? l.qty_received : ''}</td><td>${e(cond(l.condition))}</td><td>${e(l.note || '')}</td></tr>`).join('')
      : '<tr><td colspan="6">No client-supplied items listed on the quotation.</td></tr>';
    const blank = Array.from({ length: 3 }, () => '<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td></tr>').join('');
    w.document.open();
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${e(cmr || 'Client Material Receiving Slip')}</title>
      <style>body{font-family:Arial,sans-serif;font-size:11px;color:#000;margin:18px}h1{font-size:16px;margin:0}
      .hd{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #000;padding-bottom:6px;margin-bottom:8px}
      .no{font-size:15px;font-weight:bold;border:2px solid #000;padding:4px 8px}
      .meta td{border:none;padding:2px 8px 2px 0}table{width:100%;border-collapse:collapse}
      .items th,.items td{border:1px solid #444;padding:4px 5px;text-align:left;vertical-align:top}.items th{background:#eee}
      .sig{display:flex;gap:24px;margin-top:34px}.sig div{flex:1;border-top:1px solid #000;padding-top:3px;text-align:center}
      .foot{margin-top:14px;font-size:10px;color:#333}@media print{button{display:none}}</style></head><body>
      <button onclick="print()">Print</button>
      <div class="hd"><div><h1>Client Material Receiving Slip</h1><div>${e(job.destination_company || 'MSSI')} — Manila plant</div></div>
        <div class="no">${e(cmr || 'No number yet')}</div></div>
      <table class="meta"><tr><td><b>Job</b> ${e(job.job_code)}</td><td><b>Quotation</b> ${e(job.quotation_serial || '')}</td><td><b>Date received</b> ____________________</td></tr>
        <tr><td><b>Client</b> ${e(q.client_name || '')}</td><td><b>Project</b> ${e(q.project_name || '')}</td><td><b>Printed</b> ${e(new Date().toLocaleString('en-PH'))}</td></tr></table>
      <h3 style="margin:12px 0 4px;font-size:12px;">Items the client supplies</h3>
      <table class="items"><thead><tr><th style="width:24px">#</th><th>Item (type · brand · colour · size · thickness)</th><th style="width:70px">Expected</th><th style="width:70px">Received</th><th style="width:80px">Condition</th><th>Remarks</th></tr></thead>
      <tbody>${body}${blank}</tbody></table>
      <p class="foot">Condition: OK · Short · Damaged · Wrong item. Damaged or wrong items are photographed on arrival. Quality is inspected by QA after receiving.</p>
      <div class="sig"><div>Delivered by (client's representative / driver)<br>Name, signature, date</div><div>Received by (Material Receiving)<br>Name, signature, date</div><div>Noted by (Production supervisor)</div></div>
      <p class="foot">Copy 1 — Production / Receiving &nbsp;·&nbsp; Copy 2 — Client</p>
      </body></html>`);
    w.document.close();
  } catch (err) { w.document.body.innerHTML = '<p>Could not prepare the slip: ' + escapeHtml(err.message) + '</p>'; }
}
