BONSU SPACE FOUNDATION - Backend + Developer Server

Quick start
1. Create `.env` from `.env.example` and set `ADMIN_KEY`.
2. Run `RUN-DEV.bat` (or `npm run dev` if env vars are already set).
3. Open `http://127.0.0.1:5501`.

Important
- Do not use VS Code Live Server on port 5500 for form testing.
- Port 5500 returns HTTP 405 for POST on /api/contact.
- Contact + admin APIs work when backend server is running on port 5501.

What you get
- Static site hosting for all html/image files.
- Contact backend: POST /api/contact
- Local message storage: data/messages.json
- Admin backend: auth-protected APIs for list/update/delete/import/export
- Auto browser refresh when you save project files.
- Spam protection: honeypot + rate limiting (5 submissions / 10 minutes per IP).

Contact form flow
- contact.html posts to /api/contact
- Successful submission redirects to /thank-you.html
- Messages are written to data/messages.json
- Honeypot field blocks basic bots.
- Rate limit redirects to /contact.html?error=rate_limit for browser form posts.

Admin dashboard
- Open: http://127.0.0.1:5501/admin.html
- Sign in using ADMIN_KEY
- Features:
  - Load/search/filter/sort messages
  - Mark read/unread
  - Delete single or selected
  - Export CSV
  - Backup JSON
  - Restore JSON (replace) or import JSON (append)
  - Auto logout after 15 minutes inactivity

Email notifications (optional)
Set these env vars to receive new-message emails:
- RESEND_API_KEY=<your_resend_api_key>
- NOTIFY_TO_EMAIL=<recipient@domain.com>
- NOTIFY_FROM_EMAIL=BONSU SPACE FOUNDATION <onboarding@resend.dev>

Stop server
- Press Ctrl + C in terminal.

Legacy static-only server
- npm run dev:static

Deploying live (Render)
1. Push this project to GitHub.
2. In Render, create a new Web Service from the repo.
3. Render detects render.yaml automatically.
4. Add secrets:
   - ADMIN_KEY
   - RESEND_API_KEY (optional)
   - NOTIFY_TO_EMAIL (optional)
5. Deploy.

Deploying live (Railway)
1. Push this project to GitHub.
2. In Railway, create a new project from the repo.
3. Add env vars:
   - NODE_ENV=production
   - HOST=0.0.0.0
   - ADMIN_KEY=<your-private-key>
   - RESEND_API_KEY=<optional>
   - NOTIFY_TO_EMAIL=<optional>
4. Start command: npm start
5. Deploy.
