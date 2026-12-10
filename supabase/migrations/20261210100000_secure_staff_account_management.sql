alter table public.staff
    add column if not exists must_change_password boolean not null default false,
    add column if not exists password_changed_at timestamptz,
    add column if not exists authorization_changed_at timestamptz;

do $migration$
begin
    if not exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'activity_logs'
          and column_name = 'actor_name'
    ) then
        raise exception 'public.activity_logs.actor_name is required; apply the activity-log schema migration first.';
    end if;
end
$migration$;

create schema if not exists private authorization postgres;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.password_change_verification_attempts (
    auth_user_id uuid primary key references auth.users(id) on delete cascade,
    window_started_at timestamptz not null,
    attempt_count integer not null
);
revoke all on private.password_change_verification_attempts
    from public, anon, authenticated;

create or replace function public.consume_password_verification_attempt(
    p_auth_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
    current_attempts integer;
begin
    insert into private.password_change_verification_attempts (
        auth_user_id,
        window_started_at,
        attempt_count
    )
    values (p_auth_user_id, pg_catalog.clock_timestamp(), 1)
    on conflict (auth_user_id) do update
    set window_started_at = case
            when private.password_change_verification_attempts.window_started_at
                <= pg_catalog.clock_timestamp() - interval '15 minutes'
            then pg_catalog.clock_timestamp()
            else private.password_change_verification_attempts.window_started_at
        end,
        attempt_count = case
            when private.password_change_verification_attempts.window_started_at
                <= pg_catalog.clock_timestamp() - interval '15 minutes'
            then 1
            else private.password_change_verification_attempts.attempt_count + 1
        end
    returning attempt_count
    into current_attempts;

    return current_attempts <= 5;
end
$function$;

revoke all on function public.consume_password_verification_attempt(uuid)
    from public, anon, authenticated;
grant execute on function public.consume_password_verification_attempt(uuid)
    to service_role;

create or replace function public.current_user_mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
    select
        not exists (
            select 1
            from auth.mfa_factors as factor
            where factor.user_id = (select auth.uid())
              and factor.status = 'verified'
        )
        or coalesce((select auth.jwt() ->> 'aal') = 'aal2', false)
$function$;

alter function public.current_user_mfa_satisfied() owner to postgres;
revoke all on function public.current_user_mfa_satisfied() from public, anon;
grant execute on function public.current_user_mfa_satisfied() to authenticated;

create or replace function public.current_authenticated_staff_context()
returns table (staff_id bigint, staff_role text)
language sql
stable
security definer
set search_path = ''
as $function$
    select s.staff_id, pg_catalog.lower(s.role::text)
    from public.staff as s
    where s.auth_user_id = (select auth.uid())
      and pg_catalog.lower(s.status::text) = 'active'
      and not s.must_change_password
      and (
          s.password_changed_at is null
          or coalesce((select (auth.jwt() ->> 'iat')::bigint), 0)
              >= pg_catalog.ceil(extract(epoch from s.password_changed_at))
      )
      and (
          s.authorization_changed_at is null
          or coalesce((select (auth.jwt() ->> 'iat')::bigint), 0)
              >= pg_catalog.ceil(extract(epoch from s.authorization_changed_at))
      )
      and (select public.current_user_mfa_satisfied())
      and (
          select count(*)
          from public.staff as duplicate
          where duplicate.auth_user_id = (select auth.uid())
      ) = 1
$function$;

alter function public.current_authenticated_staff_context() owner to postgres;
revoke all on function public.current_authenticated_staff_context() from public, anon;
grant execute on function public.current_authenticated_staff_context() to authenticated, service_role;

create or replace function public.can_view_all_doctors()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
    select exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    );
$function$;

alter function public.can_view_all_doctors() owner to postgres;
revoke all on function public.can_view_all_doctors() from public, anon;
grant execute on function public.can_view_all_doctors() to authenticated, service_role;

create or replace function public.admin_create_staff_record(
    p_actor_user_id uuid,
    p_auth_user_id uuid,
    p_full_name text,
    p_specialization text,
    p_role text
)
returns public.staff
language plpgsql
security definer
set search_path = ''
as $function$
declare
    actor public.staff%rowtype;
    created public.staff%rowtype;
begin
    lock table public.staff in share row exclusive mode;

    select * into actor
    from public.staff
    where auth_user_id = p_actor_user_id
    for update;

    if not found or actor.role <> 'admin' or actor.status <> 'active'
       or actor.must_change_password then
        raise exception 'Only an active administrator who has changed their password can manage staff accounts.'
            using errcode = '42501';
    end if;

    if p_role is null or p_role not in ('admin', 'clinic_staff', 'doctor')
       or p_full_name is null or pg_catalog.length(pg_catalog.btrim(p_full_name)) not between 1 and 200
       or pg_catalog.length(coalesce(p_specialization, '')) > 200 then
        raise exception 'Invalid staff profile.';
    end if;

    insert into public.staff (
        auth_user_id,
        full_name,
        specialization,
        role,
        status,
        must_change_password
    )
    values (
        p_auth_user_id,
        pg_catalog.btrim(p_full_name),
        nullif(pg_catalog.btrim(coalesce(p_specialization, '')), ''),
        p_role,
        'active',
        true
    )
    returning * into created;

    insert into public.activity_logs (auth_user_id, actor_name, action, description)
    values (
        actor.auth_user_id,
        actor.full_name,
        'Staff account created',
        pg_catalog.format('Created staff account for staff_id=%s.', created.staff_id)
    );

    return created;
end
$function$;

create or replace function public.admin_update_staff_profile(
    p_actor_user_id uuid,
    p_staff_id bigint,
    p_full_name text,
    p_specialization text,
    p_role text,
    p_status text
)
returns public.staff
language plpgsql
security definer
set search_path = ''
as $function$
declare
    actor public.staff%rowtype;
    existing public.staff%rowtype;
    updated public.staff%rowtype;
begin
    lock table public.staff in share row exclusive mode;

    select * into actor
    from public.staff
    where auth_user_id = p_actor_user_id
    for update;
    if not found or actor.role <> 'admin' or actor.status <> 'active'
       or actor.must_change_password then
        raise exception 'Only an active administrator who has changed their password can manage staff accounts.'
            using errcode = '42501';
    end if;

    select * into existing
    from public.staff
    where staff_id = p_staff_id
    for update;
    if not found then
        raise exception 'Staff profile not found.' using errcode = 'P0002';
    end if;

    if p_role is null or p_role not in ('admin', 'clinic_staff', 'doctor')
       or p_status is null or p_status not in ('active', 'inactive')
       or p_full_name is null or pg_catalog.length(pg_catalog.btrim(p_full_name)) not between 1 and 200
       or pg_catalog.length(coalesce(p_specialization, '')) > 200 then
        raise exception 'Invalid staff profile.';
    end if;

    if existing.auth_user_id = p_actor_user_id
       and existing.role = 'admin'
       and existing.status = 'active'
       and (p_role <> 'admin' or p_status <> 'active') then
        raise exception 'Administrators cannot demote or deactivate their own account.'
            using errcode = '42501';
    end if;

    if existing.role = 'admin' and existing.status = 'active'
       and (p_role <> 'admin' or p_status <> 'active')
       and not exists (
           select 1 from public.staff as another
           where another.staff_id <> existing.staff_id
             and another.role = 'admin'
             and another.status = 'active'
       ) then
        raise exception 'The last active administrator cannot be demoted or deactivated.'
            using errcode = '23514';
    end if;

    update public.staff
    set full_name = pg_catalog.btrim(p_full_name),
        specialization = nullif(pg_catalog.btrim(coalesce(p_specialization, '')), ''),
        role = p_role,
        status = p_status,
        authorization_changed_at = case
            when existing.role::text is distinct from p_role
              or existing.status::text is distinct from p_status
            then pg_catalog.clock_timestamp()
            else existing.authorization_changed_at
        end
    where staff_id = p_staff_id
    returning * into updated;

    if existing.role is distinct from updated.role then
        insert into public.activity_logs (auth_user_id, actor_name, action, description)
        values (
            actor.auth_user_id,
            actor.full_name,
            'Staff role changed',
            pg_catalog.format('Updated staff_id=%s.', updated.staff_id)
        );
    end if;
    if existing.status is distinct from updated.status then
        insert into public.activity_logs (auth_user_id, actor_name, action, description)
        values (
            actor.auth_user_id,
            actor.full_name,
            case when updated.status = 'inactive'
                then 'Staff account deactivated'
                else 'Staff account reactivated'
            end,
            pg_catalog.format('Changed status for staff_id=%s.', updated.staff_id)
        );
    end if;
    if existing.full_name is distinct from updated.full_name
       or existing.specialization is distinct from updated.specialization then
        insert into public.activity_logs (auth_user_id, actor_name, action, description)
        values (
            actor.auth_user_id,
            actor.full_name,
            'Staff profile updated',
            pg_catalog.format('Updated staff_id=%s.', updated.staff_id)
        );
    end if;

    return updated;
end
$function$;

create or replace function public.admin_set_staff_status(
    p_actor_user_id uuid,
    p_staff_id bigint,
    p_status text
)
returns public.staff
language plpgsql
security definer
set search_path = ''
as $function$
declare
    actor public.staff%rowtype;
    existing public.staff%rowtype;
    updated public.staff%rowtype;
begin
    lock table public.staff in share row exclusive mode;

    select * into actor from public.staff
    where auth_user_id = p_actor_user_id for update;
    if not found or actor.role <> 'admin' or actor.status <> 'active'
       or actor.must_change_password then
        raise exception 'Only an active administrator who has changed their password can manage staff accounts.'
            using errcode = '42501';
    end if;

    select * into existing from public.staff
    where staff_id = p_staff_id for update;
    if not found then
        raise exception 'Staff profile not found.' using errcode = 'P0002';
    end if;
    if p_status is null or p_status not in ('active', 'inactive') then
        raise exception 'Invalid account status.';
    end if;
    if existing.auth_user_id = p_actor_user_id and p_status = 'inactive' then
        raise exception 'Administrators cannot deactivate their own account.'
            using errcode = '42501';
    end if;
    if existing.role = 'admin' and existing.status = 'active' and p_status = 'inactive'
       and not exists (
           select 1 from public.staff as another
           where another.staff_id <> existing.staff_id
             and another.role = 'admin'
             and another.status = 'active'
       ) then
        raise exception 'The last active administrator cannot be deactivated.'
            using errcode = '23514';
    end if;

    update public.staff
    set status = p_status,
        authorization_changed_at = case
            when existing.status::text is distinct from p_status
            then pg_catalog.clock_timestamp()
            else existing.authorization_changed_at
        end
    where staff_id = p_staff_id
    returning * into updated;

    if existing.status is distinct from updated.status then
        insert into public.activity_logs (auth_user_id, actor_name, action, description)
        values (
            actor.auth_user_id,
            actor.full_name,
            case when p_status = 'inactive'
                then 'Staff account deactivated'
                else 'Staff account reactivated'
            end,
            pg_catalog.format('Changed status for staff_id=%s.', updated.staff_id)
        );
    end if;

    return updated;
end
$function$;

create or replace function public.admin_require_staff_password_change(
    p_actor_user_id uuid,
    p_staff_id bigint
)
returns public.staff
language plpgsql
security definer
set search_path = ''
as $function$
declare
    actor public.staff%rowtype;
    target public.staff%rowtype;
begin
    lock table public.staff in share row exclusive mode;

    select * into actor from public.staff
    where auth_user_id = p_actor_user_id for update;
    if not found or actor.role <> 'admin' or actor.status <> 'active'
       or actor.must_change_password then
        raise exception 'Only an active administrator who has changed their password can manage staff accounts.'
            using errcode = '42501';
    end if;

    select * into target from public.staff
    where staff_id = p_staff_id for update;
    if not found then
        raise exception 'Staff profile not found.' using errcode = 'P0002';
    end if;
    if target.auth_user_id = p_actor_user_id then
        raise exception 'Administrators cannot reset their own account with this action.'
            using errcode = '42501';
    end if;

    update public.staff
    set must_change_password = true,
        authorization_changed_at = pg_catalog.clock_timestamp()
    where staff_id = p_staff_id
    returning * into target;

    return target;
end
$function$;

create or replace function public.complete_staff_password_change(
    p_auth_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
    target public.staff%rowtype;
begin
    select * into target
    from public.staff
    where auth_user_id = p_auth_user_id
    for update;

    if not found or target.status <> 'active' or not target.must_change_password then
        raise exception 'An active staff account requiring a password change was not found.'
            using errcode = '42501';
    end if;

    update public.staff
    set must_change_password = false,
        password_changed_at = pg_catalog.clock_timestamp(),
        authorization_changed_at = pg_catalog.clock_timestamp()
    where staff_id = target.staff_id;

    insert into public.activity_logs (auth_user_id, actor_name, action, description)
    values (
        target.auth_user_id,
        target.full_name,
        'Mandatory password change completed',
        pg_catalog.format('Completed mandatory password change for staff_id=%s.', target.staff_id)
    );
end
$function$;

alter function public.consume_password_verification_attempt(uuid) owner to postgres;
alter function public.admin_create_staff_record(uuid, uuid, text, text, text) owner to postgres;
alter function public.admin_update_staff_profile(uuid, bigint, text, text, text, text) owner to postgres;
alter function public.admin_set_staff_status(uuid, bigint, text) owner to postgres;
alter function public.admin_require_staff_password_change(uuid, bigint) owner to postgres;
alter function public.complete_staff_password_change(uuid) owner to postgres;

revoke all on function public.admin_create_staff_record(uuid, uuid, text, text, text)
    from public, anon, authenticated;
revoke all on function public.admin_update_staff_profile(uuid, bigint, text, text, text, text)
    from public, anon, authenticated;
revoke all on function public.admin_set_staff_status(uuid, bigint, text)
    from public, anon, authenticated;
revoke all on function public.admin_require_staff_password_change(uuid, bigint)
    from public, anon, authenticated;
revoke all on function public.complete_staff_password_change(uuid)
    from public, anon, authenticated;
grant execute on function public.admin_create_staff_record(uuid, uuid, text, text, text) to service_role;
grant execute on function public.admin_update_staff_profile(uuid, bigint, text, text, text, text) to service_role;
grant execute on function public.admin_set_staff_status(uuid, bigint, text) to service_role;
grant execute on function public.admin_require_staff_password_change(uuid, bigint) to service_role;
grant execute on function public.complete_staff_password_change(uuid) to service_role;

drop policy if exists "Admin full access to appointments" on public.appointments;
drop policy if exists "Clinic staff can delete appointments" on public.appointments;
drop policy if exists "Clinic staff can update appointments" on public.appointments;
drop policy if exists "Enable insert for authenticated users only" on public.appointments;
drop policy if exists "Enable read access for all users" on public.appointments;

drop policy if exists "Admin full access to patients" on public.patients;
drop policy if exists "Authorized staff can read patients" on public.patients;
drop policy if exists "Admins and clinic staff can insert patients" on public.patients;
drop policy if exists "Admins and clinic staff can update patients" on public.patients;
drop policy if exists "Admins and clinic staff can delete patients" on public.patients;
drop policy if exists "Clinic staff can read patients" on public.patients;
drop policy if exists "Clinic staff can insert patients" on public.patients;
drop policy if exists "Clinic staff can update patients" on public.patients;
drop policy if exists "Clinic staff can delete patients" on public.patients;

drop policy if exists "Admin can manage consultation notes" on public.consultation_notes;
drop policy if exists "Clinic staff can view consultation notes" on public.consultation_notes;
drop policy if exists "Doctors can add consultation notes" on public.consultation_notes;
drop policy if exists "Doctors can update own consultation notes" on public.consultation_notes;
drop policy if exists "Doctors can view own consultation notes" on public.consultation_notes;

do $migration$
declare
    existing_policy record;
begin
    for existing_policy in
        select policyname, tablename
        from pg_catalog.pg_policies
        where schemaname = 'public'
          and tablename = any (array[
              'appointments',
              'patients',
              'consultation_notes',
              'inquiries',
              'inquiry_responses',
              'activity_logs',
              'staff',
              'staff_availability'
          ])
    loop
        execute pg_catalog.format(
            'drop policy %I on public.%I',
            existing_policy.policyname,
            existing_policy.tablename
        );
    end loop;
end
$migration$;

create policy "Active clinic staff can read consultation notes"
on public.consultation_notes
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Doctors can read their own consultation notes"
on public.consultation_notes
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'doctor'
          and caller.staff_id = consultation_notes.doctor_id
    )
);

create policy "Administrators can manage consultation notes"
on public.consultation_notes
for all to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'admin'
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'admin'
    )
);

create policy "Doctors can add their own consultation notes"
on public.consultation_notes
for insert to authenticated
with check (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        join public.appointments as appointment
          on appointment.staff_id = caller.staff_id
        where caller.staff_role = 'doctor'
          and consultation_notes.doctor_id = caller.staff_id
          and appointment.id = consultation_notes.appointment_id
          and appointment.patient_id = consultation_notes.patient_id
    )
);

create policy "Doctors can update their own consultation notes"
on public.consultation_notes
for update to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'doctor'
          and caller.staff_id = consultation_notes.doctor_id
    )
)
with check (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        join public.appointments as appointment
          on appointment.staff_id = caller.staff_id
        where caller.staff_role = 'doctor'
          and caller.staff_id = consultation_notes.doctor_id
          and appointment.id = consultation_notes.appointment_id
          and appointment.patient_id = consultation_notes.patient_id
    )
);

drop policy if exists "Admin can view activity logs" on public.activity_logs;
create policy "Active administrators can view activity logs"
on public.activity_logs
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'admin'
    )
);

drop policy if exists "Admin full access to staff" on public.staff;
drop policy if exists "Authenticated users can view doctors" on public.staff;

drop policy if exists "Admin full access to inquiries" on public.inquiries;
drop policy if exists "Clinic staff can add inquiries" on public.inquiries;
drop policy if exists "Clinic staff can update inquiries" on public.inquiries;
drop policy if exists "Clinic staff can view inquiries" on public.inquiries;

drop policy if exists "Admin full access to staff availability" on public.staff_availability;
drop policy if exists "Staff can view availability" on public.staff_availability;
drop policy if exists "Authenticated users can view doctor availability" on public.staff_availability;
drop policy if exists "Active administrators can manage doctor availability" on public.staff_availability;

create policy "Active staff can view active doctor availability"
on public.staff_availability
for select to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        join public.staff as doctor
          on doctor.staff_id = staff_availability.staff_id
        where doctor.role in ('doctor', 'physician')
          and doctor.status = 'active'
    )
);

create policy "Active administrators can manage active doctor availability"
on public.staff_availability
for all to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'admin'
    )
    and exists (
        select 1 from public.staff as doctor
        where doctor.staff_id = staff_availability.staff_id
          and doctor.role in ('doctor', 'physician')
          and doctor.status = 'active'
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'admin'
    )
    and exists (
        select 1 from public.staff as doctor
        where doctor.staff_id = staff_availability.staff_id
          and doctor.role in ('doctor', 'physician')
          and doctor.status = 'active'
    )
);

do $migration$
declare
    target_table text;
    target_column text;
begin
    foreach target_table in array array[
        'patients',
        'appointments',
        'consultation_notes',
        'inquiries',
        'inquiry_responses',
        'activity_logs',
        'staff',
        'staff_availability'
    ]
    loop
        execute pg_catalog.format(
            'revoke all privileges on table public.%I from public, anon, authenticated',
            target_table
        );

        for target_column in
            select column_name
            from information_schema.columns
            where table_schema = 'public'
              and table_name = target_table
        loop
            execute pg_catalog.format(
                'revoke select (%1$I), insert (%1$I), update (%1$I), references (%1$I) on table public.%2$I from public, anon, authenticated',
                target_column,
                target_table
            );
        end loop;
    end loop;
end
$migration$;

grant select, insert, update, delete on public.patients to authenticated;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, insert, update, delete on public.consultation_notes to authenticated;
grant select, insert, update on public.inquiries to authenticated;
grant insert (patient_name, email, contact_number, subject, message)
    on public.inquiries to anon;
grant select on public.inquiry_responses to authenticated;
grant select, insert on public.activity_logs to authenticated;
grant select on public.staff to authenticated;
grant select, insert, update, delete on public.staff_availability to authenticated;

do $migration$
declare
    target_table text;
    sequence_name text;
begin
    foreach target_table in array array[
        'patients',
        'appointments',
        'consultation_notes',
        'inquiries',
        'activity_logs',
        'staff_availability'
    ]
    loop
        select pg_catalog.pg_get_serial_sequence(
            pg_catalog.format('public.%I', target_table),
            column_name
        )
        into sequence_name
        from information_schema.columns
        where table_schema = 'public'
          and table_name = target_table
          and (is_identity = 'YES' or column_default like 'nextval(%')
        order by ordinal_position
        limit 1;

        if sequence_name is not null then
            execute pg_catalog.format('grant usage on sequence %s to authenticated', sequence_name);
            if target_table = 'inquiries' then
                execute pg_catalog.format('grant usage on sequence %s to anon', sequence_name);
            end if;
        end if;
    end loop;
end
$migration$;

alter table public.staff enable row level security;
alter table public.patients enable row level security;
alter table public.appointments enable row level security;
alter table public.consultation_notes enable row level security;
alter table public.inquiries enable row level security;
alter table public.inquiry_responses enable row level security;
alter table public.activity_logs enable row level security;
alter table public.staff_availability enable row level security;

drop policy if exists "Allow patient inserts for testing" on public.patients;
drop policy if exists "Active admins and clinic staff can manage patients" on public.patients;
drop policy if exists "Active staff can read authorized patients" on public.patients;
drop policy if exists "Restrict patient reads to active staff scope" on public.patients;
drop policy if exists "Restrict patient inserts to active admins and clinic staff" on public.patients;
drop policy if exists "Restrict patient updates to active admins and clinic staff" on public.patients;
drop policy if exists "Restrict patient deletes to active admins and clinic staff" on public.patients;

drop policy if exists "Active admins and clinic staff can manage appointments" on public.appointments;
drop policy if exists "Doctors can read their assigned appointments" on public.appointments;
drop policy if exists "Restrict appointment reads to active staff scope" on public.appointments;
drop policy if exists "Restrict appointment inserts to active admins and clinic staff" on public.appointments;
drop policy if exists "Restrict appointment updates to active admins and clinic staff" on public.appointments;
drop policy if exists "Restrict appointment deletes to active admins and clinic staff" on public.appointments;

drop policy if exists "Allow public web inquiry submissions" on public.inquiries;
drop policy if exists "Restrict web inquiry submissions" on public.inquiries;
drop policy if exists "Active clinic staff can read inquiries" on public.inquiries;
drop policy if exists "Restrict inquiry reads to active clinic staff" on public.inquiries;
drop policy if exists "Active clinic staff can update inquiries" on public.inquiries;
drop policy if exists "Restrict inquiry updates to active clinic staff" on public.inquiries;

drop policy if exists "Active clinic staff can read inquiry responses" on public.inquiry_responses;
drop policy if exists "Restrict inquiry response reads to active clinic staff" on public.inquiry_responses;
drop policy if exists "Prevent client inquiry response inserts" on public.inquiry_responses;
drop policy if exists "Prevent client inquiry response updates" on public.inquiry_responses;
drop policy if exists "Prevent client inquiry response deletes" on public.inquiry_responses;

drop policy if exists "Authorized staff can view doctors" on public.staff;
drop policy if exists "Active staff can insert their own activity logs" on public.activity_logs;

create policy "Active administrators and clinic staff can manage patients"
on public.patients
for all to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Active staff can read authorized patients"
on public.patients
for select to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
           or (
               caller.staff_role = 'doctor'
               and exists (
                   select 1
                   from public.appointments as appointment
                   where appointment.patient_id = patients.id
                     and appointment.staff_id = caller.staff_id
               )
           )
    )
);

create policy "Restrict patient reads to active staff scope"
on public.patients as restrictive
for select to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
           or (
               caller.staff_role = 'doctor'
               and exists (
                   select 1
                   from public.appointments as appointment
                   where appointment.patient_id = patients.id
                     and appointment.staff_id = caller.staff_id
               )
           )
    )
);

create policy "Restrict patient inserts to active admins and clinic staff"
on public.patients as restrictive
for insert to authenticated
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict patient updates to active admins and clinic staff"
on public.patients as restrictive
for update to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict patient deletes to active admins and clinic staff"
on public.patients as restrictive
for delete to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Active administrators and clinic staff can manage appointments"
on public.appointments
for all to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Doctors can read their assigned appointments"
on public.appointments
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role = 'doctor'
          and caller.staff_id = appointments.staff_id
    )
);

create policy "Restrict appointment reads to active staff scope"
on public.appointments as restrictive
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
           or (
               caller.staff_role = 'doctor'
               and caller.staff_id = appointments.staff_id
           )
    )
);

create policy "Restrict appointment inserts to active admins and clinic staff"
on public.appointments as restrictive
for insert to authenticated
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict appointment updates to active admins and clinic staff"
on public.appointments as restrictive
for update to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict appointment deletes to active admins and clinic staff"
on public.appointments as restrictive
for delete to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Allow public web inquiry submissions"
on public.inquiries
for insert to anon, authenticated
with check (
    status = 'Pending'
    and source = 'web'
    and patient_id is null
    and nullif(pg_catalog.btrim(patient_name), '') is not null
    and nullif(pg_catalog.btrim(email), '') is not null
    and nullif(pg_catalog.btrim(subject), '') is not null
    and nullif(pg_catalog.btrim(message), '') is not null
);

create policy "Restrict web inquiry submissions"
on public.inquiries as restrictive
for insert to anon, authenticated
with check (
    status = 'Pending'
    and source = 'web'
    and patient_id is null
    and nullif(pg_catalog.btrim(patient_name), '') is not null
    and nullif(pg_catalog.btrim(email), '') is not null
    and nullif(pg_catalog.btrim(subject), '') is not null
    and nullif(pg_catalog.btrim(message), '') is not null
);

create policy "Active clinic staff can read inquiries"
on public.inquiries
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict inquiry reads to active clinic staff"
on public.inquiries as restrictive
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Active clinic staff can update inquiries"
on public.inquiries
for update to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict inquiry updates to active clinic staff"
on public.inquiries as restrictive
for update to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Active clinic staff can read inquiry responses"
on public.inquiry_responses
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Restrict inquiry response reads to active clinic staff"
on public.inquiry_responses as restrictive
for select to authenticated
using (
    exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

create policy "Prevent client inquiry response inserts"
on public.inquiry_responses as restrictive
for insert to authenticated
with check (false);

create policy "Prevent client inquiry response updates"
on public.inquiry_responses as restrictive
for update to authenticated
using (false)
with check (false);

create policy "Authorized staff can view doctors"
on public.staff
for select to authenticated
using (
    auth_user_id = (select auth.uid())
    or (
        status = 'active'
        and role in ('doctor', 'physician')
        and (select public.can_view_all_doctors())
    )
);

create policy "Active staff can insert their own activity logs"
on public.activity_logs
for insert to authenticated
with check (
    auth_user_id = (select auth.uid())
    and exists (
        select 1 from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff', 'doctor')
    )
);
