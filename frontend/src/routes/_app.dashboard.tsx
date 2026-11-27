import { createFileRoute } from "@tanstack/react-router";
import { TriageWorkspace } from "@/components/TriageWorkspace";

export const Route = createFileRoute("/_app/dashboard")({
  ssr: false,
  head: () => ({ meta: [{ title: "Inbox · Mail Mind" }] }),
  component: TriageWorkspace,
});
