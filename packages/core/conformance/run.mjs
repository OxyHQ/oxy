// The conformance program on the TypeScript backend: run from a `bloomc build --lib` of core's Bloom package
// (run.sh builds it and copies this file there), on plain Node.
import { conformance } from './conformance/Conformance.js';

for (const line of await conformance()) console.log(line);
