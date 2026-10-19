-- Transport only. Clients must still capture and apply domain changes.
begin;

create table public.learning_sync_events (
    sequence bigint generated always as identity primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    event_id uuid not null,
    device_id uuid not null,
    event_type text not null check (event_type ~ '^[a-z][a-z0-9_.]{0,99}$'),
    payload jsonb not null check (
        jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 65536
    ),
    happened_at timestamptz not null,
    received_at timestamptz not null default now(),
    unique (user_id, event_id)
);
create index learning_sync_events_user_sequence
    on public.learning_sync_events (user_id, sequence);
alter table public.learning_sync_events enable row level security;
create policy learning_sync_events_read_own
    on public.learning_sync_events for select to authenticated
    using ((select auth.uid()) = user_id);
revoke all on public.learning_sync_events from public, anon, authenticated;
revoke all on sequence public.learning_sync_events_sequence_seq from public, anon, authenticated;
grant select on public.learning_sync_events to authenticated;

create function public.learning_sync_protocol()
returns jsonb language sql stable security invoker set search_path = ''
as $$
    select jsonb_build_object('protocol', 1, 'max_batch', 100, 'max_payload_bytes', 65536);
$$;
revoke all on function public.learning_sync_protocol() from public;
grant execute on function public.learning_sync_protocol() to anon, authenticated;

create function public.learning_sync_push(events jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
    event jsonb;
    existing public.learning_sync_events%rowtype;
    event_sequence bigint;
    acknowledged jsonb := '[]'::jsonb;
begin
    if owner_id is null then
        raise exception 'Authentication required' using errcode = '28000';
    end if;
    if events is null or jsonb_typeof(events) <> 'array' then
        raise exception 'Events must be an array' using errcode = '22023';
    end if;
    if jsonb_array_length(events) > 100 then
        raise exception 'Batch exceeds 100 events' using errcode = '22023';
    end if;
    -- Serialize writes for this account so a pull cursor cannot skip a
    -- lower sequence allocated by a transaction that commits later.
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
    for event in select value from jsonb_array_elements(events) loop
        if jsonb_typeof(event) <> 'object'
            or not (event ?& array['event_id', 'device_id', 'event_type', 'payload', 'happened_at'])
            or (event - array['event_id', 'device_id', 'event_type', 'payload', 'happened_at']) <> '{}'::jsonb
        then
            raise exception 'Invalid event fields' using errcode = '22023';
        end if;
        -- Validate before looking for a retry, including JSON nulls.
        if coalesce(event->>'event_id', '') = ''
            or coalesce(event->>'device_id', '') = ''
            or coalesce(event->>'event_type', '') !~ '^[a-z][a-z0-9_.]{0,99}$'
            or coalesce(jsonb_typeof(event->'payload'), '') <> 'object'
            or octet_length((event->'payload')::text) > 65536
            or coalesce(event->>'happened_at', '') = ''
        then
            raise exception 'Invalid event values' using errcode = '22023';
        end if;
        select * into existing from public.learning_sync_events
            where user_id = owner_id and event_id = (event->>'event_id')::uuid;
        if found then
            if existing.device_id is distinct from (event->>'device_id')::uuid
                or existing.event_type is distinct from event->>'event_type'
                or existing.payload is distinct from event->'payload'
                or existing.happened_at is distinct from (event->>'happened_at')::timestamptz
            then
                raise exception 'Event ID reused with different content' using errcode = '22023';
            end if;
            event_sequence := existing.sequence;
        else
            insert into public.learning_sync_events
                (user_id, event_id, device_id, event_type, payload, happened_at)
            values (owner_id, (event->>'event_id')::uuid, (event->>'device_id')::uuid,
                event->>'event_type', event->'payload', (event->>'happened_at')::timestamptz)
            returning sequence into event_sequence;
        end if;
        acknowledged := acknowledged || jsonb_build_array(jsonb_build_object(
            'event_id', event->>'event_id', 'sequence', event_sequence::text));
    end loop;
    -- An upload acknowledgement is not a pull cursor.
    return jsonb_build_object('acknowledged', acknowledged);
end;
$$;
revoke all on function public.learning_sync_push(jsonb) from public, anon;
grant execute on function public.learning_sync_push(jsonb) to authenticated;

create function public.learning_sync_pull(after_sequence text default '0', page_size integer default 100)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
    cursor_value bigint;
    changes jsonb;
    next_cursor bigint;
    more boolean;
begin
    if owner_id is null then
        raise exception 'Authentication required' using errcode = '28000';
    end if;
    if after_sequence is null or after_sequence !~ '^(0|[1-9][0-9]*)$'
        or page_size is null or page_size < 1 or page_size > 100
    then
        raise exception 'Invalid cursor or page size' using errcode = '22023';
    end if;
    cursor_value := after_sequence::bigint;
    -- A shared account lock keeps this page and has_more on the same
    -- committed stream, while multiple readers may proceed together.
    perform pg_advisory_xact_lock_shared(hashtextextended(owner_id::text, 0));
    select coalesce(jsonb_agg(jsonb_build_object(
        'sequence', e.sequence::text, 'event_id', e.event_id,
        'device_id', e.device_id, 'event_type', e.event_type,
        'payload', e.payload, 'happened_at', e.happened_at,
        'received_at', e.received_at) order by e.sequence), '[]'::jsonb),
        coalesce(max(e.sequence), cursor_value)
    into changes, next_cursor
    from (select * from public.learning_sync_events
        where user_id = owner_id and sequence > cursor_value
        order by sequence limit page_size) e;
    select exists(select 1 from public.learning_sync_events
        where user_id = owner_id and sequence > next_cursor) into more;
    return jsonb_build_object('events', changes, 'cursor', next_cursor::text, 'has_more', more);
end;
$$;
revoke all on function public.learning_sync_pull(text, integer) from public, anon;
grant execute on function public.learning_sync_pull(text, integer) to authenticated;

commit;
