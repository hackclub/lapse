import NextLink from "next/link";
import { useRouter } from "next/router";
import Icon from "@hackclub/icons";
import { useCallback, useState } from "react";
import clsx from "clsx";
import { Skeleton } from "skullet/react";

import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ProfilePicture } from "@/components/entity/ProfilePicture";
import { SettingsView } from "@/components/layout/SettingsView";
import { useCachedState } from "@/hooks/useCachedState";
import { useInterval } from "@/hooks/useInterval";
import { useAuth } from "@/hooks/useAuth";
import { cachedApi } from "@/api";

import LapseLogo from "@/assets/icon.svg";

export function Header() {
  const auth = useAuth(false);
  const router = useRouter();

  // Until the session is known, the account area is drawn from the shape it had last visit - signed in or not -
  // rather than guessing one and flashing the other.
  const isAuthUnknown = auth.isLoading && !auth.currentUser;

  const [areSettingsOpen, setAreSettingsOpen] = useState(false);
  // `null` until it's known - a placeholder `0` read as "nobody is recording" for as long as the request took.
  const [usersActive, setUsersActive] = useCachedState<number | null>("usersActive", null);

  const fetchActiveUsers = useCallback(async () => {
    let res: Awaited<ReturnType<typeof cachedApi.global.activeUsers>>;
    try {
      res = await cachedApi.global.activeUsers({});
    }
    catch (err) {
      console.warn("(Header.tsx) could not reach the server for active users", err);
      return;
    }

    if (!res.ok) {
      console.error("(Header.tsx) could not query active users!", res);
      return;
    }

    setUsersActive(res.data.count);
  }, []);

  useInterval(fetchActiveUsers, 30 * 1000, { pauseWhenHidden: true });

  return (
    <>
      <header className={clsx(
        "fixed bottom-0 z-10 bg-panel border-t border-line", // mobile
        "sm:static sm:bg-transparent sm:border-none sm:shadow-none", // desktop
        "w-full"
      )}>
        {/* desktop: Lookout's title bar - the app's icon and name, then its actions as ghost icon buttons */}
        <div className="titlebar-header hidden sm:flex px-6 py-3 w-full justify-between items-center">
          <div className="flex gap-4 items-center min-w-0">
            <NextLink href="/" className="flex items-center gap-2.5 rounded-lg focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2">
              <LapseLogo className="w-7 h-7 shrink-0" />
              <span className="text-base font-semibold">Lapse</span>
            </NextLink>

            <div className="flex gap-1.5 px-2.5 py-1 items-center rounded-full bg-surface border border-line text-xs text-muted text-nowrap">
              <div aria-hidden className="w-1.5 h-1.5 rounded-full bg-green" />
              <Skeleton id="header-users-active" data={usersActive} sample={12} label="Loading who's recording">
                {count => <div>{count === 1 ? "1 person" : `${count} people`} recording now</div>}
              </Skeleton>
            </div>
          </div>

          <Skeleton id="header-account" loading={isAuthUnknown} label="Loading your account">
            {
              auth.currentUser ? (
                <div className="flex gap-1 items-center">
                  <IconButton glyph="settings" title="Settings" size={30} onClick={() => setAreSettingsOpen(true)} />
                  <IconButton glyph="plus" title="New timelapse" size={32} href="/timelapse/create" />
                  <div aria-hidden className="w-px h-5 bg-line mx-2" />
                  <ProfilePicture user={auth.currentUser} size="sm" />
                </div>
              ) : (
                <Button href="/auth" kind="primary" icon="welcome" className="h-9! px-4! text-sm!">Sign in</Button>
              )
            }
          </Skeleton>
        </div>

        {/* mobile */}
        <div className="sm:hidden flex px-10 py-3 justify-between items-center w-full">
          <button
            className="flex flex-col items-center gap-1 cursor-pointer transition-transform active:scale-90"
            onClick={() => router.push("/")}
          >
            <Icon glyph="home" width={28} height={28} />
            <span className="text-xs font-medium">Home</span>
          </button>

          <button
            className={clsx(
              "p-3 rounded-full transition-transform",
              auth.currentUser ? "bg-accent text-white active:scale-90" : "bg-faint cursor-not-allowed"
            )}
            onClick={() => auth.currentUser && router.push("/timelapse/create")}
            disabled={!auth.currentUser}
            aria-label="Create new timelapse"
          >
            <Icon glyph="plus" width={32} height={32} />
          </button>

          <Skeleton id="header-account-mobile" loading={isAuthUnknown} label="Loading your account">
            {
              auth.currentUser ? (
                <button
                  className="flex flex-col items-center gap-1 cursor-pointer transition-transform active:scale-90"
                  onClick={() => setAreSettingsOpen(true)}
                >
                  <ProfilePicture user={auth.currentUser} size="sm" />
                  <span className="text-xs font-medium">You</span>
                </button>
              ) : (
                <button
                  className="flex flex-col items-center gap-1 cursor-pointer transition-transform active:scale-90"
                  onClick={() => router.push("/auth")}
                >
                  <Icon glyph="welcome" width={28} height={28} />
                  <span className="text-xs font-medium">Sign up</span>
                </button>
              )
            }
          </Skeleton>
        </div>
      </header>

      <SettingsView
        isOpen={areSettingsOpen}
        setIsOpen={setAreSettingsOpen}
      />
    </>
  );
}