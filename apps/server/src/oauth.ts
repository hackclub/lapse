import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import OAuth2Server from "@node-oauth/oauth2-server";
import { assert } from "@hackclub/lapse-shared";
import z from "zod";
import jwt from "jsonwebtoken";


import { database, redis } from "@/db.js";
import { env } from "@/env.js";
import { logInfo, logWarning } from "@/logging.js";
import type { FastifyRequest } from "fastify";
import { getAllOAuthScopes, getAllProgramKeyScopes, type LapseOAuthScope } from "@hackclub/lapse-api";
import type { ExternalActor, AuthenticatedProgramKey, UserActor } from "@/ownership.js";
import { sessionCookieOf, setSessionCookie } from "@/session.js";
import type * as safe from "@/secrets.js";

export function hashServiceSecret(secret: string): string {
    const salt = randomBytes(16).toString("hex");
    const hashed = scryptSync(secret, salt, 64).toString("hex");
    return `${salt}:${hashed}`;
}

export function generateServiceClientId() {
    return `svc_${randomBytes(12).toString("hex")}`;
}

export function generateServiceClientSecret() {
    return `scs_${randomBytes(24).toString("hex")}`;
}

/** The OAuth client TVs sign in as. See `tvSignIn.ts`. */
export const TV_CLIENT_ID = "svc_lapse_tv";

const PROGRAM_KEY_PREFIX = "pk_lapse_";
const ACCESS_TOKEN_LIFETIME_SECONDS = 60 * 60 * 24 * 30; // 30d

export function generateProgramKey() {
    return `${PROGRAM_KEY_PREFIX}${randomBytes(32).toString("hex")}`;
}

/**
 * Extracts the key prefix (first 8 hex chars after `pk_lapse_`) from a raw program key.
 */
export function extractProgramKeyPrefix(rawKey: string): string {
    return rawKey.substring(PROGRAM_KEY_PREFIX.length, PROGRAM_KEY_PREFIX.length + 8);
}

/**
 * Verifies a raw secret against a stored scrypt hash in `salt:hash` format.
 */
export function verifySecretHash(secret: string, storedHash: string): boolean {
    const [salt, hash] = storedHash.split(":");
    if (!salt || !hash) return false;

    const computed = scryptSync(secret, salt, 64);
    const stored = Buffer.from(hash, "hex");
    if (computed.length !== stored.length) return false;

    return timingSafeEqual(computed, stored);
}

export async function createServiceClient(params: {
    name: string
    description: string
    homepageUrl: string
    iconUrl: string
    redirectUris: string[]
    scopes: string[]
    createdByUserId: string
}) {
    const clientId = generateServiceClientId();
    const clientSecret = generateServiceClientSecret();

    const client = await database().serviceClient.create({
        include: { createdByUser: true },
        data: {
            name: params.name,
            description: params.description,
            homepageUrl: params.homepageUrl,
            iconUrl: params.iconUrl,
            redirectUris: params.redirectUris,
            scopes: params.scopes,
            clientId,
            clientSecretHash: hashServiceSecret(clientSecret),
            createdByUserId: params.createdByUserId
        }
    });

    return { client, clientSecret };
}

export async function rotateServiceClientSecret(serviceClientId: string) {
    const clientSecret = generateServiceClientSecret();

    const client = await database().serviceClient.update({
        where: { id: serviceClientId },
        data: {
            clientSecretHash: hashServiceSecret(clientSecret)
        }
    });

    return { client, clientSecret };
}

export function normalizeRedirectUris(raw: string[]) {
    return raw
        .map(uri => uri.trim())
        .filter(Boolean);
}

export function normalizeScopes(raw: string[]) {
    return raw
        .map(scope => scope.trim())
        .filter(Boolean);
}

function decodeAccessToken(accessToken: string): AccessTokenJwt | Error {
    try {
        return AccessTokenJwtSchema.parse(
            jwt.verify(accessToken, env.JWT_SECRET_ACCESS_TOKENS)
        );
    }
    catch (err) {
        logWarning("Access token is either expired, forged, or has an incorrect schema.", { err });
        return err as Error;
    }
}

/**
 * Access tokens are stateless JWTs, so revoking one means remembering it until it would have expired on its own.
 * We key the denylist by a hash rather than the token itself - a Redis dump shouldn't hand out live credentials.
 */
function revokedAccessTokenKey(accessToken: string) {
    return `lapse:auth:revoked:${createHash("sha256").update(accessToken).digest("hex")}`;
}

/**
 * Revokes a single access token, making every subsequent request authenticated with it fail. Tokens that are
 * already invalid (expired, forged, or not JWTs at all) are ignored, as there is nothing left to revoke.
 * @returns `true` if the token was valid and has now been revoked.
 */
export async function revokeAccessToken(accessToken: string): Promise<boolean> {
    const token = decodeAccessToken(accessToken);
    if (token instanceof Error)
        return false;

    const ttlSeconds = token.exp - Math.floor(Date.now() / 1000);
    if (ttlSeconds <= 0)
        return false;

    await redis().set(revokedAccessTokenKey(accessToken), token.sub, "EX", ttlSeconds);
    return true;
}

async function isAccessTokenRevoked(accessToken: string) {
    return (await redis().exists(revokedAccessTokenKey(accessToken))) === 1;
}

function revokedGrantKey(clientId: string, userId: string) {
    return `lapse:auth:revoked-grant:${clientId}:${userId}`;
}

/**
 * Cuts off every token `clientId` holds for `userId` that was issued up to now. Kept apart from the grant row, which
 * reconnecting the app clears - that must not bring the old tokens back. Lasts as long as the longest-lived token.
 */
export async function revokeGrantTokens(clientId: string, userId: string) {
    await redis().set(revokedGrantKey(clientId, userId), Date.now().toString(), "EX", ACCESS_TOKEN_LIFETIME_SECONDS);
}

function revokedClientKey(clientId: string) {
    return `lapse:auth:revoked-client:${clientId}`;
}

/**
 * Cuts off every token `clientId` holds for anybody that was issued up to now. A revoked client's tokens don't work
 * anyway; this is so that they still don't if the client is ever turned back on.
 */
export async function revokeClientTokens(clientId: string) {
    await redis().set(revokedClientKey(clientId), Date.now().toString(), "EX", ACCESS_TOKEN_LIFETIME_SECONDS);
}

/** Up to when the tokens `clientId` was issued for `userId` are cut off, be it by the user or for everybody. */
async function grantRevokedAt(clientId: string, userId: string): Promise<number | null> {
    const cutoffs = await Promise.all([
        redis().get(revokedGrantKey(clientId, userId)),
        redis().get(revokedClientKey(clientId))
    ]);

    const times = cutoffs.filter(x => x !== null).map(Number);
    return times.length > 0 ? Math.max(...times) : null;
}

/**
 * Defines the fields of an authorization code stored on Redis.
 */
type AuthorizationCodePayload = z.infer<typeof AuthorizationCodePayloadSchema>;
const AuthorizationCodePayloadSchema = z.object({
    /**
     * The user ID the authorization code was issued for.
     */
    sub: z.string(),

    /**
     * The client ID the authorization code was issued for.
     */
    cid: z.string(),

    /**
     * The scopes to grant to the authentication token that will result from this authorization code.
     */
    scp: z.array(z.string()).optional(),

    /**
     * The redirect URI for the code.
     */
    uri: z.string(),

    /**
     * Code challenge value.
     */
    ccv: z.string().optional(),

    /**
     * Code challenge method.
     */
    ccm: z.string().optional(),

    /**
     * The expiration date of the authorization code, specified in milliseconds from the Unix epoch.
     */
    exp: z.number(),

    /**
     * When the authorization code was issued, specified in milliseconds from the Unix epoch.
     */
    iat: z.number().optional()
});

/**
 * Defines the fields of an access token stored as a JWT.
 */
type AccessTokenPayload = z.infer<typeof AccessTokenPayloadSchema>;
const AccessTokenPayloadSchema = z.object({
    /**
     * The ID of the user the access token was issued for.
     */
    sub: z.string(),

    /**
     * The scopes the caller is entitled to.
     */
    scp: z.array(z.string()),

    /**
     * The client ID this access token was generated for.
     */
    cid: z.string()
});

/**
 * Extends `AccessTokenPayload` with fields automatically generated by `jsonwebtoken`.
 */
type AccessTokenJwt = z.infer<typeof AccessTokenJwtSchema>;
const AccessTokenJwtSchema = AccessTokenPayloadSchema.extend({
    /**
     * The expiration date of the authorization code, specified in seconds from the Unix epoch. 
     */
    exp: z.number(),

    /**
     * When the token was issued, in seconds from the Unix epoch.
     */
    iat: z.number().optional(),

    /**
     * When the user actually signed in, in seconds from the Unix epoch, if that was before the token was issued -
     * which is the case for a session cookie that took over from an older token (see `adoptSession`).
     */
    aut: z.number().optional()
})

/**
 * Ensures the canonical OAuth client exists.
 */
export async function ensureCanonicalClient() {
    const clientId = env.CANONICAL_OAUTH_CLIENT_ID;
    const redirectUris = env.CANONICAL_OAUTH_CLIENT_REDIRECT_URIS
        .split(",")
        .map(u => u.trim())
        .filter(Boolean);

    const data = {
        name: env.CANONICAL_OAUTH_CLIENT_NAME,
        description: env.CANONICAL_OAUTH_CLIENT_DESCRIPTION,
        homepageUrl: env.CANONICAL_OAUTH_CLIENT_HOMEPAGE_URL,
        redirectUris,
        scopes: ["elevated"],
        trustLevel: "TRUSTED" as const,
    };

    const existing = await database().serviceClient.findUnique({
        where: { clientId }
    });

    if (existing) {
        await database().serviceClient.update({
            where: { clientId },
            data
        });

        logInfo(`Updated canonical OAuth client (${clientId}).`);
    }
    else {
        const clientSecret = generateServiceClientSecret();
        const clientSecretHash = hashServiceSecret(clientSecret);

        await database().serviceClient.create({
            data: {
                ...data,
                clientId,
                clientSecretHash,
            }
        });

        logInfo(`Created canonical OAuth client (${clientId}).`);
        logInfo(`Client secret: ${clientSecret}`);
        logInfo(`Save this secret - it will not be shown again!`);
    }
}

/**
 * Lists `clientId` among the apps connected to `userId`'s account, which is where the user can disconnect it.
 */
export async function listGrant(clientId: string, userId: string, scopes: string[]) {
    const client = await database().serviceClient.findFirst({ where: { clientId }, select: { id: true } });
    if (!client)
        return null;

    const now = new Date();
    await database().serviceGrant.upsert({
        where: { serviceClientId_userId: { serviceClientId: client.id, userId } },
        create: { serviceClientId: client.id, userId, scopes, lastUsedAt: now },
        update: { scopes, revokedAt: null, lastUsedAt: now }
    });

    return client;
}

/**
 * Remembers that the user connected a third-party app, which is what lists it under their connected apps and lets
 * them disconnect it again. Connecting again after disconnecting clears the revocation; tokens from before it stay
 * dead (see `checkAccessToken`). Never fails the sign-in: the token is good either way.
 */
async function recordGrant(clientId: string, userId: string, scopes: string[]) {
    try {
        const client = await listGrant(clientId, userId, scopes);
        if (!client)
            return;

        await database().serviceTokenAudit.create({
            data: { serviceClientId: client.id, userId, scope: scopes.join(" ") }
        });
    }
    catch (err) {
        logWarning(`Couldn't record the grant of client ${clientId} for user ${userId}.`, { err });
    }
}

// reference: https://github.com/14gasher/oauth-example/blob/master/auth/oauth/model.js

class LapseAuthorizationCodeModel implements OAuth2Server.AuthorizationCodeModel {
    private async clientById(clientId: string) {
        const client = await database().serviceClient.findFirst({
            where: { clientId },
            include: { grants: true }
        });

        return client && !client.revokedAt ? this.dtoDbClient(client) : null;
    }

    private dtoDbClient(client: safe.ServiceClient): OAuth2Server.Client {
        return {
            id: client.clientId,
            redirectUris: client.redirectUris,
            grants: ["authorization_code", "refresh_token"]
        };
    }

    async getClient(clientId: string, clientSecret: string | null): Promise<OAuth2Server.Client | OAuth2Server.Falsey> {
        const client = await database().serviceClient.findFirst({
            include: { grants: true },
            omit: { clientSecretHash: false },
            where: {
                clientId
            }
        });

        if (!client) {
            logWarning(`Attempted to find a non-existent client ${clientId}.`);
            return null;
        }

        if (client.revokedAt) {
            logWarning(`Attempted to use revoked client ${clientId}.`);
            return null;
        }

        // Only verify the secret if one was provided (during token endpoint)
        if (clientSecret) {
            if (!verifySecretHash(clientSecret, client.clientSecretHash)) {
                logWarning(`Client secret mismatch for client ${clientId}.`);
                return null;
            }
        }

        return this.dtoDbClient(client);
    }

    async saveAuthorizationCode(
        code: Pick<OAuth2Server.AuthorizationCode, "authorizationCode" | "expiresAt" | "redirectUri" | "scope" | "codeChallenge" | "codeChallengeMethod">,
        client: OAuth2Server.Client,
        user: OAuth2Server.User
    ): Promise<OAuth2Server.AuthorizationCode | OAuth2Server.Falsey> {
        await redis().set(
            `lapse:auth:authcode:${code.authorizationCode}`,
            JSON.stringify(
                {
                    cid: client.id,
                    sub: user["id"],
                    scp: code.scope,
                    uri: code.redirectUri,
                    ccv: code.codeChallenge,
                    ccm: code.codeChallengeMethod,
                    exp: code.expiresAt.getTime(),
                    iat: Date.now()
                } satisfies AuthorizationCodePayload
            ),
            "PXAT", code.expiresAt.getTime() // PXAT = expires at, milliseconds, unix time
        );

        return {
            client,
            user,
            authorizationCode: code.authorizationCode,
            expiresAt: code.expiresAt,
            redirectUri: code.redirectUri,
            codeChallenge: code.codeChallenge,
            codeChallengeMethod: code.codeChallengeMethod,
            scope: code.scope
        };
    }

    async getAuthorizationCode(authorizationCode: string): Promise<OAuth2Server.AuthorizationCode | OAuth2Server.Falsey> {
        const raw = await redis().get(`lapse:auth:authcode:${authorizationCode}`);
        if (!raw) {
            logWarning("Could not get an OAuth authorization code - it is either expired or doesn't exist.");
            return null;
        }

        let payload: AuthorizationCodePayload;

        try {
            payload = AuthorizationCodePayloadSchema.parse(JSON.parse(raw));
        }
        catch (err) {
            logWarning("An OAuth authorization code stored in Redis is malformed!", { err });
            return null;
        }

        // Disconnecting an app has to stop the codes it hasn't exchanged yet too, not just the tokens it holds.
        if (payload.cid !== env.CANONICAL_OAUTH_CLIENT_ID && payload.iat !== undefined) {
            const revokedAt = await grantRevokedAt(payload.cid, payload.sub);
            if (revokedAt !== null && payload.iat <= revokedAt) {
                logWarning(`User ${payload.sub} disconnected client ${payload.cid} before it exchanged its authorization code.`);
                return null;
            }
        }

        const client = await this.clientById(payload.cid);
        if (!client) {
            logWarning(`The client ${payload.cid} that issued an authorization code either doesn't exist or has been revoked.`, { payload });
            return null;
        }

        return {
            authorizationCode,
            client,
            expiresAt: new Date(payload.exp),
            redirectUri: payload.uri,
            codeChallenge: payload.ccv,
            codeChallengeMethod: payload.ccm,
            scope: payload.scp,
            user: {
                id: payload.sub
            }
        };
    }

    async revokeAuthorizationCode(code: OAuth2Server.AuthorizationCode): Promise<boolean> {
        return (await redis().del(`lapse:auth:authcode:${code.authorizationCode}`)) == 1;
    }

    // We take control of access token generation, as those are JWTs in our case. This allows us to skip hitting the database every single time we want to check user authorization - but, as we store the
    // issued-at date for each JWT, we can store a `tokensValidFrom` on our `User` model (which we fetch anyways for each authenticated request) for immidiate revocation of all tokens in case a
    // user gets compromised.
    async generateAccessToken(client: OAuth2Server.Client, user: OAuth2Server.User, scope: string[]): Promise<string> {
        assert("id" in user && typeof user["id"] === "string", "'user' object provided to generateAccessToken was invalid");

        return jwt.sign(
            {
                sub: user["id"],
                cid: client.id,
                scp: scope
            } satisfies AccessTokenPayload,
            env.JWT_SECRET_ACCESS_TOKENS,
            { expiresIn: "30d" } // TODO: We currently don't do refresh tokens. We should probably do that.
        );
    }

    async saveToken(token: OAuth2Server.Token, client: OAuth2Server.Client, user: OAuth2Server.User): Promise<OAuth2Server.Token | OAuth2Server.Falsey> {
        // Our tokens are JWTs, so there's no need to save them. We still do a sanity check on them - just in case!
        const saved = await this.getAccessToken(token.accessToken);
        if (saved && client.id !== env.CANONICAL_OAUTH_CLIENT_ID)
            await recordGrant(client.id, String(user["id"]), saved.scope ?? []);

        return saved;
    }

    async getAccessToken(accessToken: string): Promise<OAuth2Server.Token | OAuth2Server.Falsey> {
        let token: AccessTokenJwt | string;

        try {
            token = AccessTokenJwtSchema.parse(
                jwt.verify(accessToken, env.JWT_SECRET_ACCESS_TOKENS)
            );
        }
        catch (err) {
            logWarning("Access token is either expired, forged, or has an incorrect schema.", { err });
            return null;
        }

        if (await isAccessTokenRevoked(accessToken))
            return null;

        const client = await this.clientById(token.cid);
        if (!client) {
            logWarning(`The client ${token.cid} that issued access token for user ${token.sub} either doesn't exist or has been revoked.`, { token });
            return null;
        }

        return {
            accessToken,
            accessTokenExpiresAt: new Date(token.exp * 1000),
            client,
            scope: token.scp,
            user: {
                id: token.sub
            }
        };
    }
}

export const oauthModel = new LapseAuthorizationCodeModel();

export const oauthSrv = new OAuth2Server({
    model: oauthModel,
    accessTokenLifetime: ACCESS_TOKEN_LIFETIME_SECONDS,
});

type AccessTokenCheck =
    | { status: "valid"; actor: UserActor; token: AccessTokenJwt }
    /** Expired, forged, revoked, or for a user or client that no longer exists. */
    | { status: "invalid" }
    /** We couldn't tell, because the database or Redis didn't answer. */
    | { status: "unknown" };

/**
 * Checks an access token, whichever way it reached us - `Authorization: Bearer`, or the website's session cookie.
 */
export async function checkAccessToken(accessToken: string): Promise<AccessTokenCheck> {
    const token = decodeAccessToken(accessToken);
    if (token instanceof Error)
        return { status: "invalid" };

    try {
        // These run on every authenticated request, so they run side by side.
        const [revoked, user, client] = await Promise.all([
            isAccessTokenRevoked(accessToken),
            database().user.findFirst({ where: { id: token.sub } }),
            database().serviceClient.findFirst({ where: { clientId: token.cid }, select: { revokedAt: true } })
        ]);

        if (revoked || !user)
            return { status: "invalid" };

        // Revoking an app has to cut off the tokens it already holds, not just stop it getting new ones.
        if (!client || client.revokedAt) {
            logWarning(`Access token for user ${token.sub} was issued to client ${token.cid}, which no longer exists or has been revoked.`);
            return { status: "invalid" };
        }

        // Tokens have always been valid for 30 days, which dates the rare one that doesn't say when it was issued.
        const issuedAt = token.iat ?? token.exp - ACCESS_TOKEN_LIFETIME_SECONDS;

        // Likewise for a user disconnecting one app from their account. Only tokens from before then are cut off - the
        // user connecting it again afterwards is a fresh start.
        if (token.cid !== env.CANONICAL_OAUTH_CLIENT_ID) {
            const revokedAt = await grantRevokedAt(token.cid, token.sub);
            if (revokedAt !== null && issuedAt * 1000 <= revokedAt)
                return { status: "invalid" };
        }

        const allScopes = new Set(getAllOAuthScopes());
        if (!token.scp.every(x => allScopes.has(x as LapseOAuthScope))) {
            logWarning(`Unknown scopes present in access token; denying auth! All scopes: ${token.scp.join(", ")}`);
            return { status: "invalid" };
        }

        if (token.scp.includes("elevated") && token.cid !== env.CANONICAL_OAUTH_CLIENT_ID) {
            logWarning(`Access token for client ${token.cid} carries the elevated scope; denying auth!`, { token });
            return { status: "invalid" };
        }

        const authenticatedAt = token.aut ?? issuedAt;

        return {
            status: "valid",
            token,
            actor: { kind: "USER", user, scopes: token.scp as LapseOAuthScope[], authenticatedAt: new Date(authenticatedAt * 1000) }
        };
    }
    catch (error) {
        logWarning(`Could not fetch user ${token.sub} (authenticated via client ${token.cid})!`, { error });
        return { status: "unknown" };
    }
}

/**
 * Issues the token for a website session that takes over from `token`, an access token the website used to keep in
 * `localStorage`. It is for the same user and client, expires when `token` would have, and remembers when the user
 * really signed in - moving a session into a cookie isn't signing in again.
 */
export function issueSessionTokenFrom(token: AccessTokenJwt, authenticatedAt: Date): { accessToken: string; expiresAt: Date } {
    const accessToken = jwt.sign(
        {
            sub: token.sub,
            cid: token.cid,
            scp: token.scp,
            aut: Math.floor(authenticatedAt.getTime() / 1000),
            exp: token.exp
        } satisfies AccessTokenPayload & { aut: number; exp: number },
        env.JWT_SECRET_ACCESS_TOKENS
    );

    return { accessToken, expiresAt: new Date(token.exp * 1000) };
}

/**
 * Sends the session cookie again, unchanged and due to expire when it always was. See `user.myself`.
 */
export function renewSessionCookie(resHeaders: Headers | undefined, sessionToken: string) {
    const token = decodeAccessToken(sessionToken);
    if (token instanceof Error || !resHeaders)
        return;

    setSessionCookie(resHeaders, sessionToken, new Date(token.exp * 1000));
}

function bearerTokenOf(req: FastifyRequest): string | null {
    const authorization = req.headers.authorization;
    return authorization?.startsWith("Bearer ") ? authorization.substring("Bearer ".length) : null;
}

export async function getAuthenticatedUser(req: FastifyRequest): Promise<ExternalActor | null> {
    const bearerToken = bearerTokenOf(req);

    if (bearerToken?.startsWith(PROGRAM_KEY_PREFIX)) {
        const programKey = await authenticateProgramKey(bearerToken);
        if (!programKey)
            return null;
        
        return { kind: "PROGRAM", programKey };
    }

    // The website's session cookie comes first. A tab that was open before the session moved into the cookie may
    // still send the token it had, which has been revoked since - that tab is signed in all the same.
    const sessionToken = sessionCookieOf(req);
    if (sessionToken) {
        const session = await checkAccessToken(sessionToken);
        if (session.status === "valid" && session.token.cid === env.CANONICAL_OAUTH_CLIENT_ID)
            return session.actor;
    }

    if (!bearerToken)
        return null;

    const bearer = await checkAccessToken(bearerToken);
    return bearer.status === "valid" ? bearer.actor : null;
}

async function authenticateProgramKey(bearerToken: string): Promise<AuthenticatedProgramKey | null> {
    const prefix = extractProgramKeyPrefix(bearerToken);

    const candidates = await database().programKey.findMany({
        where: {
            keyPrefix: prefix,
            revokedAt: null,
            expiresAt: { gt: new Date() }
        },
        omit: { keyHash: false }
    });

    for (const candidate of candidates) {
        if (verifySecretHash(bearerToken, candidate.keyHash)) {
            // Update lastUsedAt (fire-and-forget)
            database().programKey.update({
                where: { id: candidate.id },
                data: { lastUsedAt: new Date() }
            }).catch(() => {});

            return {
                id: candidate.id,
                name: candidate.name,
                // Anything else a key was once given - `elevated` in particular, which is for the Lapse website's
                // own sessions - means nothing on a program key.
                scopes: getAllProgramKeyScopes().filter(scope => candidate.scopes.includes(scope))
            };
        }
    }

    logWarning(`Program key with prefix ${prefix} failed verification.`);
    return null;
}
