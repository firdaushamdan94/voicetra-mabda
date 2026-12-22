/**
 * =========================================================================
 * VOTRA MABDA - BACKEND GOOGLE APPS SCRIPT (GAS) VERSI 3.0
 * Maktab Rendah Sains MARA (MRSM) Bagan Datuk
 * =========================================================================
 * 
 * Skrip ini menyediakan perkhidmatan Backend Serverless Lengkap & Percuma untuk:
 * 1. Pangkalan Data Berpusat: Menyimpan semua aduan ke Google Sheets secara automatik.
 * 2. Sistem E-mel Notifikasi Rasmi (MailApp):
 *    - E-mel pengesahan segera berserta No. Rujukan & PIN kepada Pengadu.
 *    - E-mel amaran tindakan segera kepada Ketua Guru Asrama (m.firdaus@mara.gov.my).
 *    - E-mel kemas kini status bila tindakan maktab diambil.
 * 3. Penyimpanan Foto Bukti Kerosakan: Menyimpan imej Base64 terus ke Google Drive.
 * 4. API Capaian Silang Peranti (CORS-Ready GET & POST):
 *    - Menyokong Semak Status dari mana-mana telefon / komputer.
 *    - Menyokong Segerak Rekod (Sync) untuk Panel Pentadbir Maktab.
 * 5. Notifikasi Telegram Bot Segera (Pilihan).
 * =========================================================================
 */

const KETUA_GURU_ASRAMA_EMAIL = "m.firdaus@mara.gov.my";
const PORTAL_URL = "https://voicetra.mrsmuabd.edu.my";
const SHEET_NAME = "Rekod_Aduan";
const DRIVE_FOLDER_NAME = "VOTRA_MABDA_Lampiran_Foto";

// KONFIGURASI TELEGRAM BOT (Boleh diisi di sini atau melalui Tetapan Cloud & Telegram di Portal)
const TELEGRAM_CONFIG = {
  BOT_TOKEN: "",       // Bot Token daripada @BotFather
  CHAT_ID: "",         // Chat ID Telegram Super Admin / Group
  BOT_USERNAME: "",    // Nama pengguna bot tanpa @ (cth: VotraMabdaBot)
  ADMIN_PHONE: "6012500794", // No. Telefon Telegram Super Admin
  ADMIN_USERNAME: "pelarimuda" // Username Telegram Super Admin (tanpa @)
};

function getTelegramSettings() {
  const props = PropertiesService.getScriptProperties();
  return {
    BOT_TOKEN: (props.getProperty("TELEGRAM_BOT_TOKEN") || TELEGRAM_CONFIG.BOT_TOKEN || "").trim(),
    CHAT_ID: (props.getProperty("TELEGRAM_CHAT_ID") || TELEGRAM_CONFIG.CHAT_ID || "").trim(),
    BOT_USERNAME: (props.getProperty("TELEGRAM_BOT_USERNAME") || TELEGRAM_CONFIG.BOT_USERNAME || "").replace(/^@/, "").trim(),
    ADMIN_PHONE: (props.getProperty("SUPER_ADMIN_TELEGRAM_PHONE") || TELEGRAM_CONFIG.ADMIN_PHONE || "6012500794").trim()
  };
}

/**
 * =========================================================================
 * 1. PENGENDALI HTTP GET (Untuk Semak Status & Segerak Panel Pentadbir)
 * =========================================================================
 */
function doGet(e) {
  try {
    const params = e && e.parameter ? e.parameter : {};
    const action = params.action || "ping";

    const doc = getOrCreateSpreadsheet();
    let sheet = doc.getSheetByName(SHEET_NAME);

    if (!sheet) {
      sheet = setupInitialSheet(doc);
    }

    // 1.1 Tindakan Ping / Ujian Sambungan
    if (action === "ping") {
      const rowCount = Math.max(0, sheet.getLastRow() - 1);
      const tg = getTelegramSettings();
      return jsonResponse({
        status: "success",
        message: "VOTRA MABDA Backend Cloud Beroperasi",
        totalRecords: rowCount,
        telegramConfigured: Boolean(tg.BOT_TOKEN && tg.CHAT_ID),
        telegramBotUsername: tg.BOT_USERNAME,
        superAdminTelegramPhone: tg.ADMIN_PHONE,
        timestamp: new Date().toISOString()
      });
    }

    // 1.2 Tindakan Dapatkan Semua Rekod (Untuk Segerak Panel Pentadbir)
    if (action === "getRecords") {
      const records = fetchAllRecordsFromSheet(sheet);
      return jsonResponse({
        status: "success",
        count: records.length,
        records: records
      });
    }

    // 1.3 Tindakan Semak Status Berdasarkan No Rujukan & PIN
    if (action === "trackRecord") {
      const ref = (params.ref || "").trim().toUpperCase();
      const pin = (params.pin || "").trim();

      if (!ref) {
        return jsonResponse({ status: "error", message: "Nombor rujukan diperlukan." });
      }

      const records = fetchAllRecordsFromSheet(sheet);
      const found = records.find(function(r) {
        return r.nomborRujukan && r.nomborRujukan.toUpperCase() === ref;
      });

      if (!found) {
        return jsonResponse({ status: "not_found", message: "Rekod tidak ditemui dalam pangkalan data awan." });
      }

      // Semakan PIN jika disediakan
      if (pin && found.pin && pin !== found.pin) {
        return jsonResponse({ status: "invalid_pin", message: "PIN semakan tidak sepadan." });
      }

      return jsonResponse({
        status: "success",
        record: found
      });
    }

    return jsonResponse({ status: "error", message: "Tindakan tidak sah." });

  } catch (error) {
    return jsonResponse({
      status: "error",
      message: error.toString()
    });
  }
}

/**
 * =========================================================================
 * 2. PENGENDALI HTTP POST (Untuk Hantar Aduan & Kemas Kini Status Tindakan)
 * =========================================================================
 */
function doPost(e) {
  try {
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);

    const doc = getOrCreateSpreadsheet();
    let sheet = doc.getSheetByName(SHEET_NAME);
    if (!sheet) {
      sheet = setupInitialSheet(doc);
    }

    let payload = {};
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    } else {
      payload = e.parameter || {};
    }

    // 2.0 PENGENDALI WEBHOOK TELEGRAM BOT (Apabila pengguna menekan /start atau /start <NO_RUJUKAN>)
    if (payload && payload.message && payload.message.chat) {
      const tg = getTelegramSettings();
      const chatId = String(payload.message.chat.id);
      const text = String(payload.message.text || "").trim();
      const firstName = (payload.message.from && payload.message.from.first_name) ? payload.message.from.first_name : "Pengguna";

      if (tg.BOT_TOKEN) {
        if (text.indexOf("/start") === 0) {
          const parts = text.split(/\s+/);
          const refArg = parts.length > 1 ? parts[1].trim().toUpperCase() : "";

          if (refArg) {
            const records = fetchAllRecordsFromSheet(sheet);
            const found = records.find(function(r) {
              return r.nomborRujukan && r.nomborRujukan.toUpperCase() === refArg;
            });

            if (found) {
              const receiptMsg =
                `✅ *SALINAN RASMI ADUAN VOTRA MABDA*\n` +
                `━━━━━━━━━━━━━━━━━━\n` +
                `📌 *No. Rujukan:* \`${found.nomborRujukan}\`\n` +
                `🔐 *PIN Semakan:* \`${found.pin || '-'}\`\n` +
                `📅 *Tarikh:* ${found.tarikhPenghantaran}\n` +
                `👤 *Pengadu:* ${found.namaPengadu} (${found.kategoriPengadu})\n` +
                `📞 *No. Telefon:* ${found.noTelefon}\n` +
                `📁 *Jenis Aduan:* ${found.jenisAduan}\n` +
                `📝 *Tajuk:* ${found.tajukAduan}\n\n` +
                `📄 *Butiran:* ${String(found.butiranAduan || '-').substring(0, 400)}\n\n` +
                `📊 *Status Semasa:* *${found.status}*\n` +
                `🔗 *Semak Status:* ${PORTAL_URL}`;
              sendTelegramRaw(tg.BOT_TOKEN, chatId, receiptMsg);
            } else {
              sendTelegramRaw(tg.BOT_TOKEN, chatId, `⚠️ Rekod aduan \`${refArg}\` tidak ditemui dalam pangkalan data.\n\nSila semak di portal rasmi: ${PORTAL_URL}`);
            }
          } else {
            const welcomeMsg =
              `👋 *Salam Sejahtera ${firstName}!*\n\n` +
              `Selamat datang ke Bot Rasmi *VOICETRA MABDA* (MRSM Bagan Datuk).\n\n` +
              `🆔 *Chat ID Telegram Anda:* \`${chatId}\`\n` +
              `_(Super Admin boleh salin Chat ID ini ke Tetapan Cloud & Telegram di Portal Pentadbir untuk menerima amaran aduan automatik.)_\n\n` +
              `🔗 Portal Rasmi: ${PORTAL_URL}`;
            sendTelegramRaw(tg.BOT_TOKEN, chatId, welcomeMsg);
          }
        }
      }

      lock.releaseLock();
      return jsonResponse({ ok: true });
    }

    const action = payload.action || "submit";

    // 2.0b SIMPAN KONFIGURASI TELEGRAM & AKTIFKAN WEBHOOK
    if (action === "saveTelegramConfig") {
      const props = PropertiesService.getScriptProperties();
      const botToken = String(payload.botToken || "").trim();
      const chatId = String(payload.chatId || "").trim();
      const botUsername = String(payload.botUsername || "").replace(/^@/, "").trim();
      const adminPhone = String(payload.adminPhone || "6012500794").trim();

      props.setProperty("TELEGRAM_BOT_TOKEN", botToken);
      props.setProperty("TELEGRAM_CHAT_ID", chatId);
      props.setProperty("TELEGRAM_BOT_USERNAME", botUsername);
      props.setProperty("SUPER_ADMIN_TELEGRAM_PHONE", adminPhone);

      let webhookOk = false;
      let webhookMsg = "";
      if (botToken && payload.webAppUrl) {
        try {
          const whResp = UrlFetchApp.fetch(
            `https://api.telegram.org/bot${botToken}/setWebhook?url=${encodeURIComponent(payload.webAppUrl)}`,
            { muteHttpExceptions: true }
          );
          const whJson = JSON.parse(whResp.getContentText() || "{}");
          webhookOk = Boolean(whJson.ok);
          webhookMsg = whJson.description || "";
        } catch (errWh) {
          webhookMsg = String(errWh);
        }
      }

      lock.releaseLock();
      return jsonResponse({
        status: "success",
        message: "Konfigurasi Telegram berjaya disimpan.",
        webhookSet: webhookOk,
        webhookDescription: webhookMsg
      });
    }

    // 2.0c UJIAN PENGHANTARAN TELEGRAM SUPER ADMIN
    if (action === "testTelegram") {
      const tg = getTelegramSettings();
      const tokenToUse = String(payload.botToken || tg.BOT_TOKEN || "").trim();
      const chatToUse = String(payload.chatId || tg.CHAT_ID || "").trim();

      if (!tokenToUse || !chatToUse) {
        lock.releaseLock();
        return jsonResponse({ status: "error", message: "Bot Token dan Chat ID diperlukan untuk ujian Telegram." });
      }

      const testMsg =
        `✅ *UJIAN SAMBUNGAN TELEGRAM VOTRA MABDA BERJAYA!*\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `Bot Telegram kini bersambung dengan portal rasmi *${PORTAL_URL}*.\n` +
        `Setiap aduan baharu akan dihantar terus ke Telegram Super Admin (${tg.ADMIN_PHONE}).`;

      const res = sendTelegramRaw(tokenToUse, chatToUse, testMsg);
      lock.releaseLock();
      return jsonResponse({
        status: res.ok ? "success" : "error",
        message: res.ok ? "Mesej ujian berjaya dihantar ke Telegram!" : ("Gagal hantar Telegram: " + (res.description || "Ralat tidak diketahui"))
      });
    }

    // 2.1 PENGHANTARAN ADUAN BAHARU
    if (action === "submit" || !payload.action) {
      // Ekstrak 4 digit PIN daripada no telefon
      const rawPhone = String(payload.noTelefon || "");
      const cleanDigits = rawPhone.replace(/\D/g, "");
      const pin = cleanDigits.length >= 4 ? cleanDigits.slice(-4) : (cleanDigits || "0000");

      // 1. Simpan foto ke Google Drive jika ada Base64 atau senarai gambar
      let fileUrl = "-";
      const rawInput = payload.uploadedImages || payload.lampiranBase64 || payload.lampiranUrl || "";
      const savedUrls = processAndSaveAttachmentsToDrive(rawInput, payload.nomborRujukan);
      if (savedUrls && savedUrls.length > 0) {
        fileUrl = JSON.stringify(savedUrls);
      }

      const timestamp = payload.tarikhPenghantaran || new Date().toLocaleString("ms-MY", { timeZone: "Asia/Kuala_Lumpur" });

      // 2. Tulis baris baharu ke Google Sheets
      const newRow = [
        payload.nomborRujukan || generateRefNumber(),
        pin,
        timestamp,
        payload.kategoriPengadu || "-",
        payload.namaPengadu || "-",
        payload.namaPelajar || "-",
        payload.noMaktab || "-",
        payload.tingkatan || "-",
        payload.blokAsrama || "-",
        payload.noTelefon || "-",
        payload.emelPengadu || "-",
        payload.jenisAduan || "-",
        payload.tajukAduan || "-",
        payload.butiranAduan || "-",
        fileUrl,
        payload.status || "Baharu",
        payload.pegawai || "En. M. Firdaus (Ketua Guru Asrama)",
        payload.catatanPentadbir || "Aduan telah didaftarkan dalam sistem dan dalam giliran semakan.",
        payload.isRahsia ? "YA" : "TIDAK"
      ];

      sheet.appendRow(newRow);

      // 3. Hantar E-mel Pengesahan (jika e-mel sah dibekalkan)
      if (payload.emelPengadu && payload.emelPengadu.indexOf("@") !== -1) {
        sendHtmlEmails(payload, pin, fileUrl, timestamp);
      }

      // 4. Hantar Notifikasi Telegram Automatik kepada Super Admin (jika Bot dikonfigurasi)
      const telegramSent = sendTelegramAlert(payload, fileUrl, pin);

      lock.releaseLock();

      return jsonResponse({
        status: "success",
        message: telegramSent
          ? "Aduan berjaya disimpan dan notifikasi Telegram telah dihantar kepada Super Admin."
          : "Aduan berjaya disimpan dalam pangkalan data.",
        nomborRujukan: payload.nomborRujukan,
        pin: pin,
        fileUrl: fileUrl,
        telegramSent: telegramSent
      });
    }

    // 2.2 KEMAS KINI STATUS ADUAN OLEH PENTADBIR
    if (action === "updateStatus") {
      const ref = (payload.nomborRujukan || "").trim().toUpperCase();
      const newStatus = payload.status || "Dalam Siasatan";
      const newOfficer = payload.pegawai || "En. M. Firdaus (Ketua Guru Asrama)";
      const newRemarks = payload.catatanPentadbir || "";

      const data = sheet.getDataRange().getValues();
      let updated = false;

      for (let i = 1; i < data.length; i++) {
        if (String(data[i][0]).trim().toUpperCase() === ref) {
          // Kolum 16: Status, 17: Pegawai, 18: Catatan (indeks 1-based: 16, 17, 18)
          sheet.getRange(i + 1, 16).setValue(newStatus);
          sheet.getRange(i + 1, 17).setValue(newOfficer);
          sheet.getRange(i + 1, 18).setValue(newRemarks);
          updated = true;

          // Hantar e-mel pemakluman kemas kini status kepada pengadu
          const complainantEmail = data[i][10];
          const complainantName = data[i][4];
          const complaintTitle = data[i][12];
          if (complainantEmail && complainantEmail.indexOf("@") !== -1) {
            sendStatusUpdateEmail(complainantEmail, complainantName, ref, complaintTitle, newStatus, newOfficer, newRemarks);
          }
          break;
        }
      }

      lock.releaseLock();

      if (updated) {
        return jsonResponse({
          status: "success",
          message: "Status rekod " + ref + " berjaya dikemas kini kepada " + newStatus
        });
      } else {
        return jsonResponse({
          status: "not_found",
          message: "Nombor rujukan " + ref + " tidak ditemui untuk dikemas kini."
        });
      }
    }

    // 2.3 PADAM REKOD ADUAN TIDAK BERASAS (KHAS UNTUK SUPER ADMIN)
    if (action === "deleteRecord") {
      const ref = (payload.nomborRujukan || "").trim().toUpperCase();
      if (!ref) {
        lock.releaseLock();
        return jsonResponse({ status: "error", message: "Nombor rujukan diperlukan untuk memadam rekod." });
      }

      const data = sheet.getDataRange().getValues();
      let deleted = false;

      for (let i = 1; i < data.length; i++) {
        if (String(data[i][0]).trim().toUpperCase() === ref) {
          sheet.deleteRow(i + 1);
          deleted = true;
          break;
        }
      }

      lock.releaseLock();

      if (deleted) {
        return jsonResponse({
          status: "success",
          message: "Rekod " + ref + " berjaya dipadam daripada Google Sheets."
        });
      } else {
        return jsonResponse({
          status: "not_found",
          message: "Nombor rujukan " + ref + " tidak ditemui dalam Google Sheets."
        });
      }
    }

    lock.releaseLock();
    return jsonResponse({ status: "error", message: "Aksi tidak dikenali." });

  } catch (error) {
    return jsonResponse({
      status: "error",
      message: error.toString()
    });
  }
}

/**
 * =========================================================================
 * 3. SISTEM E-MEL AUTOMATIK (MailApp)
 * =========================================================================
 */

function sendHtmlEmails(data, pin, fileUrl, timestamp) {
  try {
    const studentInfoText = (data.kategoriPengadu === "PELAJAR" || data.kategoriPengadu === "IBU BAPA") && data.namaPelajar
      ? `<tr><td style="padding:8px;font-weight:bold;color:#475569;width:35%;">Maklumat Pelajar:</td><td style="padding:8px;color:#0f172a;">${escapeHtml(data.namaPelajar)} (${escapeHtml(data.noMaktab || '-')} / ${escapeHtml(data.tingkatan || '-')}) - ${escapeHtml(data.blokAsrama || '-')}</td></tr>`
      : "";

    let attachmentRow = `<tr><td style="padding:8px;font-weight:bold;color:#475569;">Foto Bukti:</td><td style="padding:8px;color:#64748b;">Tiada Lampiran Foto</td></tr>`;
    if (fileUrl && fileUrl !== "-") {
      let urls = [];
      if (fileUrl.charAt(0) === "[" && fileUrl.charAt(fileUrl.length - 1) === "]") {
        try { urls = JSON.parse(fileUrl); } catch(e) { urls = [fileUrl]; }
      } else {
        urls = [fileUrl];
      }
      if (urls.length > 0) {
        const linksHtml = urls.map(function(u, idx) {
          return `<a href="${u}" target="_blank" style="display:inline-block;margin-right:8px;margin-bottom:6px;padding:6px 12px;background:#0284c7;color:#ffffff;font-size:12px;font-weight:bold;text-decoration:none;border-radius:6px;">Lihat Foto ${idx + 1} &rarr;</a>`;
        }).join(" ");
        attachmentRow = `<tr><td style="padding:8px;font-weight:bold;color:#475569;">Foto Bukti (${urls.length} Foto):</td><td style="padding:8px;">${linksHtml}</td></tr>`;
      }
    }

    // -------------------------------------------------------------
    // A. E-MEL PENGESAHAN KEPADA PENGADU
    // -------------------------------------------------------------
    if (data.emelPengadu && data.emelPengadu.indexOf("@") !== -1) {
      const subjectPengadu = `[VOTRA MABDA] Pengesahan Penerimaan Aduan: ${data.nomborRujukan}`;
      
      const htmlPengadu = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <div style="background-color:#0f2454;padding:24px;text-align:center;color:#ffffff;">
            <h2 style="margin:0;font-size:20px;letter-spacing:0.5px;">VOTRA MABDA &bull; MRSM BAGAN DATUK</h2>
            <p style="margin:6px 0 0;font-size:13px;color:#cbd5e1;">Sistem Pengurusan Aduan &amp; Cadangan Bersepadu</p>
          </div>
          
          <div style="padding:28px 24px;">
            <p style="font-size:15px;color:#1e293b;margin-top:0;">Salam Sejahtera <strong>${escapeHtml(data.namaPengadu || 'Pengadu')}</strong>,</p>
            <p style="font-size:14px;color:#475569;line-height:1.6;">
              Aduan / cadangan anda telah berjaya didaftarkan ke dalam sistem <strong>VOTRA MABDA</strong>. Pihak pentadbir maktab dan pengurusan asrama telah menerima laporan ini untuk tindakan selanjutnya.
            </p>

            <div style="background:#f8fafc;border:2px dashed #0f2454;border-radius:10px;padding:16px;text-align:center;margin:20px 0;">
              <span style="font-size:12px;font-weight:bold;color:#64748b;text-transform:uppercase;letter-spacing:1px;display:block;">Nombor Rujukan Aduan Rasmi</span>
              <span style="font-size:24px;font-weight:900;color:#0f2454;letter-spacing:1.5px;display:block;margin:6px 0;">${data.nomborRujukan}</span>
              <span style="font-size:13px;font-weight:bold;color:#059669;display:block;">PIN Semakan Keselamatan: <span style="font-size:16px;letter-spacing:2px;background:#e2e8f0;padding:2px 8px;border-radius:4px;color:#0f2454;">${pin}</span></span>
              <span style="font-size:11px;color:#64748b;display:block;margin-top:4px;">(Gunakan No. Rujukan dan PIN ini untuk menyemak perkembangan tindakan maktab)</span>
            </div>

            <table style="width:100%;border-collapse:collapse;font-size:13px;margin:20px 0;background-color:#ffffff;border:1px solid #f1f5f9;">
              <tbody>
                <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;width:35%;">Tarikh Dihantar:</td><td style="padding:8px;color:#0f172a;">${timestamp}</td></tr>
                <tr><td style="padding:8px;font-weight:bold;color:#475569;">Kategori Pengadu:</td><td style="padding:8px;color:#0f172a;">${escapeHtml(data.kategoriPengadu || '-')}</td></tr>
                ${studentInfoText}
                <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">Jenis Aduan:</td><td style="padding:8px;font-weight:bold;color:#0f2454;">${escapeHtml(data.jenisAduan || '-')}</td></tr>
                <tr><td style="padding:8px;font-weight:bold;color:#475569;">Tajuk Aduan:</td><td style="padding:8px;font-weight:bold;color:#0f172a;">${escapeHtml(data.tajukAduan || '-')}</td></tr>
                <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;vertical-align:top;">Butiran Aduan:</td><td style="padding:8px;color:#334155;line-height:1.5;">${escapeHtml(data.butiranAduan || '-')}</td></tr>
                ${attachmentRow}
                <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">Status Semasa:</td><td style="padding:8px;"><span style="background-color:#dbeafe;color:#1e40af;font-weight:bold;padding:3px 10px;border-radius:12px;font-size:11px;">BAHARU / MENUNGGU SEMAKAN</span></td></tr>
                <tr><td style="padding:8px;font-weight:bold;color:#475569;">Pegawai Pengurusan:</td><td style="padding:8px;color:#0f172a;">En. M. Firdaus (Ketua Guru Asrama)</td></tr>
              </tbody>
            </table>

            <div style="text-align:center;margin:28px 0 16px;">
              <a href="${PORTAL_URL}" target="_blank" style="background-color:#059669;color:#ffffff;padding:12px 28px;text-decoration:none;font-weight:bold;font-size:14px;border-radius:8px;display:inline-block;box-shadow:0 2px 4px rgba(0,0,0,0.1);">
                Semak Status di Portal VOTRA &rarr;
              </a>
            </div>

            <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 16px;" />
            <p style="font-size:12px;color:#94a3b8;line-height:1.5;margin:0;">
              Emel ini dijana secara automatik oleh Sistem VOTRA MABDA Maktab Rendah Sains MARA Bagan Datuk. Sila simpan nombor rujukan anda untuk sebarang urusan semakan status dan rekod.
            </p>
          </div>
        </div>
      `;

      MailApp.sendEmail({
        to: data.emelPengadu,
        subject: subjectPengadu,
        htmlBody: htmlPengadu
      });
    }

    // -------------------------------------------------------------
    // B. E-MEL NOTIFIKASI KEPADA KETUA GURU ASRAMA / PENTADBIR
    // -------------------------------------------------------------
    const subjectAdmin = `[VOTRA MABDA - NOTIFIKASI] Aduan Baharu: ${data.nomborRujukan} - ${data.tajukAduan}`;

    const htmlAdmin = `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;background-color:#ffffff;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;">
        <div style="background-color:#0f2454;padding:20px;color:#ffffff;">
          <span style="background:#ef4444;color:#ffffff;font-size:11px;font-weight:bold;padding:3px 8px;border-radius:4px;text-transform:uppercase;">Tindakan Diperlukan</span>
          <h2 style="margin:8px 0 0;font-size:18px;">Penerimaan Aduan Baharu Maktab</h2>
          <p style="margin:4px 0 0;font-size:12px;color:#93c5fd;">VOTRA MABDA &bull; MRSM Bagan Datuk</p>
        </div>

        <div style="padding:24px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px;">
            <tbody>
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;width:35%;">No. Rujukan:</td><td style="padding:8px;font-weight:900;color:#0f2454;font-size:15px;">${data.nomborRujukan}</td></tr>
              <tr><td style="padding:8px;font-weight:bold;color:#475569;">PIN Semakan:</td><td style="padding:8px;font-weight:bold;color:#059669;">${pin}</td></tr>
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">Tarikh / Masa:</td><td style="padding:8px;color:#0f172a;">${timestamp}</td></tr>
              <tr><td style="padding:8px;font-weight:bold;color:#475569;">Pengadu:</td><td style="padding:8px;font-weight:bold;color:#0f172a;">${escapeHtml(data.namaPengadu || '-')} (${escapeHtml(data.kategoriPengadu || '-')})</td></tr>
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">No. Telefon:</td><td style="padding:8px;color:#0f172a;"><a href="tel:${escapeHtml(data.noTelefon || '')}" style="color:#0284c7;">${escapeHtml(data.noTelefon || '-')}</a></td></tr>
              <tr><td style="padding:8px;font-weight:bold;color:#475569;">E-mel Pengadu:</td><td style="padding:8px;color:#0f172a;">${escapeHtml(data.emelPengadu || '-')}</td></tr>
              ${studentInfoText}
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">Jenis Aduan:</td><td style="padding:8px;font-weight:bold;color:#dc2626;">${escapeHtml(data.jenisAduan || '-')}</td></tr>
              <tr><td style="padding:8px;font-weight:bold;color:#475569;">Tajuk:</td><td style="padding:8px;font-weight:bold;color:#0f172a;">${escapeHtml(data.tajukAduan || '-')}</td></tr>
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;vertical-align:top;">Butiran Aduan:</td><td style="padding:8px;color:#1e293b;line-height:1.5;">${escapeHtml(data.butiranAduan || '-')}</td></tr>
              ${attachmentRow}
              <tr style="background:#f8fafc;"><td style="padding:8px;font-weight:bold;color:#475569;">Mod Rahsia / Sulit:</td><td style="padding:8px;font-weight:bold;color:${data.isRahsia ? '#dc2626' : '#64748b'};">${data.isRahsia ? 'YA (ADUAN RAHSIA)' : 'TIDAK'}</td></tr>
            </tbody>
          </table>

          <div style="text-align:center;margin:24px 0 12px;">
            <a href="${PORTAL_URL}" target="_blank" style="background-color:#0f2454;color:#ffffff;padding:12px 24px;text-decoration:none;font-weight:bold;font-size:13px;border-radius:8px;display:inline-block;">
              Buka Panel Pentadbir Maktab &rarr;
            </a>
          </div>
        </div>
      </div>
    `;

    MailApp.sendEmail({
      to: KETUA_GURU_ASRAMA_EMAIL,
      subject: subjectAdmin,
      htmlBody: htmlAdmin
    });

  } catch (err) {
    Logger.log("Ralat menghantar e-mel: " + err);
  }
}

/**
 * Menghantar E-mel Pemakluman Kemas Kini Status Tindakan kepada Pengadu
 */
function sendStatusUpdateEmail(email, name, ref, title, status, officer, remarks) {
  try {
    const subject = `[VOTRA MABDA] Kemas Kini Tindakan Aduan: ${ref} (${status})`;
    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
        <h3 style="color:#0f2454;margin-top:0;">Perkembangan Tindakan Aduan MRSM Bagan Datuk</h3>
        <p style="font-size:14px;color:#334155;">Salam Sejahtera <strong>${escapeHtml(name || 'Pengadu')}</strong>,</p>
        <p style="font-size:14px;color:#334155;">Status aduan anda dengan Nombor Rujukan <strong>${ref}</strong> telah dikemas kini:</p>
        
        <div style="background:#f1f5f9;border-left:4px solid #059669;padding:14px;margin:16px 0;border-radius:4px;">
          <p style="margin:0 0 6px;font-size:13px;"><strong>Tajuk:</strong> ${escapeHtml(title)}</p>
          <p style="margin:0 0 6px;font-size:13px;"><strong>Status Baharu:</strong> <span style="color:#059669;font-weight:bold;">${escapeHtml(status)}</span></p>
          <p style="margin:0 0 6px;font-size:13px;"><strong>Pegawai Bertindak:</strong> ${escapeHtml(officer)}</p>
          <p style="margin:0;font-size:13px;"><strong>Catatan Maktab:</strong> ${escapeHtml(remarks || 'Tiada catatan tambahan.')}</p>
        </div>

        <p style="font-size:13px;color:#64748b;">Anda boleh membuat semakan lanjut pada bila-bila masa di portal rasmi VOTRA MABDA: <a href="${PORTAL_URL}">${PORTAL_URL}</a></p>
      </div>
    `;

    MailApp.sendEmail({
      to: email,
      subject: subject,
      htmlBody: html
    });
  } catch (e) {
    Logger.log("Ralat hantar update status: " + e);
  }
}

/**
 * =========================================================================
 * 4. FUNGSI PEMBANTU GOOGLE DRIVE & TELEGRAM
 * =========================================================================
 */

/**
 * Memproses dan menyimpan satu atau banyak gambar (Base64 atau URL) ke Google Drive
 * Mengembalikan array URL Google Drive langsung (lh3 CDN & web view)
 */
function processAndSaveAttachmentsToDrive(rawInput, refNumber) {
  if (!rawInput || rawInput === "-") return [];

  var items = [];
  if (Array.isArray(rawInput)) {
    items = rawInput;
  } else if (typeof rawInput === "string") {
    var trimmed = rawInput.trim();
    if (!trimmed || trimmed === "-") return [];
    if (trimmed.charAt(0) === "[" && trimmed.charAt(trimmed.length - 1) === "]") {
      try {
        var parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) items = parsed;
      } catch (e) {
        items = [trimmed];
      }
    } else {
      items = [trimmed];
    }
  }

  var savedUrls = [];
  var folder = null;

  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item !== "string") continue;
    var itemTrimmed = item.trim();

    // Jika sudah merupakan URL
    if (itemTrimmed.indexOf("http://") === 0 || itemTrimmed.indexOf("https://") === 0) {
      savedUrls.push(itemTrimmed);
      continue;
    }

    // Jika merupakan Base64 data:image
    var dataIdx = itemTrimmed.indexOf("data:image");
    if (dataIdx !== -1) {
      try {
        if (!folder) {
          var folderIter = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
          folder = folderIter.hasNext() ? folderIter.next() : DriveApp.createFolder(DRIVE_FOLDER_NAME);
        }

        var dataPrefix = itemTrimmed.substring(dataIdx);
        var commaIdx = dataPrefix.indexOf(",");
        if (commaIdx === -1) continue;

        var header = dataPrefix.substring(0, commaIdx);
        var base64Str = dataPrefix.substring(commaIdx + 1);

        var mimeMatch = header.match(/:(.*?);/);
        var mimeType = mimeMatch ? mimeMatch[1] : "image/jpeg";
        var ext = "jpg";
        if (mimeType.indexOf("png") !== -1) ext = "png";
        else if (mimeType.indexOf("webp") !== -1) ext = "webp";

        var decodedBytes = Utilities.base64Decode(base64Str);
        var cleanRef = (refNumber || "Aduan").replace(/[^a-zA-Z0-9_-]/g, "");
        var fileName = "Bukti_" + cleanRef + "_Foto" + (i + 1) + "_" + (new Date().getTime()) + "." + ext;
        var blob = Utilities.newBlob(decodedBytes, mimeType, fileName);

        var file = folder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        var fileId = file.getId();

        // Menggunakan pautan langsung lh3 CDN yang sedia dipaparkan dalam tag <img>
        var cdnUrl = "https://lh3.googleusercontent.com/d/" + fileId;
        savedUrls.push(cdnUrl);
      } catch (err) {
        Logger.log("Ralat simpan foto ke Google Drive #" + (i + 1) + ": " + err);
      }
    }
  }

  return savedUrls;
}

function saveBase64ImageToDrive(base64Data, refNumber) {
  var urls = processAndSaveAttachmentsToDrive(base64Data, refNumber);
  return urls.length > 0 ? urls[0] : "-";
}

function sendTelegramRaw(botToken, chatId, messageText) {
  try {
    if (!botToken || !chatId) return { ok: false, description: "Missing token or chat_id" };
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const resp = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({
        chat_id: chatId,
        text: messageText,
        parse_mode: "Markdown"
      }),
      muteHttpExceptions: true
    });
    return JSON.parse(resp.getContentText() || "{}");
  } catch (e) {
    Logger.log("Ralat sendTelegramRaw: " + e);
    return { ok: false, description: String(e) };
  }
}

function sendTelegramAlert(data, fileUrl, pin) {
  try {
    const tg = getTelegramSettings();
    if (!tg.BOT_TOKEN || !tg.CHAT_ID) return false;

    const studentInfo = (data.kategoriPengadu === "PELAJAR" && data.namaPelajar)
      ? `\n🎓 *Pelajar:* ${data.namaPelajar} (${data.noMaktab || '-'} - ${data.tingkatan || '-'})`
      : "";

    let photoLine = "";
    if (fileUrl && fileUrl !== "-") {
      let firstUrl = fileUrl;
      if (fileUrl.charAt(0) === "[") {
        try {
          const arr = JSON.parse(fileUrl);
          if (arr && arr.length > 0) firstUrl = arr[0];
        } catch(e) {}
      }
      photoLine = `\n🖼️ [Lihat Foto Bukti](${firstUrl})`;
    }

    const message =
      `🚨 *ADUAN BAHARU VOTRA MABDA*\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `📌 *No. Rujukan:* \`${data.nomborRujukan}\`\n` +
      `🔐 *PIN Semakan:* \`${pin || '-'}\`\n` +
      `👤 *Pengadu:* ${data.namaPengadu || '-'} (${data.kategoriPengadu || '-'})${studentInfo}\n` +
      `📱 *Telegram / Tel Pengadu:* ${data.noTelefon || '-'}\n` +
      `📍 *Lokasi:* ${data.blokAsrama || 'MRSM Bagan Datuk'}\n` +
      `📁 *Jenis Aduan:* ${data.jenisAduan || '-'}\n` +
      `📝 *Tajuk:* ${data.tajukAduan || '-'}\n\n` +
      `📄 *Butiran:* ${String(data.butiranAduan || '').substring(0, 300)}\n` +
      photoLine +
      `\n━━━━━━━━━━━━━━━━━━\n` +
      `🔗 *Panel Pentadbir:* ${PORTAL_URL}`;

    const res = sendTelegramRaw(tg.BOT_TOKEN, tg.CHAT_ID, message);
    return Boolean(res && res.ok);
  } catch (e) {
    Logger.log("Ralat Telegram: " + e);
    return false;
  }
}

/**
 * =========================================================================
 * 5. FUNGSI UTILITI PENGURUSAN DATA
 * =========================================================================
 */

function getOrCreateSpreadsheet() {
  let doc = null;
  try {
    doc = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {}

  if (!doc) {
    try {
      doc = SpreadsheetApp.openById("1HNEhmzIm6uJhQTi24652uMc4ccRyy1P-KqwzjDZZmEw");
    } catch (e) {}
  }

  if (!doc) {
    const props = PropertiesService.getScriptProperties();
    let sheetId = props.getProperty("VOTRA_SHEET_ID");
    if (sheetId) {
      try {
        doc = SpreadsheetApp.openById(sheetId);
      } catch (e) {}
    }
    if (!doc) {
      const files = DriveApp.getFilesByName("VOTRA MABDA - Pangkalan Data Aduan");
      if (files.hasNext()) {
        doc = SpreadsheetApp.open(files.next());
      } else {
        doc = SpreadsheetApp.create("VOTRA MABDA - Pangkalan Data Aduan");
      }
      props.setProperty("VOTRA_SHEET_ID", doc.getId());
    }
  }
  return doc;
}

function setupInitialSheet(doc) {
  let sheet = doc.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = doc.insertSheet(SHEET_NAME);
  }

  const headers = [
    "Nombor Rujukan",
    "PIN Semakan",
    "Tarikh Rekod",
    "Kategori Pengadu",
    "Nama Pengadu",
    "Nama Pelajar",
    "No. Maktab",
    "Tingkatan",
    "Lokasi / Asrama",
    "No. Telefon",
    "E-mel Pengadu",
    "Jenis Aduan",
    "Tajuk Aduan",
    "Butiran Aduan",
    "URL Foto Bukti",
    "Status Tindakan",
    "Pegawai Bertindak",
    "Catatan Tindakan Maktab",
    "Status Rahsia"
  ];

  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(1, 1, 1, headers.length)
    .setFontWeight("bold")
    .setBackground("#0f2454")
    .setFontColor("#ffffff");
  sheet.setFrozenRows(1);
  return sheet;
}

function fetchAllRecordsFromSheet(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow <= 1) return [];

  const data = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const records = [];

  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    if (!row[0]) continue;

    records.push({
      nomborRujukan: String(row[0] || ""),
      pin: String(row[1] || ""),
      tarikhPenghantaran: String(row[2] || ""),
      kategoriPengadu: String(row[3] || ""),
      namaPengadu: String(row[4] || ""),
      namaPelajar: String(row[5] || ""),
      noMaktab: String(row[6] || ""),
      tingkatan: String(row[7] || ""),
      blokAsrama: String(row[8] || ""),
      noTelefon: String(row[9] || ""),
      emelPengadu: String(row[10] || ""),
      jenisAduan: String(row[11] || ""),
      tajukAduan: String(row[12] || ""),
      butiranAduan: String(row[13] || ""),
      lampiranBase64: (row[14] && row[14] !== "-") ? String(row[14]) : "",
      lampiranUrl: (row[14] && row[14] !== "-") ? String(row[14]) : "",
      status: String(row[15] || "Baharu"),
      pegawai: String(row[16] || "En. M. Firdaus (Ketua Guru Asrama)"),
      catatanPentadbir: String(row[17] || "Aduan telah didaftarkan dalam sistem."),
      isRahsia: String(row[18] || "").toUpperCase() === "YA"
    });
  }

  // Susun semula supaya aduan terbaharu (baris bawah sheet) sentiasa bermula di atas sekali
  return records.reverse();
}

function generateRefNumber() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let randomStr = "";
  for (let i = 0; i < 6; i++) {
    randomStr += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return "VM-2026-" + randomStr;
}

function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function escapeHtml(text) {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
