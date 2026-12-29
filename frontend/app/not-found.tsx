import Link from "next/link";
import { FileX2 } from "lucide-react";
import { BrandMark } from "@/components/ui/BrandMark";

/** Any address the app doesn't have, such as an old link or a mistyped one. */
export default function NotFound() {
  return (
    <main className="flex h-dvh flex-col items-center overflow-y-auto bg-bg px-6 py-8">
      <div className="my-auto flex w-full max-w-[440px] flex-col items-center gap-6">
        <BrandMark size={40} />
        <section aria-labelledby="missing-title" className="flex w-full flex-col items-center gap-2 rounded-[14px] border border-line bg-panel p-8 text-center">
          <FileX2 aria-hidden className="size-7 text-ink3" />
          <h1 id="missing-title" className="text-base font-semibold text-ink">
            This page isn’t here
          </h1>
          <p className="text-xs leading-[18px] text-ink2">The link may be old, or the address may have a typo.</p>
          <Link href="/dashboard" className="rn-btn rn-btn-pri mt-2">
            Go to Dashboard
          </Link>
        </section>
      </div>
    </main>
  );
}
