import { useEffect } from "react";
import { AppShell } from "../components/AppShell.js";
import { useAuth } from "../lib/auth-context.js";
import { DashboardPage } from "./DashboardPage.js";

export function DashboardRoute() {
  const { session } = useAuth();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  return (
    <AppShell dashboard>
      {(remainingMinutes) => (
        <DashboardPage key={session?.activeWorkspace.id} remainingMinutes={remainingMinutes} />
      )}
    </AppShell>
  );
}
