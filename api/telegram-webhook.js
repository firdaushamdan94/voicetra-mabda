const DEFAULT_GAS_API_URL =
  'https://script.google.com/macros/s/AKfycbzvDpg5QVXSurVTGgHJHOLJyY_Vgd1zO63eYyBIMH9W1pgXsjHHFwmwHKVbBHmCVwFWoA/exec';
const PORTAL_URL = 'https://voicetra.mrsmuabd.edu.my';

async function sendTelegramMessage(botToken, chatId, text) {
  if (!botToken || !chatId) return;
  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'Markdown'
    })
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).json({ ok: true, status: 'VOTRA MABDA Telegram Webhook Active' });
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const gasUrl = (process.env.GAS_API_URL || DEFAULT_GAS_API_URL).trim();

  try {
    const payload = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const message = payload && payload.message;

    if (botToken && message && message.chat && message.chat.id) {
      const chatId = String(message.chat.id);
      const text = String(message.text || '').trim();
      const firstName = (message.from && message.from.first_name) ? message.from.first_name : 'Pengguna';

      if (text.startsWith('/start')) {
        const parts = text.split(/\s+/);
        const refArg = parts.length > 1 ? parts[1].trim().toUpperCase() : '';

        if (refArg) {
          const resp = await fetch(`${gasUrl}?action=getRecords`);
          const data = await resp.json();
          const records = Array.isArray(data && data.records) ? data.records : [];
          const found = records.find(
            (r) => r && r.nomborRujukan && String(r.nomborRujukan).toUpperCase() === refArg
          );

          if (found) {
            const receiptMsg =
              `✅ *SALINAN RASMI ADUAN VOTRA MABDA*\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `📌 *No. Rujukan:* \`${found.nomborRujukan}\`\n` +
              `🔐 *PIN Semakan:* \`${found.pin || '-'}\`\n` +
              `📅 *Tarikh:* ${found.tarikhPenghantaran || '-'}\n` +
              `👤 *Pengadu:* ${found.namaPengadu || '-'} (${found.kategoriPengadu || '-'})\n` +
              `📞 *No. Telefon:* ${found.noTelefon || '-'}\n` +
              `📁 *Jenis Aduan:* ${found.jenisAduan || '-'}\n` +
              `📝 *Tajuk:* ${found.tajukAduan || '-'}\n\n` +
              `📄 *Butiran:* ${String(found.butiranAduan || '-').substring(0, 400)}\n\n` +
              `📊 *Status Semasa:* *${found.status || 'Baharu'}*\n` +
              `🔗 *Semak Status:* ${PORTAL_URL}`;
            await sendTelegramMessage(botToken, chatId, receiptMsg);
          } else {
            await sendTelegramMessage(
              botToken,
              chatId,
              `⚠️ Rekod aduan \`${refArg}\` tidak ditemui dalam pangkalan data.\n\nSila semak di portal rasmi: ${PORTAL_URL}`
            );
          }
        } else {
          const welcomeMsg =
            `👋 *Salam Sejahtera ${firstName}!*\n\n` +
            `Selamat datang ke Bot Rasmi *VOICETRA MABDA* (MRSM Bagan Datuk).\n\n` +
            `🆔 *Chat ID Telegram Anda:* \`${chatId}\`\n` +
            `🔗 Portal Rasmi: ${PORTAL_URL}`;
          await sendTelegramMessage(botToken, chatId, welcomeMsg);
        }
      }
    }
  } catch (err) {
    console.error('Telegram webhook error:', err);
  }

  return res.status(200).json({ ok: true });
}
