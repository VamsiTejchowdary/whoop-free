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
  Baselines: manual entry, or auto-average of last 14 saved sessions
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
