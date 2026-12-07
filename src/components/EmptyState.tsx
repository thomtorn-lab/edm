import type { ReactNode } from "react";

export default function EmptyState({ title, hint, children }: { title: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 border-b border-border py-12">
      <p className="text-sm font-semibold text-text-primary">{title}</p>
      {hint && <p className="text-sm text-text-secondary">{hint}</p>}
      {children && <div className="mt-3 w-full">{children}</div>}
    </div>
  );
}
