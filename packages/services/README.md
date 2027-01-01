# @oxy.so/services

Oxy account UI for Expo, React Native and React on the web. Version 18 restores the React entry points,
the Expo plugins and the iOS and Android modules from 15.4.0. The package still includes the assets,
resources and manifest used by clients on the 17.x line.

## React and Expo

Install Services 18 with `@oxy.so/core` 7.95.3 or later in the 7.x line. Apps using the Oxy Expo preset
need `@oxy.so/app-preset` 6.9.5 or later. Match the React and Expo peers in `package.json`. Existing
15.x apps can update when their other SDKs accept 18.x. Keep a single `OxyProvider` at the root with
the app's registered client ID. Open the existing account dialog from a child of that provider.

```tsx
import { useOxy } from '@oxy.so/services/ui';
import { Button } from 'react-native';

export function SignIn() {
  const { openAccountDialog } = useOxy();
  return <Button title="Sign in" onPress={() => openAccountDialog('signin')} />;
}
```

At the first sign-in step on a wide display, the photo panel shows a QR and, when available, its
short code. The code comes from the same request as the QR. It disappears when that request is
replaced or confirmed. A compact display keeps its single column and shows the short code when
the selected route is QR. The app never needs to start a second request or parse a QR link.

The `./ui`, `./ui/client`, `./ui/server`, `./runtime`, `./notifications`, `./screens` and
`./plugins/*` entry points are available again. A native app introducing these modules for the
first time needs a compatible native build.

## Existing Bloom clients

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
| `ui/OxyAccountUI` | the sign-in and sign-up screens and their models (`SignInFlow`, `SignUpFlow`) |
| `ui/OxyAccountSheet` | the app's one root (`OxyAccountSheet`): the sign-in dialog, the account center, `ProfileButton` and its menu |
| `ui/OxyAccountCenter` | "Manage your Oxy account" and its screens, over core's `OxyAccount.screens` |
| `ui/OxyFollow` | the follow buttons and the app's follow stores |
| `ui/OxyIllustrations` | the empty-state art (`bloom gen illustrations Resources/Illustrations --out ui/OxyIllustrations`) |
| `Resources/Localizable` | the strings, written from core's dictionaries by `bun run generate:bloom-strings` |

## Checks

From `packages/services`, run `bun run build` with the workspace dependencies built. The build
checks the icon fonts and verifies the packed entry points and declarations. Run `bun run test` for
the React suite. `bun run check:compat-expo-58` installs the packed workspaces in an isolated
consumer, checks its peers and types, renders the provider with Jest and bundles it for iOS.

The test command also builds the legacy sign-in models with the pinned Bloom compiler and compares what their checks
(`checks/OxyAccountUIChecks`) print with `checks/expected.txt`, holds the rules' numbers equal to
`@oxy.so/contracts`, and checks that `Resources/Localizable` matches core's dictionaries.
`checks/run-kotlin.sh` runs the same checks on Kotlin.

What was ported from the React package and how: [docs/bloom-migration.md](./docs/bloom-migration.md).
