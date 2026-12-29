"use client";

import { useCallback, useRef, useState } from "react";
import { refusalText } from "@/components/carousels/refusal";
import { noteSiteError } from "@/lib/siteData";
import { demoResult } from "./llms-txt";
import type { LlmsProgress, LlmsRequest, LlmsResult } from "./types";

/**
 * Kicks off a generation job and polls it to completion.
 *
 * Crawling a few hundred pages takes minutes, so /api/llms/generate returns a
 * jobId immediately and we poll /api/llms/status every 1.5s (up to ~22 min).
 * `runRef` invalidates an in-flight poll loop when a newer run starts, so an old
 * job can never overwrite the newer result.
 */

const POLL_INTERVAL_MS = 1500;
const MAX_POLLS = 900;

interface StatusResponse {
  status: "running" | "done" | "error";
  phase?: string;
  done?: number;
  total?: number;
  error?: string;
  result?: LlmsResult;
}

export function useLlms() {
  const [result, setResult] = useState<LlmsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<LlmsProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The sentence to show for `error`, when there is one (components/carousels/refusal.ts). */
  const [refusal, setRefusal] = useState<string | null>(null);
  const runRef = useRef(0);

  const loadDemo = useCallback((domain: string) => {
    setError(null);
    setResult(demoResult(domain));
  }, []);

  const generate = useCallback(async (request: LlmsRequest) => {
    const run = ++runRef.current;
    setLoading(true);
    setError(null);
    setRefusal(null);
    setProgress({ phase: "Starting", done: 0, total: 0 });

    try {
      const started = (await fetch("/api/llms/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }).then((r) => r.json())) as { jobId?: string; error?: string; message?: string } | null;

      if (!started?.jobId) {
        // The account no longer has that site, so the sidebar's picker reads its list again.
        noteSiteError(started?.error, request.siteUrl);
        setError(started?.error ?? "start_failed");
        setRefusal(refusalText(started));
        setLoading(false);
        setProgress(null);
        return;
      }

      for (let i = 0; i < MAX_POLLS; i++) {
        if (run !== runRef.current) return;
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        const status = (await fetch(`/api/llms/status?id=${started.jobId}`, { cache: "no-store" })
          .then((r) => r.json())
          .catch(() => null)) as StatusResponse | null;
        if (!status) continue;
        if (run !== runRef.current) return;

        if (status.status === "running") {
          setProgress({ phase: status.phase ?? "Working", done: status.done ?? 0, total: status.total ?? 0 });
          continue;
        }
        if (status.status === "error") {
          setError(status.error ?? "generate_failed");
          setRefusal(refusalText(status));
          break;
        }
        if (status.status === "done" && status.result) {
          setResult(status.result);
          setProgress(null);
          break;
        }
      }
    } catch {
      setError("generate_failed");
    } finally {
      if (run === runRef.current) {
        setLoading(false);
        setProgress(null);
      }
    }
  }, []);

  const patch = useCallback((fn: (prev: LlmsResult) => LlmsResult) => {
    setResult((prev) => (prev ? fn(prev) : prev));
  }, []);

  /**
   * Replace the whole result — used when opening a saved file. `patch` can't do this:
   * it no-ops while `result` is null, which is the normal state on a fresh page now
   * that the screen no longer seeds itself with a demo.
   */
  const load = useCallback((doc: LlmsResult) => {
    setError(null);
    setResult(doc);
  }, []);

  return { result, loading, progress, error, refusal, generate, loadDemo, patch, load };
}
