import { useEffect, useState } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import {
  FLAG_OPERATOR_LABELS, FLAG_OPERATORS_BY_KIND, FLAG_PROPERTIES,
  type FlagCohort, type FlagCondition, type FlagConditionValue, type FlagOperator, type FlagProperty, type FlagPropertyCondition
} from "@hackclub/lapse-api";

import { Select, TextBox } from "@/components/admin/flags/controls";

const COHORT = "__cohort";

type PropertyChoice = FlagProperty | typeof COHORT;

const PROPERTY_KEYS = Object.keys(FLAG_PROPERTIES) as FlagProperty[];

function propertyOptions(allowCohorts: boolean) {
  const options: { value: PropertyChoice; label: string }[] = PROPERTY_KEYS.map(key => ({
    value: key,
    label: FLAG_PROPERTIES[key].source === "client" ? `${FLAG_PROPERTIES[key].label} (browser says)` : FLAG_PROPERTIES[key].label
  }));

  if (allowCohorts)
    options.unshift({ value: COHORT, label: "In cohort" });

  return options;
}

function enumValues(property: FlagProperty): readonly string[] {
  const definition = FLAG_PROPERTIES[property];
  return "values" in definition ? definition.values : [];
}

/** A sensible value to start from when the property or operator changes. */
export function defaultValue(property: FlagProperty, operator: FlagOperator): FlagConditionValue {
  const kind = FLAG_PROPERTIES[property].kind;

  if (operator === "isSet" || operator === "isNotSet")
    return null;

  if (operator === "in" || operator === "notIn")
    return [];

  switch (kind) {
    case "boolean": return true;
    case "number": return 0;
    case "date": return Date.now();
    case "enum": return enumValues(property)[0] ?? "";
    case "string": return "";
  }
}

export function newPropertyCondition(property: FlagProperty = "userId"): FlagPropertyCondition {
  const operator = FLAG_OPERATORS_BY_KIND[FLAG_PROPERTIES[property].kind][0];
  return { type: "property", property, operator, value: defaultValue(property, operator) };
}

/** A comma-separated list, kept as typed until it loses focus so the commas don't vanish mid-word. */
function ListBox({ value, onChange, placeholder }: {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value.join(", "));

  useEffect(() => {
    setText(value.join(", "));
  }, [value]);

  return (
    <input
      value={text}
      placeholder={placeholder}
      onChange={e => setText(e.target.value)}
      onBlur={() => onChange(text.split(/[,\n]/).map(item => item.trim()).filter(item => item.length > 0))}
      className="admin-field h-9 min-w-0 flex-1 rounded-[9px] px-3 font-mono text-[13px] text-white outline-none placeholder:text-muted/70"
    />
  );
}

function toDateInput(value: FlagConditionValue): string {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString().slice(0, 10);
}

function ValueInput({ condition, onChange }: {
  condition: FlagPropertyCondition;
  onChange: (value: FlagConditionValue) => void;
}) {
  const { property, operator, value } = condition;
  const kind = FLAG_PROPERTIES[property].kind;

  if (operator === "isSet" || operator === "isNotSet")
    return null;

  if (kind === "enum" && (operator === "in" || operator === "notIn")) {
    const selected = Array.isArray(value) ? value : [];

    return (
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {enumValues(property).map(option => {
          const on = selected.includes(option);

          return (
            <button
              key={option}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter(item => item !== option) : [...selected, option])}
              className={clsx(
                "h-8 cursor-pointer rounded-[9px] px-2.5 font-mono text-[13px] transition-colors",
                on ? "admin-thumb text-white" : "admin-field text-muted hover:text-smoke"
              )}
            >
              {option}
            </button>
          );
        })}
      </div>
    );
  }

  if (operator === "in" || operator === "notIn")
    return <ListBox value={Array.isArray(value) ? value : []} onChange={onChange} placeholder="one, another, …" />;

  if (kind === "boolean") {
    return (
      <Select
        ariaLabel="Value"
        value={value === false ? "false" : "true"}
        onChange={next => onChange(next === "true")}
        options={[{ value: "true", label: "true" }, { value: "false", label: "false" }]}
      />
    );
  }

  if (kind === "enum") {
    return (
      <Select
        ariaLabel="Value"
        value={typeof value === "string" ? value : enumValues(property)[0]}
        onChange={onChange}
        options={enumValues(property).map(option => ({ value: option, label: option }))}
      />
    );
  }

  if (kind === "number")
    return <TextBox ariaLabel="Value" type="number" value={typeof value === "number" ? String(value) : ""} onChange={next => onChange(Number(next))} className="w-28" />;

  if (kind === "date")
    return <TextBox ariaLabel="Value" type="date" value={toDateInput(value)} onChange={next => onChange(Date.parse(`${next}T00:00:00Z`))} />;

  return <TextBox ariaLabel="Value" mono value={typeof value === "string" ? value : ""} onChange={onChange} className="flex-1" />;
}

/**
 * One condition of a rule or cohort: a property compared with a value, or - in a rule - membership of a cohort.
 */
export function ConditionEditor<T extends FlagCondition>({ condition, cohorts, onChange, onRemove }: {
  condition: T;
  /** The cohorts a rule can pick from. Leave unset where cohorts can't be used, as inside a cohort. */
  cohorts?: FlagCohort[];
  onChange: (condition: T) => void;
  onRemove: () => void;
}) {
  const allowCohorts = cohorts !== undefined;
  const choice: PropertyChoice = condition.type === "cohort" ? COHORT : condition.property;

  function changeProperty(next: PropertyChoice) {
    if (next === COHORT)
      onChange({ type: "cohort", cohort: cohorts?.[0]?.key ?? "", negate: false } as T);
    else
      onChange(newPropertyCondition(next) as T);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select ariaLabel="Property" value={choice} onChange={changeProperty} options={propertyOptions(allowCohorts)} />

      {condition.type === "cohort"
        ? (
          <>
            <Select
              ariaLabel="Membership"
              value={condition.negate ? "out" : "in"}
              onChange={next => onChange({ ...condition, negate: next === "out" })}
              options={[{ value: "in", label: "is in" }, { value: "out", label: "is not in" }]}
            />
            <Select
              ariaLabel="Cohort"
              value={condition.cohort}
              onChange={cohort => onChange({ ...condition, cohort })}
              options={(cohorts ?? []).length > 0
                ? (cohorts ?? []).map(cohort => ({ value: cohort.key, label: cohort.name }))
                : [{ value: "", label: "No cohorts yet" }]}
            />
          </>
        )
        : (
          <>
            <Select
              ariaLabel="Operator"
              value={condition.operator}
              onChange={operator => onChange({ ...condition, operator, value: defaultValue(condition.property, operator) })}
              options={FLAG_OPERATORS_BY_KIND[FLAG_PROPERTIES[condition.property].kind].map(operator => ({ value: operator, label: FLAG_OPERATOR_LABELS[operator] }))}
            />
            <ValueInput condition={condition} onChange={value => onChange({ ...condition, value })} />
          </>
        )}

      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove condition"
        title="Remove condition"
        className="ml-auto flex size-8 cursor-pointer items-center justify-center rounded-[9px] text-muted transition-colors hover:bg-white/[0.06] hover:text-smoke"
      >
        <Icon glyph="view-close" size={18} aria-hidden />
      </button>
    </div>
  );
}
