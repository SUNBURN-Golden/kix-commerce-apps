export function admissionLink({ rightsRef, eventId }: { rightsRef: string; eventId: string }) {
  return `/admission?${new URLSearchParams({ rightsRef, eventId })}`;
}
