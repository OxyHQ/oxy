# Terms and Privacy Policy change notice

Oxy publishes one unified [Terms & Conditions](https://oxy.so/transparency/legal/terms/)
and one [Privacy Policy](https://oxy.so/transparency/legal/privacy/) for the
account and every app and service. An existing account is told about a change 30
days before it applies to it (Terms §20.1), in the apps and by email. A new
account accepts the published version at sign-up.

Current version: **2026-12-02** (the documents' "Last updated" date).

## Where the facts live

| Fact | Place |
|---|---|
| Version, document URLs, 30-day period | `packages/contracts/src/client/termsNotice.ts` (code constants, never environment variables) |
| Per-account state | `account_terms_notices`, one row per account and version |
| Rules | `packages/api/src/services/termsNotice.service.ts` |
| Email copy / send job | `termsNotice.mail.ts` / `termsNoticeEmail.service.ts` |
| Banner | `<TermsNoticeBanner />`, `@oxy.so/services` |

`console_onboarding.terms_version` is a different thing: the Oxy Console terms a
person accepts before using the Console.

## State

A row holds `noticed_at`, `effective_at`, `dismissed_at`, `accepted_at` and
`email_sent_at`. No IP is stored.

- **Existing account.** The row is created the first time the notice is served in
  an app, or when the email job reaches the account, whichever comes first:
  `noticed_at` is that moment and `effective_at` is 30 days later. The in-app
  notice never depends on the email.
- **Email after in-app.** The job moves `effective_at` to at least 30 days after
  the send, so the email also gives a full period. It never moves it earlier, and
  every app shows the stored date.
- **New account.** `createPersonalAccount` (email sign-up and key registration)
  records `accepted_at` in the sign-up transaction. No banner, no email.
- **Who is told.** Active personal accounts on this server. Organizations, bots,
  agents, automated and federated accounts get `notice: null`.

## API and SDK

First-party user sessions only; third-party application tokens are refused.

| Route | Answer |
|---|---|
| `GET /users/me/terms-notice` | `{ notice }` with `version`, `termsUrl`, `privacyUrl`, `noticedAt`, `effectiveAt`, `dismissedAt`, `acceptedAt`; or `{ notice: null }` |
| `POST /users/me/terms-notice/dismiss` with `{ version }` | the updated state; `409` for a version that is not current |

`@oxy.so/core`: `oxy.termsNotice.get()` and `.dismiss(version)`.

`@oxy.so/services`: `<TermsNoticeBanner style? />` and `useTermsNotice()`. The
banner draws nothing unless the signed-in personal account has a notice that is
neither closed, accepted nor already in effect. Copy: `termsNotice.*` in core's
dictionaries (English and Spanish; other languages read English).

### Adding it to an app

1. Require `@oxy.so/services` >= 15.3.0, `@oxy.so/core` >= 7.74.0 and
   `@oxy.so/contracts` >= 7.16.0.
2. Render it once, inside `OxyProvider`, at the top of the app's signed-in
   content:

```tsx
import { TermsNoticeBanner } from '@oxy.so/services';

<TermsNoticeBanner style={{ margin: 8 }} />
```

In this repository it is in Accounts (`ScreenContentWrapper`), Console (the page
panel and the applications list) and Commons (the ID home). `auth.oxy.so` shows
only sign-in and authorization pages and does not mount it.

Apps in other repositories (Mention, Homiio, Noted, Inbox, Alia, Allo, Syra,
Peable's Orbit and the rest) each need those two steps.

## Sending the email

**Nothing sends it automatically.** No cron, startup hook or deploy step runs the
script; a person runs it once, after the apps show the banner.

```bash
# from packages/api, with the deployment's DATABASE_URL and mail relay
bun scripts/send-terms-notice-emails.ts --dry-run   # count and sample; no writes
bun scripts/send-terms-notice-emails.ts --confirm   # sends
```

Without `--dry-run` or `--confirm` it prints the usage and exits. Options for a
send: `--limit=N` (stop after N accounts) and `--batch-size=N` (default 100).

In production, run it as a one-off task of the API's task definition, which holds
the database and relay settings. Use `--dry-run` first:

```bash
SERVICE=$(aws --profile oxy --region us-west-2 ecs describe-services \
  --cluster oxy-cluster --services oxy-api --query 'services[0]' --output json)
aws --profile oxy --region us-west-2 ecs run-task \
  --cluster oxy-cluster --capacity-provider-strategy capacityProvider=oxy-ec2,weight=1 \
  --task-definition "$(jq -r .taskDefinition <<<"$SERVICE")" \
  --network-configuration "$(jq -c .networkConfiguration <<<"$SERVICE")" \
  --overrides '{"containerOverrides":[{"name":"oxy-api","command":["bun","run","packages/api/scripts/send-terms-notice-emails.ts","--dry-run"]}]}'
```

Replace `--dry-run` with `--confirm` to send. The API runs on EC2 capacity
providers, so the task takes no `--launch-type`. The output is in log group
`/oxy/ecs`, stream `oxy-api/oxy-api/<task id>`.

**Recipients.** Every account that is told (above), with an email address, not
suppressed for every sender (hard bounce, complaint or manual stop), not already
sent this version's email and not accepted at sign-up. An account's email is only
set after a code sent to it was entered, which is what makes it verified.

**Idempotent and resumable.** `email_sent_at` is written per account, under a row
lock, as each message is handed to the relay. A rerun or a concurrent run skips
it. A failed send leaves the account unsent; ten failures in a row stop the run.
A process killed between the relay accepting a message and the commit sends that
one message again.

Count of recipients, read-only (the same set the dry run counts):

```sql
select count(*) as accounts, count(distinct lower(btrim(u.email))) as addresses
from users u
left join account_terms_notices n
  on n.account_id = u.id and n.version = '2026-12-02'
left join email_suppressions s
  on s.user_id is null and s.address = lower(btrim(u.email))
 and (s.expires_at is null or s.expires_at > now())
where u.kind = 'personal' and u.type = 'local' and u.account_status = 'active'
  and btrim(coalesce(u.email, '')) like '%_@_%._%'
  and s.id is null
  and n.email_sent_at is null and n.accepted_at is null;
```

## Email template

Sent from `Oxy <noreply@oxy.so>` as plain text and HTML, in Spanish for an
account whose first English or Spanish language is Spanish, otherwise in English.
`{username}` is omitted from the greeting when the account has none.
`{effectiveDate}` is the account's date, in UTC.

### English

Subject: `We’re updating our Terms and Privacy Policy`

> Hi @{username},
>
> We have published one unified Terms & Conditions and one Privacy Policy for Oxy. Together they cover your Oxy account and Oxy’s apps and services, including Mention and Peable, and replace the separate documents.
>
> For your account, the changes take effect on {effectiveDate}. Until then, the terms you accepted before continue to apply.
>
> Terms & Conditions: https://oxy.so/transparency/legal/terms/
> Privacy Policy: https://oxy.so/transparency/legal/privacy/
> Mention annex of the Terms: https://oxy.so/transparency/legal/terms/#section-24
> Peable annex of the Terms: https://oxy.so/transparency/legal/terms/#section-25
> Peable section of the Privacy Policy: https://oxy.so/transparency/legal/privacy/#section-12
>
> You don’t need to do anything to accept them. If you keep using Oxy after {effectiveDate}, you accept the new version.
>
> If you don’t agree, you can object by writing to legal@oxy.so, or stop using Oxy and delete your account before that date: https://accounts.oxy.so/data (if you use Commons, delete it from the Commons app). Your rights about paid plans (Terms, section 11) are not affected, and Peable merchants can end the Peable annex before the change takes effect.
>
> Questions: legal@oxy.so.
>
> You are receiving this because you have an Oxy account. It is a notice about your account, not marketing.

### Español

Asunto: `Actualizamos nuestros Términos y la Política de privacidad`

> Hola, @{username}:
>
> Hemos publicado unos Términos y Condiciones unificados y una única Política de privacidad para Oxy. Juntos se aplican a tu cuenta de Oxy y a las aplicaciones y servicios de Oxy, incluidos Mention y Peable, y sustituyen a los documentos separados.
>
> Para tu cuenta, los cambios entran en vigor el {effectiveDate}. Hasta entonces siguen aplicándose los términos que aceptaste antes.
>
> Términos y Condiciones: https://oxy.so/transparency/legal/terms/
> Política de privacidad: https://oxy.so/transparency/legal/privacy/
> Anexo de Mention de los Términos: https://oxy.so/transparency/legal/terms/#section-24
> Anexo de Peable de los Términos: https://oxy.so/transparency/legal/terms/#section-25
> Sección de Peable de la Política de privacidad: https://oxy.so/transparency/legal/privacy/#section-12
>
> No tienes que hacer nada para aceptarlos. Si sigues usando Oxy después del {effectiveDate}, aceptas la nueva versión.
>
> Si no estás de acuerdo, puedes oponerte escribiendo a legal@oxy.so, o dejar de usar Oxy y eliminar tu cuenta antes de esa fecha: https://accounts.oxy.so/data (si usas Commons, elimínala desde la aplicación Commons). Tus derechos sobre los planes de pago (apartado 11 de los Términos) no cambian, y los comercios de Peable pueden poner fin al anexo de Peable antes de que el cambio entre en vigor.
>
> Preguntas: legal@oxy.so.
>
> Recibes este correo porque tienes una cuenta de Oxy. Es un aviso sobre tu cuenta, no publicidad.

## Publishing a later version

Change `OXY_TERMS_VERSION`, review the email copy and the banner, and release
contracts, core, services and the API. Every account without a row for the new
version is told again; old rows stay as the record.
