import { useEffect, type CSSProperties } from "react";
import { useRouter } from "next/router";
import type { AppType } from "next/app";
import { SkulletProvider } from "skullet/react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { SkulletTheme } from "skullet";
import { Toaster, type ToastClassnames } from "sonner";

import "@/styles/globals.css";
import { AuthProvider } from "@/context/AuthContext";
import { FlagsProvider } from "@/flags";
import { KeyRelayProvider } from "@/context/KeyRelayContext";
import { MaintenanceProvider } from "@/context/MaintenanceContext";
import { ReadyDraftsProvider } from "@/context/ReadyDraftsContext";
import { initLogBucket } from "@/logBucket";
import { BYPASS_BROWSER_CHECK_KEY } from "@/pages/update-browser";
import { DeviceStorage } from "@/deviceStorage";
import { geist } from "@/fonts";

initLogBucket();

// Skullet's default highlight sits barely above its base, which on the dark canvas reads as a static grey block -
// these are bright enough for the sweep to be seen. Which pair is used follows `color-scheme`, set in globals.css.
const SKELETON_THEME: SkulletTheme = {
  dark: { base: "rgb(255 255 255 / 0.07)", highlight: "rgb(255 255 255 / 0.22)" },
  light: { base: "rgb(0 0 0 / 0.06)", highlight: "rgb(255 255 255 / 0.6)" },
  animation: "shimmer",
  speed: "fast",
  radius: "6px",
  text: { top: "ascender", bottom: "descender" }
};

// Sonner's own toast, in Lapse's colours.
const TOASTER_STYLE = {
  "--normal-bg": "var(--ui-panel)",
  "--normal-border": "var(--ui-line)",
  "--normal-bg-hover": "var(--ui-surface)",
  "--normal-border-hover": "var(--ui-line-strong)",
  "--normal-text": "var(--ui-fg)",
  "--border-radius": "10px",
  "--width": "400px",
} as CSSProperties;

const TOAST_CLASSES: ToastClassnames = {
  toast: "gap-3.5! p-3! pr-4! shadow-[0_16px_48px_var(--ui-shadow)]!",
  title: "font-semibold! text-base! leading-tight!",
  description: "text-muted! text-sm!",
  icon: "w-auto! h-auto! m-0!",
  actionButton: "bg-accent! text-white! font-semibold! text-sm! h-8! px-3.5! rounded-lg! transition-[scale,filter]! hover:brightness-110! active:scale-[0.97]!",
};

// Speed Insights reports to an endpoint only Vercel serves. Self-hosted builds (`client.Dockerfile`) would just 404 it.
const IS_VERCEL = Boolean(process.env.NEXT_PUBLIC_VERCEL_ENV);

const App: AppType = ({ Component, pageProps }) => {
  const router = useRouter();

  useEffect(() => {
    if (router.pathname === "/update-browser")
      return;

    // The Lookout panel and pairing pages need none of the storage APIs this gate is
    // about - the panel is a form, embedded in another application's window, and it
    // records nothing. Bouncing it to /update-browser means an embedded webview
    // without OPFS can't publish a timelapse it already recorded, which is the one
    // thing it is there to do.
    if (router.pathname.startsWith("/lookout/"))
      return;

    if (localStorage.getItem(BYPASS_BROWSER_CHECK_KEY) === "1")
      return;

    // Redirect only when the browser genuinely lacks the OPFS APIs Lapse needs — never on a blanket
    // user-agent match. Firefox (and any other browser) that exposes the required APIs works fine, so
    // sniffing the UA bounced every Firefox user to /update-browser unconditionally. `isSupported` is
    // side-effect free and safe to call here.
    if (!DeviceStorage.isSupported())
      router.replace("/update-browser");
  }, [router]);

  return (
    <>
      {/* Lookout's font stack names Geist after the system UI fonts; globals.css reads it from here. */}
      <style jsx global>{`
        :root {
          --font-geist: ${geist.style.fontFamily};
        }
      `}</style>
      <SkulletProvider mode="system" theme={SKELETON_THEME} reveal="sweep">
        <AuthProvider>
          <FlagsProvider>
            <MaintenanceProvider>
              <KeyRelayProvider>
                <ReadyDraftsProvider>
                  <Component {...pageProps} />
                  {/* On mobile, toasts sit above the bottom navigation bar. Swiping is off: a toast stays until its close
                      button, so nobody flicks away a reminder by accident. */}
                  <Toaster
                    theme="system"
                    position="bottom-center"
                    offset={24}
                    mobileOffset={{ bottom: 104 }}
                    gap={10}
                    swipeDirections={[]}
                    style={TOASTER_STYLE}
                    toastOptions={{ classNames: TOAST_CLASSES }}
                  />
                  { IS_VERCEL && <SpeedInsights /> }
                </ReadyDraftsProvider>
              </KeyRelayProvider>
            </MaintenanceProvider>
          </FlagsProvider>
        </AuthProvider>
      </SkulletProvider>
    </>
  );
};

export default App;
