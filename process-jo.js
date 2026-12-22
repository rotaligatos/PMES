/* =====================================================================
   Process JOs
   Modcraft issues ONE mother JO per job. Production splits it into one work order per process
   (cutting, special cutting, each edge bander, HPL, drilling…). A process JO is the pieces whose
   route passes through that stage, plus what that process needs to do the work:
     cutting        → cutting layout (board diagrams + cut sequence)
     edge banding   → edge-banding layout (which edges, which tape) + tape totals
     drilling       → boring schedule
     HPL            → boards to laminate
   Every process JO also carries a 6-working-day tracker (work rarely finishes in one day), the BOM
   summary, and the job's files (source file, elevation, customer cutting list, shop drawing, order
   attachments). All of it comes from the mother JO copied into pmes_production_jobs.mother_jo at
   release, and from the quotation's file folder.
   Printed pages use fixed colours only.
   ===================================================================== */
// Edge code as the floor reads it: L = the LONG sides of the piece, S = the SHORT sides. The stored code
// is keyed on the length/width FIELDS, so a piece entered wider than long (564 W x 100 L) stored its two
// long sides as "2s" and the sheet told the operator to band the short ones (QT-W00000362, 27 Oct 2026).
// Works from sc/lc when the part has them, otherwise from the code (pmes_components.spec has no sc/lc).
function pjoEbtLS(p) {
  p = p || {};
  let sc = p.sc, lc = p.lc;
  if (sc == null || lc == null) {
    const M = { 'n/a': [0, 0], '': [0, 0], '4s': [2, 2], '1s': [1, 0], '2s': [2, 0], '1l': [0, 1], '2l': [0, 2], '1s/1l': [1, 1], '1s/2l': [1, 2], '2s/1l': [2, 1] };
    const m = M[String(p.ebt || '').trim().toLowerCase()];
    if (!m) return String(p.ebt || '');
    sc = m[0]; lc = m[1];
  }
  sc = +sc || 0; lc = +lc || 0; if (!sc && !lc) return '';
  const L = +(p.cutL || p.L) || 0, W = +(p.cutW || p.W) || 0;
  const lenIsLong = L > W || (L === W && String(p.grain || '').charAt(0).toLowerCase() !== 'w');
  const lo = lenIsLong ? lc : sc, sh = lenIsLong ? sc : lc;
  if (lo === 2 && sh === 2) return '4S';
  return [lo ? lo + 'L' : '', sh ? sh + 'S' : ''].filter(Boolean).join(' ');
}


const PJO_DAYS = 6;

// The order pieces are printed on a process JO (cutting: grouped by board). The paper sheet's row
// numbers and the "Encode sheet" screen both use this, so a returned sheet reads line for line.
function pjoPrintOrder(components, stageCode, job) {
  const list = componentsForStage(components, stageCode, job).sort((a, b) => _pjoPartNo(a) - _pjoPartNo(b) || (a.seq_number - b.seq_number));
  if (stageCode !== 'CUT' && stageCode !== 'SCUT') return list;
  const groups = {}, order = [];
  list.forEach((c) => { const b = (c.spec || {}).board || 'Not on a board layout'; if (!groups[b]) { groups[b] = []; order.push(b); } groups[b].push(c); });
  return [].concat(...order.map((b) => groups[b]));
}

// Which pieces go through a stage. Pieces from a Modcraft Job Order carry their own route; older
// pieces follow the job's route (every piece through every stage).
function componentsForStage(components, stageCode, job) {
  const jobRoute = State.routeMappings.find((r) => r.code === (job && job.route_code));
  return components.filter((c) => {
    if (Array.isArray(c.route) && c.route.length) return c.route.includes(stageCode);
    return jobRoute ? jobRoute.stage_sequence.includes(stageCode) : true;
  });
}

function _pjoPartNo(c) {
  const t = String((c.spec && c.spec.part) || ''), m = t.match(/\d+/);
  return m ? (/^A/.test(t) ? 90000 : 0) + +m[0] : 99999;   // A1, A2 … = assembled boards, listed after the parts
}
const _pjoE = (v) => escapeHtml(v == null ? '' : String(v));

// ── Board diagram + cut sequence (same geometry and rules as Modcraft's cut sheet) ──────────
function _pjoBoardSvg(pieces, boardW, boardH, maxPx, refsOn, defects) {
  const scale = maxPx / Math.max(boardW, boardH);
  const pw = Math.round(boardW * scale), ph = Math.round(boardH * scale);
  const fs = Math.round(10 / scale), sw = Math.max(1, Math.round(1.4 / scale));
  let r = '';
  const small = [];
  pieces.forEach((pc, i) => {
    const on = !refsOn || refsOn.has(pc.ref);
    const hue = ((pc.ref != null ? pc.ref : i) * 47) % 360;
    // remakes added in a plan revision are highlighted for traceability (Rommel 2026-10-19)
    r += pc.remake ? `<rect x="${pc.x}" y="${pc.y}" width="${pc.w}" height="${pc.h}" fill="#ffd6a8" stroke="#d9480f" stroke-width="${sw * 2.5}"></rect>`
      : `<rect x="${pc.x}" y="${pc.y}" width="${pc.w}" height="${pc.h}" fill="${on ? `hsl(${hue},55%,80%)` : '#eeeeee'}" stroke="#5a4a3a" stroke-width="${sw}"></rect>`;
    const pn = pc.remake ? 'REMAKE ' + (pc.part || '') : (pc.ref != null ? 'P' + (pc.ref + 1) : '');
    const size = Math.round(pc.w) + '×' + Math.round(pc.h) + (pc.rotated ? ' ⟳' : '');
    const lab = _pjoPieceLabel(pc, fs, pn, size);
    if (lab) r += lab; else small.push({ q: pc, txt: pn ? pn + ' · ' + size : size });
  });
  (defects || []).forEach((d) => { r += `<rect x="${d.x}" y="${d.y}" width="${d.w}" height="${d.h}" fill="rgba(220,40,40,.35)" stroke="#c0271d" stroke-width="${sw * 1.5}"></rect>`; });
  if (!small.length) return `<svg width="${pw}" height="${ph}" viewBox="0 0 ${boardW} ${boardH}" style="background:#fff;border:2px solid #8a7a63">${r}</svg>`;
  // Leader lines (same as Modcraft's _prodCallouts): labels stacked down a right margin, a line
  // from each too-small piece to its label.
  const items = small.map((s) => ({ ...s, cy: s.q.y + s.q.h / 2 })).sort((a, b) => a.cy - b.cy);
  const gap = fs * 1.35; let y = -Infinity, longest = 0;
  items.forEach((it) => { it.ly = Math.max(it.cy, y + gap); y = it.ly; longest = Math.max(longest, it.txt.length); });
  const over = y - (boardH - fs * 0.4); if (over > 0) items.forEach((it) => { it.ly -= over; });
  const lx = boardW + fs * 1.2;
  let c = '';
  items.forEach((it) => {
    const cx = it.q.x + it.q.w / 2;
    c += `<polyline points="${cx},${it.cy} ${boardW + fs * 0.4},${it.ly} ${lx - fs * 0.2},${it.ly}" fill="none" stroke="#c0271d" stroke-width="${sw * 0.5}"></polyline>`
      + `<text x="${lx}" y="${it.ly + fs * 0.33}" font-size="${fs}" fill="#222">${_pjoE(it.txt)}</text>`;
  });
  const vbW = boardW + fs * 1.4 + fs * 0.62 * longest;
  return `<svg width="${Math.round(vbW * scale)}" height="${ph}" viewBox="0 0 ${vbW} ${boardH}" style="background:#fff">`
    + `<rect x="0" y="0" width="${boardW}" height="${boardH}" fill="#fff"></rect>${r}`
    + `<rect x="0" y="0" width="${boardW}" height="${boardH}" fill="none" stroke="#8a7a63" stroke-width="${Math.round(2 / scale)}"></rect>${c}</svg>`;
}
// Same rules as Modcraft's _prodPieceLabel: across, then turned 90° along the piece, at normal
// size then smaller; part number kept, size dropped first. '' = nothing fits (listed under the board).
function _pjoPieceLabel(pc, baseFs, pn, size) {
  const full = pn ? pn + ' · ' + size : size;
  const cx = pc.x + pc.w / 2, cy = pc.y + pc.h / 2;
  for (const sc of [1, 0.8, 0.65]) {
    const f = Math.round(baseFs * sc);
    for (const vert of [false, true]) {
      const len = vert ? pc.h : pc.w, thick = vert ? pc.w : pc.h;
      const fits = (s) => len > f * 0.62 * s.length;
      const rot = vert ? ` transform="rotate(-90 ${cx} ${cy})"` : '';
      const T = (dy, s) => `<text x="${cx}" y="${cy + dy}" font-size="${f}" text-anchor="middle" fill="#222"${rot}>${_pjoE(s)}</text>`;
      if (thick > f * 1.4 && fits(full)) return T(f * 0.33, full);
      if (pn && thick > f * 2.7 && fits(size) && fits(pn)) return T(-f * 0.35, pn) + T(f * 0.95, size);
      if (pn && thick > f * 1.2 && fits(pn)) return T(f * 0.33, pn);
    }
  }
  return '';
}
// Cutting instructions — kept in step with Modcraft's _prodCutSequence (2026-10-17). A Modcraft
// Job Order carries a cut plan per board (plans): strips along the length ('L') or across the width
// ('W'), crosscut into segments, a segment cut into pieces side by side. A plan PMES re-optimized
// around defects has strips along the length only (shelves) — read as the same shape.
function _pjoCutSequence(bm, bi) {
  const pieces = (bm.layout && bm.layout[bi]) || [];
  let plan = bm.plans && bm.plans[bi];
  if (!plan) plan = { dir: 'L', strips: ((bm.shelves && bm.shelves[bi]) || []).map((s) => ({
    off: s.xStart, size: s.width,
    segs: pieces.map((p, i) => ({ p, i })).filter((x) => x.p.x === s.xStart).sort((a, b) => a.p.y - b.p.y).map((x) => ({ off: x.p.y, len: x.p.h, pieces: [x.i] })),
  })) };
  const across = plan.dir === 'W', stripLen = across ? bm.boardW : bm.boardH;
  const tag = (p) => (p && p.ref != null ? 'P' + (p.ref + 1) + ' ' : '');
  const steps = []; let total = 0;
  plan.strips.slice().sort((a, b) => a.off - b.off).forEach((s) => {
    const segs = s.segs.slice().sort((a, b) => a.off - b.off);
    total += stripLen + Math.max(0, segs.length - 1) * s.size;
    steps.push(across ? `Cut a ${Math.round(s.size)}mm strip across the board (${stripLen}mm long).` : `Rip a ${Math.round(s.size)}mm strip (${stripLen}mm long).`);
    steps.push(`Crosscut it into ${segs.length} pcs: ${segs.map((g) => { const ps = g.pieces.map((k) => pieces[k]); return ps.length === 1 ? tag(ps[0]) + Math.round(g.len) + 'mm' : Math.round(g.len) + 'mm (' + ps.map((q) => tag(q).trim()).join(' + ') + ')'; }).join(', ')}.`);
    segs.forEach((g) => {
      const ps = g.pieces.map((k) => pieces[k]).filter(Boolean);
      if (ps.length < 2) return;
      total += (ps.length - 1) * g.len;
      steps.push(`Cut the ${Math.round(g.len)}mm piece into ${ps.length} side by side: ${ps.map((q) => tag(q) + Math.round(across ? q.h : q.w) + 'mm').join(', ')}.`);
    });
  });
  return { steps, totalM: (total / 1000).toFixed(2) };
}
// Leftovers of a board, sorted like the plant sorts them — kept in step with Modcraft's
// _prodOffcuts / _offcutClass (2026-12-21; change both). Sizes: the Job Order's offcutRule (set in
// Modcraft Settings, stamped when the JO was made), else these defaults. Scrap: under 50 mm wide or under 300 mm
// long, plus kerf. Strip: 50+ wide and 500+ long (rails, fillers, plinths). Reusable: 300x600+
// (400x600 on 6 mm boards).
const PJO_OFFCUT = { scrapW: 50, scrapL: 300, stripL: 500, remW: 300, remWThin: 400, remL: 600, thinMax: 6 };
function _pjoOffcutClass(a, b, th, rule) {
  const w = Math.min(a, b), l = Math.max(a, b), R = Object.assign({}, PJO_OFFCUT, rule || {}), t = +th || 0;
  if (w < R.scrapW || l < R.scrapL) return 'scrap';
  if (w >= (t > 0 && t <= R.thinMax ? R.remWThin : R.remW) && l >= R.remL) return 'remnant';
  if (l >= R.stripL) return 'strip';
  return 'scrap';
}
function _pjoOffcuts(bm, bi, rule) {
  const pieces = (bm.layout && bm.layout[bi]) || [], W = +bm.boardW || 0, H = +bm.boardH || 0, k = +bm.kerf || 0;
  let plan = bm.plans && bm.plans[bi];
  if (!plan && bm.shelves && bm.shelves[bi]) plan = { dir: 'L', strips: bm.shelves[bi].map((s) => ({ off: s.xStart, size: s.width,
    segs: pieces.map((p, i) => ({ p, i })).filter((x) => x.p.x === s.xStart).map((x) => ({ off: x.p.y, len: x.p.h, pieces: [x.i] })) })) };
  if (!plan || !W || !H) return null;
  const L = plan.dir !== 'W', accLen = L ? W : H, alLen = L ? H : W, rects = [];
  const A = (q) => (L ? { p: q.x, s: q.w, ls: q.h } : { p: q.y, s: q.h, ls: q.w });
  const add = (x, y) => { x = Math.floor(x); y = Math.floor(y); if (x > 0 && y > 0) rects.push({ a: x, b: y }); };
  let end = 0;
  plan.strips.slice().sort((a, b) => a.off - b.off).forEach((st) => {
    end = Math.max(end, st.off + st.size); let sEnd = 0;
    st.segs.slice().sort((a, b) => a.off - b.off).forEach((g) => {
      sEnd = Math.max(sEnd, g.off + g.len); let acc = st.off;
      g.pieces.map((i) => pieces[i]).filter(Boolean).forEach((q) => { const m = A(q); acc = Math.max(acc, m.p + m.s); add(m.s, g.len - m.ls - k); });
      add(st.off + st.size - acc - k, g.len);
    });
    add(st.size, alLen - sEnd - k);
  });
  add(accLen - end - k, alLen);
  let used = 0; pieces.forEach((q) => { used += q.w * q.h; });
  const o = { rects: [], remnant: 0, strip: 0, scrap: 0 };
  rects.forEach((r) => { r.cls = _pjoOffcutClass(r.a, r.b, bm.thickness, rule); o[r.cls] += r.a * r.b; o.rects.push(r); });
  o.scrap += Math.max(0, W * H - used - o.remnant - o.strip - o.scrap);
  return o;
}
function _pjoSizes(rects) {
  const m = {}, ar = {};
  rects.forEach((r) => { const w = Math.min(r.a, r.b), l = Math.max(r.a, r.b), k = w + '×' + l; m[k] = (m[k] || 0) + 1; ar[k] = w * l; });
  return Object.keys(m).sort((a, b) => ar[b] - ar[a]).map((k) => k + (m[k] > 1 ? ' ×' + m[k] : '')).join(', ');
}
function _pjoLeftoversHtml(bm, bi, rule) {
  const o = _pjoOffcuts(bm, bi, rule); if (!o) return '';
  const rem = o.rects.filter((r) => r.cls === 'remnant'), st = o.rects.filter((r) => r.cls === 'strip');
  const m2 = (v) => (v / 1e6).toFixed(3) + ' m²';
  return '<p><b>Leftovers:</b> reusable ' + m2(o.remnant) + (rem.length ? ' (' + _pjoE(_pjoSizes(rem)) + ')' : '')
    + ' · strips ' + m2(o.strip) + (st.length ? ' (' + _pjoE(_pjoSizes(st)) + ')' : '') + ' · scrap ' + m2(o.scrap) + '</p>';
}
// Whole-job scrap and excess list, last on the cutting sheet, for everyone's reference (2026-12-21).
function _pjoExcessSummary(mjo) {
  const m2 = (v) => (v / 1e6).toFixed(2) + ' m²';
  const G = { cut: 0, rp: 0, rem: 0, sp: 0, st: 0, sc: 0 };
  const rows = (mjo.boards || []).filter((bm) => bm.layout && bm.layout.length).map((bm) => {
    const t = { remnant: 0, strip: 0, scrap: 0, rem: [], st: [] };
    bm.layout.forEach((l, bi) => { const o = _pjoOffcuts(bm, bi, mjo.offcutRule); if (!o) return; t.remnant += o.remnant; t.strip += o.strip; t.scrap += o.scrap;
      o.rects.forEach((r) => { if (r.cls === 'remnant') t.rem.push(r); else if (r.cls === 'strip') t.st.push(r); }); });
    G.cut += +bm.boardsNeeded || 0; G.rp += t.rem.length; G.rem += t.remnant; G.sp += t.st.length; G.st += t.strip; G.sc += t.scrap;
    return '<tr><td>' + _pjoE([bm.material, bm.color, bm.thickness ? bm.thickness + 'mm' : ''].filter(Boolean).join(' ')) + '</td><td>' + _pjoE(bm.boardsNeeded) + '</td>'
      + '<td>' + m2(t.remnant) + (t.rem.length ? '<br><small>' + _pjoE(_pjoSizes(t.rem)) + '</small>' : '') + '</td>'
      + '<td>' + m2(t.strip) + (t.st.length ? '<br><small>' + _pjoE(_pjoSizes(t.st)) + '</small>' : '') + '</td><td>' + m2(t.scrap) + '</td></tr>';
  });
  if (!rows.length) return '';
  return '<h4>Excess &amp; scrap — whole job</h4><table class="t"><tr><th>Board</th><th>Boards</th><th>Reusable offcuts</th><th>Strips</th><th>Scrap</th></tr>' + rows.join('') + '<tr style="font-weight:700"><td>Grand total</td><td>' + G.cut + '</td><td>' + G.rp + ' pcs · ' + m2(G.rem) + '</td><td>' + G.sp + ' pcs · ' + m2(G.st) + '</td><td>' + m2(G.sc) + '</td></tr></table>'
    + _pjoRuleNote(mjo.offcutRule);
}
// The sizes used to sort leftovers, printed for everyone's reference (set in Modcraft Settings).
function _pjoRuleNote(rule) {
  const R = Object.assign({}, PJO_OFFCUT, rule || {});
  return '<p class="muted"><b>How leftovers are sorted:</b> scrap = under ' + R.scrapW + ' mm wide or under ' + R.scrapL + ' mm long, plus saw kerf. '
    + 'Strip = at least ' + R.scrapW + ' mm wide and ' + R.stripL + ' mm long (rails, fillers, plinths). '
    + 'Reusable offcut = ' + R.remW + '×' + R.remL + ' mm or bigger (' + R.remWThin + '×' + R.remL + ' on boards ' + R.thinMax + ' mm or thinner). '
    + 'Parts on the cutting list are never counted as scrap. Spare boards and tape from the quotation contingency or buffer are not listed. '
    + 'Sizes are set in Modcraft › Settings › Designers Support.</p>';
}
// Legend: which part each P number is, grouped by area (team request 2026-12-21).
function _pjoLegend(lay, parts) {
  const byRef = {}; (parts || []).forEach((p) => { if (p.ref != null) byRef[p.ref] = p; });
  const areas = {}, order = [];
  lay.forEach((q) => {
    if (q.ref == null) return;
    const p = byRef[q.ref] || {}, ar = String(p.area || '').trim() || '—';
    if (!areas[ar]) { areas[ar] = {}; order.push(ar); }
    const g = areas[ar]; g[q.ref] = g[q.ref] || { p: p.p || 'P' + (q.ref + 1), name: p.name || '', n: 0, ref: q.ref }; g[q.ref].n++;
  });
  if (!order.length) return '';
  return '<div class="muted" style="font-size:11px;line-height:1.5">' + order.map((ar) => '<div><b>' + _pjoE(ar) + '</b> — '
    + Object.values(areas[ar]).sort((a, b) => a.ref - b.ref).map((x) => '<b>' + _pjoE(x.p) + '</b> ' + _pjoE(x.name) + (x.n > 1 ? ' ×' + x.n : '')).join(' · ') + '</div>').join('') + '</div>';
}
// Identical boards (same parts in the same places) are printed once, "×N".
function _pjoBoardGroups(bm) {
  const groups = [], bySig = {};
  (bm.layout || []).forEach((lay, bi) => {
    const sig = lay.map((p) => [p.x, p.y, p.w, p.h, p.ref].join(',')).sort().join('|');
    if (bySig[sig] == null) { bySig[sig] = groups.length; groups.push([bi]); } else groups[bySig[sig]].push(bi);
  });
  return groups;
}

// Cutting layout: only the boards that carry a piece of this process. Other pieces on the same
// board are drawn grey — they belong to another process JO but are cut from the same sheet.
// titleOf(bm), when given, names the board (an assembled board on the "Cut to finished size" sheet) and
// leaves out the whole-job leftovers table.
function _pjoCuttingLayout(mjo, refs, titleOf) {
  let h = '';
  (mjo.boards || []).forEach((bm) => {
    if (!(bm.layout && bm.layout.length)) return;
    const title = (titleOf && titleOf(bm)) || [bm.material, bm.color, bm.thickness ? bm.thickness + 'mm' : ''].filter(Boolean).join(' · ');
    _pjoBoardGroups(bm).forEach((grp) => {
      const bi = grp[0], lay = bm.layout[bi];
      if (!lay.some((p) => refs.has(p.ref))) return;
      const seq = _pjoCutSequence(bm, bi);
      const which = grp.length > 1 ? `Boards ${grp.map((b) => b + 1).join(', ')} (×${grp.length} identical)` : `Board ${bi + 1}`;
      h += `<div class="blk"><h4>${_pjoE(title)} — ${which} of ${bm.layout.length}${mjo._planVersion ? ' · adopted plan v' + mjo._planVersion + (bm.defects && (bm.defects[bi] || []).length ? ' · defects shown red, do not cut' : '') : ''} · ${bm.boardW}×${bm.boardH}mm · kerf ${_pjoE(bm.kerf)}mm</h4>`
        + `<div class="two"><div>${_pjoBoardSvg(lay, bm.boardW, bm.boardH, 330, refs, bm.defects && bm.defects[bi])}${_pjoLegend(lay, mjo.parts)}</div>`
        + `<div><ol>${seq.steps.map((s) => '<li>' + _pjoE(s) + '</li>').join('')}</ol><p><b>Cutting length:</b> ${seq.totalM} m per board</p>${_pjoLeftoversHtml(bm, bi, mjo.offcutRule)}</div></div></div>`;
    });
    if (bm.oversizedCount) h += `<p class="warn">⚠ ${bm.oversizedCount} piece(s) of ${_pjoE(title)} are too big for the board and are not on any layout: ${(bm.oversizedRefs || []).map((x) => 'P' + (x + 1)).join(', ')}</p>`;
  });
  if (titleOf) return h;
  if (h) h += _pjoExcessSummary(mjo);
  return h || '<p class="muted">No board layout for these pieces in the mother JO.</p>';
}

// Edge-banding layout: each part drawn to proportion, banded edges in red. Edges along the length
// are the top/bottom lines; edges along the width are the sides.
function _pjoEdgeDiagram(p) {
  const L = +p.L || 0, W = +p.W || 0, box = 120;
  if (!(L > 0 && W > 0)) return '';
  const s = box / Math.max(L, W), w = Math.max(24, L * s), hgt = Math.max(14, W * s);
  const lc = +p.lc || 0, sc = +p.sc || 0, off = '#bbbbbb', on = '#d11a1a', th = 4;
  const line = (x1, y1, x2, y2, c) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="${c === on ? th : 1.5}"/>`;
  return `<svg width="${w + 8}" height="${hgt + 8}" viewBox="-4 -4 ${w + 8} ${hgt + 8}">`
    + line(0, 0, w, 0, lc >= 2 ? on : off) + line(0, hgt, w, hgt, lc >= 1 ? on : off)
    + line(0, 0, 0, hgt, sc >= 1 ? on : off) + line(w, 0, w, hgt, sc >= 2 ? on : off)
    + `<text x="${w / 2}" y="${hgt / 2 + 4}" font-size="11" text-anchor="middle" fill="#222">${_pjoE(p.p)}</text></svg>`;
}
function _pjoEdgeLayout(mjo, parts) {
  const banded = parts.filter((p) => (+p.sc || 0) + (+p.lc || 0) > 0);
  if (!banded.length) return '<p class="muted">No banded edges on these pieces.</p>';
  const tapes = {};
  banded.forEach((p) => {
    const lm = ((+p.sc || 0) * (+p.W || 0) + (+p.lc || 0) * (+p.L || 0)) / 1000 * (+p.qty || 1);
    const k = p.tape || 'Tape not named';
    tapes[k] = (tapes[k] || 0) + lm;
  });
  return '<div class="edges">' + banded.map((p) => `<div class="edge"><div>${_pjoEdgeDiagram(p)}</div>`
      + `<div><b>${_pjoE(p.p)}</b> ${_pjoE(p.name)} ×${p.qty}<br>${_pjoE(p.W)}×${_pjoE(p.L)} · <b>${_pjoE(pjoEbtLS(p))}</b><br>${_pjoE(p.tape || '')}</div></div>`).join('') + '</div>'
    + '<p class="muted">Edge: L = long side, S = short side of the piece (2L = both long sides, 4S = all four). Red = banded edge. Top/bottom lines run along the length; the sides along the width.</p>'
    + '<table class="t"><tr><th>Tape</th><th>Length (no wastage)</th></tr>'
    + Object.keys(tapes).map((k) => `<tr><td>${_pjoE(k)}</td><td>${tapes[k].toFixed(2)} m</td></tr>`).join('') + '</table>';
}
function _pjoBoringSchedule(mjo, parts) {
  const names = new Set(parts.map((p) => String(p.name || '').toLowerCase()));
  const holes = (mjo.holes || []).filter((h) => names.has(String(h.component || '').toLowerCase()));
  if (!holes.length) return '<p class="muted">No holes listed for these pieces in the mother JO.</p>';
  return '<table class="t"><tr><th>Component</th><th>Hole type</th><th>Qty</th><th>Ø</th><th>Position</th><th>Notes</th></tr>'
    + holes.map((h) => `<tr><td>${_pjoE(h.component)}</td><td>${_pjoE(h.holeType)}</td><td>${_pjoE(h.qty)}</td><td>${_pjoE(h.diameter)}mm</td><td>${_pjoE(h.position || '')}</td><td>${_pjoE(h.notes || '')}</td></tr>`).join('')
    + '</table>';
}
// Assembled boards with HPL, and HPL lipping (Modcraft, 2026-12-22): what is laminated, the sheets to
// issue, and the layout of the HPL that is cut.
function _pjoAsmHpl(mjo, parts) {
  const refs = new Set([].concat(...parts.map((p) => p.refs || [p.ref]))), g = (mjo.asmHpl || []).filter((x) => (x.refs || []).some((r) => refs.has(r))), iss = mjo.hplIssue || [];
  let h = '';
  if (g.length) h += '<table class="t"><tr><th>Build</th><th>How</th><th>Boards / pieces</th><th>Faces</th><th>HPL</th></tr>' + g.map((x) => '<tr><td>' + _pjoE(x.name) + '</td><td>'
    + (x.mode === 'whole' ? 'Whole sheets on the glued boards, cure, then cut' : 'HPL cut with the allowance, laminated on the finished piece, cure, trim flush') + '</td><td>'
    + (x.mode === 'whole' ? _pjoE(x.boards) + ' boards' : _pjoE(x.pieces) + ' pieces') + '</td><td>' + _pjoE(x.faces) + '</td><td>' + (x.sides || []).filter((v, i, a) => a.indexOf(v) === i).map(_pjoE).join('<br>') + '</td></tr>').join('') + '</table>';
  if (iss.length) h += '<table class="t"><tr><th>HPL sheets (whole job)</th><th>Whole</th><th>To cut</th><th>Total</th></tr>' + iss.map((x) => '<tr><td>' + _pjoE(x.name) + '</td><td>' + (x.whole || '—') + '</td><td>' + (x.cut || '—') + (x.lipping ? ' (with lipping strips)' : '') + '</td><td><b>' + _pjoE(x.total) + '</b></td></tr>').join('') + '</table>';
  return h;
}
function _pjoHplCutLayout(mjo) {
  let h = '';
  (mjo.hplSheets || []).forEach((bm) => { if (!(bm.layout && bm.layout.length)) return;
    _pjoBoardGroups(bm).forEach((grp) => { const bi = grp[0], lay = bm.layout[bi], seq = _pjoCutSequence(bm, bi), all = new Set(lay.map((p) => p.ref));
      h += '<div class="blk"><h4>' + _pjoE(bm.color) + ' — ' + (grp.length > 1 ? 'Sheets ' + grp.map((b) => b + 1).join(', ') + ' (×' + grp.length + ' identical)' : 'Sheet ' + (bi + 1)) + ' of ' + bm.layout.length + ' · ' + bm.boardW + '×' + bm.boardH + 'mm</h4>'
        + '<div class="two"><div>' + _pjoBoardSvg(lay, bm.boardW, bm.boardH, 330, all) + _pjoLegend(lay, mjo.parts) + '</div><div><ol>' + seq.steps.map((s) => '<li>' + _pjoE(s) + '</li>').join('') + '</ol></div></div></div>'; }); });
  return h;
}
function _pjoHplBoards(mjo, parts) {
  const rows = (mjo.boards || []).filter((b) => /\bhpl\b/i.test([b.material, b.color].join(' ')));
  const byOrder = { laminate_first: 0, cut_first: 0 };
  parts.forEach((p) => { if (byOrder[p.hplOrder] != null) byOrder[p.hplOrder] += +p.qty || 1; });
  // Nothing on single boards (all the HPL is on assembled boards): no table, a "0 pcs" beside the real figure confused (Rommel, 2026-12-23).
  if (!rows.length && !byOrder.laminate_first && !byOrder.cut_first) return '';
  return '<table class="t"><tr><th>Board</th><th>Boards</th><th>Faces</th><th>HPL sheets</th></tr>'
    + rows.map((b) => `<tr><td>${_pjoE([b.material, b.color, b.thickness ? b.thickness + 'mm' : ''].filter(Boolean).join(' '))}</td><td>${_pjoE(b.boardsNeeded)}</td><td>${_pjoE(b.faces || '?')}</td><td>${(+b.boardsNeeded || 0) * (b.faces === 2 ? 2 : 1)}${(b.hplColors || []).map((x, i) => '<br><b>Side ' + 'AB'.charAt(i) + ':</b> ' + (+b.boardsNeeded || 0) + ' × ' + _pjoE(x)).join('')}</td></tr>`).join('')
    + '</table>'
    + `<p class="muted">Whole boards laminated before cutting: ${byOrder.laminate_first} pcs · cut pieces laminated after cutting: ${byOrder.cut_first} pcs.</p>`;
}
function _pjoBomSummary(mjo) {
  const sv = mjo.services || {};
  let h = '<table class="t"><tr><th>Boards</th><th>Size</th><th>Qty</th><th>Used</th></tr>'
    + (mjo.boards || []).map((b) => `<tr><td>${_pjoE([b.material, b.color, b.thickness ? b.thickness + 'mm' : ''].filter(Boolean).join(' '))}</td><td>${_pjoE(b.boardSize)}</td><td>${_pjoE(b.boardsNeeded)}</td><td>${_pjoE(b.utilizationPct)}%</td></tr>`).join('')
    + '</table>';
  if ((mjo.hardware || []).length)
    h += '<table class="t"><tr><th>Hardware</th><th>Cabinet</th><th>Qty</th><th>Unit</th></tr>'
      + mjo.hardware.map((x) => `<tr><td>${_pjoE(x.name)}</td><td>${_pjoE(x.cabinet || '')}</td><td>${_pjoE(x.qty)}</td><td>${_pjoE(x.unit)}</td></tr>`).join('') + '</table>';
  const tapes = sv.edgebandingByTape || [], ex = sv.extraServicesByName || [];
  h += '<table class="t"><tr><th>Service / consumable</th><th>Quantity</th></tr>'
    + `<tr><td>Cutting</td><td>${(+sv.cuttingLM || 0).toFixed(1)} lm${sv.hplCutLM ? ' (HPL ' + (+sv.hplCutLM).toFixed(1) + ')' : ''}</td></tr>`
    + `<tr><td>Edge banding</td><td>${(+sv.edgebandingLM || 0).toFixed(1)} lm</td></tr>`
    + tapes.map((t) => `<tr><td>&nbsp;&nbsp;tape — ${_pjoE(t.tape)}</td><td>${(+t.lm || 0).toFixed(1)} lm</td></tr>`).join('')
    + ex.map((s) => `<tr><td>${_pjoE(s.service)}</td><td>${_pjoE(s.qty)} ${_pjoE(s.unit)}</td></tr>`).join('')
    + `<tr><td>Holes</td><td>${_pjoE(sv.holeCount || 0)}</td></tr></table>`;
  return h;
}

// The job's files, from the quotation's folder. Commercial documents (quotation printouts, cost
// detail) are left out — production gets the drawings and lists, not the prices.
const PJO_SOURCE_LABEL = { customer_list: 'Customer cutting list', elevation: 'Elevation drawing', drawing: 'Source file (shop drawing / cutting list)', typed_list: 'Source file' };
// Files the office ticked "For production" on the quotation (Modcraft, 2026-12-19). The files are in
// Google Drive (Modcraft Quotations › <serial> › Attachments); quotation_files only lists them.
function pjoSerialRoot(s) { const m = String(s || '').match(/^(QT-(?:[WCMTX]\d{8}|\d{6}-\d{4}))/); return m ? m[1] : String(s || '').replace(/(\.R\d+)?(-\d+)?$/, ''); }
async function officeFiles(serial) {
  const s = pjoSerialRoot(serial); if (!s) return [];
  const { data, error } = await sb.from('quotation_files').select('label,name,drive_id,added_by_name,added_at')
    .eq('serial', s).eq('for_production', true).is('removed_at', null).order('added_at');
  if (error || !data) return [];
  return data.map((f) => ({ kind: 'From the office' + (f.label ? ' — ' + f.label : ''), name: f.name, label: f.label, by: f.added_by_name,
    url: 'https://drive.google.com/file/d/' + encodeURIComponent(f.drive_id) + '/view' }));
}
async function renderOfficeFiles(serial, host) {
  if (!host) return;
  let list = []; try { list = await officeFiles(serial); } catch (e) { list = []; }
  host.innerHTML = list.length ? '<div class="card"><h2>Files from the office</h2><p class="small">Drawings and references the office sent with this job. They open in Google Drive.</p>'
    + '<table class="comp-table"><thead><tr><th>File</th><th>Name</th><th>Added by</th></tr></thead><tbody>'
    + list.map((f) => '<tr><td>' + escapeHtml(f.label || '') + '</td><td><a href="' + escapeHtml(f.url) + '" target="_blank" rel="noopener">' + escapeHtml(f.name) + '</a></td><td class="small">' + escapeHtml(f.by || '') + '</td></tr>').join('')
    + '</tbody></table></div>' : '';
}
async function _pjoAttachments(mjo) {
  const office = mjo ? await officeFiles(mjo.serial).catch(() => []) : [];
  const folder = mjo && mjo.storageFolder;
  if (!folder) return office;
  const { data, error } = await sb.storage.from('quotations').list(folder, { limit: 100 });
  if (error || !data) return [];
  const out = [];
  data.forEach((f) => {
    const n = f.name, low = n.toLowerCase();
    let kind = '';
    if (low.includes('raw upload')) kind = PJO_SOURCE_LABEL[mjo.sourceKind] || 'Source file';
    else if (low.includes('shop drawing')) kind = 'Shop drawing';
    else if (low.includes('wufoo attachment') || low.includes('order attachment')) kind = 'Client order attachment';
    else if (/— bom\.html$/.test(low) || low.includes(' — bom')) kind = 'BOM report';
    if (kind) out.push({ kind, name: n, path: folder + '/' + n });
  });
  if (out.length) {
    const { data: urls } = await sb.storage.from('quotations').createSignedUrls(out.map((a) => a.path), 60 * 60 * 24 * 7);
    (urls || []).forEach((u, i) => { if (u && u.signedUrl) out[i].url = u.signedUrl; });
  }
  return office.concat(out);
}

async function printProcessJO(jobId, stageCode) {
  let job, components;
  try {
    [job, components] = await Promise.all([Data.getJob(jobId), Data.listComponents(jobId)]);
  } catch (e) { return toast('Could not load the job: ' + e.message, 'error'); }
  if (!joApproved(job)) return toast('This Job Order is not approved for the line yet — nothing to hand to the operators.', 'error');
  const w = window.open('', '_blank');
  if (!w) return toast('Pop-up blocked — allow pop-ups to print.', 'error');
  w.document.write('<p style="font-family:Arial">Preparing the process JO…</p>');

  const st = State.stageTypes.find((t) => t.code === stageCode);
  const label = st ? st.label : stageCode;
  const list = componentsForStage(components, stageCode, job).sort((a, b) => _pjoPartNo(a) - _pjoPartNo(b) || (a.seq_number - b.seq_number));
  // The layout the line cuts from: the adopted cutting plan (real boards, defects avoided) if a
  // supervisor adopted one, else the Modcraft layout the quotation was based on.
  let mjo = job.mother_jo || null;
  try {
    const ap = mjo ? await BoardsData.adoptedPlan(jobId) : null;
    if (ap && ap.result && Array.isArray(ap.result.groups)) mjo = Object.assign({}, mjo, { boards: ap.result.groups, _planVersion: ap.version });
  } catch (e) { /* keep the Modcraft layout */ }
  const refs = new Set(list.map((c) => _pjoPartNo(c) - 1));
  const partNos = new Set(list.map((c) => c.spec && c.spec.part).filter(Boolean));
  const parts = mjo ? (mjo.parts || []).concat(mjo.asmBoards || []).filter((p) => partNos.has(p.p)) : [];
  const attachments = mjo ? await _pjoAttachments(mjo) : [];

  const e = _pjoE, sp = (c) => c.spec || {};
  // Called as size(L, W); prints W × L (Rommel, 2026-10-26: operators read width first).
  // HPL pieces: the short build name (board colour + HPL) instead of the HPL colour alone.
  const hplNm = {}; ((mjo && mjo.parts) || []).forEach((p) => { if (p.hplName) hplNm[p.p] = p.hplName; });
  const matOf = (c) => hplNm[sp(c).part] || sp(c).material || '';
  const size = (a, b) => (a && b ? b + ' × ' + a : '—');
  const cutting = stageCode === 'CUT' || stageCode === 'SCUT';
  const edge = stageCode === 'EBA' || stageCode === 'EBB' || stageCode === 'MEB' || stageCode === 'LIP';
  const hpl = stageCode === 'HPL' || stageCode === 'CURE' || stageCode === 'MHPL';
  const asmStage = stageCode === 'HCUT' || stageCode === 'AHPL' || stageCode === 'ACUR' || stageCode === 'HCUR' || stageCode === 'HTRM';
  const asmOf = {}, glueWith = {}; [].concat((mjo && mjo.parts) || [], (mjo && mjo.asmBoards) || []).forEach((p) => {
    if (p.asm && p.asm.hpl) asmOf[p.p] = p.asm.hpl;
    // Gluing: one line per assembled component, naming the two components (Modcraft, 2026-12-22).
    if (p.asm && p.asm.mode === 'board') glueWith[p.p] = 'glue 2 whole boards = ' + p.asm.total + 'mm';
    else if (p.asm && p.asm.with && p.asm.layer === 1) glueWith[p.p] = 'glue ' + p.p + ' + ' + p.asm.with + ' = ' + p.asm.total + 'mm';
  });
  const asmHplText = (c) => { const a = asmOf[sp(c).part]; return a ? a.fin + (a.finB ? ' / ' + a.finB : '') + ' · ' + a.faces + 'F' : ''; };
  const groove = stageCode === 'GRV';
  // Tapering / routering / board glue-up (2026-10-16): the Modcraft Job Order names the priced
  // service on each piece (spec.services), so the operator sees exactly which work it needs.
  const svcStage = stageCode === 'TPR' || stageCode === 'RTR' || stageCode === 'GLU';
  const svcRe = stageCode === 'TPR' ? /taper/i : stageCode === 'GLU' ? /board\s*assembl/i : /rout/i;
  const svcText = (c) => (Array.isArray(sp(c).services) ? sp(c).services : []).filter((x) => svcRe.test(x.service || ''))
    .map((x) => x.service + (x.side ? ' — along ' + x.side : '') ).join('; ');

  const rowNo = new Map(pjoPrintOrder(components, stageCode, job).map((c, i) => [c.id, i + 1]));
  let pjoNo = '';
  try { const { data } = await sb.from(T('process_jos')).select('pjo_no').eq('job_id', jobId).eq('stage_code', stageCode).maybeSingle(); pjoNo = (data && data.pjo_no) || ''; } catch (e2) {}
  const cols = [['#', (c) => '<b>' + (rowNo.get(c.id) || '') + '</b>'], ['Scan code', (c) => '<span class="mono">' + e(c.scan_code || c.full_barcode_id) + '</span>'],
                ['Part', (c) => '<b>' + e(sp(c).part || c.part_code) + '</b>'],
                ['Name', (c) => e(sp(c).name || c.component_code)]];
  if (cutting) cols.push(['Material', (c) => e(matOf(c))], ['Th', (c) => e(sp(c).thickness || '')],
    ['Cut W × L', (c) => '<b>' + size(sp(c).cutL, sp(c).cutW) + '</b>'],
    ['Grain', (c) => e(sp(c).grain || '')], ['Special', (c) => '<b>' + e(sp(c).special || '') + '</b>']);
  else if (edge) cols.push(['Finished W × L', (c) => '<b>' + size(sp(c).L, sp(c).W) + '</b>'],
    ['Edges', (c) => '<b>' + e(pjoEbtLS(sp(c))) + '</b>'],
    // Only some edges by hand (Modcraft, 2026-12-16): the sheet names them; no side = all of Edges.
    ...(stageCode === 'MEB' ? [['By hand', (c) => '<b>' + e((Array.isArray(sp(c).services) ? sp(c).services : []).filter((x) => new RegExp('manual *edge', 'i').test(x.service || '') && x.side).map((x) => x.side).join(' + ') || 'all') + '</b>']] : []),
    [stageCode === 'LIP' ? 'HPL' : 'Tape', (c) => e(sp(c).tape || '') + (sp(c).tapeMm ? ' (' + sp(c).tapeMm + 'mm)' : '')]);
  else if (groove) cols.push(['Finished W × L', (c) => '<b>' + size(sp(c).L, sp(c).W) + '</b>'],
    ['Material', (c) => e(matOf(c))], ['Grooving', (c) => '<b>' + e(sp(c).grooving || '') + '</b>'],
    ['Grain', (c) => e(sp(c).grain || '')]);
  else if (svcStage) cols.push(['Finished W × L', (c) => '<b>' + size(sp(c).L, sp(c).W) + '</b>'],
    ['Material', (c) => e(matOf(c))], ['Th', (c) => e(sp(c).thickness || '')],
    ['Work', (c) => '<b>' + e((stageCode === 'GLU' && glueWith[sp(c).part]) || svcText(c) || (stageCode === 'GLU' ? 'glue to its panel' : '')) + '</b>'], ['Grain', (c) => e(sp(c).grain || '')]);
  else if (stageCode === 'AHPL' || stageCode === 'ACUR') cols.push(['Board W × L', (c) => '<b>' + size(sp(c).L, sp(c).W) + '</b>'], ['HPL', (c) => '<b>' + e(asmHplText(c)) + '</b>']);
  else if (asmStage) cols.push(['Finished W × L', (c) => '<b>' + size(sp(c).L, sp(c).W) + '</b>'], ['HPL cut W × L', (c) => (stageCode === 'HCUT' ? '<b>' + size(sp(c).cutL, sp(c).cutW) + '</b>' : size(sp(c).cutL, sp(c).cutW))],
    ['HPL', (c) => '<b>' + e(asmHplText(c)) + '</b>']);
  else if (hpl) cols.push(['Material', (c) => e(asmHplText(c) ? asmHplText(c) + ' on glued board' : matOf(c))], ['Size', (c) => size(sp(c).cutL || sp(c).L, sp(c).cutW || sp(c).W)],
    ...(list.some((c) => asmHplText(c)) ? [['Laminate on', (c) => (asmHplText(c) ? 'finished ' + size(sp(c).L, sp(c).W) : 'cut piece')]] : []),
    ['Order', (c) => e(sp(c).hplOrder === 'laminate_first' ? 'whole board, before cutting' : 'after cutting')]);
  else cols.push(['Finished W × L', (c) => size(sp(c).L, sp(c).W)], ['Material', (c) => e(matOf(c))]);
  // The client's notes and the groove position (e.g. 'groove: 1W … not at ebt side') travel with each piece.
  if (list.some((c) => sp(c).remark)) cols.push(['Remarks', (c) => '<span style="font-size:9.5px">' + e(sp(c).remark || '') + '</span>']);
  // One tick box per working day — a piece is ticked on the day it was actually done.
  for (let d = 1; d <= PJO_DAYS; d++) cols.push(['D' + d, () => '<span class="box"></span>']);

  const table = (rows) => '<table class="t pieces"><tr>' + cols.map((k) => '<th>' + k[0] + '</th>').join('') + '</tr>'
    + rows.map((c) => '<tr>' + cols.map((k) => '<td>' + k[1](c) + '</td>').join('') + '</tr>').join('') + '</table>';

  let pieces;
  if (cutting) {
    const groups = {}, order = [];
    list.forEach((c) => { const b = sp(c).board || 'Not on a board layout'; if (!groups[b]) { groups[b] = []; order.push(b); } groups[b].push(c); });
    pieces = order.map((b) => '<h4>' + e(b) + ' — ' + groups[b].length + ' pcs</h4>' + table(groups[b])).join('');
  } else pieces = table(list);

  const days = '<table class="t days"><tr><th>Day</th><th>Date</th><th>Pieces done</th><th>Operator</th><th>Machine</th><th>Hours</th><th>Remarks</th><th>Supervisor</th></tr>'
    + Array.from({ length: PJO_DAYS }, (_, i) => `<tr><td><b>D${i + 1}</b></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`).join('')
    + '</table>';

  let attach = '';
  if (!mjo) attach = '<p class="warn">This job was not released from a Modcraft Job Order, so no layouts or files are attached.</p>';
  else {
    if (cutting) attach += '<h3>Cutting layout</h3>' + _pjoCuttingLayout(mjo, refs);
    if (stageCode === 'TRM') {
      // Assembled boards are cut here for the first time, so they need their layout (Rommel, 2026-12-22).
      // Assembled components are only trimmed. Always the Job Order's own layout: a re-plan around defects
      // is made per raw board, before the two are glued.
      const jo0 = job.mother_jo, whole = new Set(parts.filter((p) => p.asm && p.asm.mode === 'whole' && p.asm.layer === 1).map((p) => p.ref));
      const abOf = (bm) => (jo0.asmBoards || []).find((a) => (a.refs || []).some((r) => (bm.layout || []).some((lay) => lay.some((q) => q.ref === r))));
      const lay = whole.size ? _pjoCuttingLayout(jo0, whole, (bm) => { const a = abOf(bm); return a ? 'Assembled board ' + a.p + ' · ' + a.thickness + 'mm · ' + a.material + (a.asm && a.asm.hpl ? ' · ' + a.asm.hpl.fin + (a.asm.hpl.finB ? ' / ' + a.asm.hpl.finB : '') + ' ' + a.asm.hpl.faces + 'F' : '') : 'Assembled board'; }) : '';
      if (lay) attach += '<h3>Cutting layout — assembled boards</h3>' + lay;
    }
    if (stageCode === 'HCUT' || stageCode === 'LIP') attach += '<h3>HPL cutting layout</h3>' + (_pjoHplCutLayout(mjo) || '<p class="muted">No cut HPL in this Job Order.</p>');
    if (asmStage || (hpl && (mjo.asmHpl || []).length)) attach += '<h3>HPL on assembled boards</h3>' + _pjoAsmHpl(mjo, parts);
    if (edge) attach += '<h3>' + (stageCode === 'LIP' ? 'Lipping' : 'Edge-banding') + ' layout</h3>' + _pjoEdgeLayout(mjo, parts);
    if (stageCode === 'DRL') attach += '<h3>Boring schedule</h3>' + _pjoBoringSchedule(mjo, parts);
    const hplB = hpl ? _pjoHplBoards(mjo, parts) : '';
    if (hplB) attach += '<h3>HPL boards</h3>' + hplB;
    attach += '<h3>BOM summary (whole job)</h3>' + _pjoBomSummary(mjo);
    attach += '<h3>Attached files</h3>' + (attachments.length
      ? '<table class="t"><tr><th>File</th><th>Name</th></tr>' + attachments.map((a) => `<tr><td>${e(a.kind)}</td><td>${a.url ? `<a href="${e(a.url)}" target="_blank">${e(a.name)}</a>` : e(a.name)}</td></tr>`).join('') + '</table>'
        + '<p class="muted">Links open the file (valid 7 days from printing). Print them from there.</p>'
      : '<p class="muted">No drawings or source files were saved with this quotation.</p>');
  }

  w.document.open();
  w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>' + e(job.job_code + ' — ' + label) + '</title><style>'
    + '@page{size:A4 landscape;margin:9mm}body{font-family:Arial,Helvetica,sans-serif;color:#111;background:#fff;margin:14px;font-size:10.5px}'
    + 'h1{font-size:16px;margin:0}h3{font-size:13px;margin:16px 0 6px;border-bottom:1px solid #999;padding-bottom:2px}h4{font-size:11px;margin:10px 0 4px}'
    + '.sub{color:#444;margin:3px 0 10px}.muted{color:#666}.warn{color:#9a3412;font-weight:bold}'
    + 'table.t{border-collapse:collapse;width:100%;margin-bottom:6px}.t th,.t td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}.t th{background:#eee}'
    + '.pieces td:nth-last-child(-n+' + PJO_DAYS + '),.pieces th:nth-last-child(-n+' + PJO_DAYS + '){width:24px;text-align:center}'
    + '.days td{height:22px}.mono{font-family:monospace;font-size:9.5px}.box{display:inline-block;width:12px;height:12px;border:1px solid #333}'
    + '.blk{page-break-inside:avoid;break-inside:avoid;margin-bottom:8px}.two{display:grid;grid-template-columns:auto 1fr;gap:14px}.two ol{margin:0 0 0 16px;padding:0}'
    + '.edges{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.edge{display:flex;gap:6px;align-items:center;border:1px solid #ccc;padding:4px;break-inside:avoid}'
    + '.sign{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-top:16px}.sign div{border-top:1px solid #333;padding-top:3px;color:#555}'
    + '@media print{.noprint{display:none}}</style></head><body>'
    + '<div class="noprint" style="margin-bottom:8px"><button onclick="window.print()">Print</button></div>'
    + '<h1>Process JO ' + (pjoNo ? '<span class="mono" style="font-size:15px">' + e(pjoNo) + '</span> ' : '') + '— ' + e(label) + ' (' + e(stageCode) + ')</h1>'
    + (isTestJob(job) ? '<div style="background:#dc2626;color:#fff;font:700 13px Arial;padding:6px 10px;margin:4px 0;letter-spacing:.06em">TEST JOB — NOT FOR PRODUCTION</div>' : '')
    + '<div class="sub">Job <b>' + e(job.job_code) + '</b> · mother JO ' + e(mjo ? mjo.joNumber : '—') + ' · quotation ' + e(job.quotation_serial || '—')
    + ' · ' + e(job.destination_company || '') + ' · <b>' + list.length + '</b> piece' + (list.length === 1 ? '' : 's') + ' of ' + components.length
    + ' · issued ' + e(new Date().toLocaleDateString()) + (State.me ? ' by ' + e(State.me.name || State.me.email) : '') + '</div>'
    + '<h3>Pieces — tick the day each piece was done (D1–D' + PJO_DAYS + ')</h3>' + pieces
    + '<h3>Daily log</h3>' + days
    + attach
    + '<p class="muted" style="margin-top:10px">Return this sheet to the production office at the end of each day. It is encoded in PMES (job → 4 Production → Encode sheet) row by row, by the numbers in the # column.</p>'
    + '<div class="sign"><div>Prepared by</div><div>Received by (operator)</div><div>Completed / date</div><div>Checked by</div></div>'
    + '<div class="sign"><div>Encoded in PMES by</div><div>Encoded on (date)</div><div></div><div></div></div>'
    + '</body></html>');
  w.document.close();
}


/* ---- Encode a returned process JO (Phase 5, 2026-10-29) ----
   No scanner yet: operators tick the printed sheet (D1–D6 per piece) and office staff (supervisor
   and above as backup) encode it here, one day at a time, in the same row order as the paper. Saved through
   pmes_component_mark_paper: recorded as 'paper', on the day ticked, with the operators written. */
async function openEncodeSheet(jobId, stageCode) {
  let job, components, done = [], pjo = null;
  try {
    [job, components] = await Promise.all([Data.getJob(jobId), Data.listComponents(jobId)]);
    const [d, p] = await Promise.all([
      sb.from('pmes_component_done').select('component_id,done_at,via,operators').eq('job_id', jobId).eq('stage_code', stageCode),
      sb.from(T('process_jos')).select('pjo_no,operators').eq('job_id', jobId).eq('stage_code', stageCode).maybeSingle()]);
    done = d.data || []; pjo = p.data || null;
  } catch (e) { return toast('Could not load the sheet: ' + e.message, 'error'); }
  const doneMap = new Map(done.map((x) => [x.component_id, x]));
  const rows = pjoPrintOrder(components, stageCode, job);
  const st = State.stageTypes.find((t) => t.code === stageCode);
  const left = rows.filter((c) => !doneMap.has(c.id) && c.status !== 'scrapped' && c.hold !== 'reject_pending').length;
  const today = new Date(); const iso = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  State.encodeCtx = { jobId, stageCode };
  openSheet(`<div class="sheet-title">Encode returned sheet — ${escapeHtml((pjo && pjo.pjo_no) || stageCode)} · ${escapeHtml(st ? st.label : stageCode)}</div>
    <p class="small" style="margin-bottom:10px;">Tick the rows the operator ticked for <strong>one day</strong>, then save. Do the next day the same way. ${left} of ${rows.length} pieces still to do.</p>
    <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;">
      <div><label class="field-label">Day on the sheet</label><input type="date" id="encDate" value="${iso}" max="${iso}" style="width:100%;min-height:44px;padding:8px 10px;border:1.5px solid var(--border);border-radius:10px;font:inherit;background:#fff;"></div>
      <div><label class="field-label">Operator(s) written on the sheet</label><input type="text" id="encOps" placeholder="Names, comma separated" value="${escapeHtml(((pjo && pjo.operators) || []).join(', '))}"></div>
    </div>
    <label style="display:flex;gap:8px;align-items:center;margin:10px 0 6px;font-size:13px;"><input type="checkbox" onchange="document.querySelectorAll('.enc-pc:not(:disabled)').forEach((x)=>{x.checked=this.checked;});encCount()"> Tick every row still to do</label>
    <div style="max-height:46vh;overflow:auto;border:1px solid var(--border);border-radius:8px;">
    <table class="comp-table"><thead><tr><th>#</th><th>Scan code</th><th>Part</th><th>Name</th><th style="text-align:center">Done</th></tr></thead><tbody>
    ${rows.map((c, i) => { const d = doneMap.get(c.id), sp = c.spec || {}, blocked = c.status === 'scrapped' || c.hold === 'reject_pending';
      return `<tr><td><strong>${i + 1}</strong></td><td class="mono small">${escapeHtml(c.scan_code || c.full_barcode_id || '')}</td><td>${escapeHtml(sp.part || c.part_code || '')}</td><td class="small">${escapeHtml(sp.name || c.component_code || '')}</td>
        <td style="text-align:center">${d ? '<span class="small" title="' + escapeHtml((d.via || '') + (d.operators ? ' · ' + d.operators.join(', ') : '')) + '">✓ ' + fmtDate(d.done_at) + '</span>'
          : blocked ? '<span class="small">' + (c.status === 'scrapped' ? 'scrapped' : 'rejected') + '</span>'
          : `<input type="checkbox" class="enc-pc" value="${c.id}" onchange="encCount()" style="width:20px;height:20px;">`}</td></tr>`; }).join('')}
    </tbody></table></div>
    <button class="btn primary block" id="encSave" style="margin-top:12px;" onclick="encSave()">Save 0 pieces</button>`);
}
function encCount() { const n = document.querySelectorAll('.enc-pc:checked').length, b = document.getElementById('encSave'); if (b) b.textContent = 'Save ' + n + ' piece' + (n === 1 ? '' : 's'); }
async function encSave() {
  const c = State.encodeCtx; if (!c) return;
  const ids = Array.from(document.querySelectorAll('.enc-pc:checked')).map((x) => x.value);
  if (!ids.length) return toast('Tick the rows the operator ticked for that day.', 'error');
  const day = document.getElementById('encDate').value, ops = document.getElementById('encOps').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!day) return toast('Enter the day on the sheet.', 'error');
  if (!ops.length) return toast('Enter the operator(s) written on the sheet.', 'error');
  const b = document.getElementById('encSave'); if (b) { b.disabled = true; b.textContent = 'Saving…'; }
  try {
    const { data, error } = await sb.rpc('pmes_component_mark_paper', { p_components: ids, p_stage: c.stageCode, p_done_on: day, p_operators: ops });
    if (error) throw error;
    const sk = (data && data.skipped) || [];
    toast((data ? data.marked : ids.length) + ' piece(s) encoded for ' + day + (sk.length ? ' · ' + sk.length + ' skipped' : '') + '.', 'success');
    closeSheet(); render();
  } catch (e) {
    toast('Could not save: ' + e.message, 'error'); if (b) { b.disabled = false; encCount(); }
  }
}
