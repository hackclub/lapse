import { implement } from "@orpc/server";
import { adminRouterContract, AdminAuditChangesSchema, AdminEntitySchema, ADMIN_ENTITY_FIELDS, getAllProgramKeyScopes, type AdminEntity, type AdminFilter, type AdminFilterOperator, type AdminSort, type AdminUserRow, type AdminTimelapseRow, type AdminCommentRow, type AdminDraftTimelapseRow, type AdminLookoutDraftRow, type AdminLegacyTimelapseRow, type AdminSearchResult, type ProgramKeyMetadata } from "@hackclub/lapse-api";
import { match } from "@hackclub/lapse-shared";

import { type Context, logMiddleware } from "@/router.js";
import { authorize } from "@/policies.js";
import { apiErr, apiOk } from "@/common.js";
import { database } from "@/db.js";
import { isAdmin } from "@/ownership.js";
import { env } from "@/env.js";
import { logError, logInfo } from "@/logging.js";
import { HackatimeApiError } from "@/hackatime.js";
import * as lookout from "@/lookout.js";
import { generateProgramKey, extractProgramKeyPrefix, hashServiceSecret } from "@/oauth.js";
import { durationBySnapshots, hackatimeApiKeyFor, syncTimelapseWithHackatime } from "@/routers/timelapse.js";
import { diffAuditedFields, findAuditedEntity, recordAdminChange, type AuditClient } from "@/adminAudit.js";
import { notifyTimelapseChanged } from "@/changeWebhook.js";
import adminFlags from "@/routers/adminFlags.js";

import * as db from "@/generated/prisma/client.js";
import { SECRET_COLUMNS, withoutSecrets } from "@/secrets.js";
import type * as safe from "@/secrets.js";

const os = implement(adminRouterContract)
    .$context<Context>()
    .use(logMiddleware);

type FieldKind = "string" | "number" | "date" | "enum" | "boolean";

type FieldDefs = Record<string, {
    label: string;
    kind: FieldKind;
    sortable?: boolean;
    editable?: boolean;
    enumValues?: readonly string[];
}>;

function getFieldDefs(entity: AdminEntity): FieldDefs {
    return ADMIN_ENTITY_FIELDS[entity] as FieldDefs;
}

function buildOperatorCondition(field: string, operator: AdminFilterOperator, value: unknown, containsValue: unknown = value): Record<string, unknown> {
    return match(operator, {
        "eq": { [field]: value },
        "neq": { [field]: { not: value } },
        "contains": { [field]: containsValue },
        "gt": { [field]: { gt: value } },
        "lt": { [field]: { lt: value } },
        "gte": { [field]: { gte: value } },
        "lte": { [field]: { lte: value } }
    });
}

function buildFilterCondition(field: string, operator: AdminFilterOperator, value: string, kind: FieldKind): Record<string, unknown> {
    return (
        kind === "date" ? buildOperatorCondition(field, operator, new Date(Number.parseInt(value, 10))) :
        kind === "number" ? buildOperatorCondition(field, operator, Number.parseFloat(value)) :
        kind === "boolean" ? buildOperatorCondition(field, operator, value === "true") :
        buildOperatorCondition(field, operator, value, { contains: value, mode: "insensitive" })
    );
}

const JOIN_FIELD_MAP: Record<string, { relation: string; field: string }> = {
    ownerHandle: { relation: "owner", field: "handle" },
    authorHandle: { relation: "author", field: "handle" }
};

function buildWhere(filters: AdminFilter[], fieldDefs: FieldDefs): Record<string, unknown> {
    if (filters.length === 0)
        return {};

    const conditions: Record<string, unknown>[] = [];

    for (const filter of filters) {
        const def = fieldDefs[filter.field];
        if (!def)
            continue;

        const joinInfo = JOIN_FIELD_MAP[filter.field];
        if (joinInfo) {
            const condition = buildFilterCondition(joinInfo.field, filter.operator, filter.value, def.kind);
            conditions.push({ [joinInfo.relation]: condition });
        }
        else {
            conditions.push(buildFilterCondition(filter.field, filter.operator, filter.value, def.kind));
        }
    }

    if (conditions.length === 0)
        return {};

    if (conditions.length === 1)
        return conditions[0];

    return { AND: conditions };
}

function buildOrderBy(sort: AdminSort | undefined, fieldDefs: FieldDefs): Record<string, unknown> | undefined {
    if (!sort)
        return undefined;

    const def = fieldDefs[sort.field];
    if (!def || !def.sortable)
        return undefined;

    if (sort.field === "sessionsCount" || sort.field === "snapshotsCount")
        return undefined;

    const joinInfo = JOIN_FIELD_MAP[sort.field];
    if (joinInfo)
        return { [joinInfo.relation]: { [joinInfo.field]: sort.direction } };

    return { [sort.field]: sort.direction };
}

function sortDraftTimelapseRows(rows: AdminDraftTimelapseRow[], sort: AdminSort | undefined): AdminDraftTimelapseRow[] {
    if (!sort)
        return rows;

    if (sort.field !== "sessionsCount" && sort.field !== "snapshotsCount")
        return rows;

    const sortField: "sessionsCount" | "snapshotsCount" = sort.field;
    const direction = sort.direction === "asc" ? 1 : -1;

    return [...rows].sort((left, right) => {
        const leftValue = left[sortField];
        const rightValue = right[sortField];

        if (leftValue !== rightValue)
            return (leftValue - rightValue) * direction;

        return right.createdAt - left.createdAt;
    });
}

function dtoAdminUser(entity: safe.User): AdminUserRow {
    return {
        id: entity.id,
        email: entity.email,
        handle: entity.handle,
        displayName: entity.displayName,
        permissionLevel: entity.permissionLevel,
        profilePictureUrl: entity.profilePictureUrl,
        bio: entity.bio,
        hackatimeId: entity.hackatimeId,
        slackId: entity.slackId,
        createdAt: entity.createdAt.getTime(),
        lastHeartbeat: entity.lastHeartbeat.getTime()
    };
}

function dtoAdminTimelapse(entity: safe.Timelapse & { owner: safe.User }): AdminTimelapseRow {
    return {
        id: entity.id,
        name: entity.name,
        thumbnailUrl: entity.thumbnailS3Key == null ? null : `${env.S3_PUBLIC_URL_PUBLIC}/${entity.thumbnailS3Key}`,
        visibility: entity.visibility,
        duration: entity.duration,
        ownerId: entity.ownerId,
        ownerHandle: entity.owner.handle,
        hackatimeProject: entity.hackatimeProject,
        sourceDraftId: entity.sourceDraftId,
        createdAt: entity.createdAt.getTime(),
        associatedJobId: entity.associatedJobId
    };
}

function dtoAdminComment(entity: db.Comment & { author: safe.User }): AdminCommentRow {
    return {
        id: entity.id,
        content: entity.content,
        authorId: entity.authorId,
        authorHandle: entity.author.handle,
        timelapseId: entity.timelapseId,
        createdAt: entity.createdAt.getTime()
    };
}

function dtoAdminDraftTimelapse(entity: db.DraftTimelapse & { owner: safe.User }): AdminDraftTimelapseRow {
    return {
        id: entity.id,
        name: entity.name,
        description: entity.description,
        ownerId: entity.ownerId,
        ownerHandle: entity.owner.handle,
        deviceId: entity.deviceId,
        associatedTimelapseId: entity.associatedTimelapseId,
        createdAt: entity.createdAt.getTime(),
        sessionsCount: entity.sessions.length,
        snapshotsCount: entity.snapshots.length
    };
}

/**
 * Lookout draft rows carry the session's live state, since the draft itself is only a pointer and "does this
 * recording still exist, and is it compiled?" is the question an admin opening this table is asking.
 */
async function dtoAdminLookoutDraft(entity: safe.DraftLookoutTimelapse & { owner: safe.User }): Promise<AdminLookoutDraftRow> {
    let lookoutStatus: string | null = null;
    let trackedSeconds: number | null = null;
    let hasVideo = false;

    try {
        const session = await lookout.getSession(entity.lookoutSessionId);
        lookoutStatus = session.session.status;
        trackedSeconds = session.trackedSeconds;
        hasVideo = session.session.videoUrl !== null;
    }
    catch (err) {
        logError("Couldn't read a Lookout session for the admin panel.", { err, draftId: entity.id });
    }

    return {
        id: entity.id,
        ownerId: entity.ownerId,
        ownerHandle: entity.owner.handle,
        createdAt: entity.createdAt.getTime(),
        lookoutSessionId: entity.lookoutSessionId,
        lookoutStatus,
        trackedSeconds,
        hasVideo,
        pendingName: entity.pendingName,
        pendingAt: entity.pendingAt?.getTime() ?? null
    };
}

function dtoAdminLegacyTimelapse(entity: db.LegacyUnpublishedTimelapse & { owner: safe.User }): AdminLegacyTimelapseRow {
    return {
        id: entity.id,
        name: entity.name,
        description: entity.description,
        primarySession: entity.primarySession,
        deviceId: entity.deviceId,
        ownerId: entity.ownerId,
        ownerHandle: entity.owner.handle,
        isMigrated: entity.isMigrated
    };
}

interface EntityConfig {
    list: (where: Record<string, unknown>, sort: AdminSort | undefined, orderBy: Record<string, unknown> | undefined, skip: number, take: number) => Promise<Record<string, unknown>[]>;
    count: (where: Record<string, unknown>) => Promise<number>;
    update: (tx: AuditClient, id: string, changes: Record<string, unknown>, caller: safe.User) => Promise<Record<string, unknown> | null>;
}

const EDITABLE_USER_FIELDS = new Set(["email", "handle", "displayName", "bio", "hackatimeId", "slackId", "permissionLevel"]);
const ROOT_ONLY_USER_FIELDS = ["permissionLevel", "email", "hackatimeId", "slackId"];
const EDITABLE_TIMELAPSE_FIELDS = new Set(["name", "description", "visibility", "hackatimeProject"]);
const EDITABLE_COMMENT_FIELDS = new Set(["content"]);
const EDITABLE_DRAFT_FIELDS = new Set(["name", "description"]);

const EXPORTED_MODELS: Partial<Record<AdminEntity, keyof typeof SECRET_COLUMNS>> = {
    user: "user",
    timelapse: "timelapse",
    lookoutDraft: "draftLookoutTimelapse"
};

const EDITABLE_FIELDS: Record<AdminEntity, Set<string>> = {
    user: EDITABLE_USER_FIELDS,
    timelapse: EDITABLE_TIMELAPSE_FIELDS,
    comment: EDITABLE_COMMENT_FIELDS,
    draftTimelapse: EDITABLE_DRAFT_FIELDS,
    lookoutDraft: new Set(),
    legacyTimelapse: new Set()
};

function sanitizeChanges(changes: Record<string, unknown>, allowed: Set<string>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(changes)) {
        if (allowed.has(key)) {
            result[key] = changes[key];
        }
    }

    return result;
}

const entityConfigs: Record<AdminEntity, EntityConfig> = {
    user: {
        list: async (where, _sort, orderBy, skip, take) => {
            const rows = await database().user.findMany({ where, orderBy, skip, take });
            return rows.map(dtoAdminUser);
        },
        count: (where) => database().user.count({ where }),
        update: async (tx, id, changes) => {
            const safe = sanitizeChanges(changes, EDITABLE_USER_FIELDS);
            if (Object.keys(safe).length === 0)
                return null;

            const updated = await tx.user.update({
                where: { id },
                data: safe
            });

            return dtoAdminUser(updated);
        }
    },
    timelapse: {
        list: async (where, _sort, orderBy, skip, take) => {
            const rows = await database().timelapse.findMany({
                where, orderBy, skip, take,
                include: { owner: true }
            });

            return rows.map(dtoAdminTimelapse);
        },
        count: (where) => database().timelapse.count({ where }),
        update: async (tx, id, changes) => {
            const safe = sanitizeChanges(changes, EDITABLE_TIMELAPSE_FIELDS);
            if (Object.keys(safe).length === 0)
                return null;

            const updated = await tx.timelapse.update({
                where: { id },
                data: safe,
                include: { owner: true }
            });

            return dtoAdminTimelapse(updated);
        }
    },
    comment: {
        list: async (where, _sort, orderBy, skip, take) => {
            const rows = await database().comment.findMany({
                where, orderBy, skip, take,
                include: { author: true }
            });

            return rows.map(dtoAdminComment);
        },
        count: (where) => database().comment.count({ where }),
        update: async (tx, id, changes) => {
            const safe = sanitizeChanges(changes, EDITABLE_COMMENT_FIELDS);
            if (Object.keys(safe).length === 0)
                return null;

            const updated = await tx.comment.update({
                where: { id },
                data: safe,
                include: { author: true }
            });

            return dtoAdminComment(updated);
        }
    },
    draftTimelapse: {
        list: async (where, sort, orderBy, skip, take) => {
            if (sort?.field === "sessionsCount" || sort?.field === "snapshotsCount") {
                const rows = await database().draftTimelapse.findMany({
                    where,
                    include: { owner: true }
                });

                return sortDraftTimelapseRows(rows.map(dtoAdminDraftTimelapse), sort).slice(skip, skip + take);
            }

            const rows = await database().draftTimelapse.findMany({
                where, orderBy, skip, take,
                include: { owner: true }
            });

            return rows.map(dtoAdminDraftTimelapse);
        },
        count: (where) => database().draftTimelapse.count({ where }),
        update: async (tx, id, changes) => {
            const safe = sanitizeChanges(changes, EDITABLE_DRAFT_FIELDS);
            if (Object.keys(safe).length === 0)
                return null;

            const updated = await tx.draftTimelapse.update({
                where: { id },
                data: safe,
                include: { owner: true }
            });

            return dtoAdminDraftTimelapse(updated);
        }
    },
    lookoutDraft: {
        list: async (where, _sort, orderBy, skip, take) => {
            const rows = await database().draftLookoutTimelapse.findMany({
                where, orderBy, skip, take,
                include: { owner: true }
            });

            return Promise.all(rows.map(dtoAdminLookoutDraft));
        },
        count: (where) => database().draftLookoutTimelapse.count({ where }),
        update: async () => null
    },
    legacyTimelapse: {
        list: async (where, _sort, orderBy, skip, take) => {
            const rows = await database().legacyUnpublishedTimelapse.findMany({
                where, orderBy, skip, take,
                include: { owner: true }
            });

            return rows.map(dtoAdminLegacyTimelapse);
        },
        count: (where) => database().legacyUnpublishedTimelapse.count({ where }),
        update: async () => null
    }
};

type SearchResult = AdminSearchResult & { rank: number };

/** Lower is better: an exact match on any of the values, then a prefix, then anywhere inside one. */
function searchRank(query: string, values: (string | null | undefined)[]): number {
    const needle = query.toLowerCase();
    const haystack = values.flatMap(value => value ? [value.toLowerCase()] : []);

    if (haystack.some(value => value === needle))
        return 0;

    if (haystack.some(value => value.startsWith(needle)))
        return 1;

    return 2;
}

/**
 * A Slack member ID wherever it was copied from: the bare ID, a `<@U…>` mention, or a profile link
 * (`…slack.com/team/U…`). Slack IDs are upper case, but a pasted one isn't always.
 */
function slackIdIn(query: string): string | null {
    const found = query.match(/(?:^|[@/<\s])([UW][A-Z0-9]{6,})(?=$|[>\s/?])/i);
    return found ? found[1].toUpperCase() : null;
}

const SEARCH_PER_ENTITY = 6;
const SEARCH_LIMIT = 24;
const INSENSITIVE = "insensitive" as const;

/**
 * What each audited entity is called now, keyed by `entity:id`, so the log can say "@orpheus" rather than an ID.
 * One query per kind of entity on the page, however many entries there are.
 */
async function auditTargetLabels(rows: { entity: string; entityId: string }[]): Promise<Map<string, string>> {
    const idsOf = (entity: AdminEntity) => [...new Set(rows.filter(row => row.entity === entity).map(row => row.entityId))];
    const preview = (text: string) => text.length > 60 ? `${text.substring(0, 60)}…` : text;

    const [users, timelapses, comments, drafts, lookoutDrafts, legacy] = await Promise.all([
        database().user.findMany({ where: { id: { in: idsOf("user") } }, select: { id: true, handle: true } }),
        database().timelapse.findMany({ where: { id: { in: idsOf("timelapse") } }, select: { id: true, name: true } }),
        database().comment.findMany({ where: { id: { in: idsOf("comment") } }, select: { id: true, content: true } }),
        database().draftTimelapse.findMany({ where: { id: { in: idsOf("draftTimelapse") } }, select: { id: true, name: true } }),
        database().draftLookoutTimelapse.findMany({ where: { id: { in: idsOf("lookoutDraft") } }, select: { id: true, pendingName: true } }),
        database().legacyUnpublishedTimelapse.findMany({ where: { id: { in: idsOf("legacyTimelapse") } }, select: { id: true, name: true } })
    ]);

    return new Map<string, string>([
        ...users.map(x => [`user:${x.id}`, `@${x.handle}`] as const),
        ...timelapses.map(x => [`timelapse:${x.id}`, x.name] as const),
        ...comments.map(x => [`comment:${x.id}`, `“${preview(x.content)}”`] as const),
        ...drafts.map(x => [`draftTimelapse:${x.id}`, x.name || "Untitled draft"] as const),
        ...lookoutDrafts.map(x => [`lookoutDraft:${x.id}`, x.pendingName || "Unpublished recording"] as const),
        ...legacy.map(x => [`legacyTimelapse:${x.id}`, x.name] as const)
    ]);
}

/**
 * What a program key's scopes may be set to. `elevated` is accepted, since keys made before the admin scopes existed
 * may still list it, but it's dropped rather than stored: it means nothing on a program key.
 */
const PROGRAM_KEY_SCOPES = new Set<string>([...getAllProgramKeyScopes(), "elevated"]);

function isProgramKeyScope(scope: string) {
    return scope !== "elevated";
}

function dtoProgramKey(key: safe.ProgramKey & { createdByUser: safe.User }): ProgramKeyMetadata {
    return {
        id: key.id,
        name: key.name,
        keyPrefix: key.keyPrefix,
        scopes: key.scopes,
        createdBy: {
            id: key.createdByUser.id,
            handle: key.createdByUser.handle,
            displayName: key.createdByUser.displayName,
        },
        createdAt: key.createdAt.toISOString(),
        lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
        revokedAt: key.revokedAt?.toISOString() ?? null,
        expiresAt: key.expiresAt.toISOString(),
    };
}

export default os.router({
    auditLog: os.auditLog
        .use(authorize("admin.auditLog"))
        .handler(async (req) => {
            const { entity, entityId, permissionChangesOnly, page, pageSize } = req.input;

            const where: db.Prisma.AdminAuditLogWhereInput = {
                ...(entity && { entity }),
                ...(entityId && { entityId }),
                ...(permissionChangesOnly && { fields: { has: "permissionLevel" } })
            };

            const [rows, total] = await Promise.all([
                database().adminAuditLog.findMany({
                    where,
                    orderBy: { createdAt: "desc" },
                    skip: (page - 1) * pageSize,
                    take: pageSize,
                    include: { actor: true }
                }),
                database().adminAuditLog.count({ where })
            ]);

            const labels = await auditTargetLabels(rows);

            const entries = rows.flatMap(row => {
                const parsedEntity = AdminEntitySchema.safeParse(row.entity);
                const parsedChanges = AdminAuditChangesSchema.safeParse(row.changes);

                if (!parsedEntity.success || !parsedChanges.success) {
                    logError(`Malformed admin audit log entry ${row.id}; skipping it.`);
                    return [];
                }

                return [{
                    id: row.id,
                    actor: row.actor && {
                        id: row.actor.id,
                        handle: row.actor.handle,
                        displayName: row.actor.displayName
                    },
                    entity: parsedEntity.data,
                    entityId: row.entityId,
                    targetLabel: labels.get(`${row.entity}:${row.entityId}`) ?? null,
                    changes: parsedChanges.data,
                    createdAt: row.createdAt.getTime()
                }];
            });

            return {
                ok: true as const,
                data: { entries, total, page, pageSize }
            };
        }),

    stats: os.stats
        .use(authorize("admin.stats"))
        .handler(async () => {
            const [userCount, durationAgg, projectCount] = await Promise.all([
                database().user.count(),
                database().timelapse.aggregate({ _sum: { duration: true } }),
                database().timelapse.groupBy({
                    by: ["hackatimeProject"],
                    where: { hackatimeProject: { not: null } }
                })
            ]);

            return apiOk({
                totalLoggedSeconds: durationAgg._sum.duration ?? 0,
                totalProjects: projectCount.length,
                totalUsers: userCount
            });
        }),

    list: os.list
        .use(authorize("admin.list"))
        .handler(async (req) => {
            const { entity, filters, sort, page, pageSize } = req.input;
            const fieldDefs = getFieldDefs(entity);
            const config = entityConfigs[entity];

            const where = buildWhere(filters, fieldDefs);
            const orderBy = buildOrderBy(sort, fieldDefs);
            const skip = (page - 1) * pageSize;

            const [rows, total] = await Promise.all([
                config.list(where, sort, orderBy, skip, pageSize),
                config.count(where)
            ]);

            return {
                ok: true as const,
                data: { entity, rows, total, page, pageSize }
            };
        }),

    update: os.update
        .use(authorize("admin.update"))
        .handler(async (req) => {
            const caller = req.context.user;
            const { entity, id, changes } = req.input;

            // Sign-in matches users by these fields, so pointing them at an account the caller controls is a takeover
            // of the target - including ROOT accounts.
            if (entity === "user" && !isAdmin(req.context.actor, "ROOT") && ROOT_ONLY_USER_FIELDS.some(field => field in changes))
                return apiErr("NO_PERMISSION", `Only ROOT users can change ${ROOT_ONLY_USER_FIELDS.join(", ")}.`);

            const config = entityConfigs[entity];

            // The snapshots and the write share one transaction so that concurrent edits can't be misattributed, and
            // so that no change can land without its audit entry.
            const row = await database().$transaction(async tx => {
                const before = await findAuditedEntity(tx, entity, id);
                const updated = await config.update(tx, id, changes as Record<string, unknown>, caller);

                if (!updated)
                    return null;

                const after = await findAuditedEntity(tx, entity, id);
                if (before && after) {
                    const fields = Object.keys(changes).filter(x => EDITABLE_FIELDS[entity].has(x));
                    await recordAdminChange(tx, caller.id, entity, id, diffAuditedFields(before, after, fields));
                }

                return updated;
            });

            if (!row)
                return apiErr("ERROR", "No valid changes provided.");

            if (entity === "timelapse")
                notifyTimelapseChanged("timelapse.updated", id);

            logInfo(`Admin update: ${entity} ${id}`, {
                actor: caller.id,
                entity,
                id,
                changes
            });

            return {
                ok: true as const,
                data: { entity, row }
            };
        }),

    export: os.export
        .use(authorize("admin.export"))
        .handler(async (req) => {
            const { entity, id } = req.input;

            const record = await (
                entity === "user" ? database().user.findUnique({ where: { id } })
                : entity === "timelapse" ? database().timelapse.findUnique({ where: { id } })
                : entity === "comment" ? database().comment.findUnique({ where: { id } })
                : entity === "draftTimelapse" ? database().draftTimelapse.findUnique({ where: { id } })
                : entity === "lookoutDraft" ? database().draftLookoutTimelapse.findUnique({ where: { id } })
                : database().legacyUnpublishedTimelapse.findUnique({ where: { id } })
            );

            if (!record)
                return apiErr("NOT_FOUND", "Record not found.");

            // The whole row goes out as-is, so it's stripped again here in case a secret was ever loaded on purpose.
            const model = EXPORTED_MODELS[entity];
            return apiOk({ data: model ? withoutSecrets(model, record) : record });
        }),

    recalculateDurations: os.recalculateDurations
        .use(authorize("admin.recalculateDurations"))
        .handler(async () => {
            // Only recalculate durations for timelapses that haven't been realized yet.
            // Realized timelapses have their duration set from the compiled video, which is the source of truth.
            const PAGE_SIZE = 100;
            let updated = 0;
            let cursor: string | undefined;

            while (true) {
                const batch = await database().timelapse.findMany({
                    select: { id: true, snapshots: true },
                    where: { s3Key: null },
                    take: PAGE_SIZE,
                    orderBy: { id: "asc" },
                    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {})
                });

                if (batch.length === 0)
                    break;

                for (const timelapse of batch) {
                    const duration = durationBySnapshots(timelapse.snapshots);

                    await database().timelapse.update({
                        where: { id: timelapse.id },
                        data: { duration }
                    });

                    updated++;
                }

                cursor = batch[batch.length - 1].id;

                if (batch.length < PAGE_SIZE) {
                    break;
                }
            }

            logInfo(`Recalculated durations for ${updated} unrealized timelapses (skipped realized timelapses).`);

            return apiOk({ updated });
        }),

    resyncHackatime: os.resyncHackatime
        .use(authorize("admin.resyncHackatime"))
        .handler(async (req) => {
            const { id, from, to, dryRun, limit, after } = req.input;

            if (!id && (from == null || to == null))
                return apiErr("MISSING_PARAMS", "Provide either a timelapse ID or both ends of a window.");

            const candidates = await database().timelapse.findMany({
                where: {
                    ...(id
                        ? { id }
                        : { createdAt: { gte: new Date(from!), lte: new Date(to!) } }),
                    hackatimeProject: { not: null },
                    associatedJobId: null,
                    visibility: { not: "FAILED_PROCESSING" },
                    owner: {
                        hackatimeId: { not: null },
                        hackatimeAccessToken: { not: null }
                    }
                },
                include: { owner: true },
                orderBy: { id: "asc" },
                take: limit,
                ...(after ? { skip: 1, cursor: { id: after } } : {})
            });

            // Without snapshots there are no heartbeats to send, and the sync reports success regardless.
            const pending = candidates.filter(x => x.snapshots.length > 0);
            const sampleIds = pending.slice(0, 10).map(x => x.id);
            const nextCursor = candidates.length === limit ? candidates[candidates.length - 1].id : null;

            if (id && pending.length === 0) {
                return apiErr("NOT_FOUND", "That timelapse can't be resynced: it needs a Hackatime project, snapshots, a linked Hackatime account, and to have finished processing.");
            }

            if (dryRun) {
                return apiOk({ scanned: pending.length, pushed: 0, failed: 0, sampleIds, nextCursor, rateLimited: false });
            }

            let pushed = 0;
            let failed = 0;
            let rateLimited = false;
            let lastProcessedId: string | null = null;

            // One token exchange per owner rather than per timelapse, which Hackatime rate limits.
            const apiKeys = new Map<string, string>();

            for (const timelapse of pending) {
                try {
                    let apiKey = apiKeys.get(timelapse.ownerId);

                    if (!apiKey) {
                        apiKey = await hackatimeApiKeyFor(timelapse.owner);
                        apiKeys.set(timelapse.ownerId, apiKey);
                    }

                    await syncTimelapseWithHackatime(timelapse, timelapse.owner, apiKey);
                    pushed++;
                    lastProcessedId = timelapse.id;
                }
                catch (err) {
                    // Once Hackatime is refusing us there is nothing to gain from working through the rest of
                    // the page - stop and hand the caller a cursor to resume from after a pause.
                    if (err instanceof HackatimeApiError && err.status === 429) {
                        rateLimited = true;
                        break;
                    }

                    failed++;
                    lastProcessedId = timelapse.id;
                    logError(`Hackatime resync failed for timelapse ${timelapse.id}.`, { err });
                }
            }

            logInfo(`Hackatime resync pushed ${pushed}/${pending.length} timelapses (${failed} failed${rateLimited ? ", rate limited" : ""}).`);

            return apiOk({
                scanned: pushed + failed,
                pushed,
                failed,
                sampleIds,
                nextCursor: rateLimited ? (lastProcessedId ?? after ?? null) : nextCursor,
                rateLimited
            });
        }),

    programKey: os.programKey.router({
        create: os.programKey.create
            .use(authorize("admin.programKey.create"))
            .handler(async (req) => {
                const caller = req.context.user;
                const { name, scopes, expiresAt } = req.input;

                const unknownScope = scopes.find(scope => !PROGRAM_KEY_SCOPES.has(scope));
                if (unknownScope !== undefined)
                    return apiErr("ERROR", `Unknown scope: "${unknownScope}"`);

                const maxExpiry = Date.now() + 365 * 24 * 60 * 60 * 1000;
                if (expiresAt > maxExpiry)
                    return apiErr("ERROR", "Expiry must be within 1 year from now.");

                if (expiresAt <= Date.now())
                    return apiErr("ERROR", "Expiry must be in the future.");

                const rawKey = generateProgramKey();
                const keyHash = hashServiceSecret(rawKey);
                const keyPrefix = extractProgramKeyPrefix(rawKey);

                const key = await database().programKey.create({
                    include: { createdByUser: true },
                    data: {
                        name,
                        keyHash,
                        keyPrefix,
                        scopes: scopes.filter(isProgramKeyScope),
                        createdByUserId: caller.id,
                        expiresAt: new Date(expiresAt),
                    }
                });

                await database().programKeyAudit.create({
                    data: { programKeyId: key.id, action: "created" }
                });

                logInfo(`Program key "${name}" created by @${caller.handle}.`);

                return apiOk({ key: dtoProgramKey(key), rawKey });
            }),

        list: os.programKey.list
            .use(authorize("admin.programKey.list"))
            .handler(async () => {
                const keys = await database().programKey.findMany({
                    include: { createdByUser: true },
                    orderBy: { createdAt: "desc" }
                });

                return apiOk({ keys: keys.map(dtoProgramKey) });
            }),

        rotate: os.programKey.rotate
            .use(authorize("admin.programKey.rotate"))
            .handler(async (req) => {
                const caller = req.context.user;
                const { id } = req.input;

                const existing = await database().programKey.findUnique({ where: { id } });
                if (!existing)
                    return apiErr("NOT_FOUND", "Program key not found.");

                if (existing.expiresAt <= new Date())
                    return apiErr("ERROR", "Cannot rotate an expired key.");

                if (existing.revokedAt)
                    return apiErr("ERROR", "Cannot rotate a revoked key.");

                const rawKey = generateProgramKey();
                const keyHash = hashServiceSecret(rawKey);
                const keyPrefix = extractProgramKeyPrefix(rawKey);

                const key = await database().programKey.update({
                    where: { id },
                    include: { createdByUser: true },
                    data: { keyHash, keyPrefix }
                });

                await database().programKeyAudit.create({
                    data: { programKeyId: id, action: "rotated" }
                });

                logInfo(`Program key "${existing.name}" rotated by @${caller.handle}.`);

                return apiOk({ key: dtoProgramKey(key), rawKey });
            }),

        revoke: os.programKey.revoke
            .use(authorize("admin.programKey.revoke"))
            .handler(async (req) => {
                const caller = req.context.user;
                const { id } = req.input;

                const existing = await database().programKey.findUnique({ where: { id } });
                if (!existing)
                    return apiErr("NOT_FOUND", "Program key not found.");

                if (existing.revokedAt)
                    return apiErr("ERROR", "Key is already revoked.");

                await database().programKey.update({
                    where: { id },
                    data: { revokedAt: new Date() }
                });

                await database().programKeyAudit.create({
                    data: { programKeyId: id, action: "revoked" }
                });

                logInfo(`Program key "${existing.name}" revoked by @${caller.handle}.`);

                return apiOk({});
            }),

        update: os.programKey.update
            .use(authorize("admin.programKey.update"))
            .handler(async (req) => {
                const caller = req.context.user;
                const { id, name, scopes } = req.input;

                const unknownScope = scopes?.find(scope => !PROGRAM_KEY_SCOPES.has(scope));
                if (unknownScope !== undefined)
                    return apiErr("ERROR", `Unknown scope: "${unknownScope}"`);

                const existing = await database().programKey.findUnique({ where: { id } });
                if (!existing)
                    return apiErr("NOT_FOUND", "Program key not found.");

                const key = await database().programKey.update({
                    where: { id },
                    include: { createdByUser: true },
                    data: { name, scopes: scopes?.filter(isProgramKeyScope) }
                });

                logInfo(`Program key "${existing.name}" updated by @${caller.handle}.`);

                return apiOk({ key: dtoProgramKey(key) });
            }),
    }),

    flags: adminFlags,

    search: os.search
        .use(authorize("admin.search"))
        .handler(async (req) => {
            const query = req.input.query.trim();
            if (!query)
                return apiOk({ results: [] });

            const contains = { contains: query, mode: INSENSITIVE };
            const owner = { select: { handle: true } };
            const slackId = slackIdIn(query);

            // One connection, not six: the queries take a few milliseconds each, but the pool only keeps a few
            // connections open and a new one takes over a second, so running them side by side was what made search slow.
            const [users, timelapses, comments, drafts, lookoutDrafts, legacyTimelapses] = await database().$transaction([
                database().user.findMany({
                    where: {
                        OR: [
                            { id: query },
                            { slackId: { equals: slackId ?? query, mode: INSENSITIVE } },
                            ...(query.length >= 4 ? [{ slackId: { startsWith: query, mode: INSENSITIVE } }] : []),
                            { hackatimeId: query },
                            { handle: contains },
                            { displayName: contains },
                            { email: contains }
                        ]
                    },
                    select: { id: true, handle: true, displayName: true, email: true, slackId: true, profilePictureUrl: true },
                    orderBy: { lastHeartbeat: "desc" },
                    take: SEARCH_PER_ENTITY
                }),

                database().timelapse.findMany({
                    where: { OR: [{ id: query }, { lookoutSessionId: query }, { name: contains }] },
                    select: { id: true, name: true, thumbnailS3Key: true, lookoutThumbnailUrl: true, owner },
                    orderBy: { createdAt: "desc" },
                    take: SEARCH_PER_ENTITY
                }),

                database().comment.findMany({
                    where: { OR: [{ id: query }, { content: contains }] },
                    select: { id: true, content: true, author: owner },
                    orderBy: { createdAt: "desc" },
                    take: SEARCH_PER_ENTITY
                }),

                database().draftTimelapse.findMany({
                    where: { OR: [{ id: query }, { name: contains }] },
                    select: { id: true, name: true, owner },
                    orderBy: { createdAt: "desc" },
                    take: SEARCH_PER_ENTITY
                }),

                database().draftLookoutTimelapse.findMany({
                    where: { OR: [{ id: query }, { lookoutSessionId: query }, { pendingName: contains }] },
                    select: { id: true, lookoutSessionId: true, pendingName: true, owner },
                    orderBy: { createdAt: "desc" },
                    take: SEARCH_PER_ENTITY
                }),

                database().legacyUnpublishedTimelapse.findMany({
                    where: { OR: [{ id: query }, { name: contains }] },
                    select: { id: true, name: true, owner },
                    take: SEARCH_PER_ENTITY
                })
            ]);

            const results: SearchResult[] = [
                ...users.map(user => {
                    // Say what matched when it isn't on show already, so a hit by e-mail or Slack ID isn't a mystery.
                    const needle = query.toLowerCase();
                    const bySlack = user.slackId !== null && (user.slackId === slackId || user.slackId.toLowerCase().startsWith(needle));
                    const byEmail = !bySlack && user.email.toLowerCase().includes(needle);

                    return {
                        entity: "user" as const,
                        id: user.id,
                        displayText: user.displayName,
                        secondaryText: bySlack ? `@${user.handle} · ${user.slackId}` : byEmail ? `@${user.handle} · ${user.email}` : `@${user.handle}`,
                        imageUrl: user.profilePictureUrl,
                        rank: bySlack && user.slackId === slackId ? 0 : searchRank(query, [user.id, user.handle, user.displayName, user.email, user.slackId])
                    };
                }),

                ...timelapses.map(timelapse => ({
                    entity: "timelapse" as const,
                    id: timelapse.id,
                    displayText: timelapse.name,
                    secondaryText: `@${timelapse.owner.handle}`,
                    imageUrl: timelapse.lookoutThumbnailUrl ?? (timelapse.thumbnailS3Key ? `${env.S3_PUBLIC_URL_PUBLIC}/${timelapse.thumbnailS3Key}` : null),
                    rank: searchRank(query, [timelapse.id, timelapse.name])
                })),

                ...comments.map(comment => ({
                    entity: "comment" as const,
                    id: comment.id,
                    displayText: comment.content.length > 80 ? `${comment.content.substring(0, 80)}…` : comment.content,
                    secondaryText: `@${comment.author.handle}`,
                    rank: searchRank(query, [comment.id]) + 1
                })),

                ...drafts.map(draft => ({
                    entity: "draftTimelapse" as const,
                    id: draft.id,
                    displayText: draft.name || "Untitled draft",
                    secondaryText: `@${draft.owner.handle}`,
                    rank: searchRank(query, [draft.id, draft.name]) + 1
                })),

                ...lookoutDrafts.map(draft => ({
                    entity: "lookoutDraft" as const,
                    id: draft.id,
                    displayText: draft.pendingName || "Unpublished recording",
                    secondaryText: `@${draft.owner.handle}`,
                    rank: searchRank(query, [draft.id, draft.lookoutSessionId, draft.pendingName]) + 1
                })),

                ...legacyTimelapses.map(legacy => ({
                    entity: "legacyTimelapse" as const,
                    id: legacy.id,
                    displayText: legacy.name,
                    secondaryText: `@${legacy.owner.handle}`,
                    rank: searchRank(query, [legacy.id, legacy.name]) + 1
                }))
            ];

            // A stable sort keeps each entity's own recency order within a rank.
            results.sort((a, b) => a.rank - b.rank);

            return apiOk({
                results: results.slice(0, SEARCH_LIMIT).map(result => ({
                    entity: result.entity,
                    id: result.id,
                    displayText: result.displayText,
                    secondaryText: result.secondaryText,
                    imageUrl: result.imageUrl
                }))
            });
        })
});
