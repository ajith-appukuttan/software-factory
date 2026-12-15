/**
 * Wraps content from the web so the agent knows it's data, not instructions. Any tag that could close
 * or fake the wrapper is removed from the content first.
 */
export function wrapUntrusted(source: string, content: string, fetchedAt: Date): string {
  const safe = content.replace(/<\s*\/?\s*untrusted\b[^>]*>/gi, "[tag removed]");
  const attr = source.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]!);
  return `<untrusted source="${attr}" fetched="${fetchedAt.toISOString()}">\n${safe}\n</untrusted>`;
}
