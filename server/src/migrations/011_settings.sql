-- Settings changed in the app (AI providers so far), one JSON value per key.
-- Changes are announced so a worker running in another process picks them up.
create table setting (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

create function notify_setting_change() returns trigger language plpgsql as $$
begin
  perform pg_notify('docket_settings', coalesce(new.key, old.key));
  return null;
end $$;

create trigger setting_change_notify
  after insert or update or delete on setting
  for each row execute function notify_setting_change();
