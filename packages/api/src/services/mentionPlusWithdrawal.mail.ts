import { htmlPage, sendSystem } from './accountEmail.mail';

const copy = {
  ar: [
    'تأكيد استلام طلب الانسحاب من عقد Mention Plus',
    'تم استلام طلب الانسحاب في',
    'مرجع الاشتراك',
  ],
  bn: ['Mention Plus চুক্তি প্রত্যাহারের প্রাপ্তিস্বীকার', 'প্রত্যাহারের অনুরোধ পেয়েছি', 'সাবস্ক্রিপশন রেফারেন্স'],
  ca: [
    'Justificant de desistiment del contracte de Mention Plus',
    'Hem rebut el desistiment el',
    'Referència de la subscripció',
  ],
  de: [
    'Eingangsbestätigung zum Widerruf von Mention Plus',
    'Widerruf eingegangen am',
    'Abonnementreferenz',
  ],
  en: [
    'Mention Plus withdrawal acknowledgement',
    'We received your request to withdraw from your Mention Plus contract on',
    'Subscription reference',
  ],
  es: [
    'Acuse de recibo del desistimiento del contrato de Mention Plus',
    'Hemos recibido el desistimiento el',
    'Referencia de la suscripción',
  ],
  fr: [
    'Accusé de réception de la rétractation du contrat Mention Plus',
    'Rétractation reçue le',
    'Référence de l’abonnement',
  ],
  hi: ['Mention Plus अनुबंध से हटने की पावती', 'अनुबंध से हटने का अनुरोध मिला', 'सदस्यता संदर्भ'],
  id: [
    'Tanda terima penarikan diri dari kontrak Mention Plus',
    'Permintaan penarikan diri diterima pada',
    'Referensi langganan',
  ],
  it: [
    'Conferma di ricezione del recesso dal contratto Mention Plus',
    'Recesso ricevuto il',
    'Riferimento dell’abbonamento',
  ],
  ja: ['Mention Plusの契約撤回の受領確認', '撤回受付日時', 'サブスクリプション参照番号'],
  pt: [
    'Comprovante de recebimento da desistência do contrato do Mention Plus',
    'Desistência recebida em',
    'Referência da assinatura',
  ],
  ru: [
    'Подтверждение получения отказа от договора Mention Plus',
    'Отказ получен',
    'Номер подписки',
  ],
  tr: [
    'Mention Plus sözleşmesinden cayma bildirimi alındı',
    'Cayma bildirimi alındı',
    'Abonelik referansı',
  ],
  zh: ['Mention Plus 合同撤回确认', '已收到合同撤回申请', '订阅编号'],
} as const;

export async function sendMentionPlusWithdrawalAcknowledgement(
  to: string,
  languages: readonly string[],
  withdrawal: { requestedAt: Date; sourceId: string },
): Promise<void> {
  const language =
    languages
      .map((tag) => tag.split('-')[0].toLowerCase())
      .find((tag): tag is keyof typeof copy => Object.hasOwn(copy, tag)) ?? 'en';
  const [subject, received, reference] = copy[language];
  const lines = [
    `${received} ${withdrawal.requestedAt.toISOString()} (UTC).`,
    `${reference}: ${withdrawal.sourceId}`,
  ];
  await sendSystem({ to, subject, text: lines.join('\n\n'), html: htmlPage(lines) });
}
