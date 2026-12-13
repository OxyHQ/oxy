# @oxy.so/services

Oxy's account UI as a Bloom package (`bloom.json`): sign-in and sign-up, the account dialog and menu
(`OxyAccountSheet`, `ProfileButton`), the account center ("Manage your Oxy account") and the follow buttons,
written once in Bloom and drawn on the web (DOM), Android (Kotlin + Compose) and iOS (Swift + SwiftUI).

It holds no JavaScript: since 17.0.0 the package ships only the Bloom package (`bloom.json`, `ui/`, `Resources/`).
A React or Expo app stays on `@oxy.so/services` 15.x from npm until it is on Bloom.

## Use

A Bloom app names it in its `bloom.json`, by path to oxy's checkout or to the npm package:

```jsonc
"dependencies": {
  "OxyCore": { "path": "../../../oxy/packages/core" },
  "OxyServices": { "path": "../../../oxy/packages/services" }
}
```

and opens the account UI from its root with `OxyAccountSheet`. The session, the account and its calls are
core's (`@oxy.so/core`, its `OxyHost` and `OxyCore` Bloom modules), which this package reads at `../core`.

## Modules

| Module | What |
| --- | --- |
| `ui/OxyAccountUI` | the sign-in and sign-up screens and their models (`SignInFlow`, `SignUpFlow`, `AccountFlow`) |
| `ui/OxyAccountSheet` | the app's one root (`OxyAccountSheet`): the sign-in dialog, the account center, `ProfileButton` and its menu |
| `ui/OxyAccountCenter` | "Manage your Oxy account" and its screens, over core's `OxyAccount.screens` |
| `ui/OxyFollow` | the follow buttons and the app's follow stores |
| `ui/OxyIllustrations` | the empty-state art (`bloom gen illustrations Resources/Illustrations --out ui/OxyIllustrations`) |
| `Resources/Localizable` | the strings, written from core's dictionaries by `bun run generate:bloom-strings` |

## Checks

`bun run test` builds the sign-in models with the pinned Bloom compiler and compares what their checks
(`checks/OxyAccountUIChecks`) print with `checks/expected.txt`, holds the rules' numbers equal to
`@oxy.so/contracts`, and checks that `Resources/Localizable` matches core's dictionaries.
`checks/run-kotlin.sh` runs the same checks on Kotlin.

What was ported from the React package and how: [docs/bloom-migration.md](./docs/bloom-migration.md).
