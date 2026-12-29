"use client";

/**
 * Demo mode only: "Run now" makes the business's schedule due and runs it with the real runner
 * (POST /api/local/schedule/run-now) and made-up money, so you can see a scheduled run without waiting for its
 * day. The normal app never shows it.
 */

import { useState } from "react";
import { Zap } from "lucide-react";
import { LEDGER_WORD, usdText, type LedgerRow } from "@/lib/local/schedule/types";
import { Button, Spinner } from "../ui";

export function SampleRunNow({ businessId, disabled, onDone }: { businessId: string; disabled?: boolean; onDone: (text: string, failed: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/local/schedule/run-now", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business: businessId }) });
      const json = (await res.json().catch(() => ({}))) as { ledger?: LedgerRow | null; message?: string; error?: string };
      if (!res.ok) throw new Error(json.message ?? json.error ?? `HTTP ${res.status}`);
      const l = json.ledger ?? null;
      onDone(
        !l
          ? "Nothing started."
          : l.status === "running"
            ? `Started as if it were due: ordered for about ${usdText(l.quoted)}. Its results arrive as they finish.`
            : l.status === "capped"
              ? `Stopped by the cap. ${l.note ?? ""}`
              : `${LEDGER_WORD[l.status]}. ${l.note ?? ""}`,
        false,
      );
    } catch (err) {
      onDone((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant="quiet"
      size="sm"
      className="ml-auto"
      onClick={() => void run()}
      disabled={disabled || busy}
      title="Demo mode only: runs the schedule now, with made-up money."
    >
      {busy ? <Spinner className="size-3" /> : <Zap className="size-3" aria-hidden />} Run now (demo)
    </Button>
  );
}
