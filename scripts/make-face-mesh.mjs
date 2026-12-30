// Turns MediaPipe's canonical face (Apache-2.0) into src/pipeline/face-mesh.json: corner positions in
// centimetres (x to the right of the picture, y up, z towards the camera) and triangles.
// Usage: node scripts/make-face-mesh.mjs canonical_face_model.obj
import { readFileSync, writeFileSync } from 'node:fs';
const lines = readFileSync(process.argv[2], 'utf8').split('\n');
const numbers = (l) => l.trim().split(/\s+/).slice(1);
const points = lines
  .filter((l) => l.startsWith('v '))
  .flatMap((l) => numbers(l).map((v) => +(+v).toFixed(3)));
const triangles = lines
  .filter((l) => l.startsWith('f '))
  .flatMap((l) => numbers(l).map((v) => parseInt(v) - 1));
writeFileSync('src/pipeline/face-mesh.json', JSON.stringify({ points, triangles }) + '\n');
