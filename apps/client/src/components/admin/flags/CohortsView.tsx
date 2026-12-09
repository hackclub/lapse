import { useState } from "react";
import { toast } from "sonner";
import type { FlagCohort, FlagCohortDefinition, FlagPropertyCondition } from "@hackclub/lapse-api";

import { api } from "@/api";
import { ConditionEditor, newPropertyCondition } from "@/components/admin/flags/ConditionEditor";
import { AdminButton, ErrorNote, Field, Pill, SectionTitle, TextArea, TextBox } from "@/components/admin/flags/controls";

function emptyCohort(): FlagCohortDefinition {
  return { key: "", name: "", description: "", userIds: [], conditions: [] };
}

function definitionOf(cohort: FlagCohort): FlagCohortDefinition {
  return { key: cohort.key, name: cohort.name, description: cohort.description, userIds: cohort.userIds, conditions: cohort.conditions };
}

function CohortEditor({ cohort, onDone, onSaved, onDeleted }: {
  cohort: FlagCohort | null;
  onDone: () => void;
  onSaved: (cohort: FlagCohort) => void;
  onDeleted: (key: string) => void;
}) {
  const [draft, setDraft] = useState<FlagCohortDefinition>(() => cohort ? definitionOf(cohort) : emptyCohort());
  const [member, setMember] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isNew = cohort === null;
  const labels = new Map(cohort?.members.map(m => [m.id, `${m.displayName} (@${m.handle})`]) ?? []);

  async function save() {
    setSaving(true);
    setError(null);

    try {
      const res = await api.admin.flags.saveCohort({ cohort: draft, create: isNew });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      toast.success(isNew ? `Created ${res.data.name}` : `Saved ${res.data.name}`);
      onSaved(res.data);
    }
    catch (err) {
      console.error("(admin/flags) couldn't save cohort", err);
      setError("Couldn't save the cohort.");
    }
    finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!cohort)
      return;

    setSaving(true);
    setError(null);

    try {
      const res = await api.admin.flags.deleteCohort({ key: cohort.key });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      toast.success(`Deleted ${cohort.name}`);
      onDeleted(cohort.key);
    }
    finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <AdminButton icon="view-back" onClick={onDone}>All cohorts</AdminButton>
        <h2 className="min-w-0 flex-1 truncate text-lg font-bold text-white">{isNew ? "New cohort" : cohort.name}</h2>
      </div>

      <section className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <TextBox value={draft.name} placeholder="Staff" onChange={name => setDraft(d => ({ ...d, name }))} />
        </Field>
        <Field label="Key" hint={isNew ? "What rules refer to it by." : undefined}>
          <TextBox mono value={draft.key} disabled={!isNew} placeholder="staff" onChange={key => setDraft(d => ({ ...d, key: key.toLowerCase() }))} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <TextArea value={draft.description} rows={2} onChange={description => setDraft(d => ({ ...d, description }))} />
        </Field>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>Members</SectionTitle>

        <div className="flex flex-wrap gap-2">
          {draft.userIds.length === 0 && <p className="text-sm text-muted">Nobody by name.</p>}
          {draft.userIds.map(id => (
            <span key={id} className="admin-control flex h-8 items-center gap-2 rounded-[9px] pr-1 pl-3 text-sm text-smoke">
              {labels.get(id) ?? id}
              <button
                type="button"
                aria-label={`Remove ${labels.get(id) ?? id}`}
                onClick={() => setDraft(d => ({ ...d, userIds: d.userIds.filter(u => u !== id) }))}
                className="flex size-6 cursor-pointer items-center justify-center rounded-[7px] text-muted hover:bg-white/[0.08] hover:text-white"
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            const entry = member.trim();
            if (entry && !draft.userIds.includes(entry))
              setDraft(d => ({ ...d, userIds: [...d.userIds, entry] }));

            setMember("");
          }}
        >
          <TextBox ariaLabel="Add member" placeholder="Handle or user ID" value={member} onChange={setMember} className="min-w-48 flex-1" />
          <button type="submit" className="admin-control h-8 cursor-pointer rounded-[9px] px-3 text-sm font-bold text-smoke hover:brightness-125">Add</button>
        </form>
        <p className="text-xs text-muted">Handles are turned into user IDs when you save, so a member who changes handle stays in.</p>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle action={
          <AdminButton icon="plus" onClick={() => setDraft(d => ({ ...d, conditions: [...d.conditions, newPropertyCondition("permissionLevel")] }))}>Add condition</AdminButton>
        }>
          And anybody who matches
        </SectionTitle>

        {draft.conditions.length === 0 && <p className="text-sm text-muted">No conditions - only the members above.</p>}
        {draft.conditions.map((condition, i) => (
          <ConditionEditor<FlagPropertyCondition>
            key={i}
            condition={condition}
            onChange={next => setDraft(d => ({ ...d, conditions: d.conditions.map((c, j) => j === i ? next : c) }))}
            onRemove={() => setDraft(d => ({ ...d, conditions: d.conditions.filter((_, j) => j !== i) }))}
          />
        ))}
      </section>

      {cohort && cohort.usedBy.length > 0 && (
        <p className="text-sm text-muted">Used by {cohort.usedBy.map(key => <code key={key} className="mx-0.5 font-mono text-white">{key}</code>)}.</p>
      )}

      <ErrorNote error={error} />

      <div className="flex gap-2">
        <AdminButton primary disabled={saving || !draft.key || !draft.name} onClick={() => void save()}>{saving ? "Saving…" : isNew ? "Create cohort" : "Save"}</AdminButton>
        {cohort && <AdminButton danger disabled={saving || cohort.usedBy.length > 0} title={cohort.usedBy.length > 0 ? "Take it out of every rule first" : undefined} onClick={() => void remove()}>Delete</AdminButton>}
      </div>
    </div>
  );
}

/** Named groups of users that flag rules can target. */
export function CohortsView({ cohorts, onChange }: {
  cohorts: FlagCohort[];
  onChange: (cohorts: FlagCohort[]) => void;
}) {
  const [editing, setEditing] = useState<FlagCohort | "new" | null>(null);

  if (editing) {
    return (
      <CohortEditor
        key={editing === "new" ? "new" : editing.key}
        cohort={editing === "new" ? null : editing}
        onDone={() => setEditing(null)}
        onSaved={saved => {
          onChange(cohorts.some(c => c.key === saved.key) ? cohorts.map(c => c.key === saved.key ? saved : c) : [...cohorts, saved]);
          setEditing(saved);
        }}
        onDeleted={key => {
          onChange(cohorts.filter(c => c.key !== key));
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <AdminButton primary icon="plus" onClick={() => setEditing("new")}>New cohort</AdminButton>
      </div>

      {cohorts.length === 0 && <p className="py-8 text-center text-sm text-muted">No cohorts yet.</p>}

      <ul className="flex flex-col divide-y divide-white/[0.06]">
        {cohorts.map(cohort => (
          <li key={cohort.key}>
            <button
              type="button"
              onClick={() => setEditing(cohort)}
              className="flex w-full cursor-pointer items-center gap-4 rounded-[9px] px-2 py-3 text-left transition-colors hover:bg-white/[0.03]"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-bold text-white">{cohort.name} <span className="font-mono text-xs font-normal text-muted">{cohort.key}</span></span>
                {cohort.description && <span className="truncate text-sm text-muted">{cohort.description}</span>}
              </span>
              <Pill tone="muted">{cohort.userIds.length} {cohort.userIds.length === 1 ? "member" : "members"}{cohort.conditions.length > 0 ? " + matches" : ""}</Pill>
              {cohort.usedBy.length > 0 && <Pill tone="info">{cohort.usedBy.length} {cohort.usedBy.length === 1 ? "flag" : "flags"}</Pill>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
