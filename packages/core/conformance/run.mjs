// The conformance program on the TypeScript backend: run from a `bloomc build --lib` of core's Bloom package
// (run.sh stages it and copies this file there), on plain Node.
import { conformance } from './conformance/Conformance/Conformance.js';

for (const line of await conformance()) console.log(line);
