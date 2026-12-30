# Research: what the Fitbit Air can tell us about focus

Checked on 2026-12-30 against Google's own documentation and paper abstracts. "Unverified" marks anything nobody has tested on the owner's band.

## 1. What data exists, and when

The legacy Fitbit Web API was switched off on 2026-11-02. The only cloud route is the **Google Health API** (`https://health.googleapis.com/v4`), which uses Google OAuth.

| Signal | When the band measures it | Resolution | Cloud data type | Use here |
| --- | --- | --- | --- | --- |
| Heart rate | All day | 1 s storage, use 60 s rollups | `heart-rate` | Live-ish signal |
| Steps | All day | 1 min | `steps` | Movement, sitting time |
| Sleep stages, duration | After waking | Session | `sleep` | Readiness |
| HRV (RMSSD) | **Sleep only**, sleeps of 3 h or more | 5 min and daily | `daily-heart-rate-variability` | Readiness |
| Breathing rate | **Sleep only** | Daily | `daily-respiratory-rate` | Unusual-night flag |
| SpO2 | **Sleep only** | 1 min and daily | `daily-oxygen-saturation` | Unusual-night flag |
| Resting heart rate | Daily | Daily | `daily-resting-heart-rate` | Readiness |
| Skin temperature | **Sleep only** | Daily | `daily-sleep-temperature-derivations` | Unusual-night flag |

The Fitbit Air is not listed as a compatible device for `activity-level`, `daily-heart-rate-zones`, or `skin-temperature-sensors`. Do not use them.

### Delay

Data reaches Google only after the band syncs to the phone. Google describes a sync about every 15 minutes when the phone, app and Bluetooth conditions are right. That is not a delivery guarantee, and community reports range up to 25 minutes and more. Polling only reads what has already reached Google. To refresh sooner, the owner opens the Google Health app near the band and syncs. The app must always show how old its data is.

### Workaround for live data: Bluetooth

Google documents that the Fitbit Air shares real-time heart rate with apps that use the **standard Bluetooth Heart Rate Profile** (service `0x180D`). The owner turns on "Share heart rate" in the Google Health app, and "Always visible" keeps it discoverable. Web Bluetooth in Chrome or Edge on macOS, Windows, ChromeOS and Android can read this profile. iPhone and iPad browsers cannot.

- Live heart rate: supported by the profile. Pulsoid and FITIV both document it working with the Air. In our own web page: unverified.
- Beat-to-beat (RR) intervals: **optional** in the profile. Unverified on the Air. If present, daytime RMSSD and an estimated breathing rate can be computed. If absent, the live mode still gives heart rate.
- SpO2 while awake: no route exists. It stays a nightly signal.
- Sharing uses band battery. Google says so.

### API facts that shape the code

- `dataPoints:rollUp` with `windowSize: "60s"` returns `heartRate.{beatsPerMinuteAvg,Min,Max}` or `steps.countSum` (string). It is already reconciled and excludes off-wrist time. Newest window first. Page default 1440, max 10000. Range max 14 days for heart rate.
- A window with no value means not worn or not synced yet. `countSum: "0"` means worn and still.
- For `dailyRollUp`, `windowSizeDays * pageSize` must not exceed 14 (heart rate) or 90. We do not use this endpoint.
- Filters accept only `>=` and `<`, joined with `AND`. Paths use kebab-case, filters use snake_case.
- Sleep can be filtered only by end time. Page max 25. `metadata.mainSleep` marks the main sleep.
- `daily-oxygen-saturation` is dated by the **UTC date of the sleep's end**, not the local wake date.
- 64-bit integers arrive as strings.
- `GET /v4/users/me/identity` right after OAuth detects accounts not linked to Google Health (`ACCOUNT_NOT_LINKED`).
- Limit: 300 requests per minute per user.
- An OAuth app in "Testing" gets refresh tokens that **expire after 7 days**. Published ("In production") but unverified works for up to 100 users, behind a warning screen. For one person that is enough.
- Treat a failed response as a failure, never as "no data". Other projects lost data this way.
- Webhooks exist, but need a service account and still wait for the band to sync. For one user, polling every 5 minutes gives nearly the same result with less to break.

## 2. What the science supports

| Claim | Evidence | How the app uses it |
| --- | --- | --- |
| Short sleep harms sustained attention the next day | Meta-analysis of 44 studies, one night of 2 to 6 h sleep opportunity (Sleep Med Rev 2024, 10.1016/j.smrv.2024.101940) | Largest weight in readiness. The linear scale and the bands are our own assumptions |
| Time on a demanding task raises fatigue | 1.5 h 2-back study (PLoS One 2021, 10.1371/journal.pone.0238670) | Largest weight in break need |
| HRV, RMSSD in particular, tends to **rise** with time on task | Systematic review, 19 studies (Biol Psychol 2024, 10.1016/j.biopsycho.2023.108727) | Part of the same capped term, only in live mode with beat intervals |
| Heart rate drifts with mental fatigue | **Mixed.** It fell in lab tasks (PLoS One 2021; Psychophysiology 2024, 10.1111/psyp.14634), while a study of sedentary computer work found a rise in heart rate **range** and only a non-significant trend in mean heart rate (10.1007/978-3-319-96065-4_14) | One small, capped term that can shift a break by about 5 minutes |
| Micro-breaks raise vigour and lower fatigue | Meta-analysis, d about 0.36 and 0.35. The studies covered breaks of up to 10 minutes. Overall performance effect not significant, with a larger effect for longer breaks (PLoS One 2022, 10.1371/journal.pone.0272460) | Breaks of 5 or 10 min. 15 is offered after long stretches as a preference, not a finding |
| Standing or moving during long sitting helps thinking a little | Meta-analysis, 21 crossover trials: executive function g 0.18, memory g 0.37, **no clear effect on attention** (IJBNPA 2026, 10.1186/s12966-026-01953-6) | Suggest a walk, do not oversell it |
| Fixed or self-chosen breaks | **Mixed.** Fixed breaks: less fatigue and distraction, same task completion (87 students, 10.1111/bjep.12593). No difference in productivity or flow (94 students, 10.3390/bs15070861). Self-chosen: better mood, same comprehension (176 students, 10.3390/bs16071158) | The app suggests, the person decides, and it learns |

We found no study that validates a consumer wristband as a focus meter, and none that sets a resting heart rate or overnight HRV threshold for focus. Normal night-to-night SpO2 or breathing variation has no established link to focus.

## 3. What this means for the product

1. Call the number **break need**, never "focus score". It estimates when a break is worthwhile.
2. Two layers: **readiness** (last night) sets the length of today's focus blocks. **Break need** (now) decides when to nudge.
3. Time on task and sleep carry most of the weight. All body signals together can move a break by about 5 minutes and never trigger one alone.
4. Ask the person. One-tap focus check-ins are the only ground truth. The app shows patterns from them and suggests a better block length once there is enough evidence. The person accepts or declines.
5. Compare only with the person's own baseline.
6. Always show data age and how much data the estimate rests on. With no fresh body data, fall back to time on task and say so.
7. SpO2, breathing and skin temperature are "last night was unusual for you" notes, not score inputs. This is not a medical device.