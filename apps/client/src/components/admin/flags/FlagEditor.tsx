import { useMemo, useState } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { toast } from "sonner";
import {
  FLAG_EXPERIMENT_GOALS, FlagDefinitionSchema,
  type FeatureFlag, type FlagCohort, type FlagDefinition, type FlagExperimentGoal, type FlagRule, type FlagVariant
} from "@hackclub/lapse-api";

import { api } from "@/api";
import { ConditionEditor, newPropertyCondition } from "@/components/admin/flags/ConditionEditor";
import { AdminButton, ErrorNote, Field, Pill, SectionTitle, Select, Switch, TextArea, TextBox, percent } from "@/components/admin/flags/controls";
import { ExperimentResults } from "@/components/admin/flags/ExperimentResults";
import { FlagHistory } from "@/components/admin/flags/FlagHistory";

function definitionOf(flag: FeatureFlag): FlagDefinition {
  return {
    key: flag.key,
    description: flag.description,
    enabled: flag.enabled,
    variants: flag.variants,
    rules: flag.rules,
    experimentGoal: flag.experimentGoal,
  };
}

export function emptyDefinition(): FlagDefinition {
  return {
    key: "",
    description: "",
    enabled: false,
    variants: [],
    rules: [{ id: "everyone", description: "", conditions: [], rollout: 0, variant: null }],
    experimentGoal: null,
  };
}

function ruleId(rules: FlagRule[]): string {
  let n = rules.length + 1;
  while (rules.some(rule => rule.id === `rule-${n}`))
    n++;

  return `rule-${n}`;
}

function experimentStatus(flag: FeatureFlag | null): "none" | "draft" | "running" | "ended" {
  if (!flag?.experimentGoal)
    return "none";

  if (!flag.experimentStartedAt)
    return "draft";

  return flag.experimentEndedAt ? "ended" : "running";
}

function VariantsEditor({ variants, onChange, locked }: {
  variants: FlagVariant[];
  onChange: (variants: FlagVariant[]) => void;
  locked: boolean;
}) {
  const total = variants.reduce((sum, variant) => sum + variant.weight, 0);

  if (variants.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-white/[0.03] p-4">
        <p className="text-sm text-muted">On or off. Add variants to split people between several versions.</p>
        <AdminButton icon="plus" onClick={() => onChange([{ key: "control", weight: 1 }, { key: "test", weight: 1 }])}>Add variants</AdminButton>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {variants.map((variant, i) => (
        <div key={i} className="flex items-center gap-2">
          <TextBox
            ariaLabel="Variant key"
            mono
            value={variant.key}
            onChange={key => onChange(variants.map((v, j) => j === i ? { ...v, key } : v))}
            className="flex-1"
          />
          <TextBox
            ariaLabel="Weight"
            type="number"
            value={String(variant.weight)}
            onChange={weight => onChange(variants.map((v, j) => j === i ? { ...v, weight: Math.max(0, Math.round(Number(weight) || 0)) } : v))}
            className="w-20"
          />
          <span className="w-14 text-right text-sm tabular-nums text-muted">{total === 0 ? "—" : percent(variant.weight / total)}</span>
          <span className="w-16 text-xs text-muted">{i === 0 ? "control" : ""}</span>
          <button
            type="button"
            aria-label={`Remove ${variant.key}`}
            title={locked ? "Can't remove variants while the experiment runs" : `Remove ${variant.key}`}
            disabled={locked}
            onClick={() => onChange(variants.filter((_, j) => j !== i))}
            className="flex size-8 cursor-pointer items-center justify-center rounded-[9px] text-muted transition-colors hover:bg-white/[0.06] hover:text-smoke disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icon glyph="view-close" size={18} aria-hidden />
          </button>
        </div>
      ))}

      <div className="flex gap-2">
        <AdminButton icon="plus" disabled={locked} onClick={() => onChange([...variants, { key: `variant-${variants.length}`, weight: 1 }])}>Add variant</AdminButton>
        {!locked && <AdminButton onClick={() => onChange([])}>Make it on/off</AdminButton>}
      </div>
    </div>
  );
}

function RuleEditor({ rule, index, count, variants, cohorts, onChange, onMove, onRemove }: {
  rule: FlagRule;
  index: number;
  count: number;
  variants: FlagVariant[];
  cohorts: FlagCohort[];
  onChange: (rule: FlagRule) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-[12px] bg-white/[0.03] p-4">
      <div className="flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-white/[0.07] text-xs font-bold text-smoke">{index + 1}</span>
        <TextBox
          ariaLabel="Rule description"
          value={rule.description}
          placeholder="What this rule is for"
          onChange={description => onChange({ ...rule, description })}
          className="flex-1"
        />
        <AdminButton icon="up-caret" aria-label="Move up" title="Move up" disabled={index === 0} onClick={() => onMove(-1)} />
        <AdminButton icon="down-caret" aria-label="Move down" title="Move down" disabled={index === count - 1} onClick={() => onMove(1)} />
        <AdminButton icon="delete" danger aria-label="Remove rule" title="Remove rule" onClick={onRemove} />
      </div>

      <div className="flex flex-col gap-2 pl-8">
        {rule.conditions.length === 0 && <p className="text-sm text-muted">Everybody matches.</p>}

        {rule.conditions.map((condition, i) => (
          <div key={i} className="flex items-start gap-2">
            <span className="w-10 shrink-0 pt-2 text-xs font-bold uppercase text-muted">{i === 0 ? "If" : "and"}</span>
            <div className="min-w-0 flex-1">
              <ConditionEditor
                condition={condition}
                cohorts={cohorts}
                onChange={next => onChange({ ...rule, conditions: rule.conditions.map((c, j) => j === i ? next : c) })}
                onRemove={() => onChange({ ...rule, conditions: rule.conditions.filter((_, j) => j !== i) })}
              />
            </div>
          </div>
        ))}

        <div>
          <AdminButton icon="plus" onClick={() => onChange({ ...rule, conditions: [...rule.conditions, newPropertyCondition()] })}>Add condition</AdminButton>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <span className="text-sm text-muted">Roll out to</span>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={rule.rollout}
            aria-label="Rollout percentage"
            onChange={e => onChange({ ...rule, rollout: Number(e.target.value) })}
            className="w-48 accent-red"
          />
          <TextBox
            ariaLabel="Rollout percentage"
            type="number"
            value={String(rule.rollout)}
            onChange={value => onChange({ ...rule, rollout: Math.min(100, Math.max(0, Number(value) || 0)) })}
            className="w-20"
          />
          <span className="text-sm text-muted">% of them</span>

          {variants.length > 0 && (
            <>
              <span className="text-sm text-muted">and give them</span>
              <Select
                ariaLabel="Variant"
                value={rule.variant ?? ""}
                onChange={value => onChange({ ...rule, variant: value === "" ? null : value })}
                options={[{ value: "", label: "a variant by weight" }, ...variants.map(variant => ({ value: variant.key, label: variant.key }))]}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function OverridesEditor({ flag, onSaved }: { flag: FeatureFlag; onSaved: (flag: FeatureFlag) => void }) {
  const [user, setUser] = useState("");
  const [value, setValue] = useState("on");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const values = flag.variants.length > 0
    ? [...flag.variants.map(variant => ({ value: variant.key, label: variant.key })), { value: "off", label: "off" }]
    : [{ value: "on", label: "on" }, { value: "off", label: "off" }];

  async function save(target: string, next: string | null) {
    setBusy(true);
    setError(null);

    try {
      const res = await api.admin.flags.setOverride({ key: flag.key, user: target, value: next });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      onSaved(res.data);
      setUser("");
    }
    catch (err) {
      console.error("(admin/flags) couldn't save override", err);
      setError("Couldn't save the override.");
    }
    finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {flag.overrides.length === 0 && <p className="text-sm text-muted">Nobody is pinned.</p>}

      {flag.overrides.map(override => (
        <div key={override.user.id} className="flex items-center gap-3 text-sm">
          <span className="min-w-0 flex-1 truncate text-white">
            {override.user.displayName} <span className="text-muted">@{override.user.handle}</span>
          </span>
          <Pill tone={override.value === "off" ? "off" : "on"}>{override.value}</Pill>
          <AdminButton disabled={busy} onClick={() => void save(override.user.id, null)}>Remove</AdminButton>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <TextBox ariaLabel="User" placeholder="Handle or user ID" value={user} onChange={setUser} className="min-w-48 flex-1" />
        <Select
          ariaLabel="Value"
          value={values.some(v => v.value === value) ? value : values[0].value}
          onChange={setValue}
          options={values}
        />
        <AdminButton
          icon="plus"
          disabled={busy || !user.trim()}
          onClick={() => void save(user.trim(), values.some(v => v.value === value) ? value : values[0].value)}
        >
          Pin
        </AdminButton>
      </div>
    </div>
  );
}

/**
 * Everything about one flag: who gets it, in which variant, whether it's an experiment, who's pinned, and what changed.
 * Rules and variants are saved together; overrides and experiment controls act at once.
 */
export function FlagEditor({ flag, cohorts, onBack, onSaved }: {
  /** `null` while creating a new flag. */
  flag: FeatureFlag | null;
  cohorts: FlagCohort[];
  onBack: () => void;
  onSaved: (flag: FeatureFlag) => void;
}) {
  const [draft, setDraft] = useState<FlagDefinition>(() => flag ? definitionOf(flag) : emptyDefinition());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [confirm, setConfirm] = useState<"restart" | "reshuffle" | null>(null);

  const isNew = flag === null;
  const status = experimentStatus(flag);
  const dirty = useMemo(() => isNew || JSON.stringify(draft) !== JSON.stringify(definitionOf(flag)), [draft, flag, isNew]);

  function update(patch: Partial<FlagDefinition>) {
    setDraft(prev => ({ ...prev, ...patch }));
  }

  function accept(next: FeatureFlag) {
    setDraft(definitionOf(next));
    setRefreshKey(k => k + 1);
    onSaved(next);
  }

  async function run<T extends { ok: true; data: FeatureFlag } | { ok: false; message: string }>(action: () => Promise<T>, success: string) {
    setSaving(true);
    setError(null);

    try {
      const res = await action();
      if (!res.ok) {
        setError(res.message);
        return;
      }

      accept(res.data);
      toast.success(success);
    }
    catch (err) {
      console.error("(admin/flags) request failed", err);
      setError("Something went wrong. Try again.");
    }
    finally {
      setSaving(false);
      setConfirm(null);
    }
  }

  function save() {
    const parsed = FlagDefinitionSchema.safeParse(draft);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(`${issue.path.join(" › ") || "Flag"}: ${issue.message}`);
      return;
    }

    void run(() => api.admin.flags.save({ flag: draft, create: isNew }), isNew ? `Created ${draft.key}` : `Saved ${draft.key}`);
  }

  function moveRule(index: number, by: -1 | 1) {
    const rules = [...draft.rules];
    const [rule] = rules.splice(index, 1);
    rules.splice(index + by, 0, rule);
    update({ rules });
  }

  return (
    <div className="flex flex-col gap-8 pb-20">
      <div className="flex flex-wrap items-center gap-3">
        <AdminButton icon="view-back" onClick={onBack}>All flags</AdminButton>
        <h2 className="min-w-0 flex-1 truncate font-mono text-lg text-white">{isNew ? "New flag" : flag.key}</h2>
        {flag?.archivedAt && <Pill tone="muted">Archived</Pill>}
        {status === "running" && <Pill tone="info">Experiment running</Pill>}
        {status === "ended" && <Pill tone="muted">Experiment ended</Pill>}
        <Switch label={draft.enabled ? "On - click to turn off for everyone" : "Off for everyone - click to turn on"} checked={draft.enabled} onChange={enabled => update({ enabled })} disabled={flag?.archivedAt != null} />
      </div>

      <section className="grid gap-4 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <Field label="Key" hint={isNew ? "What code asks for. Can't be changed later." : undefined}>
          <TextBox mono value={draft.key} disabled={!isNew} placeholder="my-feature" onChange={key => update({ key: key.toLowerCase() })} />
        </Field>
        <Field label="Description">
          <TextArea value={draft.description} rows={2} placeholder="What it changes, and when it can go" onChange={description => update({ description })} />
        </Field>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>Variants</SectionTitle>
        <VariantsEditor variants={draft.variants} locked={status === "running"} onChange={variants => update({ variants })} />
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle action={
          <AdminButton icon="plus" onClick={() => update({ rules: [...draft.rules, { id: ruleId(draft.rules), description: "", conditions: [], rollout: 100, variant: null }] })}>
            Add rule
          </AdminButton>
        }>
          Who gets it
        </SectionTitle>
        <p className="text-sm text-muted">Rules are tried from the top. The first one that matches somebody and takes them in its rollout decides; anybody no rule takes gets the flag off.</p>

        {draft.rules.length === 0 && <p className="rounded-[12px] bg-white/[0.03] p-4 text-sm text-muted">No rules - only pinned users get it.</p>}

        {draft.rules.map((rule, i) => (
          <RuleEditor
            key={rule.id}
            rule={rule}
            index={i}
            count={draft.rules.length}
            variants={draft.variants}
            cohorts={cohorts}
            onChange={next => update({ rules: draft.rules.map((r, j) => j === i ? next : r) })}
            onMove={by => moveRule(i, by)}
            onRemove={() => update({ rules: draft.rules.filter((_, j) => j !== i) })}
          />
        ))}
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>Experiment</SectionTitle>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Goal" className="min-w-64">
            <Select<FlagExperimentGoal | "">
              ariaLabel="Goal"
              value={draft.experimentGoal ?? ""}
              onChange={goal => update({ experimentGoal: goal === "" ? null : goal })}
              options={[{ value: "", label: "Not an experiment" }, ...Object.entries(FLAG_EXPERIMENT_GOALS).map(([value, label]) => ({ value: value as FlagExperimentGoal, label }))]}
            />
          </Field>

          {flag && status !== "none" && (
            <div className="flex flex-wrap gap-2">
              {status === "draft" && <AdminButton primary disabled={saving || dirty} title={dirty ? "Save first" : undefined} onClick={() => void run(() => api.admin.flags.experiment({ key: flag.key, action: "start" }), "Experiment started")}>Start experiment</AdminButton>}
              {status === "running" && <AdminButton disabled={saving} onClick={() => void run(() => api.admin.flags.experiment({ key: flag.key, action: "end" }), "Experiment ended")}>End experiment</AdminButton>}
              {status !== "draft" && (
                confirm === "restart"
                  ? <AdminButton danger disabled={saving} onClick={() => void run(() => api.admin.flags.experiment({ key: flag.key, action: "restart" }), "Experiment restarted")}>Forget {flag.exposures} exposures and restart</AdminButton>
                  : <AdminButton disabled={saving || dirty} onClick={() => setConfirm("restart")}>Restart…</AdminButton>
              )}
            </div>
          )}
        </div>

        <p className="text-sm text-muted">
          {status === "none" && "Give the flag a goal to measure it. Users are only counted once code reports they saw the change (useExposure)."}
          {status === "draft" && "Not started. Until it starts, nobody is counted and nobody's variant is kept."}
          {status === "running" && `${flag?.exposures.toLocaleString()} exposed so far. Each keeps the variant they first saw, even if you change the weights or rules.`}
          {status === "ended" && "Ended. Variants are decided by the rules again; restart to measure afresh."}
        </p>

        {flag?.experimentStartedAt && <ExperimentResults flagKey={flag.key} refreshKey={refreshKey} />}
      </section>

      {flag && (
        <section className="flex flex-col gap-3">
          <SectionTitle>Pinned users</SectionTitle>
          <p className="text-sm text-muted">Pins beat every rule, except the switch at the top. They never count towards results.</p>
          <OverridesEditor flag={flag} onSaved={accept} />
        </section>
      )}

      {flag && (
        <section className="flex flex-col gap-3">
          <SectionTitle>Danger zone</SectionTitle>
          <div className="flex flex-wrap gap-2">
            {confirm === "reshuffle"
              ? <AdminButton danger disabled={saving} onClick={() => void run(() => api.admin.flags.reshuffle({ key: flag.key }), "Reshuffled")}>Yes, move people in and out of every rollout</AdminButton>
              : <AdminButton icon="rep" disabled={saving} onClick={() => setConfirm("reshuffle")}>Reshuffle buckets…</AdminButton>}
            <AdminButton
              icon={flag.archivedAt ? "history" : "delete"}
              danger={!flag.archivedAt}
              disabled={saving}
              onClick={() => void run(() => api.admin.flags.archive({ key: flag.key, archived: !flag.archivedAt }), flag.archivedAt ? "Restored" : "Archived")}
            >
              {flag.archivedAt ? "Restore" : "Archive"}
            </AdminButton>
          </div>
        </section>
      )}

      {flag && (
        <section className="flex flex-col gap-3">
          <SectionTitle>History</SectionTitle>
          <FlagHistory entity="flag" entityKey={flag.key} refreshKey={refreshKey} />
        </section>
      )}

      <ErrorNote error={error} />

      <div className={clsx(
        "admin-surface sticky bottom-4 z-10 flex items-center gap-3 rounded-[14px] p-3 transition-opacity duration-200",
        dirty ? "opacity-100" : "pointer-events-none opacity-0"
      )}>
        <span className="flex-1 pl-1 text-sm text-muted">{isNew ? "Not created yet." : "Unsaved changes."}</span>
        {!isNew && flag && <AdminButton onClick={() => setDraft(definitionOf(flag))} disabled={saving}>Discard</AdminButton>}
        <AdminButton primary onClick={save} disabled={saving || !draft.key}>{saving ? "Saving…" : isNew ? "Create flag" : "Save"}</AdminButton>
      </div>
    </div>
  );
}
