-- 「現金」が設定画面で2つ見える件の診断（読み取りのみ。金額は出さず件数と0円かどうかだけ）
-- Supabase SQL Editor で実行する。結果を見てからでないと削除SQLは実行しない。

-- 1) 同じ世帯に「現金」資産科目が複数ある世帯と、各科目への参照件数
select
  a.household_id,
  a.id as account_id,
  a.created_at,
  (select count(*) from public.payment_methods pm where pm.account_id = a.id) as payment_method_count,
  (select string_agg(pm.kind, ',') from public.payment_methods pm where pm.account_id = a.id) as payment_method_kinds,
  (select count(*) from public.journal_entries je where je.account_id = a.id) as journal_entry_count,
  (select count(*) from public.journal_entries je
     join public.transactions t on t.id = je.transaction_id
    where je.account_id = a.id and t.description = '繰越残高') as opening_entry_count,
  (select coalesce(sum(je.debit_amount - je.credit_amount), 0) = 0
     from public.journal_entries je where je.account_id = a.id) as balance_is_zero,
  (select count(*) from public.recurring_transactions r
     join public.payment_methods pm on pm.id = r.payment_method_id
    where pm.account_id = a.id) as recurring_via_payment_method_count,
  (select count(*) from public.recurring_transactions r where r.expense_account_id = a.id) as recurring_as_expense_count,
  (select count(*) from public.budgets b where b.account_id = a.id) as budget_count,
  (select count(*) from public.payment_methods pm2
     join public.payment_methods debit on debit.id = pm2.debit_pm_id
    where debit.account_id = a.id) as debit_reference_count
from public.accounts a
where a.name = '現金' and a.type = 'asset'
  and a.household_id in (
    select household_id from public.accounts
    where name = '現金' and type = 'asset' and household_id is not null
    group by household_id having count(*) > 1
  )
order by a.household_id, a.created_at;

-- 2) 世帯をまたいで「現金」が複数見える場合（複数世帯に所属しているユーザー）
select
  hm.user_id,
  count(distinct hm.household_id) as household_count,
  min(hm.joined_at) as first_joined_at
from public.household_members hm
where hm.user_id in (
  select user_id from public.household_members
  group by user_id having count(distinct household_id) > 1
)
group by hm.user_id
having count(distinct hm.household_id) > 1;

-- 3) マルカの支払方法の種類と参照（表示分類の確認用）
select
  pm.household_id,
  pm.kind,
  pm.account_id,
  (select count(*) from public.journal_entries je where je.account_id = pm.account_id) as journal_entry_count,
  (select coalesce(sum(je.debit_amount - je.credit_amount), 0) = 0
     from public.journal_entries je where je.account_id = pm.account_id) as balance_is_zero
from public.payment_methods pm
where pm.name = 'マルカ';

-- 【削除は参照ゼロを確認できた場合だけ】
-- 上の1)で、残高0・journal_entry_count=0・opening_entry_count=0・
-- recurring系=0・budget_count=0・debit_reference_count=0 の行が1件だけあり、
-- もう一方に残高と取引がある場合に限り、その account_id を入れて実行する。
-- 支払方法が紐づいている場合は先にその payment_methods 行も同じ条件で消す。
-- begin;
-- delete from public.payment_methods where account_id = '<参照ゼロのaccount_id>';
-- delete from public.accounts where id = '<参照ゼロのaccount_id>' and name = '現金';
-- commit;
-- 戻し方: 参照ゼロの空科目なので、必要なら設定画面で同名の現金を作り直せる。
-- 取引・残高のある側には触れない。
