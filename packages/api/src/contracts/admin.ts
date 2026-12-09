import { z } from "zod";
import { oc } from "@orpc/contract";

import { apiResult, LapseId, LapseDate, createResultSchema } from "@/common";
import { contract, NO_INPUT, NO_OUTPUT } from "@/internal";
import { ROUTER_TAGS } from "@/tags";
import { PermissionLevelSchema } from "@/contracts/user";
import { adminFlagsContract } from "@/contracts/flags";

export type ProgramKeyMetadata = z.infer<typeof ProgramKeyMetadataSchema>;
export const ProgramKeyMetadataSchema = z.object({
    id: z.uuid(),
    name: z.string().min(1).max(64),
    keyPrefix: z.string(),
    scopes: z.array(z.string()),
    createdBy: z.object({
        id: z.string(),
        handle: z.string(),
        displayName: z.string(),
    }),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    expiresAt: z.string(),
});

export type AdminEntity = z.infer<typeof AdminEntitySchema>;
export const AdminEntitySchema = z.enum(["user", "timelapse", "comment", "draftTimelapse", "lookoutDraft", "legacyTimelapse"]);

export type AdminFilterOperator = z.infer<typeof AdminFilterOperatorSchema>;
export const AdminFilterOperatorSchema = z.enum(["eq", "neq", "contains", "gt", "lt", "gte", "lte"]);

export type AdminFilter = z.infer<typeof AdminFilterSchema>;
export const AdminFilterSchema = z.object({
    field: z.string(),
    operator: AdminFilterOperatorSchema,
    value: z.string()
});

export type AdminSort = z.infer<typeof AdminSortSchema>;
export const AdminSortSchema = z.object({
    field: z.string(),
    direction: z.enum(["asc", "desc"])
});

export type AdminUserRow = z.infer<typeof AdminUserRowSchema>;
export const AdminUserRowSchema = z.object({
    id: LapseId,
    email: z.string(),
    handle: z.string(),
    displayName: z.string(),
    permissionLevel: PermissionLevelSchema,
    profilePictureUrl: z.string(),
    bio: z.string(),
    hackatimeId: z.string().nullable(),
    slackId: z.string().nullable(),
    createdAt: LapseDate,
    lastHeartbeat: LapseDate
});

export type AdminTimelapseRow = z.infer<typeof AdminTimelapseRowSchema>;
export const AdminTimelapseRowSchema = z.object({
    id: LapseId,
    name: z.string(),
    thumbnailUrl: z.string().nullable(),
    visibility: z.string(),
    duration: z.number(),
    ownerId: LapseId,
    ownerHandle: z.string(),
    hackatimeProject: z.string().nullable(),
    sourceDraftId: z.string().nullable(),
    createdAt: LapseDate,
    associatedJobId: z.string().nullable()
});

export type AdminCommentRow = z.infer<typeof AdminCommentRowSchema>;
export const AdminCommentRowSchema = z.object({
    id: LapseId,
    content: z.string(),
    authorId: LapseId,
    authorHandle: z.string(),
    timelapseId: LapseId,
    createdAt: LapseDate
});

export type AdminDraftTimelapseRow = z.infer<typeof AdminDraftTimelapseRowSchema>;
export const AdminDraftTimelapseRowSchema = z.object({
    id: LapseId,
    name: z.string().nullable(),
    description: z.string(),
    ownerId: LapseId,
    ownerHandle: z.string(),
    deviceId: z.string(),
    associatedTimelapseId: z.string().nullable(),
    createdAt: LapseDate,
    sessionsCount: z.number().int(),
    snapshotsCount: z.number().int()
});

export type AdminLookoutDraftRow = z.infer<typeof AdminLookoutDraftRowSchema>;
export const AdminLookoutDraftRowSchema = z.object({
    id: LapseId,
    ownerId: LapseId,
    ownerHandle: z.string(),
    createdAt: LapseDate,
    lookoutSessionId: z.string(),
    /** Lookout's own status for the session, or `null` if Lookout couldn't be reached. */
    lookoutStatus: z.string().nullable(),
    trackedSeconds: z.number().int().nullable(),
    hasVideo: z.boolean(),
    pendingName: z.string().nullable(),
    pendingAt: LapseDate.nullable()
});

export type AdminLegacyTimelapseRow = z.infer<typeof AdminLegacyTimelapseRowSchema>;
export const AdminLegacyTimelapseRowSchema = z.object({
    id: LapseId,
    name: z.string(),
    description: z.string(),
    primarySession: z.string(),
    deviceId: z.string(),
    ownerId: LapseId,
    ownerHandle: z.string(),
    isMigrated: z.boolean()
});

export const ADMIN_ENTITY_FIELDS = {
    user: {
        id: { label: "Lapse ID", kind: "string" as const, sortable: true },
        email: { label: "Email", kind: "string" as const, sortable: true, editable: true },
        handle: { label: "Handle", kind: "string" as const, sortable: true, editable: true },
        displayName: { label: "Display Name", kind: "string" as const, sortable: true, editable: true },
        permissionLevel: { label: "Permission Level", kind: "enum" as const, sortable: true, editable: true, enumValues: ["USER", "ADMIN", "ROOT"] },
        profilePictureUrl: { label: "Profile Picture URL", kind: "string" as const },
        bio: { label: "Bio", kind: "string" as const, editable: true },
        hackatimeId: { label: "Hackatime ID", kind: "string" as const, sortable: true },
        slackId: { label: "Slack ID", kind: "string" as const, sortable: true },
        createdAt: { label: "Created At", kind: "date" as const, sortable: true },
        lastHeartbeat: { label: "Last Recording", kind: "date" as const, sortable: true }
    },
    timelapse: {
        id: { label: "ID", kind: "string" as const, sortable: true },
        name: { label: "Name", kind: "string" as const, sortable: true, editable: true },
        visibility: { label: "Visibility", kind: "enum" as const, sortable: true, editable: true, enumValues: ["UNLISTED", "PUBLIC", "FAILED_PROCESSING"] },
        duration: { label: "Duration", kind: "number" as const, sortable: true },
        ownerId: { label: "Owner ID", kind: "string" as const, sortable: true },
        ownerHandle: { label: "Owner Handle", kind: "string" as const, sortable: true },
        hackatimeProject: { label: "Hackatime Project", kind: "string" as const, sortable: true },
        sourceDraftId: { label: "Source Draft ID", kind: "string" as const },
        createdAt: { label: "Created At", kind: "date" as const, sortable: true },
        associatedJobId: { label: "Associated Job ID", kind: "string" as const }
    },
    comment: {
        id: { label: "ID", kind: "string" as const, sortable: true },
        content: { label: "Content", kind: "string" as const, editable: true },
        authorId: { label: "Author ID", kind: "string" as const, sortable: true },
        authorHandle: { label: "Author Handle", kind: "string" as const, sortable: true },
        timelapseId: { label: "Timelapse ID", kind: "string" as const, sortable: true },
        createdAt: { label: "Created At", kind: "date" as const, sortable: true }
    },
    draftTimelapse: {
        id: { label: "ID", kind: "string" as const, sortable: true },
        name: { label: "Name", kind: "string" as const, sortable: true, editable: true },
        description: { label: "Description", kind: "string" as const, editable: true },
        ownerId: { label: "Owner ID", kind: "string" as const, sortable: true },
        ownerHandle: { label: "Owner Handle", kind: "string" as const, sortable: true },
        deviceId: { label: "Device ID", kind: "string" as const, sortable: true },
        associatedTimelapseId: { label: "Associated Timelapse ID", kind: "string" as const },
        createdAt: { label: "Created At", kind: "date" as const, sortable: true },
        sessionsCount: { label: "Sessions Count", kind: "number" as const, sortable: true },
        snapshotsCount: { label: "Snapshots Count", kind: "number" as const, sortable: true }
    },
    lookoutDraft: {
        id: { label: "ID", kind: "string" as const, sortable: true },
        ownerId: { label: "Owner ID", kind: "string" as const, sortable: true },
        ownerHandle: { label: "Owner Handle", kind: "string" as const, sortable: true },
        createdAt: { label: "Created At", kind: "date" as const, sortable: true },
        lookoutSessionId: { label: "Lookout Session ID", kind: "string" as const, sortable: true },
        lookoutStatus: { label: "Lookout Status", kind: "string" as const },
        trackedSeconds: { label: "Tracked Seconds", kind: "number" as const },
        hasVideo: { label: "Has Video", kind: "boolean" as const },
        pendingName: { label: "Pending Name", kind: "string" as const, sortable: true },
        pendingAt: { label: "Pending Since", kind: "date" as const, sortable: true }
    },
    legacyTimelapse: {
        id: { label: "ID", kind: "string" as const, sortable: true },
        name: { label: "Name", kind: "string" as const, sortable: true },
        description: { label: "Description", kind: "string" as const },
        primarySession: { label: "Primary Session", kind: "string" as const },
        deviceId: { label: "Device ID", kind: "string" as const, sortable: true },
        ownerId: { label: "Owner ID", kind: "string" as const, sortable: true },
        ownerHandle: { label: "Owner Handle", kind: "string" as const, sortable: true },
        isMigrated: { label: "Migrated", kind: "boolean" as const, sortable: true }
    }
} as const;

export const AdminListInputSchema = z.object({
    entity: AdminEntitySchema,
    filters: z.array(AdminFilterSchema).default([]),
    sort: AdminSortSchema.optional(),
    page: z.number().int().min(1).default(1),
    pageSize: z.number().int().min(1).max(100).default(25)
});

export const AdminListResultSchema = z.object({
    entity: AdminEntitySchema,
    rows: z.array(z.record(z.string(), z.unknown())),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1)
});

export const AdminUpdateInputSchema = z.object({
    entity: AdminEntitySchema,
    id: LapseId,
    changes: z.record(z.string(), z.unknown())
});

export const AdminUpdateResultSchema = z.object({
    entity: AdminEntitySchema,
    row: z.record(z.string(), z.unknown())
});

export type AdminSearchResult = z.infer<typeof AdminSearchResultSchema>;
export const AdminSearchResultSchema = z.object({
    entity: AdminEntitySchema,
    id: LapseId,
    displayText: z.string(),
    secondaryText: z.string().optional()
        .describe("What tells this result apart from others with the same name, usually the owner's handle."),
    imageUrl: z.string().nullable().optional()
        .describe("A profile picture or thumbnail for the result, when it has one.")
});

export const AdminSearchInputSchema = z.object({
    query: z.string().min(1).max(200)
});

export const AdminSearchOutputSchema = z.object({
    results: z.array(AdminSearchResultSchema)
});

export type AdminAuditValue = z.infer<typeof AdminAuditValueSchema>;
export const AdminAuditValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export type AdminAuditChanges = z.infer<typeof AdminAuditChangesSchema>;
export const AdminAuditChangesSchema = z.record(z.string(), z.object({
    from: AdminAuditValueSchema,
    to: AdminAuditValueSchema
}));

export type AdminAuditLogEntry = z.infer<typeof AdminAuditLogEntrySchema>;
export const AdminAuditLogEntrySchema = z.object({
    id: z.string(),
    actor: z.object({
        id: LapseId,
        handle: z.string(),
        displayName: z.string()
    }).nullable()
        .describe("The administrator that made the change. `null` for changes made from the server console, or by a since-deleted user."),
    entity: AdminEntitySchema,
    entityId: z.string(),
    targetLabel: z.string().nullable().optional()
        .describe("What the changed entity is called now - a user's handle, a timelapse's name - or `null` if it no longer exists."),
    changes: AdminAuditChangesSchema
        .describe("Every changed field, mapped to its previous and new value."),
    createdAt: LapseDate
});

export const AdminAuditLogInputSchema = z.object({
    entity: AdminEntitySchema.optional()
        .describe("Only returns changes made to this kind of entity."),
    entityId: z.string().optional()
        .describe("Only returns changes made to the entity with this ID."),
    permissionChangesOnly: z.boolean().default(false)
        .describe("Only returns changes to user permission levels."),
    page: z.number().int().min(1).default(1),
    pageSize: z.number().int().min(1).max(100).default(25)
});

export const AdminAuditLogResultSchema = z.object({
    entries: z.array(AdminAuditLogEntrySchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1)
});

export const adminRouterContract = oc.tag(ROUTER_TAGS.admin).router({
    auditLog: contract("POST", "/admin/auditLog")
        .route({ description: "Lists changes made by administrators, newest first. Requires administrator permissions and an `elevated` grant." })
        .input(AdminAuditLogInputSchema)
        .output(createResultSchema(AdminAuditLogResultSchema)),

    stats: contract("GET", "/admin/stats")
        .route({ description: "Returns aggregate statistics for the admin dashboard. Requires administrator permissions and an `elevated` grant." })
        .input(NO_INPUT)
        .output(apiResult({
            totalLoggedSeconds: z.number().nonnegative(),
            totalProjects: z.number().int().nonnegative(),
            totalUsers: z.number().int().nonnegative()
        })),

    list: contract("POST", "/admin/list")
        .route({ description: "Lists entities with filtering, sorting, and pagination. Requires administrator permissions and an `elevated` grant." })
        .input(AdminListInputSchema)
        .output(createResultSchema(AdminListResultSchema)),

    update: contract("PATCH", "/admin/update")
        .route({ description: "Updates a single entity record. Requires administrator permissions and an `elevated` grant. Permission level changes require ROOT." })
        .input(AdminUpdateInputSchema)
        .output(createResultSchema(AdminUpdateResultSchema)),

    search: contract("POST", "/admin/search")
        .route({ description: "Searches every entity by ID, name, handle, email or Slack ID, best matches first. Requires administrator permissions and an `elevated` grant." })
        .input(AdminSearchInputSchema)
        .output(createResultSchema(AdminSearchOutputSchema)),

    export: contract("POST", "/admin/export")
        .route({ description: "Exports the raw database record for the given entity. Requires administrator permissions and an `elevated` grant." })
        .input(z.object({
            entity: AdminEntitySchema,
            id: LapseId
        }))
        .output(apiResult({
            data: z.record(z.string(), z.unknown())
        })),

    recalculateDurations: contract("POST", "/admin/recalculateDurations")
        .route({ description: "Recalculates the duration of timelapses that have no compiled video (`s3Key` is null) from their snapshots. Timelapses with a compiled video are skipped because their duration is derived from the video. Requires administrator permissions and an `elevated` grant." })
        .input(NO_INPUT)
        .output(apiResult({
            updated: z.number().int().nonnegative()
        })),

    resyncHackatime: contract("POST", "/admin/resyncHackatime")
        .route({ description: "Re-pushes Hackatime heartbeats for timelapses created within a window, for recovering from a Hackatime outage. Only affects timelapses that have a Hackatime project set. Hackatime discards heartbeats it already holds, so timelapses that synced normally are left untouched. Requires administrator permissions and an `elevated` grant." })
        .input(
            z.object({
                id: LapseId.optional()
                    .describe("Resyncs only this timelapse. Takes precedence over the window."),

                from: LapseDate.optional()
                    .describe("Start of the window, matched against the timelapse's creation date."),

                to: LapseDate.optional()
                    .describe("End of the window, matched against the timelapse's creation date."),

                dryRun: z.boolean().default(true)
                    .describe("When set, reports how many timelapses match without contacting Hackatime."),

                limit: z.number().int().positive().max(500).default(100)
                    .describe("The maximum number of timelapses to process in one request."),

                after: LapseId.optional()
                    .describe("Continues after this timelapse ID, using the `nextCursor` of a previous response."),
            })
        )
        .output(apiResult({
            scanned: z.number().int().nonnegative(),
            pushed: z.number().int().nonnegative(),
            failed: z.number().int().nonnegative(),
            sampleIds: z.array(LapseId),
            nextCursor: LapseId.nullable(),
            rateLimited: z.boolean()
        })),

    programKey: {
        create: contract()
            .route({ description: "Creates a new program key. The raw key is only returned with this response or when rotating. Requires ROOT access." })
            .input(
                z.object({
                    name: z.string().min(1).max(64)
                        .describe("A human-readable name for the key."),

                    scopes: z.array(z.string())
                        .describe("The scopes to grant to this key."),

                    expiresAt: z.number()
                        .describe("Expiration timestamp in milliseconds since Unix epoch. Must be within 1 year from now."),
                })
            )
            .output(
                apiResult({
                    key: ProgramKeyMetadataSchema
                        .describe("The created program key metadata."),

                    rawKey: z.string()
                        .describe("The raw program key — this will only be shown once."),
                })
            ),

        list: contract()
            .route({ description: "Lists all program keys. Requires ROOT access." })
            .input(NO_INPUT)
            .output(
                apiResult({
                    keys: z.array(ProgramKeyMetadataSchema),
                })
            ),

        rotate: contract()
            .route({ description: "Rotates a program key, generating a new raw key. The old key is immediately invalidated. Requires ROOT access." })
            .input(
                z.object({
                    id: z.uuid()
                        .describe("The ID of the program key to rotate."),
                })
            )
            .output(
                apiResult({
                    key: ProgramKeyMetadataSchema
                        .describe("The updated program key metadata."),

                    rawKey: z.string()
                        .describe("The new raw program key — this will only be shown once."),
                })
            ),

        revoke: contract()
            .route({ description: "Revokes a program key, permanently disabling it. Requires ROOT access." })
            .input(
                z.object({
                    id: z.uuid()
                        .describe("The ID of the program key to revoke."),
                })
            )
            .output(NO_OUTPUT),

        update: contract()
            .route({ description: "Updates the name and/or scopes of an existing program key. Requires ROOT access." })
            .input(
                z.object({
                    id: z.uuid()
                        .describe("The ID of the program key to update."),

                    name: z.string().min(1).max(64).optional()
                        .describe("The new name for this key."),
                        
                    scopes: z.array(z.string()).optional()
                        .describe("The new set of scopes for this key."),
                })
            )
            .output(
                apiResult({
                    key: ProgramKeyMetadataSchema,
                })
            ),
    },

    flags: adminFlagsContract
});
