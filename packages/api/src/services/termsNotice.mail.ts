/**
 * The email that gives an existing account its advance notice of the single
 * Terms of Service (one set for all Oxy services, no per-app annexes) and the Privacy
 * Policy, in English or Spanish. A notice about the account,
 * not marketing: it does not depend on any email preference.
 *
 * The copy is reproduced in `docs/auth/terms-change-notice.md`; change both.
 */

import { OXY_PRIVACY_URL, OXY_TERMS_URL } from '@oxy.so/contracts';
import { escapeHtml, htmlPage } from './accountEmail.mail';

export const TERMS_NOTICE_CONTACT = 'legal@oxy.so';
const ACCOUNT_DATA_URL = 'https://accounts.oxy.so/data';

export type TermsNoticeLanguage = 'en' | 'es';

/** The first of the account's languages the email is written in, else English. */
export function termsNoticeLanguage(languages: readonly string[]): TermsNoticeLanguage {
  for (const tag of languages) {
    const language = tag.split('-')[0].toLowerCase();
    if (language === 'en' || language === 'es') return language;
  }
  return 'en';
}

const LINKS = [
  OXY_TERMS_URL,
  OXY_PRIVACY_URL,
  `${OXY_TERMS_URL}#section-24`,
  `${OXY_TERMS_URL}#section-25`,
  `${OXY_PRIVACY_URL}#section-12`,
] as const;

interface Copy {
  locale: string;
  subject: string;
  greeting: (username: string | null) => string;
  body: (date: string) => string[];
  /** One label per entry of `LINKS`, in order. */
  links: readonly [string, string, string, string, string];
  closing: (date: string) => string[];
}

const COPY: Record<TermsNoticeLanguage, Copy> = {
  en: {
    locale: 'en-US',
    subject: 'We’re updating our Terms and Privacy Policy',
    greeting: (username) => (username ? `Hi @${username},` : 'Hi,'),
    body: (date) => [
      'Oxy now has one set of Terms of Service for all Oxy services, and one Privacy Policy. We have merged everything into them: the Terms no longer have a separate annex for each app. Together they cover your Oxy account and every Oxy app and service, including Mention and Peable, and replace the separate documents.',
      `For your account, the changes take effect on ${date}. Until then, the terms you accepted before continue to apply.`,
    ],
    links: [
      'Terms of Service',
      'Privacy Policy',
      'Terms of Service, section 23: federation, recommendations, badges and paid promotion',
      'Terms of Service, section 24: payments for merchants and wallets',
      'Peable section of the Privacy Policy',
    ],
    closing: (date) => [
      `You don’t need to do anything to accept them. If you keep using Oxy after ${date}, you accept the new version.`,
      `If you don’t agree, you can object by writing to ${TERMS_NOTICE_CONTACT}, or stop using Oxy and delete your account before that date: ${ACCOUNT_DATA_URL} (if you use Commons, delete it from the Commons app). Your rights about paid plans (Terms, section 11) are not affected, and merchants that accept payments through Peable can end their merchant account before the change takes effect (Terms of Service, section 24.12).`,
      `Questions: ${TERMS_NOTICE_CONTACT}.`,
      'You are receiving this because you have an Oxy account. It is a notice about your account, not marketing.',
    ],
  },
  es: {
    locale: 'es-ES',
    subject: 'Actualizamos nuestros Términos y la Política de privacidad',
    greeting: (username) => (username ? `Hola, @${username}:` : 'Hola:'),
    body: (date) => [
      'Oxy ahora tiene unos únicos Términos del Servicio para todos los servicios de Oxy, y una única Política de privacidad. Lo hemos unificado todo: los Términos ya no tienen un anexo para cada aplicación. Juntos se aplican a tu cuenta de Oxy y a todas las aplicaciones y servicios de Oxy, incluidos Mention y Peable, y sustituyen a los documentos separados.',
      `Para tu cuenta, los cambios entran en vigor el ${date}. Hasta entonces siguen aplicándose los términos que aceptaste antes.`,
    ],
    links: [
      'Términos del Servicio',
      'Política de privacidad',
      'Términos del Servicio, sección 23: federación, recomendaciones, insignias y promoción de pago',
      'Términos del Servicio, sección 24: pagos para comercios y carteras',
      'Sección de Peable de la Política de privacidad',
    ],
    closing: (date) => [
      `No tienes que hacer nada para aceptarlos. Si sigues usando Oxy después del ${date}, aceptas la nueva versión.`,
      `Si no estás de acuerdo, puedes oponerte escribiendo a ${TERMS_NOTICE_CONTACT}, o dejar de usar Oxy y eliminar tu cuenta antes de esa fecha: ${ACCOUNT_DATA_URL} (si usas Commons, elimínala desde la aplicación Commons). Tus derechos sobre los planes de pago (apartado 11 de los Términos) no cambian, y los comercios que aceptan pagos con Peable pueden cerrar su cuenta de comercio antes de que el cambio entre en vigor (Términos del Servicio, sección 24.12).`,
      `Preguntas: ${TERMS_NOTICE_CONTACT}.`,
      'Recibes este correo porque tienes una cuenta de Oxy. Es un aviso sobre tu cuenta, no publicidad.',
    ],
  },
};

const anchor = (url: string, label: string) =>
  `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;

export interface TermsNoticeMail {
  subject: string;
  text: string;
  html: string;
}

export function renderTermsNoticeEmail(input: {
  language: TermsNoticeLanguage;
  username: string | null;
  effectiveAt: Date;
}): TermsNoticeMail {
  const copy = COPY[input.language];
  const date = new Intl.DateTimeFormat(copy.locale, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(input.effectiveAt);
  const greeting = copy.greeting(input.username);
  const body = copy.body(date);
  const closing = copy.closing(date);

  const text = [
    greeting,
    ...body,
    LINKS.map((url, index) => `${copy.links[index]}: ${url}`).join('\n'),
    ...closing,
  ].join('\n\n');

  // The link paragraphs are marked with a token `htmlPage` does not escape, then
  // replaced by their anchors.
  const html = LINKS.reduce(
    (page, url, index) => page.replace(`{{link${index}}}`, () => anchor(url, copy.links[index])),
    htmlPage([greeting, ...body, ...LINKS.map((_, index) => `{{link${index}}}`), ...closing]),
  ).replaceAll(ACCOUNT_DATA_URL, () => anchor(ACCOUNT_DATA_URL, ACCOUNT_DATA_URL));

  return { subject: copy.subject, text, html };
}
