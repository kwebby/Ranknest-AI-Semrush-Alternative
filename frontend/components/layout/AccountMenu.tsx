"use client";

import { useId, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Activity, Moon, Settings, Sun } from "lucide-react";
import { useProfile } from "@/components/providers/ProfileProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { pictureUrl } from "@/lib/pictures/url";
import { closeAndReturn, Popover } from "@/components/v2/shell/Popover";

/** The user's picture, or the first letter of their name. One on the web comes through the app (lib/pictures/url). */
function Avatar({ size, className }: { size: number; className: string }) {
  const { profile } = useProfile();
  const [broken, setBroken] = useState<string | null>(null);
  const picture = pictureUrl(profile.avatarUrl);
  const src = picture !== broken ? picture : null;
  if (src) {
    return <Image src={src} alt="" width={size} height={size} unoptimized onError={() => setBroken(src)} className={`shrink-0 object-cover ${className}`} style={{ width: size, height: size }} />;
  }
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center bg-tint font-semibold text-acc-ink ${className}`} style={{ width: size, height: size }}>
      {(profile.name.trim() || "R").slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The profile button at the end of the tab strip, and its menu. `version` is this build's. */
export function AccountMenu({ version }: { version: string }) {
  const { profile } = useProfile();
  const { theme, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const name = profile.name.trim() || "Your profile";
  const done = () => closeAndReturn(() => setOpen(false), button);
  const ThemeIcon = theme === "dark" ? Sun : Moon;

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={profile.name.trim() ? `Your profile: ${name}` : name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="wb-ibtn"
      >
        <Avatar size={24} className="rounded-[7px] text-xs" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="below-end" width={250} label="Your profile" id={menuId}>
        <div role="none" className="flex min-w-0 items-center gap-2.5 px-2.5 pt-2 pb-3">
          <Avatar size={32} className="rounded-[9px] text-sm" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{name}</span>
            <span className="truncate text-[11px] leading-4 text-ink2">{profile.username.trim() || "On this computer"}</span>
          </span>
        </div>
        <div role="separator" className="mb-1.5 h-px shrink-0 bg-line" />
        <Link role="menuitem" tabIndex={-1} href="/settings" prefetch={false} onClick={done} className="wb-item">
          <Settings aria-hidden className="size-4" />
          <span className="flex-1">Settings</span>
        </Link>
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={() => {
            toggleTheme();
            done();
          }}
          className="wb-item"
        >
          <ThemeIcon aria-hidden className="size-4" />
          <span className="flex-1">{theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}</span>
        </button>
        <Link role="menuitem" tabIndex={-1} href="/settings/system" prefetch={false} onClick={done} className="wb-item">
          <Activity aria-hidden className="size-4" />
          <span className="flex-1">System status</span>
          <span className="text-ink3">v{version}</span>
        </Link>
      </Popover>
    </>
  );
}
