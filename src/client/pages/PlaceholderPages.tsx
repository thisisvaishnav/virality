import { AppShell } from "../components/AppShell.js";
import { PublicHeader } from "../components/PublicHeader.js";

export function PublicStubPage({
  title,
  description
}: {
  title: string;
  description: string;
}) {
  return (
    <div>
      <PublicHeader />
      <main className="container" style={{ padding: "48px 0" }}>
        <section className="card stack-sm">
          <h1 style={{ margin: 0 }}>{title}</h1>
          <p className="muted" style={{ margin: 0 }}>
            {description}
          </p>
        </section>
      </main>
    </div>
  );
}

export function AppStubPage({
  title,
  description
}: {
  title: string;
  description: string;
}) {
  return (
    <AppShell>
      <section className="card stack-sm">
        <h1 style={{ margin: 0, fontSize: "1.5rem" }}>{title}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {description}
        </p>
      </section>
    </AppShell>
  );
}
