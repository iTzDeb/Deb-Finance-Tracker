-- Deb Finance Tracker: finance schema for Supabase Postgres.
-- Run once in Supabase SQL editor. Idempotent. Muse, 23 Dec 2026.
create schema if not exists finance;

create table if not exists finance.transactions (
  id bigint generated always as identity primary key,
  ref text not null unique,
  logged_at timestamptz not null default now(),
  txn_date date not null,
  direction text not null check (direction in ('DEBIT','CREDIT')),
  amount numeric(12,2) not null check (amount > 0),
  counterparty text not null default '',
  counterparty_key text not null default '',
  source text not null default '',
  account text not null default '',
  status text not null check (status in ('PENDING','NEEDS REVIEW','CONFIRMED','FORGOTTEN')),
  bucket text, category text, property text,
  notes text not null default '',
  suggested_bucket text, suggested_category text, suggested_property text,
  ai_confidence text, ai_source text,
  accept boolean not null default false,
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists transactions_status_date on finance.transactions (status, txn_date desc);
create index if not exists transactions_payee_date on finance.transactions (counterparty_key, txn_date desc);
create index if not exists transactions_date on finance.transactions (txn_date desc);
create index if not exists transactions_source_date on finance.transactions (source, txn_date desc);
create index if not exists transactions_notes_fts on finance.transactions using gin (to_tsvector('simple', notes || ' ' || counterparty));

create table if not exists finance.rules (
  id bigint generated always as identity primary key,
  counterparty text not null,
  counterparty_key text not null,
  bucket text not null, category text not null,
  property text not null default '',
  trusted boolean not null default false,
  direction text not null default '' check (direction in ('','DEBIT','CREDIT')),
  note text not null default '',
  updated_at timestamptz not null default now(),
  unique (counterparty_key, direction)
);

create table if not exists finance.categories (
  name text primary key,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists finance.bot_questions (
  id text primary key,
  chat text not null default '', message text not null default '',
  question_key text not null default '', payee text not null default '',
  refs text not null default '', evidence text not null default '',
  suggestion text not null default '', status text not null default 'open',
  created text not null default '', resolved text not null default ''
);
create index if not exists bot_questions_status_key on finance.bot_questions (status, question_key);

create table if not exists finance.bot_log (
  id text primary key,
  at text not null default '', action text not null default '',
  payload text not null default '', before text not null default '',
  after text not null default '', status text not null default ''
);

create table if not exists finance.bot_state (
  key text primary key, value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists finance.staging (
  id bigint generated always as identity primary key,
  batch text not null, stamp timestamptz not null,
  direction text not null, amount numeric(12,2) not null,
  counterparty text not null default '', ref text not null default '',
  account text not null default '', source text not null default ''
);
create index if not exists staging_batch on finance.staging (batch);

create or replace view finance.pending as
  select * from finance.transactions
  where status in ('PENDING','NEEDS REVIEW') and not hidden
  order by txn_date desc, logged_at desc;

create or replace view finance.monthly_summary as
  select date_trunc('month', txn_date) as month, bucket, category, direction,
         count(*) as rows, sum(amount) as total
  from finance.transactions where status='CONFIRMED' and not hidden
  group by 1,2,3,4;

create or replace view finance.payee_history as
  select counterparty_key, bucket, category, count(*) as rows,
         sum(amount) as total, max(txn_date) as last_seen
  from finance.transactions where status='CONFIRMED'
  group by 1,2,3;

alter table finance.transactions enable row level security;
alter table finance.rules enable row level security;
alter table finance.categories enable row level security;
alter table finance.bot_questions enable row level security;
alter table finance.bot_log enable row level security;
alter table finance.bot_state enable row level security;
alter table finance.staging enable row level security;
-- No policies: anon/authenticated denied. Server-side service role only.
