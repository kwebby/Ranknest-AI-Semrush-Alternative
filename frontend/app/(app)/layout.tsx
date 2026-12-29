import "@/components/layout/shell.css";
import { CommandPalette } from "@/components/CommandPalette";
import { Onboarding } from "@/components/Onboarding";
import { ChatRunProvider } from "@/components/aichat/ChatRunProvider";
import { LostSiteNotice } from "@/components/layout/LostSiteNotice";
import { ShellPage } from "@/components/layout/ShellPage";
import { Sidebar } from "@/components/layout/Sidebar";
import { TabStrip } from "@/components/layout/TabStrip";
import { NotificationCenter } from "@/components/notifications/NotificationCenter";
import { BackupNotices } from "@/components/settings/BackupNotices";
import { StickyTableHeaders } from "@/components/ui/StickyTableHeaders";
import { RELEASES } from "@/lib/changelog";

/**
 * The app shell: the open tabs across the top, then the sidebar and the page, with the floating toolbar over the page. It's exactly as tall as the
 * window, and the window never scrolls (components/layout/shell.css).
 *
 * This layout persists across (app) navigation, so everything here keeps running between pages:
 *  - CommandPalette owns the ⌘K handler. Onboarding gates the first run.
 *  - ShellPage holds <main>, the toolbar and the Dock (quick note + mini chat), so a chat keeps
 *    streaming while the user moves on.
 *  - BackupNotices starts the backup scheduler on launch and shows the one-time "restored" banner
 *    after a restore; otherwise it renders nothing. `wb-notice` moves the banner below the tabs.
 *  - LostSiteNotice says when the picker had to move off the user's site.
 *  - NotificationCenter is the notification layer: it polls the due reminders and finished
 *    scheduled tasks every minute (which also arms the schedule ticker) and shows them as toasts,
 *    in the bell's list, and as system notifications.
 *
 * ChatRunProvider wraps the whole shell because three surfaces show ONE AI chat conversation:
 * the AI chat page, the Dock's mini chat and the dashboard's prompt-box hand-off. It holds the
 * conversation and follows the server-side run (lib/ai/agent), and on launch reattaches
 * to a run that is still working, so a reload or a page change never loses a reply.
 *
 * The shell is a grid with a fixed place for each part. Everything after ShellPage floats over the
 * window, so it takes no place in the grid.
 *
 * The version is this build's newest release, read here on the server so the whole changelog isn't
 * sent to every page.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const version = RELEASES[0]?.version ?? "";
  return (
    <ChatRunProvider>
      <div className="wb-shell">
        <TabStrip version={version} />
        <Sidebar version={version} />
        <ShellPage>{children}</ShellPage>
        <CommandPalette />
        <Onboarding />
        <div className="wb-notice contents">
          <LostSiteNotice />
          <BackupNotices />
        </div>
        <NotificationCenter />
        <StickyTableHeaders />
      </div>
    </ChatRunProvider>
  );
}
