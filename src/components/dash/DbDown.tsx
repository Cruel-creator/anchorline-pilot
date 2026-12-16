import { PageShell } from "./ui";

export function DbDown({ title }: { title: string }) {
  return (
    <PageShell title={title} asOf={new Date()}>
      <p role="status" className="rounded-md border border-amber-300 bg-warn-soft px-4 py-3 text-sm text-warn">
        Data is temporarily unavailable. The bot keeps running on its own; this page will fill in on the next refresh.
      </p>
    </PageShell>
  );
}
