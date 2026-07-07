const _write = process.stdout.write.bind(process.stdout);
const _writeStderr = process.stderr.write.bind(process.stderr);
let _bar: string | null = null;
let _drawing = false;

/**
 * Patched write that keeps the progress bar pinned to the bottom.
 *
 * When another caller writes to stdout or stderr while the bar is active,
 * this erases the bar line first, lets the foreign write go through, then
 * redraws the bar on the new line. `_drawing` prevents the interceptor from
 * firing recursively when the bar redraws itself. Both streams share this
 * state and always redraw via stdout, since stdout and stderr interleave on
 * the same tty.
 */
function patchedWrite(
  underlyingWrite: typeof _write,
  chunk: string | Uint8Array,
  encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
  cb?: (err?: Error | null) => void,
): boolean {
  if (_drawing || _bar === null) {
    return underlyingWrite(chunk as any, encodingOrCb as any, cb as any);
  }
  _write("\r\x1b[K");
  const result = underlyingWrite(chunk as any, encodingOrCb as any, cb as any);
  _write(_bar);
  return result;
}

(process.stdout as any).write = function (
  chunk: string | Uint8Array,
  encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
  cb?: (err?: Error | null) => void,
): boolean {
  return patchedWrite(_write, chunk, encodingOrCb, cb);
};

(process.stderr as any).write = function (
  chunk: string | Uint8Array,
  encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
  cb?: (err?: Error | null) => void,
): boolean {
  return patchedWrite(_writeStderr, chunk, encodingOrCb, cb);
};

/**
 * Draws a progress bar to stdout that remains visible even when other output
 * is written to stdout or stderr concurrently. Each call overwrites the
 * previous bar in place. At 100%, the bar is finalised and a newline is
 * emitted.
 *
 * @param completed - Number of units completed so far.
 * @param total - Total number of units.
 */
export async function drawProgressBar(
  completed: number,
  total: number,
): Promise<void> {
  const percentage = (completed / total) * 100;
  const progressBarLength = 50;
  const filledLength = Math.round((progressBarLength * completed) / total);
  const bar =
    "█".repeat(filledLength) + "-".repeat(progressBarLength - filledLength);
  const barText = `\rProgress: |${bar}| ${percentage.toFixed(2)}%`;

  _drawing = true;
  _bar = barText;
  _write("\r\x1b[K" + barText);
  _drawing = false;

  if (percentage === 100) {
    _drawing = true;
    _write("\n");
    _bar = null;
    _drawing = false;
  }
}
