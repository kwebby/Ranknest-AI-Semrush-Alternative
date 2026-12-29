import { SettingsShell } from "@/components/settings/SettingsShell";

/** Every /settings/* page. The shell forwards links to the old single page and draws nothing itself. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <SettingsShell>{children}</SettingsShell>;
}
