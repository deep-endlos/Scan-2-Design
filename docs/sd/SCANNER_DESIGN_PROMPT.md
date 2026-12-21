# Prompt for Claude Design / Stitch

Paste everything below the line into the design tool. If it limits prompt length (Stitch generates a few screens at a time), paste "Product", "Visual style" and "Dummy data" first, then one flow section per message and ask it to keep the same style.

---

Design a clickable, end-to-end prototype for **NestLIKE Scan To Design**: a homeowner signs in on their iPhone, or scans a QR code from their web project, scans the whole house with LiDAR, and uploads it. The floor plan appears on the web. Both ways into the app must be designed and clickable. Use only the dummy data given here. No real network calls.

## Product

- **Web app (desktop, 1440 × 900):** projects, QR pairing, reviewing the scanned plan. All checking and editing happens here.
- **Scanner app (iOS, 393 × 852):** sign in or read the QR code, capture, upload. It only captures and uploads: it never shows a floor plan, scan result or project preview.
- **User:** a homeowner, not technical, often standing and holding the phone with one hand.

## Rules

- App sign-in is email and password only. No one-time codes.
- Scanning a QR code signs the whole app in (no password asked) and opens that project.
- The app lists only projects that have no layout yet.
- A QR code from another account is refused when the app is already signed in.

## Visual style

- Calm, architectural, warm off-white. Not a gaming or neon AR look.
- Background `#F5F5EF`, surfaces `#FFFFFF`, text `#172C26`, muted text `#4D655B`, lines `#CCD7CC`.
- Primary green `#174A3B` (hover `#24624F`), pale green `#E5EEE5`, error `#862C25`, focus ring `#AD552F`.
- Wordmark "NestLIKE" with small caption "Scan To Design". Three short stacked bars as the brand mark.
- Web font Segoe UI / system; iOS SF Pro. Corner radius 7 px web, 12 px iOS. Touch targets at least 44 px.
- Primary button: solid green, one per screen. Secondary: white with a green outline.
- Camera screens are full-bleed with white text on a dark translucent bar.
- Contrast WCAG AA. Support Dynamic Type; never signal status by colour alone.

## Dummy data

- User: **Asha Raman**, asha.raman@example.com.
- Pairing link `https://scanner.example.com/pair#code=demo` (draw as a QR code). Countdown starts at `4:59`.

| Project | Type | Web status | Updated | In the app? |
|---|---|---|---|---|
| Maple Heights 2BHK | Apartment | Awaiting layout | 18 Dec 2026 | Yes |
| Birch Lane Villa | Villa | Awaiting layout | 16 Dec 2026 | Yes |
| Palm Grove Villa | Villa | Design ready | 12 Dec 2026 | No, has a layout |
| Lakeview Bungalow | Bungalow | In review | 9 Dec 2026 | No, has a layout |
| Orbit Studio Office | Office | Needs corrections | 2 Dec 2026 | No, has a layout |

Plan shown on the web for Maple Heights after the scan: 5 rooms (living and dining 19.4 m², master bedroom 11.9 m², bedroom 9.0 m², kitchen 7.2 m², bathroom 3.6 m²), ceiling 2.80 m.

## Flows (link every screen)

- **A. Native sign-in:** `M1 "Sign in" → M2 → M5 → pick a project → M8`
- **B. QR code, signed out:** `M1 "Scan QR code" → M6 → M7 → M8`
- **B, already signed in:** `M5 "Scan QR code" → M6 → M7 → M8`
- **B, other account:** `M6 → M17`
- **Shared by all:** `M8 → M10 → M11 → M13 → M16 → M5`, then on the web `W4 → W5`

## Web screens

- **W1 Projects.** Header with wordmark and "Signed in as Asha Raman · Set app password · Sign out". Title "Your projects", buttons "Draw floor plan" and "New project". Project cards with plan thumbnail, type, name, status badge, date, "Open project". Also draw the small "Set app password" form (password of 8 characters or more, "Save password").
- **W2 Maple Heights.** "Create your layout" with three choice cards: Draw, Upload, **Scan**. Scan is selected.
- **W3 Scan your house.** Large QR code, "Invitation expires in 4:59", "Scan the pairing QR code with your iPhone camera or the scanner app.", "Scanning it signs that phone in to your account, so don't share it.", "Generate new invitation". Also draw: expired ("This invitation has expired."), "Scan received. Building your floor plan…", and "Your last phone scan couldn't be used: a room isn't closed. Scan again."
- **W4 2D layout** (after the phone uploads). Floor plan of the five rooms with dimensions, doors and windows; side panel with validation and "Generate 3D model".
- **W5 3D model.** Orbit view of the same plan, ceiling hidden, rooms labelled, "Continue to Design Studio".

## Scanner app screens

- **M1 Welcome.** Wordmark, "Scan your home into a floor plan", primary **"Sign in"** and secondary **"Scan QR code"** with the caption "From your project on the web".
- **M2 Sign in (native, no web view).** Email, password, "Sign in". Hint "No password yet? Set one on the NestLIKE website." No social or Apple sign-in buttons.
- **M5 Projects.** Only Maple Heights and Birch Lane, each tappable. Caption "Only projects without a layout are shown." Large bottom button **"Scan QR code"**; settings icon.
- **M5 No projects.** "No projects to scan. Only projects that don't have a layout yet are shown here. Create one on the web, then refresh." Only "Refresh" and the settings icon. **No QR button.**
- **M6 QR reader.** Full camera, square frame, "Point at the code on your computer", close button.
- **M7.** Spinner: "Signing you in…" when signed out, "Opening project…" when signed in.
- **M8 Project.** "Maple Heights 2BHK", Apartment, short 3-step explanation, "Start scan". No thumbnail or layout status.
- **M10 Before you start.** Checklist: open internal doors, turn on lights, walk slowly, scan every room and passage in one go, keep the app open. "Begin".
- **M11 Capturing.** Live camera with white wall outlines, hint "Move slowly and include the corners", buttons **"Finish"** and "Next room". No mini map and no count of rooms left.
- **M13 Uploading.** Progress 62%, "Keep the app open", "Cancel".
- **M16 Scan uploaded.** Check mark, "Your scan is uploaded. Continue on the web to check your plan.", "Done". Maple Heights is then gone from M5.
- **M17 Different account.** "This QR code belongs to a different account. You're signed in as asha.raman@example.com." Primary "Back to projects", secondary "Sign out" (goes to M1).

## Error and edge states (separate frames)

| Screen | Message | Action |
|---|---|---|
| M2 | "Wrong email or password." | Retry |
| M2 | "Finish verifying your account on the web, then sign in." | Retry |
| M6 | "This isn't a NestLIKE scanner code" | Keeps scanning |
| M6 | "Camera access is off" | "Open Settings" |
| M7 | "This code has expired. Create a new one on your computer." | "Close" |
| M7 | "This code was already used. Create a new one on your computer." | "Close" |
| M8 | "This device has no LiDAR sensor, so it can't scan." | Back |
| M8 | "This project already has a layout. Open it on the web." | "Back to projects" |
| M11 | "Tracking was lost. Start the house scan again." | "Restart" |
| M13 | "Upload didn't finish. Your scan is saved on this phone." | "Retry upload", "Discard" |
| M5 | "You have an unfinished upload for Maple Heights." | "Upload", "Discard" |

"Close" returns to M1 when signed out and M5 when signed in.

## Also include

- A Universal Link landing page (mobile browser): "Open the NestLIKE scanner", "Get the scanner", "Return to projects".
- Settings sheet: name, email, app version, "Sign out".
