import { z } from "zod";
import { raise } from "@hackclub/lapse-shared";
import { oc } from "@orpc/contract";

import { LapseId, LapseDate, WebUrl, apiResult } from "@/common";
import { contract, NO_INPUT, NO_OUTPUT } from "@/internal";
import { ROUTER_TAGS } from "@/tags";

/**
 * Represents the permission level of a user.
 */
export type PermissionLevel = z.infer<typeof PermissionLevelSchema>;
export const PermissionLevelSchema = z.enum([
    "USER",  // normal permissions
    "ADMIN", // same as "USER", but adds the ability to remove and review projects
    "ROOT", // same as "ADMIN", but adds the ability to change the permissions of non-owners, alongside full project editing permissions
]);

export function permissionLevelOrdinal(level: PermissionLevel) {
    return (
        level == "USER" ? 0 :
        level == "ADMIN" ? 1 :
        level == "ROOT" ? 2 :
        raise(new Error(`'${level}' is not a valid permission level.`))
    );
}

/**
 * Represents a device that belongs to a user, which contains a private passkey. Passkeys are always stored only on the client - never on the server.
 */
export type KnownDevice = z.infer<typeof KnownDeviceSchema>;
export const KnownDeviceSchema = z.object({
    /**
     * The ID of the device.
     */
    id: z.uuid(),

    /**
     * A user-defined name for the device.
     */
    name: z.string()
});

/**
 * The minimum length for a user handle.
 */
export const MIN_HANDLE_LENGTH = 3;

/**
 * The maximum length for a user handle.
 */
export const MAX_HANDLE_LENGTH = 16;

/**
 * The maximum length for a user bio.
 */
export const MAX_BIO_LENGTH = 160;

/**
 * The maximum length for a user display name.
 */
export const MAX_DISPLAY_NAME_LENGTH = 24;

export const UserHandle = z.string().min(MIN_HANDLE_LENGTH).max(MAX_HANDLE_LENGTH);
export const UserDisplayName = z.string().min(1).max(MAX_DISPLAY_NAME_LENGTH);

/**
 * A handle or display name as stored, for responses. The length limits above only apply to what a user sets: some
 * accounts predate them, and a response that failed validation would lock those users out of their own account.
 */
export const StoredUserHandle = z.string();
export const StoredUserDisplayName = z.string();
export const UserBio = z.string().max(MAX_BIO_LENGTH).default("");
export const UserUrlList = z.array(z.url().max(64).min(1)).max(4);

/**
 * The cooldown period in milliseconds for changing a handle (24 hours).
 */
export const HANDLE_CHANGE_COOLDOWN_MS = 24 * 60 * 60 * 1000; 

/**
 * Data associated with a user model that should be exposed only to the represented user or
 * administrators.
 */
export type PrivateUserData = z.infer<typeof PrivateUserDataSchema>;
export const PrivateUserDataSchema = z.object({
    permissionLevel: PermissionLevelSchema,
    devices: z.array(KnownDeviceSchema),

    /**
     * Whether the user needs to re-authenticate. This is `true` when, for example, the user has authenticated
     * with Slack before, but has not yet logged in with Hackatime.
     */
    needsReauth: z.boolean()
});

/**
 * Represents a public view of a user.
 */
export type PublicUser = z.infer<typeof PublicUserSchema>;
export const PublicUserSchema = z.object({
    /**
     * The unique ID of the user.
     */
    id: LapseId,

    /**
     * The date when the user created their account.
     */
    createdAt: LapseDate,

    /**
     * The unique handle of the user.
     */
    handle: StoredUserHandle,

    /**
     * The display name of the user. Cannot be blank.
     */
    displayName: StoredUserDisplayName,

    /**
     * The profile picture URL of the user.
     */
    profilePictureUrl: z.url(),

    /**
     * The bio of the user. Maximum of 160 characters.
     */
    bio: UserBio,

    /**
     * Featured URLs that should be displayed on the user's page. This array has a maximum of 4 members.
     */
    urls: UserUrlList,

    /**
     * The ID of the user in Hackatime.
     */
    hackatimeId: z.string().nullable(),

    /**
     * The ID of the user in the Hack Club Slack.
     */
    // Slack user IDs start with `U`, or `W` on Enterprise Grid workspaces. Rejecting `W` here would 500
    // every request that returns such a user (output validation failure), locking them out entirely.
    slackId: z.string().regex(/^[UW][A-Z0-9]+$/).nullable()
});

/**
 * Represents a user, including all private fields.
 */
export type User = z.infer<typeof UserSchema>;
export const UserSchema = PublicUserSchema.safeExtend({
    /**
     * Fields only accessible to the owning user or administrators. Not present for a public
     * view of the user.
     */
    private: PrivateUserDataSchema
});

export const userRouterContract = oc.tag(ROUTER_TAGS.user).router({
    myself: contract("GET", "/user/myself")
        .route({ description: "Gets the information about the calling user. If the caller is not authenticated, returns `null` as the `user`." })
        .input(NO_INPUT)
        .output(
            apiResult({
                user: UserSchema.nullable()
            })
        ),

    query: contract("GET", "/user/query")
        .route({ description: "Finds a profile by its handle, ID, or Hackatime ID." })
        .input(
            z.object({
                id: LapseId.optional()
                    .describe("The ID of the profile to query. Can be undefined if another field is specified."),

                handle: UserHandle.optional()
                    .describe("The handle of the profile to query. Can be undefined if another field is specified."),

                hackatimeId: z.coerce.number().min(1).optional()
                    .describe("The Hackatime ID of the profile to query. Can be undefined if another field is specified."),
            })
        )
        .output(
            apiResult({
                user: z.union([UserSchema, PublicUserSchema]).nullable()
            })
        ),

    queryByEmail: contract("GET", "/user/queryByEmail")
        .route({ description: "Finds a profile by its e-mail. Only administrators and program keys can call this endpoint." })
        .input(
            z.object({
                email: z.email()
                    .describe("The case-sensitive e-mail of the user to look up.")
            })
        )
        .output(
            apiResult({
                user: PublicUserSchema.nullable()
                    .describe("The found user. `null` if no user exists with that -email")
            })
        ),

    update: contract("PATCH", "/user/update")
        .route({ description: "Updates user profile information." })
        .input(
            z.object({
                id: LapseId
                    .describe("The ID of the target user to edit. If the calling user has their permissionLevel set to 'USER', this field can only be set to their ID."),
                
                changes: z.object({
                    handle: UserHandle.optional(),
                    displayName: UserDisplayName.optional(),
                    bio: UserBio.optional(),
                    urls: z.array(WebUrl.max(64).min(1)).max(4).optional()
                })
                    .describe("The changes to apply to the user profile.")
            })
        )
        .output(
            apiResult({
                user: UserSchema
                    .describe("The new state of the user, after applying the updates.")
            })
        ),

    getDevices: contract("GET", "/user/getDevices")
        .route({ description: "Gets all devices registered by the currently authenticated user." })
        .input(NO_INPUT)
        .output(
            apiResult({
                devices: z.array(KnownDeviceSchema)
            })
        ),

    registerDevice: contract("POST", "/user/registerDevice")
        .route({ description: "Creates a new device owned by a user, allocating a new, unique ID." })
        .input(
            z.object({
                name: z.string()
                    .describe("The initial string to use as the user-friendly device display name.")
            })
        )
        .output(
            apiResult({
                device: KnownDeviceSchema
            })
        ),

    removeDevice: contract("DELETE", "/user/removeDevice")
        .route({ description: "Removes a device owned by a user." })
        .input(
            z.object({
                id: LapseId
                    .describe("The ID of the device to remove. The device must be owned by the calling user.") 
            })
        )
        .output(NO_OUTPUT),

    signOut: contract("POST", "/user/signOut")
        .route({ description: "Signs out the current session by revoking the access token used to authenticate the request. Other sessions, as well as tokens issued to third-party apps, are left untouched." })
        .input(NO_INPUT)
        .output(NO_OUTPUT),

    hackatimeProjects: contract("GET", "/user/hackatimeProjects")
        .route({ description: "Gets a list of Hackatime projects that have been associated with the user's timelapses, including the total hour counts." })
        .input(NO_INPUT)
        .output(
            apiResult({
                projects: z.array(
                    z.object({
                        name: z.string().min(1)
                            .describe("The name of the project."),

                        time: z.number().nonnegative()
                            .describe("The amount of time spent timelapsing.")
                    })
                )
                    .describe("All of the Hackatime projects associated with timelapses.")
            })
        ),

    getTotalTimelapseTime: contract("GET", "/user/getTotalTimelapseTime")
        .route({ description: "Queries the aggregate duration of all timelapses of a given user." })
        .input(
            z.object({
                id: LapseId.nullable()
                    .describe("The ID of the user to query the total timelapse time of. If `null`, and the user is authenticated, the user's ID is used instead.")
            })
        )
        .output(
            apiResult({
                time: z.number().nonnegative()
                    .describe("The aggregate duration of all timelapses of the queried user.")
            })
        ),

    emitHeartbeat: contract("POST", "/user/emitHeartbeat")
        .route({ description: "Updates the last heartbeat time of the calling user to the current date. This is used to detect active users." })
        .input(NO_INPUT)
        .output(NO_OUTPUT),

    // Do note: as device UUIDs can be queried globally by all devices, all device keys are NOT used for security purposes. They are purely to prevent the case of two devices "colliding" when
    // exchanging keys, and to show the user which device the request came from. We trust all devices that have been authenticated.

    requestKeyRelay: contract("POST", "/user/requestKeyRelay")
        .route({ description: "Creates a request for a specific device to relay its key to the calling device. Only one key relay request can exist at one time." })
        .input(
            z.object({
                targetDevice: z.uuid()
                    .describe("The device ID the client is interested in receiving the key for."),

                callingDevice: z.uuid()
                    .describe("The device ID that is calling this endpoint.")
            })
        )
        .output(
            apiResult({
                exchangeId: z.uuid()
                    .describe("The exchange request UUID. This should be used to poll the status of the exchange with `receiveKeyRelay`. If `null`, another key exchange is in progress with the target device.")
            })
        ),

    queryKeyRelayRequest: contract("GET", "/user/queryKeyRelayRequest")
        .route({ description: "Queries the current key relay request to the calling device, if one exists." })
        .input(
            z.object({
                callingDevice: z.uuid()
                    .describe("The device to fetch the current requests for.")
            })
        )
        .output(
            apiResult({
                request: z.object({
                    exchangeId: z.uuid()
                        .describe("The exchange request UUID to use with `provideKeyRelay` or `denyKeyRelay`."),
                    callingDevice: z.uuid()
                        .describe("The device ID that requests the exchange.")
                })
                    .nullable()
                    .describe("The current request. If `null`, no request is pending currently.")
            })
        ),

    provideKeyRelay: contract("POST", "/user/provideKeyRelay")
        .route({ description: "Provides a device key for relay transfer to another device. The key is stored in-memory with a short TTL, and can only be retrieved once via `receiveKeyRelay`." })
        .input(
            z.object({
                exchangeId: z.uuid()
                    .describe("The exchange request UUID to fulfill."),

                deviceKey: z.hex()
                    .describe("The 128-bit device key in lowercase hex.")
            })
        )
        .output(NO_OUTPUT),

    denyKeyRelay: contract("POST", "/user/denyKeyRelay")
        .route({ description: "Denies a request for relay transfer to another device." })
        .input(
            z.object({
                exchangeId: z.uuid()
            })
        )
        .output(NO_OUTPUT),

    receiveKeyRelay: contract("POST", "/user/receiveKeyRelay")
        .route({ description: "Receives a device key previously relayed with `provideKeyRelay`. Consumes the relay entry on success." })
        .input(
            z.object({
                exchangeId: z.uuid()
                    .describe("The exchange request UUID, received from `requestKeyRelay`.")
            })
        )
        .output(
            apiResult({
                relay: z.object({
                    deviceId: z.uuid(),
                    deviceKey: z.hex()
                }).nullable()
                    .describe("The relayed device key, or `null` if no relay is pending.")
            })
        )
});
