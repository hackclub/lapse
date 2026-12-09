import { BrowserHiddenVariantSchema, type BrowserHiddenVariant, type BrowserLabelVariant, type BrowserWarningVariant } from "@hackclub/lapse-api";

import { exposeFlag } from "@/flags.js";
import type * as safe from "@/secrets.js";

/**
 * A/B tests on the recording mode picker, to see what moves people from the Browser option to
 * the Lookout desktop app:
 *
 * - `browser-label`: whether and how the Browser option is labelled (see `BrowserLabelVariant`).
 * - `browser-warning`: whether starting a Browser recording first asks "are you sure?" and recommends the desktop app.
 * - `browser-hidden`: whether, on a computer, the Browser option is tucked behind a "Record in browser (less stable)"
 *   link, and whether that link sits under the Start button or above the options. Now a feature flag (see `flags.ts`
 *   and `docs/feature-flags.md`), run and read from the Flags tab of the admin panel. Users assigned before the move
 *   keep their variant through their `ExperimentAssignment` row.
 *
 * `browser-label` and `browser-warning` ended on 2026-12-01: everyone now gets the warning and a "Less stable" note under Browser, the two that moved
 * people to the desktop app. The endpoints stay for older clients and return `null`; the rows are kept for reference.
 */
export const BROWSER_HIDDEN_EXPERIMENT = "browser-hidden";

export async function assignBrowserLabelVariant(_user: safe.User): Promise<BrowserLabelVariant | null> {
    return null;
}

export async function assignBrowserWarningVariant(_user: safe.User): Promise<BrowserWarningVariant | null> {
    return null;
}

/**
 * For clients from before flags, which only asked on Windows, macOS and Linux - so that's what they are.
 */
export async function assignBrowserHiddenVariant(user: safe.User): Promise<BrowserHiddenVariant | null> {
    const value = await exposeFlag(BROWSER_HIDDEN_EXPERIMENT, { user, deviceId: null, properties: { platform: "windows" } });
    const parsed = BrowserHiddenVariantSchema.safeParse(value);

    return parsed.success ? parsed.data : null;
}
