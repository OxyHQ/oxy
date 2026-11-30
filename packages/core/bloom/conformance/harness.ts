// The conformance program on the TypeScript backend (bloomc's output, bundled by run.sh).
import { conformance } from '../Sources/Conformance/Conformance.bloom';

for (const line of await conformance()) console.log(line);
