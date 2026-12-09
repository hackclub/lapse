import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { FlagBrowser, FlagKey, FlagPlatform, FlagSubjectInput, FlagValue } from "@hackclub/lapse-api";

import { api } from "@/api";
import { useAuthContext } from "@/context/AuthContext";
import { detectPlatform } from "@/components/lookout/desktopDownload";

/**
 * Feature flags on the client. The server decides every flag (see `docs/feature-flags.md`); this only asks it, once
 * per page load and again whenever the signed-in user changes, and remembers the last answer so a returning visitor
 * doesn't watch the page change under them.
 *
 *   const on = useFlag("my-flag");
 *   const variant = useVariant("my-experiment");          // decided, not yet counted as seen
 *   const seen = useExposure("my-experiment", isVisible); // decided and counted - call it where the change shows
 */

type Flags = Record<FlagKey, FlagValue>;

interface FlagsContextValue {
  flags: Flags;
  /** Whether `flags` is the server's answer for the current user, rather than what was remembered from last time. */
  ready: boolean;
}

const FlagsContext = createContext<FlagsContextValue>({ flags: {}, ready: false });

/** Under `lapse:cache.`, so signing out forgets it along with everything else about the account. */
const FLAGS_CACHE_KEY = "lapse:cache.flags";
const DEVICE_ID_KEY = "lapse:device-id";

/** Which build of the website this browser is served. Read by the rewrites in `next.config.ts`. */
const CHANNEL_COOKIE = "lapse_ch";
const CANARY_FLAG = "canary";
const CANARY_CHANNEL = "c";
const CHANNEL_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

let memoryDeviceId: string | null = null;

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** A random ID for this browser, kept for as long as `localStorage` keeps it. Not a credential: it only buckets. */
function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = randomId();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }

    return id;
  }
  catch {
    memoryDeviceId ??= randomId();
    return memoryDeviceId;
  }
}

function platformOf(): FlagPlatform {
  const platform = detectPlatform();

  switch (platform) {
    case "windows": return "windows";
    case "mac": return "macos";
    case "linux": return "linux";
    case "chromeos": return "chromeos";
    case "unknown": return "other";
    case "mobile": return /Android/i.test(navigator.userAgent) ? "android" : "ios";
  }
}

function browserOf(): FlagBrowser {
  const ua = navigator.userAgent;

  if (/Edg\//.test(ua))
    return "edge";

  if (/Firefox\//.test(ua))
    return "firefox";

  if (/Chrome\/|CriOS\//.test(ua))
    return "chrome";

  if (/Safari\//.test(ua))
    return "safari";

  return "other";
}

/** Who's asking, as the flag endpoints want it. */
export function flagSubject(): FlagSubjectInput {
  return { deviceId: deviceId(), properties: { platform: platformOf(), browser: browserOf() } };
}

function readCache(): Flags {
  try {
    const raw = localStorage.getItem(FLAGS_CACHE_KEY);
    return raw ? JSON.parse(raw) as Flags : {};
  }
  catch {
    return {};
  }
}

function writeCache(flags: Flags) {
  try {
    localStorage.setItem(FLAGS_CACHE_KEY, JSON.stringify(flags));
  }
  catch {
    // Only costs the next visit its head start.
  }
}

/**
 * Keeps the channel cookie in step with the flag. The switch happens on the next full page load: swapping builds
 * under a page that's already running would break it.
 */
function syncChannel(flags: Flags) {
  const want = flags[CANARY_FLAG] !== undefined;
  const has = document.cookie.split("; ").includes(`${CHANNEL_COOKIE}=${CANARY_CHANNEL}`);
  const secure = location.protocol === "https:" ? "; Secure" : "";

  if (want)
    document.cookie = `${CHANNEL_COOKIE}=${CANARY_CHANNEL}; Path=/; Max-Age=${CHANNEL_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
  else if (has)
    document.cookie = `${CHANNEL_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

export function FlagsProvider({ children }: { children: ReactNode }) {
  const { currentUser, isLoading } = useAuthContext();
  const [state, setState] = useState<FlagsContextValue>({ flags: {}, ready: false });
  const userId = currentUser?.id ?? null;

  useEffect(() => {
    setState(prev => prev.ready ? prev : { flags: readCache(), ready: false });
  }, []);

  useEffect(() => {
    if (isLoading)
      return;

    let cancelled = false;

    api.flags.evaluate(flagSubject())
      .then(res => {
        if (cancelled || !res.ok)
          return;

        writeCache(res.data.flags);
        syncChannel(res.data.flags);
        setState({ flags: res.data.flags, ready: true });
      })
      .catch(err => {
        // Keep whatever was remembered: a flag flickering off during an API hiccup is worse than a stale one.
        console.warn("(flags) couldn't evaluate flags", err);
        if (!cancelled)
          setState(prev => ({ ...prev, ready: true }));
      });

    return () => {
      cancelled = true;
    };
  }, [isLoading, userId]);

  return <FlagsContext.Provider value={state}>{children}</FlagsContext.Provider>;
}

export function useFlags(): FlagsContextValue {
  return useContext(FlagsContext);
}

/** Whether a flag is on for this user. */
export function useFlag(key: FlagKey): boolean {
  return useFlags().flags[key] !== undefined;
}

/** The variant of a multivariate flag this user gets, or `null` if the flag is off for them. */
export function useVariant(key: FlagKey): string | null {
  const value = useFlags().flags[key];
  return typeof value === "string" ? value : null;
}

/**
 * Asks the server for a flag's value and records that the user has now seen it, which is what puts them in an
 * experiment's results. Call it where the change actually shows, with `enabled` false until it does. `ready` stays
 * false until the server answers, or for at most `timeoutMs`, so a page can wait briefly rather than swap under the user.
 */
export function useExposure(key: FlagKey, enabled = true, timeoutMs = 1500): { value: FlagValue | null; ready: boolean } {
  const [value, setValue] = useState<FlagValue | null>(null);
  const [ready, setReady] = useState(false);
  const exposed = useRef(false);

  const expose = useCallback(async () => {
    const res = await api.flags.expose({ ...flagSubject(), key });
    if (res.ok)
      setValue(res.data.value);
  }, [key]);

  useEffect(() => {
    if (!enabled || exposed.current)
      return;

    exposed.current = true;
    const timeout = setTimeout(() => setReady(true), timeoutMs);

    expose()
      .catch(err => console.warn(`(flags) couldn't expose ${key}`, err))
      .finally(() => {
        clearTimeout(timeout);
        setReady(true);
      });
  }, [enabled, expose, key, timeoutMs]);

  return { value, ready };
}
