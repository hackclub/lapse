import { randomBytes } from "node:crypto";
import { implement } from "@orpc/server";
import {
    adminRouterContract, FLAG_EXPERIMENT_GOALS, FLAG_OPERATORS_BY_KIND, FLAG_PROPERTIES, FlagExperimentGoalSchema,
    type FeatureFlag, type FlagChangeEntry, type FlagCohort, type FlagCohortDefinition, type FlagCondition,
    type FlagDefinition, type FlagExperimentGoal, type FlagExperimentResults, type FlagPropertyCondition, type FlagVariantResult
} from "@hackclub/lapse-api";

import { logMiddleware, type Context } from "@/router.js";
import { authorize } from "@/policies.js";
import { apiErr, apiOk } from "@/common.js";
import { database, type TransactionClient } from "@/db.js";
import { decideAll, invalidateFlagDefinitions, SubjectProperties, type PropertyValue } from "@/flags.js";
import { chanceToBeat, conversionMetric, twoProportionPValue } from "@/flagStats.js";
import { logInfo } from "@/logging.js";

import * as db from "@/generated/prisma/client.js";

const os = implement(adminRouterContract.flags)
    .$context<Context>()
    .use(logMiddleware);

const FLAG_INCLUDE = {
    overrides: {
        include: { user: { select: { id: true, handle: true, displayName: true } } },
        orderBy: { createdAt: "asc" }
    }
} as const satisfies db.Prisma.FeatureFlagInclude;

type FlagRow = db.Prisma.FeatureFlagGetPayload<{ include: typeof FLAG_INCLUDE }>;

function json(value: unknown): db.Prisma.InputJsonValue {
    return value as db.Prisma.InputJsonValue;
}

/** Rows written by an older version, or by hand, come out as whatever they hold - the panel shows them as they are. */
function dtoFlag(row: FlagRow, exposures: number): FeatureFlag {
    const goal = FlagExperimentGoalSchema.safeParse(row.experimentGoal);

    return {
        id: row.id,
        key: row.key,
        description: row.description,
        enabled: row.enabled,
        variants: row.variants as FeatureFlag["variants"],
        rules: row.rules as FeatureFlag["rules"],
        experimentGoal: goal.success ? goal.data : null,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        archivedAt: row.archivedAt?.getTime() ?? null,
        experimentStartedAt: row.experimentStartedAt?.getTime() ?? null,
        experimentEndedAt: row.experimentEndedAt?.getTime() ?? null,
        overrides: row.overrides.map(override => ({
            user: override.user,
            value: override.value,
            createdAt: override.createdAt.getTime(),
        })),
        exposures,
    };
}

/** What a change record keeps of a flag: everything that decides who gets what. */
function snapshotOf(row: Omit<FlagRow, "overrides">) {
    return {
        description: row.description,
        enabled: row.enabled,
        salt: row.salt,
        variants: row.variants,
        rules: row.rules,
        experimentGoal: row.experimentGoal,
        experimentStartedAt: row.experimentStartedAt?.toISOString() ?? null,
        experimentEndedAt: row.experimentEndedAt?.toISOString() ?? null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
    };
}

async function recordChange(
    tx: TransactionClient,
    change: { entity: "flag" | "cohort"; key: string; action: string; actorId: string | null; before: unknown; after: unknown }
) {
    await tx.flagChange.create({
        data: {
            entity: change.entity,
            entityKey: change.key,
            action: change.action,
            actorId: change.actorId,
            before: change.before === null ? db.Prisma.JsonNull : json(change.before),
            after: change.after === null ? db.Prisma.JsonNull : json(change.after),
        }
    });
}

async function exposureCount(key: string): Promise<number> {
    return await database().experimentAssignment.count({ where: { experiment: key } });
}

async function flagResult(key: string) {
    const row = await database().featureFlag.findUnique({ where: { key }, include: FLAG_INCLUDE });
    if (!row)
        return apiErr("NOT_FOUND", `There's no flag called ${key}.`);

    return apiOk(dtoFlag(row, await exposureCount(key)));
}

function conditionProblem(condition: FlagCondition, cohorts: Set<string>): string | null {
    if (condition.type === "cohort")
        return cohorts.has(condition.cohort) ? null : `There's no cohort called ${condition.cohort}.`;

    return propertyConditionProblem(condition);
}

function propertyConditionProblem(condition: FlagPropertyCondition): string | null {
    const property = FLAG_PROPERTIES[condition.property];
    const label = `"${property.label} ${condition.operator}"`;
    const value = condition.value;

    if (!FLAG_OPERATORS_BY_KIND[property.kind].includes(condition.operator))
        return `${property.label} can't be compared with "${condition.operator}".`;

    switch (condition.operator) {
        case "isSet":
        case "isNotSet":
            return null;

        case "in":
        case "notIn":
            if (!Array.isArray(value) || value.length === 0)
                return `${label} needs a list of values.`;

            if (property.kind === "enum" && "values" in property && value.some(item => !(property.values as readonly string[]).includes(item)))
                return `${label} can only list ${property.values.join(", ")}.`;

            return null;

        case "gt":
        case "lt":
            return typeof value === "number" ? null : `${label} needs a number.`;

        case "before":
        case "after":
            return typeof value === "number" || (typeof value === "string" && !Number.isNaN(Date.parse(value)))
                ? null
                : `${label} needs a date.`;

        case "contains":
        case "notContains":
            return typeof value === "string" && value.length > 0 ? null : `${label} needs some text.`;

        case "is":
        case "isNot":
            if (property.kind === "boolean")
                return typeof value === "boolean" ? null : `${label} needs true or false.`;

            if (property.kind === "number")
                return typeof value === "number" ? null : `${label} needs a number.`;

            if (property.kind === "enum" && "values" in property)
                return typeof value === "string" && (property.values as readonly string[]).includes(value) ? null : `${label} needs one of ${property.values.join(", ")}.`;

            return typeof value === "string" ? null : `${label} needs some text.`;
    }
}

function flagProblem(flag: FlagDefinition, cohorts: Set<string>): string | null {
    const variantKeys = new Set(flag.variants.map(variant => variant.key));
    if (variantKeys.size !== flag.variants.length)
        return "Two variants have the same key.";

    if (flag.variants.length > 0 && flag.variants.every(variant => variant.weight === 0))
        return "At least one variant needs a weight above zero.";

    if (flag.experimentGoal && flag.variants.length < 2)
        return "An experiment needs at least two variants: a control and something to compare it with.";

    const ruleIds = new Set(flag.rules.map(rule => rule.id));
    if (ruleIds.size !== flag.rules.length)
        return "Two rules have the same ID.";

    for (const rule of flag.rules) {
        if (rule.variant !== null && !variantKeys.has(rule.variant))
            return `A rule gives everybody variant ${rule.variant}, which doesn't exist.`;

        for (const condition of rule.conditions) {
            const problem = conditionProblem(condition, cohorts);
            if (problem)
                return problem;
        }
    }

    return null;
}

async function cohortKeys(): Promise<Set<string>> {
    const rows = await database().flagCohort.findMany({ select: { key: true } });
    return new Set(rows.map(row => row.key));
}

async function findUser(idOrHandle: string) {
    const query = idOrHandle.trim().replace(/^@/, "");
    return await database().user.findFirst({ where: { OR: [{ id: query }, { handle: query }] } });
}

function cohortsUsedBy(flags: { key: string; rules: unknown }[]): Map<string, string[]> {
    const usedBy = new Map<string, string[]>();

    for (const flag of flags) {
        if (!Array.isArray(flag.rules))
            continue;

        for (const rule of flag.rules as { conditions?: FlagCondition[] }[]) {
            for (const condition of rule.conditions ?? []) {
                if (condition.type !== "cohort")
                    continue;

                const list = usedBy.get(condition.cohort) ?? [];
                if (!list.includes(flag.key))
                    list.push(flag.key);

                usedBy.set(condition.cohort, list);
            }
        }
    }

    return usedBy;
}

async function dtoCohorts(rows: db.FlagCohort[]): Promise<FlagCohort[]> {
    const flags = await database().featureFlag.findMany({ select: { key: true, rules: true } });
    const usedBy = cohortsUsedBy(flags);

    const memberIds = [...new Set(rows.flatMap(row => row.userIds))];
    const members = memberIds.length === 0 ? [] : await database().user.findMany({
        where: { id: { in: memberIds } },
        select: { id: true, handle: true, displayName: true }
    });

    const byId = new Map(members.map(member => [member.id, member]));

    return rows.map(row => ({
        id: row.id,
        key: row.key,
        name: row.name,
        description: row.description,
        userIds: row.userIds,
        conditions: row.conditions as FlagCohortDefinition["conditions"],
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        members: row.userIds.flatMap(id => byId.get(id) ?? []),
        usedBy: usedBy.get(row.key) ?? [],
    }));
}

function newSalt(): string {
    return randomBytes(8).toString("hex");
}

/** Splits `values` so no query gets more bind parameters than Postgres allows. */
function chunks<T>(values: T[], size = 5000): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < values.length; i += size)
        result.push(values.slice(i, i + size));

    return result;
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function experimentResults(row: db.FeatureFlag): Promise<FlagExperimentResults | null> {
    const goal = FlagExperimentGoalSchema.safeParse(row.experimentGoal);
    if (!goal.success || !row.experimentStartedAt)
        return null;

    const assignments = await database().experimentAssignment.findMany({
        where: { experiment: row.key },
        select: { userId: true, variant: true, createdAt: true }
    });

    const userIds = [...new Set(assignments.map(assignment => assignment.userId))];
    const since = assignments.reduce((min, assignment) => assignment.createdAt < min ? assignment.createdAt : min, new Date());
    const until = row.experimentEndedAt ?? undefined;

    const events = (await Promise.all(chunks(userIds).map(ids => database().lookoutDraftEvent.findMany({
        where: { ownerId: { in: ids }, kind: { in: ["created", "published"] }, createdAt: { gte: since, ...(until && { lte: until }) } },
        select: { ownerId: true, kind: true, createdAt: true, detail: true, actor: true, timelapseId: true }
    })))).flat();

    const publishedIds = events.flatMap(event => event.kind === "published" && event.timelapseId ? [event.timelapseId] : []);
    const desktopTimelapses = new Set((await Promise.all(chunks(publishedIds).map(ids => database().timelapse.findMany({
        where: { id: { in: ids }, recordedWith: "DESKTOP" },
        select: { id: true }
    })))).flat().map(timelapse => timelapse.id));

    const eventsByUser = Map.groupBy(events, event => event.ownerId);

    const isDesktopStart = (event: typeof events[number]) =>
        event.actor?.startsWith("desktop device") === true ||
        (typeof event.detail === "object" && event.detail !== null && !Array.isArray(event.detail) && event.detail["mode"] === "desktop");

    const GOAL_TESTS: Record<FlagExperimentGoal, (event: typeof events[number]) => boolean> = {
        "recording-started": event => event.kind === "created",
        "desktop-recording-started": event => event.kind === "created" && isDesktopStart(event),
        "timelapse-published": event => event.kind === "published",
        "desktop-timelapse-published": event => event.kind === "published" && event.timelapseId !== null && desktopTimelapses.has(event.timelapseId),
    };

    const goals = Object.keys(FLAG_EXPERIMENT_GOALS) as FlagExperimentGoal[];
    const variantOrder = (row.variants as { key: string }[]).map(variant => variant.key);
    for (const assignment of assignments) {
        if (!variantOrder.includes(assignment.variant))
            variantOrder.push(assignment.variant);
    }

    const tallies = new Map(variantOrder.map(variant => [variant, {
        exposures: 0,
        conversions: Object.fromEntries(goals.map(g => [g, 0])) as Record<FlagExperimentGoal, number>
    }]));

    const days = new Map<number, Record<string, number>>();

    for (const assignment of assignments) {
        const tally = tallies.get(assignment.variant)!;
        tally.exposures++;

        // Only what the user did after first seeing their variant counts.
        const after = (eventsByUser.get(assignment.userId) ?? []).filter(event => event.createdAt >= assignment.createdAt);
        for (const g of goals) {
            if (after.some(GOAL_TESTS[g]))
                tally.conversions[g]++;
        }

        const day = Math.floor(assignment.createdAt.getTime() / DAY_MS) * DAY_MS;
        const counts = days.get(day) ?? {};
        counts[assignment.variant] = (counts[assignment.variant] ?? 0) + 1;
        days.set(day, counts);
    }

    const control = tallies.get(variantOrder[0]);
    const variants: FlagVariantResult[] = variantOrder.map((variant, index) => {
        const tally = tallies.get(variant)!;
        const metrics = Object.fromEntries(goals.map(g => [g, conversionMetric(tally.conversions[g], tally.exposures)])) as FlagVariantResult["metrics"];

        if (index === 0 || !control)
            return { variant, exposures: tally.exposures, metrics, comparison: null };

        const controlRate = control.exposures === 0 ? 0 : control.conversions[goal.data] / control.exposures;
        const rate = metrics[goal.data].rate;

        return {
            variant,
            exposures: tally.exposures,
            metrics,
            comparison: {
                lift: controlRate === 0 ? null : (rate - controlRate) / controlRate,
                pValue: twoProportionPValue(control.conversions[goal.data], control.exposures, tally.conversions[goal.data], tally.exposures),
                chanceToBeatControl: chanceToBeat(control.conversions[goal.data], control.exposures, tally.conversions[goal.data], tally.exposures),
            }
        };
    });

    return {
        key: row.key,
        goal: goal.data,
        startedAt: row.experimentStartedAt.getTime(),
        endedAt: row.experimentEndedAt?.getTime() ?? null,
        variants,
        exposuresOverTime: [...days.entries()].toSorted(([a], [b]) => a - b).map(([day, counts]) => ({ day, counts })),
    };
}

export default os.router({
    list: os.list
        .use(authorize("admin.flags.list"))
        .handler(async () => {
            const [rows, cohortRows, exposures] = await Promise.all([
                database().featureFlag.findMany({ include: FLAG_INCLUDE, orderBy: { createdAt: "desc" } }),
                database().flagCohort.findMany({ orderBy: { name: "asc" } }),
                database().experimentAssignment.groupBy({ by: ["experiment"], _count: { _all: true } }),
            ]);

            const exposuresByKey = new Map(exposures.map(group => [group.experiment, group._count._all]));

            return apiOk({
                flags: rows.map(row => dtoFlag(row, exposuresByKey.get(row.key) ?? 0)),
                cohorts: await dtoCohorts(cohortRows),
            });
        }),

    history: os.history
        .use(authorize("admin.flags.history"))
        .handler(async (req) => {
            const { entity, key, page, pageSize } = req.input;
            const where: db.Prisma.FlagChangeWhereInput = {
                ...(entity && { entity }),
                ...(key && { entityKey: key }),
            };

            const [rows, total] = await Promise.all([
                database().flagChange.findMany({
                    where,
                    orderBy: { createdAt: "desc" },
                    skip: (page - 1) * pageSize,
                    take: pageSize,
                    include: { actor: { select: { id: true, handle: true, displayName: true } } },
                }),
                database().flagChange.count({ where }),
            ]);

            const entries: FlagChangeEntry[] = rows.map(row => ({
                id: row.id,
                createdAt: row.createdAt.getTime(),
                entity: row.entity === "cohort" ? "cohort" : "flag",
                entityKey: row.entityKey,
                action: row.action,
                actor: row.actor,
                before: row.before,
                after: row.after,
            }));

            return apiOk({ entries, total });
        }),

    save: os.save
        .use(authorize("admin.flags.save"))
        .handler(async (req) => {
            const { flag, create } = req.input;

            const problem = flagProblem(flag, await cohortKeys());
            if (problem)
                return apiErr("MISSING_PARAMS", problem);

            const existing = await database().featureFlag.findUnique({ where: { key: flag.key } });
            if (create && existing)
                return apiErr("NOT_MUTABLE", `A flag called ${flag.key} already exists.`);

            if (!create && !existing)
                return apiErr("NOT_FOUND", `There's no flag called ${flag.key}.`);

            const data = {
                description: flag.description,
                enabled: flag.enabled,
                variants: json(flag.variants),
                rules: json(flag.rules),
                experimentGoal: flag.experimentGoal,
                // Turning a flag into an experiment doesn't start it; turning one back into a flag ends it.
                ...(flag.experimentGoal === null && existing?.experimentStartedAt && !existing.experimentEndedAt && { experimentEndedAt: new Date() }),
            };

            await database().$transaction(async tx => {
                const row = existing
                    ? await tx.featureFlag.update({ where: { id: existing.id }, data })
                    : await tx.featureFlag.create({ data: { ...data, key: flag.key, salt: newSalt() } });

                await recordChange(tx, {
                    entity: "flag",
                    key: flag.key,
                    action: existing ? "updated" : "created",
                    actorId: req.context.user?.id ?? null,
                    before: existing ? snapshotOf(existing) : null,
                    after: snapshotOf(row),
                });
            });

            invalidateFlagDefinitions();
            logInfo(`Flag ${flag.key} ${existing ? "updated" : "created"} by ${req.context.user?.handle ?? "the console"}.`);
            return await flagResult(flag.key);
        }),

    archive: os.archive
        .use(authorize("admin.flags.archive"))
        .handler(async (req) => {
            const existing = await database().featureFlag.findUnique({ where: { key: req.input.key } });
            if (!existing)
                return apiErr("NOT_FOUND", `There's no flag called ${req.input.key}.`);

            await database().$transaction(async tx => {
                const row = await tx.featureFlag.update({
                    where: { id: existing.id },
                    data: {
                        archivedAt: req.input.archived ? new Date() : null,
                        ...(req.input.archived && { enabled: false }),
                        ...(req.input.archived && existing.experimentStartedAt && !existing.experimentEndedAt && { experimentEndedAt: new Date() }),
                    }
                });

                await recordChange(tx, {
                    entity: "flag",
                    key: existing.key,
                    action: req.input.archived ? "archived" : "restored",
                    actorId: req.context.user?.id ?? null,
                    before: snapshotOf(existing),
                    after: snapshotOf(row),
                });
            });

            invalidateFlagDefinitions();
            return await flagResult(existing.key);
        }),

    reshuffle: os.reshuffle
        .use(authorize("admin.flags.reshuffle"))
        .handler(async (req) => {
            const existing = await database().featureFlag.findUnique({ where: { key: req.input.key } });
            if (!existing)
                return apiErr("NOT_FOUND", `There's no flag called ${req.input.key}.`);

            await database().$transaction(async tx => {
                const row = await tx.featureFlag.update({ where: { id: existing.id }, data: { salt: newSalt() } });

                await recordChange(tx, {
                    entity: "flag",
                    key: existing.key,
                    action: "reshuffled",
                    actorId: req.context.user?.id ?? null,
                    before: snapshotOf(existing),
                    after: snapshotOf(row),
                });
            });

            invalidateFlagDefinitions();
            return await flagResult(existing.key);
        }),

    experiment: os.experiment
        .use(authorize("admin.flags.experiment"))
        .handler(async (req) => {
            const { key, action } = req.input;

            const existing = await database().featureFlag.findUnique({ where: { key } });
            if (!existing)
                return apiErr("NOT_FOUND", `There's no flag called ${key}.`);

            if (!existing.experimentGoal)
                return apiErr("NOT_MUTABLE", "Give the flag a goal first - that's what makes it an experiment.");

            const running = existing.experimentStartedAt !== null && existing.experimentEndedAt === null;

            if (action === "start" && running)
                return apiErr("NOT_MUTABLE", "The experiment is already running.");

            if (action === "end" && !running)
                return apiErr("NOT_MUTABLE", "The experiment isn't running.");

            if (action === "start" && existing.experimentEndedAt)
                return apiErr("NOT_MUTABLE", "The experiment has ended. Restart it to run it again from scratch.");

            await database().$transaction(async tx => {
                const data: db.Prisma.FeatureFlagUpdateInput =
                    action === "start" ? { experimentStartedAt: new Date(), experimentEndedAt: null } :
                    action === "end" ? { experimentEndedAt: new Date() } :
                    // A restart forgets who saw what, and reshuffles, so nobody carries their old variant over.
                    { experimentStartedAt: new Date(), experimentEndedAt: null, salt: newSalt() };

                if (action === "restart")
                    await tx.experimentAssignment.deleteMany({ where: { experiment: key } });

                const row = await tx.featureFlag.update({ where: { id: existing.id }, data });

                await recordChange(tx, {
                    entity: "flag",
                    key,
                    action: `experiment-${action}`,
                    actorId: req.context.user?.id ?? null,
                    before: snapshotOf(existing),
                    after: snapshotOf(row),
                });
            });

            invalidateFlagDefinitions();
            return await flagResult(key);
        }),

    setOverride: os.setOverride
        .use(authorize("admin.flags.setOverride"))
        .handler(async (req) => {
            const { key, value } = req.input;

            const flag = await database().featureFlag.findUnique({ where: { key } });
            if (!flag)
                return apiErr("NOT_FOUND", `There's no flag called ${key}.`);

            const user = await findUser(req.input.user);
            if (!user)
                return apiErr("NOT_FOUND", `There's no user ${req.input.user}.`);

            const variantKeys = (flag.variants as { key: string }[]).map(variant => variant.key);
            if (value !== null && value !== "on" && value !== "off" && !variantKeys.includes(value))
                return apiErr("MISSING_PARAMS", `Use on, off, or one of the flag's variants (${variantKeys.join(", ") || "it has none"}).`);

            await database().$transaction(async tx => {
                const before = await tx.flagOverride.findUnique({ where: { flagId_userId: { flagId: flag.id, userId: user.id } } });

                if (value === null)
                    await tx.flagOverride.deleteMany({ where: { flagId: flag.id, userId: user.id } });
                else
                    await tx.flagOverride.upsert({
                        where: { flagId_userId: { flagId: flag.id, userId: user.id } },
                        create: { flagId: flag.id, userId: user.id, value },
                        update: { value },
                    });

                await recordChange(tx, {
                    entity: "flag",
                    key,
                    action: value === null ? "override-removed" : "override-set",
                    actorId: req.context.user?.id ?? null,
                    before: before ? { userId: user.id, value: before.value } : null,
                    after: value === null ? null : { userId: user.id, value },
                });
            });

            invalidateFlagDefinitions();
            return await flagResult(key);
        }),

    saveCohort: os.saveCohort
        .use(authorize("admin.flags.saveCohort"))
        .handler(async (req) => {
            const { cohort, create } = req.input;

            for (const condition of cohort.conditions) {
                const problem = propertyConditionProblem(condition);
                if (problem)
                    return apiErr("MISSING_PARAMS", problem);
            }

            const requested = [...new Set(cohort.userIds.map(entry => entry.trim().replace(/^@/, "")))];
            const found = requested.length === 0 ? [] : await database().user.findMany({
                where: { OR: [{ id: { in: requested } }, { handle: { in: requested } }] },
                select: { id: true, handle: true }
            });

            const missing = requested.filter(entry => !found.some(user => user.id === entry || user.handle === entry));
            if (missing.length > 0)
                return apiErr("NOT_FOUND", `These users don't exist: ${missing.join(", ")}.`);

            const userIds = [...new Set(requested.map(entry => found.find(user => user.id === entry || user.handle === entry)!.id))];

            const existing = await database().flagCohort.findUnique({ where: { key: cohort.key } });
            if (create && existing)
                return apiErr("NOT_MUTABLE", `A cohort called ${cohort.key} already exists.`);

            if (!create && !existing)
                return apiErr("NOT_FOUND", `There's no cohort called ${cohort.key}.`);

            const data = { name: cohort.name, description: cohort.description, userIds, conditions: json(cohort.conditions) };
            const snapshot = (row: db.FlagCohort) => ({ name: row.name, description: row.description, userIds: row.userIds, conditions: row.conditions });

            const row = await database().$transaction(async tx => {
                const saved = existing
                    ? await tx.flagCohort.update({ where: { id: existing.id }, data })
                    : await tx.flagCohort.create({ data: { ...data, key: cohort.key } });

                await recordChange(tx, {
                    entity: "cohort",
                    key: cohort.key,
                    action: existing ? "updated" : "created",
                    actorId: req.context.user?.id ?? null,
                    before: existing ? snapshot(existing) : null,
                    after: snapshot(saved),
                });

                return saved;
            });

            invalidateFlagDefinitions();
            const [dto] = await dtoCohorts([row]);
            return apiOk(dto);
        }),

    deleteCohort: os.deleteCohort
        .use(authorize("admin.flags.deleteCohort"))
        .handler(async (req) => {
            const existing = await database().flagCohort.findUnique({ where: { key: req.input.key } });
            if (!existing)
                return apiErr("NOT_FOUND", `There's no cohort called ${req.input.key}.`);

            const flags = await database().featureFlag.findMany({ select: { key: true, rules: true } });
            const usedBy = cohortsUsedBy(flags).get(existing.key) ?? [];
            if (usedBy.length > 0)
                return apiErr("NOT_MUTABLE", `Still used by ${usedBy.join(", ")}. Take it out of their rules first.`);

            await database().$transaction(async tx => {
                await tx.flagCohort.delete({ where: { id: existing.id } });

                await recordChange(tx, {
                    entity: "cohort",
                    key: existing.key,
                    action: "deleted",
                    actorId: req.context.user?.id ?? null,
                    before: { name: existing.name, description: existing.description, userIds: existing.userIds, conditions: existing.conditions },
                    after: null,
                });
            });

            invalidateFlagDefinitions();
            return apiOk({});
        }),

    inspect: os.inspect
        .use(authorize("admin.flags.inspect"))
        .handler(async (req) => {
            const user = await findUser(req.input.user);
            if (!user)
                return apiErr("NOT_FOUND", `There's no user ${req.input.user}.`);

            const subject = { user, deviceId: null, properties: req.input.properties };
            const resolver = new SubjectProperties(subject);

            const properties: Record<string, PropertyValue> = {};
            for (const property of Object.keys(FLAG_PROPERTIES) as (keyof typeof FLAG_PROPERTIES)[])
                properties[property] = await resolver.get(property);

            const decisions = await decideAll(subject);

            return apiOk({
                user: { id: user.id, handle: user.handle, displayName: user.displayName },
                properties,
                flags: [...decisions].map(([key, decision]) => ({ key, value: decision.value, reason: decision.reason })),
            });
        }),

    results: os.results
        .use(authorize("admin.flags.results"))
        .handler(async (req) => {
            const row = await database().featureFlag.findUnique({ where: { key: req.input.key } });
            if (!row)
                return apiErr("NOT_FOUND", `There's no flag called ${req.input.key}.`);

            const results = await experimentResults(row);
            if (!results)
                return apiErr("NOT_MUTABLE", "This flag's experiment hasn't started.");

            return apiOk(results);
        }),
});
