import { createHash, randomBytes, randomInt } from "node:crypto";
import OAuth2Server from "@node-oauth/oauth2-server";
import type { LapseOAuthScope } from "@hackclub/lapse-api";
import { sleep } from "@hackclub/lapse-shared";
import z from "zod";

import { Err } from "@/common.js";
import { database, redis } from "@/db.js";
import { env } from "@/env.js";
import { logError, logInfo, logWarning } from "@/logging.js";
import { generateServiceClientSecret, hashServiceSecret, listGrant, oauthSrv, TV_CLIENT_ID } from "@/oauth.js";
import type { UserActor } from "@/ownership.js";

/**
 * Signing in on a TV, by approving it on a phone. In OAuth's terms this is the device authorization grant (RFC 8628),
 * except that the TV gets an authorization code rather than a token: one bound to its own PKCE challenge, which it
 * exchanges at /auth/token like any other sign-in.
 *
 * A TV is in a room with other people, and stays there after its owner has left. So it signs in as an app of its own
 * that can only read: whoever ends up holding its token can't change anything, isn't an administrator whoever they
 * signed in as, and can be cut off from the website's settings, where the TV is listed as a connected service.
 *
 * Two secrets are involved. The poll token stays on the TV and is what collects the code. The user code is on the
 * screen for anyone in the room to see, and is only good for approving - which signs the approver in on that TV, and
 * tells them nothing. The danger is the reverse: somebody sending you *their* code to approve. That is why the website
 * always asks, and says what approving does.
 */
export const TV_CODE_LIFETIME_SECONDS = 10 * 60;
export const TV_POLL_INTERVAL_SECONDS = 3;

const TV_REDIRECT_URI = "com.hackclub.lapse://oauth";
const TV_SCOPES = ["user:read", "timelapse:read"] satisfies LapseOAuthScope[];

/** How long a repeated answer waits to hear how the first one went. */
const REPEAT_WAIT_MS = 10_000;

/** How many codes a user may look up in the lifetime of one, right or wrong. */
const MAX_LOOKUPS = 40;

/**
 * How many sign-ins may begin in the lifetime of one, over all TVs. Anybody can begin one, and each takes up room in
 * the Redis everybody's sessions depend on.
 */
const MAX_STARTS = 20_000;

/** No vowels, so a code never spells anything, and nothing that looks like a digit (RFC 8628 section 6.1). */
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const CODE_LENGTH = 6;

type TvSignIn = z.infer<typeof TvSignInSchema>;
const TvSignInSchema = z.object({
    state: z.string(),
    codeChallenge: z.string(),
    expiresAt: z.number(),
    status: z.enum(["pending", "approved", "denied"]),

    /** Where the TV goes once approved, authorization code included. */
    answer: z.string().optional()
});

// Keyed by a hash, like revoked tokens are: a Redis dump shouldn't let anyone collect somebody's sign-in.
const signInKey = (id: string) => `lapse:auth:tv:${id}`;
const codeKey = (code: string) => `lapse:auth:tv-code:${code}`;
const answerKey = (id: string) => `lapse:auth:tv-answer:${id}`;
const lookupsKey = (userId: string) => `lapse:auth:tv-lookups:${userId}`;
const STARTS_KEY = "lapse:auth:tv-starts";
const idOf = (pollToken: string) => createHash("sha256").update(pollToken).digest("hex");

function formatCode(code: string) {
    return `${code.slice(0, CODE_LENGTH / 2)}-${code.slice(CODE_LENGTH / 2)}`;
}

/** The code as it is stored, however it was typed. */
function normalizeCode(typed: string) {
    return typed.toUpperCase().replace(/[^A-Z]/g, "");
}

async function readSignIn(id: string): Promise<TvSignIn | null> {
    const raw = await redis().get(signInKey(id));
    if (!raw)
        return null;

    const signIn = TvSignInSchema.parse(JSON.parse(raw));
    return signIn.expiresAt > Date.now() ? signIn : null;
}

async function writeSignIn(id: string, signIn: TvSignIn) {
    await redis().set(signInKey(id), JSON.stringify(signIn), "PXAT", signIn.expiresAt);
}

/**
 * Counts one more use of `key`, and answers whether that is still within `limit`. Counting comes first, so requests
 * sent all at once can't each slip in under the limit.
 */
async function withinLimit(key: string, limit: number) {
    await redis().set(key, "0", "EX", TV_CODE_LIFETIME_SECONDS, "NX");
    const uses = await redis().incr(key);

    // The key may have expired between the two, which leaves one that never would.
    if (uses === 1)
        await redis().expire(key, TV_CODE_LIFETIME_SECONDS);

    return uses <= limit;
}

/**
 * Ensures the OAuth client TVs sign in as exists. Revoking it turns signing in on a TV off, and every TV with it, so
 * this leaves that alone.
 */
export async function ensureTvClient() {
    const data = {
        name: "Lapse for TV",
        description: "Lapse on your TV. Disconnecting it signs you out on every TV.",
        homepageUrl: env.WEB_BASE_URL,
        redirectUris: [TV_REDIRECT_URI],
        scopes: TV_SCOPES,
        trustLevel: "TRUSTED" as const,
    };

    await database().serviceClient.upsert({
        where: { clientId: TV_CLIENT_ID },
        update: data,

        // An app on a TV can't keep a secret, so nobody gets to know this one. PKCE does its job instead.
        create: { ...data, clientId: TV_CLIENT_ID, clientSecretHash: hashServiceSecret(generateServiceClientSecret()) }
    });
}

export async function startTvSignIn(request: { state: string; codeChallenge: string }) {
    const client = await database().serviceClient.findUnique({
        where: { clientId: TV_CLIENT_ID },
        select: { revokedAt: true }
    });

    if (!client || client.revokedAt)
        return new Err("NO_PERMISSION", "Signing in on a TV is turned off right now.");

    if (!await withinLimit(STARTS_KEY, MAX_STARTS)) {
        logWarning("Too many TV sign-ins were begun; refusing more for now.");
        return new Err("ERROR", "Too many TVs are signing in right now. Please try again in a few minutes.");
    }

    const pollToken = randomBytes(32).toString("base64url");
    const id = idOf(pollToken);
    const expiresAt = Date.now() + TV_CODE_LIFETIME_SECONDS * 1000;

    let code: string;
    do {
        code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    }
    while (await redis().set(codeKey(code), id, "PXAT", expiresAt, "NX") !== "OK");

    await writeSignIn(id, {
        state: request.state,
        codeChallenge: request.codeChallenge,
        expiresAt,
        status: "pending"
    });

    return { pollToken, userCode: formatCode(code) };
}

export async function pollTvSignIn(pollToken: string): Promise<{ status: TvSignIn["status"] | "expired"; redirectUri?: string }> {
    const signIn = await readSignIn(idOf(pollToken));
    if (!signIn)
        return { status: "expired" };

    // Kept rather than deleted, in case this answer gets lost on the way: the code in it only works once anyway.
    return { status: signIn.status, redirectUri: signIn.answer };
}

const NOT_WAITING = "No TV is waiting with that code. It may have expired - check the one on your TV now.";

/**
 * Finds the TV showing `typed`, answered or not. Looking counts against the user, so nobody can go looking for other people's TVs.
 */
async function findByCode(userId: string, typed: string) {
    if (!await withinLimit(lookupsKey(userId), MAX_LOOKUPS))
        return new Err("NO_PERMISSION", "Too many attempts. Please try again in a few minutes.");

    const code = normalizeCode(typed);
    const id = await redis().get(codeKey(code));
    const signIn = id && await readSignIn(id);
    if (!id || !signIn)
        return new Err("NOT_FOUND", NOT_WAITING);

    return { code, id, signIn };
}

export async function findTvSignIn(userId: string, typed: string) {
    const found = await findByCode(userId, typed);
    if (found instanceof Err)
        return found;

    if (found.signIn.status !== "pending")
        return new Err("NOT_FOUND", NOT_WAITING);

    return { code: formatCode(found.code), expiresAt: found.signIn.expiresAt };
}

/**
 * Answers for the TV showing `typed`. Giving the same answer again is fine: the website repeats a request whose
 * response got lost, and telling somebody it failed when their TV was signed in would be the wrong way to be wrong.
 */
export async function answerTvSignIn(actor: UserActor, typed: string, approve: boolean): Promise<Err | null> {
    const found = await findByCode(actor.user.id, typed);
    if (found instanceof Err)
        return found;

    const { id, signIn } = found;

    // Whoever gets to write this down gets to answer, so two answers at once can't both count.
    const mine = `${actor.user.id} ${approve ? "approved" : "denied"}`;
    if (await redis().set(answerKey(id), mine, "PXAT", signIn.expiresAt, "NX") !== "OK") {
        if (await redis().get(answerKey(id)) !== mine)
            return new Err("NOT_FOUND", "That code has already been used.");

        // The first request may still be at it. Saying it failed while it's about to work would be worse than waiting.
        const giveUpAt = Date.now() + REPEAT_WAIT_MS;
        let { status } = await readSignIn(id) ?? signIn;
        while (status === "pending" && Date.now() < giveUpAt) {
            await sleep(100);
            ({ status } = await readSignIn(id) ?? signIn);
        }

        if (status === "pending")
            return new Err("ERROR", "This is taking longer than usual, but your TV may still sign in. Check it before trying again.");

        return status === (approve ? "approved" : "denied") ? null : new Err("ERROR", FAILED);
    }

    if (!approve) {
        await writeSignIn(id, { ...signIn, status: "denied" });
        return null;
    }

    try {
        // Listed before the TV can sign in, so there is never one signed in that can't be found and disconnected.
        await listGrant(TV_CLIENT_ID, actor.user.id, TV_SCOPES);
        await writeSignIn(id, { ...signIn, status: "approved", answer: await authorizeTv(actor.user.id, signIn) });
    }
    catch (err) {
        logError("Couldn't sign a user in on a TV after they approved it.", { err });

        // The code is used up, so the TV shouldn't be left waiting on it.
        await writeSignIn(id, { ...signIn, status: "denied" });
        return new Err("ERROR", FAILED);
    }

    logInfo(`${actor.user.handle} signed in on a TV.`);
    return null;
}

const FAILED = "Something went wrong, and that code can't be used anymore. Get a new one on your TV and try again.";

/** Issues the TV an authorization code, and answers where it should go with it. */
async function authorizeTv(userId: string, signIn: TvSignIn) {
    const response = new OAuth2Server.Response();
    await oauthSrv.authorize(
        new OAuth2Server.Request({
            method: "GET",
            headers: {},
            query: {
                "response_type": "code",
                "client_id": TV_CLIENT_ID,
                "redirect_uri": TV_REDIRECT_URI,
                "scope": TV_SCOPES.join(" "),
                "state": signIn.state,
                "code_challenge": signIn.codeChallenge,
                "code_challenge_method": "S256"
            }
        }),
        response,
        {
            authenticateHandler: {
                handle: () => ({ id: userId })
            }
        }
    );

    const location = response.headers?.["location"];
    if (typeof location !== "string")
        throw new Error("The OAuth server didn't answer an approved TV with a redirect.");

    return location;
}
