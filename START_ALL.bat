@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if errorlevel 1 goto :failed

title Job Application Automator - ONE CLICK
echo.
echo ==================================================
echo  ONE CLICK JOB AUTOMATOR - ALL STEPS IN ONE WINDOW
 echo ==================================================
echo.
echo Step 1/5: Check Node.js, applicant profile, resume and dependencies.
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js not installed. Install Node.js LTS and retry.
  goto :failed
)
if not exist "config.json" (copy /y "config.example.json" "config.json" >nul & echo Created config.json from example.)
if not exist "profile.json" (copy /y "profile.example.json" "profile.json" >nul & echo Created profile.json from example.)
if not exist "resume.pdf" (echo NOTE: Put your own resume.pdf here or change resumePath in config.json.)
if not exist "node_modules\playwright-core\package.json" (
  echo Installing browser dependency...
  call npm install --no-audit --no-fund
  if errorlevel 1 goto :failed
)
node scripts\run-logged.js preflight src\index.js --preflight
if errorlevel 1 (
  echo FIRST-TIME SETUP: Open EDIT_PROFILE.bat, complete all required fields, and put your resume.pdf here.
  goto :failed
)

echo.
echo Step 2/5: Start dedicated Chrome profile if needed.
node scripts\wait-chrome.js --probe >nul 2>nul
if errorlevel 1 (
  call "%~dp0START_CHROME.bat"
  if errorlevel 1 goto :failed
)
echo.
echo Waiting for Chrome automation connection...
node scripts\run-logged.js chrome-wait scripts\wait-chrome.js
if errorlevel 1 goto :failed

echo.
echo Step 3/5: Open all job accounts, verify sign-ins, then search and apply.
echo IMPORTANT: Sign into websites and Simplify in Chrome when requested.
echo Type READY to check sessions, then resolve all readiness prompts. START authorizes the live run.
echo Passwords, one-time codes, and CAPTCHAs are always completed in Chrome, not this terminal.
echo.
node scripts\run-logged.js live-run src\index.js %*
set "RUN_RESULT=%ERRORLEVEL%"

echo.
echo Step 4/5: Generate verified application results.
node scripts\run-logged.js report src\report.js
if errorlevel 1 if "%RUN_RESULT%"=="0" set "RUN_RESULT=1"

echo.
echo Step 5/5: Generate applications needing review.
node scripts\run-logged.js review src\review.js
if errorlevel 1 if "%RUN_RESULT%"=="0" set "RUN_RESULT=1"

echo.
echo ==================================================
if not "%RUN_RESULT%"=="0" (
  echo  RUN STOPPED OR FAILED - EXIT CODE %RUN_RESULT%
  echo  See the exact error above and outbox\last-error.json if an error was recorded.
  echo  Timestamped diagnostics: outbox\diagnostics\*.json
  echo  Operator cancellation is not a crash. Check outbox\current-run-status.json.
  echo  No successful applications should be inferred from an empty report.
) else (
  echo  RUN COMPLETE - EXIT CODE 0
)
echo  Check data\application-log.csv and outbox\review-needed.csv
 echo  Browser button clicks are NOT proof of employer acceptance.
echo ==================================================
echo.
pause
exit /b %RUN_RESULT%

:failed
echo.
echo ERROR: Startup failed, no new job-search run was started.
echo See the preceding message for the failed check.
if not exist outbox mkdir outbox
>>outbox\launcher-errors.log echo [%date% %time%] START_ALL startup failed. See console and outbox\diagnostics for details.
echo Diagnostic folder: outbox\diagnostics
pause
exit /b 1
