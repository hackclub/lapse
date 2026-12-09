import "./support/env.js";

import assert from "node:assert/strict";
import test from "node:test";
import type { FlagCondition, FlagRule } from "@hackclub/lapse-api";

import { bucketOf, compare, decide, pickVariant, SubjectProperties, type FlagDefinitions, type FlagSubject, type LoadedFlag, type StickyAssignments } from "@/flags.js";
import { chanceToBeat, conversionMetric, normalCdf, twoProportionPValue } from "@/flagStats.js";
import type * as safe from "@/secrets.js";

function user(id: string, extra: Partial<safe.User> = {}): safe.User {
    return {
        id,
        email: `${id}@lapse.test`,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        permissionLevel: "USER",
        handle: `handle-${id}`,
        displayName: id,
        profilePictureUrl: "",
        bio: "",
        slackTitle: null,
        urls: [],
        hackatimeId: null,
        slackId: null,
        lastHeartbeat: new Date(),
        lastHandleChangeAt: null,
        ...extra,
    } as safe.User;
}

function rule(conditions: FlagCondition[], rollout = 100, variant: string | null = null, id = "rule"): FlagRule {
    return { id, description: "", conditions, rollout, variant };
}

function flag(overrides: Partial<LoadedFlag> = {}): LoadedFlag {
    return {
        id: "flag",
        key: "a-flag",
        enabled: true,
        archived: false,
        salt: "salt",
        variants: [],
        rules: [rule([])],
        experiment: null,
        overrides: new Map(),
        ...overrides,
    };
}

const NO_DEFINITIONS: FlagDefinitions = { flags: [], cohorts: new Map() };

async function decideFor(target: LoadedFlag, subject: FlagSubject, definitions = NO_DEFINITIONS, sticky: StickyAssignments = new Map()) {
    return await decide(target, subject, new SubjectProperties(subject), definitions, sticky);
}

function signedIn(id: string, properties: FlagSubject["properties"] = {}, extra: Partial<safe.User> = {}): FlagSubject {
    return { user: user(id, extra), deviceId: null, properties };
}

const IDS = Array.from({ length: 20_000 }, (_, i) => `user-${i}`);

test("buckets are stable and spread evenly", () => {
    assert.equal(bucketOf("a", "s", "x", "rollout"), bucketOf("a", "s", "x", "rollout"));

    const inTenPercent = IDS.filter(id => bucketOf("a-flag", "salt", id, "rollout") < 10).length;
    assert.ok(Math.abs(inTenPercent - 2000) < 200, `expected about 2000 in a 10% rollout, got ${inTenPercent}`);
});

test("growing a rollout keeps everyone who was already in", async () => {
    const at = async (rollout: number) => {
        const target = flag({ rules: [rule([], rollout)] });
        const results = await Promise.all(IDS.slice(0, 2000).map(id => decideFor(target, signedIn(id))));
        return new Set(IDS.slice(0, 2000).filter((_, i) => results[i].value === true));
    };

    const one = await at(1);
    const five = await at(5);

    assert.ok(one.size > 0);
    assert.ok([...one].every(id => five.has(id)));
    assert.ok(five.size > one.size);
});

test("variants follow their weights, independently of the rollout", () => {
    const variants = [{ key: "control", weight: 1 }, { key: "test", weight: 3 }];
    const counts = { control: 0, test: 0 };

    for (const id of IDS)
        counts[pickVariant(variants, bucketOf("a-flag", "salt", id, "variant")) as keyof typeof counts]++;

    assert.ok(Math.abs(counts.test / IDS.length - 0.75) < 0.02, `expected about 75% in test, got ${counts.test / IDS.length}`);

    // Of those inside a 50% rollout, the variant split is still about 1:3 - the two draws don't line up.
    const inside = IDS.filter(id => bucketOf("a-flag", "salt", id, "rollout") < 50);
    const testInside = inside.filter(id => pickVariant(variants, bucketOf("a-flag", "salt", id, "variant")) === "test").length;
    assert.ok(Math.abs(testInside / inside.length - 0.75) < 0.03);
});

test("a zero weight variant is never picked", () => {
    const variants = [{ key: "off", weight: 0 }, { key: "on", weight: 1 }];
    assert.ok(IDS.slice(0, 1000).every(id => pickVariant(variants, bucketOf("x", "s", id, "variant")) === "on"));
});

test("the kill switch beats overrides, and archiving beats everything", async () => {
    const overridden = new Map([["me", "on"]]);

    assert.deepEqual((await decideFor(flag({ enabled: false, overrides: overridden }), signedIn("me"))).reason, { kind: "disabled" });
    assert.deepEqual((await decideFor(flag({ archived: true, overrides: overridden }), signedIn("me"))).reason, { kind: "archived" });
});

test("overrides pin a user ahead of every rule", async () => {
    const nobody = flag({ rules: [] });

    assert.equal((await decideFor(flag({ ...nobody, overrides: new Map([["me", "on"]]) }), signedIn("me"))).value, true);
    assert.equal((await decideFor(flag({ overrides: new Map([["me", "off"]]) }), signedIn("me"))).value, null);

    const multivariate = flag({ rules: [], variants: [{ key: "a", weight: 1 }, { key: "b", weight: 1 }], overrides: new Map([["me", "b"]]) });
    assert.equal((await decideFor(multivariate, signedIn("me"))).value, "b");

    // An override naming a variant that has since been removed means nothing.
    const stale = flag({ rules: [], variants: [{ key: "a", weight: 1 }], overrides: new Map([["me", "gone"]]) });
    assert.equal((await decideFor(stale, signedIn("me"))).value, null);
});

test("rules are tried in order, and one that misses on rollout falls through to the next", async () => {
    const target = flag({
        variants: [{ key: "a", weight: 1 }, { key: "b", weight: 1 }],
        rules: [
            rule([{ type: "property", property: "platform", operator: "is", value: "ios" }], 100, "a", "phones"),
            rule([], 0, null, "nobody"),
            rule([], 100, "b", "everyone"),
        ],
    });

    const phone = await decideFor(target, signedIn("me", { platform: "ios" }));
    assert.equal(phone.value, "a");
    assert.equal(phone.reason.kind === "rule" && phone.reason.ruleId, "phones");

    const computer = await decideFor(target, signedIn("me", { platform: "macos" }));
    assert.equal(computer.value, "b");
    assert.equal(computer.reason.kind === "rule" && computer.reason.ruleId, "everyone");
});

test("subjects that aren't signed in are bucketed by device", async () => {
    const target = flag({ rules: [rule([], 50)] });
    const devices = IDS.slice(0, 2000).map(id => ({ user: null, deviceId: `device-${id}`, properties: {} }));
    const on = (await Promise.all(devices.map(device => decideFor(target, device)))).filter(decision => decision.value === true).length;

    assert.ok(on > 800 && on < 1200, `expected about half of devices, got ${on}`);

    const sameDevice = { user: null, deviceId: "device-fixed", properties: {} };
    assert.equal((await decideFor(target, sameDevice)).value, (await decideFor(target, sameDevice)).value);
});

test("properties that aren't known only satisfy isNotSet", () => {
    for (const operator of ["is", "isNot", "in", "notIn", "contains", "notContains", "gt", "lt", "before", "after", "isSet"] as const)
        assert.equal(compare(operator, null, operator === "in" || operator === "notIn" ? ["x"] : "x"), false, operator);

    assert.equal(compare("isNotSet", null, null), true);
});

test("operators compare as documented", () => {
    assert.equal(compare("is", "Lamp", "lamp"), true);
    assert.equal(compare("isNot", "lamp", "other"), true);
    assert.equal(compare("in", "MacOS", ["windows", "macos"]), true);
    assert.equal(compare("notIn", "linux", ["windows", "macos"]), true);
    assert.equal(compare("contains", "someone@hackclub.com", "@HACKCLUB.com"), true);
    assert.equal(compare("notContains", "someone@gmail.com", "@hackclub.com"), true);
    assert.equal(compare("gt", 5, 3), true);
    assert.equal(compare("lt", 5, 3), false);
    assert.equal(compare("is", true, true), true);
    assert.equal(compare("is", false, true), false);
    assert.equal(compare("before", Date.parse("2026-01-01"), "2026-06-01"), true);
    assert.equal(compare("after", Date.parse("2026-01-01"), Date.parse("2026-06-01")), false);
});

test("server properties come from the user, not from what the client claims", async () => {
    const target = flag({ rules: [rule([{ type: "property", property: "permissionLevel", operator: "is", value: "ADMIN" }])] });

    assert.equal((await decideFor(target, signedIn("me"))).value, null);
    assert.equal((await decideFor(target, signedIn("me", {}, { permissionLevel: "ADMIN" }))).value, true);
    assert.equal((await decideFor(target, { user: null, deviceId: "device-123456", properties: {} })).value, null);
});

test("cohorts match by membership or by properties, and a missing cohort is nobody", async () => {
    const definitions: FlagDefinitions = {
        flags: [],
        cohorts: new Map([
            ["staff", { key: "staff", userIds: new Set(["insider"]), conditions: [] }],
            ["admins", { key: "admins", userIds: new Set(), conditions: [{ type: "property", property: "permissionLevel", operator: "in", value: ["ADMIN", "ROOT"] }] }],
        ]),
    };

    const inStaff = flag({ rules: [rule([{ type: "cohort", cohort: "staff", negate: false }])] });
    assert.equal((await decideFor(inStaff, signedIn("insider"), definitions)).value, true);
    assert.equal((await decideFor(inStaff, signedIn("outsider"), definitions)).value, null);

    const notStaff = flag({ rules: [rule([{ type: "cohort", cohort: "staff", negate: true }])] });
    assert.equal((await decideFor(notStaff, signedIn("insider"), definitions)).value, null);

    const admins = flag({ rules: [rule([{ type: "cohort", cohort: "admins", negate: false }])] });
    assert.equal((await decideFor(admins, signedIn("root", {}, { permissionLevel: "ROOT" }), definitions)).value, true);

    const missing = flag({ rules: [rule([{ type: "cohort", cohort: "nope", negate: false }])] });
    assert.equal((await decideFor(missing, signedIn("insider"), definitions)).value, null);
});

test("a running experiment keeps an exposed user on their variant, whatever the rules now say", async () => {
    const experiment = flag({
        variants: [{ key: "control", weight: 1 }, { key: "test", weight: 1 }],
        rules: [rule([], 100, "control")],
        experiment: { goal: "recording-started", startedAt: new Date(), endedAt: null },
    });

    const sticky: StickyAssignments = new Map([["a-flag", { variant: "test", since: new Date() }]]);
    assert.equal((await decideFor(experiment, signedIn("me"), NO_DEFINITIONS, sticky)).value, "test");

    const ended = flag({ ...experiment, experiment: { goal: "recording-started", startedAt: new Date(), endedAt: new Date() } });
    assert.equal((await decideFor(ended, signedIn("me"), NO_DEFINITIONS, sticky)).value, "control");
});

test("the statistics behave", () => {
    assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
    assert.ok(Math.abs(normalCdf(1.959964) - 0.975) < 1e-4);

    const metric = conversionMetric(10, 100);
    assert.equal(metric.rate, 0.1);
    assert.ok(metric.low > 0.05 && metric.low < 0.06 && metric.high > 0.17 && metric.high < 0.18);
    assert.deepEqual(conversionMetric(0, 0), { conversions: 0, rate: 0, low: 0, high: 0 });

    assert.ok(twoProportionPValue(10, 100, 10, 100) > 0.9999);
    assert.ok(twoProportionPValue(100, 1000, 150, 1000) < 0.01);
    assert.ok(Math.abs(chanceToBeat(10, 100, 10, 100) - 0.5) < 1e-6);
    assert.ok(chanceToBeat(100, 1000, 150, 1000) > 0.99);
});
