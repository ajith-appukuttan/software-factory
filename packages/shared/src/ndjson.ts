/**
 * Splits a byte/string stream into lines. Handles chunks that end mid-line and
 * caps line length so a misbehaving peer can't exhaust memory.
 */
export async function* readLines(stream: AsyncIterable<string | Uint8Array>, maxLine = 8 * 1024 * 1024): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line.trim()) yield line;
    }
    if (buf.length > maxLine) throw new Error(`line longer than ${maxLine} bytes`);
  }
  buf += decoder.decode();
  if (buf.trim()) yield buf;
}
