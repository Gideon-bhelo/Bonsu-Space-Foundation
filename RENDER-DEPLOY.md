RENDER DEPLOY CHECKLIST (BONSU SPACE FOUNDATION)

1) Keep secrets local
- .env must stay local only.
- .gitignore already blocks .env from commits.

2) Push code to GitHub (safe)
- Commit project files.
- Do NOT include .env.

3) Create Render service
- Render Dashboard -> New -> Web Service
- Connect your GitHub repo
- Render reads render.yaml automatically

4) Set environment variables in Render
- ADMIN_KEY = (copy from your local .env)
- RESEND_API_KEY = (optional)
- NOTIFY_TO_EMAIL = (optional)
- NOTIFY_FROM_EMAIL = BONSU SPACE FOUNDATION <onboarding@resend.dev>

5) Deploy and test
- Open: https://<your-render-url>/contact.html
- Submit contact form
- Open: https://<your-render-url>/admin.html
- Sign in with ADMIN_KEY and verify message appears

6) Security follow-up
- If ADMIN_KEY was ever shared, rotate it:
  - Change local .env ADMIN_KEY
  - Update ADMIN_KEY in Render env vars
  - Redeploy
