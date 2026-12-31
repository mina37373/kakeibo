-- Muse連携用の世帯ごとの合言葉（APIキー）。
-- 平文は保存せず SHA-256 ハッシュだけを置く。
-- anon / authenticated からは一切読めない（RLS有効・ポリシーなし・権限剥奪）。
-- 読み書きはサーバー側の service_role 経由のみ。
create table if not exists public.household_api_keys (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null,
  key_hash text not null unique,
  label text not null default 'Muse連携',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

alter table public.household_api_keys enable row level security;
revoke all on public.household_api_keys from anon;
revoke all on public.household_api_keys from authenticated;
grant all on public.household_api_keys to service_role;
