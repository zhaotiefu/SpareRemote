create table if not exists devices (
  device_id text primary key,
  device_token text not null unique,
  code text not null unique,
  name text not null,
  width integer not null,
  height integer not null,
  apps jsonb not null default '[]'::jsonb,
  last_seen bigint not null,
  frame bytea,
  frame_type text not null default 'image/jpeg',
  frame_at bigint not null default 0,
  commands jsonb not null default '[]'::jsonb,
  controller_token text unique,
  controller_seen bigint not null default 0
);

create table if not exists join_attempts (
  client_key text primary key,
  count integer not null,
  reset_at bigint not null
);

create index if not exists devices_last_seen_idx on devices (last_seen);
