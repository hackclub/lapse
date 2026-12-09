import { useState } from "react";
import { FLAG_PROPERTIES, FlagBrowserSchema, FlagPlatformSchema, type FlagBrowser, type FlagEvaluationReason, type FlagInspection, type FlagPlatform } from "@hackclub/lapse-api";

import { api } from "@/api";
import { AdminButton, ErrorNote, Field, Pill, SectionTitle, Select, TextBox } from "@/components/admin/flags/controls";

function describeReason(reason: FlagEvaluationReason): string {
  switch (reason.kind) {
    case "archived": return "Archived";
    case "disabled": return "Switched off";
    case "override": return "Pinned";
    case "sticky": return `Kept from first exposure, ${new Date(reason.since).toLocaleDateString()}`;
    case "rule": return `Rule ${reason.ruleId} (bucket ${reason.bucket.toFixed(2)})`;
    case "outOfRollout": return `Matched ${reason.ruleId}, but bucket ${reason.bucket.toFixed(2)} ≥ ${reason.rollout}%`;
    case "noMatch": return "No rule matched";
  }
}

type Inspection = {
  user: { id: string; handle: string; displayName: string };
  properties: Record<string, string | number | boolean | null>;
  flags: FlagInspection[];
};

/** What every flag is for one user, and why - for answering "why do/don't I see it?". */
export function InspectView() {
  const [user, setUser] = useState("");
  const [platform, setPlatform] = useState<FlagPlatform | "">("");
  const [browser, setBrowser] = useState<FlagBrowser | "">("");
  const [result, setResult] = useState<Inspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function inspect() {
    setLoading(true);
    setError(null);

    try {
      const res = await api.admin.flags.inspect({
        user: user.trim(),
        properties: { ...(platform && { platform }), ...(browser && { browser }) },
      });

      if (!res.ok) {
        setError(res.message);
        return;
      }

      setResult(res.data);
    }
    catch (err) {
      console.error("(admin/flags) couldn't inspect", err);
      setError("Couldn't inspect that user.");
    }
    finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={e => {
          e.preventDefault();
          void inspect();
        }}
      >
        <Field label="User" className="min-w-56 flex-1">
          <TextBox placeholder="Handle or user ID" value={user} onChange={setUser} />
        </Field>
        <Field label="As if on">
          <Select<FlagPlatform | "">
            value={platform}
            onChange={setPlatform}
            options={[{ value: "", label: "Unknown platform" }, ...FlagPlatformSchema.options.map(value => ({ value, label: value }))]}
          />
        </Field>
        <Field label="In">
          <Select<FlagBrowser | "">
            value={browser}
            onChange={setBrowser}
            options={[{ value: "", label: "Unknown browser" }, ...FlagBrowserSchema.options.map(value => ({ value, label: value }))]}
          />
        </Field>
        <AdminButton primary type="submit" disabled={loading || !user.trim()}>{loading ? "Checking…" : "Check"}</AdminButton>
      </form>

      <ErrorNote error={error} />

      {result && (
        <>
          <section className="flex flex-col gap-3">
            <SectionTitle>{result.user.displayName} <span className="font-normal text-muted">@{result.user.handle}</span></SectionTitle>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted">
                    <th className="py-2 pr-4 font-semibold">Flag</th>
                    <th className="py-2 pr-4 font-semibold">Value</th>
                    <th className="py-2 font-semibold">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {result.flags.map(flag => (
                    <tr key={flag.key} className="border-t border-tint/[0.06]">
                      <td className="py-2.5 pr-4 font-mono text-[13px] text-fg">{flag.key}</td>
                      <td className="py-2.5 pr-4">
                        {flag.value === null ? <Pill tone="off">off</Pill> : <Pill tone="on">{flag.value === true ? "on" : flag.value}</Pill>}
                      </td>
                      <td className="py-2.5 text-muted">{describeReason(flag.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <SectionTitle>Properties</SectionTitle>
            <dl className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              {Object.entries(result.properties).map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="text-muted">{FLAG_PROPERTIES[key as keyof typeof FLAG_PROPERTIES]?.label ?? key}</dt>
                  <dd className="min-w-0 break-words font-mono text-[13px] text-fg">
                    {value === null ? <span className="text-muted">not set</span> : key === "createdAt" && typeof value === "number" ? new Date(value).toLocaleString() : String(value)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
