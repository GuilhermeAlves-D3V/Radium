import { useCallback, useEffect, useRef, useState } from "react";
import "./GAIntroSplash.css";

interface GAIntroSplashProps {
  appName?: string;
  brandLabel?: string;
  durationMs?: number;
}

type SplashPhase = "visible" | "exiting" | "done";

/** Self-contained GA emblem splash overlay shown once on initial page load. */
export function GAIntroSplash({
  appName,
  brandLabel = "MYHOME",
  durationMs = 1450
}: GAIntroSplashProps) {
  const [phase, setPhase] = useState<SplashPhase>("visible");
  const exitingRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  const dismiss = useCallback(() => {
    if (exitingRef.current) {
      return;
    }
    exitingRef.current = true;
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
    setPhase("exiting");
    timersRef.current.push(window.setTimeout(() => setPhase("done"), 220));
  }, []);

  useEffect(() => {
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const exitMs = reduced ? 160 : 380;
    const holdMs = reduced ? 260 : Math.max(400, durationMs - exitMs);

    const exitTimer = window.setTimeout(() => {
      if (!exitingRef.current) {
        exitingRef.current = true;
        setPhase("exiting");
      }
    }, holdMs);

    const doneTimer = window.setTimeout(() => {
      setPhase("done");
    }, holdMs + exitMs);

    timersRef.current = [exitTimer, doneTimer];

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dismiss, durationMs]);

  if (phase === "done") {
    return null;
  }

  return (
    <div
      className={`ga-intro-overlay${phase === "exiting" ? " is-exiting" : ""}`}
      role="status"
      aria-label="GA loading animation"
      onClick={dismiss}
    >
      <div className="ga-intro-stage">
        <svg
          className="ga-intro-svg"
          viewBox="0 0 200 200"
          fill="none"
          aria-hidden="true"
        >
          <polygon
            className="ga-intro-ring"
            pathLength={100}
            points="66,18 134,18 182,66 182,134 134,182 66,182 18,134 18,66"
            strokeWidth="13"
            strokeLinejoin="miter"
          />
          <path
            className="ga-intro-g"
            pathLength={100}
            d="M 87 72 L 87 43 L 75 43 L 43 75 L 43 125 L 75 157 L 87 157 L 87 104 L 66 104"
            strokeWidth="13"
            strokeLinecap="butt"
            strokeLinejoin="miter"
          />
          <path
            className="ga-intro-a"
            pathLength={100}
            d="M 113 164 L 113 43 L 125 43 L 157 75 L 157 125 L 134 148"
            strokeWidth="13"
            strokeLinecap="butt"
            strokeLinejoin="miter"
          />
          <line
            className="ga-intro-a-bar"
            pathLength={100}
            x1="113"
            y1="104"
            x2="157"
            y2="104"
            strokeWidth="13"
            strokeLinecap="butt"
          />
        </svg>

        <div className="ga-intro-caption">
          <span className="ga-intro-accent">{brandLabel}</span>
          {appName ? (
            <>
              <span>·</span>
              <span>{appName}</span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
