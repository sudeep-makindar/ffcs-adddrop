# FFCS Sniper

A Chrome / Firefox extension for VIT FFCS. Rank your teachers ahead of time, and when
registration opens on VTOP it picks them for you. If a class is full or VTOP rejects it,
it moves on to your next choice.

Comes loaded with the **Winter Semester 2026-27 Course Offered List (VIT Chennai, 3,354 classes)**
and the **25BCE programme sheet**. The look and the theory↔lab pairing rules follow
[ffcsmaker](https://github.com/mrRR7/ffcsmaker), and it can import ffcsmaker's timetable JSON.

## Install

**Chrome / Edge / Brave:** `chrome://extensions` → turn on Developer mode → **Load unpacked** → pick this folder
(or unzip `dist/ffcs-sniper-chrome.zip` and pick that folder).

**Firefox (128+):** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick
`dist/firefox/manifest.json`. Then open the toolbar popup and click **Grant access**: Firefox
makes VTOP access opt-in. Temporary add-ons are removed when Firefox restarts, so load it again
on registration day.

The planner opens on its own the first time.

## Before registration day

1. **Planner** (popup → *Open planner*)
   - Your 25BCE courses are already listed. Electives (3xx) start switched **off**, so switch on the ones you're taking.
     BAHSM100 and ANCILLARY don't appear under those codes in the offered list, so search for the real course code and add it.
   - **Drag courses** into the order you want them registered. Put the one with the most contested teacher first.
   - Click a course and **Add** teachers in order of preference. The first one you add is #1. Hover a row to see it on the
     timetable. ✕ tags mark clashes with your other #1 picks, and the `25BCE` tag marks the slot pairings from your programme sheet.
   - Use *Import* to bring in an ffcsmaker JSON export. If the file holds several timetables, they become picks #2, #3 and so on.
2. **Settings:** the defaults are fine. "Hold the slot if every teacher is full" is off by default. Turn it on if keeping
   your timetable matters more to you than keeping the teacher.
3. Click **Export** to save a backup of your plan.

## On registration day

1. Open the login page before it opens (automatic login uses typed or browser-filled credentials): `https://vtopregcc.vit.ac.in/RegistrationNew/` (Chennai) or VTOP.
2. Arm the sniper (popup, planner, or the panel on VTOP, or press **Alt+Shift+A** on VTOP) and pick a mode:
   - **Assist** highlights your ranked rows (`#1`, `#2 FULL`…), pre-selects the best open theory and lab, and leaves
     pressing *Register* to you. **Alt+Shift+G** does the press for you.
   - **Auto** selects the class, presses *Register*, accepts the "Are you sure?" prompt, reads VTOP's result, falls
     through to your next pick if it failed, then opens the next course on the list.
3. Click **Course Registration** in the VTOP menu once. If VTOP says registration isn't open yet, the sniper re-clicks that
   menu entry every few seconds (5 by default; please don't go lower) until it opens.

The panel in the bottom-right corner shows the current page, your picks for it (available / full / not listed / target),
your progress, and a log. Click **–** to shrink it to a pill.

## Add/drop: seat watch

Turn on **Seat watch** (popup, planner top bar, the panel, or **Alt+Shift+W** on VTOP), arm it in **Auto** mode, and leave a
tab open on the course registration list (`https://vtopregcc.vit.ac.in/RegistrationNew/`). It then:

1. **Learns** how VTOP loads each course page. It opens each course you don't have yet once, and records the request VTOP
   itself makes. A course you already hold, which has only a Drop button, borrows that request with its own course id swapped in.
2. **Checks seats in the background** every second (*Check every*): each round fetches every course you still need at
   once, category by category, by replaying that request with your session and a fresh CSRF token. The page you're
   looking at doesn't change. Every minute it also re-scans every course VTOP offers (new teachers, seat counts).
3. **Grabs** the moment a ranked class that beats what you hold has a seat. With *Register directly* (Settings →
   Registration, on by default) it sends VTOP's own Register request straight from the background, built exactly the
   way VTOP's Register button builds it (checked against every registration recorded on 24 Oct), for every course of a
   category at once. Courses are opened with the request VTOP's own list buttons send, so nothing has to be clicked first.
   With it off, it opens the course, selects the class and presses Register like you would.
4. **Swaps** (with *Swap to a better teacher* on, the default):
   - **Courses you hold**: VTOP stops showing a course's seats once you're registered in it, so a better teacher there
     can't be seen. With *Look inside courses you hold* on, every few minutes (5 by default) it drops such a course on
     View / Modify, looks, and registers the best open class straight away, your old one if nothing is better (the course is
     unregistered for about 2–3 seconds). It only does this when your own class had at least 5 free seats when last seen, so
     it can surely take it back, and never for a course whose seats it has never seen.
   - **★ courses**: if a better class for a ★ course is open but a lower-priority course you hold sits in its slot, it
     drops that course, registers the ★ one, then re-registers the dropped course in a class that fits. It does this only
     when the dropped course has another ranked class that fits; otherwise you're alerted instead.
   - If VTOP asks for an **e-mail OTP** to drop, you're alerted to type it on VTOP; it presses Yes and carries on. Looking
     inside held courses then pauses, since every drop would need you.
5. **Better teachers join your ranks**: when VTOP shows a teacher (including ones missing from the PDF) who rates better
   than some of your picks, they're ranked in above those picks (tagged *auto-added* in the planner). Never one you
   removed, one in the other theory half, or one that clashes with your other courses.
6. **Minimum credits** (Settings → Registration): while you hold fewer, a seat beats your teacher. When nothing you ranked is
   open it takes any teacher in your theory half, then the other half (you're alerted at once), and as a last resort it
   switches on courses in your list that are turned off, one at a time, until you reach it. Your registered credits show on
   the panel.
7. **Moves on**: a course that runs into trouble (VTOP refuses it, its page gets stuck, a grab times out) goes to the back
   of the queue; the rest are registered first and it's tried again at the end.
8. **Backs off** when VTOP errors, and **pauses** (with a notification) when VTOP logs you out. Click *Resume* after logging back in.

Tell it what you already hold: in the planner, click ★ on the pick you're registered in, or tick
"I'm registered with a teacher not in this list". Registrations it makes itself are recorded automatically.

Seat counts it sees appear next to every class in the planner (green = seats, amber = 5 or fewer, red = full).

In Assist mode, or with swaps off, it only alerts you (sound, desktop notification, flashing tab title).

## Scheduled start

Settings → **Schedule**: set **Start automatically at** (date + time, to the second), the mode (Auto/Assist) and whether to
turn on Seat watch. A few minutes before (default 5) you get a notification and the registration tab comes to the front,
so you can log in. At the start time the sniper arms itself (from the open tab, to the second, with a background alarm
as backup) and goes for the registration page. **Stop at** disarms it later. The popup and the VTOP panel show a countdown.
In the last minute before the start it looks up which category each course is in (read-only), and for the first minute
after it, rounds run back to back. Nothing is registered, dropped or clicked before the start second, even if you arm it
early (arming then just means "ready"); clear the start time to go at once.
Keep the browser running and the computer awake.

**Captcha assist** (on by default): on `https://vtopregcc.vit.ac.in/MockRegistration/login/` and
`https://vtopregcc.vit.ac.in/` (including registration subpaths), supported six-character text captchas are filled locally
using the bundled [VTOP Captcha Solver](https://github.com/levyashvin/VTOP-Captcha-Solver) model. It handles initial
images and captcha refreshes. Entering through `/MockRegistration/checkRegistration` is supported too: when that
route redirects to `/MockRegistration/`, the same login automation runs on the resulting form.
**Automatic login** (also on by default) presses VTOP's own Sign In button once your
username, password and supported captcha are ready, including when a password manager fills the credentials later.
It then presses **Start Registration** on the instructions page, including when you arrive directly through
`/MockRegistration/checkRegistration`. This step works without any login or captcha fields on that page.
It waits briefly for typing or autofill to settle (including same-length credential changes), prevents duplicate
submissions, handles image refreshes even at unchanged URLs, pauses on credential errors, and limits automatic
attempts to three in five minutes per tab, retaining retry guards even if browser storage is unavailable.
Correcting credentials allows another attempt within that limit. A status beneath the captcha explains whether
login is waiting, submitted, or paused, with the specific missing field or unavailable control when waiting. Disabled fields and incomplete reCAPTCHA challenges cannot trigger login.
No passwords are stored by the extension, and no images or credentials are sent to a solver service.
Disable **Automatic login** in Settings → Schedule to review and submit yourself, or disable **Captcha assist** to
turn both off. Unsupported images and reCAPTCHA require manual entry. Manual assistance enlarges the image,
focuses the field, alerts you near registration time, and can submit after you type the complete captcha.

Solver copyright © 2025 Yuva Yashvin (MIT); original model/training credits: ViBoot and VITrendz.
The license is bundled in `lib/licenses/vtop-captcha-solver.txt`.

## Ratings and timetable

- **Teachers you want** (top bar, or Settings → Registration): **Lenient** (the default) ranks generous, chill teachers
  whose class average isn't high. Under relative grading a topper-heavy class costs you. It weighs vitfac's DA and vibe scores and
  tags (“Basically free DA marks”, “Actually wants you to pass” up; “Gatekeeps internal marks”, “Mass fails
  assignments”, “Biased Grader”, “High Class Average” down, by how many reviewers chose each), VITRATE's marks and
  attendance stars, and what students said in the WhatsApp groups (`data/notes.js`; one person alone counts half and can't mark a teacher "avoid", two or more who agree count in full). Under Lenient every high-average teacher ranks below every average or
  chill one, however well rated, and strict markers sit below the chill ones too. **Balanced** is the old ranking;
  **Teaching** puts lectures first. Chips show `lenient`, `strict`, `high avg`, `avoid` and 💬; hover for the reasons.
- **1.6**: precise reviews (marking scale, class average and quoted number, teaching stars, attendance / DA / paper
  difficulty, tags, grade, source), WhatsApp chat import in the planner, sharing reviews with friends, Compare teachers,
  seat history graphs, credits in Build timetable (per course, running total, min/cap, hours per day) and "what if"
  you dropped a course, maximum credits, hands-free login (Settings → Schedule → Remember my VTOP login: stored only
  in this browser's extension storage, unencrypted; Forget wipes it), phone alerts through ntfy, keep-awake, recording
  VTOP pages for tests (passwords, captchas and tokens stripped), a live popup dashboard, a grouped top bar with a
  countdown and single-key shortcuts, and a refreshed look with motion (off under "reduce motion").
- **Teacher profiles**: click a teacher's name anywhere, or a class in the timetable grid: photo (from vitfac), every
  class they teach this semester with seats, all vitfac tags and scores, VITRATE stars, the WhatsApp notes, your own
  reviews with screenshots, and one-click Google / Google + Reddit / VIT profile / Scholar searches. The ＋ on a
  timetable class adds a review of that class's teacher.
- **Reviews** (top bar, or the ＋ next to any rating): add what people told you about a teacher. Paste messages,
  paste or drop screenshots, mark chill/strict, class average and "avoid", and say how many people said it (one
  person counts half; "I had this teacher" counts as two). They're merged with the group notes, so ranking, Build
  timetable, the seat watch and the VTOP panel all use them. Each saved review can be edited or deleted. Export carries the text along; screenshots stay local.
- vitfac ratings are matched by employee (ERP) number, so two teachers with the same name can't be mixed up.
- `data/notes.js` holds the group's comments, one line per teacher keyed by ERP number. Edit it to add your own.

- Teacher chips combine **vitfac** (vitfac.pages.dev, also what amazecc.com shows: W/L %, lecture / DA / vibe, tags)
  and **VITRATE** (teaching / marks / attendance stars), weighted by review count. Teachers nobody reviewed count as a
  neutral 3★, so they rank above badly rated ones. Refresh with `python3 tools/fetch_ratings.py`.
- **AM / PM** in the top bar: morning or evening theory. With *Only that half* (Settings → Registration, on by default) a
  theory class in the other half is never planned or registered, and you're alerted at once if a course is ever registered
  in the other half (by you or anyone) or if a course has nothing left in your half.
- **Auto-rank** (per course) and **Build timetable** (all courses) rank **every** teacher that fits by theory time, then
  rating, keep courses you're registered in, avoid clashes, and end on a full timetable view. Build re-plans every course
  from scratch; a course that can't fit is left empty with the reason shown. **Redo all from scratch** (in the result) also
  brings back teachers you removed.
- **Only my programme's classes** (Settings → Registration, on by default): Build and Auto-rank use only the sections on
  your programme sheet, plus anything VTOP has shown you. The offered list also has other programmes' sections of the
  same course, which VTOP doesn't show you. They stay visible in the table, dimmed and tagged *other programme*.
- **Any time of day** (checkbox above a course's teachers): lets that one course ignore "evening/morning only", e.g.
  a re-take that only runs in the other half. The sniper on VTOP honours it too.
- **Build timetable** searches every combination at once (★ courses first, then most courses and credits, then fewest
  classes outside your theory half, then ratings) and answers in milliseconds even with many electives switched on.
- **Ready?** (top bar and popup) checks everything for registration day: the scheduled start, mode, seat watch,
  leftovers from the mock registration (old progress, seat counts, learned requests that point at the mock site), courses
  without picks, clashes, avoided teachers. Most items have a one-click fix. Importing a plan clears mock leftovers by itself.
- **How to use** (top bar) explains it all; it opens by itself the first time.
- **Scan VTOP** (planner) / **Scan all** (panel) fetches every course page in parallel, category by category.
- Use **one** registration tab: opening a second one ends the first one's session.

## Settings

| Tab | What you can change |
| --- | --- |
| Seat watch | on/off, check interval, full re-scan interval, unregistered courses first, swap to better teacher, minimum rank gain for a swap, look inside courses you hold (how often, seat cushion), add better teachers automatically, skip clashing classes, active hours, retry when VTOP shows no seat counts, grab timeout, maximum back-off |
| Registration | auto-advance, accept confirmations, delay before pressing Register, retry until open + interval, hold the slot with any teacher |
| Alerts | sound + volume, desktop notifications (grabbed / seat open / logged out), flash tab title, test button |
| VTOP panel | position, start minimised, row badges on VTOP's tables, log length, big log, keyboard shortcuts |
| Data | clear learned requests, clear seat counts, reset progress, restore defaults |

## If VTOP looks different

This build has been tested against a mock VTOP (closed → course list → course page with theory and lab radios →
confirm → result). The real FFCS pages change from semester to semester, so nothing is tied to fixed URLs or IDs.
Instead the sniper looks for:

- **Course page:** rows with a radio, checkbox or Select/Register button that also contain a slot (`B1+TB1`, `L29+L30`…)
  and a faculty name (or a class ID like `CH2026270501204`).
- **Course list:** table rows that mention one of your course codes and contain a button.
- **Results:** `alert()` / `confirm()` popups, SweetAlert or Bootstrap modals, and `.alert` boxes.

If something isn't picked up, click **Copy debug** in the panel. It copies a structural snapshot of the page (table headers,
the first rows, button labels) that you can use to adjust `content/vtop.js`. Try it on a practice or add/drop page first.

## Updating the data

When VIT publishes a new offered list or programme sheet:

```bash
pip install pdfplumber openpyxl
python3 tools/build_data.py "Course Offered List.pdf" "25BCE_Programme Sheet.xlsx"
python3 tools/fetch_ratings.py   # fresh vitfac + VITRATE ratings
./build.sh
```

## Layout

```
manifest.json            Chrome (MV3, service worker)
manifest.firefox.json    Firefox (MV3, background script, gecko id)
background.js            opens the planner
lib/core.js              slot grid, clash detection, theory/lab pairing, plan storage
lib/rank.js              teacher scores, theory halves, live catalog (planner + VTOP)
lib/theme.css            ffcsmaker palette
content/vtop.js          VTOP detection + auto-pick + floating panel
content/page-hook.js     reads/answers VTOP alert()/confirm() (page world)
content/panel.css        panel styles (shadow DOM)
planner/                 ranking UI + timetable
popup/                   toolbar popup
data/                    generated from the PDF / XLSX, ratings, and notes.js (WhatsApp groups comments)
tools/                   data + icon generators
```

## Fair use

This extension works in your own VTOP session. Captcha recognition runs locally, and automatic login submits only to the same VTOP origin. Seat watch replays registration requests using your session. Check VIT's rules on automation before you use
**Auto** mode, because you are responsible for how your account is used.
