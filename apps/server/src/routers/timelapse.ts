import { z } from "zod";
import { implement } from "@orpc/server";
import { HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { EditListEntrySchema, timelapseRouterContract, type OwnedTimelapse, type Timelapse, MIN_TIMELAPSE_NAME_LENGTH, MAX_TIMELAPSE_NAME_LENGTH, MAX_TIMELAPSE_DESCRIPTION_LENGTH } from "@hackclub/lapse-api";

import * as db from "@/generated/prisma/client.js";
import { logMiddleware, type Context } from "@/router.js";
import { authorize } from "@/policies.js";
import { dtoPublicUser } from "@/routers/user.js";
import { env } from "@/env.js";
import { encryptedS3, publicS3 } from "@/storage.js";
import { database } from "@/db.js";
import { apiOk, apiErr, type Result, Err, lapseId } from "@/common.js";
import { actorEntitledTo, actorHasScope, stringifyActor, type Actor } from "@/ownership.js";
import { isLegacyRecording } from "@/routers/draftTimelapse.js";
import { logError, logInfo, logWarning } from "@/logging.js";
import { HackatimeOAuthApi, HackatimeUserApi, hackatimeTokenOf, type WakaTimeHeartbeat } from "@/hackatime.js";
import { dtoComment, type DbComment } from "@/routers/comment.js";
import { enqueueRealizeJob } from "@/job.js";
import { adminOverrideActorId, diffAuditedFields, recordAdminChange, recordAdminDeletion } from "@/adminAudit.js";
import * as lookout from "@/lookout.js";
import { archiveLookoutDraft, createLookoutDraft, restoreLookoutDraft } from "@/lookoutDraftEvents.js";
import { finalizeIfPending, finalizeLookoutDraft, intentOf, storePublishIntent, timelapseUrl } from "@/lookoutPublish.js";
import { createPairingCode, generatePanelToken } from "@/lookoutDesktop.js";
import { assignBrowserHiddenVariant, assignBrowserLabelVariant, assignBrowserWarningVariant } from "@/experiments.js";
import { BROWSER_RECORDING_MAINTENANCE_MESSAGE, isBrowserRecordingAvailable } from "@/recordingAvailability.js";
import { notifyTimelapseChanged } from "@/changeWebhook.js";
import { decodeChangeCursor, listTimelapseChanges } from "@/timelapseChanges.js";
import type * as safe from "@/secrets.js";

export type DbTimelapse = Omit<safe.Timelapse, "snapshots"> & { owner: safe.User, comments: DbComment[] };
export type DbOwnedTimelapse = DbTimelapse & { owner: safe.User };

const os = implement(timelapseRouterContract)
    .$context<Context>()
    .use(logMiddleware);

/**
 * Clamps a stored timelapse name to the contract's bounds on read. Legacy rows (e.g. from the old
 * pre-Lookout pipeline) can hold names that violate `TimelapseName`; returning one raw fails output
 * validation and 500s every request that includes the timelapse, breaking entire listings. Over-long
 * names are truncated; names shorter than the minimum fall back to a generic placeholder.
 */
function clampTimelapseName(name: string): string {
    const clamped = name.slice(0, MAX_TIMELAPSE_NAME_LENGTH);
    return clamped.length >= MIN_TIMELAPSE_NAME_LENGTH ? clamped : "Untitled timelapse";
}

/**
 * Converts a database representation of a timelapse to a runtime (API) one. This excludes private fields.
 */
export function dtoPublicTimelapse(entity: DbTimelapse): Timelapse {
    // This lacks `isPublished` so that we have to mark it explicitly when creating a DTO
    // that might hold private data (e.g. device names).
    return {
        id: entity.id,
        createdAt: entity.createdAt.getTime(),
        owner: dtoPublicUser(entity.owner),
        name: clampTimelapseName(entity.name),
        description: entity.description.slice(0, MAX_TIMELAPSE_DESCRIPTION_LENGTH),
        comments: entity.comments.map(dtoComment),
        visibility: entity.visibility,
        blocker: entity.blocker,
        playbackUrl: entity.lookoutVideoUrl
            ?? (entity.s3Key == null ? null : `${env.S3_PUBLIC_URL_PUBLIC}/${entity.s3Key}`),
        downloadUrl: entity.lookoutVideoUrl == null ? null : lookout.downloadUrlOf(entity.lookoutVideoUrl, entity.name),
        thumbnailUrl: entity.lookoutThumbnailUrl
            ?? (entity.thumbnailS3Key == null ? null : `${env.S3_PUBLIC_URL_PUBLIC}/${entity.thumbnailS3Key}`),
        duration: entity.duration,
        isDraft: false
    };
}

/**
 * Converts a database representation of a timelapse to a runtime (API) one, including all private fields.
 */
export function dtoOwnedTimelapse(entity: DbOwnedTimelapse): OwnedTimelapse {
    return {
        ...dtoPublicTimelapse(entity),
        isDraft: false,
        private: {
            hackatimeProject: entity.hackatimeProject,
            sourceDraftId: entity.sourceDraftId,
            lookoutSessionId: entity.lookoutSessionId
        }
    };
}

/**
 * Converts a database representation of a timelapse to a runtime (API) one, including all private fields if the
 * `actor` is entitled to said fields.
 */
export function dtoTimelapse(entity: DbTimelapse | DbOwnedTimelapse, actor: Actor | null): Timelapse | OwnedTimelapse {
    if (actorEntitledTo(entity, actor)) {
        return dtoOwnedTimelapse(entity);
    }

    return dtoPublicTimelapse(entity);
}

/**
 * Resolves the Hackatime API key belonging to a user.
 */
export async function hackatimeApiKeyFor(owner: safe.User): Promise<string> {
    const token = await hackatimeTokenOf(owner.id);
    if (!token)
        throw new Error(`User ${owner.id} does not have a linked Hackatime account.`);

    if (process.env["NODE_ENV"] !== "production" && env.DEV_HACKATIME_FALLBACK_KEY)
        return env.DEV_HACKATIME_FALLBACK_KEY;

    const oauthApi = new HackatimeOAuthApi(token);
    const userApiKey = await oauthApi.apiKey();

    if (!userApiKey)
        throw new Error(`User ${owner.id} does not have a Hackatime API key.`);

    return userApiKey;
}

/**
 * Performs the Hackatime sync for a timelapse that already has `hackatimeProject` set.
 * This pushes all snapshots as heartbeats to the user's Hackatime account.
 *
 * `apiKey` may be supplied to avoid one token exchange per timelapse when syncing many at once.
 */
export async function syncTimelapseWithHackatime(timelapse: safe.Timelapse & { owner: safe.User }, owner: safe.User, apiKey?: string) {
    if (!timelapse.hackatimeProject)
        throw new Error(`Timelapse ${timelapse.id} has no hackatimeProject set.`);

    const hackatime = new HackatimeUserApi(apiKey ?? await hackatimeApiKeyFor(owner));

    const heartbeats: WakaTimeHeartbeat[] = timelapse.snapshots.map(x => ({
        entity: `${timelapse.name} (${timelapse.id})`,
        time: x.getTime() / 1000,
        category: "timelapsing",
        type: "timelapse",
        language: "Lapse",
        user_agent: "wakatime/lapse (lapse) lapse/2.0.0 lapse/2.0.0",
        project: timelapse.hackatimeProject!
    }));

    const assignedHeartbeats = await hackatime.pushHeartbeats(heartbeats);
    const failedHeartbeat = assignedHeartbeats.responses.find(x => x[1] < 200 || x[1] > 299);
    if (failedHeartbeat) {
        throw new Error(`Hackatime returned HTTP ${failedHeartbeat[1]} for heartbeat at ${failedHeartbeat[0]?.time}`);
    }

    logInfo(`All heartbeats synchronized with snapshots for ${owner.handle}'s project ${timelapse.hackatimeProject}!`);
}

/**
 * Permanently deletes a timelapse, including all its snapshots and S3 files. Whether `actor` may do so is decided by
 * the caller's policy - `actor` is only here so that an administrator deleting somebody else's timelapse is audited.
 */
export async function deleteTimelapse(timelapseId: string, actor: Actor | null): Promise<Result<void>> {
    const timelapse = await database().timelapse.findFirst({
        where: { id: timelapseId }
    });

    if (!timelapse)
        return new Err("NOT_FOUND", "Couldn't find that timelapse!");

    // Scary stuff ahead! If we mess this up, we permanently lose data. We don't want that!
    if (timelapse.s3Key) {
        await publicS3.send(new DeleteObjectCommand({
            Bucket: env.S3_PUBLIC_BUCKET_NAME,
            Key: timelapse.s3Key
        }));
    }

    if (timelapse.thumbnailS3Key) {
        await publicS3.send(new DeleteObjectCommand({
            Bucket: env.S3_PUBLIC_BUCKET_NAME,
            Key: timelapse.thumbnailS3Key
        }));
    }

    // The deletion is recorded alongside, so that services following `timelapse.listChanged` find out it's gone.
    await database().$transaction(async tx => {
        await tx.timelapseDeletion.create({
            data: { timelapseId: timelapse.id, ownerId: timelapse.ownerId, deletedAt: new Date() }
        });

        await tx.timelapse.delete({
            where: { id: timelapse.id }
        });
    });

    notifyTimelapseChanged("timelapse.deleted", timelapse.id);

    const adminId = adminOverrideActorId(actor, timelapse.ownerId);
    if (adminId !== null) {
        await recordAdminDeletion(adminId, "timelapse", timelapse.id);
    }

    logInfo(`Timelapse ${timelapseId} (${timelapse.name}) deleted.`, { timelapse });
}


/**
 * Finds a timelapse by its ID.
 */
export async function getTimelapseById(id: string, actor: Actor | null): Promise<Result<Timelapse | OwnedTimelapse>> {
    const timelapse = await database().timelapse.findFirst({
        where: { id },
        include: TIMELAPSE_INCLUDES,
        omit: TIMELAPSE_OMIT
    });

    if (!timelapse)
        return new Err("NOT_FOUND", "Couldn't find that timelapse!");

    // Only owners and/or administrators can view timelapses that have failed processing OR are still being processed.
    if (
        !actorEntitledTo(timelapse, actor) && (
            timelapse.visibility === "FAILED_PROCESSING" ||
            timelapse.associatedJobId != null
        )
    ) {
        return new Err("NOT_FOUND", "Couldn't find that timelapse!");
    }

    return dtoTimelapse(timelapse, actor);
}

/**
 * Computes the length of a timelapse by its snapshots using Hackatime-style
 * "unique heartbeat seconds": sum consecutive gaps only when the gap is
 * positive and within a timeout window.
 *
 * Snapshots are sorted ascending first, as they are not guaranteed to be ordered.
 */
/**
 * Legacy drafts bring their own snapshots, and nothing ties them to the video - so a forged draft could claim days
 * of heartbeats for a few seconds of footage. Once the worker has measured the video, this keeps only as many of the
 * earliest snapshots as it could plausibly account for. Real recordings claim up to about 1.8x their measured length
 * (edits cut footage but not snapshots), so the allowance is well clear of that.
 */
export function capSnapshotsToVideo(snapshots: Date[], realTimeDuration: number, timeoutSeconds = 120): Date[] {
    const allowance = realTimeDuration * 2 + 600;
    if (durationBySnapshots(snapshots, timeoutSeconds) <= allowance)
        return snapshots;

    const sorted = [...snapshots].filter(d => Number.isFinite(d.getTime())).sort((a, b) => a.getTime() - b.getTime());
    const kept = sorted.slice(0, 1);
    let totalSeconds = 0;

    for (let i = 1; i < sorted.length; i++) {
        const gapSeconds = (sorted[i]!.getTime() - sorted[i - 1]!.getTime()) / 1000;
        if (gapSeconds > 0 && gapSeconds <= timeoutSeconds)
            totalSeconds += gapSeconds;

        if (totalSeconds > allowance)
            break;

        kept.push(sorted[i]!);
    }

    return kept;
}

export function durationBySnapshots(snapshots: Date[], timeoutSeconds = 120): number {
    if (snapshots.length < 2)
        return 0;

    const timesMs = snapshots
        .map((d) => d.getTime())
        .filter((t) => Number.isFinite(t))
        .sort((a, b) => a - b);

    let totalSeconds = 0;

    for (let i = 1; i < timesMs.length; i++) {
        const gapSeconds = (timesMs[i] - timesMs[i - 1]) / 1000;

        if (gapSeconds > 0 && gapSeconds <= timeoutSeconds) {
            totalSeconds += gapSeconds;
        }
    }

    return Math.trunc(totalSeconds);
}

/**
 * Specify this for `include` when querying `Timelapse` entities in order to retrieve the data required for a `DbOwnedTimelapse`.
 */
export const TIMELAPSE_INCLUDES = {
    owner: true,
    comments: {
        include: { author: true },
        orderBy: {
            createdAt: "desc"
        }
    }
} as const satisfies db.Prisma.TimelapseInclude;

/**
 * Specify this for `omit` alongside `TIMELAPSE_INCLUDES`. A timelapse can hold tens of thousands of snapshots, which
 * no DTO returns - loading them made a heavy user's profile take seconds instead of milliseconds.
 */
export const TIMELAPSE_OMIT = {
    snapshots: true
} as const satisfies db.Prisma.TimelapseOmit;

export default os.router({
    query: os.query
        .use(authorize("timelapse.query"))
        .handler(async (req) => {
            const timelapse = await getTimelapseById(req.input.id, req.context.actor);
            if (timelapse instanceof Err)
                return timelapse.toApiError();

            return apiOk({ timelapse });
        }),

    publish: os.publish
        .use(authorize("timelapse.publish"))
        .handler(async (req) => {
            const caller = req.context.user;

            // The schema is shared with what timelapses report, which can be FAILED_PROCESSING - but nobody may choose it.
            if (req.input.visibility === "FAILED_PROCESSING")
                return apiErr("ERROR", "A timelapse can only be published as public or unlisted.");

            const draft = await database().draftTimelapse.findFirst({
                where: {
                    id: req.input.id,
                    ownerId: caller.id
                }
            });

            if (!draft)
                return apiErr("NOT_FOUND", `The draft timelapse ${req.input.id} couldn't be found.`);

            // A draft with an associated timelapse is already being processed - publishing it again would mint a second
            // timelapse (and second set of Hackatime heartbeats) from the same recording.
            if (draft.associatedTimelapseId)
                return apiErr("ERROR", "This draft is already being published.");

            if (!isLegacyRecording(draft.snapshots)) {
                logWarning(`Refused to publish draft ${draft.id} for ${stringifyActor(req.context.actor)}.`);
                return apiErr("ERROR", "A session of the given draft timelapse hasn't been uploaded or otherwise cannot be accessed.");
            }

            // There _is_ a scenario where the caller just ignores our S3 upload URLs and never uploads the sessions they promised to upload.
            let allUploaded = true;

            for (const session of draft.sessions) {
                try {
                    await encryptedS3.send(
                        new HeadObjectCommand({
                            Bucket: env.S3_ENCRYPTED_BUCKET_NAME,
                            Key: session
                        })
                    );
                }
                catch (error) {
                    logWarning(`User tried to publish a draft timelapse, but session ${session} cannot be accessed!`, { error });
                    allUploaded = false;
                    break;
                }
            }

            if (!allUploaded)
                return apiErr("ERROR", "A session of the given draft timelapse hasn't been uploaded or otherwise cannot be accessed.");

            const id = lapseId();

            // We purposefully omit `s3Key` and `s3ThumbnailKey` here.
            await database().timelapse.create({
                include: TIMELAPSE_INCLUDES,
                omit: TIMELAPSE_OMIT,
                data: {
                    id,
                    createdAt: draft.createdAt,
                    ownerId: caller.id,
                    name: draft.name ?? `Timelapse at ${draft.createdAt.toLocaleString("en-US", { month: "long", day: "numeric", minute: "numeric", hour: "numeric" })}`,
                    description: draft.description,
                    visibility: req.input.visibility,
                    recordedWith: "BROWSER",
                    snapshots: draft.snapshots,
                    duration: durationBySnapshots(draft.snapshots),
                    sourceDraftId: draft.id,
                    hackatimeProject: req.input.hackatimeProject ?? null
                }
            });

            // We associate the newly created Timelapse entity with the draft. When a draft has an associated timelapse, that means it is currently being processed, and thus will be hidden
            // from any API queries.
            await database().draftTimelapse.update({
                where: { id: draft.id },
                data: {
                    associatedTimelapseId: id
                }
            });

            // After this job finishes, we'll get a callback on the server-side. When that happens, we'll assign the ready video to the timelapse we just created, and mark it as processed!
            const realizeJob = await enqueueRealizeJob(
                id,
                draft.sessions.map(x => `${env.S3_PUBLIC_URL_ENCRYPTED}/${x}`),
                req.input.deviceKey,
                draft.iv,
                draft.editList.map(x => EditListEntrySchema.parse(x))
            );

            if (!realizeJob.id) {
                logWarning("We enqueued a realize job, but it does not have an ID! Something went very wrong!", { realizeJob });
            }

            // Update the timelapse with the job ID
            const updatedTimelapse = await database().timelapse.update({
                include: TIMELAPSE_INCLUDES,
                omit: TIMELAPSE_OMIT,
                where: { id },
                data: {
                    associatedJobId: realizeJob.id
                }
            });

            notifyTimelapseChanged("timelapse.published", id);

            return apiOk({ timelapse: dtoOwnedTimelapse(updatedTimelapse) });
        }),

    update: os.update
        .use(authorize("timelapse.update"))
        .handler(async (req) => {
            const actor = req.context.actor;

            const timelapse = await database().timelapse.findFirst({
                where: { id: req.input.id },
                omit: TIMELAPSE_OMIT
            });

            if (!timelapse)
                return apiErr("NOT_FOUND", "Couldn't find that timelapse!");

            if (timelapse.visibility === "FAILED_PROCESSING")
                return apiErr("ERROR", "You can only delete timelapses that failed processing");

            const updateData: Partial<safe.Timelapse> = {};
            if (req.input.changes.name) {
                updateData.name = req.input.changes.name;
            }

            if (req.input.changes.description !== undefined) {
                updateData.description = req.input.changes.description;
            }

            if (req.input.changes.visibility === "FAILED_PROCESSING")
                return apiErr("ERROR", "A timelapse can only be made public or unlisted.");

            if (req.input.changes.visibility) {
                updateData.visibility = req.input.changes.visibility;
            }

            const adminId = adminOverrideActorId(actor, timelapse.ownerId);

            const updatedTimelapse = await database().$transaction(async tx => {
                const updated = await tx.timelapse.update({
                    where: { id: req.input.id },
                    data: updateData,
                    include: TIMELAPSE_INCLUDES,
                    omit: TIMELAPSE_OMIT
                });

                if (adminId !== null) {
                    const changes = diffAuditedFields(timelapse, updated, Object.keys(updateData));
                    await recordAdminChange(tx, adminId, "timelapse", timelapse.id, changes);
                }

                return updated;
            });

            notifyTimelapseChanged("timelapse.updated", updatedTimelapse.id);

            return apiOk({ timelapse: dtoOwnedTimelapse(updatedTimelapse) });
        }),

    delete: os.delete
        .use(authorize("timelapse.delete"))
        .handler(async (req) => {
            const res = await deleteTimelapse(req.input.id, req.context.actor);
            if (res instanceof Err)
                return res.toApiError();

            return apiOk({});
        }),

    findByUser: os.findByUser
        .use(authorize("timelapse.findByUser"))
        .handler(async (req) => {
            const actor = req.context.actor;

            // The owner, an administrator, or a program key with `admin:read` sees everything. Everyone else only
            // sees what is public and has finished processing.
            const isEntitled = actorEntitledTo({ ownerId: req.input.user }, actor);

            const timelapses = await database().timelapse.findMany({
                include: TIMELAPSE_INCLUDES,
                omit: TIMELAPSE_OMIT,
                orderBy: { createdAt: "desc" },
                where: {
                    ownerId: req.input.user,
                    visibility: isEntitled ? undefined : "PUBLIC", // if user is not entitled to view all timelapses, only show PUBLIC ones
                    associatedJobId: isEntitled ? undefined : null // same as above. only show timelapses that aren't processing to the public
                }
            });

            return apiOk({ timelapses: timelapses.map(x => dtoTimelapse(x, actor)) });
        }),

    listChanged: os.listChanged
        .use(authorize("timelapse.listChanged"))
        .handler(async (req) => {
            if (req.input.cursor !== undefined && decodeChangeCursor(req.input.cursor) === undefined)
                return apiErr("ERROR", "That cursor isn't one this endpoint gave out. Start again without a cursor.");

            return apiOk(await listTimelapseChanges(req.input.cursor, req.input.limit));
        }),

    myPublishedTimelapses: os.myPublishedTimelapses
        .use(authorize("timelapse.myPublishedTimelapses"))
        .handler(async (req) => {
            const caller = req.context.user;
            const limit = req.input.limit;

            const timelapses = await database().timelapse.findMany({
                include: TIMELAPSE_INCLUDES,
                omit: TIMELAPSE_OMIT,
                where: { ownerId: caller.id },
                orderBy: { createdAt: "desc" },
                take: limit + 1,
                ...(req.input.cursor
                    ? { cursor: { id: req.input.cursor }, skip: 1 }
                    : {}),
            });

            const hasMore = timelapses.length > limit;
            if (hasMore) {
                timelapses.pop();
            }

            const nextCursor = hasMore ? timelapses[timelapses.length - 1].id : null;

            return apiOk({
                timelapses: timelapses.map(dtoOwnedTimelapse),
                nextCursor,
            });
        }),

    syncWithHackatime: os.syncWithHackatime
        .use(authorize("timelapse.syncWithHackatime"))
        .handler(async (req) => {
            const caller = req.context.user;

            const timelapse = await database().timelapse.findFirst({
                where: { id: req.input.id, ownerId: caller.id },
                include: { owner: true }
            });

            if (!timelapse)
                return apiErr("NOT_FOUND", "Couldn't find that timelapse!");

            if (timelapse.hackatimeProject)
                return apiErr("HACKATIME_ERROR", "Timelapse already has an associated Hackatime project");

            if (await hackatimeTokenOf(timelapse.ownerId) === null)
                return apiErr("ERROR", "You must have a linked Hackatime account to sync with Hackatime!");

            const timelapseWithProject = { ...timelapse, hackatimeProject: req.input.hackatimeProject };

            try {
                await syncTimelapseWithHackatime(timelapseWithProject, timelapse.owner);
            }
            catch (err) {
                logError("Couldn't sync heartbeat!", { err, snapshots: timelapse.snapshots });
                return apiErr("HACKATIME_ERROR", `${err instanceof Error ? err.message : err}! Report this at https://github.com/hackclub/lapse.`);
            }

            const updatedTimelapse = await database().timelapse.update({
                where: { id: req.input.id, ownerId: caller.id },
                data: { hackatimeProject: req.input.hackatimeProject },
                include: TIMELAPSE_INCLUDES,
                omit: TIMELAPSE_OMIT
            });

            notifyTimelapseChanged("timelapse.updated", updatedTimelapse.id);

            return apiOk({ timelapse: dtoTimelapse(updatedTimelapse, req.context.actor) });
        }),

    // Only the Lapse website may pair a device: the token it leads to never expires and outlives any OAuth grant, so a
    // third-party app with `timelapse:write` must not be able to mint one for itself.
    approveDesktopPairing: os.approveDesktopPairing
        .use(authorize("timelapse.approveDesktopPairing"))
        .handler(async (req) => {
            const code = await createPairingCode(req.context.user.id, req.input.challenge, req.input.label);
            return apiOk({ code });
        }),

    listDesktopDevices: os.listDesktopDevices
        .use(authorize("timelapse.listDesktopDevices"))
        .handler(async (req) => {
            const devices = await database().lookoutDevice.findMany({
                where: { ownerId: req.context.user.id },
                orderBy: { createdAt: "desc" },
            });

            return apiOk({
                devices: devices.map(d => ({
                    id: d.id,
                    label: d.label,
                    createdAt: d.createdAt.toISOString(),
                    lastUsedAt: d.lastUsedAt?.toISOString() ?? null,
                })),
            });
        }),

    revokeDesktopDevice: os.revokeDesktopDevice
        .use(authorize("timelapse.revokeDesktopDevice"))
        .handler(async (req) => {
            const deleted = await database().lookoutDevice.deleteMany({
                where: { id: req.input.id, ownerId: req.context.user.id },
            });

            return apiOk({ revoked: deleted.count > 0 });
        }),

    assignBrowserLabelVariant: os.assignBrowserLabelVariant
        .use(authorize("timelapse.assignBrowserLabelVariant"))
        .handler(async (req) => {
            return apiOk({ variant: await assignBrowserLabelVariant(req.context.user) });
        }),

    assignBrowserWarningVariant: os.assignBrowserWarningVariant
        .use(authorize("timelapse.assignBrowserWarningVariant"))
        .handler(async (req) => {
            return apiOk({ variant: await assignBrowserWarningVariant(req.context.user) });
        }),

    assignBrowserHiddenVariant: os.assignBrowserHiddenVariant
        .use(authorize("timelapse.assignBrowserHiddenVariant"))
        .handler(async (req) => {
            return apiOk({ variant: await assignBrowserHiddenVariant(req.context.user) });
        }),

    getRecordingAvailability: os.getRecordingAvailability
        .use(authorize("timelapse.getRecordingAvailability"))
        .handler(async (req) => {
            return apiOk({ browser: await isBrowserRecordingAvailable(req.context.user) });
        }),

    createRecordingSession: os.createRecordingSession
        .use(authorize("timelapse.createRecordingSession"))
        .handler(async (req) => {
            const caller = req.context.user;

            if (req.input.mode === "screen" && !await isBrowserRecordingAvailable(caller))
                return apiErr("UNAVAILABLE", BROWSER_RECORDING_MAINTENANCE_MESSAGE);

            // Lookout's redirect hook has to be set at creation and can never be changed, so the draft's ID - which
            // the hook's URL points at - has to exist before the session does. Mint it here instead of letting the
            // database default do it; `lapseId()` is the same 12-character NanoID the schema would have generated.
            const draftId = lapseId();
            const panelToken = generatePanelToken();

            const session = await lookout.createSession(undefined, {
                lapseUserId: caller.id,
                lapseUserHandle: caller.handle,
                source: "lapse",
            }, {
                clips: true,
                // Recording in the desktop app leaves this tab with no way of knowing the timelapse is done, so we ask
                // Lookout to send the user back to us the moment it compiles. Built here rather than accepted from the
                // caller: any client holding `timelapse:write` could otherwise have the desktop app open an arbitrary
                // URL in the user's default browser.
                redirectUrl: `${env.WEB_BASE_URL}/timelapse/handoff/${draftId}`,
                // Where the desktop app renders our publish flow, in place of that redirect. Unguessable because a
                // third-party iframe receives none of our cookies: this URL is all the panel has to prove which draft
                // it belongs to.
                panelUrl: `${env.WEB_BASE_URL}/lookout/panel/${panelToken}`,
            });

            const draft = await createLookoutDraft({
                id: draftId,
                lookoutSessionId: session.sessionId,
                lookoutToken: session.token,
                panelToken,
                ownerId: caller.id,
            }, { actor: stringifyActor(req.context.actor), mode: req.input.mode ?? null });

            return apiOk({
                draftId: draft.id,
                lookoutToken: session.token,
                lookoutApiBaseUrl: env.LOOKOUT_API_BASE_URL,
                lookoutSessionId: session.sessionId,
            });
        }),

    getLookoutDrafts: os.getLookoutDrafts
        .use(authorize("timelapse.getLookoutDrafts"))
        .handler(async (req) => {
            const caller = req.context.user;

            const mayPublish = actorHasScope(req.context.actor, "timelapse:write");

            // A draft's Lookout token is what a recorder uploads to, stops and resumes the recording with. That makes
            // it a way of *changing* the recording, so it is only read from the database - one of the few places
            // that does - and only handed out, for a caller that may write. Anyone else gets an empty one.
            const query = {
                where: { ownerId: caller.id, archivedAt: null },
                orderBy: { createdAt: "desc" },
            } as const;

            const drafts = mayPublish
                ? await database().draftLookoutTimelapse.findMany({ ...query, omit: { lookoutToken: false } })
                : (await database().draftLookoutTimelapse.findMany(query)).map(draft => ({ ...draft, lookoutToken: "" }));

            // A draft the user already answered in the desktop panel publishes as soon as its video is ready. This
            // runs at login, which is the first thing that happens after someone closes the app mid-compile - so it
            // is the likeliest place to notice.
            //
            // Gated on write scope: publishing creates a (possibly public) timelapse and pushes Hackatime heartbeats,
            // and this procedure is readable by tokens that hold neither. A read-only caller just doesn't get the
            // shortcut; the sweeper does it within a minute regardless.
            const published = new Set<string>();
            if (mayPublish) {
                await Promise.all(drafts.map(async (draft) => {
                    const finalized = await finalizeIfPending(draft);
                    if (finalized?.kind === "published")
                        published.add(draft.id);
                }));
            }

            const remaining = drafts.filter(draft => !published.has(draft.id));

            let batch: lookout.LookoutSessionBatch;
            try {
                batch = remaining.length > 0
                    ? await lookout.getSessions(remaining.map(draft => draft.lookoutSessionId))
                    : { sessions: new Map(), missing: new Set() };
            }
            catch (err) {
                // Lookout being down is Lookout's problem for the moment, not the user's, and the drafts are the
                // only link Lapse has to their recordings. List none of them rather than fail, and touch nothing.
                logWarning("Couldn't check Lookout sessions for the drafts list; leaving them alone.", { err, ownerId: caller.id });
                batch = { sessions: new Map(), missing: new Set() };
            }

            const results = await Promise.all(remaining.map(async (draft) => {
                const session = batch.sessions.get(draft.lookoutSessionId);
                if (session) {
                    return {
                        id: draft.id,
                        createdAt: draft.createdAt.getTime(),
                        lookoutSessionId: draft.lookoutSessionId,
                        lookoutToken: draft.lookoutToken,
                        lookoutStatus: session.session.status as string,
                        videoUrl: session.session.videoUrl as string | null,
                        thumbnailUrl: session.session.thumbnailUrl as string | null,
                        trackedSeconds: session.trackedSeconds,
                        recordedOnDesktop: lookout.isDesktopClient(session.clientInfo),
                    };
                }

                // Only a definitive "no such session" from Lookout means the draft is dead; a session that simply
                // didn't come back (because the whole lookup failed) is left alone.
                //
                // Archived rather than deleted: a proxy in front of Lookout can be wrong just as Lookout can, and
                // losing the draft over it would cut the user off from a recording that still exists.
                // Left to a caller that may write: archiving is a change, and read-only tokens can't make changes.
                if (mayPublish && batch.missing.has(draft.lookoutSessionId)) {
                    await archiveLookoutDraft(draft, "session-gone", {
                        actor: stringifyActor(req.context.actor),
                        detail: { missingFromBatch: true },
                    });
                }

                return null;
            }));

            return apiOk({
                drafts: results.filter((d): d is NonNullable<typeof d> => d !== null),
                lookoutApiBaseUrl: env.LOOKOUT_API_BASE_URL,
            });
        }),

    discardLookoutDraft: os.discardLookoutDraft
        .use(authorize("timelapse.discardLookoutDraft"))
        .handler(async (req) => {
            const caller = req.context.user;

            const draft = await database().draftLookoutTimelapse.findFirst({
                where: { id: req.input.id, ownerId: caller.id }
            });

            if (!draft)
                return apiOk({});

            await archiveLookoutDraft(draft, "discarded", { actor: stringifyActor(req.context.actor) });

            return apiOk({});
        }),

    getArchivedLookoutDrafts: os.getArchivedLookoutDrafts
        .use(authorize("timelapse.getArchivedLookoutDrafts"))
        .handler(async (req) => {
            const drafts = await database().draftLookoutTimelapse.findMany({
                where: { ownerId: req.context.user.id, archivedAt: { not: null } },
                orderBy: { archivedAt: "desc" },
            });

            const results = await Promise.all(drafts.map(async (draft) => {
                // Lookout is asked only for decoration. The archive is where people come looking for a recording
                // they've lost, so it has to list everything even when Lookout can't be reached.
                let session: Awaited<ReturnType<typeof lookout.getSession>> | null = null;

                try {
                    session = await lookout.getSession(draft.lookoutSessionId);
                }
                catch (err) {
                    logWarning(`Couldn't check Lookout session for archived draft ${draft.id}.`, { err, draftId: draft.id });
                }

                return {
                    id: draft.id,
                    createdAt: draft.createdAt.getTime(),
                    archivedAt: (draft.archivedAt ?? draft.createdAt).getTime(),
                    archivedReason: draft.archivedReason === "session-gone" ? "session-gone" as const : "discarded" as const,
                    lookoutSessionId: draft.lookoutSessionId,
                    lookoutStatus: session ? session.session.status : null,
                    thumbnailUrl: session ? session.session.thumbnailUrl : null,
                    trackedSeconds: session ? session.trackedSeconds : null,
                };
            }));

            return apiOk({ drafts: results });
        }),

    restoreLookoutDraft: os.restoreLookoutDraft
        .use(authorize("timelapse.restoreLookoutDraft"))
        .handler(async (req) => {
            const draft = await database().draftLookoutTimelapse.findFirst({
                where: { id: req.input.id, ownerId: req.context.user.id, archivedAt: { not: null } }
            });

            if (!draft)
                return apiErr("NOT_FOUND", "Couldn't find that archived recording!");

            // Checked first so a recording Lookout really has lost isn't restored only to be archived again by the
            // next draft listing.
            let status: string;

            try {
                status = (await lookout.getSession(draft.lookoutSessionId)).session.status;
            }
            catch (err) {
                if (lookout.isSessionGone(err))
                    return apiErr("NOT_FOUND", "Lookout no longer has this recording, so it can't be restored.");

                logWarning(`Couldn't check Lookout session while restoring draft ${draft.id}.`, { err, draftId: draft.id });
                return apiErr("ERROR", "Couldn't reach Lookout to check this recording. Please try again in a bit.");
            }

            await restoreLookoutDraft(draft, { actor: stringifyActor(req.context.actor) });

            return apiOk({ draftId: draft.id, lookoutStatus: status });
        }),

    pollLookoutStatus: os.pollLookoutStatus
        .use(authorize("timelapse.pollLookoutStatus"))
        .handler(async (req) => {
            const draft = await database().draftLookoutTimelapse.findFirst({
                where: { id: req.input.draftId, ownerId: req.context.user.id }
            });

            if (!draft)
                return apiErr("NOT_FOUND", "Couldn't find that draft!");

            // A draft with answers already in it (the user filled the panel in the desktop app)
            // publishes the moment we notice the video is ready. This poll is where a returning
            // user notices first, so take the chance rather than waiting for the next sweep.
            //
            // Write scope required, for the same reason as in getLookoutDrafts: this creates a
            // timelapse and pushes heartbeats, and polling status is otherwise a read.
            const mayPublish = actorHasScope(req.context.actor, "timelapse:write");
            const finalized = mayPublish ? await finalizeIfPending(draft) : null;
            if (finalized?.kind === "published") {
                return apiOk({
                    lookoutStatus: "complete",
                    videoUrl: finalized.timelapse.lookoutVideoUrl,
                    thumbnailUrl: finalized.timelapse.lookoutThumbnailUrl,
                    recordedOnDesktop: true,
                    publishedTimelapseId: finalized.timelapse.id,
                });
            }

            const session = await lookout.getSession(draft.lookoutSessionId);

            return apiOk({
                lookoutStatus: session.session.status,
                videoUrl: session.session.videoUrl,
                thumbnailUrl: session.session.thumbnailUrl,
                recordedOnDesktop: lookout.isDesktopClient(session.clientInfo),
                // Non-null when the desktop panel has already taken the user's answers, so the
                // website knows not to ask again.
                publishedTimelapseId: null,
            });
        }),

    publishFromLookout: os.publishFromLookout
        .use(authorize("timelapse.publishFromLookout"))
        .handler(async (req) => {
            const caller = req.context.user;

            if (req.input.visibility === "FAILED_PROCESSING")
                return apiErr("ERROR", "A timelapse can only be published as public or unlisted.");

            const draft = await database().draftLookoutTimelapse.findFirst({
                where: { id: req.input.draftId, ownerId: caller.id }
            });

            if (!draft)
                return apiErr("NOT_FOUND", "Couldn't find that draft!");

            const alreadyPublished = await database().timelapse.findFirst({
                where: { lookoutSessionId: draft.lookoutSessionId }
            });

            if (alreadyPublished)
                return apiErr("ERROR", "This session has already been published.");

            // Store the answers, then publish - the same two steps the desktop panel takes, so a
            // timelapse published from here and one published from the app cannot drift apart. If
            // the compile turns out not to be finished, the answers are already safe and the
            // sweeper finishes the job without the user.
            const pending = await storePublishIntent(draft, {
                name: req.input.name,
                description: req.input.description ?? "",
                visibility: req.input.visibility,
                hackatimeProject: req.input.hackatimeProject ?? null,
            });

            const outcome = await finalizeLookoutDraft(pending);

            if (outcome.kind === "failed")
                return apiErr("ERROR", "Lookout couldn't compile this recording.");

            if (outcome.kind === "rejected")
                return apiErr("ERROR", outcome.message);

            if (outcome.kind === "waiting")
                return apiErr("ERROR", `Lookout session is not ready yet (status: ${outcome.status}). Your details are saved and it will publish itself once the video is ready.`);

            return apiOk({ timelapse: dtoOwnedTimelapse(outcome.timelapse) });
        }),
});
