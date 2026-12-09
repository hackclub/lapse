import type { FlagMetric } from "@hackclub/lapse-api";

/**
 * The statistics behind experiment results. Kept free of I/O so they can be tested on their own.
 */

const Z_95 = 1.959963984540054;

/** The standard normal CDF, by Abramowitz and Stegun 7.1.26 (absolute error under 1.5e-7). */
export function normalCdf(x: number): number {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erf = 1 - poly * Math.exp(-(x * x) / 2);

    return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** A conversion rate with its 95% Wilson score interval, which stays sensible for tiny samples and rates near 0 or 1. */
export function conversionMetric(conversions: number, exposures: number): FlagMetric {
    if (exposures === 0)
        return { conversions, rate: 0, low: 0, high: 0 };

    const rate = conversions / exposures;
    const z2 = Z_95 * Z_95;
    const denominator = 1 + z2 / exposures;
    const centre = (rate + z2 / (2 * exposures)) / denominator;
    const margin = (Z_95 * Math.sqrt(rate * (1 - rate) / exposures + z2 / (4 * exposures * exposures))) / denominator;

    return { conversions, rate, low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

/** The two-sided p-value of a pooled two-proportion z-test. */
export function twoProportionPValue(controlConversions: number, controlExposures: number, conversions: number, exposures: number): number {
    if (controlExposures === 0 || exposures === 0)
        return 1;

    const pooled = (controlConversions + conversions) / (controlExposures + exposures);
    const se = Math.sqrt(pooled * (1 - pooled) * (1 / controlExposures + 1 / exposures));
    if (se === 0)
        return 1;

    const z = (conversions / exposures - controlConversions / controlExposures) / se;
    return Math.min(1, 2 * (1 - normalCdf(Math.abs(z))));
}

/**
 * The probability that the variant's true conversion rate beats the control's, with a uniform Beta(1, 1) prior on
 * each, approximating both posteriors as normal.
 */
export function chanceToBeat(controlConversions: number, controlExposures: number, conversions: number, exposures: number): number {
    const posterior = (successes: number, trials: number) => {
        const a = successes + 1;
        const b = trials - successes + 1;
        return { mean: a / (a + b), variance: (a * b) / ((a + b) ** 2 * (a + b + 1)) };
    };

    const control = posterior(controlConversions, controlExposures);
    const variant = posterior(conversions, exposures);

    return normalCdf((variant.mean - control.mean) / Math.sqrt(control.variance + variant.variance));
}
