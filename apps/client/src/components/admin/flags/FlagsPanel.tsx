import { useCallback, useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { motion, useReducedMotion } from "motion/react";
import { Skeleton } from "skullet/react";
import { toast } from "sonner";
import type { FeatureFlag, FlagCohort, FlagRule } from "@hackclub/lapse-api";

import { api } from "@/api";
import { CohortsView } from "@/components/admin/flags/CohortsView";
import { AdminButton, ErrorNote, Pill, Switch, TextBox } from "@/components/admin/flags/controls";
import { FlagEditor } from "@/components/admin/flags/FlagEditor";
import { FlagHistory } from "@/components/admin/flags/FlagHistory";
import { InspectView } from "@/components/admin/flags/InspectView";
import { SAMPLE_FLAGS } from "@/samples";

type View = "flags" | "cohorts" | "inspect" | "history";

const VIEWS: { id: View; label: string }[] = [
  { id: "flags", label: "Flags" },
  { id: "cohorts", label: "Cohorts" },
  { id: "inspect", label: "Inspect a user" },
  { id: "history", label: "History" },
];

function ruleSummary(rule: FlagRule, cohorts: FlagCohort[]): string {
  const who = rule.conditions.length === 0
    ? "everyone"
    : rule.conditions.length === 1 && rule.conditions[0].type === "cohort"
      ? `${rule.conditions[0].negate ? "not " : ""}${cohorts.find(c => c.key === (rule.conditions[0] as { cohort: string }).cohort)?.name ?? "a cohort"}`
      : rule.description || `${rule.conditions.length} ${rule.conditions.length === 1 ? "condition" : "conditions"}`;

  return `${rule.rollout}% of ${who}`;
}

function summary(flag: FeatureFlag, cohorts: FlagCohort[]): string {
  const parts = flag.rules.map(rule => ruleSummary(rule, cohorts));
  if (flag.overrides.length > 0)
    parts.push(`${flag.overrides.length} pinned`);

  return parts.length === 0 ? "Nobody" : parts.join(" · ");
}

function FlagStatus({ flag }: { flag: FeatureFlag }) {
  if (flag.archivedAt)
    return <Pill tone="muted">Archived</Pill>;

  if (flag.experimentStartedAt && !flag.experimentEndedAt)
    return <Pill tone="info">Experiment · {flag.exposures.toLocaleString()}</Pill>;

  if (flag.variants.length > 0)
    return <Pill tone="muted">{flag.variants.length} variants</Pill>;

  return null;
}

function ViewSwitch({ value, onChange }: { value: View; onChange: (view: View) => void }) {
  const reduceMotion = useReducedMotion();

  return (
    <div role="radiogroup" aria-label="Show" className="admin-field flex h-10 w-fit max-w-full gap-0.5 overflow-x-auto rounded-[12px] p-1">
      {VIEWS.map(view => {
        const selected = view.id === value;

        return (
          <button
            key={view.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(view.id)}
            className={clsx(
              "relative shrink-0 cursor-pointer rounded-[9px] px-3 text-sm font-bold transition-colors duration-200",
              selected ? "text-white" : "text-muted hover:text-smoke"
            )}
          >
            {selected && (
              <motion.span
                layoutId="flags-view-thumb"
                transition={reduceMotion ? { duration: 0 } : { type: "spring", visualDuration: 0.28, bounce: 0.12 }}
                className="admin-thumb absolute inset-0 rounded-[9px]"
              />
            )}
            <span className="relative">{view.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The Flags tab of the admin panel: feature flags and experiments, the cohorts they target, a per-user inspector,
 * and the history of every change.
 */
export function FlagsPanel() {
  const [view, setView] = useState<View>("flags");
  const [flags, setFlags] = useState<FeatureFlag[] | null>(null);
  const [cohorts, setCohorts] = useState<FlagCohort[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);

    try {
      const res = await api.admin.flags.list({});
      if (!res.ok) {
        setError(res.message);
        return;
      }

      setFlags(res.data.flags);
      setCohorts(res.data.cohorts);
    }
    catch (err) {
      console.error("(admin/flags) couldn't load flags", err);
      setError("Couldn't load flags.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return (flags ?? []).filter(flag =>
      (showArchived || !flag.archivedAt) &&
      (!needle || flag.key.includes(needle) || flag.description.toLowerCase().includes(needle))
    );
  }, [flags, query, showArchived]);

  function replace(next: FeatureFlag) {
    setFlags(prev => {
      const list = prev ?? [];
      return list.some(f => f.key === next.key) ? list.map(f => f.key === next.key ? next : f) : [next, ...list];
    });
  }

  async function toggle(flag: FeatureFlag, enabled: boolean) {
    setToggling(flag.key);

    try {
      const res = await api.admin.flags.save({
        create: false,
        flag: { key: flag.key, description: flag.description, enabled, variants: flag.variants, rules: flag.rules, experimentGoal: flag.experimentGoal },
      });

      if (!res.ok) {
        toast.error(res.message);
        return;
      }

      replace(res.data);
      toast.success(`${flag.key} is ${enabled ? "on" : "off"}`);
    }
    catch (err) {
      console.error("(admin/flags) couldn't toggle", err);
      toast.error(`Couldn't switch ${flag.key}.`);
    }
    finally {
      setToggling(null);
    }
  }

  if (view === "flags" && editing !== null) {
    const flag = editing === "new" ? null : flags?.find(f => f.key === editing) ?? null;

    return (
      <FlagEditor
        key={editing}
        flag={flag}
        cohorts={cohorts}
        onBack={() => setEditing(null)}
        onSaved={saved => {
          replace(saved);
          setEditing(saved.key);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <ViewSwitch value={view} onChange={setView} />

        {view === "flags" && (
          <>
            <TextBox ariaLabel="Filter flags" placeholder="Filter" value={query} onChange={setQuery} className="ml-auto w-48" />
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} className="accent-red" />
              Archived
            </label>
            <AdminButton primary icon="plus" onClick={() => setEditing("new")}>New flag</AdminButton>
          </>
        )}
      </div>

      <ErrorNote error={error} />

      {view === "flags" && (
        <Skeleton data={error ? [] : flags === null ? null : shown} sample={SAMPLE_FLAGS} label="Loading flags">
          {list => list.length === 0
            ? <p className="py-10 text-center text-sm text-muted">{query ? "No flag matches." : "No flags yet."}</p>
            : (
              <ul className="flex flex-col divide-y divide-(--admin-line)">
                {list.map(flag => (
                  <li key={flag.key} className="flex items-center gap-4 py-1">
                    <button
                      type="button"
                      onClick={() => setEditing(flag.key)}
                      className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-[9px] px-2 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={clsx("truncate font-mono text-[14px]", flag.enabled && !flag.archivedAt ? "text-white" : "text-muted")}>{flag.key}</span>
                        <FlagStatus flag={flag} />
                      </span>
                      <span className="truncate text-sm text-muted">
                        {flag.enabled && !flag.archivedAt ? summary(flag, cohorts) : "Off for everyone"}
                        {flag.description && <> - {flag.description}</>}
                      </span>
                    </button>

                    <Switch
                      label={`${flag.key} is ${flag.enabled ? "on" : "off"}`}
                      checked={flag.enabled}
                      disabled={toggling === flag.key || flag.archivedAt !== null}
                      onChange={enabled => void toggle(flag, enabled)}
                    />
                  </li>
                ))}
              </ul>
            )}
        </Skeleton>
      )}

      {view === "cohorts" && <CohortsView cohorts={cohorts} onChange={setCohorts} />}
      {view === "inspect" && <InspectView />}
      {view === "history" && <FlagHistory />}
    </div>
  );
}
