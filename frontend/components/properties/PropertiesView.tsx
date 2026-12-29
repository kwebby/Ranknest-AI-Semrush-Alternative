"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { LayoutGrid, Link2, RefreshCw, Table2, Unplug, X } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useProperty } from "@/components/providers/PropertyProvider";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { BrandStatus } from "@/lib/brand/types";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { timeAgo } from "@/lib/gsc/hooks";
import { siteName } from "@/lib/siteData";
import type { GscProperty } from "@/lib/gsc/types";
import { isSubdomainSite, mainDomainOf, plainHost } from "@/lib/geo/owns";
import { useSiteOption } from "@/lib/geo/useSiteOption";
import { BingCard } from "./BingCard";

/**
 * Google Search Console connections.
 *
 * "Connect" goes to Google in this tab, and the callback comes back to /properties?gsc=<outcome>.
 *
 * Picking a property here shows its details. It doesn't switch to it: the picker in the sidebar is
 * the only one. Cards shows the same properties above the table, in the table's order.
 */

interface AuthStatus {
  liveConfigured?: boolean;
  credsSource?: "env" | "file" | "none";
  connected?: boolean;
  email?: string | null;
}

interface Banner {
  tone: StatusTone;
  /** What happened, in a word or two. */
  word: string;
  text: string;
}

const CONNECTED: Banner = { tone: "ok", word: "Connected", text: "Google Search Console connected successfully." };

/** Messages for the `?gsc=` code the OAuth callback redirects back with. */
const GSC_MESSAGES: Record<string, Banner> = {
  connected: CONNECTED,
  denied: { tone: "bad", word: "Cancelled", text: "Authorization was cancelled." },
  state_mismatch: { tone: "bad", word: "Not connected", text: "Security check failed — please try connecting again." },
  not_configured: { tone: "bad", word: "Needs keys", text: "Add your Google OAuth Client ID & Secret in Settings first." },
  error: { tone: "bad", word: "Not connected", text: "Could not complete the connection. Try again." },
};

const VIEWS = ["table", "cards"] as const;
type View = (typeof VIEWS)[number];
const VIEW_TOOLS: PageView<View>[] = [
  { value: "table", label: "Table", icon: Table2 },
  { value: "cards", label: "Cards", icon: LayoutGrid },
];

/** The site itself, without Google's "sc-domain:" in front. It shows on hover. */
const siteOf = (p: GscProperty): string => p.siteUrl.replace(/^sc-domain:/, "");

/** "siteFullUser" is "Full user". */
function permission(p: GscProperty): { label: string; tone: StatusTone } {
  const raw = (p.permissionLevel ?? "").replace(/^site/, "");
  const words = raw.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const label = words ? words.charAt(0).toUpperCase() + words.slice(1) : "Unknown";
  return { label, tone: /unverified/i.test(raw) ? "bad" : /restricted/i.test(raw) ? "mid" : raw ? "ok" : "off" };
}

const VOICE_LABEL: Record<BrandStatus, string> = { ready: "Ready", building: "Building", error: "Failed", empty: "Not built" };

/** What each property has been set up with. Null while loading, or when it couldn't be read. */
interface Setup {
  kb: Map<string, number> | null;
  voice: Map<string, BrandStatus> | null;
}

/** Reads a list for the details and cards. They show "—" without it, and nothing else depends on it. */
async function readList<T>(url: string): Promise<T[] | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json()) as { properties?: T[] };
    return json.properties ?? null;
  } catch {
    return null;
  }
}

const pagesText = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "page" : "pages"}`;

export function PropertiesView() {
  const { properties, connected, selected, loading, refresh } = useProperty();
  const rows = properties as GscProperty[];
  const [view, setView] = useViewParam(VIEWS, "table");
  const narrow = useNarrow();
  /** The property in the details panel. */
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [setup, setSetup] = useState<Setup>({ kb: null, voice: null });

  const [status, setStatus] = useState<AuthStatus | null>(null);
  /** Why the connection couldn't be checked. It's never shown as "not connected". */
  const [statusProblem, setStatusProblem] = useState<Problem | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  /** When each was last synced: null for never, and false when that couldn't be read. */
  const [syncedAt, setSyncedAt] = useState<Record<string, string | null | false>>({});
  const [syncing, setSyncing] = useState<Record<string, boolean>>({});
  // "Never" and a sync time still loading ("…") both sort after every real time.
  const sortColumns = useMemo<SortColumns<GscProperty>>(
    () => ({
      property: (p) => p.displayName,
      type: (p) => p.type,
      permission: (p) => permission(p).label,
      synced: (p) => syncedAt[p.siteUrl] || null,
    }),
    [syncedAt],
  );
  const sort = useTableSort(rows, sortColumns);

  const loadStatus = useCallback(async () => {
    const { data, problem } = await askRoute<AuthStatus>("/api/gsc/auth/status", "The connection to Google couldn't be checked.", {
      cache: "no-store",
      valid: (json) => typeof json.connected === "boolean",
    });
    if (data) setStatus(data);
    setStatusProblem(problem ?? null);
  }, []);

  // Google sends the user back to `localhost`, the registered address, so the sign-in starts there
  // too: its cookie has to be on the same host.
  const connect = useCallback(() => {
    window.location.href = `${window.location.origin.replace("//127.0.0.1", "//localhost")}/api/gsc/auth/start`;
  }, []);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("gsc");
    void Promise.resolve().then(() => {
      void loadStatus();
      if (code && GSC_MESSAGES[code]) {
        setBanner(GSC_MESSAGES[code]);
        window.history.replaceState({}, "", "/properties");
        if (code === "connected") void refresh();
      }
    });
  }, [loadStatus, refresh]);

  useEffect(() => {
    rows.forEach((p) => {
      void askRoute<{ generatedAt?: string | null }>(`/api/gsc/reports?property=${encodeURIComponent(p.siteUrl)}`, "", { cache: "no-store" }).then(({ data }) =>
        // A time from a sync made meanwhile stays.
        setSyncedAt((prev) => ({ ...prev, [p.siteUrl]: data ? (data.generatedAt ?? null) : (prev[p.siteUrl] ?? false) })),
      );
    });
  }, [rows]);

  useEffect(() => {
    let live = true;
    void Promise.all([
      readList<{ property: string; pages: number }>("/api/kb/properties"),
      readList<{ property: string; status: BrandStatus }>("/api/brand/properties"),
    ]).then(([kb, voice]) => {
      if (!live) return;
      setSetup({
        kb: kb && new Map(kb.map((k) => [k.property, k.pages])),
        voice: voice && new Map(voice.map((v) => [v.property, v.status])),
      });
    });
    return () => {
      live = false;
    };
  }, []);

  const sync = async (siteUrl: string) => {
    setSyncing((prev) => ({ ...prev, [siteUrl]: true }));
    const { data, problem } = await askRoute<{ generatedAt: string }>("/api/gsc/sync", `Couldn't sync ${siteName(siteUrl)}. Try again.`, {
      ...postJson({ property: siteUrl }),
      valid: (json) => typeof json.generatedAt === "string",
    });
    setSyncing((prev) => ({ ...prev, [siteUrl]: false }));
    // Only a sync that worked has a new time: a failed one used to say "just now".
    if (data) return setSyncedAt((prev) => ({ ...prev, [siteUrl]: data.generatedAt }));
    const named = problem.text.includes(siteName(siteUrl)) ? problem.text : `${siteName(siteUrl)}: ${problem.text}`;
    setBanner({ tone: "bad", word: "Not synced", text: named });
    if (problem.code === "unknown_property") void refresh();
  };

  const disconnect = async () => {
    setDisconnecting(true);
    const { problem } = await askRoute("/api/gsc/auth/status", "Couldn't disconnect from Google Search Console. Try again.", { method: "DELETE" });
    await loadStatus();
    await refresh();
    // It only says so when it's so: someone relies on it to know the app's access has ended.
    setBanner(
      problem
        ? { tone: "bad", word: "Not confirmed", text: problem.text }
        : { tone: "off", word: "Disconnected", text: "Disconnected from Google Search Console." },
    );
    setDisconnecting(false);
    setAsking(false);
  };

  const syncedText = (p: GscProperty): string => {
    const at = syncedAt[p.siteUrl];
    return at === undefined ? "…" : at === false ? "Couldn't check" : at ? timeAgo(at) : "Never";
  };
  const kbText = (p: GscProperty): string => {
    if (!setup.kb) return "—";
    const pages = setup.kb.get(p.siteUrl);
    return pages === undefined ? "Not built" : pagesText(pages);
  };
  const voiceText = (p: GscProperty): string => (setup.voice ? VOICE_LABEL[setup.voice.get(p.siteUrl) ?? "empty"] : "—");

  // Until each answer is in, the page must not say "not connected".
  const checking = status === null;
  const on = status?.connected === true;
  const listTitle = connected ? "Connected Properties" : "Properties";
  const none = connected ? "No sites found on this Google account." : "Connect Google to load your sites.";
  const noRows = loading ? "Loading properties…" : `No properties yet. ${none}`;
  // Beside the page there's always one to show; below it, only once one is picked.
  const shown =
    rows.find((p) => p.siteUrl === picked) ?? (narrow ? null : (rows.find((p) => p.siteUrl === selected?.siteUrl) ?? rows[0] ?? null));

  const syncButton = (p: GscProperty) => (
    <button
      type="button"
      onClick={() => void sync(p.siteUrl)}
      disabled={syncing[p.siteUrl]}
      aria-busy={syncing[p.siteUrl] || undefined}
      aria-label={`${syncing[p.siteUrl] ? "Syncing reports for" : "Sync reports now for"} ${p.displayName}`}
      title="Sync reports now"
      className="rn-btn rn-btn-sm"
    >
      <RefreshCw aria-hidden className={syncing[p.siteUrl] ? "animate-spin motion-reduce:animate-none" : ""} />
      {syncing[p.siteUrl] ? "Syncing" : "Sync"}
    </button>
  );

  return (
    <>
      <PageTools views={VIEW_TOOLS} view={view} onView={setView} ask="Which of my Search Console properties needs attention first?" />
      <Frame
        title="Properties"
        subtitle="Google Search Console connections. Connect a property to pull live search data."
        inspector={
          shown || !narrow ? (
            <Details
              property={shown}
              connected={connected}
              loading={loading}
              count={rows.length}
              none={none}
              active={!!shown && shown.siteUrl === selected?.siteUrl}
              facts={shown ? { synced: syncedText(shown), kb: kbText(shown), voice: voiceText(shown) } : null}
              syncing={!!shown && !!syncing[shown.siteUrl]}
              onSync={() => shown && void sync(shown.siteUrl)}
              onClose={narrow ? () => setPicked(null) : undefined}
            />
          ) : null
        }
        inspectorLabel="Selected property"
      >
        {banner && (
          <div
            role={banner.tone === "bad" ? "alert" : "status"}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise py-1.5 pr-1.5 pl-3 text-xs"
          >
            <StatusMark tone={banner.tone} className="font-medium">
              {banner.word}
            </StatusMark>
            <span className="min-w-60 flex-1 text-ink">{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} aria-label="Close this message" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <X aria-hidden />
            </button>
          </div>
        )}

        <section aria-label="Google connection" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-panel px-4 py-3.5">
          <BrandIcon name="google" size={24} />
          <div className="min-w-[min(300px,100%)] flex-1">
            <h2 className="text-[13px] leading-5 font-semibold text-ink">
              {checking ? "Google Search Console" : on ? "Connected to Google Search Console" : "Connect Google Search Console"}
            </h2>
            <p className="text-xs text-ink2">
              {checking
                ? (statusProblem?.text ?? "Checking the connection…")
                : on
                  ? `Authorized as ${status?.email ?? "your Google account"} — reading live clicks, impressions, CTR & position.`
                  : "Authorize RanknestAI to read clicks, impressions, CTR & position for your sites."}
            </p>
          </div>
          {checking ? (
            statusProblem && (
              <button type="button" onClick={() => void loadStatus()} className="rn-btn">
                <RefreshCw aria-hidden /> Try again
              </button>
            )
          ) : on ? (
            <button type="button" aria-haspopup="dialog" onClick={() => setAsking(true)} className="rn-btn text-danger">
              <Unplug aria-hidden /> Disconnect
            </button>
          ) : status?.liveConfigured ? (
            <button type="button" onClick={connect} className="rn-btn rn-btn-pri">
              <Link2 aria-hidden /> Authorize with Google
            </button>
          ) : (
            <Link href="/settings/keys" className="rn-btn rn-btn-pri">
              Add OAuth keys in Settings
            </Link>
          )}
        </section>

        <BingCard property={selected?.siteUrl ?? null} />

        {!connected && !loading && !statusProblem && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs">
            <StatusMark tone="mid" wrap>
              Not connected to Google yet.
            </StatusMark>
            <span className="text-ink2">Authorize above to load your Search Console properties — no demo data is shown.</span>
          </p>
        )}

        {view === "cards" && (
          <section aria-label="Property cards" className="flex flex-col gap-3">
            {!loading && <Wires properties={rows} connected={connected} />}
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3 text-xs">
              {sort.rows.map((p) => {
                const open = p.siteUrl === shown?.siteUrl;
                const level = permission(p);
                return (
                  <li key={p.siteUrl} className={`flex flex-col rounded-lg border bg-panel ${open ? "border-acc" : "border-line"}`}>
                    <div className="flex items-start gap-2 px-4 pt-3.5 pb-3">
                      <button type="button" aria-pressed={open} onClick={() => setPicked(p.siteUrl)} className={PICK}>
                        <Site site={siteOf(p)} wrap className="text-[13px] leading-5 font-semibold">
                          {p.displayName}
                        </Site>
                        <span className="block pl-[22px] text-[11px] text-ink2">{p.type}</span>
                      </button>
                      {p.siteUrl === selected?.siteUrl && <ActiveTag />}
                    </div>
                    <div className="flex-1 px-4 pb-3.5">
                      <Rows
                        rows={[
                          ["Permission", <StatusMark key="level" tone={level.tone}>{level.label}</StatusMark>],
                          ["Knowledge Base", kbText(p)],
                          ["Brand Voice", voiceText(p)],
                        ]}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
                      <span>
                        <span className="block text-[11px] text-ink3">Last Report Sync</span>
                        <span className="text-ink">{syncedText(p)}</span>
                      </span>
                      {syncButton(p)}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section aria-label={listTitle} className="rounded-lg border border-line bg-panel">
          <h2 className="border-b border-line px-4 py-2.5 text-xs font-semibold text-ink">{listTitle}</h2>
          {/* Not in the server's HTML: StickyTableHeaders can mark a table there before this page hydrates. */}
          {loading ? (
            <p className="px-5 py-10 text-center text-xs text-ink2">{noRows}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="rn-tbl min-w-[640px]">
                <thead>
                  <tr>
                    <SortableTh sort={sort} col="property">
                      Property
                    </SortableTh>
                    <SortableTh sort={sort} col="type">
                      Type
                    </SortableTh>
                    <SortableTh sort={sort} col="permission">
                      Permission
                    </SortableTh>
                    <SortableTh sort={sort} col="synced">
                      Last Report Sync
                    </SortableTh>
                    <th scope="col" className="text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sort.rows.map((p) => {
                    const open = p.siteUrl === shown?.siteUrl;
                    const level = permission(p);
                    return (
                      <tr key={p.siteUrl} className={open ? "[&>td]:!bg-tint" : undefined}>
                        <td>
                          <span className="flex items-center gap-2">
                            <button type="button" aria-pressed={open} onClick={() => setPicked(p.siteUrl)} className={`${PICK} py-1`}>
                              <Site site={siteOf(p)}>{p.displayName}</Site>
                            </button>
                            {p.siteUrl === selected?.siteUrl && <ActiveTag />}
                          </span>
                        </td>
                        <td className="text-ink2">{p.type}</td>
                        <td>
                          <StatusMark tone={level.tone}>{level.label}</StatusMark>
                        </td>
                        <td className="text-ink2">{syncedText(p)}</td>
                        <td className="text-right">{syncButton(p)}</td>
                      </tr>
                    );
                  })}

                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="!py-10 text-center text-ink2">
                        {noRows}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </Frame>

      {asking && (
        <ConfirmDialog
          title="Disconnect Google Search Console?"
          confirmLabel="Disconnect"
          busy={disconnecting}
          detail={`RanknestAI forgets the Google sign-in for ${status?.email ?? "your Google account"} on this computer. New Search Console and Google Analytics data stops loading, and so do backups to Google Drive, if you use them. What's already saved here stays, and nothing changes in your Google account. You can connect again at any time.`}
          onConfirm={() => void disconnect()}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}

const PICK =
  "min-w-0 flex-1 cursor-pointer rounded-sm text-left text-ink hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

const ActiveTag = () => <span className="rn-tag shrink-0 border-acc text-acc-ink">Active</span>;

function Rows({ rows }: { rows: [label: string, value: React.ReactNode][] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className="shrink-0 text-ink2">{label}</dt>
          <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const MOST_WIRES = 5;

/** Search Console, with a line to each property it feeds. The list under it has them all. */
function Wires({ properties, connected }: { properties: GscProperty[]; connected: boolean }) {
  const feeding = connected && properties.length > 0;
  const more = properties.length > MOST_WIRES ? properties.length - (MOST_WIRES - 1) : 0;
  const ends = feeding
    ? [
        ...properties.slice(0, more ? MOST_WIRES - 1 : MOST_WIRES).map((p) => ({ key: p.siteUrl, site: p.siteUrl, label: p.displayName })),
        ...(more ? [{ key: "more", site: null, label: `${more} more` }] : []),
      ]
    : [{ key: "none", site: null, label: "Your sites" }];
  const height = Math.max(148, ends.length * 44 + 16);
  const at = (i: number) => height / 2 + (i - (ends.length - 1) / 2) * 44;
  return (
    <div
      role="img"
      aria-label={feeding ? `Search Console feeds ${properties.length} ${properties.length === 1 ? "property" : "properties"}` : "Search Console is not feeding any property yet"}
      className="relative overflow-hidden rounded-lg border border-line bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:20px_20px] text-xs"
      style={{ height }}
    >
      <svg aria-hidden viewBox={`0 0 400 ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        {ends.map((e, i) => (
          <path
            key={e.key}
            d={`M156 ${height / 2}C192 ${height / 2} 192 ${at(i)} 228 ${at(i)}`}
            fill="none"
            stroke={feeding ? "var(--acc)" : "var(--line2)"}
            strokeWidth={2}
            strokeDasharray={feeding ? undefined : "5 5"}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <span className="absolute top-1/2 left-[5%] flex h-12 w-[34%] -translate-y-1/2 flex-col justify-center gap-0.5 rounded-md border border-ink3 bg-raise px-3">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-ink">
          <BrandIcon name="google" size={14} showTitle={false} />
          <span className="truncate">Search Console</span>
        </span>
        <StatusMark tone={connected ? "ok" : "off"} className="text-[11px] text-ink2">
          {connected ? "Connected" : "Not connected"}
        </StatusMark>
      </span>
      {ends.map((e, i) => (
        <span
          key={e.key}
          className={`absolute left-[57%] flex h-[30px] w-[38%] -translate-y-1/2 items-center gap-1.5 rounded-md border px-3 ${e.site ? "border-line2 bg-panel text-ink" : "border-dashed border-line2 bg-bg text-ink2"}`}
          style={{ top: at(i) }}
        >
          <SiteIcon site={e.site} />
          <span className="truncate">{e.label}</span>
        </span>
      ))}
    </div>
  );
}

function Details({
  property,
  connected,
  loading,
  count,
  none,
  active,
  facts,
  syncing,
  onSync,
  onClose,
}: {
  /** Null when there are no properties: the panel is about the connection then. */
  property: GscProperty | null;
  connected: boolean;
  loading: boolean;
  count: number;
  none: string;
  active: boolean;
  facts: { synced: string; kb: string; voice: string } | null;
  syncing: boolean;
  onSync: () => void;
  onClose?: () => void;
}) {
  const level = property ? permission(property) : null;
  return (
    <div className="text-xs [&>section]:flex [&>section]:flex-col [&>section]:gap-2.5 [&>section]:border-b [&>section]:border-line [&>section]:px-4 [&>section]:py-3 [&>section:last-child]:border-b-0">
      <section>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] text-ink2">{property ? "Property" : "Connection"}</p>
            {property ? (
              <Site site={siteOf(property)} wrap className="text-[13px] leading-5 font-semibold text-ink">
                {property.displayName}
              </Site>
            ) : (
              <p className="flex items-center gap-1.5 text-[13px] leading-5 font-semibold text-ink">
                <BrandIcon name="google" size={16} showTitle={false} />
                Google Search Console
              </p>
            )}
          </div>
          {onClose && (
            <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
              <X aria-hidden />
            </button>
          )}
        </div>
      </section>
      <section>
        {property && level && facts ? (
          <>
            <h2 className="flex items-center gap-1.5 font-semibold text-ink">
              <BrandIcon name="google" size={14} showTitle={false} />
              Search Console
            </h2>
            <Rows
              rows={[
                ["Type", property.type],
                ["Permission", <StatusMark key="level" tone={level.tone}>{level.label}</StatusMark>],
                ["Last Report Sync", facts.synced],
                ["Knowledge Base", facts.kb],
                ["Brand Voice", facts.voice],
              ]}
            />
            <p className="text-[11px] leading-4 text-ink2">
              {active
                ? "This is the property you are working on."
                : `To work on ${property.displayName}, choose it in the property picker at the top of the sidebar.`}
            </p>
          </>
        ) : (
          <>
            <h2 className="font-semibold text-ink">Connection</h2>
            <Rows
              rows={[
                ["Status", loading ? "Checking…" : connected ? "Connected" : "Not connected"],
                ["Properties", loading ? "…" : count],
              ]}
            />
            <p className="text-[11px] leading-4 text-ink2">{connected ? none : "RanknestAI reads clicks, impressions, CTR & position for your sites."}</p>
          </>
        )}
      </section>
      {property && isSubdomainSite(siteOf(property)) && <MainDomainOption key={property.siteUrl} property={property} />}
      {property && (
        <section>
          <h2 className="font-semibold text-ink">Actions</h2>
          <button type="button" onClick={onSync} disabled={syncing} aria-busy={syncing || undefined} className="rn-btn rn-btn-pri w-full">
            <RefreshCw aria-hidden className={syncing ? "animate-spin motion-reduce:animate-none" : ""} />
            {syncing ? "Syncing" : "Sync reports now"}
          </button>
          {active && (
            <>
              <Link href="/dashboard/performance" className="rn-btn w-full">
                Open Performance
              </Link>
              <Link href="/kb" className="rn-btn w-full">
                Open Knowledge Base
              </Link>
              <Link href="/brand-voice" className="rn-btn w-full">
                Open Brand Voice
              </Link>
            </>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * A subdomain site's option to also count its main domain's citations as its own (lib/geo/owns.ts). Off
 * until the user turns it on. It's about this site only: it never picks another one.
 */
function MainDomainOption({ property }: { property: GscProperty }) {
  const site = plainHost(siteOf(property));
  const main = mainDomainOf(site);
  const { option, save } = useSiteOption(property.siteUrl);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    setProblem(await save(on));
    setBusy(false);
  };
  return (
    <section aria-labelledby="main-domain-option">
      <h2 id="main-domain-option" className="font-semibold text-ink">
        AI citations
      </h2>
      <label className="flex cursor-pointer items-start gap-2 text-ink">
        <input type="checkbox" className="mt-0.5 size-3.5 shrink-0 accent-(--acc)" checked={!!option?.countMain} disabled={!option || busy} onChange={(e) => void change(e.target.checked)} />
        <span>Also count citations of {main} as this site&apos;s</span>
      </label>
      <p className="text-[11px] leading-4 text-ink2">
        {option?.countMain
          ? `AI Visibility, Mentions, AI Responses, Brand Performance, Query Fan-Out and the SERP Analyzer count ${site}, its subdomains and ${main} as this site, but not ${main}'s other subdomains. Saved reports keep the numbers they were saved with.`
          : `AI Visibility, Mentions, AI Responses, Brand Performance, Query Fan-Out and the SERP Analyzer count ${site} and its subdomains as this site, never ${main}. Saved reports keep the numbers they were saved with.`}
      </p>
      {problem && (
        <p role="alert" className="text-[11px] leading-4 text-danger">
          {problem}
        </p>
      )}
    </section>
  );
}
