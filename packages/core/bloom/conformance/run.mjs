// The conformance program on the TypeScript backend: run from a `bloomc build --lib` of bloom/
// (run.sh copies it there), on plain Node.
import { conformance } from './Sources/Conformance/Conformance.js';

for (const line of await conformance()) console.log(line);
