import z from "zod";
import { oc } from "@orpc/contract";

import { apiResult, LapseId } from "@/common";
import { contract, NO_INPUT } from "@/internal";
import { ROUTER_TAGS } from "@/tags";
import { TimelapseSchema } from "@/contracts/timelapse";

export type OAuthErrorCode = z.infer<typeof OAuthErrorCodeSchema>;
export const OAuthErrorCodeSchema = z.enum([
    "state_mismatch", // provided state is different from the one stored in cookie - possible CSRF
    "server_error", // something went wrong internally - yell at @ascpixi to the look at logs!

    // Any OAuth error that starts with "upstream_" is custom-defined by Lapse and indicates that something
    // went wrong while interfacing with Hackatime. This is not necessarily Hackatime's fault!
    "upstream_token_exchange_failed", // token exchange between Lapse and Hackatime failed
    "upstream_identity_query_failed", // we tried to ask Hackatime who the user is, but that failed
    "upstream_data_missing", // Hackatime didn't give us the data we need
    "upstream_data_malformed", // something's wrong with what Hackatime returned
    "upstream_state_mismatch", // state provided by Hackatime is different from the one stored in cookie - possible CSRF
    "upstream_server_error", // something went wrong with Hackatime
    "upstream_access_denied", // user denied Lapse's access to their Hackatime identity

    // The errors below directly map to the ones returned by Hackatime.
    // See https://github.com/hackclub/hackatime/blob/66f928ca2462372f9ba95b6efb929e33b1ced716/config/locales/doorkeeper.en.yml#L95-L109.
    "upstream_invalid_request",
    "upstream_invalid_redirect_uri",
    "upstream_unauthorized_client",
    "upstream_invalid_scope",
    "upstream_invalid_code_challenge_method",
    "upstream_temporarily_unavailable"
]);

export const authRouterContract = oc.tag(ROUTER_TAGS.auth).router({
    authorize: contract("GET", "/auth/authorize")
        .route({
            successStatus: 307,
            inputStructure: "detailed",
            outputStructure: "detailed",
            description: `
                Initiates the regular OAuth2 flow for Lapse authentication, possibly asking the user to log in via Hackatime, and, for non-canonical
                (third-party) clients, asking for consent.

                **This is a user-agent endpoint.** Clients are expected to open it in a browser (or browser-equivalent) environment - that is,
                it will redirect the user to a user-facing HTML/CSS/JS webpage. It should NOT be queried directly.
            `
        })
        .input(z.object({
            query: z.object({
                // This is not in our usual naming convention, as we're following OAuth's spec.
                response_type: z.literal("code"),
                client_id: z.string(),
                redirect_uri: z.url(),
                scope: z.string(),
                state: z.string(),
                code_challenge: z.string(),
                code_challenge_method: z.literal("S256") // we don't allow plain!
            })
        }))
        .output(z.object({
            status: z.literal(307).optional(),
            headers: z.record(z.string(), z.string()).optional(),
            body: z.any().optional(),
        })),

    grantConsent: contract("POST", "/auth/grantConsent")
        .route({ description: "Generates a token that represents approved consent to a pending OAuth2 request. **This can only be called when authenticated with the `elevated` scope, which is only available to the canonical app.**" })
        .input(z.object({
            clientId: z.string()
                .describe("The client ID to issue the consent token for."),

            state: z.string()
                .describe("The state variable, to prevent CSRF attacks."),

            scopes: z.string().array()
                .describe("The scopes to grant access to.")
        }))
        .output(z.object({
            token: z.jwt()
                .describe("The token that should be passed to /auth/continue in order to continue the OAuth2 authorization flow.")
        })),

    session: contract("POST", "/auth/session")
        .route({ description: "Moves an access token the Lapse website used to keep in the browser's storage into its session cookie. Only the website has any use for this: for a request from anywhere else it does nothing, and answers `bearer`." })
        .input(z.object({
            token: z.string().max(4096)
                .describe("The access token to move."),

            confirm: z.boolean().optional()
                .describe("Set on a second call, which the browser makes with the cookie it was given by the first. Only then is `token` revoked.")
        }))
        .output(apiResult({
            mode: z.enum(["cookie", "bearer"])
                .describe("`cookie` if the session lives in the cookie now and `token` should be forgotten; `bearer` if `token` should go on being sent.")
        })),

    token: contract("POST", "/auth/token")
        .route({
            description: "Exchanges an authorization code for an access token.",
            inputStructure: "detailed",
            outputStructure: "detailed"
        })
        .input(z.object({
            // We expect this to be application/x-www-form-urlencoded - oRPC should handle that here:
            //      https://github.com/middleapi/orpc/blob/819ed2e0897b18a5d6a4ca85ba68568f055004a1/packages/openapi-client/src/adapters/standard/openapi-serializer.ts#L72-L74
            body: z.object({
                grant_type: z.literal("authorization_code"),
                code: z.string(),
                redirect_uri: z.url(),
                client_id: z.string().optional(),
                client_secret: z.string().optional(),
                code_verifier: z.string().optional(),

                // Sent by the Lapse website, which is then given its session as a cookie, and an empty `access_token`.
                session: z.literal("cookie").optional()
            })
        }))
        .output(z.object({
            status: z.literal(200),
            headers: z.record(z.string(), z.string()).optional(),
            body: z.object({
                access_token: z.string(),
                expires_in: z.number().gt(0),
                refresh_token: z.string().optional(),
                token_type: z.literal("Bearer"),
                scope: z.string()
            })
        })),

    signInWithPassword: contract("POST", "/auth/password")
        .route({
            description: `
                Signs in to an account that can't go through Hackatime, such as the one given to app store reviewers, and continues
                the OAuth2 flow of the canonical client. Returns the URI the user-agent would have been redirected to, carrying the
                authorization code, which is then exchanged at /auth/token like any other. Only enabled when the server is configured
                with such an account; otherwise, every attempt fails.
            `
        })
        .input(z.object({
            email: z.string(),
            password: z.string(),
            clientId: z.string(),
            redirectUri: z.url(),
            scope: z.string(),
            state: z.string(),
            codeChallenge: z.string()
                .describe("The S256 PKCE code challenge, as in /auth/authorize.")
        }))
        .output(apiResult({
            redirectUri: z.url()
        })),

    startTvSignIn: contract("POST", "/auth/tv/start")
        .route({
            description: `
                Begins signing in on a TV, which has no browser of its own: it shows a QR code, and the user approves it on their
                phone (at \`verificationUrl\`). The TV then polls /auth/tv/poll, and ends up with the redirect /auth/authorize would
                have given it, for the client \`svc_lapse_tv\`. That client can only read.
            `
        })
        .input(z.object({
            state: z.string().min(1).max(256),
            codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
                .describe("The S256 PKCE code challenge, as in /auth/authorize.")
        }))
        .output(apiResult({
            pollToken: z.string()
                .describe("Identifies this sign-in to /auth/tv/poll. Never show it: only `userCode` is for the user."),

            userCode: z.string()
                .describe("What the TV shows for the user to compare, or type in, like `BCD-FGH`."),

            verificationUrl: z.url()
                .describe("Where to approve the sign-in, without the code. Short enough to type."),

            verificationUrlComplete: z.url()
                .describe("The same with the code filled in, for the QR code."),

            expiresIn: z.number()
                .describe("How long the code is good for, in seconds."),

            interval: z.number()
                .describe("How long to wait between polls, in seconds.")
        })),

    pollTvSignIn: contract("POST", "/auth/tv/poll")
        .route({ description: "Asks whether a sign-in begun with /auth/tv/start has been answered yet." })
        .input(z.object({
            pollToken: z.string().max(128)
        }))
        .output(apiResult({
            status: z.enum(["pending", "approved", "denied", "expired"]),
            redirectUri: z.url().optional()
                .describe("Once approved: the redirect URI, carrying `state` and an authorization code to exchange at /auth/token.")
        })),

    findTvSignIn: contract("POST", "/auth/tv/find")
        .route({ description: "Checks that a TV is waiting with the given code. Only the Lapse website may call this." })
        .input(z.object({
            code: z.string().max(32)
        }))
        .output(apiResult({
            code: z.string()
                .describe("The code as the TV shows it."),
            expiresAt: z.number()
                .describe("When the code stops working, in milliseconds from the Unix epoch.")
        })),

    answerTvSignIn: contract("POST", "/auth/tv/answer")
        .route({ description: "Signs the calling user in on the TV showing the given code, or turns it down. A code can be answered once. Only the Lapse website may call this, and only soon after the user signed in to it." })
        .input(z.object({
            code: z.string().max(32),
            approve: z.boolean()
        }))
        .output(apiResult({})),

    hackatimeCallback: contract()
        .route({
            method: "GET",
            path: "/auth/hackatimeCallback",
            inputStructure: "detailed",
            outputStructure: "detailed",
            successStatus: 307
        })
        .input(z.object({
            query: z.object({
                code: z.string().optional(),
                state: z.string().optional(),
                error: z.string().optional()
            })
        }))
        .output(z.object({
            status: z.literal(307),
            headers: z.record(z.string(), z.string())
        })),

    continue: contract()
        .route({
            method: "GET",
            path: "/auth/continue",
            inputStructure: "detailed",
            outputStructure: "detailed",
            successStatus: 307
        })
        .input(z.object({
            query: z.object({
                consentToken: z.jwt()
            })
        }))
        .output(z.object({
            status: z.literal(307),
            headers: z.record(z.string(), z.string()).optional(),
            body: z.any().optional()
        }))
});
