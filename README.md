# NexusHQ Backend

[![CI](https://github.com/fardanahmed/nexushq-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/fardanahmed/nexushq-backend/actions/workflows/ci.yml)

API for [NexusHQ](https://github.com/fardanahmed/nexushq), a booking page for tutors and coaches who are paid by bank transfer. Node 22, Express 5, MongoDB (Mongoose), TypeScript, zod.

**[Look around in a test account](https://www.nexushq.tech/try/)** (no name, no email, deleted after a day)

![Six people book Monday at 5 pm at the same moment. Omar is booked, and the other five are told that the time has just been taken](.github/six-people.png)

A client picks a time and it is held. They pay the coach directly and send the transaction ID. The coach confirms once the money has arrived. The API never handles money.

## How it keeps bookings right

- **No double booking.** Each booking takes 15-minute steps of the coach's time, and a unique index covers every active step. Two people booking at the same moment cannot both win, even when their sessions have different lengths. How that works, with the code: [Six people, one slot](https://fardanahmed.github.io/writing/six-people-one-slot/).
- **Holds end by themselves.** An unpaid hold runs out after the hours the coach set. This is checked whenever times are read or booked, so there is no scheduled job to fail. A booking with a payment reference waits for the coach. One student, by email or by phone number, can have three unpaid bookings with a coach, and ten that the coach has not confirmed.
- **Time zones.** Opening hours are wall-clock times in the coach's zone and are stored as UTC. Hours that a clock change skips are not offered.
- **Monthly fees.** A month can be marked as paid once, also when two phones press at the same moment. The amount is stored with the month, so a later fee change leaves the past alone.
- **The coach hears about it.** A new booking, a payment to check and a cancelled lesson go to the coach's own browsers by Web Push, also when the site is closed. The message is encrypted for that browser with Node's own crypto (RFC 8291). It is sent beside the answer, so a push service that is slow or down never keeps a student waiting.
- **Private by default.** Payment details show only after booking, the meeting link only after the coach confirms, and notes only to the coach.

## Endpoints

All bodies and responses are JSON. Error responses are `{ "message": string }`.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Says the API is up |
| GET | `/api/ready` | Asks the database for a sign of life. 204, or 503 when there is none |
| POST | `/api/auth/register` | `{ name, email, password }` (8 or more characters), returns a token and `recovery`, a code like `K7QP-M42X-9TRD-HW3E`. It is shown once, only its hash is stored |
| POST | `/api/auth/login` | `{ email, password }`, returns a token |
| POST | `/api/auth/recover` | `{ email, code, password }`, for a forgotten password. Sets the new one, signs every device out, and returns a token and the next code. A code works once |
| POST | `/api/auth/recovery` | `{ current }`, returns a new code and ends the old one. `hasRecovery` in the profile says if there is one |
| POST | `/api/auth/demo` | Opens a test account with made-up students, returns a token. It works for a day and is then deleted with everything in it |
| GET | `/api/auth/me` | The signed-in user |
| PUT | `/api/auth/password` | `{ current, next }`, returns a new token and signs other devices out |
| DELETE | `/api/auth/account` | `{ current }`, deletes the coach and everything kept for them |
| GET, PUT | `/api/coach/profile` | The coach's sessions, hours, days off, payment details and page address |
| GET | `/api/coach/visits` | Page visits per day for the last month |
| GET | `/api/coach/bookings` | The coach's bookings, latest first: the 1500 nearest to now on each side, and every one with money to give back |
| POST | `/api/coach/bookings` | `{ type, start, weeks, days?, zone?, paid, monthly?, name, email?, phone? }`, a lesson the coach adds, repeated for up to 12 weeks. `days` counts from `start`, so `[0, 2, 4]` from a Monday is Monday, Wednesday and Friday. All of it is counted on the clock of `zone`, for a student abroad, or else on the coach's. Answers `{ made, taken }`; `taken` lists the times that were not free |
| PATCH | `/api/coach/bookings/:id` | `{ action: "confirm" \| "reopen" \| "cancel" \| "settled" }`, `{ note }`, `{ missed }` for a student who did not come (only once a confirmed lesson has started, and the student does not see it), or `{ start }` to move it, which takes `missed` back. `reopen` takes back a payment confirmed by mistake. A lesson cancelled after the payment is marked `owed` until the coach says it is settled |
| GET | `/api/coach/push` | `{ key }`, the public key a browser needs to subscribe. Made once and kept in the database |
| POST | `/api/coach/push` | `{ subscription }`, from the browser's `pushManager.subscribe`. Up to five browsers per coach, the oldest goes first. A browser that another coach used before moves to this one. Not for test accounts |
| DELETE | `/api/coach/push` | `{ endpoint }`, ends it for that browser. A new password ends it for all |
| POST | `/api/coach/calendar` | Makes the link to the coach's lessons for a calendar app, `{ path: "/calendar/<secret>.ics" }`. It is shown once and ends the one before. `hasCalendar` in the profile says if there is one |
| DELETE | `/api/coach/calendar` | Ends the link |
| GET, POST | `/api/coach/monthly` | Students who pay by the month: `{ name, phone?, fee, currency?, dueDay, since }`. The currency is the coach's own when left out, and stays as it is |
| PATCH | `/api/coach/monthly/:id` | `{ name, phone, fee, dueDay }`, `{ month, paid }` to mark a month, or `{ ended: true }` |
| GET | `/api/coaches/:slug` | A coach's public page |
| GET | `/api/coaches/:slug/slots?type=` | Free times for one session type |
| POST | `/api/coaches/:slug/bookings` | `{ type, start, name, email?, phone?, request? }`, returns the booking's token. An email or a phone number is needed. `request` is a random UUID the page makes: the same one again, from the same student, returns the same booking and books nothing new |
| POST | `/api/coaches/:slug/visits` | Counts one visit. Nothing about the visitor is kept |
| GET | `/api/bookings/:token` | One booking, for the client who holds the link |
| GET | `/api/bookings/:token/lesson.ics` | The lesson for the student's own calendar, once it is confirmed |
| GET | `/api/calendar/:secret.ics` | The coach's lessons from 60 days back to 700 days ahead (iCalendar, RFC 5545). Unpaid ones are tentative. Names and the meeting link, nothing about phone, email, payment or notes |
| POST | `/api/bookings/:token/payment` | `{ reference }` |
| POST | `/api/bookings/:token/cancel` | Cancels it |
| POST | `/api/contact` | `{ name, email, subject, message }` |

`/api/auth/me`, `/api/auth/password`, `/api/auth/recovery`, `/api/auth/account` and `/api/coach/*` need `Authorization: Bearer <token>`. Sign-in and contact allow 30 requests per 15 minutes per address, new bookings 30, test accounts 5, wrong recovery codes 10 per account, other public booking calls 300, a signed-in coach 600, calendars 600. When the database does not answer, the API says 503 after some seconds and recovers by itself. CORS only allows the origins in `CORS_ORIGIN`.

**Not built:** email, and reading other calendars: a lesson from another app does not block a time here.

## Environment variables

Copy `.env.example` to `.env`.

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string (required) |
| `JWT_SECRET` | Secret used to sign JWTs (required) |
| `PORT` | HTTP port (default `5000`) |
| `CORS_ORIGIN` | Comma-separated allowed origins (default `http://localhost:4321`, the Astro dev server) |
| `TRUST_PROXY` | How many proxies stand in front of the API, so that limits count visitors and not the proxy (default `0`). Not needed on Vercel |

## Scripts

```bash
pnpm install
pnpm dev      # tsx watch, http://localhost:5000/api/health
pnpm build    # tsc -> dist/
pnpm start    # node dist/server.js
pnpm messages # what came in through the contact form in the last 7 days (pnpm messages 30 for 30). Nobody is told about it otherwise
pnpm test     # vitest + supertest on an in-memory MongoDB (the first run downloads a mongod binary)
pnpm dev:memory  # the API with a throwaway database and one demo coach, no MongoDB needed
```

## Docker

```bash
JWT_SECRET=$(openssl rand -hex 32) docker compose up --build
```

Starts the API on port 5000 and MongoDB 7 (data in the `mongo-data` volume, reachable on 27017 from your own computer only). CI builds and starts this on every change and opens a test account in it.

## Vercel

Vercel runs `index.js`, which starts the compiled app from `pnpm build`. Set `MONGODB_URI`, `JWT_SECRET` and `CORS_ORIGIN` in the project settings. The API connects to the database on the first request that needs it.
