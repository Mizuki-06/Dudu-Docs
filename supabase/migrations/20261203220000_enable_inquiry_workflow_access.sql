alter table public.inquiries enable row level security;

drop policy if exists "Allow public web inquiry submissions" on public.inquiries;
create policy "Allow public web inquiry submissions"
on public.inquiries
as permissive
for insert
to anon, authenticated
with check (
    status = 'Pending'
    and source = 'web'
    and patient_id is null
    and nullif(btrim(patient_name), '') is not null
    and nullif(btrim(email), '') is not null
    and nullif(btrim(subject), '') is not null
    and nullif(btrim(message), '') is not null
);

drop policy if exists "Restrict web inquiry submissions" on public.inquiries;
create policy "Restrict web inquiry submissions"
on public.inquiries
as restrictive
for insert
to anon, authenticated
with check (
    status = 'Pending'
    and source = 'web'
    and patient_id is null
    and nullif(btrim(patient_name), '') is not null
    and nullif(btrim(email), '') is not null
    and nullif(btrim(subject), '') is not null
    and nullif(btrim(message), '') is not null
);

drop policy if exists "Active clinic staff can read inquiries" on public.inquiries;
create policy "Active clinic staff can read inquiries"
on public.inquiries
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

drop policy if exists "Restrict inquiry reads to active clinic staff" on public.inquiries;
create policy "Restrict inquiry reads to active clinic staff"
on public.inquiries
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

drop policy if exists "Active clinic staff can update inquiries" on public.inquiries;
create policy "Active clinic staff can update inquiries"
on public.inquiries
as permissive
for update
to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);

drop policy if exists "Restrict inquiry updates to active clinic staff" on public.inquiries;
create policy "Restrict inquiry updates to active clinic staff"
on public.inquiries
as restrictive
for update
to authenticated
using (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
)
with check (
    exists (
        select 1
        from public.current_authenticated_staff_context() as caller
        where caller.staff_role in ('admin', 'clinic_staff')
    )
);
