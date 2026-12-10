-- Read-only preflight for the six existing accounts with missing or stale
-- Auth role metadata. Verify each staff role and account identity before
-- performing any reconciliation through the protected administrator flow.
select
    staff.staff_id,
    staff.role as staff_role,
    staff.status as staff_status,
    auth_user.raw_app_meta_data ->> 'role' as auth_role
from public.staff as staff
join auth.users as auth_user
    on auth_user.id = staff.auth_user_id
where staff.auth_user_id is not null
  and auth_user.raw_app_meta_data ->> 'role' is distinct from staff.role
order by staff.staff_id;

-- Do not update auth.users directly. After independently confirming the
-- authoritative staff role, an administrator can save that profile in the
-- Staff Profiles settings UI; admin-profiles synchronizes app_metadata.role.
