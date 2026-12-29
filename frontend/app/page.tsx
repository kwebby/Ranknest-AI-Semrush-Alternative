import { redirect } from "next/navigation";

/** The app boots into the dashboard (the shell lives in app/(app)). */
export default function Home() {
  redirect("/dashboard");
}
