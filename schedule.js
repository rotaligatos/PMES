/* --------------------------- Schedule (Piece 3) ---------------------------
   Pure functions, no DOM, no network — so they can be tested in Node.

   A job's LOAD per process comes from the Modcraft Job Order copied at release
   (job.mother_jo), in the unit each process is measured in:
     CUT/SCUT  cutting lm (split by pieces routed to each)
     EBA/EBB/MEB  edge-banding lm (split by pieces routed to each)
     HPL/MHPL  boards of HPL material (split by pieces routed to each)
     GRV       grooving lm (the per-lm services whose name says grooving)
     TPR/RTR/GLU  tapering / routering / board-assembly lm (by service name)
     DRL       holes
     everything else  pieces
   A job with no mother JO (hand-made) is loaded in pieces on every process.
   Confirmed actual output (Piece 2, in pieces) reduces the remaining load in
   proportion to pieces done.

   Forward scheduling: jobs in approval order, each job's processes in route
   order; a process is one resource per company, so a job waits for the
   process to be free AND for its own previous process to finish. Days on a
   process = remaining load ÷ daily capacity (rounded up, at least 1 when
   there is any load). Sundays are skipped; Saturdays too on a 5-day week.
   Nothing is stored — it is recomputed from what the JOs and the outputs say.
   --------------------------------------------------------------------------- */
(function (root) {
  const PIECE_STAGES = { ASM: 1, QC: 1, PACK: 1, CURE: 1, GCR: 1, ACUR: 1, HCUR: 1, HTRM: 1 };

  function stageLoad(job, components, stages) {
    const mjo = job.mother_jo || null;
    const out = {};
    const routedCount = (code) => components.filter((c) => Array.isArray(c.route) && c.route.length ? c.route.includes(code) : true).length;
    stages.forEach((s) => { out[s.stage_code] = { qty: routedCount(s.stage_code), unit: 'pieces', pieces: routedCount(s.stage_code) }; });
    if (!mjo) return out;
    const sv = mjo.services || {};
    const parts = mjo.parts || [];
    const partPieces = (p) => Math.max(1, parseInt(p.qty, 10) || (Array.isArray(p.barcodes) ? p.barcodes.length : 1));
    const piecesOn = (code) => parts.reduce((n, p) => n + ((p.route || []).includes(code) ? partPieces(p) : 0), 0);
    const share = (codes, total, code) => {
      const all = codes.reduce((n, c) => n + piecesOn(c), 0);
      return all ? total * piecesOn(code) / all : 0;
    };
    const set = (code, qty, unit) => { if (out[code]) { out[code].qty = Math.round(qty * 100) / 100; out[code].unit = unit; } };
    ['CUT', 'SCUT'].forEach((c) => set(c, share(['CUT', 'SCUT'], Math.max(0, (sv.cuttingLM || 0) - (sv.hplCutLM || 0)), c), 'lm'));
    if (out.HCUT) set('HCUT', sv.hplCutLM || 0, 'lm');   // HPL cut for assembled boards (2026-12-22)
    ['EBA', 'EBB', 'MEB'].forEach((c) => set(c, share(['EBA', 'EBB', 'MEB'], sv.edgebandingLM || 0, c), 'lm'));
    const hplBoards = (mjo.boards || []).filter((b) => /\bhpl\b/i.test((b.material || '') + ' ' + (b.color || ''))).reduce((n, b) => n + (b.boardsNeeded || 0), 0);
    // Assembled boards with HPL are counted from the Job Order's own list (jo.asmHpl), not from the raw boards.
    const asmH = mjo.asmHpl || [], asmBoards = (mode) => asmH.filter((g) => g.mode === mode).reduce((n, g) => n + (Number(g.boards) || 0), 0);
    if (!asmH.length) ['HPL', 'MHPL'].forEach((c) => set(c, share(['HPL', 'MHPL'], hplBoards, c), 'boards'));
    else {
      const on = (code) => parts.reduce((n, p) => n + (p.hpl && (p.route || []).includes(code) ? partPieces(p) : 0), 0), all = on('HPL') + on('MHPL');
      set('HPL', all ? hplBoards * on('HPL') / all : 0, 'boards');
      set('MHPL', (all ? hplBoards * on('MHPL') / all : 0) + asmBoards('comp'), 'boards');
      set('AHPL', asmBoards('whole'), 'boards');
    }
    const grv = (sv.extraServicesByName || []).filter((x) => /groov/i.test(x.service || '')).reduce((n, x) => n + (Number(x.qty) || 0), 0);
    if (out.GRV) set('GRV', grv, 'lm');
    const lmOf = (re, not) => (sv.extraServicesByName || []).filter((x) => re.test(x.service || '') && !(not && not.test(x.service || ''))).reduce((n, x) => n + (Number(x.qty) || 0), 0);
    if (out.TPR) set('TPR', lmOf(/taper/i), 'lm');
    if (out.RTR) set('RTR', lmOf(/rout/i, /groov/i), 'lm');
    if (out.GLU) set('GLU', lmOf(/board\s*assembl/i), 'lm');
    if (out.LIP) set('LIP', lmOf(/^(hpl\s+)?lipping$/i), 'lm');
    if (out.DRL) set('DRL', sv.holeCount || 0, 'holes');
    return out;
  }

  function addWorkDays(date, days, workdaysPerWeek) {
    const d = new Date(date.getTime());
    let left = days;
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      const wd = d.getDay();
      if (wd === 0 || (workdaysPerWeek <= 5 && wd === 6)) continue;
      left -= 1;
    }
    return d;
  }
  function nextWorkDay(date, workdaysPerWeek) {
    const d = new Date(date.getTime());
    while (d.getDay() === 0 || (workdaysPerWeek <= 5 && d.getDay() === 6)) d.setDate(d.getDate() + 1);
    return d;
  }

  /* jobs: [{ job, stages:[{stage_code, sequence_index, status}], components, outputs, doneByStage? }]
     capacity: { [stage_code]: { daily_capacity, unit, workdays_per_week, shifts_per_day } }
     opts.dayInfo(date) -> { working, shifts } — the plant's work calendar (2026-09-28: shifts change week to week,
     holidays and rest days are off unless approved). A day's capacity = daily_capacity ÷ shifts_per_day × that day's shifts.
     Without dayInfo: Sundays off (and Saturdays on a 5-day week), daily_capacity every working day.
     doneByStage (pieces ticked done per process) replaces confirmed output when given.
     Returns { rows:[{job_code, stage_code, load, unit, remaining, days, start, end, note}], byStage:{code:{days, jobs}} } */
  function forwardSchedule(jobs, capacity, startDate, opts) {
    const dayInfo = (opts && opts.dayInfo) || null;
    const start = pbDay(startDate || new Date());
    const stageFree = {}, rows = [], byStage = {};
    const MAXD = 370;
    const dayCap = (cap, d) => {
      if (dayInfo) { const di = dayInfo(d) || {}; if (!di.working) return 0; const per = cap.shifts_per_day > 0 ? cap.daily_capacity / cap.shifts_per_day : cap.daily_capacity; return per * (di.shifts || 1); }
      const wk = cap.workdays_per_week || 6, wd = d.getDay();
      return wd === 0 || (wk <= 5 && wd === 6) ? 0 : cap.daily_capacity;
    };
    const ordered = jobs.slice().sort((a, b) => String(a.job.jo_approved_at || '').localeCompare(String(b.job.jo_approved_at || '')));
    ordered.forEach((j) => {
      const load = stageLoad(j.job, j.components, j.stages);
      // Flow (2026-09-29): a process may start the day the process before it STARTS (pieces move on as they are
      // finished) but cannot finish before it. Lamination (HPL/MHPL) needs 24 h of curing: what follows it starts the
      // day after lamination's first day and finishes no earlier than the day after lamination's last day.
      // CURE is that wait, so it takes no days of its own.
      let prevStart = start, prevEnd = start, afterLam = false;
      // Cutting and Special cutting can be done in either order (2026-09-29): neither waits for the other; both follow what
      // came before them, and the next process follows the pair (earliest start, latest finish).
      const PAIR = { CUT: 1, SCUT: 1 }; let pairBase = null, pairSt = null, pairEn = null;
      const nextDay = (x) => { const y = new Date(x.getTime()); y.setDate(y.getDate() + 1); return y; };
      j.stages.slice().sort((a, b) => a.sequence_index - b.sequence_index).forEach((s) => {
        const l = load[s.stage_code] || { qty: 0, unit: 'pieces', pieces: 0 };
        const done = j.doneByStage ? (j.doneByStage[s.stage_code] || 0)
          : (j.outputs || []).filter((o) => o.stage_id === s.id && o.status === 'confirmed').reduce((n, o) => n + o.pieces, 0);
        const frac = l.pieces ? Math.min(1, done / l.pieces) : 0;
        const remaining = s.status === 'complete' ? 0 : Math.round(l.qty * (1 - frac) * 100) / 100;
        const cap = capacity[s.stage_code];
        if (PAIR[s.stage_code]) { if (!pairBase) pairBase = { prevStart, prevEnd, afterLam }; else { prevStart = pairBase.prevStart; prevEnd = pairBase.prevEnd; afterLam = pairBase.afterLam; } }
        else if (pairBase) { if (pairSt) { prevStart = pairSt; prevEnd = pairEn; afterLam = false; } else { prevStart = pairBase.prevStart; prevEnd = pairBase.prevEnd; afterLam = pairBase.afterLam; } pairBase = pairSt = pairEn = null; }
        let days = 0, note = '', st = null, en = null;
        if (s.stage_code === 'CURE') note = 'covered by the 24-hour lamination cure';
        else if (s.stage_code === 'ACUR' || s.stage_code === 'HCUR') note = 'covered by the 24-hour lamination cure';
        else if (s.stage_code === 'GCR') note = 'covered by the 24-hour glue cure';   // Board Assembly: 24 h, same rule as lamination (Rommel, 2026-12-22)
        else if (remaining <= 0) note = s.status === 'complete' ? 'done' : 'nothing to do';
        else if (!cap || !(cap.daily_capacity > 0)) note = 'no capacity set — not scheduled';
        else if (cap.unit !== l.unit) note = 'capacity is in ' + cap.unit + ', load is in ' + l.unit + ' — set capacity in ' + l.unit;
        else {
          // A day is filled up to the process's capacity: what an earlier Job Order left unused on a day
          // is taken by the next one the same day (2026-09-29). A Job Order's next process follows the flow rule above.
          const used = stageFree[s.stage_code] = stageFree[s.stage_code] || {};
          const d = afterLam ? nextDay(prevStart) : new Date(prevStart.getTime());
          const mustEnd = afterLam ? nextDay(prevEnd) : prevEnd;
          let left = remaining, guard = 0;
          while (left > 1e-9 && guard++ < MAXD) {
            const k = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
            const c = dayCap(cap, d) - (used[k] || 0);
            if (c > 1e-9) { const take = Math.min(c, left); used[k] = (used[k] || 0) + take; if (!st) st = new Date(d); en = new Date(d); days++; left -= take; }
            if (left > 1e-9) d.setDate(d.getDate() + 1);
          }
          if (left > 1e-9) { note = 'no working days found in the next year — check the work calendar'; st = en = null; days = 0; }
          else { if (en < mustEnd) en = new Date(mustEnd.getTime());
            prevStart = new Date(st); prevEnd = new Date(en); afterLam = s.stage_code === 'HPL' || s.stage_code === 'MHPL' || s.stage_code === 'AHPL' || s.stage_code === 'GLU';   // glued boards cure 24 h too
            if (PAIR[s.stage_code]) { if (!pairSt || st < pairSt) pairSt = new Date(st); if (!pairEn || en > pairEn) pairEn = new Date(en); }
            byStage[s.stage_code] = byStage[s.stage_code] || { days: 0, jobs: 0 }; byStage[s.stage_code].days += days; byStage[s.stage_code].jobs += 1; }
        }
        rows.push({ job_code: j.job.job_code, job_id: j.job.id, stage_code: s.stage_code, load: l.qty, unit: l.unit, remaining, days, start: st, end: en, note });
      });
    });
    return { rows, byStage, start };
  }
  function pbDay(x) { const d = new Date(x); d.setHours(0, 0, 0, 0); return d; }

  root.PmesSchedule = { stageLoad, forwardSchedule, addWorkDays, nextWorkDay };
})(typeof window !== 'undefined' ? window : globalThis);
if (typeof module !== 'undefined') module.exports = globalThis.PmesSchedule;
