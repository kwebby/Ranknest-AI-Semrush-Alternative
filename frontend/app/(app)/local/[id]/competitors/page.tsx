import { redirect } from "next/navigation";
import { businessHref } from "@/components/local/href";

export const dynamic = "force-dynamic";

/** An older address (one business, one section): the tool now has its own page. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  // Keep every filter the old address had (keyword, stars …); only the business moves into the query.
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(await searchParams)) if (typeof value === "string" && name !== "business") kept[name] = value;
  redirect(businessHref(decodeURIComponent(id), "competitors", kept));
}
