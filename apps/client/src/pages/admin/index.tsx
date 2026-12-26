import { memo, useEffect, useState, useCallback, useDeferredValue, useRef, startTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { AnimatePresence, motion } from "motion/react";
import { Skeleton } from "skullet/react";
import { ADMIN_ENTITY_FIELDS, OAUTH_SCOPE_GROUPS, PROGRAM_KEY_SCOPE_GROUPS, type AdminEntity, type AdminFilter, type AdminSort, type AdminSearchResult, type OAuthApp, type OAuthTrustLevel, type ProgramKeyMetadata } from "@hackclub/lapse-api";

import RootLayout from "@/components/layout/RootLayout";
import { Modal, ModalHeader, ModalContent } from "@/components/layout/Modal";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/TextInput";
import { ExternalIdLink, PermissionBadge, StatusBadge, statusFromVisibility } from "@/components/ui/AdminOnly";
import { AuditLog } from "@/components/admin/AuditLog";
import { FilterBar } from "@/components/admin/FilterBar";
import { RecordSheet } from "@/components/admin/RecordSheet";
import { ADMIN_EASE, type AdminFieldDef, type AdminRecord } from "@/components/admin/types";
import { AdminTabs, type AdminTab } from "@/components/admin/AdminTabs";
import { CommandPalette, useIsMac } from "@/components/admin/CommandPalette";
import { FlagsPanel } from "@/components/admin/flags/FlagsPanel";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { sampleAdminList } from "@/samples";
import { api } from "@/api";
import type { IconGlyph } from "@/common";

type QueryState = {
  filters: AdminFilter[];
  sort?: AdminSort;
  page: number;
  pageSize: number;
};

type ListResult = {
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
};

type AdminAppFormState = {
  name: string;
  description: string;
  homepageUrl: string;
  iconUrl: string;
  redirectUris: string;
  scopes: string[];
  trustLevel: OAuthTrustLevel;
};


const ENTITIES = ["user", "timelapse", "comment", "draftTimelapse", "lookoutDraft", "legacyTimelapse", "app", "flags", "programKey", "auditLog"] as const;

type AdminPanelEntity = typeof ENTITIES[number];

const ENTITY_LABELS: Record<AdminPanelEntity, string> = {
  user: "Users",
  timelapse: "Timelapses",
  comment: "Comments",
  draftTimelapse: "Draft Timelapses",
  lookoutDraft: "Lookout Drafts",
  legacyTimelapse: "Legacy Timelapses",
  app: "Apps",
  flags: "Flags",
  programKey: "Program Keys",
  auditLog: "Audit Log"
};

const ENTITY_ICONS: Record<AdminPanelEntity, IconGlyph> = {
  user: "person",
  timelapse: "controls",
  comment: "message",
  draftTimelapse: "docs",
  lookoutDraft: "clock-fill",
  legacyTimelapse: "profile-fill",
  app: "code",
  flags: "flag",
  programKey: "private-outline",
  auditLog: "event-check"
};

const FALLBACK_IMAGE_DATA_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='48'%3E%3Crect fill='%23333' width='48' height='48'/%3E%3C/svg%3E";

const APP_TABLE_COLUMNS = ["App", "Client ID", "Trust", "Owner", "Created", "Redirect URIs", "Scopes"] as const;

function isAdminPanelEntity(value: string): value is AdminPanelEntity {
  return ENTITIES.includes(value as AdminPanelEntity);
}

function defaultQuery(sort?: AdminSort): QueryState {
  return { filters: [], page: 1, pageSize: 25, sort };
}

function formatCellValue(value: unknown, kind: string): string {
  if (value === null || value === undefined)
    return "—";

  if (kind === "date" && typeof value === "number")
    return new Date(value).toLocaleString();

  if (kind === "number" && typeof value === "number")
    return value.toLocaleString();

  return String(value);
}

function AdminFieldRow({ label, align = "center", children }: {
  label: string;
  align?: "center" | "start";
  children: ReactNode;
}) {
  return (
    <div className={clsx("flex gap-4", align === "start" ? "items-start" : "items-center")}>
      <label className={clsx("font-medium w-40 shrink-0", align === "start" && "pt-2")}>{label}</label>
      <div className="flex-1">{children}</div>
    </div>
  );
}

function ModalError({ error, size = "base" }: { error: string | null; size?: "sm" | "base" }) {
  if (!error)
    return null;

  return (
    <div className={clsx(
      "rounded-lg border border-red/20 bg-red/10 text-red",
      size === "sm" ? "p-3 text-sm" : "p-3 text-base"
    )}>
      {error}
    </div>
  );
}

function ModalActions({ isSaving, isSaveDisabled, onClose, onSave }: {
  isSaving: boolean;
  isSaveDisabled?: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex gap-3 justify-end pt-4">
      <Button kind="regular" onClick={onClose} disabled={isSaving}>Cancel</Button>
      <Button kind="primary" onClick={onSave} disabled={isSaving || isSaveDisabled}>
        {isSaving ? "Saving..." : "Save Changes"}
      </Button>
    </div>
  );
}

function TableStatusRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-8 text-center text-muted text-base">
        {children}
      </td>
    </tr>
  );
}

function PreviewImage({ src, alt, className }: { src: unknown; alt: string; className: string }) {
  return (
    <img
      src={String(src || FALLBACK_IMAGE_DATA_URL)}
      alt={alt}
      className={className}
    />
  );
}

function ToolbarButton({ icon, children, onClick, disabled, title, kind = "regular", spinning = false }: {
  icon?: IconGlyph;
  children?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  kind?: "regular" | "primary";
  spinning?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={children ? undefined : title}
      className={clsx(
        "flex h-10 cursor-pointer items-center gap-2 rounded-[12px] text-sm font-bold outline-none",
        "transition-[transform,color,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]",
        "focus-visible:ring-2 focus-visible:ring-red/50 disabled:pointer-events-none disabled:opacity-40",
        children ? "pl-3 pr-4" : "w-10 justify-center",
        kind === "primary"
          ? "admin-primary text-white hover:brightness-110"
          : "admin-control text-smoke hover:brightness-125 hover:text-white"
      )}
    >
      {icon && <Icon glyph={icon} size={18} aria-hidden className={clsx(spinning && "animate-spin")} />}
      {children}
    </button>
  );
}

/**
 * A quiet strip along the bottom of the panel: where you are on the left, previous and next joined into one control on
 * the right. Paging from the bottom of a long list brings the new page's first row back into view.
 */
function Pager({ page, pageSize, total, disabled, placement, onPage }: {
  page: number;
  pageSize: number;
  total: number;
  disabled: boolean;
  /** At the top it sits at the end of the toolbar; at the bottom it's a strip along the panel's lower edge. */
  placement: "top" | "bottom";
  onPage: (page: number) => void;
}) {
  const pages = Math.ceil(total / pageSize);
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  function go(to: number) {
    onPage(to);

    const panel = document.getElementById("admin-panel");
    if (panel && panel.getBoundingClientRect().top < 0) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      panel.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    }
  }

  return (
    <nav
      aria-label={placement === "top" ? "Pages" : "Pages (bottom)"}
      className={clsx(
        "flex items-center gap-3",
        placement === "top"
          ? "ml-auto"
          : "-mx-4 -mt-4 -mb-4 justify-between rounded-b-[12px] border-t border-(--admin-line) px-4 py-3 sm:-mx-7 sm:-mb-7 sm:px-7"
      )}
    >
      <p className="text-sm text-muted tabular-nums">
        <span className="text-smoke">{first.toLocaleString()}–{last.toLocaleString()}</span>
        {" of "}
        {total.toLocaleString()}
      </p>

      {/* Sized to whatever sits beside it: the toolbar's buttons at the top, the quieter strip at the bottom. */}
      <div className={clsx("admin-control flex items-center p-0.5", placement === "top" ? "h-10 rounded-[12px]" : "h-8 rounded-[10px]")}>
        <PagerButton icon="view-back" label="Previous page" large={placement === "top"} disabled={disabled || page <= 1} onClick={() => go(page - 1)} />
        <span aria-hidden className="h-4 w-px bg-white/8" />
        <PagerButton icon="view-forward" label="Next page" large={placement === "top"} disabled={disabled || page >= pages} onClick={() => go(page + 1)} />
      </div>
    </nav>
  );
}

function PagerButton({ icon, label, large, disabled, onClick }: {
  icon: IconGlyph;
  label: string;
  large: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "flex cursor-pointer items-center justify-center text-smoke outline-none",
        large ? "h-9 w-9 rounded-[10px]" : "h-7 w-8 rounded-[8px]",
        "transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-white/6 hover:text-white active:scale-[0.94]",
        "focus-visible:ring-2 focus-visible:ring-white/20 disabled:pointer-events-none disabled:text-muted/40"
      )}
    >
      <Icon glyph={icon} size={18} aria-hidden />
    </button>
  );
}

function RecordCount({ count, noun }: { count: number; noun: string }) {
  return (
    <span className="ml-auto text-sm text-muted tabular-nums">
      {count.toLocaleString()} {noun}
    </span>
  );
}

const PROGRAM_KEY_TABLE_COLUMNS = ["Name", "Key Prefix", "Scopes", "Created By", "Expires", "Last Used", "Status"];

function getKeyStatus(key: ProgramKeyMetadata): { label: string; color: string } {
  if (key.revokedAt)
    return { label: "Revoked", color: "red" };
  if (new Date(key.expiresAt) < new Date())
    return { label: "Expired", color: "yellow" };
  return { label: "Active", color: "green" };
}

function AdminProgramKeysTable() {
  const [keys, setKeys] = useState<ProgramKeyMetadata[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createScopes, setCreateScopes] = useState<string[]>([]);
  const [createExpiresInDays, setCreateExpiresInDays] = useState("90");
  const [isCreating, setIsCreating] = useState(false);
  const [rawKeyResult, setRawKeyResult] = useState<string | null>(null);

  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [rotateId, setRotateId] = useState<string | null>(null);
  const [editKey, setEditKey] = useState<ProgramKeyMetadata | null>(null);
  const [editName, setEditName] = useState("");
  const [editScopes, setEditScopes] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const fetchKeys = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const res = await api.admin.programKey.list({});
      if (!res.ok) {
        setError(res.message ?? "Unable to load program keys.");
        return;
      }
      setKeys(res.data.keys);
    }
    catch (err) {
      console.error("(admin/programKeys) failed to load", err);
      setError("Unable to load program keys.");
    }
    finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchKeys();
  }, [fetchKeys]);

  async function handleCreate() {
    setIsCreating(true);
    setError(null);

    try {
      const days = parseInt(createExpiresInDays);
      if (isNaN(days) || days < 1 || days > 365) {
        setError("Expiration must be between 1 and 365 days.");
        return;
      }

      const expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;

      const res = await api.admin.programKey.create({
        name: createName,
        scopes: createScopes,
        expiresAt
      });

      if (!res.ok) {
        setError(res.message ?? "Failed to create program key.");
        return;
      }

      setKeys(prev => [res.data.key, ...prev]);
      setRawKeyResult(res.data.rawKey);
      setCreateOpen(false);
      setCreateName("");
      setCreateScopes([]);
      setCreateExpiresInDays("90");
    }
    catch (err) {
      console.error("(admin/programKeys) failed to create", err);
      setError("Failed to create program key.");
    }
    finally {
      setIsCreating(false);
    }
  }

  async function handleRevoke() {
    if (!revokeId) return;
    setIsSaving(true);

    try {
      const res = await api.admin.programKey.revoke({ id: revokeId });
      if (!res.ok) {
        setError(res.message ?? "Failed to revoke key.");
        return;
      }
      await fetchKeys();
      setRevokeId(null);
    }
    catch (err) {
      console.error("(admin/programKeys) failed to revoke", err);
      setError("Failed to revoke key.");
    }
    finally {
      setIsSaving(false);
    }
  }

  async function handleRotate() {
    if (!rotateId) return;
    setIsSaving(true);

    try {
      const res = await api.admin.programKey.rotate({ id: rotateId });
      if (!res.ok) {
        setError(res.message ?? "Failed to rotate key.");
        return;
      }
      setKeys(prev => prev.map(k => k.id === rotateId ? res.data.key : k));
      setRawKeyResult(res.data.rawKey);
      setRotateId(null);
    }
    catch (err) {
      console.error("(admin/programKeys) failed to rotate", err);
      setError("Failed to rotate key.");
    }
    finally {
      setIsSaving(false);
    }
  }

  async function handleUpdate() {
    if (!editKey) return;
    setIsSaving(true);

    try {
      const res = await api.admin.programKey.update({ id: editKey.id, name: editName, scopes: editScopes });
      if (!res.ok) {
        setError(res.message ?? "Failed to update key.");
        return;
      }
      setKeys(prev => prev.map(k => k.id === editKey.id ? res.data.key : k));
      setEditKey(null);
    }
    catch (err) {
      console.error("(admin/programKeys) failed to update", err);
      setError("Failed to update key.");
    }
    finally {
      setIsSaving(false);
    }
  }

  function toggleCreateScope(scope: string) {
    setCreateScopes(prev =>
      prev.includes(scope) ? prev.filter(s => s !== scope) : [...prev, scope]
    );
  }

  function toggleEditScope(scope: string) {
    setEditScopes(prev =>
      prev.includes(scope) ? prev.filter(s => s !== scope) : [...prev, scope]
    );
  }

  return (
    <>
      {/* Create Key Modal */}
      <Modal isOpen={createOpen} size="REGULAR" onClose={() => setCreateOpen(false)}>
        <ModalHeader
          title="Create Program Key"
          description="Generate a new service-wide API key"
          showCloseButton
          onClose={() => setCreateOpen(false)}
          icon="private-outline"
        />
        <ModalContent className="gap-4 text-base">
          <AdminFieldRow label="Name">
            <TextInput value={createName} onChange={setCreateName} placeholder="e.g. Analytics Service" />
          </AdminFieldRow>

          <AdminFieldRow label="Expires in" align="start">
            <div className="flex items-center gap-2">
              <TextInput value={createExpiresInDays} onChange={setCreateExpiresInDays} placeholder="90" />
              <span className="text-muted text-sm whitespace-nowrap">days (max 365)</span>
            </div>
          </AdminFieldRow>

          <AdminFieldRow label="Scopes" align="start">
            <div className="rounded-xl border border-slate bg-dark p-4">
              <div className="grid gap-4">
                {Object.entries(PROGRAM_KEY_SCOPE_GROUPS).map(([group, scopes]) => (
                  <div key={group} className="grid gap-2">
                    <span className="text-sm font-semibold text-white">{group}</span>
                    <div className="grid gap-2">
                      {Object.entries(scopes).map(([scope, description]) => (
                        <label key={scope} className="flex items-start gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={createScopes.includes(scope)}
                            onChange={() => toggleCreateScope(scope)}
                            className="mt-1"
                          />
                          <span className="flex flex-col">
                            <span className="text-sm text-white">{scope}</span>
                            <span className="text-sm text-muted">{description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </AdminFieldRow>

          <div className="flex gap-3 justify-end pt-4">
            <Button kind="regular" onClick={() => setCreateOpen(false)} disabled={isCreating}>Cancel</Button>
            <Button kind="primary" onClick={handleCreate} disabled={isCreating || !createName.trim() || createScopes.length === 0}>
              {isCreating ? "Creating..." : "Create Key"}
            </Button>
          </div>
        </ModalContent>
      </Modal>

      {/* Revoke Confirmation Modal */}
      <Modal isOpen={!!revokeId} size="SMALL" onClose={() => setRevokeId(null)}>
        <ModalHeader title="Revoke Program Key" description="This action cannot be undone" showCloseButton onClose={() => setRevokeId(null)} icon="delete" />
        <ModalContent className="gap-4 text-base">
          <p className="text-muted">Revoking this key will immediately prevent any service using it from authenticating.</p>
          <div className="flex gap-3 justify-end pt-2">
            <Button kind="regular" onClick={() => setRevokeId(null)} disabled={isSaving}>Cancel</Button>
            <Button kind="primary" onClick={handleRevoke} disabled={isSaving}>
              {isSaving ? "Revoking..." : "Revoke Key"}
            </Button>
          </div>
        </ModalContent>
      </Modal>

      {/* Rotate Confirmation Modal */}
      <Modal isOpen={!!rotateId} size="SMALL" onClose={() => setRotateId(null)}>
        <ModalHeader title="Rotate Program Key" description="This will invalidate the existing key" showCloseButton onClose={() => setRotateId(null)} icon="announcement" />
        <ModalContent className="gap-4 text-base">
          <p className="text-muted">Rotating the key will immediately invalidate the existing key. The new key will be shown once.</p>
          <div className="flex gap-3 justify-end pt-2">
            <Button kind="regular" onClick={() => setRotateId(null)} disabled={isSaving}>Cancel</Button>
            <Button kind="primary" onClick={handleRotate} disabled={isSaving}>
              {isSaving ? "Rotating..." : "Rotate Key"}
            </Button>
          </div>
        </ModalContent>
      </Modal>

      {/* Edit Key Modal */}
      <Modal isOpen={!!editKey} size="REGULAR" onClose={() => setEditKey(null)}>
        <ModalHeader
          title="Edit Program Key"
          description={editKey ? `Editing "${editKey.name}"` : ""}
          showCloseButton
          onClose={() => setEditKey(null)}
          icon="settings"
        />
        <ModalContent className="gap-4 text-base">
          <AdminFieldRow label="Name">
            <TextInput value={editName} onChange={setEditName} placeholder="e.g. Analytics Service" />
          </AdminFieldRow>

          <AdminFieldRow label="Scopes" align="start">
            <div className="rounded-xl border border-slate bg-dark p-4">
              <div className="grid gap-4">
                {Object.entries(PROGRAM_KEY_SCOPE_GROUPS).map(([group, scopes]) => (
                  <div key={group} className="grid gap-2">
                    <span className="text-sm font-semibold text-white">{group}</span>
                    <div className="grid gap-2">
                      {Object.entries(scopes).map(([scope, description]) => (
                        <label key={scope} className="flex items-start gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editScopes.includes(scope)}
                            onChange={() => toggleEditScope(scope)}
                            className="mt-1"
                          />
                          <span className="flex flex-col">
                            <span className="text-sm text-white">{scope}</span>
                            <span className="text-sm text-muted">{description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </AdminFieldRow>

          <ModalActions isSaving={isSaving} onClose={() => setEditKey(null)} onSave={handleUpdate} />
        </ModalContent>
      </Modal>

      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 flex-wrap">
          <ToolbarButton kind="primary" onClick={() => setCreateOpen(true)} icon="plus">
            New key
          </ToolbarButton>
          <ToolbarButton onClick={fetchKeys} icon="view-reload" title="Refresh" disabled={isLoading} spinning={isLoading} />
          <RecordCount count={keys.length} noun={keys.length === 1 ? "key" : "keys"} />
        </div>

        {rawKeyResult && (
          <div className="rounded-2xl border border-red bg-dark p-6 text-red-200">
            <p className="font-semibold text-lg">This is your program key — it won&apos;t be shown again!</p>
            <p className="mt-2 break-all">
              <span className="font-mono text-sm select-all">{rawKeyResult}</span>
            </p>
            <Button kind="regular" onClick={() => setRawKeyResult(null)} className="mt-3">
              Dismiss
            </Button>
          </div>
        )}

        <ModalError error={error} size="sm" />

        <div className="admin-table -mx-4 overflow-x-auto border-t border-(--admin-line) sm:-mx-7">
          <table className="min-w-275 w-full table-fixed text-base">
            <thead>
              <tr className="border-b border-white/6">
                {PROGRAM_KEY_TABLE_COLUMNS.map(column => (
                  <th key={column} className="px-3 py-3 text-left text-xs font-bold text-muted">{column}</th>
                ))}
                <th className="px-3 py-3 text-left text-xs font-bold text-muted">Actions</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && keys.length === 0 && (
                <TableStatusRow colSpan={PROGRAM_KEY_TABLE_COLUMNS.length + 1}>Loading program keys...</TableStatusRow>
              )}

              {keys.map(key => {
                const status = getKeyStatus(key);
                return (
                  <tr key={key.id} className="border-b border-white/4 last:border-b-0 hover:bg-white/3 transition-colors">
                    <td className="px-3 py-2 align-top font-semibold text-white">{key.name}</td>
                    <td className="px-3 py-2 align-top">
                      <span className="font-mono text-sm text-muted">pk_lapse_{key.keyPrefix}...</span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="flex flex-wrap gap-1">
                        {key.scopes.map(scope => (
                          <span key={scope} className="rounded-full bg-dark px-2 py-1 text-xs text-muted border border-slate">
                            {scope}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-2 align-top text-sm">
                      @{key.createdBy.handle}
                    </td>
                    <td className="px-3 py-2 align-top text-sm text-muted">
                      {new Date(key.expiresAt).toLocaleDateString()}
                    </td>
                    <td className="px-3 py-2 align-top text-sm text-muted">
                      {key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : "Never"}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <span className={clsx(
                        "inline-flex rounded-full px-2 py-1 text-xs font-semibold",
                        `bg-${status.color}/15 text-${status.color}`
                      )}>
                        {status.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {!key.revokedAt && (
                        <div className="flex gap-2">
                          <button
                            onClick={() => { setEditKey(key); setEditName(key.name); setEditScopes([...key.scopes]); }}
                            className="text-sm text-muted hover:text-white transition-colors cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => setRotateId(key.id)}
                            className="text-sm text-muted hover:text-white transition-colors cursor-pointer"
                          >
                            Rotate
                          </button>
                          <button
                            onClick={() => setRevokeId(key.id)}
                            className="text-sm text-red hover:text-red/80 transition-colors cursor-pointer"
                          >
                            Revoke
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}

              {!isLoading && keys.length === 0 && (
                <TableStatusRow colSpan={PROGRAM_KEY_TABLE_COLUMNS.length + 1}>No program keys found.</TableStatusRow>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function buildAdminAppFormState(app: OAuthApp): AdminAppFormState {
  return {
    name: app.name,
    description: app.description,
    homepageUrl: app.homepageUrl,
    iconUrl: app.iconUrl,
    redirectUris: app.redirectUris.join("\n"),
    scopes: app.scopes,
    trustLevel: app.trustLevel
  };
}

function AdminAppEditModal({ app, isSaving, onClose, onSave }: {
  app: OAuthApp | null;
  isSaving: boolean;
  onClose: () => void;
  onSave: (formState: AdminAppFormState) => Promise<void>;
}) {
  const [formState, setFormState] = useState<AdminAppFormState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setFormState(app ? buildAdminAppFormState(app) : null);
  }, [app]);

  if (!app || !formState)
    return null;

  function setFormValue<K extends keyof AdminAppFormState>(key: K, value: AdminAppFormState[K]) {
    setFormState(prev => prev ? { ...prev, [key]: value } : prev);
  }

  async function handleSave() {
    if (!formState)
      return;

    try {
      setError(null);
      await onSave(formState);
      onClose();
    }
    catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save changes");
    }
  }

  function toggleScope(scope: string) {
    setFormState(prev => {
      if (!prev)
        return prev;

      return {
        ...prev,
        scopes: prev.scopes.includes(scope)
          ? prev.scopes.filter(entry => entry !== scope)
          : [...prev.scopes, scope]
      };
    });
  }

  return (
    <Modal isOpen size="REGULAR" onClose={onClose}>
      <ModalHeader
        title="Edit App"
        description={`Applying edits to ${app.name}`}
        showCloseButton
        onClose={onClose}
        icon="code"
      />

      <ModalContent className="gap-4 text-base">
        <AdminFieldRow label="Name">
          <TextInput value={formState.name} onChange={(value) => setFormValue("name", value)} />
        </AdminFieldRow>

        <AdminFieldRow label="Description" align="start">
          <textarea
            value={formState.description}
            onChange={(e) => setFormValue("description", e.target.value)}
            rows={4}
            className="flex-1 rounded-xl border border-slate bg-dark px-4 py-2 text-white outline-red focus:outline-2 resize-y"
          />
        </AdminFieldRow>

        <AdminFieldRow label="Homepage URL">
          <TextInput value={formState.homepageUrl} onChange={(value) => setFormValue("homepageUrl", value)} />
        </AdminFieldRow>

        <AdminFieldRow label="Icon URL">
          <TextInput value={formState.iconUrl} onChange={(value) => setFormValue("iconUrl", value)} />
        </AdminFieldRow>

        <AdminFieldRow label="Trust">
          <select
            value={formState.trustLevel}
            onChange={(e) => setFormValue("trustLevel", e.target.value as OAuthTrustLevel)}
            className="bg-darkless border border-slate rounded-lg px-3 py-2 text-white outline-none flex-1"
          >
            <option value="UNTRUSTED">UNTRUSTED</option>
            <option value="TRUSTED">TRUSTED</option>
          </select>
        </AdminFieldRow>

        <AdminFieldRow label="Redirect URIs" align="start">
          <textarea
            value={formState.redirectUris}
            onChange={(e) => setFormValue("redirectUris", e.target.value)}
            rows={4}
            className="flex-1 rounded-xl border border-slate bg-dark px-4 py-2 text-white outline-red focus:outline-2 resize-y"
          />
        </AdminFieldRow>

        <AdminFieldRow label="Scopes" align="start">
          <div className="rounded-xl border border-slate bg-dark p-4">
            <div className="grid gap-4">
              {Object.entries(OAUTH_SCOPE_GROUPS).map(([group, scopes]) => (
                <div key={group} className="grid gap-2">
                  <span className="text-sm font-semibold text-white">{group}</span>

                  <div className="grid gap-2">
                    {Object.entries(scopes).map(([scope, description]) => (
                      <label key={scope} className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formState.scopes.includes(scope)}
                          onChange={() => toggleScope(scope)}
                          className="mt-1"
                        />

                        <span className="flex flex-col">
                          <span className="text-sm text-white">{scope}</span>
                          <span className="text-sm text-muted">{description}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </AdminFieldRow>

        <ModalError error={error} />
        <ModalActions isSaving={isSaving} onClose={onClose} onSave={handleSave} />
      </ModalContent>
    </Modal>
  );
}

function AdminAppsTable() {
  const [apps, setApps] = useState<OAuthApp[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [editingApp, setEditingApp] = useState<OAuthApp | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const fetchApps = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const res = await api.developer.getAllApps({});

      if (!res.ok) {
        setError(res.message ?? "Unable to load apps.");
        return;
      }

      setApps(res.data.apps);
    }
    catch (err) {
      console.error("(admin/apps) failed to load", err);
      setError("Unable to load apps.");
    }
    finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchApps();
  }, [fetchApps]);

  async function handleSaveApp(formState: AdminAppFormState) {
    if (!editingApp)
      return;

    setIsSaving(true);
    setError(null);

    try {
      const redirectUris = formState.redirectUris
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean);

      const updateResult = await api.developer.updateApp({
        id: editingApp.id,
        name: formState.name,
        description: formState.description,
        homepageUrl: formState.homepageUrl,
        iconUrl: formState.iconUrl,
        redirectUris,
        scopes: formState.scopes,
      });

      if (!updateResult.ok)
        throw new Error(updateResult.message ?? "Unable to update app.");

      let updatedApp = updateResult.data.app;

      if (formState.trustLevel !== editingApp.trustLevel) {
        const trustResult = await api.developer.updateAppTrustLevel({
          id: editingApp.id,
          trustLevel: formState.trustLevel
        });

        if (!trustResult.ok)
          throw new Error(trustResult.message ?? "Unable to update trust.");

        updatedApp = { ...updatedApp, trustLevel: trustResult.data.trustLevel };
      }

      setApps(prev => prev.map(app => app.id === editingApp.id ? updatedApp : app));
      setEditingApp(null);
    }
    catch (err) {
      console.error("(admin/apps) failed to save", err);
      throw err;
    }
    finally {
      setIsSaving(false);
    }
  }

  return (
    <>
      <AdminAppEditModal
        app={editingApp}
        isSaving={isSaving}
        onClose={() => setEditingApp(null)}
        onSave={handleSaveApp}
      />

      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 flex-wrap">
          <ToolbarButton onClick={fetchApps} icon="view-reload" title="Refresh" disabled={isLoading} spinning={isLoading} />
          <RecordCount count={apps.length} noun={apps.length === 1 ? "app" : "apps"} />
        </div>

        <ModalError error={error} size="sm" />

        <div className="admin-table -mx-4 overflow-x-auto border-t border-(--admin-line) sm:-mx-7">
          <table className="min-w-275 w-full table-fixed text-base">
            <thead>
              <tr className="border-b border-white/6">
                {APP_TABLE_COLUMNS.map((column) => (
                  <th key={column} className="px-3 py-3 text-left text-xs font-bold text-muted">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {isLoading && apps.length === 0 && (
                <TableStatusRow colSpan={APP_TABLE_COLUMNS.length}>Loading apps...</TableStatusRow>
              )}

              {apps.map((app) => (
                <tr key={app.id} className="border-b border-white/4 last:border-b-0 hover:bg-white/3 transition-colors cursor-pointer" onClick={() => setEditingApp(app)}>
                  <td className="px-3 py-2 align-top">
                    <div className="flex flex-col gap-1">
                      <span className="font-semibold text-white">{app.name}</span>
                      <span className="text-sm text-muted line-clamp-2">{app.description || "No description"}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 align-top">
                    <span className="block overflow-hidden text-ellipsis whitespace-nowrap">{app.clientId}</span>
                  </td>
                  <td className="px-3 py-2 align-top">
                    <span className={clsx(
                      "inline-flex rounded-full px-2 py-1 text-xs font-semibold",
                      app.trustLevel === "TRUSTED"
                        ? "bg-green/15 text-green"
                        : "bg-yellow/15 text-yellow"
                    )}>
                      {app.trustLevel}
                    </span>
                  </td>
                  <td className="px-3 py-2 align-top">
                    {app.createdBy ? `@${app.createdBy.handle}` : "(system)"}
                  </td>
                  <td className="px-3 py-2 align-top text-sm text-muted">
                    {new Date(app.createdAt).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 align-top">
                    <div className="flex flex-col gap-1 text-sm text-muted">
                      {app.redirectUris.length > 0
                        ? app.redirectUris.map(uri => (
                            <span key={uri} className="block overflow-hidden text-ellipsis whitespace-nowrap">{uri}</span>
                          ))
                        : <span>None</span>}
                    </div>
                  </td>
                  <td className="px-3 py-2 align-top">
                    <div className="flex flex-wrap gap-1">
                      {app.scopes.length > 0
                        ? app.scopes.map(scope => (
                            <span key={scope} className="rounded-full bg-dark px-2 py-1 text-xs text-muted border border-slate">
                              {scope}
                            </span>
                          ))
                        : <span className="text-sm text-muted">None</span>}
                    </div>
                  </td>
                </tr>
              ))}

              {!isLoading && apps.length === 0 && (
                <TableStatusRow colSpan={APP_TABLE_COLUMNS.length}>No apps found.</TableStatusRow>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/** Fields left out of the table. They can still be filtered on, and edited in the record sheet. */
const HIDDEN_TABLE_COLUMNS: Partial<Record<AdminEntity, string[]>> = {
  user: ["bio", "profilePictureUrl"]
};

const COUNT_PAGE_SIZE = 500;
const PUSH_PAGE_SIZE = 5;
const RATE_LIMIT_PAUSE_SECONDS = 20;
const MAX_RATE_LIMIT_PAUSES = 20;

const AdminEntityTable = memo(function AdminEntityTable({ entity, active, viewerIsRoot, query, onEntityQueryChange, focusId, onFocusHandled }: {
  entity: AdminEntity;
  viewerIsRoot: boolean;
  /** Whether this table's tab is the one showing. Tables stay mounted once visited, so switching back is instant. */
  active: boolean;
  query: QueryState;
  onEntityQueryChange: (entity: AdminEntity, q: QueryState) => void;
  /** A record to open as soon as it shows up in the results, e.g. one picked from search. */
  focusId: string | null;
  onFocusHandled: () => void;
}) {
  const onQueryChange = (q: QueryState) => onEntityQueryChange(entity, q);
  const [result, setResult] = useState<ListResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  // Recalculating rewrites durations across every timelapse at once, so the menu item asks for a second click.
  const [confirmRecalculate, setConfirmRecalculate] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [resyncOpen, setResyncOpen] = useState(false);
  const [resyncId, setResyncId] = useState("");
  const [resyncFrom, setResyncFrom] = useState(() => new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString());
  const [resyncTo, setResyncTo] = useState(() => new Date().toISOString());
  const [resyncError, setResyncError] = useState<string | null>(null);
  const [resyncStatus, setResyncStatus] = useState<string | null>(null);
  const [isResyncing, setIsResyncing] = useState(false);
  const [resyncProgress, setResyncProgress] = useState<{ processed: number; total: number } | null>(null);

  const fields = ADMIN_ENTITY_FIELDS[entity] as Record<string, AdminFieldDef>;
  const fieldKeys = Object.keys(fields);
  const tableColumnKeys = [
    ...(entity === "timelapse" ? ["__thumbnail"] : []),
    ...(entity === "user" ? ["__profilePicture"] : []),
    ...fieldKeys.filter(key => !HIDDEN_TABLE_COLUMNS[entity]?.includes(key)),
  ];

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const res = await api.admin.list({
        entity,
        filters: query.filters.filter(filter => filter.value !== ""),
        sort: query.sort,
        page: query.page,
        pageSize: query.pageSize
      });

      if (!res.ok) {
        setError(res.message);
        return;
      }

      setResult(res.data);
    }
    catch {
      setError("Failed to fetch data.");
    }
    finally {
      setIsLoading(false);
    }
  }, [entity, query]);

  useEffect(() => { fetchData(); }, [fetchData]);

  useEffect(() => {
    if (!focusId || !result)
      return;

    if (result.rows.some(row => String(row["id"]) === focusId))
      setSelectedId(focusId);

    onFocusHandled();
  }, [focusId, result, onFocusHandled]);

  useEffect(() => {
    if (!actionsOpen)
      return;

    function handleClickOutside(e: MouseEvent) {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node))
        setActionsOpen(false);
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [actionsOpen]);

  async function handleRecalculateDurations() {
    if (!confirmRecalculate) {
      setConfirmRecalculate(true);
      return;
    }

    setConfirmRecalculate(false);
    setActionsOpen(false);

    try {
      const res = await api.admin.recalculateDurations({});
      if (!res.ok)
        throw new Error(res.message);

      toast.success(`Recalculated ${res.data.updated} timelapse durations.`);
      fetchData();
    }
    catch {
      toast.error("Couldn't recalculate durations.");
    }
  }

  function openResync() {
    setActionsOpen(false);
    setResyncError(null);
    setResyncStatus(null);
    setResyncProgress(null);
    setResyncId("");
    setResyncOpen(true);
  }

  async function handleResyncHackatime(dryRun: boolean) {
    const targeted = resyncId.trim();
    let range: { from: number; to: number } | null = null;

    if (!targeted) {
      const from = Date.parse(resyncFrom);
      const to = Date.parse(resyncTo);

      if (Number.isNaN(from) || Number.isNaN(to)) {
        setResyncError("Both dates need to be valid ISO timestamps.");
        return;
      }

      if (from > to) {
        setResyncError("The start of the window has to come before the end.");
        return;
      }

      range = { from, to };
    }

    setResyncError(null);
    setResyncStatus(null);
    setResyncProgress(null);
    setIsResyncing(true);

    const target = targeted ? { id: targeted } : range!;

    try {
      let total = 0;

      if (!dryRun) {
        let countCursor: string | null = null;

        do {
          const res = await api.admin.resyncHackatime({ ...target, dryRun: true, limit: COUNT_PAGE_SIZE, ...(countCursor ? { after: countCursor } : {}) });
          if (!res.ok)
            throw new Error(res.message);

          total += res.data.scanned;
          countCursor = res.data.nextCursor;
        } while (countCursor);

        setResyncProgress({ processed: 0, total });
      }

      let cursor: string | null = null;
      let scanned = 0;
      let pushed = 0;
      let failed = 0;
      let pauses = 0;

      for (;;) {
        const res = await api.admin.resyncHackatime({
          ...target,
          dryRun,
          limit: dryRun ? COUNT_PAGE_SIZE : PUSH_PAGE_SIZE,
          ...(cursor ? { after: cursor } : {})
        });

        if (!res.ok)
          throw new Error(res.message);

        scanned += res.data.scanned;
        pushed += res.data.pushed;
        failed += res.data.failed;
        cursor = res.data.nextCursor;

        if (!dryRun)
          setResyncProgress({ processed: pushed + failed, total });

        if (res.data.rateLimited) {
          pauses++;

          if (pauses > MAX_RATE_LIMIT_PAUSES) {
            setResyncError(`Hackatime is still rate limiting. ${pushed} synced so far - re-run to pick up where this left off.`);
            break;
          }

          setResyncStatus(`Rate limited by Hackatime. Waiting ${RATE_LIMIT_PAUSE_SECONDS}s before continuing (${pushed} synced so far).`);
          await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_PAUSE_SECONDS * 1000));
          continue;
        }

        setResyncStatus(dryRun
          ? `${scanned} timelapse(s) would be resynced${cursor ? ", still counting..." : "."}`
          : `Resynced ${pushed} of ${total || scanned} timelapse(s)${failed > 0 ? `, ${failed} failed` : ""}${cursor ? "..." : "."}`);

        if (!cursor)
          break;
      }
    }
    catch (err) {
      setResyncError(err instanceof Error ? err.message : "Failed to resync with Hackatime.");
    }
    finally {
      setIsResyncing(false);
    }
  }

  function handleSort(field: string) {
    const fieldDef = fields[field];
    if (!fieldDef?.sortable) return;

    const newDirection = query.sort?.field === field && query.sort.direction === "asc" ? "desc" : "asc";
    onQueryChange({
      ...query,
      sort: { field, direction: newDirection as "asc" | "desc" },
      page: 1
    });
  }

  function handleFiltersChange(filters: AdminFilter[]) {
    onQueryChange({ ...query, filters, page: 1 });
  }

  const selectedIndex = result && selectedId !== null
    ? result.rows.findIndex(row => String(row["id"]) === selectedId)
    : -1;

  const selectedRecord = selectedIndex >= 0 && result ? result.rows[selectedIndex] : null;

  function stepSelection(offset: -1 | 1) {
    if (!result || selectedIndex < 0)
      return;

    const next = result.rows[selectedIndex + offset];
    if (next)
      setSelectedId(String(next["id"]));
  }

  async function handleSaveRecord(changes: AdminRecord) {
    if (!selectedRecord)
      return;

    const id = selectedRecord["id"];
    const res = await api.admin.update({ entity, id: String(id), changes });
    if (!res.ok)
      throw new Error(res.message);

    setResult(prev => prev && {
      ...prev,
      rows: prev.rows.map(row => row["id"] === id ? res.data.row : row)
    });
  }

  const totalPages = result ? Math.ceil(result.total / result.pageSize) : 0;

  return (
    <>
      <RecordSheet
        entity={entity}
        record={active ? selectedRecord : null}
        fields={fields}
        position={result && selectedIndex >= 0 ? { index: selectedIndex, count: result.rows.length } : null}
        viewerIsRoot={viewerIsRoot}
        onClose={() => setSelectedId(null)}
        onStep={stepSelection}
        onSave={handleSaveRecord}
      />

      <Modal isOpen={resyncOpen} size="REGULAR" onClose={() => setResyncOpen(false)}>
        <ModalHeader
          title="Resync Hackatime"
          description="Re-pushes heartbeats for timelapses created in this window"
          showCloseButton
          onClose={() => setResyncOpen(false)}
          icon="view-reload"
        />

        <ModalContent className="gap-4 text-base">
          <AdminFieldRow label="Timelapse ID">
            <TextInput type="text" value={resyncId} onChange={setResyncId} />
          </AdminFieldRow>

          <AdminFieldRow label="From">
            <TextInput type="text" value={resyncFrom} onChange={setResyncFrom} />
          </AdminFieldRow>

          <AdminFieldRow label="To">
            <TextInput type="text" value={resyncTo} onChange={setResyncTo} />
          </AdminFieldRow>

          <p className="text-sm text-muted">
            Only timelapses with a Hackatime project are affected. Hackatime discards heartbeats it already
            holds, so timelapses that synced normally are left alone. Dry run first. Filling in an ID
            resyncs just that timelapse and ignores the window.
          </p>

          <ModalError error={resyncError} />

          {resyncProgress && (
            <div className="flex flex-col gap-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-darkless">
                <div
                  className="h-full bg-red transition-all"
                  style={{ width: `${resyncProgress.total > 0 ? Math.round((resyncProgress.processed / resyncProgress.total) * 100) : 0}%` }}
                />
              </div>
              <span className="text-sm text-muted">{resyncProgress.processed} / {resyncProgress.total}</span>
            </div>
          )}

          {resyncStatus && (
            <div className="rounded-lg border border-green-500/20 bg-green-500/10 p-3 text-sm text-green-400">
              {resyncStatus}
            </div>
          )}

          <div className="flex gap-3 justify-end pt-4">
            <Button kind="regular" onClick={() => setResyncOpen(false)} disabled={isResyncing}>Cancel</Button>
            <Button kind="regular" onClick={() => handleResyncHackatime(true)} disabled={isResyncing}>
              {isResyncing ? "Working..." : "Dry run"}
            </Button>
            <Button kind="primary" onClick={() => handleResyncHackatime(false)} disabled={isResyncing}>
              Push heartbeats
            </Button>
          </div>
        </ModalContent>
      </Modal>

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <FilterBar fields={fields} filters={query.filters} onChange={handleFiltersChange} />

            <ToolbarButton onClick={fetchData} icon="view-reload" title="Refresh" disabled={isLoading} spinning={isLoading} />

            {entity === "timelapse" && (
              <div className="relative" ref={actionsRef}>
                <ToolbarButton onClick={() => { setActionsOpen(!actionsOpen); setConfirmRecalculate(false); }} icon="down-caret">
                  Actions
                </ToolbarButton>

                <AnimatePresence>
                  {actionsOpen && (
                    <motion.div
                      role="menu"
                      initial={{ opacity: 0, scale: 0.96, y: -4 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1 } }}
                      transition={{ duration: 0.16, ease: ADMIN_EASE }}
                      className="admin-surface absolute top-full left-0 z-50 mt-2 min-w-56 origin-top-left rounded-[14px] p-1"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleRecalculateDurations}
                        onMouseLeave={() => setConfirmRecalculate(false)}
                        className={clsx(
                          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors",
                          confirmRecalculate ? "bg-red/15 text-red" : "text-white hover:bg-white/6"
                        )}
                      >
                        <Icon glyph={confirmRecalculate ? "important" : "clock"} size={18} aria-hidden className={confirmRecalculate ? "text-red" : "text-muted"} />
                        {confirmRecalculate ? "Rewrite every duration? Click again" : "Recalculate durations"}
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={openResync}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-white transition-colors hover:bg-white/6"
                      >
                        <Icon glyph="view-reload" size={18} className="text-muted" />
                        Resync Hackatime
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            {result && (totalPages > 1
              ? (
                <Pager
                  placement="top"
                  page={query.page}
                  pageSize={result.pageSize}
                  total={result.total}
                  disabled={isLoading}
                  onPage={page => onQueryChange({ ...query, page })}
                />
              )
              : <RecordCount count={result.total} noun={result.total === 1 ? "record" : "records"} />)}
          </div>

        </div>

        {error && (
          <ModalError error={error} size="sm" />
        )}

      <Skeleton id={`admin-table-${entity}`} data={result} sample={sampleAdminList(entity)} label="Loading records">
        {data => (
          <div className="admin-table -mx-4 overflow-x-auto border-t border-(--admin-line) sm:-mx-7">
            <table className={clsx("min-w-275 w-full table-fixed text-base transition-opacity duration-200", isLoading && result !== null && "opacity-60")}>
              <thead>
                <tr className="border-b border-white/6">
                  {tableColumnKeys.map(key => {
                    const def = fields[key];
                    const isSorted = query.sort?.field === key;
                    const isPreviewColumn = key.startsWith("__");

                    return (
                      <th
                        key={key}
                        className={clsx(
                          "px-3 py-3 text-left text-xs font-bold text-muted",
                          def?.sortable && "cursor-pointer hover:text-white transition-colors"
                        )}
                        onClick={() => !isPreviewColumn && handleSort(key)}
                      >
                        <div className="flex items-center gap-1 overflow-hidden text-ellipsis whitespace-nowrap">
                          {key === "__thumbnail"
                            ? "Thumbnail"
                            : key === "__profilePicture"
                              ? "Profile Picture"
                              : def.label}
                          {isSorted && (
                            <Icon
                              glyph={query.sort?.direction === "asc" ? "up-caret" : "down-caret"}
                              size={14}
                            />
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row, i) => (
                  <tr
                    key={String(row["id"] ?? i)}
                    className={clsx(
                      "border-b border-white/4 last:border-b-0 hover:bg-white/3 transition-colors cursor-pointer",
                      selectedId === String(row["id"]) && "bg-white/7"
                    )}
                    data-admin-row
                    onClick={() => setSelectedId(String(row["id"]))}
                  >
                    {tableColumnKeys.map(key => {
                      const def = fields[key];

                      if (key === "__thumbnail") {
                        return (
                          <td key={key} className="px-3 py-2 align-top">
                            <PreviewImage src={row["thumbnailUrl"]} alt="Thumbnail" className="h-12 w-auto max-w-none rounded object-cover" />
                          </td>
                        );
                      }

                      if (key === "__profilePicture") {
                        return (
                          <td key={key} className="w-20 px-3 py-2 align-top">
                            <Link
                              href={`/admin/user/${String(row["id"])}`}
                              onClick={e => e.stopPropagation()}
                              title="Open admin user page"
                              className="block w-12 h-12 rounded-full transition-opacity hover:opacity-70"
                            >
                              <PreviewImage src={row["profilePictureUrl"]} alt="Profile" className="w-12 h-12 rounded-full object-cover" />
                            </Link>
                          </td>
                        );
                      }

                      const cellValue = row[key];
                      if (entity === "user" && (key === "hackatimeId" || key === "slackId") && typeof cellValue === "string") {
                        return (
                          <td key={key} className="max-w-0 px-3 py-2 align-top">
                            <ExternalIdLink
                              kind={key === "hackatimeId" ? "hackatime" : "slack"}
                              id={cellValue}
                              className="block truncate"
                            />
                          </td>
                        );
                      }

                      if (entity === "comment" && key === "timelapseId" && typeof cellValue === "string") {
                        return (
                          <td key={key} className="max-w-0 px-3 py-2 align-top">
                            <Link
                              href={`/timelapse/${cellValue}`}
                              onClick={e => e.stopPropagation()}
                              title="Open timelapse"
                              className="flex items-center gap-1 text-cyan hover:underline"
                            >
                              <span className="truncate font-mono">{cellValue}</span>
                              <Icon glyph="external" size={16} className="shrink-0" />
                            </Link>
                          </td>
                        );
                      }

                      if (entity === "user" && key === "permissionLevel") {
                        return (
                          <td key={key} className="max-w-0 px-3 py-2 align-top">
                            <PermissionBadge level={String(row[key])} />
                          </td>
                        );
                      }

                      if (entity === "timelapse" && key === "visibility") {
                        return (
                          <td key={key} className="max-w-0 px-3 py-2 align-top">
                            <StatusBadge status={statusFromVisibility(String(row[key]), row["associatedJobId"] != null)} />
                          </td>
                        );
                      }

                      return (
                        <td
                          key={key}
                          className="max-w-0 px-3 py-2 align-top"
                        >
                          <span className="block truncate">{formatCellValue(row[key], def.kind)}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {data.rows.length === 0 && (
                  <TableStatusRow colSpan={tableColumnKeys.length}>No records found.</TableStatusRow>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Skeleton>

      {result && totalPages > 1 && (
        <Pager
          placement="bottom"
          page={query.page}
          pageSize={result.pageSize}
          total={result.total}
          disabled={isLoading}
          onPage={page => onQueryChange({ ...query, page })}
        />
      )}
      </div>
    </>
  );
});

const MemoAppsTable = memo(AdminAppsTable);
const MemoProgramKeysTable = memo(AdminProgramKeysTable);
const MemoAuditLog = memo(AuditLog);

export default function AdminDashboard() {
  const router = useRouter();
  const auth = useAuth(true);
  const isMac = useIsMac();
  const [activeEntity, setActiveEntity] = useState<AdminPanelEntity>("user");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  // The tab moves the instant it's clicked; the panel follows as an interruptible render, so building a table never
  // holds up the tab's motion.
  const shownEntity = useDeferredValue(activeEntity);
  const [visited, setVisited] = useState<Set<AdminPanelEntity>>(() => new Set([activeEntity]));

  if (!visited.has(shownEntity))
    setVisited(new Set([...visited, shownEntity]));
  const [focusId, setFocusId] = useState<string | null>(null);
  const [queries, setQueries] = useState<Record<AdminEntity, QueryState>>({
    user: defaultQuery({ field: "lastHeartbeat", direction: "desc" }),
    timelapse: defaultQuery(),
    comment: defaultQuery(),
    draftTimelapse: defaultQuery(),
    lookoutDraft: defaultQuery(),
    legacyTimelapse: defaultQuery()
  });

  const permissionLevel = auth.currentUser?.private.permissionLevel;
  const isAdmin = permissionLevel === "ADMIN" || permissionLevel === "ROOT";

  const tabs: AdminTab<AdminPanelEntity>[] = ENTITIES
    .filter(entity => entity !== "programKey" || permissionLevel === "ROOT")
    .map(entity => ({ id: entity, label: ENTITY_LABELS[entity], icon: ENTITY_ICONS[entity] }));

  useEffect(() => {
    if (!router.isReady)
      return;

    const requestedSection = router.query.section;
    if (typeof requestedSection !== "string" || !isAdminPanelEntity(requestedSection))
      return;

    setActiveEntity(requestedSection);
  }, [router.isReady, router.query.section]);

  useEffect(() => {
    if (!isAdmin)
      return;

    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isTyping = target?.closest("input, textarea, select, [contenteditable]") != null;

      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPaletteOpen(open => !open);
      }
      else if (e.key === "/" && !isTyping && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isAdmin]);

  const handleFocusHandled = useCallback(() => setFocusId(null), []);
  const handleEntityQueryChange = useCallback((entity: AdminEntity, q: QueryState) => setQueries(prev => ({ ...prev, [entity]: q })), []);

  function handleEntityChange(entity: AdminPanelEntity) {
    if (entity === activeEntity)
      return;

    setActiveEntity(entity);

    startTransition(() => void router.replace({
      pathname: router.pathname,
      query: entity === "user" ? {} : { ...router.query, section: entity }
    }, undefined, { shallow: true }));
  }

  function handleSearchSelect(result: AdminSearchResult) {
    setQueries(prev => ({
      ...prev,
      [result.entity]: { ...defaultQuery(), filters: [{ field: "id", operator: "eq", value: result.id }] }
    }));

    setFocusId(result.id);
    handleEntityChange(result.entity);
  }

  if (auth.isLoading)
    return <RootLayout showHeader={true} title="Admin Dashboard"><div /></RootLayout>;

  if (!isAdmin) {
    return (
      <RootLayout showHeader={true} title="Admin Dashboard">
        <div className="flex flex-col items-center justify-center gap-4 p-16">
          <Icon glyph="private-outline" size={64} className="text-muted" />
          <h1 className="text-2xl font-bold">Access Denied</h1>
          <p className="text-muted">You don't have permission to view this page.</p>
          <Button kind="primary" href="/">Go Home</Button>
        </div>
      </RootLayout>
    );
  }

  return (
    <RootLayout showHeader={true} title="Admin Dashboard">
      <div className="admin-root flex w-full min-w-0 flex-col px-4 pb-10 sm:px-8 lg:px-10">
        <h1 className="sr-only">Admin</h1>

        {/* One row: search sits level with the tab pills, and the row overlaps the panel by its 1px edge so the
            selected tab joins it. */}
        <header className="relative z-10 -mb-px flex items-end gap-3 pt-6 sm:pt-2">
          <AdminTabs tabs={tabs} active={activeEntity} onChange={handleEntityChange} />

          <button
            ref={searchButtonRef}
            type="button"
            onClick={() => setPaletteOpen(true)}
            title={`Search (${isMac ? "⌘K" : "Ctrl K"})`}
            aria-label="Search"
            className={clsx(
              "admin-control mb-1.5 ml-auto flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-[9px] px-2 text-sm text-muted outline-none",
              "transition-[transform,color,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-smoke hover:brightness-125 active:scale-[0.97]",
              "focus-visible:ring-2 focus-visible:ring-red/50 2xl:w-60 2xl:pr-1.5"
            )}
          >
            <Icon glyph="search" size={18} aria-hidden />
            <span className="hidden flex-1 text-left 2xl:inline">Search</span>
            <kbd className="hidden rounded-md bg-white/6 px-1.5 py-0.5 font-sans text-xs 2xl:inline">
              {isMac ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>
        </header>

        <main
          id="admin-panel"
          role="tabpanel"
          aria-label={ENTITY_LABELS[shownEntity]}
          className="admin-panel min-w-0 flex-1 rounded-[12px] p-4 sm:p-7"
        >
          {[...visited].map(entity => (
            <div key={entity} className={clsx("min-w-0", entity !== shownEntity && "hidden")}>
              {entity === "app"
                ? <MemoAppsTable />
                : entity === "flags"
                  ? <FlagsPanel />
                  : entity === "programKey"
                    ? <MemoProgramKeysTable />
                    : entity === "auditLog"
                      ? <MemoAuditLog />
                      : (
                        <AdminEntityTable
                          entity={entity}
                          active={entity === shownEntity}
                          viewerIsRoot={permissionLevel === "ROOT"}
                          query={queries[entity]}
                          onEntityQueryChange={handleEntityQueryChange}
                          focusId={entity === activeEntity ? focusId : null}
                          onFocusHandled={handleFocusHandled}
                        />
                      )}
            </div>
          ))}
        </main>
      </div>

      <CommandPalette
        isOpen={paletteOpen}
        originRef={searchButtonRef}
        onClose={() => setPaletteOpen(false)}
        destinations={tabs}
        entityLabels={ENTITY_LABELS}
        entityIcons={ENTITY_ICONS}
        onNavigate={handleEntityChange}
        onSelectResult={handleSearchSelect}
      />
    </RootLayout>
  );
}
