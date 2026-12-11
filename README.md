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
既存データの変更・削除はせず、新規取引の追加のみを行う。

- `GET /api/shiro/accounts` — 既存の科目名・支払方法名の一覧（読み取り専用）
- `POST /api/shiro/entries` — 支出を1件登録。仕訳はレシート入力と同じ形
  （借方: 明細の科目 / 貸方: 支払方法に紐づく科目）。
  科目名・支払方法名が既存にない場合は自動作成せず 400 エラー
  （科目を増やすのは設定画面から）。

認証はヘッダー `x-shiro-secret` と環境変数 `SHIRO_API_SECRET` の照合。
必須の環境変数は `SHIRO_API_SECRET` と `SUPABASE_SERVICE_ROLE_KEY` のみ
（すべてサーバー側のみ、`NEXT_PUBLIC_` は付けない）。
`SHIRO_API_SECRET` が未設定の間は無効（503）。

入力先の世帯と入力者は自動で決まる（世帯が1件だけならその世帯、
メンバーが1人ならその人、複数なら owner ロールの人）。
決められない場合のみ、任意の `SHIRO_HOUSEHOLD_ID` / `SHIRO_USER_ID` で
明示できる（設定されていればそちらを優先）。

```bash
curl -X POST https://<デプロイ先>/api/shiro/entries \
  -H 'Content-Type: application/json' \
  -H 'x-shiro-secret: <SHIRO_API_SECRET>' \
  -d '{"date":"2026-12-12","description":"業務スーパー洲本店","payment_method":"現金","lines":[{"account":"食費","amount":3240}]}'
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
