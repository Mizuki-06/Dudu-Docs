drop policy if exists "Active administrators can manage doctor availability"
on public.staff_availability;

create policy "Active administrators can manage doctor availability"
on public.staff_availability
for all
to authenticated
using (
    exists (
        select 1
        from public.staff as administrator
        where administrator.auth_user_id = (select auth.uid())
          and lower(coalesce(administrator.role, '')) = 'admin'
          and lower(coalesce(administrator.status, '')) = 'active'
    )
    and exists (
        select 1
        from public.staff as practitioner
        where practitioner.staff_id = staff_availability.staff_id
          and lower(coalesce(practitioner.role, '')) in ('doctor', 'physician')
    )
)
with check (
    exists (
        select 1
        from public.staff as administrator
        where administrator.auth_user_id = (select auth.uid())
          and lower(coalesce(administrator.role, '')) = 'admin'
          and lower(coalesce(administrator.status, '')) = 'active'
    )
    and exists (
        select 1
        from public.staff as practitioner
        where practitioner.staff_id = staff_availability.staff_id
          and lower(coalesce(practitioner.role, '')) in ('doctor', 'physician')
    )
);
