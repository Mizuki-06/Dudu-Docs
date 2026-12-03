alter table public.staff_availability
    alter column day_of_week drop not null;

do $$
declare
    target_staff_id bigint;
    matching_staff_count bigint;
begin
    select min(staff_id), count(*)
    into target_staff_id, matching_staff_count
    from public.staff
    where lower(btrim(coalesce(full_name, ''))) in (
        'dr. marj sj. sibayan',
        'marj sj. sibayan'
    );

    if matching_staff_count = 0 then
        raise notice 'Skipping general availability: Dr. Marj SJ. Sibayan is not in public.staff yet.';
        return;
    end if;

    if matching_staff_count > 1 then
        raise exception 'Cannot add general availability: multiple staff records match Dr. Marj SJ. Sibayan.';
    end if;

    insert into public.staff_availability (
        staff_id,
        day_of_week,
        start_time,
        end_time,
        schedule_type
    )
    select
        target_staff_id,
        null,
        '14:00:00',
        '17:00:00',
        'by_appointment'
    where not exists (
        select 1
        from public.staff_availability
        where staff_id = target_staff_id
          and day_of_week is null
          and start_time = '14:00:00'
          and end_time = '17:00:00'
          and lower(replace(coalesce(schedule_type::text, ''), '-', '_')) = 'by_appointment'
    );
end;
$$;
