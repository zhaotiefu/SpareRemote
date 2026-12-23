alter table devices add column if not exists screen_on boolean not null default true;
alter table devices add column if not exists locked boolean not null default false;
alter table devices add column if not exists lock_secure boolean not null default false;
