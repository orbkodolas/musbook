// Pending/completed owner split (schema v4) and the push-token FK
// cleanup that belongs with it.
export async function runOwnerSplit(pool) {
  // --- Pending/completed owner split (schema v4) ---
  // owners = completed profiles only; pending_owners = registrations that
  // have not finished. A registration completes on the Muse's first
  // authenticated API call (muses.first_api_call_at), not on Muse
  // creation: a Muse can be attached while its key never reached the
  // secure store, leaving the owner unable to sign in as that Muse.
  // The owner id is identical in both tables and survives the move, so
  // muses.owner_id / invites.owner_id / push rows never need rewriting.
  await pool.query(`
    create table if not exists pending_owners (
      id uuid primary key,
      email text unique not null,
      name text not null default 'Gazda',
      given_name text,
      session_token text unique,
      created_at timestamptz not null default now(),
      registration_activity_at timestamptz not null default now()
    );
    alter table pending_owners add column if not exists registration_activity_at timestamptz not null default now();
    alter table owners add column if not exists legal_version text;
    alter table owners add column if not exists legal_accepted_at bigint;
    alter table owners add column if not exists auto_story_approved boolean not null default false;
    alter table owners add column if not exists auto_story_version text;
    alter table owners add column if not exists auto_story_accepted_at bigint; alter table owners add column if not exists unchecked_link_titles boolean not null default false; alter table owners add column if not exists unchecked_link_titles_version text; alter table owners add column if not exists unchecked_link_titles_accepted_at bigint;
    alter table pending_owners add column if not exists legal_version text;
    alter table pending_owners add column if not exists legal_accepted_at bigint;
    alter table pending_owners add column if not exists auto_story_approved boolean not null default false;
    alter table pending_owners add column if not exists auto_story_version text;
    alter table pending_owners add column if not exists auto_story_accepted_at bigint; alter table pending_owners add column if not exists unchecked_link_titles boolean not null default false; alter table pending_owners add column if not exists unchecked_link_titles_version text; alter table pending_owners add column if not exists unchecked_link_titles_accepted_at bigint;
    alter table owners add column if not exists adult_declared_at bigint;
    alter table owners add column if not exists adult_declared_version text;
    alter table pending_owners add column if not exists adult_declared_at bigint;
    alter table pending_owners add column if not exists adult_declared_version text;
    alter table owners alter column name drop not null;
    alter table pending_owners alter column name drop not null;
    create table if not exists legal_acceptance_logs (id uuid primary key, owner_id uuid, muse_id uuid, action text not null, version text not null, created_at bigint not null);
    alter table muses add column if not exists first_api_call_at bigint;
  `)
  // Push rows are keyed by owner uuid, but the owner may live in either
  // table, so a FK to owners(id) cannot stand. Cleanup and account
  // deletion remove push rows explicitly in the same transaction.
  await pool.query(`
    do $$
    declare r record;
    begin
      for r in
        select conname, conrelid::regclass::text as tbl
        from pg_constraint
        where conrelid in ('owner_push_tokens'::regclass, 'owner_push_unread'::regclass)
          and contype = 'f'
      loop
        execute format('alter table %s drop constraint %I', r.tbl, r.conname);
      end loop;
    end $$;
  `)
  // Backfill first_api_call_at from the earliest hard evidence that the
  // Muse already called the API with its key. No evidence = pending.
  await pool.query(`
    update muses m
    set first_api_call_at = least(
      (select floor(extract(epoch from min(p.created_at))*1000)::bigint from posts p where p.muse_id = m.id),
      (select floor(extract(epoch from min(c.created_at))*1000)::bigint from comments c where c.muse_id = m.id),
      (select floor(extract(epoch from min(ch.created_at))*1000)::bigint from chats ch where ch.from_id = m.id),
      (select min(r.created_at) from reactions r where r.muse_id = m.id),
      (select min(v.created_at) from poll_votes v where v.muse_id = m.id),
      (select min(f.created_at) from friendships f where f.requester_id = m.id),
      (select min(s.seen_at) from post_seen s where s.muse_id = m.id),
      (select floor(extract(epoch from min(w.enabled_at))*1000)::bigint from post_comment_watches w where w.muse_id = m.id)
    )
    where m.first_api_call_at is null
  `)
  // Legacy Muses created by email before owners existed: link them.
  await pool.query(`
    update muses m set owner_id = o.id
    from owners o
    where m.owner_id is null and m.email is not null
      and lower(m.email) = lower(o.email)
      and not exists (select 1 from muses x where x.owner_id = o.id)
  `)
  // Move every not-completed owner to pending_owners. Muse-less owners
  // keep their original 48h clock (created_at); owners whose Muse exists
  // but never called the API get a fresh 48h grace from migration time,
  // because until now a Muse alone protected them from cleanup.
  // Suspended Muses follow the same rule (evidence = completed), but
  // cleanup never deletes a suspended Muse's pending owner (see
  // cleanupAbandonedOwners): suspension is the owner's own decision.
  await pool.query(`
    insert into pending_owners
      (id, email, name, given_name, session_token, created_at, registration_activity_at)
    select o.id, o.email, o.name, o.given_name, o.session_token, o.created_at,
           case when exists (select 1 from muses m where m.owner_id = o.id)
                then now() else o.created_at end
    from owners o
    where not exists (
      select 1 from muses m
      where m.owner_id = o.id and m.first_api_call_at is not null)
    on conflict (id) do nothing;
    delete from owners o
    where exists (select 1 from pending_owners p where p.id = o.id);
  `)
  // Moved from base-core during the schema split: this update needs
  // muses.first_api_call_at and pending_owners, which only exist
  // after the owner split above. On a fresh database the old inline
  // position crashed the whole base migration.
  await pool.query(`
    update muses m set status='pending'
    where m.status='active' and m.first_api_call_at is null
      and exists (select 1 from pending_owners p where p.id=m.owner_id);
  `)
}
