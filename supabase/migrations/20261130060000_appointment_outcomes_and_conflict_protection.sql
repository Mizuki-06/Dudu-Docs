create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

alter table public.activity_logs
    add column if not exists actor_name text;

do $migration$
declare
    updated_count bigint;
begin
    update public.appointments
    set status = 'Needs Review'
    where appointment_date < (pg_catalog.now() at time zone 'Asia/Manila')::date
      and lower(coalesce(status, 'scheduled')) not in (
          'completed',
          'done',
          'cancelled',
          'canceled',
          'no-show',
          'no show',
          'no_show',
          'needs review',
          'needs_review'
      );

    get diagnostics updated_count = row_count;
    if updated_count > 0 then
        insert into public.activity_logs (actor_name, action, description)
        values (
            'System automation',
            'Flagged past appointments for review',
            format('Marked %s past appointment(s) as needing an outcome during migration.', updated_count)
        );
    end if;
end
$migration$;

do $migration$
declare
    clinic_today date := (pg_catalog.now() at time zone 'Asia/Manila')::date;
begin
    if exists (
        select 1
        from public.appointments as first_appointment
        join public.appointments as second_appointment
          on first_appointment.staff_id = second_appointment.staff_id
         and first_appointment.appointment_date = second_appointment.appointment_date
         and first_appointment.id < second_appointment.id
        where first_appointment.appointment_date >= clinic_today
          and first_appointment.start_time < second_appointment.end_time
          and first_appointment.end_time > second_appointment.start_time
          and lower(coalesce(first_appointment.status, 'scheduled')) not in (
              'completed', 'done', 'cancelled', 'canceled', 'no-show', 'no show',
              'no_show', 'needs review', 'needs_review'
          )
          and lower(coalesce(second_appointment.status, 'scheduled')) not in (
              'completed', 'done', 'cancelled', 'canceled', 'no-show', 'no show',
              'no_show', 'needs review', 'needs_review'
          )
    ) then
        raise exception 'Resolve overlapping active appointments before applying appointment conflict protection.';
    end if;
end
$migration$;

set local search_path = public, extensions;

alter table public.appointments
    add constraint appointments_no_overlapping_active_staff_slots
    exclude using gist (
        staff_id with =,
        tsrange(appointment_date + start_time, appointment_date + end_time, '[)') with &&
    )
    where (
        staff_id is not null
        and appointment_date is not null
        and start_time is not null
        and end_time is not null
        and lower(coalesce(status, 'scheduled')) not in (
            'completed',
            'done',
            'cancelled',
            'canceled',
            'no-show',
            'no show',
            'no_show',
            'needs review',
            'needs_review'
        )
    );

create or replace function public.mark_past_appointments_needs_review()
returns bigint
language plpgsql
security definer
set search_path = ''
as $function$
declare
    updated_count bigint;
begin
    update public.appointments
    set status = 'Needs Review'
    where appointment_date < (pg_catalog.now() at time zone 'Asia/Manila')::date
      and lower(coalesce(status, 'scheduled')) not in (
          'completed',
          'done',
          'cancelled',
          'canceled',
          'no-show',
          'no show',
          'no_show',
          'needs review',
          'needs_review'
      );

    get diagnostics updated_count = row_count;
    if updated_count > 0 then
        insert into public.activity_logs (actor_name, action, description)
        values (
            'System automation',
            'Flagged past appointments for review',
            pg_catalog.format('Marked %s past appointment(s) as needing an outcome.', updated_count)
        );
    end if;

    return updated_count;
end
$function$;

revoke all on function public.mark_past_appointments_needs_review() from public, anon, authenticated;

select cron.unschedule(jobid)
from cron.job
where jobname = 'mark-past-appointments-needs-review';

select cron.schedule(
    'mark-past-appointments-needs-review',
    '1 16 * * *',
    'select public.mark_past_appointments_needs_review();'
);
