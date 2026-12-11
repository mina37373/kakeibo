This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## シロ（Muse）入力用API

チャットでレシート写真を送り、シロが読み取って家計簿に入力するための入口。
既存データの変更・削除は原則せず、新規取引の追加が中心。
例外は税率の後付け（PATCH）、合計金額が同じ場合の明細差し替え（PUT）、
本人の指示で入力した取引の取り消し（DELETE）のみ。
分析のための読み取りもできる（いずれも読み取り専用）。

- `GET /api/shiro/accounts` — 既存の科目名・支払方法名の一覧（読み取り専用）
- `GET /api/shiro/transactions` — 直近の取引と仕訳明細（読み取り専用）。
  `?limit=`（既定50、最大500）、`?from=YYYY-MM-DD`、`?to=YYYY-MM-DD` で絞り込み可。
  各取引に date / description / memo と、明細（科目名・debit_amount・
  credit_amount・memo）を含む。日付の新しい順。
- `GET /api/shiro/summary` — 月別・勘定科目別の集計（読み取り専用）。
  `?month=YYYY-MM` 指定時はその月、未指定時は直近12ヶ月。
  科目名・type 別に debit / credit 合計（net = debit − credit）を返す。
- `POST /api/shiro/entries` — 取引を1件登録。仕訳はレシート入力と同じ形
  （借方: 明細の科目 / 貸方: 支払方法に紐づく科目、または
  `credit_account` で直接指定した科目）。
  貸方は `payment_method`（支払方法名）と `credit_account`（貸方科目名）の
  どちらか一方を必須とし、両方指定・どちらも無しは 400 エラー。
  `credit_account` は収入入力（借方: 資産科目 / 貸方: その他収入など）に使う。
  明細 `lines[]` には任意で `tax_rate`（0 / 8 / 10、パーセント表記）を
  指定でき、`journal_entries.tax_rate` に保存される。`amount` は税込金額
  として扱い、`tax_included` は既定で `true`（任意で明示も可）。
  税率未指定の明細は従来通り税率なし（null）で登録される。
  値引き明細は `amount` をマイナスで指定できる（例: ポイント値引き
  `{ "account": "食費", "amount": -67, "memo": "dポイント値引き" }`）。
  借方に負の `debit_amount`、貸方（支払方法科目）にも同額の負の
  `credit_amount` として保存され、アプリの明細・集計ではマイナス表示・
  差し引きになる。`lines` の合計は正でなければならない（0以下は 400）。
  PUT の合計一致判定もマイナス込みの合計で行う。
  科目名・支払方法名が既存にない場合は自動作成せず 400 エラー
  （科目を増やすのは設定画面から）。
- `PATCH /api/shiro/entries` — 既存取引の借方明細に税率だけを後付けする。
  `{ "transaction_id": "...", "tax_rate": 8 }` を受け、該当取引の
  借方明細（debit_amount > 0）の `tax_rate` のみ更新する。
  金額・科目・日付等は変更できない。
- `PUT /api/shiro/entries` — 入力済み取引の明細を差し替える（入力し直し用）。
  `{ "transaction_id": "...", "payment_method": "美奈PayPay"（任意）,
  "lines": [{ "account": "おやつ代", "amount": 470, "memo": "任意",
  "tax_rate": 8 }] }` を受け、該当取引の仕訳明細を新しい借方明細＋
  貸方（支払方法科目）で置き換える。新しい明細の合計金額が元の取引合計と
  一致する場合のみ許可し、不一致は 400 で何も変更しない。
  日付・摘要は変更できない。`payment_method` 省略時は元の貸方科目を
  引き継ぐ。置き換えは既存明細の削除→新規明細の挿入で、挿入に
  失敗したら元の明細を復元するよう試みる（結果は `restored` で返す）。
- `DELETE /api/shiro/entries` — 取引を1件削除する（本人の指示で入力した
  取引の取り消し用）。`{ "transaction_id": "..." }` を受け、該当取引の
  `journal_entries` と `transactions` を削除する。取引が存在しない場合は
  404。明細の削除後に取引の削除に失敗したら、元の明細を復元するよう
  試みる（結果は `restored` で返す）。

認証はヘッダー `x-shiro-secret` と環境変数 `SHIRO_API_SECRET` の照合。
必須の環境変数は `SHIRO_API_SECRET` と `SUPABASE_SERVICE_ROLE_KEY` のみ
（すべてサーバー側のみ、`NEXT_PUBLIC_` は付けない）。
`SHIRO_API_SECRET` が未設定の間は無効（503）。

入力先の世帯と入力者は自動で決まる（世帯が1件だけならその世帯、
複数あっても owner メンバーがいる世帯・実際に取引や科目が紐づいている世帯が
1つだけならそれ。入力者はメンバー、世帯の作成者、既存取引の作成者の順）。
本番DBでは `household_members` の取得や `accounts.household_id` での絞り込みが
Bad Request になるため、クエリには存在未確認のカラム名を書かず
`select('*')`＋JS側判定にしている。
決められない場合のみ、任意の `SHIRO_HOUSEHOLD_ID` / `SHIRO_USER_ID` で
明示できる（設定されていればそちらを優先）。

### 世帯・ユーザーを手動で指定する場合（1回だけ）

自動判定で「世帯が複数あるため自動で決められません」等が出たら、
以下を1回だけ行えばよい。以後は設定不要。

1. Supabase ダッシュボード → Table Editor → `households` を開き、
   普段使っている世帯の行の `id` をコピーする。
   （どの行か分からない場合は、Table Editor で `transactions` を開き、
   自分の取引に付いている `household_id` をコピーする）
2. Vercel → kakeibo プロジェクト → Settings → Environment Variables で
   `SHIRO_HOUSEHOLD_ID` にその値を追加して保存する。
3. 入力者も決まらないと言われた場合は、Supabase → Authentication → Users で
   自分のユーザーの UID をコピーし、同じく `SHIRO_USER_ID` に追加する。
4. Vercel で再デプロイ（Deployments → 最新の「…」→ Redeploy）する。

```bash
curl -X POST https://<デプロイ先>/api/shiro/entries \
  -H 'Content-Type: application/json' \
  -H 'x-shiro-secret: <SHIRO_API_SECRET>' \
  -d '{"date":"2026-12-12","description":"業務スーパー洲本店","payment_method":"現金","lines":[{"account":"食費","amount":3240}]}'
```

収入入力（貸方科目を直接指定）の例:

```bash
curl -X POST https://<デプロイ先>/api/shiro/entries \
  -H 'Content-Type: application/json' \
  -H 'x-shiro-secret: <SHIRO_API_SECRET>' \
  -d '{"date":"2026-12-01","description":"洲本ペイ プレミアム分","credit_account":"その他収入","lines":[{"account":"すもとペイ","amount":10000,"tax_rate":0}]}'
```

### トラブルシューティング（500エラー時）

DBエラー時はレスポンスに `supabase_error: {code, message, hint}` が付く。
`code` で切り分ける（対処SQLは Supabase ダッシュボードの SQL Editor で実行。
既存データの変更・削除はしないこと）。

- `42501`（permission denied）: service_role への権限不足。対象テーブルに
  GRANT する。例:

  ```sql
  grant select, insert, update, delete on public.accounts to service_role;
  grant select, insert, update, delete on public.payment_methods to service_role;
  grant select, insert, update, delete on public.transactions to service_role;
  grant select, insert, update, delete on public.journal_entries to service_role;
  grant select on public.households to service_role;
  grant select on public.household_members to service_role;
  ```

- `42703`（column does not exist）: `accounts.household_id` などの列が
  本番DBに未追加の可能性。列追加の例:

  ```sql
  alter table public.accounts
    add column if not exists household_id uuid references public.households(id);
  ```

  既存行への household_id の backfill（埋め戻し）は、内容を確認してから
  別途行うこと。自動では行わない。
