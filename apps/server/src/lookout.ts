import type { RecordingClient } from "@/generated/prisma/client.js";

import { env } from "@/env.js";
import { logError, logInfo, logWarning } from "@/logging.js";

interface LookoutSessionCreated {
    token: string;
    sessionId: string;
    sessionUrl: string;
}

interface LookoutSessionDetails {
    session: {
        id: string;
        name: string;
        status: string;
        metadata: Record<string, unknown>;
        trackedSeconds: number;
        videoUrl: string | null;
        thumbnailUrl: string | null;
        trackingMode: string;
        totalActiveSeconds: number;
    };
    trackedSeconds: number;
    screenshotCount: number;
    clientInfo: string | null;
}

export interface LookoutTimings {
    status: string;
    count: number;
    first: string | null;
    last: string | null;
    clientInfo: string | null;
    timestamps: string[];
}

/**
 * A non-2xx answer from Lookout. Carries the status so callers can tell "that session doesn't exist" apart from
 * "Lookout is having a bad moment" - the two warrant very different reactions.
 */
export class LookoutApiError extends Error {
    constructor(readonly status: number, message: string, readonly body: string) {
        super(message);
        this.name = "LookoutApiError";
    }
}

/**
 * Whether an error is Lookout definitively saying the session is gone, as opposed to a timeout, outage, or bug.
 */
export function isSessionGone(err: unknown): boolean {
    return err instanceof LookoutApiError && err.status === 404;
}

/**
 * Whether an error is Lookout being down or overloaded - a 5xx, a 429, or no answer at all - which retrying later
 * fixes by itself, as opposed to a bug on either side.
 */
export function isLookoutUnavailable(err: unknown): boolean {
    if (err instanceof LookoutApiError)
        return err.status >= 500 || err.status === 429;

    // `fetch` rejects with a bare TypeError when it never got a response (DNS, refused connection, reset).
    return err instanceof TypeError && err.message === "fetch failed";
}

/** Orchard's outage page is ~10 KB of inlined fonts, which would otherwise be repeated in full in every log line. */
const MAX_LOGGED_BODY_LENGTH = 500;

async function lookoutFetch<T>(path: string, options?: RequestInit): Promise<T> {
    const url = `${env.LOOKOUT_API_BASE_URL}${path}`;
    const res = await fetch(url, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            "X-API-Key": env.LOOKOUT_API_KEY,
            ...options?.headers,
        },
    });

    if (!res.ok) {
        const body = await res.text().catch(() => "(no body)");
        const loggedBody = body.length > MAX_LOGGED_BODY_LENGTH ? `${body.slice(0, MAX_LOGGED_BODY_LENGTH)}… (${body.length} bytes)` : body;
        const msg = `Lookout API error: ${res.status} ${res.statusText} on ${path} — ${loggedBody}`;
        // Not an error log: the thrown error already reaches Sentry wherever it isn't handled, and callers that
        // expect it (a 404 for a gone session, a cosmetic call during an outage) shouldn't raise a second issue.
        logWarning(msg);
        throw new LookoutApiError(res.status, msg, body);
    }

    return res.json() as Promise<T>;
}

export async function createSession(
    name?: string,
    metadata?: Record<string, unknown>,
    options?: { clips?: boolean; redirectUrl?: string; panelUrl?: string }
): Promise<LookoutSessionCreated> {
    const body = {
        name,
        metadata,
        clips: options?.clips,
        redirectUrl: options?.redirectUrl,
        panelUrl: options?.panelUrl,
    };

    const result = await createSessionWithFallback(body);

    logInfo(`Created Lookout session ${result.sessionId}`);
    return result;
}

type CreateSessionBody = {
    name: string | undefined;
    metadata: Record<string, unknown> | undefined;
    clips: boolean | undefined;
    redirectUrl: string | undefined;
    panelUrl: string | undefined;
};

/**
 * Creates the session, dropping `panelUrl` and retrying if Lookout rejects it.
 *
 * Not actually needed against Lookout as it stands: its create endpoint declares
 * `additionalProperties: false`, and Fastify's Ajv defaults to *removing* unknown properties rather
 * than erroring - so a Lookout that predates panels silently ignores `panelUrl` and creates the
 * session anyway (verified against a real pre-panel-shaped request, which returns 201). Deploying
 * this side first is therefore already safe.
 *
 * Kept because that graceful behaviour is a default we do not control, one config change away from
 * becoming a 400 that would take recording down for everyone until the other side deployed. Losing
 * the in-app panel for that window is a fair price; losing recording is not.
 */
async function createSessionWithFallback(body: CreateSessionBody): Promise<LookoutSessionCreated> {
    try {
        return await postCreateSession(body);
    }
    catch (err) {
        if (!body.panelUrl || !isBadRequest(err))
            throw err;

        logWarning("Lookout rejected panelUrl on session creation; retrying without it. The server is probably older than this build.");
        return await postCreateSession({ ...body, panelUrl: undefined });
    }
}

function isBadRequest(err: unknown): boolean {
    return err instanceof Error && /Lookout API error: 400\b/.test(err.message);
}

async function postCreateSession(body: CreateSessionBody): Promise<LookoutSessionCreated> {
    return await lookoutFetch<LookoutSessionCreated>("/api/internal/sessions", {
        method: "POST",
        // `clips` (not `clip`/`clipsEnabled`) is the field that flips `clipsEnabled` on
        // the session, unlocking the cut/edit flow.
        //
        // `redirectUrl` is Lookout's redirect hook: the recording client sends the user there once the
        // timelapse finishes compiling (the desktop app opens it in their default browser). It's immutable
        // after creation, and Lookout only accepts http(s).
        //
        // `panelUrl` is our publish flow rendered *inside* the desktop app, in place of that redirect.
        // Also immutable, https only, and it must be unguessable: a third-party iframe receives none of
        // our cookies, so the URL is the only credential the panel has. Lookout opens it as soon as the
        // recording is saved, so it loads while the session is still compiling.
        body: JSON.stringify(body),
    });
}

/**
 * Tells Lookout we have what the panel was asking for, so it stops offering it.
 *
 * Needed because the user can answer the panel in the desktop app's sheet *or* here on the website,
 * and Lookout can see inside neither. Without this the desktop app keeps showing a "Lapse needs a few
 * details" card for a timelapse that is already published. Idempotent on Lookout's side, and a no-op
 * for sessions with no panel, so it is safe to call unconditionally whenever we publish.
 */
export async function markPanelResolved(sessionId: string): Promise<void> {
    await lookoutFetch<{ panelResolved: boolean }>(`/api/internal/sessions/${sessionId}/panel-resolved`, {
        method: "POST",
        // `{}` rather than nothing: `lookoutFetch` always sends a JSON content type, and Fastify
        // rejects that with an empty body before the route is ever reached. Without this the call
        // 400s every single time - which is silent here, because a failed resolve is only logged,
        // and shows up much later as the desktop app still asking for details already given.
        body: "{}",
    });
}

/**
 * Points the desktop app's "Open in Lapse" action at a published timelapse.
 *
 * Mutable on Lookout, unlike the other two URLs, which is the whole point: the page being linked to
 * does not exist until the user publishes.
 */
export async function setViewUrl(sessionId: string, viewUrl: string | null): Promise<void> {
    await lookoutFetch<{ viewUrl: string | null }>(`/api/internal/sessions/${sessionId}/view-url`, {
        method: "POST",
        body: JSON.stringify({ viewUrl }),
    });
}

/**
 * Whether a Lookout session name is just Lookout's placeholder rather than something the user typed.
 *
 * Lookout names a session `untitled-YYYY-MM-DD` when nobody supplies one, and we never supply one at
 * creation - so a name in that shape carries no intent and must not be offered back as a suggestion.
 */
export function isPlaceholderSessionName(name: string): boolean {
    return /^untitled-\d{4}-\d{2}-\d{2}$/.test(name.trim());
}

/**
 * Asks Lookout to delete a session. Lookout hides it immediately and destroys its captures and video an hour later;
 * until then it can be restored with `POST /api/internal/sessions/:id/restore`. Idempotent, and repeating it does not
 * push the deadline out.
 */
export async function deleteSession(sessionId: string): Promise<void> {
    await lookoutFetch<{ sessionId: string; deleteAfter: string }>(`/api/internal/sessions/${sessionId}`, {
        method: "DELETE",
        body: "{}",
    });
}

/**
 * Cancels a deletion requested with `deleteSession`. Only possible within the grace period - past it, Lookout answers
 * with a 410.
 */
export async function restoreSession(sessionId: string): Promise<void> {
    await lookoutFetch<{ restored: boolean }>(`/api/internal/sessions/${sessionId}/restore`, {
        method: "POST",
        body: "{}",
    });
}

export async function getSession(sessionId: string): Promise<LookoutSessionDetails> {
    return lookoutFetch<LookoutSessionDetails>(`/api/internal/sessions/${sessionId}`);
}

/**
 * Lookout's batch endpoint takes at most this many sessions per request.
 */
const SESSION_BATCH_LIMIT = 100;

export type LookoutSessionBatch = {
    sessions: Map<string, LookoutSessionDetails>;
    /** Sessions Lookout doesn't have (or that belong to another program) - the batch's version of a 404. */
    missing: Set<string>;
};

/**
 * `getSession` for many sessions at once. Listings used to send one `getSession` per draft at the same moment,
 * and a user with a few dozen drafts queued every one of them on Lookout's database for seconds.
 */
export async function getSessions(sessionIds: string[]): Promise<LookoutSessionBatch> {
    const unique = [...new Set(sessionIds)];
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += SESSION_BATCH_LIMIT)
        chunks.push(unique.slice(i, i + SESSION_BATCH_LIMIT));

    const answers = await Promise.all(chunks.map(chunk =>
        lookoutFetch<{ sessions: LookoutSessionDetails[]; missing: string[] }>("/api/internal/sessions/batch", {
            method: "POST",
            body: JSON.stringify({ sessionIds: chunk }),
        })
    ));

    return {
        sessions: new Map(answers.flatMap(x => x.sessions).map(x => [x.session.id, x])),
        missing: new Set(answers.flatMap(x => x.missing)),
    };
}

/**
 * Whether a session was recorded through the Lookout desktop app, rather than in a browser through our own recorder.
 *
 * `clientInfo` is Lookout's User-Agent-like telemetry string, recorded on the session's *first* upload - so it's
 * `null` for a session that never uploaded anything. The format is a convention rather than something Lookout
 * enforces (see `formatClientInfo` in `@lookout/shared`), which is why this is a lenient prefix match: anything we
 * can't confidently read as the desktop app counts as not-desktop, leaving Lapse's own behaviour as the default.
 */
export function isDesktopClient(clientInfo: string | null): boolean {
    return /^Lookout Desktop\b/i.test(clientInfo ?? "");
}

export function recordingClientOf(clientInfo: string | null): RecordingClient {
    if (clientInfo === null)
        return "UNKNOWN";

    return isDesktopClient(clientInfo) ? "DESKTOP" : "BROWSER";
}

/**
 * A URL that saves a published Lookout video as `<name>.mp4` rather than playing it, or `null` when `videoUrl` isn't
 * one of Lookout's public media URLs (legacy timelapses, which live in our own bucket). Lookout sanitizes the name.
 */
export function downloadUrlOf(videoUrl: string, name: string): string | null {
    let url: URL;
    try {
        url = new URL(videoUrl);
    }
    catch {
        return null;
    }

    const match = /^(.*\/api\/media\/[^/]+\/)video\.mp4$/.exec(url.pathname);
    if (!match)
        return null;

    url.pathname = `${match[1]}download.mp4`;
    url.search = new URLSearchParams({ name }).toString();
    return url.toString();
}

export async function getTimings(token: string): Promise<LookoutTimings> {
    const url = `${env.LOOKOUT_API_BASE_URL}/api/sessions/${token}/timings`;
    const res = await fetch(url);

    if (!res.ok) {
        const body = await res.text().catch(() => "(no body)");
        const msg = `Lookout timings error: ${res.status} on /api/sessions/:token/timings — ${body}`;
        logError(msg);
        throw new Error(msg);
    }

    return res.json() as Promise<LookoutTimings>;
}
