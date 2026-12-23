import type { ApiError } from './kernel.ts';

/** How long a file of cases or results may take to arrive. */
export const READ_MS = 10 * 60_000;

/**
 * Reads the body of a request, and stops once it is over `max` bytes or takes longer than `ms`. A content-length can be
 * missing or untrue, so the bytes are counted too. Call it outside a transaction: a sender can take its time.
 */
export async function readBody<T>(
  request: Request,
  read: (body: Pick<Response, 'json' | 'text' | 'formData'>) => Promise<T>,
  { max, tooLarge, unreadable, ms }: { max: number; tooLarge: ApiError; unreadable: ApiError; ms?: number },
): Promise<T> {
  if (Number(request.headers.get('content-length') ?? 0) > max) throw tooLarge;
  let seen = 0;
  const counted = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        seen += chunk.byteLength;
        if (seen > max) out.error(tooLarge);
        else out.enqueue(chunk);
      },
    }),
    { signal: ms ? AbortSignal.timeout(ms) : undefined },
  );
  const type = request.headers.get('content-type');
  // Not every browser lets a page read the body of its own request as a stream, and the preview runs there.
  return read(counted ? new Response(counted, { headers: type ? { 'content-type': type } : {} }) : request).catch(
    () => {
      throw seen > max ? tooLarge : unreadable;
    },
  );
}
