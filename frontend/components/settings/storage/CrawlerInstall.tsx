"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { CRAWLER_WORKING as WORKING, installCrawler, onCrawlerStatus, type CrawlerStatusInfo } from "../launcher";
import { Button, ConfirmDialog, Note, Panel, ProgressBar } from "../ui";

/**
 * Installing the advanced crawler (crawl4ai) from Settings — the way back after "Remove" in
 * Storage & cleanup, and the "Settings → Install advanced crawler" the diagnostics point to.
 *
 * The launcher does the work (scripts/launcher/crawler.mjs) and reports each step, which
 * onCrawlerStatus asks for. The download it starts (about 500 MB) is named here before it begins.
 *
 * Without the launcher (`next start` run by hand) there is nothing to install with, and every part of
 * this renders nothing.
 */

export interface CrawlerSetup {
  /** The launcher answered, so the crawler can be installed and removed. */
  available: boolean;
  status: CrawlerStatusInfo | null;
  /** The launcher is setting it up (or the click that starts it is in flight). */
  working: boolean;
  starting: boolean;
  error: string | null;
  /** Set once an install this page started has finished, whatever the outcome. */
  finished: boolean;
  install: () => Promise<void>;
}

/** Live crawler status from the launcher, and the install action. `onSettled` runs when a setup stops working. */
export function useCrawlerSetup(onSettled?: (status: CrawlerStatusInfo) => void): CrawlerSetup {
  const [status, setStatus] = useState<CrawlerStatusInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const settledRef = useRef(onSettled);
  const wasWorking = useRef(false);

  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);

  useEffect(
    () =>
      onCrawlerStatus((s) => {
        setStatus(s);
        const working = WORKING.has(s.state);
        if (wasWorking.current && !working) settledRef.current?.(s);
        wasWorking.current = working;
      }),
    [],
  );

  const install = useCallback(async () => {
    setStarting(true);
    setError(null);
    setStarted(true);
    wasWorking.current = true;
    setStatus({ state: "checking", detail: "Preparing advanced crawling…" });
    try {
      await installCrawler();
    } catch (err) {
      wasWorking.current = false;
      setStatus(null);
      setError(err instanceof Error ? err.message : "The install couldn't start.");
    } finally {
      setStarting(false);
    }
  }, []);

  const working = starting || (!!status && WORKING.has(status.state));
  return { available: status !== null || error !== null, status, working, starting, error, finished: started && !working, install };
}

/** "Install advanced crawler" with the confirm that names the download first. */
export function InstallCrawlerButton({
  setup,
  label = "Install advanced crawler",
  variant = "primary",
}: {
  setup: CrawlerSetup;
  label?: string;
  variant?: "primary" | "secondary";
}) {
  const [confirm, setConfirm] = useState(false);
  // Stable: ConfirmDialog refocuses Cancel whenever onCancel changes.
  const close = useCallback(() => setConfirm(false), []);
  if (!setup.available) return null;
  return (
    <>
      <Button variant={variant} busy={setup.starting} disabled={setup.working} onClick={() => setConfirm(true)}>
        {!setup.starting && <Download aria-hidden />} {label}
      </Button>
      {confirm && (
        <ConfirmDialog
          title="Install the advanced crawler?"
          tone="primary"
          detail={
            <>
              <p>
                RanknestAI downloads about 500 MB (Python packages and a Chromium browser) into your data folder, where it takes up 1.3 GB,
                and sets it up. It takes a few minutes and needs Python 3.10 or newer on this computer.
              </p>
              <p className="mt-2">Everything keeps working with the built-in crawler while it installs.</p>
            </>
          }
          confirmLabel="Install"
          busy={setup.starting}
          onConfirm={() => void setup.install().finally(close)}
          onCancel={close}
        />
      )}
    </>
  );
}

/** Progress while the launcher works, then what came of it. */
export function CrawlerSetupStatus({ setup, className = "mt-3" }: { setup: CrawlerSetup; className?: string }) {
  const { status, error } = setup;
  if (error) {
    return (
      <Note tone="error" className={className}>
        {error}
      </Note>
    );
  }
  if (setup.working) {
    return (
      <div className={className} aria-live="polite">
        <p className="mb-2 text-xs text-ink2">
          {status?.detail || "Setting up advanced crawling…"} You can keep working meanwhile.
        </p>
        <ProgressBar pct={null} label="Setting up the advanced crawler" />
      </div>
    );
  }
  if (!status) return null;
  if (status.state === "needs-python") {
    return (
      <Note tone="warn" className={className}>
        Advanced crawling needs Python 3.10 or newer, and none was found on this computer (RanknestAI
        looks in your Terminal&apos;s PATH, Homebrew,{" "}
        <span className="whitespace-nowrap">
          <SiteIcon site="python.org" size={14} className="mr-1" />
          python.org
        </span>
        , pyenv and conda).{" "}
        <a
          href="https://www.python.org/downloads/"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-acc-ink underline underline-offset-2"
        >
          Get Python
        </a>
        , then install the crawler again.
      </Note>
    );
  }
  if (status.state === "unavailable" || status.state === "failed") {
    return (
      <Note tone="warn" className={className}>
        {status.detail || "The advanced crawler didn't start."} Try installing it again.
      </Note>
    );
  }
  if (status.state === "running" && setup.finished) {
    return (
      <Note tone="success" className={className}>
        The advanced crawler is installed and running.
      </Note>
    );
  }
  return null;
}

/** How the crawler stands, in a few words. */
export function crawlerHeadline(state: string | undefined): string {
  switch (state) {
    case "running":
      return "Installed and running";
    case "checking":
    case "installing":
      return "Setting up…";
    case "needs-python":
      return "Needs Python";
    case "unavailable":
    case "failed":
      return "Not running";
    default:
      return "Not installed";
  }
}

/** The mark beside that headline. */
export function crawlerTone(state: string | undefined): StatusTone {
  switch (state) {
    case "running":
      return "ok";
    case "checking":
    case "installing":
    case "needs-python":
      return "mid";
    case "unavailable":
    case "failed":
      return "bad";
    default:
      return "off";
  }
}

/**
 * Settings → System status: the crawler's state and the Install button the diagnostics'
 * "Settings → Install advanced crawler" hint refers to.
 */
export function AdvancedCrawlerCard({ onSettled }: { onSettled?: (status: CrawlerStatusInfo) => void }) {
  const setup = useCrawlerSetup(onSettled);
  if (!setup.available) return null;
  const state = setup.status?.state;
  const running = state === "running";
  return (
    <Panel title="Advanced crawler" description="Reads pages built with JavaScript for audits, the knowledge base and llms.txt.">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3 text-xs font-medium text-ink">
        <StatusMark tone={crawlerTone(state)}>{crawlerHeadline(state)}</StatusMark>
        {!running && (
          <InstallCrawlerButton
            setup={setup}
            label={state === "unavailable" || state === "failed" || state === "needs-python" ? "Try installing again" : "Install advanced crawler"}
          />
        )}
      </div>
      <CrawlerSetupStatus setup={setup} />
      <p className="mt-3 text-[11px] leading-4 text-ink2">
        Without it the built-in crawler reads raw HTML, which works for most sites. Remove it in{" "}
        <Link href="/settings/storage" className="font-medium text-acc-ink hover:underline">
          Storage &amp; cleanup
        </Link>
        .
      </p>
    </Panel>
  );
}
