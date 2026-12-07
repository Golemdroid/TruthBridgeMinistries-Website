-- Truth Bridge Ministries: Bible request table for Supabase (Postgres).
-- Run once in Supabase → SQL Editor. Safe to run again: it only creates what is missing
-- and replaces the functions.
--
-- Column names follow the earlier request system, so its export loads as-is.
-- The website's form adds language, heard, message, consent_at, duplicate_of and ip_hash.

create table if not exists public.bible_requests (
  id                      text primary key default gen_random_uuid()::text,
  name                    text not null,
  email                   text,
  phone                   text,
  street                  text not null,
  street2                 text,
  city                    text not null,
  province                text not null
                            check (province in ('AB','BC','MB','NB','NL','NS','NT','NU','ON','PE','QC','SK','YT')),
  postal_code             text not null,
  country                 text not null default 'Canada',
  language                text not null default 'English',
  heard                   text,              -- "How did you hear about us?"
  message                 text,              -- prayer request / note from the requester
  source                  text not null default 'direct',  -- referring site, or 'direct'
  status                  text not null default 'pending'
                            check (status in ('pending','packed','shipped','delivered','cancelled')),
  shipped_at              timestamptz,
  delivered_at            timestamptz,
  tracking_number         text,
  tracking_url            text,
  notes                   text,              -- volunteers' internal notes
  ship_code               text,
  carrier                 text,
  postage_type            text,
  shipping_cost           numeric(10,2),
  shipping_cost_currency  text not null default 'cad',
  label_format            text,
  shipped_via             text,
  duplicate_of            text references public.bible_requests(id),  -- earlier request at the same address
  ip_hash                 text,              -- salted hash for rate limiting; raw IPs are never stored
  consent_at              timestamptz,       -- when the requester agreed to the privacy policy
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz        -- set = hidden test/removed record (kept, never counted)
);

create index if not exists bible_requests_status_idx   on public.bible_requests (status);
create index if not exists bible_requests_created_idx  on public.bible_requests (created_at);
create index if not exists bible_requests_email_idx    on public.bible_requests (lower(email));
create index if not exists bible_requests_postal_idx   on public.bible_requests (upper(replace(postal_code, ' ', '')));
create index if not exists bible_requests_ip_idx       on public.bible_requests (ip_hash, created_at);

-- Keep updated_at current on every change.
create or replace function public.bible_requests_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists bible_requests_touch on public.bible_requests;
create trigger bible_requests_touch before update on public.bible_requests
  for each row execute function public.bible_requests_touch();

-- Lock the table down: the public (anon) key can neither read nor write it.
-- Only the website's server code, using the service key stored in Vercel, can reach it.
alter table public.bible_requests enable row level security;
revoke all on public.bible_requests from anon, authenticated;


-- How many requests count toward this month's cap (UTC months; cancelled and deleted don't count).
create or replace function public.bible_requests_this_month() returns integer
language sql stable set search_path = '' as $$
  select count(*)::int from public.bible_requests
  where status <> 'cancelled' and deleted_at is null
    and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;


-- Saves one request from the website form, enforcing the rules in a single step so two
-- people submitting at the same moment can't both take the last slot of the month.
-- Returns {"ok":true,"id":...} or {"ok":false,"code":"full"|"rate_limited"|"already_requested"}.
create or replace function public.submit_bible_request(r jsonb, monthly_limit integer, max_per_ip_per_day integer default 5)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  postal_key text := upper(replace(r->>'postal_code', ' ', ''));
  dup_id     text;
  new_id     text;
begin
  perform pg_advisory_xact_lock(hashtext('submit_bible_request'));

  if public.bible_requests_this_month() >= monthly_limit then
    return jsonb_build_object('ok', false, 'code', 'full');
  end if;

  if coalesce(r->>'ip_hash', '') <> '' and (
       select count(*) from public.bible_requests
       where ip_hash = r->>'ip_hash' and created_at > now() - interval '1 day'
     ) >= max_per_ip_per_day then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  -- One Bible per person: same email, or same name at the same address.
  if exists (
       select 1 from public.bible_requests
       where status <> 'cancelled' and deleted_at is null
         and ((coalesce(r->>'email', '') <> '' and lower(email) = lower(r->>'email'))
           or (upper(replace(postal_code, ' ', '')) = postal_key
               and lower(trim(street)) = lower(trim(r->>'street'))
               and lower(trim(name)) = lower(trim(r->>'name'))))
     ) then
    return jsonb_build_object('ok', false, 'code', 'already_requested');
  end if;

  -- Someone else at an address that requested in the last 12 months: accept, but flag it.
  select id into dup_id from public.bible_requests
  where upper(replace(postal_code, ' ', '')) = postal_key
    and lower(trim(street)) = lower(trim(r->>'street'))
    and status <> 'cancelled' and deleted_at is null
    and created_at > now() - interval '12 months'
  order by created_at limit 1;

  insert into public.bible_requests
    (name, email, phone, street, street2, city, province, postal_code, heard, message, source,
     duplicate_of, ip_hash, consent_at)
  values
    (r->>'name', nullif(r->>'email', ''), nullif(r->>'phone', ''), r->>'street', nullif(r->>'street2', ''),
     r->>'city', r->>'province', r->>'postal_code', nullif(r->>'heard', ''), nullif(r->>'message', ''),
     coalesce(nullif(r->>'source', ''), 'direct'), dup_id, nullif(r->>'ip_hash', ''), now())
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', new_id, 'duplicate_of', dup_id);
end $$;


-- Public totals for the impact dashboard. No personal data leaves the database.
create or replace function public.bible_request_impact() returns jsonb
language sql stable set search_path = '' as $$
  with live as (select * from public.bible_requests where deleted_at is null),
  sent as (select * from live where status in ('shipped','delivered'))
  select jsonb_build_object(
    'requested',       (select count(*) from live where status <> 'cancelled'),
    'shipped',         (select count(*) from sent),
    'provinces',       coalesce((select jsonb_object_agg(province, n)
                                 from (select province, count(*) n from sent group by province) p), '{}'::jsonb),
    'fulfillmentDays', (select round((avg(extract(epoch from shipped_at - created_at)) / 86400)::numeric, 2)
                        from sent where shipped_at is not null),
    'shippingCost',    (select round(avg(shipping_cost), 2) from sent where shipping_cost is not null),
    'shippingBasis',   (select count(*) from sent where shipping_cost is not null)
  );
$$;

-- Only the server (service role) may call these.
revoke all on function public.bible_requests_this_month()              from public, anon, authenticated;
revoke all on function public.submit_bible_request(jsonb, integer, integer) from public, anon, authenticated;
revoke all on function public.bible_request_impact()                   from public, anon, authenticated;
grant execute on function public.bible_requests_this_month()              to service_role;
grant execute on function public.submit_bible_request(jsonb, integer, integer) to service_role;
grant execute on function public.bible_request_impact()                   to service_role;
grant all on public.bible_requests to service_role;
