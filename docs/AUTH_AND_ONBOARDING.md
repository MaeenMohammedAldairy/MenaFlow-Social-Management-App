# Authentication and onboarding

How a merchant gets from "install" to "dashboard", what has to be configured
outside this repository for that to work, and where each piece lives.

This document exists because the funnel spans four systems — Clerk, the API
server, the Expo app and the database — and none of them is authoritative alone.
Every claim below was read from the code; the file paths are the source of
truth.

---

## 1. The shape of it

```
  signed out                        signed in
  ─────────────────────────────────────────────────────────────────────────►
  (auth)/sign-in   ─┐
  (auth)/sign-up   ─┼─► session ──► /setup ──► /connect-accounts ──► (tabs)
  (auth)/*         ─┘    Clerk        step 0      step 1              step 3
```

Three layers decide where the merchant ends up, and they must agree:

| Layer | File | Answer |
| --- | --- | --- |
| Route reachability | `artifacts/menaflow-mobile/app/_layout.tsx` | Is this screen in the signed-in or signed-out stack? |
| Funnel redirect | `artifacts/menaflow-mobile/lib/onboarding-guard.ts` | Is this path acceptable while setup is unfinished? |
| Server truth | `artifacts/api-server/src/lib/onboarding-status.ts` | Has setup started, and at which step? |

Everything else (the checklist on the dashboard, the stepper, the connect
screen) is presentation over those three.

---

## 2. Clerk dashboard configuration

The app reads the instance's requirements at runtime
(`lib/sign-up-requirements.ts`) instead of hardcoding them, so these settings
change behaviour rather than breaking it — but the *screen* only looks correct
when they match what the product expects.

**User & authentication → Email, phone, username**

- **Email address: required.** Sign-up verifies it with a code
  (`verifications.sendEmailCode`). Without verification the merchant lands in
  `missing_requirements` forever.
- **Phone number: off, or optional.** Turning it on adds a required field to
  the sign-up form automatically. Either way the field is now normalised to
  E.164 in the app (see §5), so a Saudi merchant can type `0561234567`.
- **Username: off.** The product keeps a display name in `unsafeMetadata`
  instead. Turning it on adds a `username` field and changes which duplicate
  error the form shows.
- **Name: first + last.** The product greets the merchant by first name.

**User & authentication → Password**

- Minimum length: whatever the product should enforce. The reset form reads it
  from the environment (`passwordMinLength`), so it never disagrees with Clerk.
  It used to hardcode 8 and let through a password Clerk then rejected.
- **Breach detection: on.** A breached password makes `signIn.password()`
  resolve with `status: "needs_new_password"`; the app routes to the reset
  form's new-password step (`lib/sign-in-outcome.ts`).

**SSO connections**

- Google and/or Facebook. The app calls
  `signIn.sso({ strategy: "oauth_google" | "oauth_facebook" })`, which needs a
  provider configured and an authorized redirect URI per platform:
  - Web: `https://<domain>/sso-callback` (see the rewrites in root
    `vercel.json`)
  - Native: the `menaflow://` scheme plus the Expo proxy URL.

**Bot protection / CAPTCHA**

- The Mount Points are `#clerk-captcha` elements rendered by the app:
  `app/(auth)/sign-in.tsx`, `app/(auth)/sign-up.tsx` (both steps) and
  `app/sso-callback.tsx`. With bot protection on, a missing mount point makes
  Clerk reject every attempt with a `captcha_*` code; `lib/auth-error-message.ts`
  maps them to an actionable message rather than the generic fallback.
- The sign-in mount sits on the **card**, not inside the main form. The
  password-reset and second-factor forms replace that form, so a mount scoped to
  it disappeared exactly when a reset was submitted.
- Sign-up renders one per form branch (creation and OAuth completion), which is
  correct because only one branch is ever mounted.

**Sessions**

- Session token lifetime, and "device trust" if `needs_client_trust` is enabled.
  The second-factor form handles `totp`, `backup_code`, `email_code` and
  `phone_code`.

---

## 3. Environment

`EXPO_PUBLIC_*` values are baked into the bundle at build time, so a value
changed only on the server has no effect on the app.

| Variable | Used by | Notes |
| --- | --- | --- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` | app | Must match the Clerk instance the API server verifies against. |
| `CLERK_SECRET_KEY` | API server | Never in the app bundle. |
| `EXPO_PUBLIC_CLERK_PROXY_URL` | app + `vercel.json` | Only when Clerk is proxied on a custom domain. Must be absent when not proxied — an empty or wrong value breaks OAuth returns. |
| `EXPO_PUBLIC_APP_VARIANT` | app | `development` enables the dev-only escape hatches. |
| `MENA_AUTH_DISABLED` | API server | **Development only.** Disables Clerk verification so the API can be exercised locally. Never set it in a deployed environment. |
| `EXPO_PUBLIC_AUTH_DISABLED` | app | The app-side counterpart (`constants/auth.ts`). Honoured only under `__DEV__`, so a production bundle ignores it. |

The pairing rule: `MENA_AUTH_DISABLED=true` requires
`EXPO_PUBLIC_AUTH_DISABLED=true`, or the app asks for a session the API will not
check. Both are development-only: the app side is gated on `__DEV__`
(`constants/auth.ts`), and the server side throws at startup if it is set in
production (`lib/owner-access.ts`).

---

## 4. The two-stage guard

`lib/onboarding-guard.ts` is a pure function so the funnel is testable without
a renderer. It has two stages, and only the first is a wall.

**Stage 1 — `completed === false`.** The merchant is in the signup funnel.

- `/setup` is always reachable.
- Once the business step is saved (`currentStep > 0`), the funnel's own screens
  become reachable: `/connect-accounts`, `/more/sources`, `/more/accounts`,
  `/more/channels`, `/inbox/reply-settings`, `/whatsapp-setup`, the account
  detail routes, and the dashboard.
- Everything else redirects to `/setup`.
- The wall is escapable by design: "ادخل لوحة التحكم" and "أكمل لاحقًا" both
  persist `skip`, which sets `completed`.

**Stage 2 — `completed === true`, no platform linked.** **No redirect.** A
linked platform is a checklist item, not an access permission. The product
works with zero connections, and the dashboard carries the guidance. Stage 2
used to funnel every non-allowlisted route to `/connect-accounts`, which left a
merchant who skipped setup able to sit on the dashboard and nowhere else —
including Settings, where account deletion lives.

A missing progress row means **not started**, not completed
(`MISSING_ONBOARDING_STATUS`). Reporting it as complete let a brand-new
workspace skip `/setup` entirely.

The row is normally created by workspace resolution, which only provisions a
user with **zero memberships**. Any other merchant — invited, restored, or
attached to a workspace created before the funnel existed — therefore had no
row, and the write path used to refuse to create one. That was a trap rather
than a nudge: `advance` returned `changed: false`, so "حفظ ومتابعة" saved the
business info but never persisted the step, `/setup` reloaded at step 0, `skip`
could not complete, and the guard (`completed === false` → `/setup`) pinned the
merchant inside the funnel for good. `applyOnboardingAction` now **heals** the
missing row on the first write (step 0, unfinished — the same bootstrap values
as provisioning) so the funnel is always escapable, and
`/onboarding/social-accounts/complete` answers with the real status instead of a
409 about a row the merchant cannot see.

**Legal documents during the funnel.** `/legal/privacy`, `/legal/terms` and
`/legal/data-deletion` stay reachable in every stage: they are public by
definition (see `app/route-registration.test.mjs`), sign-up links to two of
them, and the deletion instructions are how a merchant withdraws. The funnel
used to bounce them to `/setup`.

**Preserving state.** `app/setup.tsx` has no unsaved-work guard: the funnel
screens are reached by explicit buttons, and the form keeps its values in React
state until saved. If a back gesture from `/setup` is ever added, follow the
pattern in `app/account/profile.tsx` (`usePreventRemove`).

---

## 5. Sign-up state machine

`app/(auth)/sign-up.tsx` renders one of five screens from Clerk state, in this
order:

1. **Creation form** — `signUp.status !== "missing_requirements"` and no
   verification sent. Fields the instance requires are discovered from
   `missingFields`; the phone field wraps `lib/whatsapp-phone.ts` so the typed
   number becomes E.164 before Clerk sees it.
2. **Verify e-mail** — code sent. Has a resend button with a 30-second cooldown
   (`lib/resend-cooldown.ts`) and an "أخطأت في البريد؟" escape that returns to
   step 1 with the fields intact.
3. **OAuth completion** — arrived from a provider with `missingFields`
   (`lib/oauth-flow.ts#isOAuthSignUpMissingRequirements`).
4. **Legal acceptance** for OAuth sign-ups (if the instance requires it).
5. **Done** — `signUp.finalize()` was called. A failure here shows a message and
   keeps the merchant on a screen they can act on; it used to be discarded.

Password rules live in `lib/sign-up-requirements.ts` and are read from Clerk's
environment. The reset form reads the same value; hardcoding one here is what
made the two disagree.

---

## 6. Server side

`POST /onboarding/progress` is the funnel's only write. Its body lives in
`applyOnboardingAction` (`api-server/src/lib/onboarding-status.ts`) so the
concurrency contract is testable:

- The row is read `FOR UPDATE`, so a double-tap serialises.
- `expectedStep` makes the second call a no-op instead of a double advance.
- A missing row is **created** at step 0 / `completed: false` before the action
  is applied (`onConflictDoNothing` + re-read, so two devices racing the first
  write end up acting on one row). Only if the row still cannot be read does the
  call return `null`, which the route answers with a 409.
- `socialAccountsCompleted` is **computed** from the live connection rows
  (`socialAccountsCompletedForWorkspace`). The stored column it used to read was
  only ever written `true` and was dropped in migration `20261125002000`.

---

## 7. Tests

| Concern | Test |
| --- | --- |
| Funnel redirects | `lib/onboarding-guard.test.mjs` |
| Business-name rules | `lib/setup-flow.test.mjs` |
| Error copy, incl. `captcha_*` and the non-enumerating sign-in message | `lib/auth-error-message.test.mjs` |
| Sign-in status decisions | `lib/sign-in-outcome.test.mjs` |
| Resend cooldowns | `lib/resend-cooldown.test.mjs` |
| Phone normalisation | `lib/whatsapp-phone.test.mjs` |
| OAuth completion | `lib/oauth-flow.test.mjs` |
| Route reachability (legal routes are public) | `app/route-registration.test.mjs` |
| Progress writes and the double-tap race | `api-server/src/lib/onboarding-status.test.mjs` |
| First-time workspace provisioning | `api-server/src/lib/workspace-resolution.test.mjs` |

The mobile app cannot be rendered under `node --test` (React Native has no DOM
implementation), so its tests are either pure functions or, where the invariant
is about registration rather than logic, assertions over the layout source.
That is why `app/route-registration.test.mjs` reads `_layout.tsx` instead of
mounting it.

`*.postgres.test.mjs` suites need a PostgreSQL socket (`MENAFLOW_TEST_PG_SOCKET`)
and skip without one.
