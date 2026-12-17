import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Context } from "hono";

type ByteRange = { start: number; end: number };

// Ignore malformed or multipart requests. Only a valid but unsatisfiable
// single range needs a 416 response.
function parseRange(header: string, size: number): ByteRange | "unsatisfiable" | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;

  if (!match[1]) {
    const length = Number(match[2]);
    if (!size || !length) return "unsatisfiable";
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(match[1]);
  if (match[2] && Number(match[2]) < start) return;
  if (start >= size) return "unsatisfiable";
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return { start, end };
}

/** Serve unchanged bytes. Stat the same file we stream, even if a live path is replaced. */
export async function sendFile(c: Context, path: string, contentType: string) {
  const file = await open(path, "r");
  let streaming = false;
  try {
    const { size } = await file.stat();
    c.header("Content-Type", contentType);
    c.header("Accept-Ranges", "bytes");
    // We issue no validators, so If-Range always falls back to the full file.
    const header = c.req.method === "GET" && c.req.header("If-Range") === undefined
      ? c.req.header("Range")
      : undefined;
    const range = header ? parseRange(header, size) : undefined;
    if (range === "unsatisfiable") {
      c.header("Content-Range", `bytes */${size}`);
      return c.body(null, 416);
    }

    const { start, end } = range ?? { start: 0, end: size - 1 };
    c.header("Content-Length", String(end - start + 1));
    if (range) c.header("Content-Range", `bytes ${start}-${end}/${size}`);
    if (c.req.method === "HEAD" || !size) return c.body(null, 200);

    // Keep at most one chunk queued on the Web stream for slow or paused clients.
    const stream = file.createReadStream({ start, end });
    const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } });
    const response = c.body(body, range ? 206 : 200);
    streaming = true;
    return response;
  } finally {
    // The read stream auto-closes its handle on completion or cancellation.
    if (!streaming) await file.close();
  }
}
