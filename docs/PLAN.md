# CC2 Control — Project Plan

A self-hosted web app (plus desktop wrapper) for monitoring and controlling an **Elegoo CC2** printer over **LAN mode**, with a **Mainsail-style layout** and **built-in authentication**. Inspired by `cc2-openwebui`, but rebuilt in the standard stack (Express, React + Vite, Tailwind, MongoDB).

> Status: **planning only**. No code written yet. Items marked ⚠️ are assumptions taken from reading `cc2-openwebui` and must be verified against the real printer.

---

## 1. Goals and non-goals

### Goals
- Live dashboard for the CC2: temperatures, progress, state, camera, controls.
- Mainsail-like layout (left sidebar navigation, panel-based dashboard, top status bar).
- Authentication with roles, so the app is safe to expose beyond the LAN (e.g. via Tailscale).
- Persistent print history and event log in MongoDB.
- Runs in Docker (backend) and as an Electron desktop app.
- Dark theme by default.

### Non-goals (first versions)
- Klipper/Moonraker compatibility. The CC2 does not speak Moonraker; we only copy Mainsail's *look and structure*.
- Slicing, or editing G-code.
- Multi-printer fleet management (data model allows it; UI is single-printer at first).
- Mobile-perfect responsive layout (usable, not polished, in v1).

---

## 2. Tech stack

| Layer | Choice |
|---|---|
| Backend | Node.js + Express |
| Printer link | `mqtt` npm package (MQTT over TCP 1883, optional WS 9001) ⚠️ |
| Realtime to browser | WebSocket (`ws`) — one channel for state + events |
| Database | MongoDB via Mongoose |
| Auth | JWT access token + rotating refresh token in httpOnly cookie, `argon2` password hashing |
| Frontend | React + Vite + TypeScript |
| Styling | Tailwind CSS, dark theme default |
| HTTP / dates | Axios, dayjs |
| Packaging | Backend Dockerfile, `docker-compose.yml` (app + mongo), Electron wrapper in `electron/` |

---

## 3. Repository layout

```
cc2-control/
├── backend/
│   ├── src/
│   │   ├── index.js                # bootstrap: db, http server, ws server, printer manager
│   │   ├── config/env.js           # validated env vars
│   │   ├── db/models/              # User, Printer, PrintJob, Event, Setting, RefreshToken
│   │   ├── auth/                   # routes, middleware, tokens, rate limit
│   │   ├── printer/
│   │   │   ├── mqttClient.js       # connection, registration, reconnect
│   │   │   ├── protocol.js         # method ids, topic builders, message shapes
│   │   │   ├── state.js            # merge deltas, normalize status, derive job events
│   │   │   ├── manager.js          # lifecycle, command RPC with ack correlation
│   │   │   └── discovery.js        # find printer id from broker topics
│   │   ├── camera/proxy.js         # MJPEG proxy + snapshot grabber
│   │   ├── realtime/wsServer.js    # authenticated WS, broadcasts state/events
│   │   ├── routes/                 # printer, files, history, settings, users, system
│   │   └── services/               # history recorder, notifications (later)
│   ├── tests/
│   ├── package.json
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── app/                    # router, providers, layout shell
│   │   ├── features/               # dashboard, files, history, machine, settings, auth
│   │   ├── components/             # panels, buttons, charts, modals
│   │   ├── lib/                    # axios instance, ws client, store, formatters
│   │   └── styles/
│   ├── tailwind.config.js
│   └── vite.config.ts
├── electron/
│   ├── main.js                     # window, server URL config, safeStorage
│   ├── preload.js
│   └── package.json
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## 4. Printer connection layer (the core risk)

### 4.1 What `cc2-openwebui` does ⚠️
Observed from its source; to be confirmed on your printer and firmware.

1. Connect to the printer's MQTT broker at `ip:1883` with a username/password (LAN mode credentials).
2. **Discover the printer ID**: subscribe to `elegoo/+/+/api_request`, `elegoo/+/+/api_response`, `elegoo/+/api_status`; the second topic segment is the printer ID.
3. **Register** the client: publish `{client_id, request_id}` to `elegoo/{id}/api_register`; wait for `{error: "ok"}` on `elegoo/{id}/{client_id}_req/register_response`.
4. **Subscribe** to `elegoo/{id}/{client_id}/api_response` and `elegoo/{id}/api_status`.
5. **Send commands** as `{id, method, params}` to `elegoo/{id}/{client_id}/api_request`.
6. Printer pushes status deltas (method `6000`) on `api_status`; a full snapshot is method `1002`.
7. Camera is an MJPEG stream at `http://{ip}:8080/?action=stream`.
8. PIN-protected printers were **not** supported by that project.

### 4.2 Method IDs to support
| Area | Method | Id |
|---|---|---|
| Info | get device info | 1001 |
| Info | get full status | 1002 |
| Print | start / pause / stop / resume | 1020 / 1021 / 1022 / 1023 |
| Motion | home axes / jog axis | 1026 / 1027 |
| Accessories | LED / fan / speed mode | 1029 / 1030 / 1031 |
| History | get print history | 1036 |
| Files | list / thumbnail / info | 1044 / 1045 / 1046 |
| AMS | auto-refill / get info | 2004 / 2005 |
| Push | status push | 6000 |

### 4.3 Design rules (learned from that project's own DIAGNOSIS.md)
1. **One connection owns all telemetry.** No two clients merging into the same state.
2. **Normalize status.** `sub_status` overrides `status` for pausing / paused / completed. UI only sees a `NormalizedStatus` enum.
3. **Clear the print task when not printing.** Filename, progress, layer, thumbnail reset when state leaves printing/paused/pausing.
4. **Commands get real ids and acks.** Promise per command id with timeout; pause/resume/stop must confirm success or surface the error code.
5. **Queue commands until registered** (small bounded queue) instead of silently dropping.
6. **Throttle broadcasts.** Coalesce state pushes to the browser (e.g. max 2–4 per second).
7. **Typed exception entries.** Parse `exception_status` into code/description so errors are readable.
8. **Watchdog.** If no frames for 30 s, reconnect; if no status push for 60 s, request a full snapshot.
9. **Event feed is real.** Every state transition and error is persisted and broadcast.

### 4.4 Verification step before building the UI
Write a small standalone script that connects, registers, dumps `api_status` and a full-status response to JSON files. Use the real output to lock down the status shape, then write the Mongoose schemas and TypeScript types from it.

---

## 5. Authentication and security

### 5.1 Model
- **First-run setup**: if no users exist, the app shows a one-time "create admin account" screen. After that, signup is closed.
- **Roles**
  - `admin` — everything, including users and printer credentials.
  - `operator` — monitor, camera, start/pause/resume/stop, jog, files.
  - `viewer` — read-only dashboard and history.
- **Passwords**: `argon2id`, minimum length enforced, no hints.
- **Tokens**
  - Access token (JWT, ~15 min) kept in memory on the client.
  - Refresh token (opaque, ~7–30 days) in an **httpOnly, SameSite=Strict, Secure (when HTTPS)** cookie; stored hashed in MongoDB; **rotated on every use**, reuse detection revokes the whole family.
- **WebSocket auth**: client sends the access token in the first message (or a short-lived ticket from `POST /api/auth/ws-ticket`); unauthenticated sockets are closed after a few seconds.
- **Camera**: `<img>` cannot send headers, so the stream URL carries a **short-lived signed token** (e.g. 60 s, refreshed by the client).
- **Rate limiting and lockout** on login (per IP + per username), generic error messages.
- **Printer credentials** (MQTT user/password, any PIN) encrypted at rest with AES-256-GCM using `APP_SECRET_KEY` from env; never returned by the API after saving.
- **Hardening**: `helmet`, strict CORS (same-origin in production), request size limits, validation with `zod` on every route, audit log of logins and sensitive actions.
- **Dangerous actions** (stop print, delete file, emergency stop) require a confirm dialog and are role-gated server-side.

### 5.2 Auth endpoints
| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/status` | `{ setupRequired: boolean }` |
| POST | `/api/auth/setup` | create first admin (only when no users) |
| POST | `/api/auth/login` | sets refresh cookie, returns access token |
| POST | `/api/auth/refresh` | rotates refresh token |
| POST | `/api/auth/logout` | revokes current refresh token |
| GET | `/api/auth/me` | current user + role |
| POST | `/api/auth/ws-ticket` | short-lived ticket for WS |
| POST | `/api/auth/camera-token` | short-lived camera token |
| GET/POST/PATCH/DELETE | `/api/users` | admin only |
| POST | `/api/users/me/password` | change own password |

---

## 6. Data model (MongoDB / Mongoose)

- **User** `{ username (unique), passwordHash, role, disabled, createdAt, lastLoginAt }`
- **RefreshToken** `{ userId, familyId, tokenHash, expiresAt, revokedAt, userAgent, ip }` (TTL index on `expiresAt`)
- **Printer** `{ name, ip, printerId, clientId, mqttUsername, mqttPasswordEnc, cameraEnabled, cameraPort, model, serial, firmware, createdAt }`
- **PrintJob** `{ printerId, filename, uuid, startedAt, endedAt, result (completed|canceled|failed), durationSec, layers, filamentUsed?, thumbnailPath?, snapshotPaths[] }`
- **Event** `{ printerId, ts, kind, code?, message, data }` (TTL or capped, configurable retention)
- **Setting** `{ key, value }` for UI preferences and server options
- **ApiKey** `{ userId, name, keyHash, prefix, scope, createdAt, lastUsedAt, lastUsedIp, revokedAt }` (for slicer upload, see section 7b)
- **AuditLog** `{ ts, userId, action, target, ip }`

---

## 7. Backend API (beyond auth)

### REST
| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/printer` | viewer | printer config (no secrets) and connection state |
| PUT | `/api/printer` | admin | save IP / credentials, trigger reconnect |
| POST | `/api/printer/test` | admin | try connect + discover id |
| GET | `/api/printer/state` | viewer | current normalized state snapshot |
| POST | `/api/printer/print/start` | operator | `{ filename, options }` |
| POST | `/api/printer/print/pause` / `resume` / `stop` | operator | confirmed commands |
| POST | `/api/printer/home` | operator | home axes |
| POST | `/api/printer/jog` | operator | axis, distance |
| POST | `/api/printer/led` / `fan` / `speed` | operator | accessories |
| GET | `/api/files` | viewer | file list from printer |
| GET | `/api/files/:name/thumbnail` | viewer | thumbnail (cached) |
| POST | `/api/files/upload` | operator | upload to printer ⚠️ (mechanism to confirm) |
| DELETE | `/api/files/:name` | operator | delete file ⚠️ |
| GET | `/api/history` | viewer | paginated jobs + stats |
| GET | `/api/history/:id` | viewer | job detail |
| GET | `/api/events` | viewer | recent events |
| GET | `/api/camera/stream` | viewer | MJPEG proxy (token) |
| GET | `/api/camera/snapshot` | viewer | single JPEG |
| GET | `/api/system/health` | none | liveness for Docker |

### WebSocket messages (server → client)
- `state` — full normalized snapshot on connect, then throttled updates.
- `event` — a new event (phase change, error, job start/finish).
- `connection` — printer link up/down.
- Client → server: `auth`, `ping`.

---

## 7b. Slicer upload (OrcaSlicer → app → printer)

Goal: in OrcaSlicer, press **Upload** or **Upload and Print** and the file lands on the CC2 through this app.

### Approach: emulate a host OrcaSlicer already supports
OrcaSlicer has no native CC2 host type, so the app **pretends to be an OctoPrint server** (the simplest protocol OrcaSlicer speaks). In OrcaSlicer: *Physical printer → Host type: OctoPrint → Hostname: `http://<app-host>:8484` → API key: `<key from this app>`*.

An optional second compatibility layer can emulate **Moonraker**, if the OctoPrint one proves awkward. Build OctoPrint first.

### Endpoints the app exposes for slicers ⚠️ (verify against OrcaSlicer's `OctoPrint.cpp` behavior during the probe)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/version` | "Test connection" button; return OctoPrint-style JSON (`{ "api": "0.1", "server": "1.9.0", "text": "OctoPrint 1.9.0 (CC2 Control)" }`) |
| GET | `/api/files` or `/api/files/local` | some slicer versions probe this |
| POST | `/api/files/local` | the upload: multipart form with `file`, optional `print=true/false`, optional `path` |
| (maybe) | `/api/printer`, `/api/job` | status probes; return minimal valid JSON |

Auth for these routes: header `X-Api-Key` (also accept `Authorization: Bearer`).

### What happens on upload
1. Validate API key, scope and rate limit.
2. **Stream** the multipart body to a temp file (no full-file memory buffering); enforce a max size and require a `.gcode` name. The reference project notes the printer rejects names without a `.gcode` suffix, so reject or rename other extensions with a clear error.
3. Compute the file's **MD5**.
4. Send it to the printer the same way ElegooSlicer does, as seen in `cc2-openwebui/src/api/upload.rs` ⚠️:
   - `PUT http://<printer-ip>/upload` in **1 MiB chunks**
   - headers: `Content-Range: bytes start-end/total`, `X-File-Name`, `X-File-MD5`, `X-Token` (the printer password), `Content-Type: application/octet-stream`, `User-Agent: ElegooLink/1.0.1`
   - each response must be success; if JSON, `error_code` must be `0`
5. If the slicer sent `print=true`, wait until the file is confirmed (refresh file list), then issue **start print (method 1020)** through the normal command path, with the first-layer warning logged as an event.
6. Reply in OctoPrint style so OrcaSlicer shows success, for example HTTP `201` with `{ "files": { "local": { "name": "...", "origin": "local" } }, "done": true }`.
7. Record an `Event` (who uploaded what, size, duration) and an `AuditLog` entry; surface progress in the UI.

The web UI's own "Upload" button reuses this same pipeline, so there is one upload code path.

### API keys (fits the auth system)
- Created by admin or operator under **Settings → Slicer access**; the key is shown **once**, stored **hashed**, and can be revoked.
- Each key belongs to a user and has a scope: `upload` or `upload+print`. The user's role still caps what it can do (a viewer cannot create keys).
- Track `lastUsedAt`, `lastUsedIp`, and name (e.g. "OrcaSlicer on desktop").
- Keys only work on the slicer-compatible routes, never on the main API or WebSocket.
- Per-key rate limit, plus a clear error message for bad key / insufficient scope.
- New collection: **ApiKey** `{ userId, name, keyHash, prefix, scope, createdAt, lastUsedAt, lastUsedIp, revokedAt }`.

### Edge cases and risks
- **Plain HTTP on LAN** sends the API key unencrypted. Fine at home; for remote use put the app behind HTTPS (reverse proxy / Tailscale) and say so in Settings.
- **Reverse proxy limits**: document raising `client_max_body_size` (nginx) etc. for large G-code files.
- **Printer busy / offline**: return a clear 409/503 instead of hanging the slicer; do not start a print if the printer is not idle.
- **Duplicate filenames**: overwrite vs rename policy (default: overwrite with an event logged).
- **Interrupted upload**: delete the temp file; if the printer received part of the file, report failure so the slicer does not show a false success.
- **`print=true` safety**: only when the key's scope allows it and the printer is idle.
- **Unknown protocol details**: the chunk upload comes from the reference code; confirm it on your printer in the probe (including whether a PIN changes the `X-Token`).

---

## 8. Frontend — Mainsail-style layout

### 8.1 Shell
- **Top bar**: app/printer name, printer state badge (Standby / Printing / Paused / Error), connection indicator, user menu, **Emergency stop** (confirm).
- **Left sidebar** (collapsible), same order and spirit as Mainsail: Dashboard, Webcam, Job Queue (later), History, G-Code Files, Machine, Settings.
- **Content area**: responsive grid of **panels** (collapsible cards with a title bar, like Mainsail).
- Dark theme default; light theme optional via Settings.

### 8.2 Dashboard panels
| Panel | Content |
|---|---|
| **Status** | state, filename, thumbnail, progress bar, layer x/y, elapsed, remaining, speed mode; pause / resume / stop |
| **Webcam** | MJPEG stream, fullscreen, snapshot button |
| **Toolhead / Control** | home all/XY/Z, jog pad with step sizes, position readout |
| **Temperatures** | nozzle and bed: current, target, set; live chart (last N minutes) |
| **Fans & LED** | fan sliders (part, aux, box), LED toggle |
| **Speed** | speed mode selector |
| **Filament / AMS** | tray colors and materials (when AMS/Canvas present) |
| **Events** | recent events and errors (replaces Mainsail's console, which does not apply) |

### 8.3 Other pages
- **Webcam**: full-size stream.
- **G-Code Files**: table with thumbnails, size, date; start print dialog; upload and delete.
- **History**: job table, filters, totals (count, hours), per-job detail and snapshots.
- **Machine**: device info, firmware versions, connection details, system health.
- **Settings**: printer connection (IP, credentials, test button), UI (theme, panel order and visibility), users (admin), account (password, sessions), notifications (later).
- **Login / first-run setup** screens.

### 8.4 Frontend architecture
- React Router with route guards by role.
- A small store (Zustand) for printer state fed by one WebSocket; Axios instance with auto-refresh interceptor.
- dayjs for durations and timestamps; Tailwind with CSS variables for the theme.
- Panel layout preferences saved per user.

---

## 9. Docker and Electron

### Docker (backend)
- Multi-stage `backend/Dockerfile`: install deps, run as non-root, healthcheck on `/api/system/health`.
- The frontend is built in an earlier stage and served as static files by Express, so one container serves everything.
- `docker-compose.yml`: `app` + `mongo` with a named volume, env from `.env`.
- **Networking note**: the container must reach the printer on the LAN. Linux works with the default bridge network; Docker Desktop on Windows generally works for outbound traffic. If LAN discovery misbehaves, fall back to `network_mode: host` (Linux).
- Data volume for thumbnails and snapshots.

### Electron wrapper (`electron/`)
- Minimal main process that opens the app UI.
- **Mode A (default)**: connect to a configurable server URL (your Docker instance or `http://localhost:PORT`).
- **Mode B (optional later)**: spawn the bundled backend locally with a local or Atlas MongoDB URI.
- First-launch dialog to enter the server URL, stored with `safeStorage`; tokens never written to plain disk.
- `contextIsolation` on, `nodeIntegration` off, navigation locked to the configured origin.
- Packaging with `electron-builder` (Windows first, since you are on Windows).

---

## 10. Configuration (`.env.example`)

```
PORT=8484
MONGODB_URI=mongodb://mongo:27017/cc2control
APP_SECRET_KEY=            # 32 bytes, encrypts printer credentials
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
ACCESS_TOKEN_TTL=15m
REFRESH_TOKEN_TTL_DAYS=14
COOKIE_SECURE=false        # true behind HTTPS
CORS_ORIGIN=               # empty = same origin
LOG_LEVEL=info
```

Printer IP and credentials are entered in the UI and stored encrypted, not in env.

---

## 11. Milestones

| # | Milestone | Outcome |
|---|---|---|
| 0 | **Protocol probe** | Script connects to your CC2, dumps real messages; confirms ports, auth, PIN behavior |
| 1 | **Scaffold** | Folder layout, Tailwind dark theme, Express + Mongo, Docker compose runs |
| 2 | **Auth** | First-run setup, login/refresh/logout, roles, user admin, route guards |
| 3 | **Printer link** | Connect, register, normalized state, reconnect, events persisted |
| 4 | **Dashboard** | Mainsail-style shell; Status, Temperatures, Control, Fans panels live |
| 5 | **Camera** | MJPEG proxy with token, webcam panel and page |
| 6 | **Files and printing** | File list, thumbnails, start/pause/resume/stop with acks |
| 6b | **Slicer upload** | OctoPrint-compatible endpoints, API keys, chunked upload to the CC2, OrcaSlicer "Upload and Print" works |
| 7 | **History** | Job recording, history page, stats |
| 8 | **Electron + polish** | Desktop wrapper, packaging, settings, error states, README |
| 9 | **Later** | AMS panel, notifications (ntfy/Discord), upload/delete, failure detection, mobile layout |

---

## 12. Testing and verification
- Unit tests: status normalization, delta merge, topic builders, token rotation and reuse detection, role guards.
- Integration: mock MQTT broker that replays recorded printer messages (from the milestone 0 dump).
- Manual on real hardware: connect, reconnect after Wi-Fi drop, pause/resume/stop, jog, camera, first-layer start print.
- Security checks: login rate limit, cookie flags, camera token expiry, unauthenticated WS rejected, secrets absent from API responses and logs.

---

## 13. Risks and open questions

| Risk / question | Plan |
|---|---|
| CC2 protocol differs from what `cc2-openwebui` implies ⚠️ | Milestone 0 probe before any UI work |
| PIN-protected printers | Unsupported by the reference project; investigate during the probe |
| Start-print was flagged unstable in the reference project | Ack-correlated command, first-layer warning in UI, test on real printer |
| File upload and delete protocol unknown ⚠️ | Check how the reference does upload (`src/api/upload.rs`); defer if complex |
| Docker networking to the printer | Test early; document host-network fallback |
| Single printer vs multi-printer | Model supports many; UI built for one in v1 |
| Remote access safety | Auth is mandatory; recommend Tailscale/HTTPS reverse proxy, no raw port exposure |

### Questions for you
1. Is the printer PIN-protected, and what is its firmware version?
2. Will you use it only on your LAN, or also remotely (HTTPS reverse proxy / Tailscale)?
3. Do you need multiple user accounts, or is a single admin enough?
4. Should Electron talk to a Docker backend, or run the backend itself?
5. Any must-have feature from `cc2-openwebui` I should move earlier (AMS, notifications, failure detection)?
6. Which OrcaSlicer version do you use, and should "Upload and Print" be allowed, or upload-only?
7. Will OrcaSlicer reach the app over the LAN only, or also from outside (HTTPS needed)?
