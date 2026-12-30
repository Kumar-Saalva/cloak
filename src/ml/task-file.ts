/**
 * A `.task` file is a zip of models that are stored as they are. This takes one out, so that a model which is part
 * of another does not have to be shipped twice.
 */
export function stored(zip: Uint8Array<ArrayBuffer>, name: string): Uint8Array<ArrayBuffer> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The list of files is at the end, and its own end is marked.
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  let at = end < 0 ? 0 : view.getUint32(end + 16, true);
  for (let left = end < 0 ? 0 : view.getUint16(end + 10, true); left > 0; left--) {
    const [size, letters, extra, comment] = [20, 28, 30, 32].map((o, i) =>
      i ? view.getUint16(at + o, true) : view.getUint32(at + o, true),
    ) as [number, number, number, number];
    const file = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + letters));
    if (file === name && view.getUint16(at + 10, true) === 0) {
      const local = view.getUint32(at + 42, true);
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      return zip.slice(from, from + size);
    }
    at += 46 + letters + extra + comment;
  }
  throw new Error(`${name} is not in the model file`);
}
