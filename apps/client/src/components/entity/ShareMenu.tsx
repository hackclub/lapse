import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import clsx from "clsx";
import Icon from "@hackclub/icons";

import { Button } from "@/components/ui/Button";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const COPIED_MS = 1500;

/**
 * Copying the page's link, and - once the video exists - downloading it. While there's nothing to download this is
 * just the copy-link button, so that one click still does what it always has.
 */
export function ShareMenu({ downloadUrl }: { downloadUrl: string | null }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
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

  function copyLink() {
    navigator.clipboard.writeText(location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_MS);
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

  if (!downloadUrl) {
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

  return (
    <div ref={rootRef} className="relative">
      <Button
        title="Share"
        icon={<Icon glyph="share" size={24} />}
        expanded={open}
        onClick={() => setOpen(!open)}
      />

      <AnimatePresence>
        { open && (
          <motion.div
            ref={menuRef}
            role="menu"
            aria-label="Share"
            onKeyDown={handleKeyDown}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            className="absolute top-full right-0 z-40 mt-2 w-52 origin-top-right flex flex-col p-1.5 rounded-2xl bg-dark border border-slate shadow-xl"
          >
            <button
              role="menuitem"
              className={clsx(item, copied && "text-green!")}
              onClick={copyLink}
            >
              <Icon glyph={copied ? "checkmark" : "link"} size={22} />
              {copied ? "Link copied" : "Copy link"}
            </button>

            <a
              role="menuitem"
              href={downloadUrl}
              className={item}
              onClick={() => setOpen(false)}
            >
              <Icon glyph="download" size={22} />
              Download video
            </a>
          </motion.div>
        ) }
      </AnimatePresence>
    </div>
  );
}
