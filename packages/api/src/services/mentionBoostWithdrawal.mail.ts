import { htmlPage, sendSystem } from './accountEmail.mail';

export async function sendMentionBoostWithdrawalAcknowledgement(
  to: string,
  languages: readonly string[],
  withdrawal: { intentId: string; requestedAt: Date; withdrawalId: string },
) {
  const spanish =
    languages
      .map((tag) => tag.split('-')[0].toLowerCase())
      .find((tag) => tag === 'es' || tag === 'en') === 'es';
  const date = `${withdrawal.requestedAt.toISOString()} (UTC)`;
  const subject = spanish
    ? 'Acuse de recibo del desistimiento de Mention Boost'
    : 'Mention Boost withdrawal acknowledgement';
  const lines = spanish
    ? [
        `Hemos recibido tu solicitud de desistimiento el ${date}.`,
        `Referencia ${withdrawal.withdrawalId}`,
      ]
    : [`We received your withdrawal request on ${date}.`, `Reference ${withdrawal.withdrawalId}`];
  await sendSystem({
    to,
    subject,
    text: lines.join('\n\n'),
    html: htmlPage(lines),
    messageId: `<mention-boost-withdrawal.${withdrawal.intentId}@oxy.so>`,
  });
}
