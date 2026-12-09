import { useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import { FLAG_EXPERIMENT_GOALS, type FlagExperimentGoal, type FlagExperimentResults } from "@hackclub/lapse-api";

import { api } from "@/api";
import { AdminButton, ErrorNote, percent, SectionTitle } from "@/components/admin/flags/controls";

const VARIANT_COLOURS = ["bg-muted", "bg-red", "bg-cyan", "bg-orange", "bg-green", "bg-blue"];

function verdict(chance: number, pValue: number): { text: string; tone: string } {
  if (pValue < 0.05 && chance > 0.5)
    return { text: "Winning", tone: "text-green" };

  if (pValue < 0.05)
    return { text: "Losing", tone: "text-red" };

  return { text: "Not significant yet", tone: "text-muted" };
}

function RateBar({ low, rate, high, scale }: { low: number; rate: number; high: number; scale: number }) {
  const at = (value: number) => `${Math.min(100, scale === 0 ? 0 : value / scale * 100)}%`;

  return (
    <div className="relative h-2 w-full min-w-24 rounded-full bg-tint/[0.05]" aria-hidden>
      <div className="absolute inset-y-0 rounded-full bg-tint/15" style={{ left: at(low), width: `calc(${at(high)} - ${at(low)})` }} />
      <div className="absolute inset-y-[-3px] w-0.5 rounded-full bg-fg" style={{ left: at(rate) }} />
    </div>
  );
}

function ExposureChart({ results }: { results: FlagExperimentResults }) {
  const variants = results.variants.map(variant => variant.variant);
  const max = Math.max(1, ...results.exposuresOverTime.map(day => Object.values(day.counts).reduce((a, b) => a + b, 0)));

  if (results.exposuresOverTime.length === 0)
    return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-20 items-end gap-[3px]" role="img" aria-label="New exposures per day">
        {results.exposuresOverTime.map(day => (
          <div
            key={day.day}
            title={`${new Date(day.day).toLocaleDateString(undefined, { timeZone: "UTC" })}: ${variants.map(v => `${v} ${day.counts[v] ?? 0}`).join(", ")}`}
            className="flex min-w-1 flex-1 flex-col-reverse overflow-hidden rounded-t-[3px]"
            style={{ height: `${Object.values(day.counts).reduce((a, b) => a + b, 0) / max * 100}%` }}
          >
            {variants.map((variant, i) => (
              <div key={variant} className={VARIANT_COLOURS[i % VARIANT_COLOURS.length]} style={{ flexGrow: day.counts[variant] ?? 0 }} />
            ))}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-3 text-xs text-muted">
        {variants.map((variant, i) => (
          <span key={variant} className="flex items-center gap-1.5">
            <span className={clsx("size-2 rounded-full", VARIANT_COLOURS[i % VARIANT_COLOURS.length])} />
            {variant}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * How each variant of an experiment is doing on its goal, against the control, with the other goals alongside.
 */
export function ExperimentResults({ flagKey, refreshKey }: { flagKey: string; refreshKey: number }) {
  const [results, setResults] = useState<FlagExperimentResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await api.admin.flags.results({ key: flagKey });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      setResults(res.data);
    }
    catch (err) {
      console.error("(admin/flags) couldn't load results", err);
      setError("Couldn't load the results.");
    }
    finally {
      setLoading(false);
    }
  }, [flagKey]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const goals = Object.keys(FLAG_EXPERIMENT_GOALS) as FlagExperimentGoal[];
  const primary = results?.goal;
  const scale = results && primary ? Math.max(0.0001, ...results.variants.map(variant => variant.metrics[primary].high)) : 1;
  const totalExposures = results?.variants.reduce((sum, variant) => sum + variant.exposures, 0) ?? 0;

  return (
    <section className="flex flex-col gap-4">
      <SectionTitle action={<AdminButton icon="rep" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</AdminButton>}>
        Results
      </SectionTitle>

      <ErrorNote error={error} />

      {results && primary && (
        <>
          <p className="text-sm text-muted">
            {totalExposures.toLocaleString()} {totalExposures === 1 ? "user" : "users"} exposed since {new Date(results.startedAt).toLocaleDateString()}
            {results.endedAt && <> - ended {new Date(results.endedAt).toLocaleDateString()}</>}.
            {" "}Goal: <span className="text-fg">{FLAG_EXPERIMENT_GOALS[primary].toLowerCase()}</span>, counted only after a user first saw their variant.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4 font-semibold">Variant</th>
                  <th className="py-2 pr-4 font-semibold">Exposed</th>
                  <th className="py-2 pr-4 font-semibold">{FLAG_EXPERIMENT_GOALS[primary]}</th>
                  <th className="py-2 pr-4 font-semibold w-40">95% interval</th>
                  <th className="py-2 pr-4 font-semibold">Lift</th>
                  <th className="py-2 pr-4 font-semibold">Chance to beat control</th>
                  <th className="py-2 font-semibold">p</th>
                </tr>
              </thead>
              <tbody>
                {results.variants.map((variant, i) => {
                  const metric = variant.metrics[primary];
                  const comparison = variant.comparison;
                  const call = comparison && verdict(comparison.chanceToBeatControl, comparison.pValue);

                  return (
                    <tr key={variant.variant} className="border-t border-tint/[0.06]">
                      <td className="py-3 pr-4">
                        <span className="flex items-center gap-2 font-mono text-[13px] text-fg">
                          <span className={clsx("size-2 rounded-full", VARIANT_COLOURS[i % VARIANT_COLOURS.length])} />
                          {variant.variant}
                          {i === 0 && <span className="font-sans text-xs text-muted">control</span>}
                        </span>
                      </td>
                      <td className="py-3 pr-4 tabular-nums">{variant.exposures.toLocaleString()}</td>
                      <td className="py-3 pr-4 tabular-nums">
                        <span className="text-fg">{percent(metric.rate)}</span>
                        <span className="text-muted"> ({metric.conversions.toLocaleString()})</span>
                      </td>
                      <td className="py-3 pr-4">
                        <div className="flex flex-col gap-1">
                          <RateBar low={metric.low} rate={metric.rate} high={metric.high} scale={scale} />
                          <span className="text-xs text-muted tabular-nums">{percent(metric.low)} – {percent(metric.high)}</span>
                        </div>
                      </td>
                      <td className={clsx("py-3 pr-4 tabular-nums", comparison?.lift != null && (comparison.lift > 0 ? "text-green" : comparison.lift < 0 ? "text-red" : ""))}>
                        {comparison ? (comparison.lift === null ? "—" : `${comparison.lift > 0 ? "+" : ""}${percent(comparison.lift)}`) : "—"}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        {comparison && call
                          ? <span className="flex flex-col"><span className="text-fg">{percent(comparison.chanceToBeatControl)}</span><span className={clsx("text-xs", call.tone)}>{call.text}</span></span>
                          : "—"}
                      </td>
                      <td className="py-3 tabular-nums text-muted">{comparison ? comparison.pValue.toFixed(3) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-4 font-semibold">Other goals</th>
                  {goals.filter(goal => goal !== primary).map(goal => <th key={goal} className="py-2 pr-4 font-semibold">{FLAG_EXPERIMENT_GOALS[goal]}</th>)}
                </tr>
              </thead>
              <tbody>
                {results.variants.map(variant => (
                  <tr key={variant.variant} className="border-t border-tint/[0.06]">
                    <td className="py-2 pr-4 font-mono text-[13px] text-fg">{variant.variant}</td>
                    {goals.filter(goal => goal !== primary).map(goal => (
                      <td key={goal} className="py-2 pr-4 tabular-nums">
                        {percent(variant.metrics[goal].rate)}
                        <span className="text-muted"> ({variant.metrics[goal].conversions})</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ExposureChart results={results} />
        </>
      )}
    </section>
  );
}
