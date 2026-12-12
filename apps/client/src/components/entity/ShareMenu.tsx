import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import clsx from "clsx";
import Icon from "@hackclub/icons";

import { Button } from "@/components/ui/Button";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const COPIED_MS = 1500;

/** Roughly how tall the menu is per item, plus its padding and gap - enough to decide which way it fits. */
const ITEM_HEIGHT = 40;
const MENU_CHROME = 20;

const noSubscription = () => () => {};
const hasNativeShare = () => typeof navigator.share === "function";
const noNativeShareOnServer = () => false;

/**
 * Copying the page's link, handing it to the system share sheet where there is one, and - once the video exists -
 * downloading it. With nothing but the link to offer this is just the copy-link button, so that one click still does
 * what it always has.
 */
export function ShareMenu({ title, downloadUrl }: { title: string, downloadUrl: string | null }) {
  const [open, setOpen] = useState(false);
  const [upward, setUpward] = useState(false);
  const [copied, setCopied] = useState(false);
  const canShare = useSyncExternalStore(noSubscription, hasNativeShare, noNativeShareOnServer);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (!open)
      return;

    function handlePointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node))
        setOpen(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open]);

  const itemCount = 1 + (canShare ? 1 : 0) + (downloadUrl ? 1 : 0);

  function toggle() {
    if (!open && rootRef.current) {
      // The buttons tend to sit right at the fold, so open upwards rather than below the bottom of the screen.
      const rect = rootRef.current.getBoundingClientRect();
      const height = itemCount * ITEM_HEIGHT + MENU_CHROME;
      setUpward(window.innerHeight - rect.bottom < height && rect.top > height);
    }

    setOpen(!open);
  }

  function copyLink() {
    navigator.clipboard.writeText(location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_MS);
  }

  async function shareNatively() {
    setOpen(false);

    try {
      await navigator.share({ title, url: location.href });
    }
    catch (err) {
      // Dismissing the share sheet rejects too; that's not worth telling anyone about.
      if (!(err instanceof DOMException && err.name === "AbortError"))
        console.error("(ShareMenu.tsx) couldn't share:", err);
    }
  }

  function close() {
    setOpen(false);
    rootRef.current?.querySelector("button")?.focus();
  }

  function handleKeyDown(e: KeyboardEvent) {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);

    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    }
    else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  if (itemCount === 1) {
    return (
      <Button
        className={clsx(copied && "text-green!")}
        title={copied ? "Link copied!" : "Copy a link to this timelapse"}
        icon={<Icon glyph={copied ? "checkmark" : "link"} size={24} />}
        onClick={copyLink}
      />
    );
  }

  const item = "flex items-center gap-3 h-10 px-3 rounded-lg font-bold text-left text-smoke cursor-pointer transition-colors outline-none hover:bg-darkless focus-visible:bg-darkless active:scale-[0.98]";
  const offset = upward ? 4 : -4;

  return (
    <div ref={rootRef} className="relative">
      <Button
        title="Share"
        icon={<Icon glyph="share" size={24} />}
        expanded={open}
        onClick={toggle}
      />

      <AnimatePresence>
        { open && (
          <motion.div
            ref={menuRef}
            role="menu"
            aria-label="Share"
            onKeyDown={handleKeyDown}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: offset }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            className={clsx(
              "absolute right-0 z-40 w-52 flex flex-col p-1.5 rounded-2xl bg-dark border border-slate shadow-xl",
              upward ? "bottom-full mb-2 origin-bottom-right" : "top-full mt-2 origin-top-right"
            )}
          >
            <button
              role="menuitem"
              className={clsx(item, copied && "text-green!")}
              onClick={copyLink}
            >
              <Icon glyph={copied ? "checkmark" : "link"} size={22} aria-hidden />
              {copied ? "Link copied" : "Copy link"}
            </button>

            { canShare && (
              <button
                role="menuitem"
                className={item}
                onClick={shareNatively}
              >
                <Icon glyph="send" size={22} aria-hidden />
                Share via…
              </button>
            ) }

            { downloadUrl && (
              <a
                role="menuitem"
                href={downloadUrl}
                className={item}
                onClick={() => setOpen(false)}
              >
                <Icon glyph="download" size={22} aria-hidden />
                Download video
              </a>
            ) }
          </motion.div>
        ) }
      </AnimatePresence>
    </div>
  );
}
