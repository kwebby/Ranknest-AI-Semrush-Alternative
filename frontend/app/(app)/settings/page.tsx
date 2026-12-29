import { ProfileSection } from "@/components/settings/ProfileSection";

/**
 * /settings — Profile. The other sections have their own routes (see SettingsView.tsx);
 * old links to /settings land here, and old hash links are forwarded by SettingsShell.
 */
export default function SettingsPage() {
  return <ProfileSection />;
}
