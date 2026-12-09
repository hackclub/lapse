import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { useRouter } from "next/router";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { LookoutProvider, useLookout } from "@lookout/react";
import type { CaptureMode } from "@lookout/react";
import { BrowserHiddenVariantSchema, type BrowserHiddenVariant, type RecordingMode } from "@hackclub/lapse-api";

import type { IconGlyph } from "@/common";
import { api } from "@/api";
import { flagSubject } from "@/flags";
import { useAuth } from "@/hooks/useAuth";
import { useHackatimeLinkStatus } from "@/hooks/useHackatimeRelink";
import { useInterval } from "@/hooks/useInterval";
import { useRecordingKeepAwake } from "@/hooks/useRecordingKeepAwake";
import { checkBrowserRecorderSupport } from "@/components/lookout/engineSupport";
import {
  desktopDownloadFor,
  detectPlatform,
  hasUsedDesktopApp,
  LOOKOUT_SITE,
  rememberDesktopAppUsed,
  supportsDesktopApp,
  type ClientPlatform,
} from "@/components/lookout/desktopDownload";
import { storeSession } from "@/components/lookout/sessions";
import { holdRecordingLock, pauseSessionOnExit } from "@/components/lookout/recordingPresence";
import {
  dismissPausedNotice,
  finishPausedDraft,
  formatTrackedTime,
  getDismissedPausedNotices,
  type PausedDraft,
} from "@/components/lookout/pausedDrafts";
import { usePausedDrafts } from "@/context/ReadyDraftsContext";
import RootLayout from "@/components/layout/RootLayout";
import { EditorModal } from "@/components/lookout/EditorModal";
import { Modal, ModalHeader, ModalContent } from "@/components/layout/Modal";
import { LoadingModal } from "@/components/layout/LoadingModal";
import { ErrorModal } from "@/components/layout/ErrorModal";
import { CopyField } from "@/components/ui/CopyField";
import { Button, buttonClasses } from "@/components/ui/Button";
import { PauseGlyph, RecordGlyph, StopGlyph } from "@/components/ui/MediaGlyphs";

/** The deep link that hands a recording session to the Lookout desktop app. */
function desktopSessionLink(token: string): string {
  return `lookout://session?token=${token}`;
}

import { Morph } from "@/components/ui/Morph";

interface LookoutSessionConfig {
  draftId: string;
  lookoutToken: string;
  lookoutApiBaseUrl: string;
  lookoutSessionId: string;
}

function RecordingModeOption({ icon, title, description, selected, onClick, recommended, note, dimmed, unavailable }: {
  icon: IconGlyph;
  title: string;
  description: string;
  selected: boolean;
  onClick: () => void;
  recommended?: boolean;
  /** Small muted text under the description. */
  note?: string;
  dimmed?: boolean;
  /** Greyed out for good. Still clickable, so the click can explain why. */
  unavailable?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      aria-disabled={unavailable || undefined}
      className={clsx(
        "relative flex flex-1 items-center w-full rounded-xl border text-left",
        "flex-row gap-3.5 p-3.5 sm:flex-col sm:gap-4 sm:px-5 sm:pt-8 sm:pb-6 sm:text-center",
        recommended && "pr-28 sm:pr-5",
        "transition-[background-color,border-color,box-shadow,opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1",
        unavailable ? "border-line bg-surface opacity-40 grayscale cursor-not-allowed"
          : selected ? "border-accent bg-accent/10 shadow-[inset_0_0_0_1px_var(--ui-accent)] cursor-pointer active:scale-[0.98]"
          : "border-line bg-surface hover:bg-surface-hover hover:border-line-strong cursor-pointer active:scale-[0.98]",
        dimmed && !selected && !unavailable && "opacity-50"
      )}
    >
      {recommended && (
        <span className="absolute top-1/2 -translate-y-1/2 right-3.5 sm:top-2.5 sm:translate-y-0 sm:right-2.5 bg-accent text-white text-[10px] font-semibold px-2 py-0.5 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.1)]">
          Recommended
        </span>
      )}
      <div className={clsx(
        "flex shrink-0 items-center justify-center size-11 sm:size-14 rounded-xl transition-colors",
        selected && !unavailable ? "bg-accent text-white" : "bg-tint/10 text-muted"
      )}>
        <Icon glyph={icon} size={34} className="shrink-0" />
      </div>
      <div className="flex flex-col min-w-0 gap-0.5 sm:items-center">
        <span className="font-semibold text-[15px]">{title}</span>
        <span className="text-xs text-muted">{description}</span>
        {note && (
          <span className="text-[11px] text-faint">{note}</span>
        )}
      </div>
    </button>
  );
}

const CAPTURE_INTERVAL_S = 60;

/**
 * Lookout's recorder status card: the state on the left (a pulsing red dot while recording, a pause glyph while
 * paused) beside the timer, and how long until the next screenshot on the right. It flashes the accent each time
 * a screenshot is due, so the capture cadence is visible without reading the countdown.
 */
function RecorderStatus({ formattedTime, isRecording, isPaused, displaySeconds }: {
  formattedTime: string;
  isRecording: boolean;
  isPaused: boolean;
  displaySeconds: number;
}) {
  const [pulsing, setPulsing] = useState(false);
  const prevCycle = useRef(Math.floor(displaySeconds / CAPTURE_INTERVAL_S));

  const currentCycle = Math.floor(displaySeconds / CAPTURE_INTERVAL_S);
  useEffect(() => {
    if (currentCycle > prevCycle.current) {
      setPulsing(true);
    }
    prevCycle.current = currentCycle;
  }, [currentCycle]);

  const elapsedInCycle = displaySeconds % CAPTURE_INTERVAL_S;
  const cycleProgress = elapsedInCycle / CAPTURE_INTERVAL_S;

  return (
    <div
      className={clsx(
        "flex shrink-0 items-center justify-between gap-4 px-4 py-2.5 sm:px-5 sm:py-3 rounded-xl border border-line bg-surface",
        pulsing && "animate-capture-pulse"
      )}
      onAnimationEnd={() => setPulsing(false)}
    >
      <div className="flex items-center gap-3 min-w-0">
        {isRecording ? (
          <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-red animate-pulse" />
        ) : isPaused ? (
          <PauseGlyph size={16} className="shrink-0 text-faint" />
        ) : (
          <span aria-hidden className="size-2.5 shrink-0 rounded-full bg-faint" />
        )}

        <span className="text-[26px] sm:text-[32px] leading-none font-bold tabular-nums" role="timer" aria-label="Time recorded">
          <Morph>{formattedTime}</Morph>
        </span>

        {isPaused && (
          <span className="bg-yellow text-black text-[10px] font-semibold px-2 py-0.5 rounded-full">Paused</span>
        )}
      </div>

      {isRecording && (
        <div className="hidden sm:flex flex-col items-end gap-1.5 w-36 shrink-0">
          <span className="text-[13px] text-muted tabular-nums">
            Next capture in {CAPTURE_INTERVAL_S - elapsedInCycle}s
          </span>
          <div className="w-full h-1 rounded-full bg-tint/10 overflow-hidden">
            <div
              className="h-full bg-accent rounded-full transition-[width] duration-1000 ease-linear"
              style={{ width: `${cycleProgress * 100}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** The framed preview between the status card and the controls, with Lookout's caption in its corner. */
function RecorderPreview({ caption, aspect, children }: PropsWithChildren<{
  caption?: string;

  /** Width over height of what's shown. The frame keeps this shape while growing to fill the space it's given. */
  aspect: number;
}>) {
  return (
    <div className="recorder-preview flex flex-1 min-h-0 w-full items-center justify-center" style={{ containerType: "size" }}>
      <div
        className="relative flex items-center justify-center rounded-xl overflow-hidden border border-line bg-sunken"
        style={{ aspectRatio: aspect, width: `min(100cqw, 100cqh * ${aspect})` }}
      >
        {children}

        {caption && (
          <span className="absolute bottom-2 right-2 bg-black/70 text-white text-[11px] font-medium px-2 py-0.5 rounded-md">
            {caption}
          </span>
        )}
      </div>
    </div>
  );
}

function CameraPickerPreview({ deviceId }: { deviceId: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId } },
        });
      }
      catch (err) {
        // Android often refuses to reopen a camera that was just released (NotReadableError). The
        // preview is only a convenience, so say so in its place rather than leaving an unhandled rejection.
        if (!cancelled) setError(describeCameraError(err));
        return;
      }
      if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        video.play().catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
      const video = videoRef.current;
      if (video) { video.pause(); video.srcObject = null; }
    };
  }, [deviceId]);

  if (error)
    return <p className="w-full aspect-video rounded-xl bg-sunken border border-line flex items-center justify-center p-4 text-center text-sm text-muted">{error}</p>;

  return (
    <video
      ref={videoRef}
      playsInline
      muted
      className="w-full aspect-video rounded-xl object-cover bg-sunken border border-line"
      style={{ transform: "scaleX(-1)" }}
    />
  );
}

function cameraFacingIcon(label: string): IconGlyph | null {
  const l = label.toLowerCase();
  if (l.includes("front") || l.includes("user") || l.includes("facetime") || l.includes("selfie"))
    return "person";
  if (l.includes("back") || l.includes("rear") || l.includes("environment"))
    return "photo";
  return null;
}

function CameraPickerModal({ onSelect, onClose }: {
  onSelect: (deviceId: string) => void;
  onClose: () => void;
}) {
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }

        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(d => d.kind === "videoinput");
        stream.getTracks().forEach(t => t.stop());

        if (videoDevices.length === 0) {
          setError("No cameras found.");
        } else if (videoDevices.length === 1) {
          onSelect(videoDevices[0].deviceId);
          return;
        } else {
          setCameras(videoDevices);
          setSelectedId(videoDevices[0].deviceId);
        }
      } catch {
        setError("Could not access camera. Check your browser permissions.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [onSelect]);

  if (loading) {
    return (
      <RootLayout showHeader={false}>
        <LoadingModal isOpen title="Camera" message="Requesting camera access..." />
      </RootLayout>
    );
  }

  if (error) {
    return (
      <RootLayout showHeader={false}>
        <ErrorModal isOpen message={error} setIsOpen={() => {}} onClose={onClose} />
      </RootLayout>
    );
  }

  return (
    <RootLayout showHeader={false}>
      <Modal isOpen>
        <ModalHeader
          icon="camera"
          showCloseButton
          onClose={onClose}
          title="Select camera"
          description="Choose which camera to use for recording"
          shortDescription="Choose a camera"
        />
        <ModalContent>
          <div className="flex flex-col gap-3">
            {cameras.map((device, i) => {
              const facingIcon = cameraFacingIcon(device.label);
              return (
                <button
                  key={device.deviceId}
                  type="button"
                  role="radio"
                  aria-checked={selectedId === device.deviceId}
                  onClick={() => setSelectedId(device.deviceId)}
                  className={clsx(
                    "flex items-center gap-3 p-3 w-full cursor-pointer rounded-xl border text-left transition-[background-color,border-color,box-shadow]",
                    selectedId === device.deviceId
                      ? "border-accent bg-accent/10 shadow-[inset_0_0_0_1px_var(--ui-accent)]"
                      : "border-line bg-surface hover:bg-surface-hover hover:border-line-strong"
                  )}
                >
                  <div className={clsx(
                    "flex shrink-0 items-center justify-center size-9 rounded-lg",
                    selectedId === device.deviceId ? "bg-accent text-white" : "bg-tint/10 text-muted"
                  )}>
                    <Icon glyph={facingIcon ?? "camera"} size={22} />
                  </div>
                  <span className="text-[13px] font-semibold truncate">{device.label || `Camera ${i + 1}`}</span>
                </button>
              );
            })}

            {selectedId && <CameraPickerPreview deviceId={selectedId} />}

            <Button kind="primary" className="w-full mt-1" disabled={!selectedId} onClick={() => selectedId && onSelect(selectedId)}>
              Continue
            </Button>
          </div>
        </ModalContent>
      </Modal>
    </RootLayout>
  );
}

/**
 * Request the screen-share stream *now*, from within a user gesture, and make
 * the Lookout SDK reuse it.
 *
 * WebKit/Safari rejects getDisplayMedia unless the call itself originates
 * directly from a user gesture — it does not honour the transient-activation
 * window Chrome allows. But the SDK calls getDisplayMedia from a mount effect,
 * which only runs after we've created a session over the network — long past
 * the gesture. So instead of blocking on session creation, we fire
 * getDisplayMedia here on the click (kicking off the OS picker immediately,
 * while the session request flies in parallel) and briefly shim
 * navigator.mediaDevices.getDisplayMedia so the SDK's later call resolves to
 * the stream we already requested. The shim is one-shot and self-restoring.
 *
 * Returns a cleanup() that restores the original getDisplayMedia and stops the
 * stream — call it if recording never actually starts (e.g. session creation
 * failed) so we don't leak a live screen-share or a dangling override.
 */
function primeScreenShare(): () => void {
  const md = navigator.mediaDevices;
  const real = md.getDisplayMedia.bind(md);

  // Plain { video: true } so the call never rejects with a TypeError on older
  // Safari (which chokes on nested frameRate constraints). The SDK downscales
  // captured frames itself, so we don't lose any output fidelity here.
  const streamPromise = real({ video: true, audio: false });
  // The SDK may never consume this (cancelled flow) — swallow so a rejected
  // picker doesn't surface as an unhandled promise rejection.
  streamPromise.catch(() => {});

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    if (md.getDisplayMedia === shim) md.getDisplayMedia = real;
  };
  const shim: MediaDevices["getDisplayMedia"] = () => {
    restore();
    return streamPromise;
  };
  md.getDisplayMedia = shim;

  return () => {
    restore();
    streamPromise.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
  };
}

export default function LookoutRecorder() {
  const auth = useAuth(true);

  const router = useRouter();
  const [config, setConfig] = useState<LookoutSessionConfig | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [selectedMode, setSelectedMode] = useState<RecordingMode>("desktop");
  const [captureMode, setCaptureMode] = useState<CaptureMode | null>(null);
  const [cameraDeviceId, setCameraDeviceId] = useState<string | null>(null);
  // The engine's live preview frames are only 854x480, which looks soft blown up to fill the
  // screen. Every upload tick also hands us the full-resolution frame, so that's what we show.
  const [fullCaptureUrl, setFullCaptureUrl] = useState<string | null>(null);
  const [pickingCamera, setPickingCamera] = useState(false);
  const [desktopLaunched, setDesktopLaunched] = useState(false);
  // When the deep link last fired, and whether the session has since started recording - the only sign we get that
  // the desktop app is installed and picked it up.
  const [desktopLaunchedAt, setDesktopLaunchedAt] = useState(0);
  const [desktopStarted, setDesktopStarted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [platform, setPlatform] = useState<ClientPlatform>("unknown");
  const [knownDesktopUser, setKnownDesktopUser] = useState(false);
  // On a computer, two of the three `browser-hidden` A/B test groups only get Browser through a small link.
  const [browserHiddenVariant, setBrowserHiddenVariant] = useState<BrowserHiddenVariant | null>(null);
  const [browserHiddenSettled, setBrowserHiddenSettled] = useState(false);
  const [browserRevealed, setBrowserRevealed] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [phase, setPhase] = useState<"checking" | "ready">("checking");
  const hackatimeStatus = useHackatimeLinkStatus();
  // Set when a previous Browser (screen) capture failed. Drives the warning blurb,
  // the dimmed Browser option, and the "are you sure?" confirmation on the selector.
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [confirmingBrowser, setConfirmingBrowser] = useState(false);
  // Set when this browser can't load Lookout's WebAssembly recorder, which both Browser and Camera
  // modes run on. Checked up front so nobody finds out after they've already shared their screen.
  const [engineError, setEngineError] = useState<string | null>(null);
  // Users banned on Hackatime have to record with the desktop app.
  const screenModeBlocked = hackatimeStatus === "restricted";
  const [showBrowserWarning, setShowBrowserWarning] = useState(false);
  const [showScreenBlockedNotice, setShowScreenBlockedNotice] = useState(false);
  const [showDesktopUnavailableNotice, setShowDesktopUnavailableNotice] = useState(false);
  // Browser (screen) mode can be put under maintenance by the server.
  const [browserRecordingAvailable, setBrowserRecordingAvailable] = useState(true);
  const [showMaintenanceNotice, setShowMaintenanceNotice] = useState(false);
  const initialized = useRef(false);
  const pausedDrafts = usePausedDrafts();
  // The paused draft the next Start continues, picked from the notice below or the home page's shelf (`?draft=`).
  const [resumingDraft, setResumingDraft] = useState<PausedDraft | null>(null);
  const resumedFromQuery = useRef(false);
  const [dismissedNotices, setDismissedNotices] = useState<string[]>([]);
  const [finishingPaused, setFinishingPaused] = useState(false);
  const [finishPausedError, setFinishPausedError] = useState<string | null>(null);
  // Cleanup for an in-gesture screen-share primed by primeScreenShare(): stops
  // the stream and restores getDisplayMedia if the SDK never consumed it.
  const primeCleanupRef = useRef<(() => void) | null>(null);

  const releasePendingStream = useCallback(() => {
    primeCleanupRef.current?.();
    primeCleanupRef.current = null;
  }, []);

  // Each new capture replaces the last, so free the old frame's memory as soon as it's off screen.
  useEffect(() => {
    if (!fullCaptureUrl)
      return;

    return () => URL.revokeObjectURL(fullCaptureUrl);
  }, [fullCaptureUrl]);

  useEffect(() => {
    if (initialized.current) return;
    if (!router.isReady) return;
    if (auth.isLoading || !auth.currentUser) return;
    initialized.current = true;
    setPhase("ready");
  }, [router.isReady, auth.isLoading, auth.currentUser]);

  useEffect(() => {
    setDismissedNotices(getDismissedPausedNotices());
  }, []);

  useEffect(() => {
    if (resumedFromQuery.current || !router.isReady || !pausedDrafts)
      return;

    resumedFromQuery.current = true;
    const draft = pausedDrafts.find(d => d.id === router.query.draft);
    if (draft)
      resumeDraft(draft);
  }, [router.isReady, router.query.draft, pausedDrafts]);

  function resumeDraft(draft: PausedDraft) {
    setConfig({
      draftId: draft.id,
      lookoutToken: draft.lookoutToken,
      lookoutApiBaseUrl: draft.lookoutApiBaseUrl,
      lookoutSessionId: draft.lookoutSessionId,
    });
    storeSession({
      draftId: draft.id,
      lookoutToken: draft.lookoutToken,
      lookoutApiBaseUrl: draft.lookoutApiBaseUrl,
      lookoutSessionId: draft.lookoutSessionId,
      createdAt: Date.now(),
    });
    setResumingDraft(draft);

    if (draft.recordedOnDesktop)
      setSelectedMode("desktop");
  }

  function startNewInstead() {
    setConfig(null);
    setResumingDraft(null);
    if (router.query.draft)
      router.replace("/timelapse/create", undefined, { shallow: true });
  }

  async function finishPaused(draft: PausedDraft) {
    setFinishingPaused(true);
    setFinishPausedError(null);
    try {
      await finishPausedDraft(draft, router);
    }
    catch (err) {
      setFinishPausedError(err instanceof Error ? err.message : "Couldn't finish the recording.");
      setFinishingPaused(false);
    }
  }

  function dismissNotice(draftId: string) {
    dismissPausedNotice(draftId);
    setDismissedNotices([...dismissedNotices, draftId]);
  }

  const pausedNotice = pausedDrafts?.find(d => !dismissedNotices.includes(d.id)) ?? null;

  useEffect(() => {
    if (phase !== "ready" || !auth.currentUser)
      return;

    let cancelled = false;
    api.timelapse.getRecordingAvailability({})
      .then(res => {
        if (!cancelled && res.ok)
          setBrowserRecordingAvailable(res.data.browser);
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [phase, auth.currentUser]);

  useEffect(() => {
    let cancelled = false;
    checkBrowserRecorderSupport().then((reason) => {
      if (!cancelled) setEngineError(reason);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setPlatform(detectPlatform());
    setKnownDesktopUser(hasUsedDesktopApp());
  }, []);

  // The picker waits for the variant so the Browser tile never disappears under the user, but never for more than this.
  useEffect(() => {
    if (phase !== "ready" || !auth.currentUser)
      return;

    const current = detectPlatform();
    if (!supportsDesktopApp(current)) {
      setBrowserHiddenSettled(true);
      return;
    }

    let cancelled = false;
    const timeout = setTimeout(() => setBrowserHiddenSettled(true), 1500);
    api.flags.expose({ ...flagSubject(), key: "browser-hidden" })
      .then(res => {
        if (!cancelled && res.ok)
          setBrowserHiddenVariant(BrowserHiddenVariantSchema.safeParse(res.data.value).data ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled)
          setBrowserHiddenSettled(true);
      });

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [phase, auth.currentUser]);

  useInterval(() => {
    if (!desktopLaunched || !config || desktopStarted)
      return;

    setNow(Date.now());
    api.timelapse.pollLookoutStatus({ draftId: config.draftId })
      .then(res => {
        if (!res.ok || res.data.lookoutStatus === "pending")
          return;

        setDesktopStarted(true);
        setKnownDesktopUser(true);
        rememberDesktopAppUsed();
      })
      .catch(() => {});
  }, desktopLaunched && !desktopStarted ? 3000 : null);

  function revealBrowserOption() {
    setBrowserRevealed(true);
    setSelectedMode("screen");
    setConfirmingBrowser(false);
    setShowScreenBlockedNotice(false);
  }

  function launchDesktop(cfg: LookoutSessionConfig) {
    window.location.href = desktopSessionLink(cfg.lookoutToken);
    setDesktopStarted(false);
    setDesktopLaunchedAt(Date.now());
    setNow(Date.now());
    setDesktopLaunched(true);
  }

  async function createSessionAndStart(mode: RecordingMode, onReady: (cfg: LookoutSessionConfig) => void) {
    setIsCreating(true);
    try {
      const res = await api.timelapse.createRecordingSession({ mode });
      if (!res.ok && res.error === "UNAVAILABLE") {
        releasePendingStream();
        setBrowserRecordingAvailable(false);
        setSelectedMode("desktop");
        setShowMaintenanceNotice(true);
        return;
      }
      if (!res.ok) {
        setInitError(res.message);
        releasePendingStream();
        return;
      }
      if (!res.data.draftId) {
        setInitError("Server returned no draft ID. Please restart the server.");
        releasePendingStream();
        return;
      }
      const cfg: LookoutSessionConfig = {
        draftId: res.data.draftId,
        lookoutToken: res.data.lookoutToken,
        lookoutApiBaseUrl: res.data.lookoutApiBaseUrl,
        lookoutSessionId: res.data.lookoutSessionId,
      };
      setConfig(cfg);
      storeSession({
        draftId: cfg.draftId,
        lookoutToken: cfg.lookoutToken,
        lookoutApiBaseUrl: cfg.lookoutApiBaseUrl,
        lookoutSessionId: cfg.lookoutSessionId,
        createdAt: Date.now(),
      });
      onReady(cfg);
    } catch (err) {
      setInitError(err instanceof Error ? err.message : "Failed to create recording session");
      releasePendingStream();
    } finally {
      setIsCreating(false);
    }
  }

  useEffect(() => {
    if (screenModeBlocked && selectedMode === "screen")
      setSelectedMode("desktop");
  }, [screenModeBlocked, selectedMode]);

  // Chromebooks and phones can't run the desktop app, so start them on what they can use. Phones can't share their
  // screen from a browser either. A paused desktop recording still resumes in the app, wherever it was started from.
  const desktopUnavailable = platform === "chromeos" || platform === "mobile";
  useEffect(() => {
    if (!desktopUnavailable || selectedMode !== "desktop" || resumingDraft?.recordedOnDesktop)
      return;

    setSelectedMode(platform === "mobile" || screenModeBlocked ? "camera" : "screen");
  }, [desktopUnavailable, platform, selectedMode, resumingDraft, screenModeBlocked]);

  function handleStart(options?: { warningAccepted?: boolean }) {
    if (selectedMode === "screen" && screenModeBlocked) {
      setShowScreenBlockedNotice(true);
      return;
    }

    if (selectedMode === "screen" && !browserRecordingAvailable) {
      setShowMaintenanceNotice(true);
      return;
    }

    // If Browser failed last time (or the in-browser recorder couldn't load), make the user actively
    // confirm before trying it anyway.
    const browserRecordingDoubtful = (selectedMode === "screen" && !!browserError)
      || (selectedMode !== "desktop" && !!engineError);
    if (browserRecordingDoubtful && !confirmingBrowser) {
      setConfirmingBrowser(true);
      return;
    }
    setConfirmingBrowser(false);

    // Skipped when the user was already warned above, so nobody gets asked twice.
    if (selectedMode === "screen" && !desktopUnavailable && !browserRecordingDoubtful && !options?.warningAccepted) {
      setShowBrowserWarning(true);
      return;
    }

    // For Browser (screen) mode, request the screen-share *synchronously* here
    // in the click — Safari requires getDisplayMedia to fire from the gesture
    // itself. primeScreenShare pops the OS picker now and hands the stream to
    // the SDK when it asks; meanwhile session creation runs in the background.
    if (selectedMode === "screen") {
      try {
        primeCleanupRef.current = primeScreenShare();
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        setBrowserError(e.message || "Failed to start screen sharing.");
        setSelectedMode("desktop");
        return;
      }
    }

    if (config) {
      startWithConfig(config);
      return;
    }

    createSessionAndStart(selectedMode, startWithConfig);
  }

  function startWithConfig(cfg: LookoutSessionConfig) {
    if (selectedMode === "desktop") {
      launchDesktop(cfg);
      return;
    }

    if (selectedMode === "camera") {
      setPickingCamera(true);
      return;
    }

    setCaptureMode(selectedMode);
  }

  function handleCameraSelected(deviceId: string) {
    setCameraDeviceId(deviceId);
    setPickingCamera(false);
    if (config) {
      setCaptureMode("camera");
    } else {
      createSessionAndStart("camera", () => setCaptureMode("camera"));
    }
  }

  // A paused Browser recording has to be resumable in the Browser, whatever the test says.
  const showBrowserOption = browserHiddenVariant === null
    || browserHiddenVariant === "none"
    || browserRevealed
    || selectedMode === "screen"
    || (resumingDraft !== null && !resumingDraft.recordedOnDesktop);

  if (phase === "checking" || (phase === "ready" && !browserHiddenSettled)) {
    return (
      <RootLayout showHeader={false}>
        <div className="flex items-center justify-center w-full h-app" role="status" aria-label="Loading">
          <div aria-hidden className="size-7 rounded-full border-[3px] border-tint/15 border-t-accent animate-spin" />
        </div>
      </RootLayout>
    );
  }

  if (initError) {
    return (
      <RootLayout showHeader={false}>
        <ErrorModal isOpen message={initError} setIsOpen={() => {}} onClose={() => window.location.href = "/"} />
      </RootLayout>
    );
  }

  if (desktopLaunched && config) {
    const sessionLink = desktopSessionLink(config.lookoutToken);
    const download = desktopDownloadFor(platform);
    // Someone who has never had a recording reach the app from here probably doesn't have it, and neither does anyone
    // still waiting a while after the link fired. Either way, installing is the way forward, so it leads.
    const probablyNotInstalled = !desktopStarted && (!knownDesktopUser || now - desktopLaunchedAt > 15_000);

    return (
      <RootLayout showHeader={false}>
        <div className="min-h-app flex items-center justify-center px-4 py-12">
          <div className="flex flex-col items-center text-center gap-6 w-full max-w-md p-8 rounded-[14px] border border-line bg-surface">
            <img src="/images/lookout-icon.png" alt="Lookout" className="w-16 h-16 rounded-xl" />
            <div className="flex flex-col gap-1.5">
              <h1 className="text-xl font-bold">
                {desktopStarted ? "Recording in Lookout" : probablyNotInstalled ? "Get Lookout" : "Opening Lookout"}
              </h1>
              <p className="text-sm text-muted leading-relaxed">
                {desktopStarted
                  ? "We'll bring you back here to publish once you stop recording."
                  : probablyNotInstalled
                    ? "Install the Lookout app, open it, then come back and press Open Lookout."
                    : "Press Start in the Lookout app. We'll bring you back here to publish once you're done."}
              </p>
            </div>
            {!desktopStarted && (
              <div className="flex flex-col gap-3 w-full">
                {probablyNotInstalled && (
                  <div className="flex flex-col gap-2 w-full">
                    <a
                      href={download.url}
                      target={download.url === LOOKOUT_SITE ? "_blank" : undefined}
                      rel="noopener noreferrer"
                      className={clsx(buttonClasses({ kind: "primary" }), "w-full")}
                    >
                      <Icon glyph="download" size={20} />
                      {download.label}
                    </a>
                    {download.alternative && (
                      <span className="text-xs text-muted">
                        <a href={download.alternative.url} className="underline hover:text-fg">{download.alternative.label}</a>
                        {" · "}
                        <a href={LOOKOUT_SITE} target="_blank" rel="noopener noreferrer" className="underline hover:text-fg">Other downloads</a>
                      </span>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-3 w-full">
                  <button
                    onClick={() => setDesktopLaunched(false)}
                    title="Go back"
                    aria-label="Go back"
                    className={buttonClasses({ kind: "regular", iconOnly: true })}
                  >
                    <Icon glyph="back" size={24} />
                  </button>
                  <a
                    href={sessionLink}
                    onClick={() => {
                      setDesktopLaunchedAt(Date.now());
                      setNow(Date.now());
                    }}
                    className={clsx(buttonClasses({ kind: probablyNotInstalled ? "regular" : "primary" }), "flex-1")}
                  >
                    Open Lookout{probablyNotInstalled ? "" : " again"}
                  </a>
                </div>
              </div>
            )}

            {/*
              The deep link, in the flesh. Lookout has a "paste a lookout:// link" box precisely for when the
              handoff doesn't fire on its own (a browser that swallows unknown schemes, a fresh install that
              hasn't registered one yet), and this is the only place the link exists to be copied from.
            */}
            {!desktopStarted && <div className="flex flex-col gap-2 w-full pt-4 border-t border-line">
              <p className="text-xs text-muted">
                Still nothing? Copy this link and paste it into Lookout.
              </p>
              <CopyField value={sessionLink} label="Recording session link" />
            </div>}
          </div>
        </div>
      </RootLayout>
    );
  }

  if (pickingCamera) {
    return (
      <CameraPickerModal
        onSelect={handleCameraSelected}
        onClose={() => setPickingCamera(false)}
      />
    );
  }

  if (captureMode && config) {
    return (
      <LookoutProvider
        token={config.lookoutToken}
        apiBaseUrl={config.lookoutApiBaseUrl}
        appName="Lapse"
        callbacks={{ onCapture: (capture) => setFullCaptureUrl(URL.createObjectURL(capture.blob)) }}
        capture={captureMode === "camera"
          ? { mode: "camera", camera: cameraDeviceId ? { deviceId: cameraDeviceId } : undefined }
          : undefined
        }
      >
        <LapseRecorder
          draftId={config.draftId}
          lookoutToken={config.lookoutToken}
          apiBaseUrl={config.lookoutApiBaseUrl}
          fullCaptureUrl={fullCaptureUrl}
          onShareFailed={() => { releasePendingStream(); setCaptureMode(null); setCameraDeviceId(null); setFullCaptureUrl(null); }}
          onBrowserError={(message) => {
            // Browser capture failed — return to the selector (the "picker") and remember why,
            // so we can warn the user and steer them toward Desktop. Pre-select Desktop so the
            // Browser tile reads as dimmed/de-emphasized (we don't launch anything).
            releasePendingStream();
            setCaptureMode(null);
            setCameraDeviceId(null);
            setFullCaptureUrl(null);
            setBrowserError(message);
            setSelectedMode("desktop");
          }}
        />
      </LookoutProvider>
    );
  }

  return (
    <RootLayout showHeader={false}>
      <Modal isOpen size="LARGE">
        <ModalHeader
          icon="clock-fill"
          showCloseButton={true}
          onClose={() => router.back()}
          title="Create timelapse"
          description="How would you like to record?"
          shortDescription="Choose a recording mode"
        />
        <ModalContent>
          <div className="flex flex-col gap-5">
            {resumingDraft ? (
              <div className="flex items-center gap-3 text-sm bg-surface border border-line rounded-xl p-3">
                <span className="flex shrink-0 items-center justify-center size-8 rounded-lg bg-yellow/15 text-yellow"><PauseGlyph size={16} /></span>
                <span className="flex-1 leading-relaxed">
                  Resuming your paused <b>{formatTrackedTime(resumingDraft.trackedSeconds)}</b> recording.
                </span>
                <Button kind="ghost" size="sm" className="shrink-0 text-muted!" onClick={startNewInstead}>
                  Start a new one
                </Button>
              </div>
            ) : pausedNotice && (
              <div className="flex flex-col gap-3 text-sm bg-surface border border-line rounded-xl p-3">
                <div className="flex items-center gap-3">
                  <span className="flex shrink-0 items-center justify-center size-8 rounded-lg bg-yellow/15 text-yellow"><PauseGlyph size={16} /></span>
                  <span className="flex-1 leading-relaxed">
                    You have a paused <b>{formatTrackedTime(pausedNotice.trackedSeconds)}</b> recording.
                  </span>
                  <button
                    onClick={() => dismissNotice(pausedNotice.id)}
                    title="Dismiss"
                    aria-label="Dismiss"
                    className="shrink-0 flex items-center justify-center size-7 rounded-lg text-muted hover:text-fg hover:bg-tint/10 transition-colors cursor-pointer"
                  >
                    <Icon glyph="view-close" size={20} />
                  </button>
                </div>

                <div className="flex gap-2">
                  <Button kind="primary" size="md" className="flex-1" disabled={finishingPaused} onClick={() => finishPaused(pausedNotice)}>
                    {finishingPaused ? "Finishing..." : "Finish & publish"}
                  </Button>
                  <Button kind="regular" size="md" className="flex-1" disabled={finishingPaused} onClick={() => resumeDraft(pausedNotice)}>
                    Resume
                  </Button>
                </div>

                {finishPausedError && <span role="alert" className="text-red text-xs">{finishPausedError}</span>}
              </div>
            )}

            {engineError && !browserError && (
              <div className="flex items-start gap-3 text-sm bg-red/10 border border-red/60 text-red rounded-xl p-3">
                <Icon glyph="important" size={20} className="shrink-0 mt-0.5" />
                <div className="flex flex-col gap-1 leading-relaxed">
                  <span>
                    Hey! Your browser can&apos;t run Lookout&apos;s in-browser recorder, so Browser and Camera recording probably won&apos;t work here.{desktopUnavailable ? "" : " We recommend using Desktop instead."}
                  </span>
                  <span className="text-muted text-xs">Reason: {engineError}</span>
                </div>
              </div>
            )}

            {browserError && (
              <div className="flex items-start gap-3 text-sm bg-red/10 border border-red/60 text-red rounded-xl p-3">
                <Icon glyph="important" size={20} className="shrink-0 mt-0.5" />
                <div className="flex flex-col gap-1 leading-relaxed">
                  <span>
                    Hey! Your browser didn&apos;t properly capture your screen, so recording couldn&apos;t start.{desktopUnavailable ? "" : " We recommend using Desktop instead."}
                  </span>
                  <span className="text-muted text-xs">Reason: {browserError}</span>
                </div>
              </div>
            )}

            {!showBrowserOption && !screenModeBlocked && browserHiddenVariant === "link-above" && (
              <button onClick={revealBrowserOption} className="self-end -mb-3 text-xs text-muted underline decoration-line-strong underline-offset-2 hover:text-fg transition-colors cursor-pointer">
                Record in browser (less stable)
              </button>
            )}

            <div role="radiogroup" aria-label="Recording mode" className="flex flex-col sm:flex-row gap-2.5 sm:gap-3 w-full">
              <RecordingModeOption
                icon="laptop"
                title="Desktop"
                description="Open in Lookout app"
                selected={selectedMode === "desktop"}
                unavailable={desktopUnavailable}
                onClick={() => {
                  if (desktopUnavailable) {
                    setShowDesktopUnavailableNotice(true);
                    return;
                  }
                  setSelectedMode("desktop");
                  setConfirmingBrowser(false);
                  setShowScreenBlockedNotice(false);
                }}
                recommended={!desktopUnavailable}
              />
              {showBrowserOption && <RecordingModeOption
                icon="web"
                title="Browser"
                description="Share your screen"
                selected={selectedMode === "screen"}
                dimmed={!!browserError || !!engineError}
                unavailable={screenModeBlocked}
                onClick={() => {
                  if (screenModeBlocked) {
                    setShowScreenBlockedNotice(true);
                    return;
                  }
                  setSelectedMode("screen");
                  setConfirmingBrowser(false);
                  setShowDesktopUnavailableNotice(false);
                }}
                note={desktopUnavailable ? undefined : "Less stable"}
              />}
              <RecordingModeOption
                icon="camera"
                title="Camera"
                description="Use your webcam"
                selected={selectedMode === "camera"}
                dimmed={!!engineError}
                onClick={() => { setSelectedMode("camera"); setConfirmingBrowser(false); setShowScreenBlockedNotice(false); setShowDesktopUnavailableNotice(false); }}
              />
            </div>

            {showDesktopUnavailableNotice && (
              <div role="alert" className="flex items-start gap-3 text-sm bg-surface border border-line rounded-xl p-3">
                <Icon glyph="info" size={20} className="shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  The Lookout desktop app isn&apos;t available on {platform === "chromeos" ? "Chromebooks" : "phones and tablets"}.
                </span>
              </div>
            )}

            {showScreenBlockedNotice && (
              <div role="alert" className="flex items-start gap-3 text-sm bg-red/10 border border-red/60 text-red rounded-xl p-3">
                <Icon glyph="private" size={20} className="shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  Your account type does not allow you to use this recording mode.
                </span>
              </div>
            )}

            {confirmingBrowser ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-center text-muted">
                  {selectedMode === "screen" && browserError
                    ? "Are you sure? This didn't work last time!"
                    : "Are you sure? Your browser couldn't load the recorder."}
                </p>
                <div className="flex gap-3">
                  {!desktopUnavailable && (
                    <Button kind="primary" className="flex-1" onClick={() => { setSelectedMode("desktop"); setConfirmingBrowser(false); }}>
                      Use Desktop
                    </Button>
                  )}
                  <Button
                    kind={desktopUnavailable ? "primary" : "regular"}
                    className="flex-1"
                    disabled={isCreating}
                    onClick={() => handleStart()}
                  >
                    {isCreating ? "Setting up..." : selectedMode === "camera" ? "Try Camera anyway" : "Try Browser anyway"}
                  </Button>
                </div>
              </div>
            ) : (
              <Button kind="primary" className="w-full" disabled={isCreating} onClick={() => handleStart()}>
                {isCreating ? "Setting up..." : selectedMode === "desktop" ? "Open Lookout" : resumingDraft ? "Resume Recording" : "Start Recording"}
              </Button>
            )}

            {!showBrowserOption && !screenModeBlocked && browserHiddenVariant === "link-below" && (
              <button onClick={revealBrowserOption} className="self-center text-xs text-muted underline decoration-line-strong underline-offset-2 hover:text-fg transition-colors cursor-pointer">
                Record in browser (less stable)
              </button>
            )}
          </div>
        </ModalContent>
      </Modal>

      <Modal isOpen={showBrowserWarning} onClose={() => setShowBrowserWarning(false)}>
        <ModalHeader
          icon="important"
          showCloseButton={true}
          onClose={() => setShowBrowserWarning(false)}
          title="Are you sure?"
        />
        <ModalContent>
          <div className="flex flex-col gap-5">
            <p className="text-sm text-muted leading-relaxed">
              Lapse&apos;s browser recorder is legacy and might be unstable. We recommend the Lookout desktop app instead.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <Button
                kind="primary"
                className="flex-1"
                onClick={() => {
                  setSelectedMode("desktop");
                  setShowBrowserWarning(false);
                }}
              >
                Use Desktop
              </Button>
              <Button
                kind="regular"
                className="flex-1"
                disabled={isCreating}
                onClick={() => {
                  setShowBrowserWarning(false);
                  handleStart({ warningAccepted: true });
                }}
              >
                Continue with Browser
              </Button>
            </div>
          </div>
        </ModalContent>
      </Modal>

      <Modal isOpen={showMaintenanceNotice} onClose={() => setShowMaintenanceNotice(false)}>
        <ModalHeader
          icon="settings"
          showCloseButton={true}
          onClose={() => setShowMaintenanceNotice(false)}
          title="Under maintenance"
          description="Browser recording is currently under maintenance."
          shortDescription="Browser recording unavailable"
        />
        <ModalContent>
          <div className="flex flex-col gap-5">
            <p className="text-sm text-muted leading-relaxed">
              Recording in the browser is temporarily unavailable. Please use the Lookout desktop app to record your timelapse instead.
            </p>
            <Button
              kind="primary"
              className="w-full"
              onClick={() => {
                setSelectedMode("desktop");
                setConfirmingBrowser(false);
                setShowMaintenanceNotice(false);
              }}
            >
              Use Desktop
            </Button>
          </div>
        </ModalContent>
      </Modal>
    </RootLayout>
  );
}

function CameraPreviewVideo({ stream, onAspect }: { stream: MediaStream, onAspect: (aspect: number) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.srcObject = stream;
      video.play().catch(() => {});
    }
    return () => {
      if (video) {
        video.pause();
        video.srcObject = null;
      }
    };
  }, [stream]);

  return (
    <video
      ref={videoRef}
      playsInline
      muted
      onLoadedMetadata={e => e.currentTarget.videoWidth && onAspect(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
      onResize={e => e.currentTarget.videoWidth && onAspect(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
      className="w-full h-full object-cover"
      style={{ transform: "scaleX(-1)" }}
    />
  );
}

/** The latest screen capture, filling a preview frame that has taken on its shape. */
function CapturePreviewImage({ src, onAspect }: { src: string, onAspect: (aspect: number) => void }) {
  return (
    <img
      src={src}
      alt="Latest capture"
      onLoad={e => e.currentTarget.naturalWidth && onAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
      className="block w-full h-full object-cover"
    />
  );
}

// The browser screen picker reports a deliberate user cancellation with this exact
// message (from getDisplayMedia's AbortError, mapped in the Lookout SDK). We treat
// it as "go back to mode selection" rather than a scary error — see the error effect.
const SCREEN_CANCELLED_MESSAGE = "Screen sharing was cancelled.";

// Browsers' own getUserMedia/play() messages are written for developers ("The fetching process for
// the media resource was aborted by the user agent..."), so map the names we can act on.
function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : null;
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Lapse doesn't have permission to use your camera. Allow camera access in your browser's site settings, then try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "We couldn't find a camera. Make sure one is connected, then try again.";
    case "NotReadableError":
      return "Your camera is being used by another app or tab. Close it there, then try again.";
    case "AbortError":
      return "Your browser interrupted the camera before it started. Try again - if it keeps happening, reload the page.";
    default:
      return `${err instanceof Error ? err.message : "Something went wrong."} Check your browser's camera permissions and try again.`;
  }
}

function LapseRecorder({ draftId, lookoutToken, apiBaseUrl, fullCaptureUrl, onShareFailed, onBrowserError }: {
  draftId: string;
  lookoutToken: string;
  apiBaseUrl: string;
  fullCaptureUrl: string | null;
  onShareFailed: () => void;
  onBrowserError: (message: string) => void;
}) {
  const router = useRouter();
  const { state, actions } = useLookout();
  const [error, setError] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  // Once recording stops we offer the cut/edit step before handing off to the publish
  // page. `editorDone` flips when the user saves or dismisses the editor, which is what
  // actually releases them to publish.
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorDone, setEditorDone] = useState(false);
  const screenStarted = useRef(false);
  // Whether a screen share has ever been live in this recorder. Tells "the picker is still open"
  // apart from "the share ended mid-recording", which look identical in `state.isSharing`.
  const [hasShared, setHasShared] = useState(false);
  // The shape of whatever the preview shows, reported by the picture once it loads. 16:9 until then.
  const [previewAspect, setPreviewAspect] = useState(16 / 9);
  const isCamera = state.captureMode === "camera";

  useRecordingKeepAwake(state.isRecording);

  useEffect(() => holdRecordingLock(draftId), [draftId]);

  const sessionLive = state.isRecording || state.status === "paused";

  useEffect(() => {
    if (!sessionLive)
      return;

    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [sessionLive]);

  useEffect(() => {
    if (!state.isRecording)
      return;

    function pauseOnExit(event: PageTransitionEvent) {
      // Kept in the back/forward cache, the page may come back and carry on recording - it shouldn't find its own
      // session paused under it.
      if (event.persisted)
        return;

      pauseSessionOnExit(apiBaseUrl, lookoutToken);
    }

    window.addEventListener("pagehide", pauseOnExit);
    return () => window.removeEventListener("pagehide", pauseOnExit);
  }, [state.isRecording, apiBaseUrl, lookoutToken]);

  if (state.isSharing && !hasShared) setHasShared(true);

  // Camera: auto-start preview (mirrors Fallout's BrowserRecorderUI).
  //
  // `isPreviewing` only flips once the stream is playing, which can be seconds after the call while
  // the permission prompt is up. Without the in-flight guard, a `status` change in that window
  // starts a second preview, which stops the first stream's tracks under its pending `play()` -
  // Firefox rejects that with an AbortError the user sees as "couldn't start your camera".
  const previewStarting = useRef(false);
  useEffect(() => {
    if (!isCamera || state.isPreviewing || state.isSharing || previewStarting.current)
      return;

    previewStarting.current = true;
    actions.startPreview()
      .catch((err: unknown) => setCaptureError(describeCameraError(err)))
      .finally(() => { previewStarting.current = false; });
  }, [isCamera, state.status, state.isPreviewing, state.isSharing]);

  // Screen: auto-start sharing on mount. The screen stream was already
  // requested from the click gesture (see primeScreenShare) and a one-shot
  // getDisplayMedia shim hands it to the SDK here, satisfying Safari's
  // gesture requirement even though this runs from an effect.
  useEffect(() => {
    if (isCamera) return;
    if (screenStarted.current) return;
    screenStarted.current = true;
    actions.startSharing();
  }, [isCamera, actions]);

  // Surface capture errors to the user instead of silently restarting the flow.
  //
  // `state.error` is set by the Lookout SDK both when screen sharing fails to start
  // *after* the user picked a source (e.g. the OS never hands us a stream — common on
  // Linux) and when the initial session load fails. Previously any such error silently
  // bounced the user back to mode selection, which read as "selecting a source restarts
  // the whole flow". Now we show a clear message. The one exception is a deliberate
  // cancellation of the OS screen picker, which should just quietly return to selection.
  useEffect(() => {
    if (!state.error) return;
    if (!isCamera) {
      // Screen capture failed. A deliberate cancel of the OS picker just returns to the
      // selector with no fuss; anything else is a real failure, which we hand back to the
      // selector (the "picker") along with the reason so it can warn and steer to Desktop.
      if (state.error === SCREEN_CANCELLED_MESSAGE) {
        onShareFailed();
      } else {
        onBrowserError(state.error);
      }
      return;
    }
    setCaptureError(state.error);
  }, [isCamera, state.error, onShareFailed, onBrowserError]);

  useEffect(() => {
    document.title = state.status === "paused" ? "⏸️ PAUSED"
      : state.isRecording ? "🔴 REC"
      : "Lapse";
  }, [state.status, state.isRecording]);

  useInterval(() => {
    if (state.isRecording) {
      // Best-effort presence ping: the next tick retries, so a network blip mustn't become an unhandled rejection.
      api.user.emitHeartbeat({}).catch((err) => console.warn("(LookoutRecorder) heartbeat failed", err));
    }
  }, 30 * 1000);

  useEffect(() => {
    const recordingEnded = state.status === "stopped" || state.status === "compiling" || state.status === "complete";
    if (!recordingEnded) return;

    // The user has finished with the editor (saved cuts or dismissed it) — hand off to
    // the existing publish page. Without a token to edit against, skip straight there so
    // the flow never gets stuck.
    if (editorDone || !lookoutToken) {
      router.push(`/timelapse/publish/${draftId}`);
    } else {
      setEditorOpen(true);
    }
  }, [state.status, editorDone, lookoutToken, draftId, router]);

  function handleStartSharing() {
    actions.startSharing().catch((err) =>
      setCaptureError(err instanceof Error ? err.message : "Could not start recording.")
    );
  }

  async function togglePause() {
    if (state.status === "paused") {
      await actions.resume();
    } else {
      await actions.pause();
    }
  }

  async function stopRecording() {
    try {
      // `edit: true` asks the server to hold the session open for editing after stop
      // instead of compiling straight to `complete`. Without it the cut/edit step below
      // gets a `not_ready` session ("isn't available for editing").
      await actions.stop({ edit: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to stop recording");
    }
  }

  // After recording stops, the cut/edit step is offered in a Lapse-styled modal. This
  // must precede the capture-state branches below (once stopped, `state.isSharing` is
  // false, which would otherwise render the empty placeholder). Dismissing or saving
  // sets `editorDone`, which the effect above turns into the publish-page handoff — the
  // editor itself publishes the (possibly cut) session; we just continue Lapse's flow.
  if (editorOpen && lookoutToken) {
    return (
      <RootLayout showHeader={false}>
        <EditorModal
          token={lookoutToken}
          apiBaseUrl={apiBaseUrl}
          onDone={() => { setEditorOpen(false); setEditorDone(true); }}
        />
      </RootLayout>
    );
  }

  // Camera failures show an inline modal; screen failures are handled by the effect above,
  // which sends the user back to the selector with the error recorded.
  if (captureError) {
    return (
      <RootLayout showHeader={false}>
        <ErrorModal
          isOpen
          setIsOpen={() => {}}
          title="Couldn't start your camera"
          message={captureError}
          onClose={onShareFailed}
          buttons={[
            { label: "Try again", onClick: onShareFailed, kind: "primary" },
          ]}
        />
      </RootLayout>
    );
  }

  // The share ended mid-recording - the browser's "Stop sharing" bar, or the OS dropping the capture
  // when the screen locked or the machine slept. The SDK has already paused the session (flushing the
  // partial minute), so nothing is lost; sharing again from this click resumes it.
  const recordingEnded = state.status === "stopped" || state.status === "compiling" || state.status === "complete";
  if (!isCamera && !state.isSharing && !state.error && hasShared && !recordingEnded) {
    return (
      <RootLayout showHeader={false}>
        <Modal isOpen>
          <ModalHeader
            icon="web"
            showCloseButton={false}
            title="Screen sharing stopped"
            description="Your recording is paused, and everything so far is saved."
            shortDescription="Recording paused"
          />
          <ModalContent>
            <div className="flex flex-col gap-5">
              <p className="text-sm text-muted leading-relaxed">
                This can happen when your computer goes to sleep, the screen locks, or sharing is stopped from the browser. Share your screen again to pick up where you left off.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button kind="regular" className="flex-1" onClick={stopRecording}>
                  Stop recording
                </Button>
                <Button kind="primary" className="flex-1" onClick={handleStartSharing}>
                  Share screen &amp; resume
                </Button>
              </div>
            </div>
          </ModalContent>
        </Modal>
      </RootLayout>
    );
  }

  // Screen mode: hide recording UI while the browser's screen picker is open
  if (!isCamera && !state.isSharing && !state.error) {
    return <RootLayout showHeader={false}><div /></RootLayout>;
  }

  // Camera preview phase — show preview and "Start Recording" button
  if (isCamera && state.isPreviewing && !state.isSharing) {
    const formattedTime = formatTrackedTime(state.displaySeconds);
    return (
      <RootLayout showHeader={false}>
        <div className="flex flex-col items-center w-full h-app p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:p-6 gap-3 sm:gap-4 [&>*:not(.recorder-preview)]:w-full [&>*:not(.recorder-preview)]:max-w-3xl">
          <RecorderStatus formattedTime={formattedTime} isRecording={false} isPaused={false} displaySeconds={state.displaySeconds} />

          <RecorderPreview aspect={previewAspect} caption={state.previewStream ? "Preview" : undefined}>
            {state.previewStream ? (
              <CameraPreviewVideo stream={state.previewStream} onAspect={setPreviewAspect} />
            ) : (
              <div aria-hidden className="size-6 rounded-full border-[3px] border-tint/15 border-t-accent animate-spin" />
            )}
          </RecorderPreview>

          <div className="flex shrink-0 gap-3">
            <Button kind="regular" className="flex-1" onClick={onShareFailed}>
              Cancel
            </Button>
            <Button kind="danger" className="flex-1" icon={<RecordGlyph size={16} />} onClick={handleStartSharing}>
              Start recording
            </Button>
          </div>
        </div>
      </RootLayout>
    );
  }

  const formattedTime = formatTrackedTime(state.displaySeconds);
  const captureUrl = fullCaptureUrl ?? state.lastScreenshotUrl;
  const isPaused = state.status === "paused";

  return (
    <RootLayout showHeader={false}>
      <div className="flex flex-col items-center w-full h-app p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:p-6 gap-3 sm:gap-4 [&>*:not(.recorder-preview)]:w-full [&>*:not(.recorder-preview)]:max-w-3xl">
        <RecorderStatus formattedTime={formattedTime} isRecording={state.isRecording} isPaused={isPaused} displaySeconds={state.displaySeconds} />

        <RecorderPreview aspect={previewAspect} caption={isCamera && state.previewStream ? "Preview" : captureUrl ? "Latest capture" : undefined}>
          {isCamera && state.previewStream ? (
            <CameraPreviewVideo stream={state.previewStream} onAspect={setPreviewAspect} />
          ) : captureUrl ? (
            <CapturePreviewImage src={captureUrl} onAspect={setPreviewAspect} />
          ) : state.isSharing ? (
            <div className="flex flex-col items-center gap-3 text-sm text-muted">
              <div aria-hidden className="size-6 rounded-full border-[3px] border-tint/15 border-t-accent animate-spin" />
              Waiting for the first screenshot...
            </div>
          ) : null}
        </RecorderPreview>

        {/* Lookout's controls: Pause in amber, Resume in green, Stop in red. */}
        <div className="flex shrink-0 gap-3">
          {isPaused ? (
            <Button kind="success" className="flex-1" icon={<RecordGlyph size={16} />} onClick={togglePause}>
              Resume
            </Button>
          ) : (
            <Button kind="warning" className="flex-1" icon={<PauseGlyph size={16} />} onClick={togglePause}>
              Pause
            </Button>
          )}
          <Button kind="danger" className="flex-1" icon={<StopGlyph size={14} />} onClick={stopRecording}>
            Stop
          </Button>
        </div>
      </div>

      <ErrorModal
        isOpen={!!error}
        setIsOpen={(open) => !open && setError(null)}
        message={error || ""}
        onClose={() => router.back()}
      />
    </RootLayout>
  );
}

