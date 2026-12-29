import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** The Ideas tab moved: ChatGPT's fan-out queries now live on their own page, GEO → Query Fan-Out. */
export default function Page() {
  redirect("/geo/query-fan-out");
}
