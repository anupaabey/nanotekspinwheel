# Spin Wheel on Vercel
1. Push this folder to GitHub and import it in Vercel (or run `npx vercel` in this folder).
2. Vercel dashboard > Storage > add a Postgres database (Neon). It adds DATABASE_URL automatically.
3. Settings > Environment Variables: add ADMIN_PASSWORD (and optionally ADMIN_USER). Redeploy.
4. Customers: your-site.vercel.app   Admin: your-site.vercel.app/admin.html
Tables are created automatically on the first request.
