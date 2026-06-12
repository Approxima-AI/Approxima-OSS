import { redirect } from "next/navigation";

// The self-hosted version has no landing page or login — the dashboard IS the app.
export default function Home() {
  redirect("/suites");
}
