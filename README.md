# CC2 Control

Self-hosted web app (plus Electron desktop wrapper) to monitor and control an **Elegoo CC2** in **LAN mode**, with a Mainsail-style layout, user accounts, and OrcaSlicer upload support. Inspired by `cc2-openwebui`.

- **Backend:** Express, Mongoose/MongoDB, `mqtt`, `ws`, `zod`
- **Frontend:** React + Vite + TypeScript, Tailwind (dark by default), Axios, dayjs
- **Packaging:** `backend/Dockerfile` (builds frontend into the image), `docker-compose.yml`, `electron/`

## USB / Marlin printers (e.g. Anycubic Kobra 2 Neo)

Add a second printer of type **Marlin (USB)**. The app then acts like OctoPrint for it: temperatures, homing/jogging, fan, a G-code terminal, files stored on the host, print streaming with pause/resume/stop, emergency stop (M112), and OrcaSlicer uploads.

- The USB cable goes into the **computer running the backend**, and the backend must run **natively** there (`cd backend && npm install && npm start`), not inside Docker (Docker Desktop on Windows cannot see COM ports). Close Cura/Pronterface/OctoPrint first; only one program can hold the port.
- Pick the port (`COMx` on Windows, `/dev/ttyUSB0` on Linux) and leave baud on *Auto-detect*; the Kobra 2 Neo is normally 115200 or 250000.
- The printer is streamed line by line, so the computer must stay on and awake during a print.
- Use the printer switcher in the top bar. For OrcaSlicer, create one API key per printer (choose the printer in the key dialog).
- Not yet tried on real hardware. Opening the port can reset the board; the handshake waits for it.

## Quick start (Docker)

```bash
cp .env.example .env        # optional; secrets are auto-generated into the data volume if empty
docker compose up -d --build
```

Open `http://localhost:8484`:

1. Create the first **admin** account (this screen only appears once).
2. **Settings → Printers → Add printer**: for an Elegoo CC2 enter the IP and LAN-mode access password (use *Test connection* first); for a USB printer see below.
3. The dashboard goes live once the printer registers.

> The container must reach the printer on your LAN. If discovery fails on Linux, use `network_mode: host` (see the comment in `docker-compose.yml`).

## Development

```bash
# MongoDB must be running (e.g. docker run -d -p 27017:27017 mongo:7)
cd backend  && npm install && npm run dev      # API + WebSocket on :8484
cd frontend && npm install && npm run dev      # UI on :5173, proxies /api and /ws to :8484
cd backend  && npm test                        # unit + fake-printer integration tests
```

## OrcaSlicer upload

The app emulates an OctoPrint server on `/api`, so OrcaSlicer can upload directly:

1. **Settings → Slicer access → New key** (choose *Upload only* or *Upload and start print*). Copy the key; it is shown once.
2. OrcaSlicer → printer settings → *Physical printer*: **Host type: OctoPrint**, hostname `http://<server>:8484`, paste the key, press *Test*.
3. Use **Upload** / **Upload and Print**.

Keys only work on the slicer routes, are stored hashed, and can be revoked. Over plain HTTP the key is sent in clear text, so use HTTPS (reverse proxy or VPN) for anything beyond your home network, and set `COOKIE_SECURE=true` / `TRUST_PROXY=true` behind one. Raise your proxy's body-size limit for large G-code files.

## Roles

| Role | Can do |
|---|---|
| viewer | see dashboard, camera, files, history |
| operator | + control printer, start/stop prints, upload, manage own API keys |
| admin | + printer settings, users, audit log |

## Security notes

- Passwords: scrypt. Access tokens (15 min) in memory; refresh token in an httpOnly, SameSite=Strict cookie, rotated on each use with reuse detection.
- Printer password is AES-256-GCM encrypted at rest (`APP_SECRET_KEY`) and never returned by the API.
- WebSocket and camera use short-lived signed tokens; login is rate-limited; every route validates input with zod; actions are audit-logged.

## Desktop app (Electron)

```bash
cd electron && npm install
npm start          # dev
npm run dist       # Windows installer into electron/release
```

On first launch it asks for your server address (stored encrypted with the OS keychain via `safeStorage`). Navigation is locked to that server. *App → Change server…* resets it.

## What has and has not been verified

**Tested automatically (`npm test`, 32 tests, including the Marlin driver against a fake serial port):** password hashing and secret encryption; status normalization and the print-job lifecycle; the MQTT link (register, status push, RPC acks, error codes, discovery, wrong password) against an in-process fake CC2; chunked upload headers; the OctoPrint-compatible endpoint (API-key auth, scopes, busy/offline handling); unauthenticated rejection. The frontend type-checks, builds, and was rendered in a browser against a stub API.

**Not verified, because it needs real hardware or services:**

- **The CC2 protocol itself.** Topics, method ids, register handshake, the `/upload` chunk format and the 1883/9001 transports come from reading `cc2-openwebui`. Nothing here has talked to a real CC2 yet. First run: use *Test connection*, then watch the Events panel and backend logs. If TCP fails, try the WebSocket transport.
- **Response shapes** such as the file list fields, thumbnails and Canvas data are handled defensively but may need small tweaks. Fan values are sent as 0–100 and the speed-mode labels (Silent/Balanced/Sport/Ludicrous) are assumptions.
- **Login, users, API-key and history routes** need MongoDB and were not run end to end here (no MongoDB available in the build environment). Run through them once after `docker compose up`.
- **OrcaSlicer's exact requests.** The OctoPrint emulation follows the common API, but check *Test* and an upload with your OrcaSlicer version.
- The Docker image and Electron packaging were written but not built here.

## Not included yet

Deleting printer files, notifications (ntfy/Discord), AI failure detection, a real emergency-stop command for the CC2 (Marlin printers have M112), and a polished mobile layout. See `docs/PLAN.md` for the full plan and milestones.
