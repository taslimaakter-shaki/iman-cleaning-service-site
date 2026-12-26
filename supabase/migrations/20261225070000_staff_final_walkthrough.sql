begin;

-- Keep the answers on the team's clock-out event. The existing clock
-- function holds the work row lock and checks session, assignment and phase.
create or replace function public.staff_desk_clock_out(
  p_booking text, p_visit integer, p_employee text, p_session text, p_web boolean,
  p_id uuid, p_last_clock uuid, p_final jsonb
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  result jsonb;
  event jsonb;
  outcome text := p_final->>'outcome';
begin
  if outcome is null or outcome not in ('not_completed','satisfied','concerns') then
    raise exception 'Answer the final walkthrough questions before clocking out.';
  end if;
  if outcome = 'concerns' then
    if jsonb_typeof(p_final->'steps') is distinct from 'string'
       or length(p_final->>'steps') > 2000 or (p_final->>'steps') !~ '[^[:space:]]' then
      raise exception 'Describe the concerns and the steps you took.';
    end if;
    p_final := jsonb_build_object('outcome',outcome,'steps',trim(p_final->>'steps'));
  else
    p_final := jsonb_build_object('outcome',outcome);
  end if;

  result := public.staff_desk_log_work(p_booking,p_visit,p_employee,p_session,p_web,
    p_id,'clock_out',null,null,p_last_clock);
  -- An idempotent retry may arrive after another note or photo. Never
  -- overwrite a saved response, or attach it to an unrelated event.
  if result->'events' @> jsonb_build_array(jsonb_build_object(
    'id',p_id,'action','clock_out','finalWalkthrough',p_final)) then return result; end if;
  event := result->'events'->-1;
  if event->>'id' is distinct from p_id::text or event->>'action' is distinct from 'clock_out'
     or event ? 'finalWalkthrough' then
    raise exception 'Your work clock changed. Refresh the visit and try again.';
  end if;
  update public.staff_desk_visit_work w
    set events=jsonb_set(w.events,'{-1,finalWalkthrough}',p_final)
    where booking_id=p_booking and visit=p_visit and employee_id=result->>'employee_id'
    returning to_jsonb(w) into strict result;
  return result;
end $$;
revoke all on function public.staff_desk_clock_out(text,integer,text,text,boolean,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.staff_desk_clock_out(text,integer,text,text,boolean,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
