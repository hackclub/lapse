import { z } from "zod";
import { oc } from "@orpc/contract";

import { apiResult, createResultSchema, LapseDate, LapseId } from "@/common";
import { contract, NO_INPUT } from "@/internal";
import { ROUTER_TAGS } from "@/tags";

/**
 * Feature flags and experiments. A flag is evaluated for a *subject* - a signed-in user, or a browser that isn't
 * signed in, known by a random device ID - against its rules, and comes out either off or with a value: `true` for a
 * plain flag, or the key of one of its variants. See `docs/feature-flags.md`.
 */

export type FlagKey = z.infer<typeof FlagKeySchema>;
export const FlagKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "Use lowercase letters, digits and dashes.");

export type FlagVariantKey = z.infer<typeof FlagVariantKeySchema>;
export const FlagVariantKeySchema = z.string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "Use lowercase letters, digits and dashes.")
    .refine(key => key !== "on" && key !== "off", "`on` and `off` are reserved.");

/** A flag's value for a subject it's on for: `true` for a plain flag, or the key of the variant they got. */
export type FlagValue = z.infer<typeof FlagValueSchema>;
export const FlagValueSchema = z.union([z.literal(true), z.string()]);

export type FlagPlatform = z.infer<typeof FlagPlatformSchema>;
export const FlagPlatformSchema = z.enum(["windows", "macos", "linux", "chromeos", "android", "ios", "other"]);

export type FlagBrowser = z.infer<typeof FlagBrowserSchema>;
export const FlagBrowserSchema = z.enum(["chrome", "edge", "firefox", "safari", "other"]);

type FlagPropertyDefinition = {
    label: string;
    kind: "string" | "number" | "boolean" | "date" | "enum";
    values?: readonly string[];
    /** `client` properties are reported by the browser, so anybody can claim any value for them. Never gate anything that matters on one. */
    source: "server" | "client";
};

/**
 * Everything a rule can test. Server properties come from the database and can't be faked; client properties are
 * whatever the browser says.
 */
export const FLAG_PROPERTIES = {
    userId: { label: "User ID", kind: "string", source: "server" },
    handle: { label: "Handle", kind: "string", source: "server" },
    email: { label: "Email", kind: "string", source: "server" },
    permissionLevel: { label: "Permission level", kind: "enum", values: ["USER", "ADMIN", "ROOT"], source: "server" },
    signedIn: { label: "Signed in", kind: "boolean", source: "server" },
    createdAt: { label: "Signed up", kind: "date", source: "server" },
    hackatimeLinked: { label: "Hackatime linked", kind: "boolean", source: "server" },
    slackLinked: { label: "Slack linked", kind: "boolean", source: "server" },
    desktopPaired: { label: "Desktop app paired", kind: "boolean", source: "server" },
    hackatimeRestricted: { label: "Restricted on Hackatime", kind: "boolean", source: "server" },
    timelapseCount: { label: "Published timelapses", kind: "number", source: "server" },
    platform: { label: "Platform", kind: "enum", values: FlagPlatformSchema.options, source: "client" },
    browser: { label: "Browser", kind: "enum", values: FlagBrowserSchema.options, source: "client" },
} as const satisfies Record<string, FlagPropertyDefinition>;

export type FlagProperty = keyof typeof FLAG_PROPERTIES;
export const FlagPropertySchema = z.enum(Object.keys(FLAG_PROPERTIES) as [FlagProperty, ...FlagProperty[]]);

export type FlagOperator = z.infer<typeof FlagOperatorSchema>;
export const FlagOperatorSchema = z.enum([
    "is", "isNot",
    "in", "notIn",
    "contains", "notContains",
    "gt", "lt",
    "before", "after",
    "isSet", "isNotSet",
]);

export const FLAG_OPERATOR_LABELS: Record<FlagOperator, string> = {
    is: "is",
    isNot: "is not",
    in: "is one of",
    notIn: "is none of",
    contains: "contains",
    notContains: "doesn't contain",
    gt: "is more than",
    lt: "is less than",
    before: "is before",
    after: "is after",
    isSet: "is set",
    isNotSet: "is not set",
};

/** Which operators make sense for each kind of property. */
export const FLAG_OPERATORS_BY_KIND: Record<FlagPropertyDefinition["kind"], readonly FlagOperator[]> = {
    string: ["is", "isNot", "in", "notIn", "contains", "notContains", "isSet", "isNotSet"],
    enum: ["is", "isNot", "in", "notIn", "isSet", "isNotSet"],
    number: ["is", "isNot", "gt", "lt", "isSet", "isNotSet"],
    boolean: ["is", "isNot", "isSet", "isNotSet"],
    date: ["before", "after", "isSet", "isNotSet"],
};

export type FlagConditionValue = z.infer<typeof FlagConditionValueSchema>;
export const FlagConditionValueSchema = z.union([z.string().max(500), z.number(), z.boolean(), z.array(z.string().max(500)).max(1000)]).nullable();

export type FlagPropertyCondition = z.infer<typeof FlagPropertyConditionSchema>;
export const FlagPropertyConditionSchema = z.object({
    type: z.literal("property"),
    property: FlagPropertySchema,
    operator: FlagOperatorSchema,
    value: FlagConditionValueSchema.default(null)
        .describe("A string, number or boolean for most operators, a list of strings for `in` and `notIn`, a timestamp in milliseconds for `before` and `after`, and nothing for `isSet` and `isNotSet`."),
});

export type FlagCohortCondition = z.infer<typeof FlagCohortConditionSchema>;
export const FlagCohortConditionSchema = z.object({
    type: z.literal("cohort"),
    cohort: FlagKeySchema,
    negate: z.boolean().default(false),
});

export type FlagCondition = z.infer<typeof FlagConditionSchema>;
export const FlagConditionSchema = z.discriminatedUnion("type", [FlagPropertyConditionSchema, FlagCohortConditionSchema]);

export type FlagRule = z.infer<typeof FlagRuleSchema>;
export const FlagRuleSchema = z.object({
    id: z.string().min(1).max(64),
    description: z.string().max(200).default(""),
    conditions: z.array(FlagConditionSchema).max(20)
        .describe("All of them must hold. An empty list matches everybody."),
    rollout: z.number().min(0).max(100)
        .describe("The percentage of matching subjects the rule takes. The same subjects stay in as it grows."),
    variant: FlagVariantKeySchema.nullable().default(null)
        .describe("Gives everybody this rule takes one variant. `null` splits them by the flag's weights."),
});

export type FlagVariant = z.infer<typeof FlagVariantSchema>;
export const FlagVariantSchema = z.object({
    key: FlagVariantKeySchema,
    weight: z.number().int().min(0).max(1000),
});

export type FlagExperimentGoal = z.infer<typeof FlagExperimentGoalSchema>;
export const FlagExperimentGoalSchema = z.enum(["recording-started", "desktop-recording-started", "timelapse-published", "desktop-timelapse-published"]);

export const FLAG_EXPERIMENT_GOALS: Record<FlagExperimentGoal, string> = {
    "recording-started": "Started a recording",
    "desktop-recording-started": "Started a recording in the desktop app",
    "timelapse-published": "Published a timelapse",
    "desktop-timelapse-published": "Published a desktop recording",
};

export type FlagDefinition = z.infer<typeof FlagDefinitionSchema>;
export const FlagDefinitionSchema = z.object({
    key: FlagKeySchema,
    description: z.string().max(2000).default(""),
    enabled: z.boolean(),
    variants: z.array(FlagVariantSchema).max(20)
        .describe("Empty for a plain on/off flag. The first variant is the control."),
    rules: z.array(FlagRuleSchema).max(50),
    experimentGoal: FlagExperimentGoalSchema.nullable()
        .describe("Makes the flag an experiment. Exposures are only recorded, and variants only kept, while it runs."),
});

export type FlagOverrideEntry = z.infer<typeof FlagOverrideEntrySchema>;
export const FlagOverrideEntrySchema = z.object({
    user: z.object({ id: LapseId, handle: z.string(), displayName: z.string() }),
    value: z.string()
        .describe("`on`, `off`, or a variant key."),
    createdAt: LapseDate,
});

export type FeatureFlag = z.infer<typeof FeatureFlagSchema>;
export const FeatureFlagSchema = FlagDefinitionSchema.extend({
    id: z.string(),
    createdAt: LapseDate,
    updatedAt: LapseDate,
    archivedAt: LapseDate.nullable(),
    experimentStartedAt: LapseDate.nullable(),
    experimentEndedAt: LapseDate.nullable(),
    overrides: z.array(FlagOverrideEntrySchema),
    exposures: z.number().int().nonnegative()
        .describe("How many users have been exposed to the experiment since it started."),
});

export type FlagCohortDefinition = z.infer<typeof FlagCohortDefinitionSchema>;
export const FlagCohortDefinitionSchema = z.object({
    key: FlagKeySchema,
    name: z.string().min(1).max(100),
    description: z.string().max(2000).default(""),
    userIds: z.array(z.string().min(1).max(100)).max(10_000)
        .describe("Members by user ID. Handles are accepted on input, and saved as the IDs they belong to."),
    conditions: z.array(FlagPropertyConditionSchema).max(20)
        .describe("Somebody matching all of these is in the cohort too. Empty means only `userIds` are."),
});

export type FlagCohort = z.infer<typeof FlagCohortSchema>;
export const FlagCohortSchema = FlagCohortDefinitionSchema.extend({
    id: z.string(),
    createdAt: LapseDate,
    updatedAt: LapseDate,
    members: z.array(z.object({ id: LapseId, handle: z.string(), displayName: z.string() }))
        .describe("The users in `userIds` that still exist."),
    usedBy: z.array(FlagKeySchema)
        .describe("The flags whose rules mention this cohort."),
});

export type FlagChangeEntry = z.infer<typeof FlagChangeEntrySchema>;
export const FlagChangeEntrySchema = z.object({
    id: z.string(),
    createdAt: LapseDate,
    entity: z.enum(["flag", "cohort"]),
    entityKey: z.string(),
    action: z.string(),
    actor: z.object({ id: LapseId, handle: z.string(), displayName: z.string() }).nullable(),
    before: z.unknown(),
    after: z.unknown(),
});

export type FlagEvaluationReason = z.infer<typeof FlagEvaluationReasonSchema>;
export const FlagEvaluationReasonSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("disabled") }),
    z.object({ kind: z.literal("archived") }),
    z.object({ kind: z.literal("override") }),
    z.object({ kind: z.literal("sticky"), since: LapseDate }),
    z.object({ kind: z.literal("rule"), ruleId: z.string(), bucket: z.number() }),
    z.object({ kind: z.literal("outOfRollout"), ruleId: z.string(), bucket: z.number(), rollout: z.number() }),
    z.object({ kind: z.literal("noMatch") }),
]);

export type FlagInspection = z.infer<typeof FlagInspectionSchema>;
export const FlagInspectionSchema = z.object({
    key: FlagKeySchema,
    value: FlagValueSchema.nullable(),
    reason: FlagEvaluationReasonSchema,
});

export type FlagMetric = z.infer<typeof FlagMetricSchema>;
export const FlagMetricSchema = z.object({
    conversions: z.number().int().nonnegative(),
    rate: z.number(),
    /** The 95% Wilson interval around `rate`. */
    low: z.number(),
    high: z.number(),
});

export type FlagVariantResult = z.infer<typeof FlagVariantResultSchema>;
export const FlagVariantResultSchema = z.object({
    variant: z.string(),
    exposures: z.number().int().nonnegative(),
    metrics: z.record(FlagExperimentGoalSchema, FlagMetricSchema),
    /** Against the control (the first variant), on the experiment's goal. `null` for the control itself. */
    comparison: z.object({
        lift: z.number().nullable()
            .describe("Relative change in conversion rate. `null` when the control converted nobody."),
        pValue: z.number()
            .describe("Two-sided, from a two-proportion z-test."),
        chanceToBeatControl: z.number()
            .describe("The posterior probability the variant converts better, from Beta(1, 1) priors."),
    }).nullable(),
});

export type FlagExperimentResults = z.infer<typeof FlagExperimentResultsSchema>;
export const FlagExperimentResultsSchema = z.object({
    key: FlagKeySchema,
    goal: FlagExperimentGoalSchema,
    startedAt: LapseDate,
    endedAt: LapseDate.nullable(),
    variants: z.array(FlagVariantResultSchema),
    exposuresOverTime: z.array(z.object({ day: LapseDate, counts: z.record(z.string(), z.number().int()) }))
        .describe("New exposures per variant per UTC day."),
});

export type FlagSubjectInput = z.infer<typeof FlagSubjectInputSchema>;
export const FlagSubjectInputSchema = z.object({
    deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
        .describe("A random ID the client keeps for as long as it can. Subjects that aren't signed in are bucketed by it."),
    properties: z.object({
        platform: FlagPlatformSchema.optional(),
        browser: FlagBrowserSchema.optional(),
    }).default({}),
});

export const flagsRouterContract = oc.tag(ROUTER_TAGS.flags).router({
    evaluate: contract("POST", "/flags/evaluate")
        .route({ description: "Evaluates every flag for the caller. Only the flags that are on for them are returned; what decided it never is." })
        .input(FlagSubjectInputSchema)
        .output(apiResult({
            flags: z.record(FlagKeySchema, FlagValueSchema)
        })),

    expose: contract("POST", "/flags/expose")
        .route({ description: "Records that the caller has seen the thing an experiment changes, and returns their variant. The first exposure fixes the variant for as long as the experiment runs." })
        .input(FlagSubjectInputSchema.extend({ key: FlagKeySchema }))
        .output(apiResult({
            value: FlagValueSchema.nullable()
        })),
});

export const adminFlagsContract = {
    list: contract()
        .route({ description: "Lists every flag and cohort. Requires administrator permissions and an `elevated` grant." })
        .input(NO_INPUT)
        .output(apiResult({
            flags: z.array(FeatureFlagSchema),
            cohorts: z.array(FlagCohortSchema),
        })),

    history: contract()
        .route({ description: "Lists changes made to a flag or cohort, newest first. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({
            entity: z.enum(["flag", "cohort"]).optional(),
            key: z.string().optional(),
            page: z.number().int().min(1).default(1),
            pageSize: z.number().int().min(1).max(100).default(25),
        }))
        .output(apiResult({
            entries: z.array(FlagChangeEntrySchema),
            total: z.number().int().nonnegative(),
        })),

    save: contract()
        .route({ description: "Creates or updates a flag. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({
            flag: FlagDefinitionSchema,
            create: z.boolean()
                .describe("`true` to create a new flag, refusing if the key is taken; `false` to update an existing one."),
        }))
        .output(createResultSchema(FeatureFlagSchema)),

    archive: contract()
        .route({ description: "Archives a flag, turning it off for everyone, or restores it. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ key: FlagKeySchema, archived: z.boolean() }))
        .output(createResultSchema(FeatureFlagSchema)),

    reshuffle: contract()
        .route({ description: "Gives a flag a new salt, so a different set of subjects falls inside each rollout. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ key: FlagKeySchema }))
        .output(createResultSchema(FeatureFlagSchema)),

    experiment: contract()
        .route({ description: "Starts, ends or restarts a flag's experiment. Restarting forgets every exposure, so everybody is bucketed afresh. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ key: FlagKeySchema, action: z.enum(["start", "end", "restart"]) }))
        .output(createResultSchema(FeatureFlagSchema)),

    setOverride: contract()
        .route({ description: "Pins a user to a value of a flag, or removes the pin. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({
            key: FlagKeySchema,
            user: z.string().min(1).max(100)
                .describe("A user ID or handle."),
            value: z.string().nullable()
                .describe("`on`, `off`, a variant key, or `null` to remove the override."),
        }))
        .output(createResultSchema(FeatureFlagSchema)),

    saveCohort: contract()
        .route({ description: "Creates or updates a cohort. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ cohort: FlagCohortDefinitionSchema, create: z.boolean() }))
        .output(createResultSchema(FlagCohortSchema)),

    deleteCohort: contract()
        .route({ description: "Deletes a cohort no flag uses. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ key: FlagKeySchema }))
        .output(apiResult({})),

    inspect: contract()
        .route({ description: "Shows what every flag is for a user, and why. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({
            user: z.string().min(1).max(100)
                .describe("A user ID or handle."),
            properties: FlagSubjectInputSchema.shape.properties,
        }))
        .output(apiResult({
            user: z.object({ id: LapseId, handle: z.string(), displayName: z.string() }),
            properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
            flags: z.array(FlagInspectionSchema),
        })),

    results: contract()
        .route({ description: "Returns an experiment's results so far. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({ key: FlagKeySchema }))
        .output(createResultSchema(FlagExperimentResultsSchema)),
};
