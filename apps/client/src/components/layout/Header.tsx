import NextLink from "next/link";
import { useRouter } from "next/router";
import Icon from "@hackclub/icons";
import { useCallback, useState, type PropsWithChildren } from "react";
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

import { LapseLogo } from "@/components/ui/LapseLogo";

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
      <div className="sm:hidden flex items-center justify-between gap-3 w-full px-4 pt-3 pb-1">
        <NextLink href="/" className="flex items-center gap-2 min-w-0">
          <LapseLogo className="w-6 h-6 shrink-0" />
          <span className="text-[15px] font-semibold">Lapse</span>
        </NextLink>

        <div className="flex items-center gap-1 min-w-0">
          <div className="flex gap-1.5 px-2.5 py-1 items-center rounded-full bg-surface border border-line text-[11px] text-muted text-nowrap">
            <div aria-hidden className="w-1.5 h-1.5 rounded-full bg-green" />
            <Skeleton id="header-users-active-mobile" data={usersActive} sample={12} label="Loading who's recording">
              {count => <div>{count} recording</div>}
            </Skeleton>
          </div>

          { auth.currentUser && (
            <IconButton glyph="settings" title="Settings" size={26} onClick={() => setAreSettingsOpen(true)} />
          ) }
        </div>
      </div>

      <header className={clsx(
        "fixed bottom-0 z-10 bg-panel/90 backdrop-blur-md border-t border-line", // mobile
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

        {/*
          mobile: a tab bar along the bottom edge, padded clear of the home indicator. The current page's tab is lit
          in the accent; the middle one starts a recording.
        */}
        <nav aria-label="Main" className="sm:hidden grid grid-cols-3 items-center w-full px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]">
          <MobileTab label="Home" active={router.pathname === "/"} onClick={() => router.push("/")}>
            <Icon glyph="home" width={26} height={26} />
          </MobileTab>

          <div className="flex justify-center">
            <button
              className={clsx(
                "flex items-center justify-center size-12 rounded-full transition-[background-color,scale] duration-150",
                auth.currentUser
                  ? "bg-accent hover:bg-accent-hover text-white active:scale-[0.92] cursor-pointer shadow-[0_4px_14px_-4px_var(--ui-accent)]"
                  : "bg-tint/10 text-faint cursor-not-allowed"
              )}
              onClick={() => auth.currentUser && router.push("/timelapse/create")}
              disabled={!auth.currentUser}
              aria-label="Create new timelapse"
            >
              <Icon glyph="plus" width={30} height={30} />
            </button>
          </div>

          <Skeleton id="header-account-mobile" loading={isAuthUnknown} label="Loading your account" className="flex w-full justify-center">
            {
              auth.currentUser ? (
                <MobileTab
                  label="You"
                  active={router.pathname === "/user/[id]" && router.query.id === `@${auth.currentUser.handle}`}
                  onClick={() => auth.currentUser && router.push(`/user/@${auth.currentUser.handle}`)}
                >
                  <ProfilePicture user={auth.currentUser} size="xs" link={false} className="size-[26px]!" />
                </MobileTab>
              ) : (
                <MobileTab label="Sign in" active={false} onClick={() => router.push("/auth")}>
                  <Icon glyph="welcome" width={26} height={26} />
                </MobileTab>
              )
            }
          </Skeleton>
        </nav>
      </header>

      <SettingsView
        isOpen={areSettingsOpen}
        setIsOpen={setAreSettingsOpen}
      />
    </>
  );
}

function MobileTab({ label, active, onClick, children }: PropsWithChildren<{
  label: string;
  active: boolean;
  onClick: () => void;
}>) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "flex flex-col items-center justify-center gap-0.5 w-full h-12 rounded-lg cursor-pointer transition-[color,scale] duration-150 active:scale-[0.92]",
        active ? "text-accent" : "text-muted"
      )}
    >
      {children}
      <span className="text-[11px] font-medium">{label}</span>
    </button>
  );
}
