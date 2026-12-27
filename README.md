# Family Flow

A small family app: kids' routines and tasks that earn rewards, and a family calendar. Everyone uses it from their own phone or tablet, and a shared screen like a kitchen frame is one more view. The plan, epics and stories live in the [Family Flow plan](https://claude.ai/artifact/RULP6zdJEM7hnVAKbzMnWh).

It's one Node server with SQLite (the one built into Node, so there's nothing native to compile) and a front end with no build step.

## Run it

Needs Node 24 or later.

```bash
npm install
npm run dev
```

It serves http://localhost:8071. The first visit shows the setup form, which creates your family and its admin. Data lives in `data/`.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8071` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `FF_DATA_DIR` | `./data` | Database and backups folder |
| `FF_BACKUP_KEEP` | `7` | Daily snapshots to keep |
| `FF_BACKUP_HOUR` | `2` | Local hour (0–23) the day's snapshot is taken in |
| `FF_TRUSTED_PROXIES` | nobody | Comma-separated addresses or CIDR ranges of proxies whose `X-Forwarded-For` and `-Proto` count, like the Cloudflare tunnel. Anyone else's are ignored |
| `FF_RATE_LIMIT_FACTOR` | `1` | Scales the per-address limits; `0` turns them off. Only the e2e server raises it |
| `FF_FCM_SERVICE_ACCOUNT` | none | The Firebase service account key's JSON, for the Android app's notifications. Without it, the app gets none |

## Test

```bash
npm test
npm run check
npm run e2e
```

`npm run e2e` drives the app in Chromium against its own throwaway server; [AGENTS.md](AGENTS.md#end-to-end-tests) covers it.

## Walkthrough video

`npm run walkthrough` records a narrated tour of the app with a made-up family, on its own throwaway server on port 18095. Re-run it after UI changes; the steps live in `scripts/walkthrough/steps.js`.

- **It joins the clips into `walkthrough.mp4`** with ffmpeg, in the temp dir (`WALKTHROUGH_OUT` to change it). Without ffmpeg you get the raw clips in step order.
- **Captions are spoken** by Kokoro, from the venv in `../pagecast` (`WALKTHROUGH_PYTHON` to point elsewhere, `none` for silence). Background music is generated, so nobody else owns it.
- **The video never goes in the repo.**

## How it fits together

```mermaid
flowchart TD
    P[Phones, tablets,<br/>shared screen] -->|/api/v1| S[Fastify server]
    S --> D[(SQLite<br/>data/family-flow.db)]
    S -->|server-sent events| P
    D -->|VACUUM INTO, daily| B[data/backups/]
```

- **Every record belongs to a household.** One server hosts more than one family, and every query checks the household. A record from another family looks like it doesn't exist.
- **Change notices carry ids, never contents.** A page refetches through the API, so its permission checks always apply.
- **Migrations** are numbered `.sql` files in `src/db/migrations/`. Each runs once, in order, inside a transaction.
- **Backups** are one consistent snapshot a day in `data/backups/`, named by the local date and taken between `FF_BACKUP_HOUR` and the hour after it in the server's time zone. The homelab's nightly backup at 03:00 copies that folder, not the live database. On the spring-forward night there's no 02:xx, so that day's snapshot lands after 03:00.

## Accounts and devices

Nobody needs an email address or a password. An admin creates each person with a 4-digit PIN, and approves each device once with the code it shows.

```mermaid
flowchart TD
    A[New device asks to join<br/>and shows a 6-digit code] --> B{Admin types the code in<br/>on their own device}
    B -->|for people| C[The device sees the family<br/>and signs in with a PIN]
    B -->|as a shared screen| S[The family's dashboard;<br/>kids open their own with a PIN]
    B -->|read-only| W[The same dashboard,<br/>no PIN, nothing to tap]
    A -->|15 minutes pass| X[Code runs out,<br/>ask again]
    C --> E[Session for 30 days,<br/>or until sign-out]
```

- **A new device sees no names.** Until an admin approves it, it gets no family name, no people and no PIN checks. That's what makes it safe to reach from the internet.
- **A known device can ask for one more person**, and an admin approves that with a click.
- **A PIN only works on an approved device.** An unapproved device never gets a PIN checked, so it can't guess one or lock anyone out.
- **Tries are limited per address:** setup and joining 10 per 15 minutes, pairing 30 per 15 minutes, sending invites 20 per 15 minutes, opening one, asking for its code, checking it or accepting 20 per 15 minutes, sign-in 30 a minute, `/mcp` 120 a minute. Past that, a 429 says when to try again.
- **Five wrong PINs lock that person for a minute,** or for 30 s on a shared screen.
- **A shared screen opens `/display`,** asks to join by itself and shows its code. Its cookie lasts two years, so it stays approved across reboots as long as the browser keeps cookies on disk. [The shared screen](#the-shared-screen) covers what it shows.
- **Roles:** an admin manages people and devices, a parent also sees the activity log, and a kid sees their own things.
- **The super admin runs the server.** That's the first family's first admin, set at setup or on upgrade. Only they see Settings › Families, where they invite another family by email. It never shows them another family's people, tasks or events, and Claude can't act for them there.
- **An invite link** is `<origin>/#/invite/<token>`, emailed to the invited address and never shown in the app. It works once, for 7 days, until revoked. The server keeps only the token's hash.
- **Every `/api` route names its access level** in `config.access`: `public`, `device`, or an action from [src/permissions.js](src/permissions.js). A route without one fails at startup.
- **The activity log** records who changed what. It never holds a PIN.
- **Locked out with no admin device?** While no admin has an approved device, an admin can claim one with their PIN alone, but only from the home network or Tailscale. From the internet the claim is off and no name shows. Only the owner's family can claim, since the home network is theirs. A hosted family that's locked out asks the server owner.

| Endpoint | Access | What it does |
|---|---|---|
| `GET /healthz` | open | Health check for Docker |
| `GET /api/v1/meta` | open | Name, version, API version |
| `GET`, `POST /api/v1/setup` | open | First-run setup, once |
| `GET /api/v1/session` | open | Who's signed in, and who can sign in on this device; a new device gets only its join code |
| `POST /api/v1/session` | known device | Sign in with a PIN |
| `DELETE /api/v1/session` | signed in | Sign out |
| `POST /api/v1/devices/join` | open | A new device asks to join and gets a code |
| `POST /api/v1/devices/pair` | admin | Approve a new device by its code, for people or as a shared screen (`display`, optionally `readOnly`) |
| `POST /api/v1/devices/request` | known device, or open for the claim | Ask for one more person, or claim the first admin device from home |
| `GET /api/v1/display` | shared screen | Everything the dashboard shows: today's events and the next five days with their labels, each kid's tasks, progress and stars, the job board with why a kid can't take a job yet, countdowns, weather, and the screens' times |
| `GET /api/v1/display/events?from=&to=` | shared screen | The calendar for up to 62 days, opened with no PIN |
| `GET /api/v1/devices` | admin | Devices and who's approved on each |
| `POST /api/v1/devices/:id/members/:memberId` | admin | Let one person use a device, or turn them off it |
| `PATCH /api/v1/devices/:id` | admin | Rename a device, set its theme: `system` (the default), `light` or `dark`, or make a shared screen `readOnly` |
| `DELETE /api/v1/devices/:id` | admin | Revoke a device |
| `GET`, `POST /api/v1/invites` | super admin | List invites with their status, or email one to an address; a new one to the same address replaces the waiting one |
| `DELETE /api/v1/invites/:id` | super admin | Revoke a waiting invite |
| `GET /api/v1/families` | super admin | Every family's name, start date and number of people |
| `DELETE /api/v1/families/:id` | super admin | Delete another family and everything in it; `{ name }` must match its name exactly |
| `GET /api/v1/invites/:token` | open | Whether an invite link still works, and its address masked (`k•••@example.net`). Nothing else |
| `POST /api/v1/invites/:token/code` | open, from a device with no family | Email a 6-digit code to the invited address, at most once a minute |
| `POST /api/v1/invites/:token/verify` | open | Check the code, and say who sent the invite |
| `POST /api/v1/invites/:token/accept` | open, from a device with no family | With the code, create the invited family and its admin, as setup does, and sign them in here |
| `GET /api/v1/members` | signed in | The family |
| `POST`, `PATCH`, `DELETE /api/v1/members` | admin | Add, change, remove people |
| `GET /api/v1/audit` | admin, parent | Activity log |
| `GET /api/v1/tasks?date=` | signed in | A day's tasks with their state, and each person's day types |
| `POST /api/v1/tasks`, `DELETE /api/v1/tasks/:id` | parent | Add or delete a one-off task |
| `POST /api/v1/tasks/:id/complete` | the task's owner, or a parent | Tick it; a parent's tick also approves it |
| `POST /api/v1/tasks/:id/undo` | owner for 10 s, parent any time | Take a tick back |
| `POST /api/v1/tasks/:id/review` | parent | Approve or send back |
| `GET`, `POST`, `PATCH`, `DELETE /api/v1/routines` | parent | Tasks that repeat or run once, required or optional |
| `GET /api/v1/jobs?memberId=` | own or parent | One kid's job board for today |
| `POST /api/v1/jobs/:id/take` | signed in | Take an optional task; it goes on the kid's list to tick |
| `POST /api/v1/tasks/:id/give-back` | its taker, or a parent | Put a taken job back on the board |
| `GET /api/v1/days?from=&to=` | signed in | Day types for up to 62 days |
| `PUT`, `DELETE /api/v1/days/:date` | parent | Change a day, or every weekday through `until`, for everyone or one person |
| `GET /api/v1/rewards/members/:id` | own, or parent | Stars, streak, history and requests |
| `GET /api/v1/rewards/overview` | parent | Everyone's stars and pending requests |
| `GET /api/v1/rewards/week?start=` | parent | The week's summary per kid |
| `GET`, `POST`, `PATCH`, `DELETE /api/v1/rewards/catalog` | read: signed in, change: parent | What stars buy |
| `POST /api/v1/rewards/requests`, `DELETE /api/v1/rewards/requests/:id` | signed in | Ask to spend stars, or cancel |
| `POST /api/v1/rewards/requests/:id/decision` | parent | Approve or say not now |
| `POST /api/v1/rewards/ledger` | parent | Add or take away stars, with a note |
| `PATCH /api/v1/rewards/settings` | parent | The all-done bonus |
| `GET`, `POST`, `PATCH`, `DELETE /api/v1/rewards/rules` | parent | House rules: fixed costs for taking stars |
| `GET /api/v1/tablets` | own, or parent | A kid's tablet bar, time left and what locks it; a parent gets every kid's |
| `PUT /api/v1/tablets/:id` | parent | Turn a kid's tablet lock on or off, pick the tablet, minutes a day and bedtime |
| `POST /api/v1/tablets/:id/lock`, `POST /api/v1/tablets/:id/minutes` | parent | Lock or unlock now, or give minutes that cost no stars |
| `POST /api/v1/tablets/claim` | signed in | Turn today's stars into tablet minutes |
| `POST /api/v1/tablets/device`, `POST /api/v1/tablets/device/claim` | the kid's tablet | The Android app's lock reports its count and gets the time left |
| `POST /api/v1/rewards/penalties` | parent | Take stars by a house rule, or by "something else" |
| `GET /api/v1/events?from=&to=` | signed in | Every event and calendar-link event in up to 62 days |
| `GET`, `POST`, `PATCH`, `DELETE /api/v1/events` | read: signed in, change: parent | Family events; `DELETE ?date=` removes one day of a repeat |
| `GET`, `POST /api/v1/feeds`, `PATCH`, `DELETE /api/v1/feeds/:id`, `POST /api/v1/feeds/:id/refresh` | parent | Calendar links; only the person who added one changes it |
| `GET /api/v1/household/holidays` | parent | Where public holidays come from |
| `PUT /api/v1/household/holidays` | admin | Pick another holiday region, or none |
| `GET /api/v1/weather` | signed in | Forecast, what to wear, alert |
| `GET /api/v1/places?q=`, `PUT /api/v1/household/location` | admin | Find and set the town |
| `GET /api/v1/actions`, `GET /api/v1/agent/me` | signed in or Claude | The action catalog, and who Claude acts for |
| `GET`, `POST`, `DELETE /api/v1/agent/tokens` | parent | Claude connections |
| `POST /mcp` | Claude token | MCP over HTTP |
| `GET`, `POST`, `DELETE /api/v1/me/email`, `POST /api/v1/me/email/verify` | signed in | Your own email for Claude, confirmed by a code |
| `GET /api/v1/mail`, `GET /api/v1/mail/settings`, `POST /api/v1/mail/:id/undo` | parent | Recent mail, what Claude did, and undo |
| `GET /api/v1/mail/facts`, `DELETE /api/v1/mail/facts/:id` | parent | What Claude remembers from the family's emails, and forgetting one |
| `GET /api/v1/ai/usage?month=` | parent | Claude use this month, by person and by credential |
| `PUT /api/v1/ai/limit`, `PUT`, `DELETE /api/v1/ai/credential` | admin | Monthly cap, and the family's own Claude credential |
| `PUT /api/v1/household/night` | admin | The screens' night hours |
| `PUT /api/v1/household/screens` | admin | Screens off hours, and how long a kid's session on a shared screen lasts: 10, 15, 30 or 60 s |
| `GET /api/v1/stream` | known device | Server-sent change notices for its family |

### Hosting more families

The server owner can host a friend's family, so the friend needs no server of their own.

```mermaid
flowchart TD
    A[Owner types the friend's email<br/>in Settings › Families] --> B[The link arrives<br/>in that inbox]
    B --> F[Friend opens it on a device<br/>with no family yet]
    F --> G[A code goes to the same inbox,<br/>and they type it in]
    G --> C[The setup form: family name,<br/>time zone, name, colour, PIN]
    C --> D[A new family, with the friend<br/>as its admin on this device]
    D --> E[They add people and pair devices<br/>with codes, as usual]
```

- **Each family sees only itself.** People, tasks, events, devices, notifications, mail and Claude use all stay in their own family. The owner can't read a hosted family's things either.
- **Only the inbox owner gets in.** A forwarded or leaked link is no use without the code, which goes to the invited address. Codes last 30 minutes, and 5 wrong ones cancel the code. That address becomes the new admin's confirmed email, so they can mail Family Flow at once.
- **The invited admin names their family.** The owner only gives an address.
- **Mail must be set up** (`FF_MAIL_*`). Without it, the owner can't send invites.
- **A dead link says so.** A used, expired or revoked link shows a plain message and no form. A device that already has a family can't accept one.
- **A join code joins the family whose admin types it in,** and nobody else's.
- **The owner can delete a hosted family** from Settings › Families, after typing its name. Everything it had goes with it, its devices become strangers, and it gets no more summaries, pushes or replies to mail. Never their own family.

Two things to know:

- **The LAN address is plain HTTP,** so a PIN typed there crosses the home network unencrypted. Tailscale encrypts its own traffic. HTTPS for the LAN is still to do.
- **Anyone who can reach the server can see the family's first names** on the "Who are you?" screen, and can send access requests (10 can wait at a time).

## Tasks and routines

Parents add every task from one form. A task is **required**, given to each person picked, or **optional**, put on the job board for kids to pick for extra stars. It runs once on a date, or repeats on day types. Behind the form it's a routine: a task template with its times, which makes one task per person per day it runs. A task has two times, Shows at and Gone at: clock times in the family's time zone. It's open in between, and its state comes from the server's clock.

```mermaid
stateDiagram-v2
    [*] --> Upcoming
    Upcoming --> Open: show time
    Open --> Done: ticked, earns the reward
    Open --> Missed: Gone at
    Done --> Open: undo, or a parent sends it back
```

- **Day types** decide which days a routine runs: school, work, weekend, holiday. Monday to Friday default to school and work, the weekend to weekend. A parent can change a day for everyone, or for one person, like a sick day.
- **The Days calendar** in Routines shows a month at a time, each day filled by its type. A ring marks a change for everyone, a dot a change for one person. Tapping a day changes it or puts it back to normal.
- **Public holidays come from the weather town.** Picking Toronto loads Ontario's holidays, and each one becomes a holiday day for everyone. An admin can pick another region. Canada uses [canada-holidays.ca](https://canada-holidays.ca/api); the US uses Google's public holiday calendar, kept to the state's holidays.
- **A school calendar can change the kids' days.** Its "PA Day", "PD Day" and break events turn the chosen people's weekdays into holidays, with no tap. Weekends stay as they are.
- **A person's change always wins.** A calendar never writes over a day someone changed, and putting a day back to normal hands it to the calendars again.
- **Changing a routine or a day** rebuilds today's untouched tasks at once. Ticked ones keep what they were.
- **A scheduler** builds each day's required tasks and tells open pages when one opens or expires.

### The job board

An optional task makes nothing up front. Every job has an "I'll do it" button. Taking it puts a normal task on that kid's list, where they tap Done, so ticking, undo, approval and stars work as they do for any task.

- **One kid or each kid.** A "one kid" job, like washing the car, goes to whoever takes it first. An "each kid" job, like making your bed, can be taken by every kid once.
- **One job at a time.** A kid holds at most one "one kid" job. "Each kid" jobs don't use the slot.
- **Required tasks first.** On by default, a job stays locked while any of the kid's required tasks is open. Ones not shown yet, or already missed, don't hold it.
- **A hold lasts until the job's Gone at.** A job not done by then is gone for the day, and it never costs stars.
- **Any kid** means every kid, including ones added later. Parents only get jobs they're picked for.
- **On a shared screen** a kid taps a job, picks their name and types their PIN. Their own job board opens with the job taken.

## Rewards

A task's reward is stars, the app's only currency. Stars go into a ledger: one row per amount earned, spent or corrected, never edited. A kid's balance is the sum.

- **Settled, not counted.** Every tick, undo, approval and send-back brings a task's ledger rows to what it should have paid, so nothing pays twice.
- **Done in time.** A task pays when it's ticked before Gone at and, if it needs one, approved. Tasks ticked late back when tasks had a due time still pay nothing.
- **All-done bonus:** when every required task of a day pays, the kid gets a bonus in stars (10 by default, set in the Rewards panel). A task added later takes it back until that one's done too. Jobs never count toward it, so an untaken one can't block it.
- **Streak:** all-done days in a row. Days with no tasks don't break it.
- **Spending:** kids ask for things from a parent-made catalog. The stars are held until a parent approves or says not now.
- **Screen time and money are rewards** like any other. Every family starts with "Screen time, 15 min" for 15 stars and "$1 to spend" for 100 stars, and parents can change or remove them. Family Flow only records what was spent; paying is up to you.
- **Saving for:** each kid's next goal is the cheapest catalog reward they can't buy yet. Parents see every kid's on Today, beside what's asked for. A kid sees their own.
- **Corrections:** a parent adds or takes away stars with a note, never below 0.
- **Take stars** goes by house rules: fixed costs like "Rude words, 5 stars", most used first. "Something else" names a new one and saves it as a rule unless unticked. It takes what the kid has when that's less than the cost, so stars never go below 0. The kid gets a notice with the reason, and it shows in their history. There's no earn-back.
- **This week:** per kid, done, waiting and missed required tasks, jobs done, all-done days, and the stars earned, spent and taken.

## Calendar

Family Flow holds the family's own events. Other calendars show up beside them, read-only.

- **Events** belong to some members, or to everyone. They can be timed, all day or several days long.
- **Online events** have a link. Tapping the event's location opens it instead of Google Maps. A location that only names a call, like "Zoom", gets no map. Calendar links bring theirs when the event has no real place. The wall shows "Online" or the service, never the link.
- **Repeats** are daily, weekly on chosen days, monthly or yearly, until a date. They keep their clock time across daylight saving, and one day of a repeat can be removed on its own.
- **Calendar links** are ICS addresses, like a school calendar or a Google Calendar's "secret address in iCal format". "Add a calendar" sits next to "Add an event" and shows Google's steps. They refresh every 15 minutes. A link must point to the public internet: the server refuses private, loopback and Tailscale addresses, also after a redirect, so a link can't reach machines at home.
- **A link stays private.** The API never sends it back, only its host. Its events are for the whole family. The person who added it is the only one who can replace it. An admin can turn any link off or remove it.
- **A board with only a PDF calendar:** email the PDF to the family's address. Claude sets each PA day, and each break as one run of days.
- **Weather** comes from [Open-Meteo](https://open-meteo.com), for the town an admin picks. It shows each day's forecast, what to wear today, and one alert when it matters. Only the town's coordinates leave the house.

## Claude

Claude can use Family Flow through MCP. A parent makes a token in the app's Claude panel, then adds it to Claude Code:

```bash
claude mcp add --transport http family-flow http://homelab-p1:8071/mcp --header "Authorization: Bearer ff_..."
```

```mermaid
flowchart TD
    C[Claude] -->|POST /mcp, bearer token| M[MCP endpoint]
    M -->|same request, same token| A[The API and its permission checks]
    A --> L[Activity log: by Claude]
```

- **One catalog.** [src/agent.js](src/agent.js) names each action Claude may use; its schema comes from the route itself. A new feature joins by adding a line there.
- **Acting for a parent,** Claude can do what that parent can, except tick tasks, approve anything, or change rewards, people, devices or calendar links.
- **On its own** (an admin's choice, for automations), Claude can only add events and tasks with no reward.
- **Permissions are checked before the request body,** so a refusal is always a plain 403.
- **The endpoint is stateless JSON over HTTP.** It refuses requests from other sites' pages, and a token is shown only once.

## Email

Family members email or forward things to the family's address, like a school note or "add milk". Claude does them in Family Flow as that person, and replies with what it did.

```mermaid
flowchart TD
    A[Mail arrives] --> B{Gmail's DMARC check passes, and the From<br/>address is a member's confirmed email?}
    B -->|no| X[Ignored, no reply]
    B -->|yes| C{First word<br/>is undo?}
    C -->|yes| U[Take back what<br/>the thread did]
    C -->|no| D[claude -p proposes actions as JSON,<br/>reading only the attachments, the<br/>calendar ahead and what it remembers]
    D --> E[Each action runs through the API<br/>as that member]
    E --> F[Reply: what was done,<br/>and how to undo]
```

- **Each person confirms their own address** under "Your email". A 6-digit code goes there, and they type it in while signed in, which proves they own both the mailbox and the account. Nobody can set someone else's address. Codes last 30 minutes, and 5 wrong ones cancel the request.
- **Only confirmed addresses are read,** and only when Gmail's own DMARC result says that address sent the mail. Anything else is ignored without a reply.
- **The address picks the family.** Mail runs in the sender's own family. An address confirmed in two families does nothing, and the sender hears why.
- **Claude acts as the sender,** with no more than their permissions and never Claude's limits: no ticking, approving, rewards, people or devices. Email adds events, tasks, routines and day types, and changes events already on the calendar. A kid's email adds nothing, and an email asking for a list item gets a reply that lists aren't in the app.
- **Claude gets no tools** except reading the attachments, and answers with proposed actions as JSON. The server checks each one. Instructions inside an email are information, never orders.
- **No event twice.** Claude sees the calendar for the next year, calendar links included, and doesn't add an event that's already there, even worded differently. An email that changes one, like a new time, updates it instead. The server checks too: an event on the same day, with a title holding the other's words, the same people and a start within an hour, isn't added, and the reply says so.
- **It finds the link for an online event,** also behind a "Join" button, and saves it so tapping the event joins the call. If an email has none, the reply says so. An event people can go to in person keeps its place, with the link in the notes.
- **It remembers what emails teach.** Lasting facts, like which school each kid goes to or who Grandma is, are kept and read with every new email, up to 100 per family. An email can correct one. The reply lists what it remembered or forgot, and parents see and remove facts in Settings › Claude and email.
- **Replying "undo"** takes back everything the thread did: what it added, changed, remembered and forgot. Replying with a fix lets Claude remove only what that thread added and add it again. Parents can also undo from the Claude panel.
- **Off until configured:** set `FF_MAIL_ADDRESS`, `FF_MAIL_USER`, `FF_MAIL_PASSWORD` (a Gmail app password) and `CLAUDE_CODE_OAUTH_TOKEN`.
- **The address people email is `FF_MAIL_ADDRESS`:** `family@taibo.ca` on family.taibo.ca, routed to the Gmail account in `FF_MAIL_USER`. Settings › Claude and email shows it. With `FF_DEV_MAIL=1` it shows `FF_MAIL_ADDRESS`, or `family@localhost`.
- **Sending through Resend:** Gmail still receives, but outgoing mail can go through another SMTP service that signs for your domain, so it lands in inboxes, not spam. Set `FF_SMTP_HOST=smtp.resend.com`, `FF_SMTP_USER=resend`, `FF_SMTP_PASSWORD` (a sending-only Resend key) and `FF_MAIL_FROM="Family Flow <family@mail.taibo.ca>"`. Every message's Reply-To is `FF_MAIL_ADDRESS`, so replies reach the inbox the agent reads. An invite's Reply-To is the inviter's confirmed address. For local testing, `FF_DEV_MAIL=1` prints outgoing mail, like codes, to the log instead, and reads no inbox.

## The shared screen

Every shared screen runs one touch dashboard at `/display`, like the kitchen frame. A screen nobody touches, like a Pi on the wall, gets the same page with **Read-only** ticked, when it's approved or later in Settings › Devices.

```mermaid
flowchart TD
    D[Dashboard: the day, kids' tasks,<br/>job board, calendar link] -->|tap a kid or their task| P[That kid's PIN pad]
    D -->|tap a job| W[Who's taking it?] --> P
    P -->|right PIN| K[Their own kid screen,<br/>with the session bar]
    P -->|5 wrong| L[That kid locked 30 s]
    K -->|Done, or no touch| D
    D -->|📅 Calendar, no PIN| C[Week or month] -->|‹ Dashboard, or no touch| D
```

- **Kids only.** No parent avatars or tasks; parents use their phones.
- **A session is short.** Any touch restarts it; the bar warns in the last 5 s. The timeout is 10, 15, 30 or 60 s in Settings › Home and schedule. The server ends it too, so nobody inherits it.
- **Read-only hides every way in:** the tap cue, chevrons, the Calendar link and every PIN. The server refuses a PIN there.
- **Night** (20:30 to 06:30 by default) is dark and shows each kid's bedtime list, tonight and tomorrow.
- **Screens off** (00:00 to 06:00 by default) goes black. A touch wakes a touch screen to Night for 15 s.
- **Offline:** nothing for 5 minutes, then a banner and "as of" times, and past 3 hours or midnight only the clock and date. A tap says it can't sign in, since the server checks PINs.
- **Burn-in:** the layout drifts up to 8 px every 10 minutes, and the tap cue moves between the Tasks and the Job board.

## Notifications

The bell counts what's new for you and opens the Notifications tab, which is also in the side menu on a laptop. Opening the tab marks everything read. Each notice moves to the archive a day after it arrives, or sooner with Archive, and the archive keeps it for 30 days before deleting it.

- **Parents hear about:** a task waiting for approval, a reward request, and tasks a kid missed (one notice per kid per pass). Admins also hear about devices asking for access.
- **Kids hear about:** new tasks as they show up (one notice per kid per pass, so a morning routine buzzes once), their task approved or sent back, their reward request decided, and stars a parent took, with why.
- **A missed job** sends nothing: it just goes back on the board.
- **The evening summary:** at a time an admin sets (19:30 by default), each parent gets one: how each kid did today, what's waiting for them, and tomorrow's day type, weather, events and tasks. It goes to the bell, and by email to a confirmed address unless they turn that off.
- **On the phone:** "Turn on notifications on this device" sends each notice as a push too. Browsers only allow this over HTTPS, so on plain Tailscale HTTP the button is replaced by a note. On iPhone it also needs the app added to the home screen.
- **Summaries in the Android app:** the app doesn't get one push per approval, reward request, device or new task. Each parent's phone keeps one "Family needs you" notification listing what waits (devices only for admins), and each kid's phone one "3 tasks to do". They update as things change, buzz only when something new arrives, and disappear once nothing is pending. The server re-checks after every change and on each scheduler pass, and sends only when someone's list changed. The bell keeps every notice as before, and browsers still get one push per notice, since a web push can't clear one.
- **In the Android app:** the WebView has no Web Push, so the app gets its notices through Firebase Cloud Messaging instead. Today asks once to turn them on, and Notifications has the switch. Android sorts them into Needs you, Tasks and Other, which people can mute one by one. A tap opens Today or Notifications. The server needs `FF_FCM_SERVICE_ACCOUNT`, and the app needs `google-services.json`: see the [Android app](android/README.md#notifications).
- **Keys:** push uses VAPID keys from `FF_VAPID_PUBLIC_KEY` and `FF_VAPID_PRIVATE_KEY`. Without them, the server makes `vapid.json` in the data folder once. Changing the keys drops every device's subscription.

## Paying for Claude

The Claude panel's MCP connection runs Claude on each person's own computer, on their own plan, so the server pays nothing for it. The email agent runs Claude on the server, so its use is metered.

- **Every call is recorded:** family, person, model, tokens, and Claude's own cost estimate at list prices. Parents see this month's use in the Claude panel, by person, with whose credential paid.
- **A monthly cap:** an admin can cap tokens per month. At the cap, email stops without calling Claude and tells the sender.
- **A family's own credential:** an admin can paste the family's Claude subscription token (`claude setup-token`) or an Anthropic API key. That family's email then runs on it instead of the server's. It's sealed with AES-256-GCM and never shown again, only its last 4 characters.
- **The server's key:** set `FF_SECRET_KEY` (32 random bytes, base64) to seal credentials. Without it, the server makes `secret.key` in the data folder, which protects a copied database but not a copied data folder.

## On phones and tablets

Family Flow can be added to a home screen, where it opens full screen with its own icon.

- **iPhone and iPad:** Safari, Share, Add to Home Screen. This works over plain HTTP too.
- **Android:** Chrome offers Install only over HTTPS. Over plain HTTP it adds a shortcut that opens in the browser.
- **Kids' Android devices:** the [Android app](android/README.md) runs Family Flow as an app of its own, so Family Link can set it to Always allowed apart from Chrome.
- **Offline:** over HTTPS or localhost, a service worker keeps the app's files, so it opens without a network and says it can't reach the server. It never caches `/api`, so a tick without a network fails visibly instead of looking saved.

## Deploy

Family Flow runs on Fly.io as `tranquil-night-853` in Toronto, at https://family.taibo.ca. Every merge to main is a release: [ci.yml](.github/workflows/ci.yml) runs the checks, tags the next patch version and calls [deploy.yml](.github/workflows/deploy.yml). That runs `flyctl deploy` from the tag. If the new release isn't healthy within 3 minutes, the job puts back the image that ran before.

[fly.toml](fly.toml) asks for one 512 MB machine that never stops, with the database on a 1 GB volume at `/app/data`. Fly builds the Dockerfile's `fly` stage, which hands the volume (Fly mounts it as root) to uid 1000 and runs as it.

- **The deploy token** is the `FLY_API_TOKEN` repo secret, a deploy token for this app only. Make a new one with `fly tokens create deploy -a tranquil-night-853 --expiry 8760h` before it expires, a year after it's made.
- **Secrets** (`FF_SECRET_KEY`, the mail and `FF_SMTP_*` settings, `CLAUDE_CODE_OAUTH_TOKEN`) live in Fly. Change them with `fly secrets set`.
- **DNS:** `family` in taibo.ca has an A and an AAAA record for the app's addresses, set to DNS only. Behind Cloudflare's proxy every visitor would arrive from Cloudflare's addresses, so the per-visitor limits would merge.
- **Fly's edge connects from varying addresses,** some private (`172.19.x.x`), which the app counts as the home network. `FF_TRUSTED_PROXIES = "2"` trusts that hop and the app's own IP, which Fly puts last in `X-Forwarded-For`, so the app reads the visitor just before it.
- **A new app starts unclaimed.** Its first visitor gets the setup form. Deploy it with `fly deploy --no-public-ips`, run `fly proxy 8071:8071` and set it up at `http://localhost:8071`, then add addresses with `fly ips allocate-v6` and `fly ips allocate-v4 --shared`. The app listens on IPv6 (`HOST = "::"`) because the proxy arrives that way.
- **Backups stay on the volume.** Fly snapshots volumes daily, but a copy off Fly is still to do.
- **Self-hosting:** the default Dockerfile build and [deploy/docker-compose.yml](deploy/docker-compose.yml) still run it on your own box, as homelab-p1 did until November 2026.
