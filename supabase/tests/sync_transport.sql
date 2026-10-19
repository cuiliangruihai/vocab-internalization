-- Run against a migrated Supabase project as postgres. Everything rolls back.
begin;
insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000001', 'sync-test-a@example.invalid'),
    ('00000000-0000-4000-8000-000000000002', 'sync-test-b@example.invalid');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$
declare
    first_event jsonb := '[{"event_id":"00000000-0000-4000-8000-000000000010",
        "device_id":"00000000-0000-4000-8000-000000000020",
        "event_type":"setup.test","payload":{"answer":true},"happened_at":"2026-10-19T00:00:00Z"}]';
    acknowledged jsonb;
    page jsonb;
begin
    acknowledged := public.learning_sync_push(first_event);
    if public.learning_sync_push(first_event) <> acknowledged then
        raise exception 'Retry changed acknowledgement';
    end if;
    if (select count(*) from public.learning_sync_events) <> 1 then
        raise exception 'Retry created duplicate record';
    end if;
    begin
        perform public.learning_sync_push(jsonb_set(first_event, '{0,payload}', '{"answer":false}'));
        raise exception 'Conflicting retry accepted';
    exception when invalid_parameter_value then null;
    end;
    -- A later invalid event must roll back earlier inserts in the same batch.
    begin
        perform public.learning_sync_push(
            jsonb_set(first_event, '{0,event_id}', '"00000000-0000-4000-8000-000000000011"')
            || '[{"unexpected":true}]'::jsonb);
        raise exception 'Invalid batch accepted';
    exception when invalid_parameter_value then null;
    end;
    if (select count(*) from public.learning_sync_events) <> 1 then
        raise exception 'Partial batch persisted';
    end if;
    perform public.learning_sync_push(jsonb_set(first_event, '{0,event_id}',
        '"00000000-0000-4000-8000-000000000012"'));
    page := public.learning_sync_pull('0', 1);
    if jsonb_array_length(page->'events') <> 1 or not (page->>'has_more')::boolean then
        raise exception 'First page is incorrect';
    end if;
    page := public.learning_sync_pull(page->>'cursor', 1);
    if jsonb_array_length(page->'events') <> 1 or (page->>'has_more')::boolean then
        raise exception 'Second page is incorrect';
    end if;
    if (public.learning_sync_pull(page->>'cursor')->'events') <> '[]'::jsonb then
        raise exception 'Cursor replay returned already applied events';
    end if;
    begin
        delete from public.learning_sync_events;
        raise exception 'Client was allowed to delete the stream';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into public.learning_sync_events (user_id, event_id, device_id, event_type, payload, happened_at)
        values ('00000000-0000-4000-8000-000000000002',
            '00000000-0000-4000-8000-000000000013',
            '00000000-0000-4000-8000-000000000020', 'setup.test', '{}', now());
        raise exception 'Client was allowed to bypass the push function';
    exception when insufficient_privilege then null;
    end;
end;
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
do $$
begin
    if (select count(*) from public.learning_sync_events) <> 0
        or (public.learning_sync_pull()->'events') <> '[]'::jsonb
    then
        raise exception 'Another account can read records';
    end if;
    -- Event IDs are scoped to an account, not shared globally.
    perform public.learning_sync_push('[{"event_id":"00000000-0000-4000-8000-000000000010",
        "device_id":"00000000-0000-4000-8000-000000000021",
        "event_type":"setup.test","payload":{},"happened_at":"2026-10-19T00:00:00Z"}]');
    if (select count(*) from public.learning_sync_events) <> 1 then
        raise exception 'Account event namespace is incorrect';
    end if;
end;
$$;

set local role anon;
do $$
begin
    if (public.learning_sync_protocol()->>'protocol')::integer <> 1 then
        raise exception 'Protocol check failed';
    end if;
    begin
        perform public.learning_sync_pull();
        raise exception 'Anonymous user can pull';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.learning_sync_push('[]');
        raise exception 'Anonymous user can push';
    exception when insufficient_privilege then null;
    end;
end;
$$;
reset role;
rollback;
select 'Sync transport tests passed; test users and events rolled back' as result;
