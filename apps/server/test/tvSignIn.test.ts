import "./support/env.js";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { AnyProcedure } from "@orpc/server";

import { router } from "@/appRouter.js";
import { isAdmin } from "@/ownership.js";
import { checkAccessToken, revokeGrantTokens, TV_CLIENT_ID } from "@/oauth.js";

import { INPUTS } from "./support/inputs.js";
import { fakeRedis, OTHER_ID, OWNER_ID, request, ROOT_ID, userActor } from "./support/world.js";

const APP_REDIRECT = "com.hackclub.lapse://oauth";
const VERIFIER = "a-verifier-that-is-long-enough-to-be-allowed-by-pkce";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const START = { state: "the-tv", codeChallenge: CHALLENGE };

type Result = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

function world(client: Record<string, unknown> = {}) {
    const redis = fakeRedis();
    const database = { rows: { serviceClient: { clientId: TV_CLIENT_ID, redirectUris: [APP_REDIRECT], scopes: ["user:read", "timelapse:read"], revokedAt: null, ...client } } };
    const call = async (procedure: AnyProcedure, input: unknown, actor: Parameters<typeof request>[2] = null) => {
        const outcome = await request(procedure, input, actor, { redis, database });
        if (outcome.error)
            throw outcome.error;

        return outcome.output as Result;
    };

    return {
        redis,
        call,
        start: async (input: unknown = START) => {
            const result = await call(router.auth.startTvSignIn, input);
            assert.ok(result.ok);
            return result.data as { pollToken: string; userCode: string; verificationUrlComplete: string };
        },
        poll: async (pollToken: string) => {
            const result = await call(router.auth.pollTvSignIn, { pollToken });
            assert.ok(result.ok);
            return result.data as { status: string; redirectUri?: string };
        }
    };
}

const me = userActor(OWNER_ID, ["elevated"]);

async function signInTv({ call, start, poll }: ReturnType<typeof world>, approver = me) {
    const tv = await start();
    assert.ok((await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, approver)).ok);
    const redirect = new URL((await poll(tv.pollToken)).redirectUri!);
    const body = { grant_type: "authorization_code", code: redirect.searchParams.get("code"), redirect_uri: APP_REDIRECT, client_id: TV_CLIENT_ID, code_verifier: VERIFIER };
    const token = (await call(router.auth.token, { body })) as unknown as { body: { access_token: string } };
    return { redirect, body, accessToken: token.body.access_token };
}

test("approving a TV signs it in as the user who approved", async () => {
    const { call, start, poll } = world();
    const tv = await start();
    assert.match(tv.userCode, /^[A-Z]{3}-[A-Z]{3}$/);
    assert.equal(tv.verificationUrlComplete, `https://lapse.test/tv?code=${tv.userCode}`);
    assert.equal((await poll(tv.pollToken)).status, "pending");

    // Typed by hand, a code comes in any shape.
    const typed = tv.userCode.toLowerCase().replace("-", " ");
    const found = await call(router.auth.findTvSignIn, { code: typed }, me);
    assert.ok(found.ok);
    assert.equal(found.data["code"], tv.userCode);
    assert.ok((await call(router.auth.answerTvSignIn, { code: typed, approve: true }, me)).ok);
    assert.equal((await poll(tv.pollToken)).status, "approved");
});

test("a TV's token can be exchanged for once, and only reads", async () => {
    const tvs = world();
    const { redirect, body, accessToken } = await signInTv(tvs, userActor(ROOT_ID, ["elevated"]));
    assert.equal(redirect.protocol, "com.hackclub.lapse:");
    assert.equal(redirect.searchParams.get("state"), "the-tv");
    await assert.rejects(tvs.call(router.auth.token, { body }), "the authorization code worked twice");

    const checked = await checkAccessToken(accessToken);
    assert.ok(checked.status === "valid");
    assert.equal(checked.actor.user.id, ROOT_ID);
    assert.deepEqual(checked.actor.scopes, ["user:read", "timelapse:read"]);
    assert.equal(isAdmin(checked.actor), false);

    // Among them approving another TV, which would let one sign-in outlive being cut off.
    for (const [procedure, name] of [
        [router.timelapse.update, "timelapse.update"],
        [router.timelapse.delete, "timelapse.delete"],
        [router.timelapse.createRecordingSession, "timelapse.createRecordingSession"],
        [router.comment.create, "comment.create"],
        [router.user.update, "user.update"],
        [router.developer.createApp, "developer.createApp"],
        [router.admin.stats, "admin.stats"],
        [router.auth.grantConsent, "auth.grantConsent"],
        [router.auth.answerTvSignIn, "auth.answerTvSignIn"]
    ] as const)
        await assert.rejects(tvs.call(procedure, INPUTS[name], checked.actor), `${name} let a TV in`);

    // Nor can it be traded for a session on the website, which could do all of that.
    const session = await request(router.auth.session, { token: accessToken }, null, { redis: tvs.redis, headers: { origin: "https://lapse.test" } });
    assert.deepEqual(session.output, { ok: true, data: { mode: "bearer" } });
    assert.equal(session.responseHeaders.get("set-cookie"), null);
});

test("disconnecting Lapse for TV cuts off the TVs signed in until then", async () => {
    const tvs = world();
    const { accessToken } = await signInTv(tvs);
    assert.equal((await checkAccessToken(accessToken)).status, "valid");
    await revokeGrantTokens(TV_CLIENT_ID, OWNER_ID);
    assert.equal((await checkAccessToken(accessToken)).status, "invalid");
});

test("disconnecting also stops a TV that was approved but hasn't signed in yet", async () => {
    const { call, start, poll } = world();
    const tv = await start();
    await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, me);
    await revokeGrantTokens(TV_CLIENT_ID, OWNER_ID);

    const code = new URL((await poll(tv.pollToken)).redirectUri!).searchParams.get("code");
    const body = { grant_type: "authorization_code", code, redirect_uri: APP_REDIRECT, client_id: TV_CLIENT_ID, code_verifier: VERIFIER };
    await assert.rejects(call(router.auth.token, { body }));
});

test("connecting a TV again after disconnecting works", async () => {
    const tvs = world();
    await revokeGrantTokens(TV_CLIENT_ID, OWNER_ID);

    // Tokens are dated in whole seconds, so one from the very second of a disconnect counts as from before it.
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal((await checkAccessToken((await signInTv(tvs)).accessToken)).status, "valid");
});

test("the consent screen is no way around the recent sign-in", async () => {
    const { call } = world();
    const stale = userActor(OWNER_ID, ["elevated"], new Date(Date.now() - 2 * 60 * 60 * 1000));
    const consent = { clientId: TV_CLIENT_ID, scopes: ["user:read", "timelapse:read"], state: "" };
    await assert.rejects(call(router.auth.grantConsent, consent, stale), { code: "REAUTHENTICATION_REQUIRED" });
    await call(router.auth.grantConsent, consent, me);
});

test("giving the same answer twice is fine, and changing it isn't", async () => {
    const { call, start, poll } = world();
    const tv = await start();
    const answer = (approve: boolean) => call(router.auth.answerTvSignIn, { code: tv.userCode, approve }, me);

    assert.ok((await answer(true)).ok);
    const { redirectUri } = await poll(tv.pollToken);
    assert.ok((await answer(true)).ok);
    assert.equal((await answer(false)).ok, false);
    assert.deepEqual(await poll(tv.pollToken), { status: "approved", redirectUri });
    assert.equal((await call(router.auth.findTvSignIn, { code: tv.userCode }, me)).ok, false);
});

test("an answer repeated while the first is still underway waits to hear how it went", async () => {
    const { redis, call, start, poll } = world();
    const tv = await start();

    // As the first request leaves it until it's done.
    const id = createHash("sha256").update(tv.pollToken).digest("hex");
    await redis.set(`lapse:auth:tv-answer:${id}`, `${OWNER_ID} approved`);
    const repeated = call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, me);
    await new Promise(resolve => setTimeout(resolve, 250));

    const key = `lapse:auth:tv:${id}`;
    await redis.set(key, JSON.stringify({ ...JSON.parse((await redis.get(key))!), status: "approved", answer: `${APP_REDIRECT}?code=c` }));
    assert.ok((await repeated).ok);
    assert.equal((await poll(tv.pollToken)).status, "approved");
});

test("a token from before the client was revoked stays dead when it's turned back on", async () => {
    const tvs = world();
    const { accessToken } = await signInTv(tvs);
    assert.ok((await tvs.call(router.developer.revokeApp, INPUTS["developer.revokeApp"], userActor(ROOT_ID, ["elevated"]))).ok);

    // The fake database forgets writes, so by now the client is no longer revoked.
    assert.equal((await checkAccessToken(accessToken)).status, "invalid");
});

test("not even ROOT can change what a TV may do", async () => {
    const { call } = world({ createdByUserId: null });
    const result = await call(router.developer.updateApp, INPUTS["developer.updateApp"], userActor(ROOT_ID, ["elevated"]));
    assert.ok(!result.ok && result.error === "NO_PERMISSION");
});

test("an approval that falls through never claims to have worked", async () => {
    const { redis, start, poll } = world();
    const tv = await start();
    const revoked = { rows: { serviceClient: { clientId: TV_CLIENT_ID, redirectUris: [APP_REDIRECT], revokedAt: new Date() } } };

    for (let attempt = 0; attempt < 2; attempt++) {
        const { output } = await request(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, me, { redis, database: revoked });
        assert.equal((output as Result).ok, false);
    }

    assert.equal((await poll(tv.pollToken)).status, "denied");
});

test("approving takes a recent sign-in", async () => {
    const { call, start, poll } = world();
    const tv = await start();
    const stale = userActor(OWNER_ID, ["elevated"], new Date(Date.now() - 2 * 60 * 60 * 1000));
    await assert.rejects(call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, stale));
    assert.equal((await poll(tv.pollToken)).status, "pending");
});

test("a TV's authorization code is worthless without its verifier", async () => {
    const { call, start, poll } = world();
    const tv = await start();
    await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, me);

    const code = new URL((await poll(tv.pollToken)).redirectUri!).searchParams.get("code");
    const body = { grant_type: "authorization_code", code, redirect_uri: APP_REDIRECT, client_id: TV_CLIENT_ID, code_verifier: "somebody-elses-verifier-that-is-also-long-enough" };
    await assert.rejects(call(router.auth.token, { body }));
});

test("a code can be answered once", async () => {
    const { call, start, poll } = world();
    const tv = await start();

    assert.ok((await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: false }, me)).ok);
    assert.deepEqual((await poll(tv.pollToken)).status, "denied");

    const again = await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, userActor(OTHER_ID, ["elevated"]));
    assert.equal(again.ok, false);
    assert.equal((await poll(tv.pollToken)).redirectUri, undefined);
});

test("an unknown or expired sign-in says so", async () => {
    const { call, start, poll, redis } = world();
    assert.equal((await poll("made-up")).status, "expired");

    const tv = await start();
    const key = `lapse:auth:tv:${createHash("sha256").update(tv.pollToken).digest("hex")}`;
    const stored = JSON.parse((await redis.get(key))!) as { expiresAt: number };
    await redis.set(key, JSON.stringify({ ...stored, expiresAt: Date.now() - 1 }));

    assert.equal((await poll(tv.pollToken)).status, "expired");
    assert.equal((await call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, me)).ok, false);
});

test("nobody gets to guess at other people's codes, not even all at once", async () => {
    const { call, start } = world();
    const tv = await start();

    await Promise.all(Array.from({ length: 40 }, () => call(router.auth.findTvSignIn, { code: "ZZZ-ZZZ" }, me)));

    const found = await call(router.auth.findTvSignIn, { code: tv.userCode }, me);
    assert.ok(!found.ok && found.error === "NO_PERMISSION");
});

test("two people answering at once can't both count", async () => {
    const { call, start } = world();
    const tv = await start();
    const answers = await Promise.all(([OWNER_ID, OTHER_ID] as const).map(id =>
        call(router.auth.answerTvSignIn, { code: tv.userCode, approve: true }, userActor(id, ["elevated"]))
    ));
    assert.equal(answers.filter(x => x.ok).length, 1);
});

test("the sign-ins that may be underway are limited", async () => {
    const { call, redis } = world();
    await redis.set("lapse:auth:tv-starts", "20000");
    assert.equal((await call(router.auth.startTvSignIn, START)).ok, false);
});

test("revoking the client turns signing in on a TV off", async () => {
    const { call } = world({ revokedAt: new Date() });
    assert.equal((await call(router.auth.startTvSignIn, START)).ok, false);
});
