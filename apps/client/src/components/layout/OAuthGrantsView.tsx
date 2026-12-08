import { useEffect, useState } from "react";
import clsx from "clsx";
import { Skeleton } from "skullet/react";
import { OAUTH_SCOPE_GROUPS } from "@hackclub/lapse-api";

import { Button } from "@/components/ui/Button";
import { WindowedModal } from "@/components/layout/WindowedModal";
import { useAuth } from "@/hooks/useAuth";
import { api } from "@/api";

const PREFERRED_GROUP_ORDER = ["Timelapses", "Comments", "Profile"];

// derived from the source of truth so a renamed/removed group can't blow up the render
const GROUP_ORDER = [
  ...PREFERRED_GROUP_ORDER.filter(name => name in OAUTH_SCOPE_GROUPS),
  ...Object.keys(OAUTH_SCOPE_GROUPS).filter(name => !PREFERRED_GROUP_ORDER.includes(name))
];

type ServiceGrant = {
  id: string
  serviceClientId: string
  serviceName: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
};

function groupScopes(scopes: string[]) {
  const grouped: Record<string, string[]> = {};

  for (const groupName of GROUP_ORDER) {
    const groupScopes = OAUTH_SCOPE_GROUPS[groupName as keyof typeof OAUTH_SCOPE_GROUPS] as Record<string, string> | undefined;
    if (!groupScopes)
      continue;

    const entries = Object.keys(groupScopes).filter(scope => scopes.includes(scope));
    if (entries.length > 0)
      grouped[groupName] = entries;
  }

  return grouped;
}

export function OAuthGrantsView({ isOpen, setIsOpen }: {
  isOpen: boolean
  setIsOpen: React.Dispatch<React.SetStateAction<boolean>>
}) {
  const auth = useAuth(false);
  const [grants, setGrants] = useState<ServiceGrant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !auth.currentUser)
      return;

    (async () => {
      setIsLoading(true);
      setError(null);

      try {
        const res = await api.developer.getOwnedOAuthGrants({});

        if (!res.ok) {
          setError(res.message ?? "Unable to load grants.");
          return;
        }

        setGrants(res.data.grants);
      }
      catch (err) {
        console.error("(OAuthGrantsView.tsx) failed to load grants", err);
        setError("Unable to load grants.");
      }
      finally {
        setIsLoading(false);
      }
    })();
  }, [isOpen, auth.currentUser]);

  async function revokeGrant(grantId: string) {
    setIsLoading(true);
    setError(null);

    try {
      const result = await api.developer.revokeOAuthGrant({ grantId });

      if (result.ok) {
        setGrants(grants.filter(grant => grant.id !== grantId));
      }
      else {
        setError(result.message ?? "Unable to revoke grant.");
      }
    }
    catch (err) {
      console.error("(OAuthGrantsView.tsx) failed to revoke", err);
      setError("Unable to revoke grant.");
    }
    finally {
      setIsLoading(false);
    }
  }

  return (
    <WindowedModal
      icon="settings"
      title="Connected Services"
      description="Control which services can act on your behalf"
      isOpen={isOpen}
      setIsOpen={setIsOpen}
    >
      <div className="flex flex-col gap-4">
        <Skeleton id="oauth-grants" loading={isLoading} label="Loading connected services">
          {
            error ? (
              <p className="text-red text-sm">{error}</p>
            ) : grants.length === 0 ? (
              <p className="text-muted text-sm">No connected services yet.</p>
            ) : (
              <div className="flex flex-col gap-4">
                {grants.map(grant => {
                  const grouped = groupScopes(grant.scopes);
                  return (
                    <div key={grant.id} className={clsx(
                      "border border-line rounded-xl bg-surface p-4",
                      "flex flex-col gap-3"
                    )}>
                      <div className="flex flex-col">
                        <span className="font-semibold text-[15px]">{grant.serviceName}</span>
                        <span className="text-xs text-muted">Connected {new Date(grant.createdAt).toLocaleDateString()}</span>
                        {grant.lastUsedAt && (
                          <span className="text-xs text-muted">Last used {new Date(grant.lastUsedAt).toLocaleDateString()}</span>
                        )}
                      </div>

                      <div className="flex flex-col gap-2">
                        {Object.entries(grouped).map(([group, scopes]) => (
                          <div key={group} className="text-sm">
                            <span className="font-semibold">{group}</span>
                            <ul className="text-muted text-xs mt-1">
                              {scopes.map(scope => {
                                const groupScopes = OAUTH_SCOPE_GROUPS[group as keyof typeof OAUTH_SCOPE_GROUPS] as Record<string, string> | undefined;
                                return (
                                  <li key={scope}>• {groupScopes?.[scope] ?? scope}</li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>

                      <div className="flex justify-end">
                        <Button kind="destructive" size="md" onClick={() => revokeGrant(grant.id)}>
                          Revoke
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          }
        </Skeleton>
      </div>
    </WindowedModal>
  );
}
