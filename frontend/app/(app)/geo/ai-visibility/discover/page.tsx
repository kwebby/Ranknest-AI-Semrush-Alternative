import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * The Discover tab became Mentions: old links (the chat's, the Brain's, a bookmark) land there with
 * their query (`?tab=`, `?target=`) intact.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) sp.append(key, v);
  }
  const query = sp.toString();
  redirect(query ? `/geo/ai-visibility/mentions?${query}` : "/geo/ai-visibility/mentions");
}
