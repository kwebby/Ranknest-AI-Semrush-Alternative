"use client";

import { useState } from "react";
import { LayoutGrid, List } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { OUR_PAGE } from "@/lib/http/agent";
import { SettingsPage, usePanelBeside } from "./SettingsPage";
import { CheckDetails, SystemStatusCard, useDiagnostics } from "./SystemStatusCard";
import { AdvancedCrawlerCard } from "./storage/CrawlerInstall";
import { WEBHOOK_SECTIONS, WebhooksCard } from "./WebhooksCard";
import { Panel, formatRelative } from "./ui";
import { useView } from "./useView";

/**
 * Two of the nine Settings pages. Each page has its own route, and the sidebar lists them
 * (lib/nav SETTINGS_NAV):
 *
 *   /settings                   Profile                ProfileSection
 *   /settings/keys              API keys & models      ApiKeysSection (API keys form + AiModelCard)
 *   /settings/backup            Backup & restore       backup/BackupPage
 *   /settings/schedules         Schedules & reminders  schedules/SchedulesPage
 *   /settings/storage           Storage & cleanup      storage/StoragePage (with DataStorageCard)
 *   /settings/report-branding   Report branding        reports/ReportBrandingPage
 *   /settings/team              Team & sync            team/TeamPage
 *   /settings/system            System status          SystemSection (AdvancedCrawlerCard, SystemStatusCard, AboutPanel)
 *   /settings/webhooks          Webhooks               WebhooksSection
 */

const SYSTEM_VIEWS = [
  { value: "list", label: "List", icon: List },
  { value: "tiles", label: "Tiles", icon: LayoutGrid },
] as const;

export function SystemSection() {
  const [view, setView] = useView(["list", "tiles"] as const);
  const diagnostics = useDiagnostics();
  const [picked, setPicked] = useState<string | null>(null);
  const beside = usePanelBeside();
  const { data, loading } = diagnostics;
  const checks = data?.checks ?? [];
  // Until the user picks one: the first that needs attention, or the first of all. In a small window,
  // where the panel covers part of the page, nothing until they do.
  const selected =
    checks.find((c) => c.key === picked) ?? (beside ? (checks.find((c) => c.status !== "ok") ?? checks[0] ?? null) : null);
  const tiles = view === "tiles";

  return (
    <>
      <SettingsPage
        title="System status"
        description="Check that everything RanknestAI depends on is working."
        meta={loading ? "Checking…" : data?.generatedAt ? `Checked ${formatRelative(data.generatedAt)}` : undefined}
        inspector={
          tiles && (beside || selected) ? <CheckDetails check={selected} onClose={beside ? undefined : () => setPicked(null)} /> : null
        }
        inspectorLabel="Selected check"
      >
        {/* Draws nothing when the app was started without its launcher. It has the Install button that the
            diagnostics' "Settings → Install advanced crawler" hint and Storage & cleanup's Remove point to. */}
        <div
          className={`gap-4 empty:hidden ${
            tiles ? "flex flex-wrap [&>section]:!w-auto [&>section]:min-w-0 [&>section]:!max-w-none [&>section]:flex-[1_1_300px]" : "flex flex-col"
          }`}
        >
          <AdvancedCrawlerCard />
        </div>
        <SystemStatusCard diagnostics={diagnostics} view={view} selected={selected?.key ?? null} onSelect={setPicked} />
        <AboutPanel />
      </SettingsPage>
      <PageTools views={[...SYSTEM_VIEWS]} view={view} onView={setView} />
    </>
  );
}

/** The licence, and the credit crawl4ai's licence asks every app that uses it to show. */
function AboutPanel() {
  return (
    <Panel title="About">
      <div className="flex flex-col gap-1.5 text-xs text-ink2">
        <p>
          RanknestAI is free software under the GNU Affero General Public License, version 3. It comes with no warranty. The full
          text is in LICENSE, and the other projects it uses are in THIRD-PARTY-NOTICES.md, both beside{" "}
          <a href={OUR_PAGE} target="_blank" rel="noopener noreferrer" className="text-acc-ink underline underline-offset-2">
            its source code
          </a>
          .
        </p>
        <p>
          This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project
          (https://github.com/unclecode/crawl4ai).
        </p>
        <p>Company names and logos belong to their owners, who have no part in RanknestAI and don&apos;t endorse it.</p>
      </div>
    </Panel>
  );
}

export function WebhooksSection() {
  return (
    <SettingsPage
      title="Webhooks"
      description="URLs for pushing data in from other systems, the daily sync endpoint and the Google sign-in redirect."
      sections={WEBHOOK_SECTIONS}
    >
      <WebhooksCard />
    </SettingsPage>
  );
}
