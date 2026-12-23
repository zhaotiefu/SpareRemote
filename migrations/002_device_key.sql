alter table devices add column if not exists device_key text;

create unique index if not exists devices_device_key_uidx on devices (device_key);
