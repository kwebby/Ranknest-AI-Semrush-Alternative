"use client";

import { useEffect, useRef, useState } from "react";
import { useProfile } from "@/components/providers/ProfileProvider";
import { StatusMark } from "@/components/v2/StatusMark";
import { localPicture } from "@/components/v2/shell/localPicture";
import { pictureUrl } from "@/lib/pictures/url";
import { Field, INPUT_CLASS } from "./primitives";
import { SettingsPage } from "./SettingsPage";
import { Button, Panel } from "./ui";

/**
 * Settings → Profile (/settings). It saves through useProfile().updateProfile, and the picture is inlined
 * as a data URL so it never leaves this machine. Beside the form, how the user appears with what
 * is typed so far.
 */

/**
 * The picture, or the user's first letter when there's none or it can't load. A picture on another
 * site comes through the app, so the page never contacts that site.
 */
function Picture({ src, letter, label, className }: { src: string; letter: string; label: string; className: string }) {
  const address = pictureUrl(src);
  // The address that failed, so a new picture gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  return address && failed !== address ? (
    // eslint-disable-next-line @next/next/no-img-element -- an uploaded picture, or one from the app's own route
    <img src={address} alt={label} onError={() => setFailed(address)} className={`shrink-0 border border-line2 object-cover ${className}`} />
  ) : (
    <span role="img" aria-label={label} className={`flex shrink-0 items-center justify-center border border-line2 bg-raise font-semibold text-ink2 ${className}`}>
      {letter}
    </span>
  );
}

export function ProfileSection() {
  const { profile, updateProfile } = useProfile();

  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [profileSaved, setProfileSaved] = useState(false);
  const [wrongType, setWrongType] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  // Copy the saved profile into the form once it is known. Deferred a microtask, like the
  // rest of Settings, so the first client paint matches the server HTML.
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setName(profile.name);
      setUsername(profile.username);
      setAvatarUrl(profile.avatarUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const letter = (name || username || "?").trim().charAt(0).toUpperCase() || "?";
  const changed = name !== profile.name || username !== profile.username || avatarUrl !== profile.avatarUrl;

  return (
    <SettingsPage title="Profile" description="How you appear in RanknestAI. Stored on this computer." meta="Stored on this computer">
      <div className="flex w-full max-w-[1160px] flex-wrap items-start gap-4">
        <form
          aria-label="Profile"
          onSubmit={(e) => {
            e.preventDefault();
            updateProfile({ name, username, avatarUrl });
            setProfileSaved(true);
            setTimeout(() => setProfileSaved(false), 2000);
          }}
          className="flex min-w-0 flex-[2_1_380px] flex-col gap-5 rounded-lg border border-line bg-panel px-6 py-5"
        >
          <div className="flex items-center gap-4">
            <Picture src={avatarUrl} letter={letter} label="Avatar" className="size-20 rounded-2xl text-[28px]" />
            <div className="flex min-w-0 flex-col items-start gap-1.5">
              <div>
                <h2 className="text-xs font-semibold text-ink">Profile picture</h2>
                <p className="text-xs text-ink2">Upload a square image (PNG/JPG). It stays in this browser.</p>
              </div>
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                tabIndex={-1}
                aria-hidden
                className="sr-only"
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  e.target.value = "";
                  if (!picked) return;
                  // Inlined as a data URL — profile pictures never leave this machine. Only the types the
                  // account button can show too.
                  const reader = new FileReader();
                  reader.onload = () => {
                    const next = String(reader.result);
                    setWrongType(!localPicture(next));
                    if (localPicture(next)) setAvatarUrl(next);
                  };
                  reader.readAsDataURL(picked);
                }}
              />
              <Button onClick={() => file.current?.click()}>Change profile picture</Button>
              {wrongType && (
                <p role="alert" className="text-xs text-ink">
                  <StatusMark tone="bad" wrap>
                    That picture can&apos;t be used. Choose a PNG, JPG, GIF or WebP image.
                  </StatusMark>
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr))]">
            <Field label="Full name">
              <input value={name} onChange={(e) => setName(e.target.value)} className={INPUT_CLASS} placeholder="Your name" />
            </Field>
            <Field label="Username">
              <input value={username} onChange={(e) => setUsername(e.target.value)} className={INPUT_CLASS} placeholder="username" />
            </Field>
          </div>

          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary">
              Save Profile
            </Button>
            {profileSaved && (
              <span role="status" className="text-xs text-ink">
                <StatusMark tone="ok">Saved</StatusMark>
              </span>
            )}
          </div>
        </form>

        <Panel
          title="How you appear"
          action={<span className="text-[11px] text-ink2">{changed ? "Not saved yet" : "As saved"}</span>}
          flush
          className="!w-auto min-w-0 flex-[1_1_260px]"
        >
          <div className="rounded-b-lg bg-bg px-5 py-7 [background-image:radial-gradient(var(--dots)_1px,transparent_1px)] [background-size:20px_20px]">
            <div className="flex items-center gap-2.5 rounded-[10px] border border-line2 bg-panel px-3 py-2.5">
              <Picture src={avatarUrl} letter={letter} label="Your picture" className="size-11 rounded-[10px] text-base" />
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink">{name.trim() || "Your name"}</p>
                <p className="truncate text-[11px] text-ink2">{username.trim() || "username"}</p>
              </div>
            </div>
          </div>
        </Panel>
      </div>
    </SettingsPage>
  );
}
