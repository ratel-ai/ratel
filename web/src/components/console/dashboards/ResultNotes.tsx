/** What a reader must know of the rows of an RQL query, under its chart or its table. */
export function ResultNotes({ notes }: { notes: readonly string[] }) {
  return notes.map((note) => (
    <p key={note} className="shrink-0 text-xs text-fg-subtle">
      {note}
    </p>
  ));
}
