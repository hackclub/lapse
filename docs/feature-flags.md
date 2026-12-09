# Feature flags and experiments

Lapse decides who sees what with feature flags. The rules are kept in the database and edited from the **Flags** tab of the admin panel, so changing them needs no deploy. A flag can do three jobs:

- **a release**: turn something on for 1% of people, then 10%, then everyone, or switch it off in an instant;
- **targeting**: give something only to a cohort, to admins, to people on a given platform, or to a handful of named users;
- **an experiment**: split people between variants, keep each one on the variant they first saw, and measure which variant moves a goal.

The evaluator is `apps/server/src/flags.ts`, the admin endpoints are in `apps/server/src/routers/adminFlags.ts`, the contracts are in `packages/api/src/contracts/flags.ts`, and the client SDK is `apps/client/src/flags.tsx`.

## How a flag is decided

A flag is decided for a **subject**. That's a signed-in user, or a browser that isn't signed in, known only by a random device ID the client keeps in `localStorage`. The server goes through these steps in order and stops at the first that applies:

1. **Archived or switched off**: the flag is off. The switch beats everything below, overrides included. It's the kill switch.
2. **Pinned**: an override pins one user to `on`, `off` or a variant. Pins are for trying things out, and they never count towards results.
3. **Sticky**: while an experiment runs, a user who has already been exposed keeps the variant they saw (their `ExperimentAssignment` row). This holds even after the weights or rules change.
4. **Rules**: rules are tried from the top. A rule takes a subject when all its conditions hold *and* the subject falls inside its rollout. The first rule that takes them decides their value: `true` for an on/off flag, or a variant (either one the rule fixes, or one picked by the flag's weights).
5. Otherwise the flag is off.

A rule whose conditions match but whose rollout misses does not stop evaluation. The subject moves on to the next rule, as in PostHog.

### Bucketing

Rollouts and variants come from a hash of `key.salt.purpose.distinctId`, where `distinctId` is the user ID, or `device:<id>` for a subject who isn't signed in. As a result:

- buckets need no storage and agree across servers;
- growing a rollout from 1% to 5% keeps the first 1% in;
- which variant somebody gets is independent of whether they're inside the rollout;
- **Reshuffle** (a new salt) is the only thing that moves people between buckets.

A visitor who signs in is bucketed by their user ID from then on. They may land on the other side of a partial rollout from where their device was.

### Conditions

| Property | Source | Notes |
| --- | --- | --- |
| `userId`, `handle`, `email`, `permissionLevel`, `signedIn`, `createdAt` | server | from the `User` row |
| `hackatimeLinked`, `slackLinked` | server | |
| `desktopPaired`, `timelapseCount` | server | a query each, only made when a rule asks |
| `hackatimeRestricted` | server | asks Hackatime (cached for 2 minutes), only when a rule asks; *not set* if Hackatime can't say. Every page load evaluates every flag, so put this condition only behind cheaper ones that rule most people out |
| `platform`, `browser` | **client** | whatever the browser reports, so anybody can fake them. Use them for UI decisions only, never to gate anything that matters |

The operators are `is`, `isNot`, `in`, `notIn`, `contains`, `notContains`, `gt`, `lt`, `before`, `after`, `isSet` and `isNotSet`. Strings compare without regard to case. **A property that isn't set matches nothing but `isNotSet`.** That includes `isNot`, so a rule never takes somebody because of what isn't known about them.

A **cohort** is a named group: users listed by ID, plus anybody matching its property conditions. In a rule, `in cohort` against a cohort that doesn't exist matches nobody, and `not in cohort` matches everybody.

## Using flags in code

On the client:

```tsx
import { useFlag, useVariant, useExposure } from "@/flags";

const on = useFlag("my-feature");                   // boolean
const variant = useVariant("my-experiment");        // string | null, not counted as seen
const { value, ready } = useExposure("my-experiment", isShowingTheThing);  // counted as seen
```

`FlagsProvider` (in `_app.tsx`) evaluates every flag once per page load, and again when the signed-in user changes. It remembers the last answer, so a returning visitor doesn't see the page change under them. `flags.evaluate` returns only the flags that are **on** for the caller, with their values: nothing about rules, other flags or other people.

For experiments, call `useExposure` (or `api.flags.expose`) where the change actually shows. Only exposed users are counted, and only what they do *after* their first exposure counts towards the goal. A flag that's evaluated but never exposed is never measured.

On the server, use `evaluateFlags(subject)` or `exposeFlag(key, subject)` from `@/flags.js`. Definitions are cached in memory for 10 seconds, so a change made on one replica reaches the others within that time.

## Experiments

Give a flag at least two variants (the first is the control) and a goal, save it, then press **Start experiment**. Goals come from data Lapse already has:

| Goal | Counted when, after first exposure, the user… |
| --- | --- |
| `recording-started` | creates a Lookout draft |
| `desktop-recording-started` | creates one with the desktop app, or picks Desktop in the browser picker |
| `timelapse-published` | publishes a Lookout draft |
| `desktop-timelapse-published` | publishes a desktop recording |

The results show, per variant:

- exposures;
- the goal's conversion rate, with a 95% Wilson interval;
- lift over the control;
- a two-sided p-value (pooled two-proportion z-test);
- the chance to beat the control (Beta(1, 1) posteriors, normal approximation).

The other goals appear alongside as secondary metrics. Wait until the intervals stop moving, and don't stop an experiment the moment it first crosses p < 0.05.

**End** stops recording exposures and lets the rules decide again. To ship the winner, set a rule to give it to everyone, or remove the variants. **Restart** forgets every exposure and reshuffles, so the experiment starts again from scratch.

## The canary build

Some changes are too broad to flag line by line, like a restyle that touches every page. For those, a second build of the website can be deployed on its own and served from the same domain to the browsers the `canary` flag picks:

1. `FlagsProvider` sets the `lapse_ch=c` cookie (7 days, refreshed on every visit) while `canary` is on for the browser, and clears it when it isn't.
2. The main build's `next.config.ts` rewrites every request carrying that cookie to `CANARY_ORIGIN`. The exception is `/_next/static`, which a page loaded before the switch may still ask for.
3. The canary build sets `LAPSE_CANARY_BUILD=1`. Its assets then live under `/_c`, which is always routed to it.

The switch takes effect on the next full page load. Swapping builds under a running page would break it.

To set one up:

1. Deploy the branch as a second Vercel project from `apps/client`, with the same environment as production plus `LAPSE_CANARY_BUILD=1`. Its own URL must be reachable from the main deployment, so turn Vercel Deployment Protection off for it, or the rewrites get a login page.
2. Set `CANARY_ORIGIN` on the production project to that URL (e.g. `https://lapse-canary.vercel.app`) and redeploy. Rewrites are fixed at build time.
3. Make sure the canary branch includes `apps/client/src/flags.tsx`, by merging `main` into it, so that switching the flag off also clears the cookie there.
4. Create the `canary` flag in the admin panel.

There are three ways to turn it off, from fastest to bluntest:

- switch the flag off: each browser drops back to the main build on its next page load;
- let the cookie expire: it takes at most 7 days for a browser that never comes back;
- unset `CANARY_ORIGIN` and redeploy the main project: everybody is back within one deploy.

## Privacy

Erasing a user (`apps/server/src/privacy.ts`) also deletes their pins and exposures, removes them from cohorts, and scrubs their ID from the flag change history (`forgetUsersInFlags`).
