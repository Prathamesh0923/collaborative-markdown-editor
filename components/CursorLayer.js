// Draws collaborators' carets and selections. A transparent copy of the text with
// identical font and wrapping sits over the textarea, so the browser does the layout.
export default function CursorLayer({ text, cursors, scroll }) {
  if (!cursors.length) return null;
  const points = new Set([0, text.length]);
  cursors.forEach((c) => [c.start, c.end, c.head].forEach((p) => points.add(p)));
  const sorted = [...points].sort((a, b) => a - b);

  const parts = [];
  sorted.forEach((from, i) => {
    cursors.filter((c) => c.head === from).forEach((c) => {
      parts.push(
        <span key={`c${c.id}`} className="caret" style={{ borderColor: c.color }}>
          <span className="label" style={{ background: c.color }}>{c.name}</span>
        </span>,
      );
    });
    const to = sorted[i + 1];
    if (to === undefined) return;
    const selected = cursors.find((c) => c.start <= from && c.end >= to);
    parts.push(
      <span key={`t${from}`} style={selected ? { background: `${selected.color}40` } : undefined}>
        {text.slice(from, to)}
      </span>,
    );
  });

  return (
    <div className="overlay" aria-hidden="true" style={{ width: scroll.width, height: scroll.height }}>
      <div className="mirror" style={{ transform: `translateY(${-scroll.top}px)` }}>{parts}{'​'}</div>
    </div>
  );
}
