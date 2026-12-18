// Optional Telegram alert. Needs TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID and PUBLIC_URL. It never approves anything.
export async function notify(text: string): Promise<boolean> {
  const { TELEGRAM_BOT_TOKEN: t, TELEGRAM_CHAT_ID: chat, PUBLIC_URL: url } = process.env;
  if (!t || !chat) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ chat_id: chat, text: `${text}${url ? `\nReview and approve: ${url}` : ''}` }),
    });
    return r.ok;
  } catch { return false; }
}
