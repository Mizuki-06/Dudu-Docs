create table if not exists private.staff_password_operations (
    auth_user_id uuid primary key references auth.users(id) on delete cascade,
    operation_id uuid not null unique,
    operation_kind text not null
        check (operation_kind in ('password_reset', 'password_change')),
    lease_expires_at timestamptz not null
);
revoke all on private.staff_password_operations from public, anon, authenticated;

create or replace function public.current_auth_session_is_current()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
    select exists (
        select 1
        from public.staff as s
        join auth.sessions as auth_session
          on auth_session.user_id = s.auth_user_id
        where s.auth_user_id = (select auth.uid())
          and pg_catalog.lower(s.status::text) = 'active'
          and auth_session.id::text = (select auth.jwt() ->> 'session_id')
          and (
              s.authorization_changed_at is null
              or auth_session.created_at > s.authorization_changed_at
          )
          and (
              s.password_changed_at is null
              or auth_session.created_at > s.password_changed_at
          )
    )
$function$;

alter function public.current_auth_session_is_current() owner to postgres;
revoke all on function public.current_auth_session_is_current() from public, anon;
grant execute on function public.current_auth_session_is_current() to authenticated;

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
      and (select public.current_auth_session_is_current())
      and (select public.current_user_mfa_satisfied())
      and (
          select count(*)
          from public.staff as duplicate
          where duplicate.auth_user_id = (select auth.uid())
      ) = 1
$function$;

alter function public.current_authenticated_staff_context() owner to postgres;
revoke all on function public.current_authenticated_staff_context() from public, anon;
grant execute on function public.current_authenticated_staff_context()
    to authenticated, service_role;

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

alter function public.consume_password_verification_attempt(uuid) owner to postgres;
revoke all on function public.consume_password_verification_attempt(uuid)
    from public, anon, authenticated;
grant execute on function public.consume_password_verification_attempt(uuid)
    to service_role;

create or replace function public.begin_staff_password_operation(
    p_actor_user_id uuid,
    p_auth_user_id uuid,
    p_operation_id uuid,
    p_operation_kind text,
    p_session_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
    actor public.staff%rowtype;
    target public.staff%rowtype;
begin
    lock table public.staff in share row exclusive mode;

    select * into actor
    from public.staff
    where auth_user_id = p_actor_user_id
    for update;
    if not found then
        raise exception 'The staff account is not authorized for this operation.'
            using errcode = '42501';
    end if;

    select * into target
    from public.staff
    where auth_user_id = p_auth_user_id
    for update;
    if not found then
        raise exception 'Staff profile not found.' using errcode = 'P0002';
    end if;

    if p_operation_kind = 'password_reset' then
        if actor.role <> 'admin' or actor.status <> 'active'
           or actor.must_change_password or actor.auth_user_id = target.auth_user_id then
            raise exception 'Only an active administrator can reset another staff account.'
                using errcode = '42501';
        end if;
    elsif p_operation_kind = 'password_change' then
        if actor.auth_user_id <> target.auth_user_id
           or actor.status <> 'active'
           or not actor.must_change_password
           or p_session_id is null
           or not exists (
               select 1
               from auth.sessions as auth_session
               where auth_session.user_id = p_auth_user_id
                 and auth_session.id::text = p_session_id
                 and (
                     target.authorization_changed_at is null
                     or auth_session.created_at > target.authorization_changed_at
                 )
                 and (
                     target.password_changed_at is null
                     or auth_session.created_at > target.password_changed_at
                 )
           ) then
            raise exception 'A current session for an active account requiring a password change is required.'
                using errcode = '42501';
        end if;
    else
        raise exception 'Unsupported staff password operation.'
            using errcode = '22023';
    end if;

    insert into private.staff_password_operations (
        auth_user_id,
        operation_id,
        operation_kind,
        lease_expires_at
    )
    values (
        p_auth_user_id,
        p_operation_id,
        p_operation_kind,
        pg_catalog.clock_timestamp() + interval '10 minutes'
    )
    on conflict (auth_user_id) do update
    set operation_id = excluded.operation_id,
        operation_kind = excluded.operation_kind,
        lease_expires_at = excluded.lease_expires_at
    where private.staff_password_operations.lease_expires_at
        <= pg_catalog.clock_timestamp();

    return found;
end
$function$;

create or replace function public.finish_staff_password_operation(
    p_auth_user_id uuid,
    p_operation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
    delete from private.staff_password_operations
    where auth_user_id = p_auth_user_id
      and operation_id = p_operation_id;

    return found;
end
$function$;

alter function public.begin_staff_password_operation(uuid, uuid, uuid, text, text)
    owner to postgres;
alter function public.finish_staff_password_operation(uuid, uuid) owner to postgres;
revoke all on function public.begin_staff_password_operation(uuid, uuid, uuid, text, text)
    from public, anon, authenticated;
revoke all on function public.finish_staff_password_operation(uuid, uuid)
    from public, anon, authenticated;
grant execute on function public.begin_staff_password_operation(uuid, uuid, uuid, text, text)
    to service_role;
grant execute on function public.finish_staff_password_operation(uuid, uuid)
    to service_role;
