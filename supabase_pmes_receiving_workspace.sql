-- PMES Receiving workspace (2026-12-03) — migration pmes_receiving_workspace
-- 1. Receiving (role materials) lands on its own workspace; supervisors and up get it in More.
-- 2. Client-supplied lines with no details on the quotation are kept and flagged (were skipped).
-- 3. Client Material Receiving Slip number per job (CMR-YYMMDD-NNN), assigned on first print.

-- 1. role defaults: same as before except the Receiving lines
create or replace function public.pmes_role_defaults(p_role text)
returns jsonb language plpgsql immutable as $fn$
declare r int := case p_role when 'admin' then 40 when 'manager' then 30 when 'supervisor' then 20
    when 'production_engineer' then 18 when 'shift_head' then 15 when 'operator' then 10 when 'staff' then 5 when 'materials' then 5
    when 'qa' then 1 when 'qa_supervisor' then 1 when 'qa_manager' then 1 else 0 end;
  q int := case p_role when 'admin' then 9 when 'qa_manager' then 3 when 'qa_supervisor' then 2 when 'qa' then 1 else 0 end;
  tabs jsonb; more jsonb := '[]'::jsonb; home text;
begin
  tabs := case p_role
    when 'operator' then '["scan","mywork"]'
    when 'materials' then '["receiving"]'
    when 'staff' then '["mywork","jobs","more"]'
    when 'shift_head' then '["mywork","jobs","schedule","more"]'
    when 'production_engineer' then '["mywork","jobs","schedule","more"]'
    when 'supervisor' then '["mywork","jobs","scan","schedule","more"]'
    when 'qa' then '["mywork","jobs","scan","more"]'
    when 'qa_supervisor' then '["mywork","jobs","scan","more"]'
    when 'qa_manager' then '["mywork","jobs","scan","more"]'
    else '["mywork","jobs","scan","schedule","more"]' end::jsonb;
  if r >= 20 or q >= 2 then more := more || '"dashboard"'; end if;
  if r >= 20 then more := more || '"receiving"'; end if;
  if p_role not in ('operator','materials') then more := more || '"materials"'; end if;
  if r >= 20 then more := more || '["intake","excess"]'::jsonb; end if;
  if r >= 30 then more := more || '["ie","settings"]'::jsonb; end if;
  home := case when p_role = 'operator' then 'scan' when p_role = 'materials' then 'receiving'
               when p_role in ('shift_head','production_engineer') then 'schedule' else 'mywork' end;
  return jsonb_build_object('tabs', tabs, 'more', more, 'home', home, 'actions', jsonb_build_object(
    'receive_materials', p_role = 'materials' or r >= 20,
    'qa_inspect', q >= 1,
    'jo_check', p_role in ('staff','supervisor','manager','admin'),
    'jo_approve', r >= 20,
    'jo_return', r >= 20,
    'schedule_plan', r >= 18,
    'schedule_approve', r >= 20,
    'handout_pjo', r >= 20,
    'mark_pieces', r >= 10,
    'encode_paper', p_role = 'staff' or r >= 20,
    'reject_verify', r >= 20,
    'handoff', q >= 1));
end $fn$;

-- 2. blank client lines: keep them, flagged
alter table public.pmes_client_materials add column if not exists details_missing boolean not null default false;

create or replace function public.pmes_client_materials_seed(p_job uuid)
returns integer language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $fn$
declare s jsonb; n int := 0; r jsonb; i int := 0; txt text;
begin
  if exists(select 1 from public.pmes_client_materials where job_id=p_job and source='quotation') then return 0; end if;
  select qs.state into s from public.pmes_production_jobs j join public.quotation_states qs on qs.serial=j.quotation_serial where j.id=p_job;
  if s is null or not coalesce((s->>'clientSupplyMat')::boolean,false) then return 0; end if;
  for r in select * from jsonb_array_elements(coalesce(s->'clientSupplyMatList','[]'::jsonb)) loop
    i := i + 1;
    txt := btrim(concat_ws(' · ', nullif(btrim(r->>'type'),''), nullif(btrim(r->>'brand'),''), nullif(btrim(r->>'color'),''),
             nullif(btrim(r->>'size'),''), nullif(btrim(r->>'thickness'),''), nullif(btrim(r->>'texture'),'')));
    insert into public.pmes_client_materials(job_id,line_no,item,qty_expected,unit,source,details_missing)
    values (p_job, i, coalesce(nullif(txt,''), 'Client material — details missing on the quotation'),
            nullif(r->>'qty','')::numeric, 'pcs', 'quotation',
            coalesce(nullif(btrim(r->>'type'),''), nullif(btrim(r->>'color'),'')) is null);
    n := n + 1;
  end loop;
  return n;
end $fn$;

-- 3. CMR number
alter table public.pmes_production_jobs add column if not exists cmr_no text unique;
create sequence if not exists public.pmes_cmr_seq;

create or replace function public.pmes_cmr_assign(p_job uuid)
returns text language plpgsql security definer set search_path = public as $fn$
declare v text;
begin
  if not public.pmes_allow('receive_materials', coalesce(public.pmes_role(),'') = 'materials' or public.pmes_rank() >= 20) then
    raise exception 'Only Receiving (or a supervisor and above) may issue a Client Material Receiving Slip.';
  end if;
  select cmr_no into v from public.pmes_production_jobs where id = p_job for update;
  if not found then raise exception 'Job not found.'; end if;
  if v is null then
    v := 'CMR-' || to_char(now() at time zone 'Asia/Manila', 'YYMMDD') || '-' || lpad(nextval('public.pmes_cmr_seq')::text, 3, '0');
    update public.pmes_production_jobs set cmr_no = v where id = p_job;
  end if;
  return v;
end $fn$;
revoke all on function public.pmes_cmr_assign(uuid) from public, anon;
grant execute on function public.pmes_cmr_assign(uuid) to authenticated;

-- 4. inbox also returns the CMR number and plant (Receiving workspace shows them)
create or replace function public.pmes_materials_inbox(p_company text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare co text := nullif(upper(btrim(coalesce(p_company,''))),''); res jsonb;
begin
  if public.pmes_rank() <= 0 then raise exception 'Not a Production user.'; end if;
  with j as (
    select * from public.pmes_production_jobs where status <> 'handed_off' and (co is null or destination_company = co)
  )
  select coalesce(jsonb_agg(x order by x->>'sort' desc), '[]'::jsonb) into res from (
    select jsonb_build_object(
      'job_id', j.id, 'job_code', j.job_code, 'serial', j.quotation_serial, 'company', j.destination_company,
      'plant', j.plant, 'cmr_no', j.cmr_no,
      'client', q.client_name, 'project', q.project_name, 'review', coalesce(j.jo_review_status,'received'),
      'material_state', public.pmes_job_material_state(j.id)->>'state',
      'qa_to_inspect', (select count(*) from public.adm_material_requests m join public.adm_mr_lines l on l.mr_id=m.id where m.pmes_job_id=j.id and l.qty_received>0 and l.qa_result is null)
                     + (select count(*) from public.pmes_client_materials c where c.job_id=j.id and c.qty_received>0 and c.qa_result is null),
      'mrs', public.pmes_job_mrs(j.id),
      'client_materials', (select coalesce(jsonb_agg(to_jsonb(c) order by c.line_no),'[]'::jsonb) from public.pmes_client_materials c where c.job_id=j.id),
      'concerns', (select coalesce(jsonb_agg(to_jsonb(c) order by c.raised_at desc),'[]'::jsonb) from public.pmes_material_concerns c where c.job_id=j.id and c.status='open'),
      'boards_planned', coalesce((select sum(coalesce((b->>'boardsNeeded')::int,0)) from jsonb_array_elements(coalesce(j.mother_jo->'boards','[]'::jsonb)) b),0),
      'boards_inspected', (select count(*) from public.pmes_boards pb where pb.job_id=j.id),
      'boards_rejected', (select count(*) from public.pmes_boards pb where pb.job_id=j.id and pb.status='rejected'),
      'board_requests_open', (select count(*) from public.pmes_board_requests r where r.job_id=j.id
                              and r.status in ('pending_supervisor','pending_manager','sent_to_keystone','escalated')),
      'sort', j.created_at) x
    from j left join public.quotations q on q.serial=j.quotation_serial
  ) s;
  return res;
end $fn$;
