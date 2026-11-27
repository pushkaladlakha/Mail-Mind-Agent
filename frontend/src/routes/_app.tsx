import { createFileRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { AppSidebar } from "@/components/AppSidebar";
import { AppTopbar } from "@/components/AppTopbar";
import { useAuth } from "@/hooks/useAuth";
import { useEffect } from "react";

export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  const { user, loading } = useAuth();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && !user) {
      navigate({ to: "/connect" });
    }
  }, [user, loading, navigate]);

  if (loading) {
    // Static by design: no pulsing or spinning while the session restores.
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background px-4 text-foreground">
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="editorial-wordmark">Mail Mind</span>
          <p className="text-sm text-muted-foreground">Opening your inbox…</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return null; // Will redirect in useEffect
  }

  if (path.replace(/\/$/, "") === "/dashboard") return <Outlet />;

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      <AppSidebar />
      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        <AppTopbar />
        <div className="flex-1 overflow-y-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
