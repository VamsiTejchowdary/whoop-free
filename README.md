# WhoopFree — personal Whoop 4.0 prototype, no subscription

Free, unmonetized, personal-use prototype for Vamsî's own Whoop 4.0 strap
(unused ~1 year, charging Dec 27, 2026). Not affiliated with WHOOP, Inc.
Do not charge for this, sell it, or run it as a business — H-1B side-work
guardrail: monetizing needs Fragomen clearance first.

## What it does

- Web Bluetooth (Chrome) scan/connect to the strap's standard Heart Rate
  Service (`0x180D` / measurement `0x2A37`)
- Live HR + RR intervals, battery level if exposed
- HRV (RMSSD), resting HR, session avg/max, live chart
- Recovery / Strain / Sleep **approximations** (formulas below)
- Sessions + baselines + sleep log in `localStorage`; JSON export
- Demo mode (simulated strap) so UI works with no device
- `supabase/schema.sql` ready for later; **no keys needed to run**

## Run

```bash
cd ~/workspace/whoop-free
python3 -m http.server 4173
# open http://localhost:4173 in Chrome
```

Web Bluetooth requires HTTPS or localhost. Deployed copy works over HTTPS.
**Chrome only** (desktop/Android). iOS Safari does not support Web Bluetooth —
the page will say so and only Demo mode works there.

## First connect

1. **Charge first.** Battery pack red LED = charging, green = full. After
   ~1 year unused expect deep discharge: 2–3 hours, no response in the first
   minutes is normal. Green glow under the strap = HR sensors alive.
2. **Unpair the official app.** Whoop uses exclusive BLE bonding; only one
   central can connect. Whoop app → Settings → Hardware → Strap → Forget
   device. Also forget it in iPhone Settings → Bluetooth. Turning phone
   Bluetooth off is not enough — the app reconnects in background.
3. Wear snug, open the page in Chrome, tap **Connect Whoop 4.0**, pick the
   strap in Chrome's picker.
4. Morning: connect 2–5 min lying still → HRV + resting HR → recovery.
   Workout: stay connected → strain. Disconnect saves the session.

## Formulas (transparent approximations)

Official Recovery/Strain/Sleep are computed on Whoop's servers from
proprietary models. They are **not** in the strap and cannot be replicated —
only approximated from raw HR/RR. Anyone claiming identical scores is lying.

- **HRV RMSSD** = sqrt(mean of squared successive RR differences), ms.
  RR comes from `0x2A37` in 1/1024 s units. Artifact filter: drop
  successive diffs > 400 ms, RR outside 300–2000 ms.
- **Resting HR** = 5th percentile of session HR (robust vs. one bad sample).
- **Recovery %** = clamp(50 + 55·ln(HRV / baseline HRV) − 2.2·(RHR − baseline RHR), 1, 99).
  Baselines: manual entry, or auto-average of last 14 saved sessions; with no baseline yet, provisional vs population HRV 50 ms / RHR 60, labelled provisional
  (needs ≥2). First 3–7 mornings build a real baseline; before that the
  number is indicative only.
- **Strain 0–21** = 21·(1 − e^(−load/90)), load = Σ zone-weight × minutes,
  zones by %HRmax (HRmax = 220 − age): <50% 0, 50–60 1, 60–70 2, 70–80 3,
  80–90 4, 90+ 5. Saturating log scale like the real thing, different inputs.
- **Sleep %** = 100 × hours slept / hours needed (manual log for now).
  Overnight connected sessions can auto-estimate later from low stable HR.

## Limitations

- Standard HR service only. Skin temp / SpO2 / accelerometer / historical
  flash (~14 days) live in Whoop's undocumented custom BLE protocol
  (community RE: whoop4-ble, whoop-reader) — not in this prototype.
- No background sync: page must be open and connected to record. The strap
  keeps recording internally, but this app can't drain history yet.
- iPhone: no Web Bluetooth in Safari. Laptop/Android Chrome sync is the
  route; a native iOS app (CoreBluetooth) is a later step if this proves out.
- HR broadcast availability without membership is community-verified for
  4.0 raw BLE; if the strap won't advertise HR, next step is the custom
  protocol commands from whoop4-ble.
- Not medical advice, not a medical device.

## Next steps

1. Verify live HR stream from the actual strap (proof moment).
2. 7 mornings of HRV/RHR → real baselines → recovery means something.
3. Historical drain: implement custom-protocol history pull (whoop4-ble
   docs) via a small Python/BLE helper or Web Bluetooth custom service,
   so overnight sleep/strain don't need the page open.
4. Supabase: run `supabase/schema.sql`, add env keys, sync sessions
   (schema ready, wiring intentionally not required to run).
5. Optional native iOS wrapper with CoreBluetooth for background sync.

## Files

- `index.html` / `styles.css` / `app.js` — the whole app, zero dependencies
- `manifest.webmanifest` — installable PWA shell
- `supabase/schema.sql` — sessions/sleep/baselines tables + RLS
- `package.json` — `npm run build` = syntax/asset check, `npm run dev` = local server

---

# v2 (Dec 27, 2026) — Whoop-level metrics + PWA + custom protocol

Proven: live 78 bpm, RHR 68, HRV blank (no RR seen yet on standard channel).

## Metrics table (real / estimated / manual / needs-sync)

| Metric | Source | Status |
|---|---|---|
| Live HR, avg/max, battery | Standard BLE 0x180D/0x2A37, 0x180F | Live, real |
| RR → HRV RMSSD | Standard flags bit4 or custom history | Live if RR flows |
| Resting HR | 5th percentile session HR | Live-derived |
| Recovery % green≥67/yellow34–66/red≤33 | HRV vs baseline + RHR + sleep + resp/temp/SpO2 + journal | Estimated |
| Day + Workout Strain 0–21 | Zone-weighted min, 21(1-e^-load/90) | Estimated |
| HR zones 0–5, calories (Keytel) | %HRmax, age/weight | Live-derived / estimated |
| Sleep Performance | 60% sufficiency + 20% consistency + 20% efficiency | Estimated from log |
| Sleep stages, consistency, efficiency, debt, need tonight | Bed/wake log proportions | Estimated / derived |
| Respiratory rate, SpO2, skin temp | Manual; history raw fields logged, not converted (no calibration) | Manual / needs-sync |
| Steps, strength, VO2max, lean mass | Manual | Manual |
| Healthspan Age + Pace of Aging | 9 published inputs vs targets | Estimated (official: 6mo + hazard ratios) |
| Journal, trends 7/30d, auto-baselines, JSON/CSV export | localStorage | Manual / derived |

Definitions: Whoop Recovery inputs HRV/RHR/resp/sleep/light+awake/temp/SpO2;
Sleep Performance sufficiency+consistency+efficiency+stress; Strain log 0–21;
Healthspan 9 metrics, Age 6 months, Pace 30 days -1x..3x (support.whoop.com).

## Custom protocol (experimental)
Community RE: andyguzmaneth/whoop4-ble, jogolden/whoomp, johnmiddleton12/wearable,
Fabi-SPL/whoop-ble-swift. whoop-reader UUID map reportedly wrong — unused.
Het-Bhavsar/loop0 = open hardware, band unbuilt — does not help read a Whoop.
Service 61080001-8d6d-82b8-614a-1c8cb0f8dcc6; 0002 write, 0003 responses,
0004 events, 0005 data. Frame [AA][len LE][crc8 poly07][type][seq][cmd][data][crc32 LE],
BLE reassembly included. On connect: standard HR fallback first, then custom +
SET_CLOCK 0x0A 5-byte [u32 ts][0x01] (fixes RTC after deep discharge).
Sync history: ENTER_HIGH_FREQ_SYNC 96 -> SEND_HISTORICAL_DATA 0x16 -> V24 records
(ts@4 HR@14 rr_count@15 RR@16 accel@33 spo2raw@61 tempraw@65 respraw@73) ->
ACK HISTORY_END 0x17 [01]+data[10:18] -> HISTORY_COMPLETE. ~14 days on strap,
drain can take hours, dedupe by ts. Custom may need bonded link: forget strap
everywhere, reconnect, accept pairing. Raw SpO2/resp/temp never shown as fake values.

## App
Installable PWA (manifest, service worker, icons, offline shell).
iPhone: Safari Share -> Add to Home Screen (dashboard only — iOS Safari has
no Web Bluetooth; sync in laptop/Android Chrome). Native iOS next step:
Capacitor/React Native BLE + Apple Developer $99/yr (not bought).

## Test HRV
Charge full, forget official app/phone BT, laptop Chrome Connect, wear snug,
sit still 2-5 min, watch Samples/RR count. RR climbing = HRV appears.
RR stays 0 = HR-only standard channel -> wear overnight, morning Sync history
(flash RR -> HRV). Baselines after 3-7 mornings.

---

# Fitbit Air support (Dec 27, 2026)

User owns a Fitbit Air too. Device picker in UI: **Whoop 4.0 / Fitbit Air /
Any BLE HR device**. Sessions record `deviceType` + source label; recovery /
strain / sleep formulas are identical across devices.

## How Air works here
- Air broadcasts the **standard BLE Heart Rate Service** (`0x180D` /
  measurement `0x2A37`) with BPM + **RR intervals** + sensor contact +
  battery, fully offline, no account — after enabling sharing.
- Setup: Google Health app → **Connections → Air → Share heart rate** ON,
  keep the sharing session/page open for first discovery, wear snug, then
  Connect in laptop/Android Chrome or iPhone **Bluefy** and pick the Air.
- RR intervals → **HRV RMSSD directly** (the thing Whoop's standard channel
  may not send). Watch Samples / RR count: RR climbing = HRV live.
- Connect flow for Air/Any requests standard HR + battery/device-info only;
  Whoop custom protocol (SET_CLOCK, history sync) runs **only** for Whoop.

## Whoop 4.0 vs Fitbit Air in this app
| | Whoop 4.0 | Fitbit Air |
|---|---|---|
| Live HR | Standard BLE ✓ (proven 78 bpm) | Standard BLE ✓ |
| RR → HRV | Maybe (blank so far); custom history fallback | Broadcast ✓ direct |
| Battery | Standard service if exposed | Broadcast ✓ |
| History sync | Experimental custom protocol, ~14 days flash | None over BLE |
| Steps/sleep/SpO2 history | Manual / raw history fields, uncalibrated | Manual; Google Health API future |
| Setup friction | Unpair official app (exclusive bonding) | Enable Share heart rate in Google Health |

## Not implemented: Google Health API
Steps, sleep, SpO2 and HR history do **not** broadcast over Bluetooth.
They require the Google Health API with OAuth (user's Google account,
client credentials, consent flow). Future step only — **not implemented,
no keys in repo**. Until then log sleep/steps manually; no fake data.
Community references: AyushSagar16/fitbit-air, raphaelhauser/fitbit-air-mac.
Personal-use, unmonetized; not affiliated with Google/Fitbit or WHOOP, Inc.


## Cloud sync (v2.2) — view metrics in Muse app without laptop

Flow: sync strap in Chrome/Bluefy → app pushes **daily metrics** to your Supabase
`daily_metrics` → Muse dashboard / phone PWA pull last 30 days. Raw sessions stay local.

### User setup (once)
1. Supabase dashboard → SQL Editor → run `supabase/schema.sql` (creates
   `daily_metrics` + sync-code RLS; safe to re-run).
2. Supabase → Settings → API: copy **Project URL** + **anon key**.
3. Open https://whoop-free.vercel.app → **Cloud sync** card → paste URL + anon key +
   invent a **sync code ≥16 random chars** (same code on every device + Muse
   dashboard; treat it like a password, never commit/share it) → Save.
4. Save a session (disconnect strap), sleep log, or journal — it auto-pushes.
   **Sync now** pushes/pulls manually. On phone/Muse, same sync code reads it.

Alternative server config: set Vercel env `SUPABASE_URL`, `SUPABASE_ANON_KEY`
(browser config via `/api/config`) and `SUPABASE_SERVICE_ROLE_KEY` (server-only,
for `/api/metrics`). Then devices only need the sync code. Env names only in repo.

Security: anon key is public-ish. Rows are gated by RLS on
`sync_code_hash = sha256(sync code)` sent as `x-sync-hash` header — anon key
alone reveals nothing. Table holds only daily metrics, no raw identity.

### Muse dashboard endpoint contract
`GET https://whoop-free.vercel.app/api/metrics?code=<sync-code>&days=30`
- Requires Vercel env `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (or anon key);
  returns `501 cloud_not_configured` until set. `code` min 12 chars (use ≥16).
- Response: `{days, count, latest, metrics[]}` newest first. Each metric:
  `metric_date, device (whoop|fitbit-air|any), recovery, hrv_rmssd_ms,
  resting_hr, strain, sleep_performance, sleep_hours, sleep_need, sleep_stages,
  respiratory_rate, spo2, skin_temp_c, steps, journal, payload, updated_at`.
- Direct Supabase REST alternative: `GET {SUPABASE_URL}/rest/v1/daily_metrics?select=*&order=metric_date.desc`
  with headers `apikey: <anon>`, `Authorization: Bearer <anon>`,
  `x-sync-hash: sha256(sync code)`.
