@echo off
cd /d "%~dp0"
echo Adding V12 ecosystem feed intake to SonicStream...
git add server.ts server\v12-feed-intake.ts .gitignore
git commit -m "feat(ecosystem): signed V12 feed intake at /api/ecosystem/feed/events"
git push
echo.
echo Done. Render redeploys SonicStream automatically. You can close this window.
pause
