import { createHash } from "node:crypto";
import {
    FlagCohortDefinitionSchema, FlagDefinitionSchema, FlagExperimentGoalSchema,
    type FlagCondition, type FlagEvaluationReason, type FlagExperimentGoal, type FlagKey, type FlagOperator,
    type FlagProperty, type FlagPropertyCondition, type FlagRule, type FlagSubjectInput, type FlagValue, type FlagVariant
} from "@hackclub/lapse-api";

import { database, type TransactionClient } from "@/db.js";
import * as db from "@/generated/prisma/client.js";
import { logError, logWarning } from "@/logging.js";
import { isHackatimeRestricted } from "@/routers/hackatime.js";
import type * as safe from "@/secrets.js";

/**
 * Feature flags and experiments. See `docs/feature-flags.md` for what they are for; this file is how they're decided.
 *
 * A flag is decided for a *subject*: a signed-in user, or a browser known only by its random device ID. In order:
 *
 *   1. an archived or disabled flag is off for everyone - the kill switch beats everything below;
 *   2. an override pins one user to a value;
 *   3. while an experiment runs, a user who has been exposed keeps the variant they saw (`ExperimentAssignment`);
 *   4. otherwise the first rule whose conditions all hold *and* whose rollout takes the subject decides.
 *
 * Rollouts and variants are decided by hashing the subject with the flag's key and salt, so they need no storage,
 * agree across servers, and are stable: growing a rollout from 1% to 5% keeps the first 1% in.
 */

export type PropertyValue = string | number | boolean | null;

export interface FlagSubject {
    user: safe.User | null;
    /** The client's random device ID. Subjects that aren't signed in are bucketed by it. */
    deviceId: string | null;
    properties: FlagSubjectInput["properties"];
}

export interface LoadedFlag {
    id: string;
    key: FlagKey;
    enabled: boolean;
    archived: boolean;
    salt: string;
    variants: FlagVariant[];
    rules: FlagRule[];
    experiment: { goal: FlagExperimentGoal; startedAt: Date | null; endedAt: Date | null } | null;
    /** By user ID: `on`, `off`, or a variant key. */
    overrides: Map<string, string>;
}

export interface LoadedCohort {
    key: string;
    userIds: Set<string>;
    conditions: FlagPropertyCondition[];
}

export interface FlagDefinitions {
    flags: LoadedFlag[];
    cohorts: Map<string, LoadedCohort>;
}

export interface FlagDecision {
    value: FlagValue | null;
    reason: FlagEvaluationReason;
}

/** How long a server trusts the flags it loaded. Changes made on another replica take at most this long to arrive. */
const DEFINITIONS_TTL_MS = 10_000;

let cached: { definitions: FlagDefinitions; expiresAt: number } | null = null;
let loading: Promise<FlagDefinitions> | null = null;

export function invalidateFlagDefinitions(): void {
    cached = null;
}

/** Every flag and cohort, from a short-lived in-process cache. */
export async function flagDefinitions(): Promise<FlagDefinitions> {
    if (cached && cached.expiresAt > Date.now())
        return cached.definitions;

    // Concurrent requests after expiry share one load rather than each querying the database.
    loading ??= loadDefinitions()
        .then(definitions => {
            cached = { definitions, expiresAt: Date.now() + DEFINITIONS_TTL_MS };
            return definitions;
        })
        .finally(() => {
            loading = null;
        });

    return await loading;
}

async function loadDefinitions(): Promise<FlagDefinitions> {
    const [flagRows, cohortRows] = await Promise.all([
        database().featureFlag.findMany({ include: { overrides: true }, orderBy: { key: "asc" } }),
        database().flagCohort.findMany(),
    ]);

    const flags = flagRows.flatMap(row => {
        const loaded = loadFlag(row);
        return loaded ? [loaded] : [];
    });

    const cohorts = new Map<string, LoadedCohort>();
    for (const row of cohortRows) {
        const parsed = FlagCohortDefinitionSchema.shape.conditions.safeParse(row.conditions);
        if (!parsed.success)
            logError(`Cohort ${row.key} has malformed conditions; nobody will join it by them.`, { issues: parsed.error.issues });

        cohorts.set(row.key, { key: row.key, userIds: new Set(row.userIds), conditions: parsed.success ? parsed.data : [] });
    }

    return { flags, cohorts };
}

type FlagRow = Awaited<ReturnType<ReturnType<typeof database>["featureFlag"]["findMany"]>>[number] & {
    overrides: { userId: string; value: string }[];
};

/** Turns a database row into something to evaluate. A row that doesn't parse is treated as off, never as on. */
export function loadFlag(row: FlagRow): LoadedFlag | null {
    const variants = FlagDefinitionSchema.shape.variants.safeParse(row.variants);
    const rules = FlagDefinitionSchema.shape.rules.safeParse(row.rules);
    const goal = row.experimentGoal === null ? null : FlagExperimentGoalSchema.safeParse(row.experimentGoal);

    if (!variants.success || !rules.success || (goal && !goal.success)) {
        logError(`Flag ${row.key} is malformed, so it's off for everyone.`, {
            variants: variants.error?.issues,
            rules: rules.error?.issues,
        });

        return null;
    }

    return {
        id: row.id,
        key: row.key,
        enabled: row.enabled,
        archived: row.archivedAt !== null,
        salt: row.salt,
        variants: variants.data,
        rules: rules.data,
        experiment: goal?.success
            ? { goal: goal.data, startedAt: row.experimentStartedAt, endedAt: row.experimentEndedAt }
            : null,
        overrides: new Map(row.overrides.map(override => [override.userId, override.value])),
    };
}

export function isExperimentRunning(flag: LoadedFlag): boolean {
    return flag.experiment !== null && flag.experiment.startedAt !== null && flag.experiment.endedAt === null;
}

/**
 * A number in [0, 100) that a subject always gets for a flag. `purpose` keeps the rollout and variant draws
 * independent, so who falls inside a rollout says nothing about which variant they get.
 */
export function bucketOf(flagKey: string, salt: string, distinctId: string, purpose: "rollout" | "variant"): number {
    const hash = createHash("sha256").update(`${flagKey}.${salt}.${purpose}.${distinctId}`).digest("hex");

    // 52 bits, the most a double holds exactly.
    return parseInt(hash.slice(0, 13), 16) / 2 ** 52 * 100;
}

export function pickVariant(variants: readonly FlagVariant[], bucket: number): string {
    const total = variants.reduce((sum, variant) => sum + variant.weight, 0);
    if (total === 0)
        return variants[0].key;

    let threshold = bucket / 100 * total;
    for (const variant of variants) {
        if (variant.weight === 0)
            continue;

        if (threshold < variant.weight)
            return variant.key;

        threshold -= variant.weight;
    }

    return variants.findLast(variant => variant.weight > 0)!.key;
}

export function distinctIdOf(subject: FlagSubject): string | null {
    if (subject.user)
        return subject.user.id;

    return subject.deviceId ? `device:${subject.deviceId}` : null;
}

/**
 * A subject's properties, each worked out only when a rule first asks for it - most requests never need the ones
 * that cost a query or a call to Hackatime.
 */
export class SubjectProperties {
    private readonly known = new Map<FlagProperty, Promise<PropertyValue>>();

    constructor(private readonly subject: FlagSubject) {}

    get(property: FlagProperty): Promise<PropertyValue> {
        let value = this.known.get(property);
        if (!value) {
            value = this.resolve(property);
            this.known.set(property, value);
        }

        return value;
    }

    private async resolve(property: FlagProperty): Promise<PropertyValue> {
        const user = this.subject.user;

        switch (property) {
            case "userId": return user?.id ?? null;
            case "handle": return user?.handle ?? null;
            case "email": return user?.email ?? null;
            case "permissionLevel": return user?.permissionLevel ?? null;
            case "signedIn": return user !== null;
            case "createdAt": return user?.createdAt.getTime() ?? null;
            case "hackatimeLinked": return user ? user.hackatimeId !== null : null;
            case "slackLinked": return user ? user.slackId !== null : null;
            case "platform": return this.subject.properties.platform ?? null;
            case "browser": return this.subject.properties.browser ?? null;

            case "desktopPaired":
                return user ? await database().lookoutDevice.count({ where: { ownerId: user.id } }) > 0 : null;

            case "timelapseCount":
                return user ? await database().timelapse.count({ where: { ownerId: user.id } }) : null;

            case "hackatimeRestricted": {
                if (!user)
                    return null;

                try {
                    return await isHackatimeRestricted(user);
                }
                catch (err) {
                    // Unknown, rather than a guess either way: a rule asking `is false` shouldn't take somebody
                    // who might be restricted, and one asking `is true` shouldn't take somebody who might not be.
                    logWarning("Couldn't tell whether a user is restricted on Hackatime for a flag.", { err, userId: user.id });
                    return null;
                }
            }
        }
    }
}

function normalized(value: string | number | boolean): string {
    return String(value).toLowerCase();
}

function timestampOf(value: unknown): number | null {
    if (typeof value === "number")
        return value;

    if (typeof value === "string") {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
    }

    return null;
}

/**
 * Whether `actual` satisfies `operator` against `expected`. A property that isn't set satisfies nothing but `isNotSet`
 * - not even `isNot` - so a rule never takes somebody because of what isn't known about them. Strings compare
 * without regard to case.
 */
export function compare(operator: FlagOperator, actual: PropertyValue, expected: unknown): boolean {
    if (operator === "isSet")
        return actual !== null;

    if (operator === "isNotSet")
        return actual === null;

    if (actual === null)
        return false;

    const list = Array.isArray(expected) ? expected.map(item => normalized(item as string)) : [];
    const scalar = typeof expected === "string" || typeof expected === "number" || typeof expected === "boolean" ? normalized(expected) : null;

    switch (operator) {
        case "is": return scalar !== null && normalized(actual) === scalar;
        case "isNot": return scalar !== null && normalized(actual) !== scalar;
        case "in": return list.includes(normalized(actual));
        case "notIn": return Array.isArray(expected) && !list.includes(normalized(actual));
        case "contains": return scalar !== null && normalized(actual).includes(scalar);
        case "notContains": return scalar !== null && !normalized(actual).includes(scalar);
        case "gt": return typeof actual === "number" && typeof expected === "number" && actual > expected;
        case "lt": return typeof actual === "number" && typeof expected === "number" && actual < expected;

        case "before":
        case "after": {
            const at = timestampOf(expected);
            if (typeof actual !== "number" || at === null)
                return false;

            return operator === "before" ? actual < at : actual > at;
        }
    }
}

async function matchesCondition(condition: FlagCondition, properties: SubjectProperties, definitions: FlagDefinitions): Promise<boolean> {
    if (condition.type === "property")
        return compare(condition.operator, await properties.get(condition.property), condition.value);

    const cohort = definitions.cohorts.get(condition.cohort);
    if (!cohort) {
        // A missing cohort is nobody, so `in cohort` fails and `not in cohort` holds - the safe way round for a
        // rule meant to keep a group out.
        return condition.negate;
    }

    return (await isInCohort(cohort, properties)) !== condition.negate;
}

async function isInCohort(cohort: LoadedCohort, properties: SubjectProperties): Promise<boolean> {
    const userId = await properties.get("userId");
    if (typeof userId === "string" && cohort.userIds.has(userId))
        return true;

    if (cohort.conditions.length === 0)
        return false;

    for (const condition of cohort.conditions) {
        if (!compare(condition.operator, await properties.get(condition.property), condition.value))
            return false;
    }

    return true;
}

async function matchesAll(conditions: FlagCondition[], properties: SubjectProperties, definitions: FlagDefinitions): Promise<boolean> {
    for (const condition of conditions) {
        if (!await matchesCondition(condition, properties, definitions))
            return false;
    }

    return true;
}

/** What a stored override or assignment means for this flag now, or `undefined` if it no longer means anything. */
function valueFromStored(flag: LoadedFlag, stored: string): FlagValue | null | undefined {
    if (stored === "off")
        return null;

    if (flag.variants.length === 0)
        return stored === "on" || stored === "true" ? true : undefined;

    if (stored === "on")
        return flag.variants[0].key;

    return flag.variants.some(variant => variant.key === stored) ? stored : undefined;
}

export type StickyAssignments = Map<string, { variant: string; since: Date }>;

/** Decides one flag for one subject. */
export async function decide(
    flag: LoadedFlag,
    subject: FlagSubject,
    properties: SubjectProperties,
    definitions: FlagDefinitions,
    sticky: StickyAssignments
): Promise<FlagDecision> {
    if (flag.archived)
        return { value: null, reason: { kind: "archived" } };

    if (!flag.enabled)
        return { value: null, reason: { kind: "disabled" } };

    if (subject.user) {
        const override = flag.overrides.get(subject.user.id);
        const value = override === undefined ? undefined : valueFromStored(flag, override);
        if (value !== undefined)
            return { value, reason: { kind: "override" } };
    }

    const assignment = isExperimentRunning(flag) ? sticky.get(flag.key) : undefined;
    if (assignment) {
        const value = valueFromStored(flag, assignment.variant);
        if (value !== undefined)
            return { value, reason: { kind: "sticky", since: assignment.since.getTime() } };
    }

    const distinctId = distinctIdOf(subject);
    let missed: FlagDecision | null = null;

    for (const rule of flag.rules) {
        if (!await matchesAll(rule.conditions, properties, definitions))
            continue;

        // Without anything to hash, only a rule that takes everybody can take this subject.
        const bucket = distinctId ? bucketOf(flag.key, flag.salt, distinctId, "rollout") : 100;
        if (bucket >= rule.rollout && rule.rollout < 100) {
            missed ??= { value: null, reason: { kind: "outOfRollout", ruleId: rule.id, bucket, rollout: rule.rollout } };
            continue;
        }

        let value: FlagValue = true;
        if (flag.variants.length > 0) {
            const fixed = rule.variant !== null && flag.variants.some(variant => variant.key === rule.variant) ? rule.variant : null;
            value = fixed ?? pickVariant(flag.variants, distinctId ? bucketOf(flag.key, flag.salt, distinctId, "variant") : 0);
        }

        return { value, reason: { kind: "rule", ruleId: rule.id, bucket } };
    }

    return missed ?? { value: null, reason: { kind: "noMatch" } };
}

async function stickyAssignmentsOf(subject: FlagSubject, flags: LoadedFlag[]): Promise<StickyAssignments> {
    const running = flags.filter(isExperimentRunning).map(flag => flag.key);
    if (!subject.user || running.length === 0)
        return new Map();

    const rows = await database().experimentAssignment.findMany({
        where: { userId: subject.user.id, experiment: { in: running } },
    });

    return new Map(rows.map(row => [row.experiment, { variant: row.variant, since: row.createdAt }]));
}

/** Decides every live flag for a subject, with the reason for each. */
export async function decideAll(subject: FlagSubject): Promise<Map<FlagKey, FlagDecision>> {
    const definitions = await flagDefinitions();
    const properties = new SubjectProperties(subject);
    const sticky = await stickyAssignmentsOf(subject, definitions.flags);

    const decisions = new Map<FlagKey, FlagDecision>();
    for (const flag of definitions.flags)
        decisions.set(flag.key, await decide(flag, subject, properties, definitions, sticky));

    return decisions;
}

/** The flags that are on for a subject, and nothing about the ones that aren't. */
export async function evaluateFlags(subject: FlagSubject): Promise<Record<FlagKey, FlagValue>> {
    const result: Record<FlagKey, FlagValue> = {};

    for (const [key, decision] of await decideAll(subject)) {
        if (decision.value !== null)
            result[key] = decision.value;
    }

    return result;
}

/**
 * Decides one flag for a subject who is about to see what it changes, recording the exposure if it's a running
 * experiment. The first exposure fixes the user's variant until the experiment ends or restarts.
 */
export async function exposeFlag(key: FlagKey, subject: FlagSubject): Promise<FlagValue | null> {
    const definitions = await flagDefinitions();
    const flag = definitions.flags.find(candidate => candidate.key === key);
    if (!flag)
        return null;

    const sticky = await stickyAssignmentsOf(subject, [flag]);
    const decision = await decide(flag, subject, new SubjectProperties(subject), definitions, sticky);

    // Overrides are for trying things out, so they never count towards results.
    if (decision.value === null || !subject.user || !isExperimentRunning(flag) || decision.reason.kind !== "rule")
        return decision.value;

    // An upsert, so two tabs racing on the first exposure agree on whichever variant landed first.
    const assignment = await database().experimentAssignment.upsert({
        where: { userId_experiment: { userId: subject.user.id, experiment: key } },
        create: { userId: subject.user.id, experiment: key, variant: String(decision.value) },
        update: {},
    });

    return valueFromStored(flag, assignment.variant) ?? decision.value;
}

function withoutUsers(value: unknown, userIds: Set<string>): { value: unknown; changed: boolean } {
    if (typeof value === "string")
        return userIds.has(value) ? { value: "(erased)", changed: true } : { value, changed: false };

    if (Array.isArray(value)) {
        const kept = value.filter(item => !(typeof item === "string" && userIds.has(item)));
        const inner = kept.map(item => withoutUsers(item, userIds));
        return { value: inner.map(item => item.value), changed: kept.length !== value.length || inner.some(item => item.changed) };
    }

    if (value && typeof value === "object") {
        const entries = Object.entries(value).map(([key, item]) => [key, withoutUsers(item, userIds)] as const);
        return { value: Object.fromEntries(entries.map(([key, item]) => [key, item.value])), changed: entries.some(([, item]) => item.changed) };
    }

    return { value, changed: false };
}

function storedJson(value: unknown): db.Prisma.InputJsonValue | typeof db.Prisma.JsonNull {
    return value === null || value === undefined ? db.Prisma.JsonNull : value as db.Prisma.InputJsonValue;
}

/**
 * Removes erased users from everything flags keep about them: their pins and exposures, their place in cohorts, and
 * their IDs in the change history. Returns how many rows of each were touched, for the erasure report.
 */
export async function forgetUsersInFlags(tx: TransactionClient, userIds: string[]): Promise<Record<string, number>> {
    const ids = new Set(userIds);

    const overrides = (await tx.flagOverride.deleteMany({ where: { userId: { in: userIds } } })).count;
    const exposures = (await tx.experimentAssignment.deleteMany({ where: { userId: { in: userIds } } })).count;

    const cohorts = await tx.flagCohort.findMany({ where: { userIds: { hasSome: userIds } } });
    for (const cohort of cohorts)
        await tx.flagCohort.update({ where: { id: cohort.id }, data: { userIds: cohort.userIds.filter(id => !ids.has(id)) } });

    // Only administrators write here, so the table stays small enough to scrub in full.
    let changes = 0;
    for (const row of await tx.flagChange.findMany({ select: { id: true, before: true, after: true } })) {
        const before = withoutUsers(row.before, ids);
        const after = withoutUsers(row.after, ids);
        if (!before.changed && !after.changed)
            continue;

        await tx.flagChange.update({
            where: { id: row.id },
            data: { before: storedJson(before.value), after: storedJson(after.value) },
        });

        changes++;
    }

    if (cohorts.length > 0 || overrides > 0)
        invalidateFlagDefinitions();

    return { FlagOverride: overrides, ExperimentAssignment: exposures, FlagCohortMembership: cohorts.length, FlagChange: changes };
}
