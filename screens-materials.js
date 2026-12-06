/* --------------------------- Screen: Materials ---------------------------
   The materials person's page (Rommel 2026-09-27: receiving belongs on its own page, not inside
   each job). Across all open jobs: what the warehouse has processed and still needs confirming,
   boards still to inspect, and extra-board requests in progress. One call: pmes_materials_inbox. */

async function renderMaterials(main) {
  let co = null;
  try { co = localStorage.getItem('pmes_dash_co'); } catch (e) {}
  if (co === null) co = _dashCoKey(State.me && State.me.company);
  let onlyAction = true;
  try { onlyAction = localStorage.getItem('pmes_mat_all') !== '1'; } catch (e) {}
  main.innerHTML = `
    <div class="flex-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">
      <p class="page-sub" style="margin:0;"><strong>Receiving</strong> checks the item and quantity of everything that arrives (warehouse MRF and client-supplied). <strong>QA</strong> then inspects quality and boards. Concerns go to office staff.</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label class="small" style="display:flex;gap:6px;align-items:center;"><input type="checkbox" id="matOnly" ${onlyAction ? 'checked' : ''}> Needs action only</label>
        <select id="matCo" style="width:auto;min-width:160px;"><option value="">All plants</option><option value="MSSI">MSSI</option><option value="WCLI">WCLI</option><option value="CWLI">CWLI</option></select>
      </div>
    </div>
    <div id="matBody"><div class="empty"><p>Loading…</p></div></div>`;
  const sel = document.getElementById('matCo'), chk = document.getElementById('matOnly');
  sel.value = co || '';
  sel.onchange = () => { try { localStorage.setItem('pmes_dash_co', sel.value); } catch (e) {} drawMaterials(); };
  chk.onchange = () => { try { localStorage.setItem('pmes_mat_all', chk.checked ? '0' : '1'); } catch (e) {} drawMaterials(); };
  await drawMaterials();
}

// Rommel 2026-10-19: each person sees their own lane — Receiving (item + qty), QA (quality, boards),
// Office staff (optimizer, extra boards, concerns). Supervisors and above see all three.
function _matLanes(j, insp, recvN, qaN) {
  const role = (State.me && State.me.role) || '', all = pmesCan('supervisor');
  const lane = (title, body) => body ? '<div class="mat-lane"><div class="mat-lane-t">' + title + '</div><div class="mat-lane-b">' + body + '</div></div>' : '';
  const recv = (all || role === 'materials') ? lane('Receiving', recvN ? '<button class="btn primary sm" onclick="goToJob(\'' + j.job_id + '\',\'receive\')">Receive (' + recvN + ')</button>' : '<span class="small">✓ nothing to receive</span>') : '';
  const qa = (all || pmesIsQa()) ? lane('QA inspection', (qaN ? '<button class="btn primary sm" onclick="goToJob(\'' + j.job_id + '\',\'qa_in\')">Inspect materials (' + qaN + ')</button>' : '')
    + (j.boards_planned ? '<button class="btn ' + (insp ? 'primary' : 'outline') + ' sm" onclick="goToBoards(\'' + j.job_id + '\',\'bdInspect\')">Boards ' + j.boards_inspected + '/' + j.boards_planned + (j.boards_rejected ? ', ' + j.boards_rejected + ' rejected' : '') + '</button>' : '')
    || '<span class="small">✓ nothing to inspect</span>') : '';
  const off = (all || role === 'staff') ? lane('Office staff', (j.boards_planned ? '<button class="btn outline sm" onclick="goToBoards(\'' + j.job_id + '\',\'bdOptimize\')">Cutting plan' + (j.board_requests_open ? ' · ' + j.board_requests_open + ' extra-board request(s)' : '') + '</button>' : '')
    + ((j.concerns || []).length ? '<button class="btn danger sm" onclick="goToJob(\'' + j.job_id + '\',\'review\')">' + j.concerns.length + ' concern(s)</button>' : '')) : '';
  return '<div class="mat-lanes">' + recv + qa + off
    + '<div class="mat-lane"><div class="mat-lane-t">&nbsp;</div><div class="mat-lane-b">'
    + (typeof _inCanRaise === 'function' && _inCanRaise() ? '<button class="btn outline sm" onclick="concernRaise(\'' + j.job_id + '\')">Report concern…</button>' : '')
    + '<button class="btn outline sm" onclick="printInboundForm(\'' + j.job_id + '\')">🖨 Form</button><button class="btn outline sm" onclick="goToJob(\'' + j.job_id + '\',\'overview\')">Open job</button></div></div></div>';
}
async function drawMaterials() {
  const box = document.getElementById('matBody'); if (!box) return;
  const co = document.getElementById('matCo').value, onlyAction = document.getElementById('matOnly').checked;
  const { data, error } = await sb.rpc('pmes_materials_inbox', { p_company: co || null });
  if (error) { box.innerHTML = `<div class="callout blocked">Could not load: ${escapeHtml(error.message)}</div>`; return; }
  const jobs = data || [];
  const toReceive = (j) => (j.mrs || []).filter((m) => ['partially_issued', 'issued', 'partially_received'].includes(m.status)).length;
  const toInspect = (j) => Math.max(0, (j.boards_planned || 0) - (j.boards_inspected || 0));
  const clientOpen = (j) => (j.client_materials || []).filter((l) => !(l.deliveries || []).length || (l.remaining != null && Number(l.remaining) > 0)).length;
  const qaOpen = (j) => +j.qa_to_inspect || 0;
  const needs = (j) => toReceive(j) > 0 || toInspect(j) > 0 || qaOpen(j) > 0 || (j.board_requests_open || 0) > 0 || clientOpen(j) > 0 || (j.concerns || []).length > 0;
  const tot = { recv: jobs.reduce((n, j) => n + toReceive(j), 0), insp: jobs.reduce((n, j) => n + toInspect(j), 0), qa: jobs.reduce((n, j) => n + qaOpen(j), 0),
    req: jobs.reduce((n, j) => n + (j.board_requests_open || 0), 0),
    client: jobs.reduce((n, j) => n + clientOpen(j), 0),
    wait: jobs.reduce((n, j) => n + (j.mrs || []).filter((m) => m.status === 'authorized').length, 0) };
  const shown = jobs.filter((j) => !onlyAction || needs(j));
  const matLbl = { complete: ['green', 'Materials complete'], partial: ['amber', 'Materials partial'], none: ['red', 'Materials not received'], no_mrf: ['gray', 'No MRF'] };
  box.innerHTML = `
    <div class="stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));">
      <div class="stat-box" style="${tot.recv ? 'border:2px solid var(--amber,#d97706);' : ''}"><div class="num">${tot.recv}</div><div class="lbl">MRFs to receive</div><div class="small">Warehouse processed — confirm what arrived</div></div>
      <div class="stat-box" style="${tot.client ? 'border:2px solid var(--amber,#d97706);' : ''}"><div class="num">${tot.client}</div><div class="lbl">Client items to check</div><div class="small">What the client said they will bring — must be checked before materials are complete</div></div>
      <div class="stat-box"><div class="num">${tot.wait}</div><div class="lbl">Waiting for the warehouse</div><div class="small">Authorized, not yet processed</div></div>
      <div class="stat-box" style="${tot.qa ? 'border:2px solid var(--amber,#d97706);' : ''}"><div class="num">${tot.qa}</div><div class="lbl">Lines for QA to inspect</div><div class="small">Received — quality not checked yet (QA)</div></div>
      <div class="stat-box" style="${tot.insp ? 'border:2px solid var(--amber,#d97706);' : ''}"><div class="num">${tot.insp}</div><div class="lbl">Boards to inspect</div><div class="small">Planned boards not yet inspected (QA)</div></div>
      <div class="stat-box"><div class="num">${tot.req}</div><div class="lbl">Extra-board requests open</div><div class="small">Supervisor / manager / KEYSTONE</div></div>
    </div>
    ${shown.length ? shown.map((j) => {
      const m = matLbl[j.material_state] || ['gray', j.material_state];
      const insp = toInspect(j);
      return `<div class="card">
        <div class="flex-between" style="gap:8px;flex-wrap:wrap;">
          <div><strong class="mono">${escapeHtml(j.job_code)}</strong> ${testTag(j)} <span class="badge ${m[0]}">${m[1]}</span>${(j.concerns || []).length ? ' <span class="badge red">⚠ Material concern</span>' : ''}${clientOpen(j) ? ' <span class="badge amber">' + clientOpen(j) + ' client item(s) to check</span>' : ''}
            <div class="small">${escapeHtml(j.client || '—')}${j.project ? ' — ' + escapeHtml(j.project) : ''}${j.serial ? ' · ' + escapeHtml(j.serial) : ''} · ${escapeHtml(j.company || '')}</div></div>
          ${_matLanes(j, insp, toReceive(j) + clientOpen(j), qaOpen(j))}
        </div>
        ${(j.concerns || []).length ? '<div class="callout blocked" style="margin-top:8px;"><strong>Open concern:</strong> ' + j.concerns.map((c) => escapeHtml(c.finding)).join('; ') + '</div>' : ''}
        ${(j.mrs || []).length ? renderMRBlocks(j.mrs) : '<p class="small" style="margin-top:8px;">No MRF on this job.</p>'}
        ${renderClientMatBlock(j.job_id, j.client_materials || [])}
      </div>`;
    }).join('') : `<div class="empty"><div class="ic">✅</div><p>${onlyAction ? 'Nothing waiting on materials.' : 'No open jobs.'}</p></div>`}`;
}
