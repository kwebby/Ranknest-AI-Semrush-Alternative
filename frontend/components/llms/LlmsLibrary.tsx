"use client";

import { useState } from "react";
import Link from "next/link";
import { ChartNoAxesColumn, FileText, Plus } from "lucide-react";
import { FixLink, Notice, ToolLinks } from "@/components/carousels/parts";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark } from "@/components/v2/StatusMark";
import { LLMS_LINKS } from "./links";
import { FileDetails, LlmsSavedCards, LlmsSections, useLlmsFiles } from "./LlmsSavedCards";

/**
 * /ai/llms-txt: the saved files, each with its downloads, Sync and a daily refresh, or the sections
 * inside each one. A new file has its own page, so the list never turns into a half-filled form.
 *
 * Opening this page, or the other view, only reads saved files. Sync runs only when it's pressed.
 */

const VIEWS = ["files", "sections"] as const;

export function LlmsLibrary() {
  const [view, setView] = useViewParam(VIEWS, "files");
  const [picked, setPicked] = useState<string | null>(null);
  const narrow = useNarrow();
  const files = useLlmsFiles();

  const some = files.files.length > 0;
  const sections = view === "sections" && some;
  const sel = files.files.find((f) => f.id === picked) ?? (narrow ? undefined : files.files[0]);

  return (
    <>
      <PageTools
        views={
          some
            ? [
                { value: "files", label: "Files", icon: FileText },
                { value: "sections", label: "Sections", icon: ChartNoAxesColumn },
              ]
            : undefined
        }
        view={view}
        onView={setView}
        ask="Are my llms.txt files up to date, and what should I improve in them?"
      />
      <Frame
        title="LLMs.txt Generator"
        subtitle="Every llms.txt you've generated — download, refresh, or schedule a daily rebuild."
        actions={
          <Link href="/ai/llms-txt/new" className="rn-btn rn-btn-pri">
            <Plus aria-hidden /> New llms.txt
          </Link>
        }
        tabs={<ToolLinks label="LLMs.txt pages" links={LLMS_LINKS} current="/ai/llms-txt" />}
        inspector={sections && sel ? <FileDetails file={sel} files={files} onClose={narrow ? () => setPicked(null) : undefined} /> : null}
        inspectorLabel="Selected file"
        className="text-xs"
      >
        {files.trouble && (
          <Notice role="alert" onDismiss={files.dismiss} actions={files.trouble.fix && <FixLink fix={files.trouble.fix} />}>
            <StatusMark tone="bad" wrap>
              {files.trouble.text}
            </StatusMark>
          </Notice>
        )}
        {sections ? <LlmsSections files={files} sel={sel?.id} onPick={setPicked} /> : <LlmsSavedCards files={files} />}
      </Frame>
    </>
  );
}
