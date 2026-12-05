# AutoJob — Job discovery and application assistant

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

AutoJob is a **Windows-first, Node.js/Playwright Core automation project** that helps a job seeker discover postings, open real application pages in a dedicated Chrome session, populate supported forms, and record evidence about each application attempt. It integrates with the **Simplify Copilot Chrome extension when its visible Start Application and Autofill controls are available**, falling back to its own form-filling logic.

> **Release:** v1.5.4 (public-safe source edition)
> **Status:** Source code for local use and testing; application sites change frequently. Automated form filling and simulated tests are **not proof** that a real employer received an application. No applicant résumé, passwords, browser sessions, or personal profile are included in this public repository.

## Features

| Area | Capabilities | Limitations |
|---|---|---|
| Job search | Uses up to 100 configured browser searches over multiple job boards/ATS sources; rotates between sources | 100 is a *maximum planned search budget*, not 100 unique jobs; results depend on availability and site behavior |
| Remote job feeds | Reads structured job postings from Jobicy and Remotive | Feeds may be unavailable, delayed or incomplete |
| Matching | Remote-only filtering, title/keyword filtering, candidate deduplication | A title is not sufficient to establish job fit; inspect live postings |
| Browser | Uses Google Chrome's debugging interface via Playwright; keeps a dedicated profile | Login, MFA, CAPTCHA and employer-specific security challenges require human interaction |
| Site preparation | Opens account-based job sites before searching, checks likely session state, recognizes routine cookie banners | `AUTO-ENABLED` means a site may be searched, **not** that authentication is guaranteed |
| Form filling | Contact data, upload inputs, select/radio controls, supported custom dropdowns, multi-step forms, screening answers | Unrecognized required fields or meaningful legal consents should block submission for review |
| Simplify Copilot | Presses the extension's visible Start Application control in each application window, then attempts its Autofill control and fills supported gaps | The extension is separate software, not an API; it must be installed and signed in within AutoJob's Chrome profile |
| Application attempts | Configurable automated final submit (`autoSubmit`) and 200-attempt per-run cap | Attempt is **not** acceptance; a click alone is not a successful application |
| Gmail receipt verification | Optional read-only Gmail OAuth; matches affirmative employer/ATS acknowledgements to each logged job using company, time, and role disambiguation | Requires separate local Gmail authorization; emails that are absent or ambiguous remain unconfirmed |
| Audit | CSV logs, duplicate-submission ledger, verification artifacts, run summaries, review-needed reports | **Only uniquely matched email receipts count as successful submissions**; a browser confirmation remains separate |
| Hang protection | 5-minute inactivity watchdog per application, search, or feed task; logs and skips stalled items | A possible in-flight submission remains uncertain; a frozen Chrome process may require manual restart |

## Configured job discovery sources (27)

AutoJob v1.5.4 includes the following **source IDs in `config.example.json`**, in configured order. These are configured *discovery sources*, **not 27 guaranteed working integrations**: some search via browser, several through site-restricted search results, and two through structured job feeds. An employer's final application page may be hosted on another ATS or need separate login, manual verification, or a form that cannot be submitted automatically.

| # | Source | ID | Discovery method |
|---:|---|---|---|
| 1 | Jobicy | `jobicy` | Public remote-job JSON feed |
| 2 | Remotive | `remotive` | Public remote-job JSON feed |
| 3 | LinkedIn Jobs | `linkedin` | Browser job-board search |
| 4 | Simplify Jobs | `simplify` | Browser job-board search |
| 5 | Greenhouse | `greenhouse` | Site-restricted ATS search |
| 6 | Lever | `lever` | Site-restricted ATS search |
| 7 | Ashby | `ashby` | Site-restricted ATS search |
| 8 | Direct company career pages | `companycareers` | Broad company careers search |
| 9 | Indeed | `indeed` | Browser job-board search |
| 10 | Y Combinator Jobs | `ycombinator` | Browser startup jobs search |
| 11 | Wellfound | `wellfound` | Browser startup jobs search |
| 12 | We Work Remotely | `weworkremotely` | Browser remote jobs search |
| 13 | Remote OK | `remoteok` | Site-restricted remote jobs search |
| 14 | Remote.co | `remoteco` | Site-restricted remote jobs search |
| 15 | Dice | `dice` | Browser tech jobs search |
| 16 | Built In | `builtin` | Browser tech jobs search |
| 17 | Jobright | `jobright` | Site-restricted search |
| 18 | Handshake | `handshake` | Interactive browser jobs search (login required) |
| 19 | SmartRecruiters | `smartrecruiters` | Site-restricted ATS search |
| 20 | Workday | `workday` | Site-restricted ATS search |
| 21 | USAJOBS | `usajobs` | Browser federal jobs search |
| 22 | iCIMS | `icims` | Site-restricted ATS search |
| 23 | ZipRecruiter | `ziprecruiter` | Browser job-board search |
| 24 | Glassdoor | `glassdoor` | Site-restricted search |
| 25 | Monster | `monster` | Browser job-board search |
| 26 | CareerBuilder | `careerbuilder` | Browser job-board search |
| 27 | Welcome to the Jungle (formerly Otta) | `welcometothejungle` | Site-restricted jobs search |

The maximum **100 browser searches** is a run budget, not a promise that every site is visited or that every posting is a unique, eligible job. Jobicy and Remotive are public feeds; source availability depends on each provider, account access, security checks, and changing page structure. The application-attempt cap remains **200**. For source-level details, see [SOURCES.md](SOURCES.md).

## Requirements

- **Windows 10 or 11** (the one-click `.bat` launchers and Chrome startup scripts are Windows-specific).
- **Node.js LTS** (bundles npm): https://nodejs.org/
- **Google Chrome** (standard Windows installation).
- An internet connection and your own accounts on the job sites you intend to use.
- Your own up-to-date **PDF/DOC/DOCX résumé**.
- Optional: **Simplify Copilot** extension, installed in AutoJob's dedicated Chrome profile.
- Optional receipt verification: Google Cloud OAuth **Desktop app** credentials and the Gmail API enabled for your own Google accounts.
- For publishing to GitHub: **Git for Windows** and **GitHub CLI (`gh`)**, signed in to your GitHub account.

The built-in form filler is rules-based and runs locally; no hosted inference service is required.

## Installation — Windows

1. Download or clone this repository, then open its root folder. To clone:

   ```powershell
   git clone https://github.com/adaPlu/AutoJob.git
   cd AutoJob
   ```

   (Use the public `main` branch for the latest source.)

2. Double-click **`EDIT_PROFILE.bat`**. On first use it creates `config.json` and `profile.json` from the included `.example.json` templates and opens them in Notepad.
3. Fill out your own `profile.json`: name, email, phone, geographic location, contact links, work authorization/sponsorship answers, skills, and any specific `applicationAnswers` you can truthfully provide. **Never guess legal, eligibility, or demographic answers.**
4. Put your résumé at **`resume.pdf`** beside `START_ALL.bat`, *or* change `resumePath` in `config.json` to the relative or absolute path of your document.
5. Check `config.json`. The example enables remote filtering, a 100-search budget, a 200-attempt limit and `autoSubmit: true`. **Review answers and try dry-run mode before using automatic final submission.**
6. Double-click **`START_ALL.bat`** to install the Playwright dependency if missing, check configuration, launch/reuse dedicated Chrome, open job sites for login, run searches/applications, and generate results.
7. In the Chrome window, sign in as needed. In the terminal, type **`READY`** to continue or `CANCEL` to stop when asked.

**Privacy:** `config.json`, `profile.json`, your résumé, cookies, Chrome profile and generated results are local files excluded by `.gitignore`. They must not be committed to a public repository.

### Simplify Copilot integration

Run **`SETUP_SIMPLIFY.bat`** once to open the extension installation/help pages **in the dedicated Chrome profile**, and sign in to Simplify there. Enter your applicant profile and résumé in Simplify. The automator checks every tracked application window for Simplify's visible **Start Application** control, presses it once per page location, then looks for the visible Autofill control and fills unresolved supported fields. It does not use a Simplify private API and does not run Simplify's separate Autopilot service. If both tools try to advance forms, disable Simplify's *continuous multi-page autofill* option so AutoJob controls navigation.

### Alternative commands

```powershell
npm install
npm run preflight      # Validate configuration + résumé; no Chrome required
npm run plan           # Inspect planned source/query searches
npm run dry-run        # Do not click final submit
npm test               # Unit and simulated browser tests; requires Chromium for integration tests
npm run report         # Inspect outcome categories
npm run review         # Print items requiring follow-up
```

Run **`START_CHROME.bat`** before using Node directly, unless Chrome is already running under AutoJob's dedicated profile on `http://127.0.0.1:9222`. Default debugging port 9222 is local-only and **must not be exposed to a network**.

## One-click launch and helper scripts

| Script | Purpose |
|---|---|
| `START_ALL.bat` | One-click preflight → Chrome → login staging → search/apply → reports |
| `EDIT_PROFILE.bat` | Create or edit your private applicant and search configuration |
| `CHECK_SETUP.bat` | Preflight without submitting anything |
| `START_CHROME.bat` | Start/reuse the dedicated Chrome profile |
| `SETUP_SIMPLIFY.bat` | Set up the optional Simplify Copilot extension |
| `PRELOGIN_JOB_SITES.bat` | Open configured account-based sites before running searches |
| `RUN_AUTOMATOR.bat` | Run without the full wrapper, after preparation |
| `VIEW_SEARCH_PLAN.bat` | View the search distribution |
| `VIEW_RESULTS.bat` | Summarize per-site searches, attempts, and outcome evidence |
| `REVIEW_BLOCKERS.bat` | Review missing required answers, CAPTCHA, and other blockers |
| `IMPORT_OLD_HISTORY.bat` | Import your own prior local submission history to reduce repeat applications |
| `PUBLISH_TO_GITHUB.bat` | Create and push **public** `adaPlu/AutoJob` through GitHub CLI on your Windows PC |
| `PUSH_CHANGES.bat` | Commit and push later code changes to the existing repository |

## Configuration reference

Settings live in **private `config.json`**. Values from `config.example.json` are a starting point, not guarantees:

```json
{
  "chromeCdpUrl": "http://127.0.0.1:9222",
  "strictRemote": true,
  "autoSubmit": true,
  "requireResumeUpload": true,
  "maxDiscoverySearchesPerRun": 100,
  "maxJobsPerRun": 200,
  "itemInactivityTimeoutMs": 300000,
  "maxJobsPerSource": 12,
  "maxQueriesPerSource": 20,
  "maxPagesPerSearch": 2,
  "profileFile": "profile.json",
  "resumePath": "resume.pdf"
}
```

- `searchQueries`: change the positions/skills searched. Sites without stable native search can rely on site-restricted discovery.
- `sources`: the enabled discovery identifiers. The example includes 27 identifiers: 25 site/ATS categories plus the Jobicy and Remotive feeds.
- `jobUrls`: optional direct employer application URLs to try first (URLs should be supplied voluntarily and reviewed).
- `preferredKeywords`/`skipTitleKeywords`: rules-based filtering and ranking inputs.
- `preLogin`: controls account-site staging, timeouts, and whether unavailable accounts are skipped.
- `simplifyCopilot`: enables the visible extension controls, including `tryStartApplicationButton` and `tryAutofillButton`, with native fallback.
- `siteAcknowledgements`: handles recognized cookie/info banners; this **does not** authorize employment contracts, background checks, attestations, or assessments.
- Legal certification, arbitration, background-check consent, and similar confirmation checkboxes/radio buttons pause for personal review before advancing, even when an extension has already checked them. Complete those steps personally on the employer site.
- `maxJobAttempts`: per-posting retry limit; uncertain prior submissions should not be blindly retried.
- `itemInactivityTimeoutMs`: idle time before a job/form/search/feed is considered stalled; default is `300000` milliseconds (five minutes). A completed page/application milestone resets the timer. Do not set this too low for normal forms and slow sites.

**Counter definitions matter:** `maxJobsPerRun=200` caps *application workflows started* (an application form is present or a recognized Apply/Start Application control is activated), not job listings inspected, final Submit clicks, or completed submissions. Listings rejected for low fit, location, or missing application controls do not consume an application slot. AutoJob also caps inspected postings (default: at least 30 or 10 per application slot, up to 300 by default; configurable with `maxPostingsInspectedPerRun`) so unsuitable listings cannot cause an endless run. `maxDiscoverySearchesPerRun=100` caps planned browser searches, which might stop earlier if either limit is reached.

## Gmail receipt setup (optional, for email-verified submission counts)

The GitHub repository does **not** carry anyone's Gmail credentials or tokens. The browser job-site logins and the account connected to a chat interface **cannot** authorize a standalone Windows Node.js application. Set up local OAuth once for each Gmail account you want AutoJob to inspect.

1. Open the [Google Cloud Console](https://console.cloud.google.com/). Create or choose a project and **enable the Gmail API**.
2. Under **Google Auth platform**, configure the OAuth consent screen (**Branding**, **Audience**, and **Data access**). For personal use choose **External** where appropriate, and add your own Gmail address(es) as **test users** while the app is in testing.
3. In **Google Auth platform → Clients**, create an **OAuth client ID** of type **Desktop app**. Download its JSON configuration, rename it **`gmail-credentials.json`**, and place it in the AutoJob root folder (beside `START_ALL.bat`). **Never commit this file.**
4. Double-click **`CONNECT_GMAIL.bat`** or run `npm run gmail:connect`. A browser opens Google's consent screen; choose the correct Gmail account, grant **read-only** access, and return to the program. Repeat once for each of your accounts if using more than one.
5. Run the job automator normally. It automatically checks recent acknowledgement emails at the end of a live run. Use **`CHECK_GMAIL.bat`** or `npm run gmail:verify` later to catch receipts that arrive after the run. `VIEW_RESULTS.bat` displays the total unique **email-confirmed successes**.

AutoJob only requests the `https://www.googleapis.com/auth/gmail.readonly` scope. It cannot send, delete, or modify mail. OAuth access and refresh tokens are stored locally under `data/gmail-tokens/`; `gmail-credentials.json`, `data/`, and mail evidence are excluded from Git. Gmail setup is optional: without it, a run completes, but its successful **email-confirmed count** is not verified. If Google's consent screen is in **Testing** status, its refresh tokens can expire after seven days; re-run `CONNECT_GMAIL.bat` when authorization stops working. Google may show an unverified-app warning for personal test clients. Review Google's [Gmail Node.js quickstart](https://developers.google.com/workspace/gmail/api/quickstart/nodejs) and [desktop OAuth documentation](https://developers.google.com/identity/protocols/oauth2/native-app).

### Receipt matching and what counts as success

- An attempted submission, a clicked Submit button, or even a browser confirmation screen **does not** increase the email-confirmed success count.
- Gmail search looks for affirmative employer/ATS acknowledgement language (for example, *application received* or *thank you for applying*), with a sender address and a receipt date after the logged attempt.
- An employer/ATS receipt must match the **company and the specific job title** recorded after a submission click. Generic company-only acknowledgements are flagged as ambiguous—even if the log contains just one role at that company. The pre-click write-ahead status `submit-attempted` is **not** evidence of a completed click. One receipt may confirm only **one** logged job. Job-board forwarding notices, promotional alerts, non-job applications, and messages before the attempt do not count.
- A successful match adds `submitted-email-confirmed` to `data/application-log.csv` and records the Gmail message ID, sender, and receipt timestamp in the local ledger. Repeated runs are idempotent and do not double-count the same job.
- Unmatched or ambiguous messages are not assumed to prove failure. Use the employer's dashboard or review the message manually; some employers never send confirmation emails. Gmail's readonly scope is **restricted** by Google, so public distribution to other users may require OAuth verification.

## Workflow and outcome verification

```text
Edit private config/profile + supply résumé
               |
               v
          Preflight checks
               |
               v
      Chrome CDP + pre-login
               |
           READY / CANCEL
               |
               v
   Remote feeds + site searches
               |
           Job deduplication
               |
        Job page + eligibility
               |
      Simplify Copilot (if found)
               |
      Built-in required autofill
               |
    Form blockers / consent review
               |
      Multi-step navigation
               |
    Submit (only if enabled/safe)
               |
 Browser evidence + local submission ledger
               |
      Gmail receipt reconciliation
               |
       Email-confirmed success
```

At the end of a run, inspect:

- `data/application-log.csv`: individual job URL, source, timestamp, status and blocker details.
- `data/submit-ledger.json`: used to guard against duplicates and uncertain submissions.
- `data/prelogin-status.json`: session checks, `AUTO-ENABLED` vs sign-in/security pauses.
- `outbox/last-run-summary.json`: per-site search and attempt counts and run outcomes.
- `outbox/review-needed.csv`: items that need your attention.
- `outbox/verification/`: captured browser evidence, where available.
- `outbox/gmail-verification-summary.json`: Gmail check status, count of unique email-confirmed jobs and ambiguous messages. Gmail body text is not stored.

**Evidence levels:** A browser-observed success message or applied status may indicate the form was submitted; a mere *Submit click* is not sufficient. When the optional read-only Gmail integration is authorized, AutoJob checks for employer/ATS acknowledgements at the end of a run, and `CHECK_GMAIL.bat` can repeat the check later. **Only `submitted-email-confirmed` is included in the successful-submission total.** Missing mail means unconfirmed, not failed; it can take time for an employer to send an acknowledgement. A browser confirmation is tracked separately.

## Troubleshooting

- **`Resume file missing` / `profile.email is missing`:** run `EDIT_PROFILE.bat`, complete the fields and copy your résumé to the path in `config.json`; rerun `CHECK_SETUP.bat`.
- **`Cannot connect to Chrome`:** run `START_CHROME.bat`; keep its window open; ensure `chromeCdpUrl` matches local port 9222 and another process isn't using that port.
- **Simplify doesn't start or autofill:** install and sign in within AutoJob's Chrome profile, not your regular Chrome profile; open an eligible application page and confirm the Simplify panel exposes **Start Application** or **Autofill This Page**.
- **`AUTO-ENABLED (sign-in unverified)`:** searching is permitted but login is *not guaranteed*. Sign in if the site still displays a login form.
- **`HUMAN-VERIFICATION`:** complete any CAPTCHA/MFA manually in Chrome; AutoJob does not bypass these controls. Sign-in, human-verification, and detected legal-attestation blockers leave the corresponding application tab open for your review. AutoJob does **not** resume those tabs or count a manual completion as a submission automatically; verify it on the employer dashboard or with a receipt.
- **Blank or incomplete application:** the employer may use an unsupported form; use `REVIEW_BLOCKERS.bat`, update truthful answers, and retry only if the ledger permits it.
- **`timed-out` or `WATCHDOG` message:** AutoJob waited five minutes without a completed progress milestone, closed the stalled item, and continued. Check `outbox/last-run-summary.json`, `data/application-log.csv`, and `outbox/review-needed.csv`. For possible submissions, verify employer receipt **before** any retry.
- **No completed applications:** check per-site candidate and attempt counts in `VIEW_RESULTS.bat`; the run can discover zero valid postings, encounter site blocks, or stop before submitting.
- **Duplicate concern:** use `IMPORT_OLD_HISTORY.bat` before the first run of a new installation, then inspect the existing ledger rather than resubmitting uncertain applications.
- **PowerShell initialization errors:** prefer `.bat` scripts; the primary launcher does not require a PowerShell script to orchestrate its steps.

## Repository structure

```text
AutoJob/
├── START_ALL.bat, EDIT_PROFILE.bat, CHECK_SETUP.bat
├── CONNECT_GMAIL.bat, CHECK_GMAIL.bat
├── START_CHROME.bat, PRELOGIN_JOB_SITES.bat, SETUP_SIMPLIFY.bat
├── RUN_AUTOMATOR.bat, VIEW_RESULTS.bat, REVIEW_BLOCKERS.bat
├── PUBLISH_TO_GITHUB.bat, PUSH_CHANGES.bat
├── config.example.json, profile.example.json
├── package.json
├── src/            # Feed discovery, watchdog, forms, matching, submission checks
├── scripts/        # Chrome startup & readiness
├── tests/          # Unit and simulated browser workflows
└── docs/           # Security and architecture reference
```

## Publishing, contributing and responsible use

**Never publish** private `config.json`, `profile.json`, résumés, Chrome profiles, cookies, application logs, saved screenshots, `.env` files, credentials or personal responses. Those paths are ignored by Git, and the publishing script also scans the staged files for sensitive patterns; review `git status` yourself before pushing.

Site terms, anti-bot controls, and employer instructions still apply. Do not automate CAPTCHA bypass, make up qualifications, or accept legally meaningful terms on somebody else's behalf. High-volume submissions can be unreliable and may trigger account restrictions.

This is an independently developed workflow; it is **not affiliated with or endorsed by Simplify, LinkedIn, Indeed, or other job boards**. This project is distributed under the **MIT License**. See [LICENSE](LICENSE).


## Five-minute inactivity watchdog (v1.5.2)

Every *individual application attempt*, *browser search*, and *public feed fetch* runs with a **5-minute inactivity limit**. This is **not a 5-minute limit on the entire run**. Meaningful milestones—such as loading the posting, completing an application step, or navigating to another results page—reset the clock.

If a task produces no progress for 300 seconds, AutoJob interrupts that item's browser activity where possible, logs `WATCHDOG`, saves `timed-out` (or `submit-clicked-unverified` if submission may already have occurred), and moves to the next candidate or site. The controller ends normally after the discovery plan has no more available tasks or the configured run limit is reached. If Chrome itself cannot be recovered, it ends the run with a report instead of hanging indefinitely.

Set this in private `config.json` to change the threshold:

```json
"itemInactivityTimeoutMs": 300000
```

This should normally remain at five minutes. Timeout is **not** proof that an application failed to submit: check the target employer site or confirmation email before retrying.

## Technology stack and tooling

| Category | Technology | Usage in the actual codebase |
| --- | --- | --- |
| Language | **JavaScript (ECMAScript modules)** | Application modules under `src/`, tests under `tests/`, Chrome helper scripts under `scripts/` |
| Runtime | **Node.js LTS** | Runs the CLI, filesystem operations, built-in `fetch`, `AbortController`, process and timers |
| Package manager | **npm** | Installs `playwright-core` and runs `check`, `test`, `preflight`, `plan`, `report` scripts |
| Browser automation | **Playwright Core** (`playwright-core`, version declared in `package.json`) | Navigates pages, finds controls, fills form fields, uploads résumé files, takes screenshots, detects dialogs |
| Browser/debugging | **Google Chrome**, **Chrome DevTools Protocol (CDP)** | Attaches automation to dedicated, persistent local Chrome profile (`127.0.0.1:9222`) |
| Windows orchestration | **Batch/CMD (.bat)** | One-click launcher, profile editing, Chrome startup, login stage and result viewers |
| External autofill | **Simplify Copilot Chrome extension** *(optional)* | Uses visible Start Application and Autofill controls when available, then falls back to built-in form logic |
| Gmail confirmation | **Gmail REST API**, **Google OAuth 2.0 Desktop**, **PKCE**, read-only Gmail scope | Opt-in mail access, message searches, matching and confirmation log updates; tokens remain local |
| Discovery APIs | **Jobicy remote jobs API**, **Remotive public remote jobs API** | Reads structured JSON postings; does not submit applications over these APIs |
| Job-site pages | **LinkedIn, Indeed, Simplify, Greenhouse, Lever, Ashby, Workday**, and other sources in `config.example.json` | Browser-based searches or individual application navigation; no private API integration claimed |
| HTTP & parsing | Built-in **Fetch API**, **URL**, **JSON**, HTML DOM and Playwright locators | Requests feeds, normalizes posting URLs and inspects form controls |
| Storage and exports | **JSON, CSV, Markdown, PNG, HTML** | Config, applicant profile, per-run summaries, CSV event logs, evidence files and documentation |
| Deduplication | Node **`crypto` SHA-256** + URL normalization | Distinguishes postings and indexes write-ahead submission ledger records |
| Stall recovery | **AbortController / AbortSignal**, timers, `Promise.race` | 300-second per-task inactivity watchdog and bounded tab cleanup |
| Testing | Node **`node:test`** and **`node:assert/strict`** | Unit tests and integration tests with simulated Chrome/Chromium application pages |
| Version control | **Git**, **GitHub** and **GitHub CLI (`gh`)** | Local history, remote public repository and Windows publishing helper scripts |

**Not part of the stack:** No Python service, database server, cloud hosting or employer-application API is required by this release. Automated completion is best-effort because job websites and security controls change independently.

### Developer and contributor workflow

```powershell
npm install
npm run check       # JavaScript syntax validation
npm test            # Unit tests (browser integrations require a compatible Chromium executable)
npm run preflight   # Check private local config and resume
npm run plan        # Build discovery search plan; no browser required
npm run dry-run     # Open forms without final submissions
npm run report      # Generate human-readable last-run summary
npm run review      # Print saved blockers and timed-out applications
npm run gmail:connect # Authorize read-only Gmail access (optional)
npm run gmail:verify  # Recheck receipt messages for logged applications
```

For the design and abort/timeout behavior, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). For safe operation and data handling, see [`docs/SECURITY.md`](docs/SECURITY.md).

## License

Copyright (c) 2026 adaPlu. This code and documentation are licensed under the [MIT License](LICENSE), permitting use, modification, distribution, and commercial reuse subject to the license terms.

### Complex screening questions and wider search coverage

AutoJob never invents screening answers. For radio groups and industry/experience multi-select checkboxes, it only selects an exact displayed option when `profile.json` contains an **explicit exact question-to-answer mapping** in `applicationAnswers`. For multi-select questions, provide an array of **verified** option labels (or a semicolon-separated string); for single-select questions, provide one exact option label. Protected-class questions, legal attestations and required consent remain for human review even if a saved answer exists. Unknown questions stop submission rather than being guessed.

When a form has unanswered screening controls, AutoJob saves a private question-and-options report under `outbox/review-questions/`; this folder is ignored by Git and must not be uploaded to GitHub. Copy only personally verified facts into the private `profile.json` and rerun after resolving the questions. The program does not silently mark unanswered questions as complete.

For wider discovery, set `maxDiscoverySearchesPerRun` to at least the number of browser-based sources (plus additional rounds as desired), and set `maxQueriesPerSource` above 1 to search each source more than once. `maxJobsPerSource` limits postings inspected on each site; `maxPostingsInspectedPerRun` independently caps all inspected postings. The final application limit `maxJobsPerRun` still counts only applications that begin a workflow, not rejected postings.

### Automatic job-specific cover letters

When an employer's application form requires a cover letter, AutoJob generates one from the **private applicant profile** and text of that specific job posting. It matches only skills explicitly listed in `profile.skills`; optionally documented project descriptions can be supplied under `profile.projects` (each with `name`, `description`, and `technologies`). Never put unsupported experience, awards, or training into the applicant profile.

- A required cover-letter text area receives the generated letter. A required cover-letter PDF or plain-text upload receives a file created in `outbox/cover-letters/`, distinct from the résumé upload. AutoJob verifies that each upload was selected.
- If no cover letter is requested, nothing is generated. Optional cover-letter fields are left alone by default; enable `coverLetter.generateForOptional` if you also want optional letters.
- An existing cover letter is preserved rather than overwritten. If a required field cannot be filled (for example, an unsupported DOCX-only upload), the application stops for review; it does not falsely claim to have provided a letter.
- Set `coverLetter.enabled` to `false` in private `config.json` to disable automatic letters. `coverLetterText` is retained for legacy general-answer fields but is not automatically treated as a newly generated letter.
- Generated files and the candidate's source profile stay in the Git-ignored local folders; they are not committed to GitHub. Letter drafting uses no third-party API or separate web request.

### Applicant-form recognition and résumé verification

Job-board profile editors (such as Jobicy's `/my-profile`) and report-a-broken-link dialogs (such as Remotive's issue-report modal) are **not employer application forms**. They are excluded from autofill and do not consume an application workflow slot. Clicking a listing's Apply button alone is insufficient to count an application; AutoJob must recognize an actual applicant form. If the job board redirects to its own profile editor, the attempt is skipped with an explanation rather than uploading your résumé or changing the site's account profile.

On genuine applicant forms, AutoJob uses the exact First Name and Last Name fields from `profile.json`. It can also fill a **Professional Headline** when `profile.headline` is explicitly supplied and use the already-entered `profile.summary` for an **About me** or **Professional Summary** field. It never invents a title or experience that isn't in the profile.

Résumé upload detection now recognizes explicitly labeled and some hidden upload inputs, verifies the actual selected filename, and excludes cover letters, headshots, banners, and other attachments. An unverified required upload still blocks final submission. Those files and application screenshots remain private under ignored local folders.

### Live redirect guard and full-name fields

Application-slot accounting is based on a vetted application form, **not** an Apply button, a Simplify Start click, or an intermediate profile screen. Before using a slot or submitting, AutoJob rechecks the active page, its form/frame and its destination URL. A late redirect to a job-board profile editor (such as Jobicy's `/my-profile`) is skipped without modifying that profile and without consuming `maxJobsPerRun`.

Some legitimate ATS forms (including Askable-style forms) label a contact input simply **Name**. A repeated label/ID such as `Name name name` now maps to the verified `profile.fullName`, or explicitly supplied first and last name. This does not authorize filling employer, reference, supervisor, or emergency-contact names. Privacy-policy agreements and attestations still require manual review; they are never accepted automatically.

### Chrome GPU launch stability on Windows

Both `START_CHROME.bat` and `scripts/start-chrome.ps1` use Chrome's `--disable-gpu` switch with the dedicated AutoJob profile and CDP port 9222. This avoids a Windows Chrome session failure observed when navigating search tabs after they were created. It **does not disable Chrome extensions**, erase sign-ins, or modify user preferences. If a Chrome instance with that profile is already running, its original startup switches remain in effect until the profile is closed and restarted. Never terminate unrelated Chrome sessions or delete the profile to apply this change.

### Reusing a prelogin tab for discovery (Windows Chrome stability)

When `preLogin.closeLoginTabs` is enabled, AutoJob now keeps **one eligible tab it created during the account-login check** and uses that page for the first job-search query. It closes the other AutoJob-created login tabs. This avoids Chrome's intermittent `Target.createTarget` refusal immediately after closing 15 account tabs. It never adopts, navigates, or closes tabs that the user opened independently, and it never reserves a login-required or CAPTCHA tab. The retained page is closed in the normal search cleanup.

If `preLogin.closeLoginTabs=false`, account tabs remain open as before and discovery creates its own tab. If no eligible AutoJob tab exists, the existing bounded new-tab retry path is used. Startup failure reports now include a short underlying Chrome/Playwright error instead of only the generic instruction. This does not authorize auto-accepting legal agreements or submitting applications during prelogin.

### Persistent application tracking and duplicate prevention

AutoJob saves job outcomes to `data/application-log.csv` and submission states to `data/submit-ledger.json` in the installation folder. These are durable local records, **not an SQL database**. Retain and back up both when updating or moving installations. At startup, the automator reloads both files and skips jobs with confirmed applications, an unverified Submit click, or an interrupted write-ahead Submit attempt; do not retry uncertain submissions until independently checked. URLs are normalized to remove known tracking parameters, including LinkedIn alternate search URLs, Jobright visit tokens, and Handshake search IDs, while preserving distinct job requisition IDs. An older ledger using those tracked URLs is normalized when read, so its protective records continue to work after an update.

This protection is keyed to canonicalized job URLs. An employer posting and an entirely different third-party listing URL may still represent the same opening without sharing a detectable key, so it is **not** proof against every cross-site duplicate. Confirm uncertain submissions through the employer or a receipt before using `src/resolve.js` to permit another attempt. Never delete application history to increase submission counts.


### Resume tailoring and duplicate review

Set `skipLowFit: false` to keep fit scores informational, and `tailorResume: true` to enable local PDF summary tailoring. Install Python and PyMuPDF (`python -m pip install pymupdf`) for tailoring; otherwise the original resume is used. The original is never overwritten. Tailoring uses only skills already present in the source PDF and applicant profile. Generated files remain in the ignored outbox directory.

Protected submissions with matching employer/title or a recognized shared requisition are held for manual duplicate review, not counted as successful applications. Gmail receipt matching still requires a unique role, employer, and submission time.

### Mandatory live-run readiness

START_ALL.bat checks all configured account sessions, rechecks blocked sessions, asks for explicit operator confirmation of unverified sessions, probes Gmail read-only access, and presents recent unresolved employer questions before any search. Postings with unresolved manual or unsupported blockers are automatically held; known answers permit normal application validation, not automatic proof of submission. Legal and demographic questions stay manual. Profile edits are reloaded before searching. Required unanswered questions are prompted directly and saved immediately in private data/screening-answers. A plain answer is posting-specific; REUSE: followed by the answer explicitly authorizes future exact question/type/option matches. Invalid answers are reprompted; CANCEL stops safely. No credentials, legal consents or screening answers are inferred. Confirm Simplify separately and type START only when ready. Run `node src/index.js --readiness-report` for a non-submitting local report in outbox/readiness-report.json. The queue covers the last seven days of unresolved outcomes; new postings can introduce additional blockers. Set gmailVerification.requiredAccounts to the expected email addresses in private config.json if needed. Technical issues remain separate from user-resolvable blockers.

Session checks use visible account menus and site-specific navigation, distinguish public sign-in links from active login forms, and ignore hidden CAPTCHA badges. Unverified is not logged out; after inspecting those tabs the operator may type READY or SESSIONS READY. Actual login, MFA and visible challenges still require resolution. Application and discovery gates use the same visible evidence rather than treating incidental page text as a login failure.

### Crash diagnostics

START_ALL.bat preserves interactive input and displays child errors in the console. Failed stages produce timestamped JSON in outbox/diagnostics and a best-effort outbox/last-error.json pointer. Reports include build, PID, stage, exception name/message/stack and exit code when known. Common credential patterns and URL queries are redacted; logs remain private and should be reviewed before sharing. Operator cancellation is not a crash. The last completed summary is preserved on startup failure; partial failed-run summaries are separate. Hard power loss or killing the entire launcher can prevent any process from writing a final diagnostic; compare current-run-status.json with actual process state.

Question-only readiness: direct ATS pages are inspected in temporary tabs without applying or submitting. Only identified required unanswered questions are prompted. Enter an answer to save it for this posting, or prefix REUSE: to save for future exact matches. SKIP holds the posting; CANCEL stops safely. Already saved answers, optional fields, technical issues, and legal/demographic prompts do not interrupt screening. Unidentified or unsupported blockers are automatically held and reported. START and account/extension checks remain required.

### Monitored pilot
Run `START_ALL.bat --pilot` for at most 5 application workflows, 30 inspected postings and 12 searches. The pilot prioritizes repaired ATS/board adapters, preserves all normal readiness and duplicate checks, and does not change config.json. After any final submit click, transient file validation is not proof of failure: wait for authoritative confirmation and protect uncertain outcomes from automatic retry.

### Expanded monitored test

Run `START_ALL.bat --monitored` for at most 50 posting inspections, 25 searches, and 10 application workflows (lower private limits still apply). All manual readiness, eligibility, duplicate and final submission validation remain enabled. `outbox/desktop-assistance-queue.json` lists unresolved items for operator/remote desktop review; it is not an automatic desktop click executor. Employer-page evidence is separate from independent/email verification. Jobicy registration gates require manual account readiness.

### Recover a blocked account readiness check

`RECHECK` retries unresolved account sessions and recreates unavailable AutoJob-owned tabs; live login/MFA/CAPTCHA tabs are preserved. `PAUSE BLOCKED` explicitly excludes the currently listed blocked sources for this run only (including from screening readiness). Other unresolved sessions still require confirmation and the normal final `START` authorization. No credentials, challenges or screening answers are bypassed. `CANCEL` or Ctrl+C cancels readiness.

### Current-run reporting

The one-click launcher forwards monitored-mode limits to preflight. Exit code 2 is reserved for verified operator cancellation; the launcher stops without generating a misleading current-run report. Per-stage `outbox/launcher-*-result.json` records distinguish completed, canceled and failed invocations. Reports match current summary by PID, start time and build; older summaries and last-error diagnostics are retained as history, not presented as new failures. Legacy summaries without run identity remain historical.

### Job-board navigation safeguards

Jobright: dismiss only the identified Orion resume-tip tour, then use the ordinary Apply control; extract the employer from a corroborated role/company title. Wellfound: recognize profile-based application modals but hold them for manual review until attached-profile resume proof is supported. Jobicy: verify the worker account during readiness; no automatic profile edits. iCIMS: use same-requisition posting frames instead of corporate contact forms. SmartRecruiters custom preliminary questions remain manual-review items.

### ATS attachment evidence

Lever upload widgets require the expected filename plus visible upload success, with no processing or failure indicator. SmartRecruiters custom resume dropzones are inspected separately from profile photos, with matching filename, RESUME attachment type and nonempty attachment ID. Custom one-click and preliminary screens remain manual-review items; required privacy checkboxes are not automatically accepted, even when prechecked.

### Discovery and receipt quality

Known aggregate search URLs are rejected, individual We Work Remotely job URLs are accepted, and structured job links and role-like anchor labels receive discovery priority. Weak labels remain eligible for inspection; final job validation and remote-only rules still apply. Gmail scans now allow up to 400 messages per account, look back up to 90 days, and flag scan limits as partial results. The existing 30-day attempt-to-receipt window remains. RFC Message-ID hashes prevent mirrored receipts being counted twice when available. No historical receipt counts are inferred.

### US-only remote eligibility

Set `usOnly: true` to require evidence that a remote role permits workers in the United States before any application action. Explicit foreign-only locations and unknown worker eligibility are skipped. Worldwide and North America roles remain eligible unless the United States is excluded. Foreign headquarters alone are not disqualifying. Structured applicant location requirements, feed regions, explicit location headings and residency requirements inform this check; ambiguous locations are not assumed US eligible.

### Application quality and resume-grounded letters

`applicationQualityAudit` checks clearly labeled identity/contact fields against the verified applicant profile before advancing and submitting. Mismatches are held for review; unknown screening facts are not guessed. `coverLetter.resumeGrounded` extracts the exact configured PDF used for the application and limits letter qualifications to resume-supported facts. `generateForOptional` includes explicit optional cover-letter slots. Text and native selected file bytes are rechecked before advancing/submitting; unsupported or unverified required letters are held. Files are content-addressed to avoid stale drafts. Employer server upload confirmation is not inferred from native file selection.

### Form quality follow-up

Recognize the observed Jobright cover-letter tour and Betterteam same-requisition native resume entry. Searchable ARIA dropdowns require a linked popup, exact unique choice and explicit committed selection. Approved exact free-text screening answers can survive required-marker and single-line/multiline widget changes. Native resume files are checked against configured bytes; application artifacts distinguish native file selection from ATS upload widgets or attachment IDs. Quality records include visible required-control completion counts; unsupported custom widgets still require manual validation.

### Discovery history gate

By default, normal discovery skips all previously logged normalized job URLs before opening their pages, including invalid listings and unresolved forms. `skipPreviouslyInspected: false` restores the old inspection retry behavior. A newly confirmed screening answer after the last inspection, or an explicit `retryPreviouslyInspectedUrls` entry, can authorize reinspection; neither overrides confirmed, uncertain, ledger-protected or retry-limited submissions. Remove explicit retry entries after their intended use. Search pages filter known candidates before applying candidate limits. History is append-only and prior outcomes are not erased.

### Monitored conversion and source coverage

Monitored runs reserve inspection capacity across planned search tasks, then use deferred candidates round-robin. Jobicy profile-editor redirects pause further Jobicy attempts for that run. Newly approved retries are attempted directly, subject to existing protection. Exact verified residence questions can be answered from the applicant profile. The observed optional unchecked Ashby future-contact opt-in is left unchecked, while checked or required agreements remain held. Kake custom unmarked screening forms and Wellfound external destinations are inspection/manual-review only.
