import type { ReactNode } from "react";

// One named group of examples on a gallery page.
export function Sample({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="kit__sample">
      <h2 className="kit__name">{name}</h2>
      {children}
    </section>
  );
}
