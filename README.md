# Afri Meals restaurant system

Customers scan the QR code on their table, see the menu and today's offers, and order. The order goes straight to the kitchen. When the kitchen marks it ready, the waiter sees it, serves it and marks it paid. The customer then rates the meal, and the owner sees every rating. Everything works in **Kinyarwanda and English**.

| Who | Where | What they do |
|---|---|---|
| Customer | Scan the table QR code (`/?t=…`) | Menu, offers, order, live status, rate the meal |
| Kitchen | `/staff.html` + PIN | New orders (with a sound), start cooking, mark ready |
| Waiter | `/staff.html` + PIN | Serve ready orders, mark them paid |
| Admin / owner | `/staff.html` + PIN | Today's sales, menu and photos, offers, tables and QR codes, staff PINs, feedback, restaurant info |

## Set it up (about 20 minutes)

### 1. Supabase (free): the database
1. Create a project at https://supabase.com, for example "afrimeals".
2. Open **SQL Editor → New query**, paste everything from `supabase/schema.sql`, and click **Run**.
   This creates 9 tables with their own QR codes, a sample menu and the first admin.
3. Go to **Project Settings → API**. Copy the **Project URL** and the **anon public** key into `web/config.js`.

### 2. Netlify: put it online
1. On Netlify: **Add new site → Import an existing project → GitHub**, and choose this repo.
2. Leave the build command empty. The publish folder is set to `web` by `netlify.toml`.
3. Deploy. Your site will be at something like `https://afrimeals.netlify.app`.

### 3. First login (do this straight away)
1. Open `https://YOUR-SITE/staff.html` and enter the starting admin PIN: **246810**.
2. Go to **Abakozi (Staff)**, edit "Owner", and set **your own 6-digit PIN**. Anyone who reads this README knows the starting one.
3. Add your kitchen staff and waiters, each with their own PIN.

### 4. Fill it in
- **Resitora (Restaurant):** name, address, opening hours, phone, MTN MoMo merchant code and the welcome photo.
- **Menu:** delete the sample dishes and add yours, with photos taken on the phone. Untick "Available today" when a dish runs out.
- **Poromosiyo (Offers):** special offers with a photo and an end date. They disappear by themselves after that date.
- **Ameza na QR (Tables):** print the QR codes and stick each one on its own table. Each code only works for its own table. If a code gets copied or damaged, tap **New code** and print it again.

## Good to know
- Staff screens refresh every 4 seconds. Keep the kitchen tablet on the Kitchen tab with sound on.
- After 15 wrong PINs in 10 minutes, all PIN logins pause for 10 minutes. This stops guessing.
- Staff stay logged in for 16 hours on a device, then must enter their PIN again.
- Photos are shrunk on the phone before saving, so the free Supabase plan is plenty.
- MoMo payments aren't checked automatically. The customer shows the waiter their SMS, and the waiter taps **Yishyuye (Paid)**.
- Ask a Kinyarwanda speaker to read through the wording in `web/i18n.js`.

## Files
- `supabase/schema.sql`: database, security rules and all server functions
- `web/index.html` + `web/menu.js`: customer screen
- `web/staff.html` + `web/staff.js`: kitchen, waiter and admin
- `web/i18n.js`: all English and Kinyarwanda text
- `web/config.js`: your Supabase address and key
