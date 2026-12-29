"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { CODE, CodeBlock, CopyRow } from "./primitives";
import { Panel } from "./ui";

/**
 * Copy-paste reference for the three external entry points: the insert/sync webhook,
 * the daily cron endpoint, and the Google OAuth redirect URI.
 *
 * Every URL is built from `window.location.origin` (read after mount, so SSR and the
 * first client paint agree) — normally that's this computer, behind a proxy it's
 * the proxy's address, and either way the user can paste what they see.
 */

/** The page's parts, for the links under its heading. */
export const WEBHOOK_SECTIONS = [
  { id: "webhook-insert", label: "Insert / Sync Webhook" },
  { id: "webhook-cron", label: "Daily Cron (24h refresh)" },
  { id: "webhook-google", label: "Google OAuth Redirect URI" },
];

function Endpoint({ id, title, hint, children }: { id: string; title: ReactNode; hint: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex min-w-0 scroll-mt-[-44px] flex-col gap-3 rounded-lg border border-line bg-sunk p-4">
      <div>
        <h3 id={`${id}-title`} className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          {title}
        </h3>
        <p className="mt-0.5 text-[11px] leading-4 text-ink2">{hint}</p>
      </div>
      {children}
    </section>
  );
}

export function WebhooksCard() {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  // Until the page knows its own address, the rows show a placeholder, which never gets an icon.
  const base = origin || "http://localhost:7171";
  const site = origin || undefined;
  const webhookUrl = `${base}/api/webhooks/gsc`;
  const cronUrl = `${base}/api/cron`;
  const redirectUri = `${base}/api/gsc/auth/callback`;

  const bodyExample = `{
  "event": "insert",
  "property": "https://example.com/",
  "rows": [
    {
      "keys": ["seo software", "https://example.com/tools/seo"],
      "clicks": 120,
      "impressions": 4300,
      "ctr": 0.028,
      "position": 3.2
    }
  ]
}`;

  const curlExample = `curl -X POST "${webhookUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-SEOFY-Webhook-Secret: $WEBHOOK_SECRET" \\
  -d '{"event":"sync","property":"https://example.com/"}'`;

  return (
    <Panel
      title="Webhooks & Automation"
      description="Push data or trigger report syncs from external systems. Reports are also auto-refreshed every 24 hours by the cron endpoint below."
    >
      <div className="flex flex-col gap-4">
        <Endpoint
          id="webhook-insert"
          title="Insert / Sync Webhook"
          hint={
            <>
              <span className="font-semibold text-acc-ink">POST</span>, secured with the <code className={CODE}>X-SEOFY-Webhook-Secret</code> header
            </>
          }
        >
          <CopyRow label="Endpoint URL" value={webhookUrl} site={site} copyLabel="Copy the endpoint URL" />
          <div className="grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr))]">
            <CodeBlock label="Request body" value={bodyExample} copyLabel="Copy the request body" />
            <div className="flex min-w-0 flex-col gap-2">
              <CodeBlock label="Example (cURL)" value={curlExample} copyLabel="Copy the cURL example" />
              <p className="text-[11px] leading-[18px] text-ink2">
                <b className="font-semibold text-ink">event</b>: <code className={CODE}>insert</code> accepts Search-Analytics-shaped rows, then
                re-syncs. <code className={CODE}>sync</code> just refreshes the property. <b className="font-semibold text-ink">property</b> must
                be a connected siteUrl, such as <code className={`${CODE} whitespace-nowrap`}>https://example.com/</code> or <code className={`${CODE} whitespace-nowrap`}>sc-domain:example.com</code>.
              </p>
              <p className="text-[11px] leading-[18px] text-ink2">
                Set <code className={CODE}>WEBHOOK_SECRET</code> in <code className={CODE}>.env.local</code> to require the header.
              </p>
            </div>
          </div>
        </Endpoint>

        <Endpoint
          id="webhook-cron"
          title="Daily Cron (24h refresh)"
          hint={
            <>
              Re-syncs Search Console data and refreshes each site&apos;s knowledge base. Uses no AI and spends nothing: new pages are
              found by keywords until you refresh the knowledge base yourself.
            </>
          }
        >
          <CopyRow label="Cron endpoint" value={cronUrl} site={site} copyLabel="Copy the cron endpoint" />
          <CodeBlock
            label="Every night at 3, with cron (macOS and Linux)"
            copyLabel="Copy the cron line"
            value={`0 3 * * * curl -fsS -H "Authorization: Bearer <CRON_SECRET>" "${cronUrl}"`}
          />
          <p className="text-[11px] leading-[18px] text-ink2">
            A scheduler needs <code className={CODE}>CRON_SECRET</code>, which you choose in <code className={CODE}>.env.local</code>, sent as{" "}
            <code className={CODE}>Authorization: Bearer &lt;secret&gt;</code> or <code className={CODE}>?secret=</code>. Without it the
            endpoint answers 403.
          </p>
        </Endpoint>

        <Endpoint
          id="webhook-google"
          title={
            <>
              <BrandIcon name="google" size={18} showTitle={false} /> Google OAuth Redirect URI
            </>
          }
          hint={<>Add this to your Google Cloud OAuth client&apos;s authorized redirect URIs.</>}
        >
          <CopyRow label="Redirect URI" value={redirectUri} site={site} copyLabel="Copy the redirect URI" />
        </Endpoint>
      </div>
    </Panel>
  );
}
