export function NotYet({ what }: { what: string }) {
  return <p className="muted">{what} is not available in this build yet.</p>;
}
