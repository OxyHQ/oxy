{
  "name": "{{APP_SLUG}}",
  "version": "0.1.0",
  "private": true,
  "workspaces": [
    "packages/shared-types",
    "packages/frontend"{{#backend}},
    "packages/backend"{{/backend}}
  ],
  "scripts": {
    "dev:frontend": "bun run --cwd packages/frontend start",
    "build:shared-types": "bun run --cwd packages/shared-types build",
    "build:frontend": "bun run --cwd packages/frontend export:web",
    "lint": "bun run --cwd packages/frontend lint",
    "typecheck": "bun run --cwd packages/frontend typecheck{{#backend}} && bun run --cwd packages/backend typecheck{{/backend}}",{{#language}}
    "test": "bun run --cwd packages/frontend test",{{/language}}
    "check": "bun run validate:agents-md && bun run lint && bun run typecheck{{#language}} && bun run test{{/language}}",
    "prepare": "node scripts/install-git-hooks.mjs || true",
    "verify": "bun scripts/pre-push.mjs --all",
    "verify:fast": "bun run --cwd packages/frontend lint",
    "validate:agents-md": "bun ./scripts/check-agents-md-size.mjs && bun ./scripts/test-check-agents-md-size.mjs",
    "postinstall": "bun run build:shared-types"{{#backend}},
    "dev:backend": "bun run --cwd packages/backend dev",
    "build:backend": "bun run --cwd packages/backend build",
    "db:generate": "bun run --cwd packages/backend db:generate",
    "db:migrate": "bun run --cwd packages/backend db:migrate",
    "build": "bun run build:shared-types && bun run build:backend"{{/backend}}
  },
  "overrides": {
    "@oxy.so/core": "{{v.oxyCore}}",
    "@oxy.so/bloom": "{{v.oxyBloom}}"{{^language}},
    "lightningcss": "{{v.lightningcss}}",
    "lightningcss-linux-x64-gnu": "{{v.lightningcss}}",
    "lightningcss-linux-x64-musl": "{{v.lightningcss}}"{{/language}}
  },
  "resolutions": {
    "@oxy.so/core": "{{v.oxyCore}}",
    "@oxy.so/bloom": "{{v.oxyBloom}}"{{^language}},
    "lightningcss": "{{v.lightningcss}}",
    "lightningcss-linux-x64-gnu": "{{v.lightningcss}}",
    "lightningcss-linux-x64-musl": "{{v.lightningcss}}"{{/language}}
  }
}
