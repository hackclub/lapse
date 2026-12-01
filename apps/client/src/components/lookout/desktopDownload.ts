/** The operating systems the Lookout desktop app runs on, or why we can't offer it. */
export type ClientPlatform = "windows" | "mac" | "linux" | "chromeos" | "mobile" | "unknown";

const RELEASES = "https://github.com/hackclub/lookout/releases/latest/download";
export const LOOKOUT_SITE = "https://lookout.hackclub.com/";

/** Where to send someone to install Lookout. Linux has one package per distro, so it gets Lookout's own page, which picks. */
export interface DesktopDownload {
  label: string;
  url: string;
  /** A second build for the same system, for the less common architecture. */
  alternative?: { label: string; url: string };
}

export function detectPlatform(): ClientPlatform {
  if (typeof navigator === "undefined")
    return "unknown";

  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod/i.test(ua))
    return "mobile";

  // iPadOS asks for the desktop site and says it's a Mac. A Mac has no touch screen.
  if (/Macintosh|Mac OS X/i.test(ua))
    return navigator.maxTouchPoints > 1 ? "mobile" : "mac";

  if (/Windows/i.test(ua))
    return "windows";

  if (/CrOS/i.test(ua))
    return "chromeos";

  if (/Linux/i.test(ua))
    return "linux";

  return "unknown";
}

/** Whether the Lookout desktop app can run on this platform at all. */
export function supportsDesktopApp(platform: ClientPlatform): boolean {
  return platform === "windows" || platform === "mac" || platform === "linux";
}

export function desktopDownloadFor(platform: ClientPlatform): DesktopDownload {
  switch (platform) {
    case "windows":
      return {
        label: "Download for Windows",
        url: `${RELEASES}/Lookout-Setup.exe`,
        alternative: { label: "Windows on ARM", url: `${RELEASES}/Lookout-Setup-ARM.exe` },
      };
    case "mac":
      return {
        label: "Download for Mac",
        url: `${RELEASES}/Lookout.dmg`,
        alternative: { label: "Intel Mac", url: `${RELEASES}/Lookout-Intel.dmg` },
      };
    default:
      return { label: "Get Lookout", url: LOOKOUT_SITE };
  }
}

const DESKTOP_USED_KEY = "lapse:lookout-desktop-used";

/** Whether a recording started from this browser has ever reached the desktop app - i.e. it's installed. */
export function hasUsedDesktopApp(): boolean {
  try {
    return localStorage.getItem(DESKTOP_USED_KEY) === "1";
  }
  catch {
    return false;
  }
}

export function rememberDesktopAppUsed(): void {
  try {
    localStorage.setItem(DESKTOP_USED_KEY, "1");
  }
  catch {
    // Private mode and the like. The cost is seeing the install step first next time.
  }
}
