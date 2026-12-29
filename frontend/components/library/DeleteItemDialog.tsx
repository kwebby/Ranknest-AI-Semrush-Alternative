"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusMark } from "@/components/v2/StatusMark";
import type { LibraryItem } from "@/lib/library/types";
import { itemUrl } from "./format";

export interface DeletedResult {
  /** The file left this computer (false: another item still uses the same bytes). */
  fileRemoved: boolean;
  /** It was already gone (deleted in another window): nothing was deleted now. */
  gone: boolean;
}

/**
 * "Delete this file?" for one registered Library file — the grid's and the detail page's.
 *
 * Sent as JSON on purpose: the route's refuseCrossSite turns away any write another site could
 * send, and a bare DELETE with no type is one. A 404 means it is already gone (deleted in
 * another window, or the property changed under it), which is what the user wanted, so it
 * closes the same way; anything else keeps the dialog open with the reason, nothing removed.
 * Render it at page level (ConfirmDialog's rule), never inside a tile.
 */
export function DeleteItemDialog({
  item,
  siteUrl,
  onCancel,
  onDeleted,
}: {
  item: LibraryItem;
  siteUrl: string | null;
  onCancel: () => void;
  onDeleted: (item: LibraryItem, result: DeletedResult) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    let res: Response;
    try {
      res = await fetch(itemUrl(item.id, siteUrl), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
      });
    } catch {
      setBusy(false);
      setError("The app did not answer. Nothing was deleted. Try again in a moment.");
      return;
    }
    const json = (await res.json().catch(() => null)) as { ok?: boolean; fileRemoved?: boolean } | null;
    if (res.ok && json?.ok) {
      onDeleted(item, { fileRemoved: json.fileRemoved === true, gone: false });
      return;
    }
    if (res.status === 404) {
      onDeleted(item, { fileRemoved: false, gone: true });
      return;
    }
    setBusy(false);
    setError("That did not work, and nothing was deleted. Try again.");
  };

  return (
    <ConfirmDialog
      title="Delete this file?"
      detail={
        <>
          Deletes <span className="font-semibold text-ink [overflow-wrap:anywhere]">“{item.title}”</span> from
          the Library. The file is removed from this computer.
        </>
      }
      confirmLabel="Delete file"
      busy={busy}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    >
      {error && (
        <p role="alert" className="text-xs">
          <StatusMark tone="bad" wrap>
            {error}
          </StatusMark>
        </p>
      )}
    </ConfirmDialog>
  );
}
