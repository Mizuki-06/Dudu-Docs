-- Leave the legacy status untouched. Existing inquiries remain unclassified
-- until staff review them because the old status did not distinguish replies
-- from resolution. Defaults apply only to new inquiry rows.
alter table public.inquiries
    add column if not exists response_status text,
    add column if not exists resolution_status text,
    add column if not exists responded_at timestamptz;

alter table public.inquiries
    alter column response_status set default 'pending',
    alter column resolution_status set default 'open';

comment on column public.inquiries.response_status is
    'NULL means a legacy inquiry has not been classified; new inquiries default to pending.';
comment on column public.inquiries.resolution_status is
    'NULL means a legacy inquiry has not been classified; new inquiries default to open.';
comment on column public.inquiries.responded_at is
    'Timestamp of a confirmed email response; legacy timestamps are not inferred.';

do $$
declare
    constraint_definition text;
begin
    select pg_get_constraintdef(oid)
    into constraint_definition
    from pg_constraint
    where conrelid = 'public.inquiries'::regclass
      and conname = 'inquiries_response_status_check';

    if constraint_definition is null then
        alter table public.inquiries
            add constraint inquiries_response_status_check
            check (
                response_status is null
                or response_status in ('pending', 'responded')
            );
    elsif lower(constraint_definition) not like '%response_status%'
       or lower(constraint_definition) not like '%pending%'
       or lower(constraint_definition) not like '%responded%' then
        raise exception
            'Existing inquiries_response_status_check is incompatible; review it before applying this migration.';
    end if;

    constraint_definition := null;
    select pg_get_constraintdef(oid)
    into constraint_definition
    from pg_constraint
    where conrelid = 'public.inquiries'::regclass
      and conname = 'inquiries_resolution_status_check';

    if constraint_definition is null then
        alter table public.inquiries
            add constraint inquiries_resolution_status_check
            check (
                resolution_status is null
                or resolution_status in ('open', 'resolved')
            );
    elsif lower(constraint_definition) not like '%resolution_status%'
       or lower(constraint_definition) not like '%open%'
       or lower(constraint_definition) not like '%resolved%' then
        raise exception
            'Existing inquiries_resolution_status_check is incompatible; review it before applying this migration.';
    end if;
end
$$;

do $$
declare
    inquiry_id_type text;
begin
    select format_type(attribute.atttypid, attribute.atttypmod)
    into inquiry_id_type
    from pg_attribute as attribute
    where attribute.attrelid = 'public.inquiries'::regclass
      and attribute.attname = 'inquiry_id'
      and not attribute.attisdropped;

    if inquiry_id_type is null then
        raise exception 'public.inquiries.inquiry_id was not found';
    end if;

    if to_regclass('public.inquiry_responses') is null then
        execute format(
            'create table public.inquiry_responses (
                response_id uuid not null default gen_random_uuid(),
                request_id uuid not null,
                inquiry_id %s not null,
                response_body text not null,
                recipient_email text not null,
                sender_email text not null,
                sent_by uuid not null,
                delivery_status text not null default ''sending'',
                gmail_message_id text,
                sent_at timestamptz,
                created_at timestamptz not null default now(),
                constraint inquiry_responses_response_id_pkey
                    primary key (response_id),
                constraint inquiry_responses_request_id_key
                    unique (request_id),
                constraint inquiry_responses_inquiry_id_fkey
                    foreign key (inquiry_id)
                    references public.inquiries(inquiry_id),
                constraint inquiry_responses_sent_by_fkey
                    foreign key (sent_by)
                    references auth.users(id),
                constraint inquiry_responses_delivery_status_check
                    check (delivery_status in (''sending'', ''sent'', ''failed''))
            )',
            inquiry_id_type
        );
    end if;
end
$$;

do $$
declare
    inquiry_id_type text;
    actual_type text;
    column_name text;
    expected_type text;
    table_oid oid := 'public.inquiry_responses'::regclass;
    response_id_attnum smallint;
    request_id_attnum smallint;
    inquiry_response_id_attnum smallint;
    target_inquiry_id_attnum smallint;
    sent_by_attnum smallint;
    auth_user_id_attnum smallint;
begin
    select format_type(attribute.atttypid, attribute.atttypmod)
    into inquiry_id_type
    from pg_attribute as attribute
    where attribute.attrelid = 'public.inquiries'::regclass
      and attribute.attname = 'inquiry_id'
      and not attribute.attisdropped;

    for column_name, expected_type in
        select required.column_name, required.expected_type
        from (values
            ('response_id', 'uuid'),
            ('request_id', 'uuid'),
            ('inquiry_id', inquiry_id_type),
            ('response_body', 'text'),
            ('recipient_email', 'text'),
            ('sender_email', 'text'),
            ('sent_by', 'uuid'),
            ('delivery_status', 'text'),
            ('gmail_message_id', 'text'),
            ('sent_at', 'timestamp with time zone'),
            ('created_at', 'timestamp with time zone')
        ) as required(column_name, expected_type)
    loop
        select format_type(attribute.atttypid, attribute.atttypmod)
        into actual_type
        from pg_attribute as attribute
        where attribute.attrelid = table_oid
          and attribute.attname = column_name
          and not attribute.attisdropped;

        if actual_type is distinct from expected_type then
            raise exception
                'Existing public.inquiry_responses.% has type %, expected %. Review the table before applying this migration.',
                column_name,
                actual_type,
                expected_type;
        end if;
    end loop;

    if exists (
        select 1
        from pg_attribute as attribute
        where attribute.attrelid = table_oid
          and attribute.attname::text = any (array[
              'response_id',
              'request_id',
              'inquiry_id',
              'response_body',
              'recipient_email',
              'sender_email',
              'sent_by',
              'delivery_status',
              'created_at'
          ])
          and not attribute.attisdropped
          and not attribute.attnotnull
    ) then
        raise exception
            'Existing public.inquiry_responses has nullable required columns. Review and repair the table before applying this migration.';
    end if;

    alter table public.inquiry_responses
        alter column response_id set default gen_random_uuid(),
        alter column delivery_status set default 'sending',
        alter column created_at set default now();

    select attnum into response_id_attnum
    from pg_attribute
    where attrelid = table_oid and attname = 'response_id' and not attisdropped;
    select attnum into request_id_attnum
    from pg_attribute
    where attrelid = table_oid and attname = 'request_id' and not attisdropped;
    select attnum into inquiry_response_id_attnum
    from pg_attribute
    where attrelid = table_oid and attname = 'inquiry_id' and not attisdropped;
    select attnum into target_inquiry_id_attnum
    from pg_attribute
    where attrelid = 'public.inquiries'::regclass
      and attname = 'inquiry_id'
      and not attisdropped;
    select attnum into sent_by_attnum
    from pg_attribute
    where attrelid = table_oid and attname = 'sent_by' and not attisdropped;
    select attnum into auth_user_id_attnum
    from pg_attribute
    where attrelid = 'auth.users'::regclass
      and attname = 'id'
      and not attisdropped;

    if not exists (
        select 1 from pg_constraint
        where conrelid = table_oid
          and contype = 'p'
          and conkey = array[response_id_attnum]::smallint[]
    ) then
        alter table public.inquiry_responses
            add constraint inquiry_responses_response_id_pkey
            primary key (response_id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid = table_oid
          and contype in ('p', 'u')
          and conkey = array[request_id_attnum]::smallint[]
    ) then
        alter table public.inquiry_responses
            add constraint inquiry_responses_request_id_key
            unique (request_id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid = table_oid
          and contype = 'f'
          and conkey = array[inquiry_response_id_attnum]::smallint[]
          and confrelid = 'public.inquiries'::regclass
          and confkey = array[target_inquiry_id_attnum]::smallint[]
    ) then
        alter table public.inquiry_responses
            add constraint inquiry_responses_inquiry_id_fkey
            foreign key (inquiry_id)
            references public.inquiries(inquiry_id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conrelid = table_oid
          and contype = 'f'
          and conkey = array[sent_by_attnum]::smallint[]
          and confrelid = 'auth.users'::regclass
          and confkey = array[auth_user_id_attnum]::smallint[]
    ) then
        alter table public.inquiry_responses
            add constraint inquiry_responses_sent_by_fkey
            foreign key (sent_by)
            references auth.users(id);
    end if;

    if not exists (
        select 1
        from pg_constraint
        where conrelid = table_oid
          and contype = 'c'
          and conname = 'inquiry_responses_delivery_status_check'
          and lower(pg_get_constraintdef(oid)) like '%sending%'
          and lower(pg_get_constraintdef(oid)) like '%sent%'
          and lower(pg_get_constraintdef(oid)) like '%failed%'
    ) then
        alter table public.inquiry_responses
            add constraint inquiry_responses_delivery_status_check
            check (delivery_status in ('sending', 'sent', 'failed'));
    end if;
end
$$;

do $$
begin
    if not exists (
        select 1
        from pg_index as index_info
        where index_info.indrelid = 'public.inquiry_responses'::regclass
          and index_info.indisvalid
          and index_info.indisready
          and pg_get_indexdef(index_info.indexrelid)
              ilike '%(inquiry_id, sent_at DESC)%'
    ) then
        create index inquiry_responses_inquiry_sent_at_idx
            on public.inquiry_responses (inquiry_id, sent_at desc);
    end if;
end
$$;

alter table public.inquiry_responses enable row level security;

revoke all privileges on table public.inquiry_responses
    from public, anon, authenticated;
grant all privileges on table public.inquiry_responses to service_role;
grant select on table public.inquiry_responses to authenticated;

drop policy if exists "Active clinic staff can read inquiry responses"
    on public.inquiry_responses;
create policy "Active clinic staff can read inquiry responses"
on public.inquiry_responses
as permissive
for select
to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

drop policy if exists "Restrict inquiry response reads to active clinic staff"
    on public.inquiry_responses;
create policy "Restrict inquiry response reads to active clinic staff"
on public.inquiry_responses
as restrictive
for select
to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

drop policy if exists "Prevent client inquiry response inserts"
    on public.inquiry_responses;
create policy "Prevent client inquiry response inserts"
on public.inquiry_responses
as restrictive
for insert
to authenticated
with check (false);

drop policy if exists "Prevent client inquiry response updates"
    on public.inquiry_responses;
create policy "Prevent client inquiry response updates"
on public.inquiry_responses
as restrictive
for update
to authenticated
using (false)
with check (false);

drop policy if exists "Prevent client inquiry response deletes"
    on public.inquiry_responses;
create policy "Prevent client inquiry response deletes"
on public.inquiry_responses
as restrictive
for delete
to authenticated
using (false);
