import "./SkeletonLines.css";

// The shape of text that is still loading (DESIGN.md, "Empty, loading and error
// states"). Hidden from a screen reader: the list or section around it carries
// aria-busy. It does not move. SkeletonRows is the old tables' version.

export function SkeletonLines({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton-lines" aria-hidden="true">
      {Array.from({ length: lines }, (_, line) => (
        <span key={line} className="skeleton-lines__line" />
      ))}
    </div>
  );
}
