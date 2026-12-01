# Spin Wheel
Requires Node 22.5+ (no npm install needed).

    ADMIN_PASSWORD=yourStrongPassword node server.js

- Customers: http://localhost:3000
- Admin:     http://localhost:3000/admin  (user: admin, or set ADMIN_USER)
- Data is stored in spin.db (set DB_FILE to change). Back it up.
- Winner is chosen on the server; one spin per phone number is enforced by the database.
- Put it behind HTTPS (Nginx/Caddy, or hosts like Render/Railway/a VPS) before going public.
