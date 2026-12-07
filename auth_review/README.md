# Khaja Aada Authentication review package

## Setup (PostgreSQL)
1. Install Node.js and PostgreSQL (or use a hosted PostgreSQL database such as Neon or Supabase).
2. Start PostgreSQL and create the database (optional for local PostgreSQL, since `db.js` auto-creates `khaja_adda` if your user has `CREATEDB`):
   ```sql
   CREATE DATABASE khaja_adda;
   ```
3. Copy `.env.example` to `.env` and configure either `DATABASE_URL` or `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` (set `DB_SSL=true` for hosted DBs that require TLS), plus `SESSION_SECRET`.
4. Run `npm install`.
5. Run `npm start` (from the project root or `auth_review`). Tables from `schema.sql` are created automatically on startup, or you can run `psql -U postgres -d khaja_adda -f schema.sql`.
6. Open `http://localhost:3000` (Live Server on port `5501` also connects to the backend on port `3000`).

The password reset flow in development logs a reset URL to the terminal; it does not send email. Production email delivery is not implemented.
