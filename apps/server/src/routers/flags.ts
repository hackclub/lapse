import { implement } from "@orpc/server";
import { flagsRouterContract } from "@hackclub/lapse-api";

import { logMiddleware, type Context } from "@/router.js";
import { authorize } from "@/policies.js";
import { apiOk } from "@/common.js";
import { evaluateFlags, exposeFlag, type FlagSubject } from "@/flags.js";
import type * as safe from "@/secrets.js";

const os = implement(flagsRouterContract)
    .$context<Context>()
    .use(logMiddleware);

function subjectOf(user: safe.User | null, input: { deviceId: string; properties: FlagSubject["properties"] }): FlagSubject {
    return { user, deviceId: input.deviceId, properties: input.properties };
}

export default os.router({
    evaluate: os.evaluate
        .use(authorize("flags.evaluate"))
        .handler(async (req) => {
            return apiOk({ flags: await evaluateFlags(subjectOf(req.context.user, req.input)) });
        }),

    expose: os.expose
        .use(authorize("flags.expose"))
        .handler(async (req) => {
            return apiOk({ value: await exposeFlag(req.input.key, subjectOf(req.context.user, req.input)) });
        }),
});
