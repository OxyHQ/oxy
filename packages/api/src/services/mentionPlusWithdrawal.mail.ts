import { htmlPage, sendSystem } from './accountEmail.mail';

const copy = {
  ar: ['تأكيد استلام طلب الانسحاب من عقد {product}', 'تم استلام طلب الانسحاب في', 'مرجع الاشتراك'],
  bn: ['{product} চুক্তি প্রত্যাহারের প্রাপ্তিস্বীকার', 'প্রত্যাহারের অনুরোধ পেয়েছি', 'সাবস্ক্রিপশন রেফারেন্স'],
  ca: [
    'Justificant de desistiment del contracte de {product}',
    'Hem rebut el desistiment el',
    'Referència de la subscripció',
  ],
  de: [
    'Eingangsbestätigung zum Widerruf von {product}',
    'Widerruf eingegangen am',
    'Abonnementreferenz',
  ],
  en: [
    '{product} withdrawal acknowledgement',
    'We received your request to withdraw from your {product} contract on',
    'Subscription reference',
  ],
  es: [
    'Acuse de recibo del desistimiento del contrato de {product}',
    'Hemos recibido el desistimiento el',
    'Referencia de la suscripción',
  ],
  fr: [
    'Accusé de réception de la rétractation du contrat {product}',
    'Rétractation reçue le',
    'Référence de l’abonnement',
  ],
  hi: ['{product} अनुबंध से हटने की पावती', 'अनुबंध से हटने का अनुरोध मिला', 'सदस्यता संदर्भ'],
  id: [
    'Tanda terima penarikan diri dari kontrak {product}',
    'Permintaan penarikan diri diterima pada',
    'Referensi langganan',
  ],
  it: [
    'Conferma di ricezione del recesso dal contratto {product}',
    'Recesso ricevuto il',
    'Riferimento dell’abbonamento',
  ],
  ja: ['{product}の契約撤回の受領確認', '撤回受付日時', 'サブスクリプション参照番号'],
  pt: [
    'Comprovante de recebimento da desistência do contrato do {product}',
    'Desistência recebida em',
    'Referência da assinatura',
  ],
  ru: ['Подтверждение получения отказа от договора {product}', 'Отказ получен', 'Номер подписки'],
  tr: [
    '{product} sözleşmesinden cayma bildirimi alındı',
    'Cayma bildirimi alındı',
    'Abonelik referansı',
  ],
  zh: ['{product} 合同撤回确认', '已收到合同撤回申请', '订阅编号'],
} as const;

/**
 * The acknowledgement of a withdrawal from a standalone Plus (`{product}` is its name: "Mention
 * Plus", "Allo Plus"), in the account's first language the copy holds, else English.
 */
export async function sendMentionPlusWithdrawalAcknowledgement(
  to: string,
  languages: readonly string[],
  withdrawal: { requestedAt: Date; sourceId: string },
  product = 'Mention Plus',
): Promise<void> {
  const language =
    languages
      .map((tag) => tag.split('-')[0].toLowerCase())
      .find((tag): tag is keyof typeof copy => Object.hasOwn(copy, tag)) ?? 'en';
  const [subject, received, reference] = copy[language].map((line) =>
    line.replace('{product}', product),
  );
  const lines = [
    `${received} ${withdrawal.requestedAt.toISOString()} (UTC).`,
    `${reference}: ${withdrawal.sourceId}`,
  ];
  await sendSystem({ to, subject, text: lines.join('\n\n'), html: htmlPage(lines) });
}
