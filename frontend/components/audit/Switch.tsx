"use client";

/** A switch for the audit settings. Its label is for screen readers: put the visible name next to it. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`inline-flex h-[18px] w-8 shrink-0 cursor-pointer rounded-full p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc motion-reduce:transition-none ${checked ? "bg-acc" : "bg-ink3"}`}
    >
      <span aria-hidden className={`size-3.5 rounded-full transition-transform motion-reduce:transition-none ${checked ? "translate-x-3.5 bg-on-acc" : "bg-panel"}`} />
    </button>
  );
}
