// Generated from bloom/Sources/OxyCore/LinkedClient.bloom by scripts/bloom.mjs; do not edit.
import { nonEmpty } from "./TokenLane.generated";

export type LinkedSync = { readonly kind: "install"; readonly _0: string } | { readonly kind: "clear" } | { readonly kind: "keep" };

export function linkedSync(parent: string | undefined, held: string | undefined): LinkedSync {
const $t0 = nonEmpty(parent);
if ($t0 != null) {
return (held === $t0) ? ({ kind: "keep" as const }) : { kind: "install" as const, _0: $t0 };
}
return (nonEmpty(held) != null) ? ({ kind: "clear" as const }) : ({ kind: "keep" as const });
}
