/**
 * Module Giọng đọc AI Tiếng Việt Truyền Cảm (Cổng Điểm Danh THPT)
 * Hỗ trợ: Giọng nữ tự nhiên, ngắt nghỉ SSML truyền cảm + Mở khóa Audio chống chặn Autoplay + GAS Proxy chuẩn args
 */
const KhoaHocTTS = (function () {
  // ================= CẤU HÌNH KẾT NỐI GAS =================
  const CONFIG = {
    gasWebAppUrl: 'https://script.google.com/macros/s/AKfycbzT6CjFGZKhvPzhYPjluP5clgIFUcLmofEYq2ZuTLJPGes8bZClB73Z9ajk2h2-AaqX/exec',
    voice: 'vi-VN-Neural2-A', // Giọng nữ chuẩn truyền cảm, ấm áp và rõ ràng
    speakingRate: 0.98,       // Tốc độ đọc tự nhiên, rõ chữ (0.95 - 1.0)
    pitch: '+0.8st',          // Cao độ nhẹ nhàng, nữ tính và truyền cảm
    maxChunkChars: 850        // Độ dài tối đa mỗi đoạn gửi lên TTS
  };
  // ========================================================

  const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

  let sharedAudioEl = null;
  let isAudioUnlocked = false;
  let currentAudio = null;
  let currentBtn = null;
  let activeUtterance = null;
  let fallbackTimerId = null;
  let activeFetchController = null;
  let isStoppedByUser = false;
  const audioCache = new Map();

  function getSharedAudio() {
    if (!sharedAudioEl) {
      sharedAudioEl = document.getElementById('khoahoc-tts-player');
      if (!sharedAudioEl) {
        sharedAudioEl = document.createElement('audio');
        sharedAudioEl.id = 'khoahoc-tts-player';
        sharedAudioEl.setAttribute('playsinline', '');
        sharedAudioEl.preload = 'auto';
        sharedAudioEl.style.display = 'none';
        document.body.appendChild(sharedAudioEl);
      }
    }
    return sharedAudioEl;
  }

  // Mở khóa quyền phát Audio ngay trong sự kiện click của người dùng (trước khi await fetch)
  function unlockAudio() {
    try {
      const audio = getSharedAudio();
      if (!isAudioUnlocked) {
        audio.src = SILENT_WAV_DATA_URI;
        audio.muted = true;
        const p = audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            audio.pause();
            audio.currentTime = 0;
            audio.muted = false;
            isAudioUnlocked = true;
          }).catch(() => {
            audio.muted = false;
          });
        } else {
          audio.muted = false;
          isAudioUnlocked = true;
        }
      }
    } catch (_) {}
  }

  // 1. Chuẩn hóa văn bản thuần tiếng Việt tự nhiên, rõ ràng (loại bỏ ký tự định dạng/markdown/HTML)
  function chuanHoaVanBanThuan(rawText) {
    let text = String(rawText || '');

    // Loại bỏ thẻ HTML, ký tự Markdown, link và emoji thừa gây vấp giọng
    text = text
      .replace(/<[^>]*>?/gm, ' ')
      .replace(/[*#_`~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');

    // Chuẩn hóa từ viết tắt hành chính/trường học để đọc trọn chữ, rõ ràng
    const tuDienHanhChinh = [
      { regex: /\bTHPT\b/g, replace: 'Trung học phổ thông' },
      { regex: /\bGVCN\b/g, replace: 'giáo viên chủ nhiệm' },
      { regex: /\bBGH\b/g, replace: 'Ban giám hiệu' },
      { regex: /\bHS\b/g, replace: 'học sinh' },
      { regex: /\bGV\b/g, replace: 'giáo viên' },
      { regex: /(\d{1,2})h(\d{2})\b/g, replace: '$1 giờ $2 phút' },
      { regex: /(\d{1,2})h\b/g, replace: '$1 giờ' }
    ];

    tuDienHanhChinh.forEach((item) => {
      text = text.replace(item.regex, item.replace);
    });

    // Đọc số thập phân tự nhiên (tránh nhầm với định dạng ngày tháng dd.mm.yyyy)
    text = text.replace(/(?<!\d\.)\b(\d+)\.(\d+)\b(?!\.\d)/g, '$1 phẩy $2');

    return text.replace(/[ \t]+/g, ' ').trim();
  }

  // 2. Tạo chuỗi SSML ngữ điệu nữ truyền cảm, ngắt nghỉ tự nhiên theo dấu câu
  function taoChuoiSSML(rawText) {
    let text = chuanHoaVanBanThuan(rawText);

    text = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Ngắt nhịp theo đoạn và dấu câu để giọng đọc có chiều sâu, truyền cảm
    text = text.replace(/\n{2,}/g, '<break time="520ms"/>');
    text = text.replace(/\n/g, '<break time="360ms"/>');
    text = text.replace(/([.!?])\s+/g, '$1<break time="340ms"/> ');
    text = text.replace(/([;:])\s+/g, '$1<break time="240ms"/> ');
    text = text.replace(/,\s+/g, ',<break time="160ms"/> ');

    // Nhấn nhẹ các cụm từ chào hỏi / hướng dẫn cho ấm áp, thân thiện
    text = text.replace(
      /\b(Xin chào|Chào bạn|Lưu ý|Quan trọng|Hướng dẫn|Cảm ơn)\b/gi,
      '<emphasis level="moderate">$1</emphasis><break time="140ms"/>'
    );

    text = text.replace(/\s+/g, ' ').trim();
    return `<speak><prosody rate="${Math.round(CONFIG.speakingRate * 100)}%" pitch="${CONFIG.pitch}">${text}</prosody></speak>`;
  }

  function chiaNhoVanBan(rawText, maxLen) {
    const sentences = rawText.split(/(?<=[.!?;\n])\s+/);
    const chunks = [];
    let current = '';

    for (const s of sentences) {
      if ((current + ' ' + s).length > maxLen && current.trim()) {
        chunks.push(current.trim());
        current = s;
      } else {
        current = current ? (current + ' ' + s) : s;
      }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks.length ? chunks : [rawText];
  }

  function chiaCauNganTrinhDuyet(plainText, maxLen = 150) {
    const rawSentences = plainText.split(/(?<=[.!?;:\n])\s+/);
    const out = [];
    let buf = '';
    for (const part of rawSentences) {
      const seg = part.trim();
      if (!seg) continue;
      if (seg.length > maxLen) {
        if (buf) { out.push(buf.trim()); buf = ''; }
        const words = seg.split(/\s+/);
        let sub = '';
        for (const w of words) {
          if ((sub + ' ' + w).length > maxLen && sub) {
            out.push(sub.trim());
            sub = w;
          } else {
            sub = sub ? (sub + ' ' + w) : w;
          }
        }
        if (sub) out.push(sub.trim());
      } else if ((buf + ' ' + seg).length > maxLen && buf) {
        out.push(buf.trim());
        buf = seg;
      } else {
        buf = buf ? (buf + ' ' + seg) : seg;
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out.length ? out : [plainText];
  }

  // 3. Gọi Google Apps Script Proxy (Tương thích cả format args[] lẫn flat object)
  async function fetchAudioFromGAS(ssmlString, plainChunk) {
    if (activeFetchController) {
      try { activeFetchController.abort('NEW_REQUEST_STARTED'); } catch (_) {}
    }
    const controller = new AbortController();
    activeFetchController = controller;
    const timerId = setTimeout(() => controller.abort('TTS_TIMEOUT_7S'), 7000);
    const ttsParams = {
      ssml: ssmlString,
      plainText: plainChunk,
      voice: CONFIG.voice,
      rate: CONFIG.speakingRate,
      pitch: CONFIG.pitch
    };

    try {
      const response = await fetch(CONFIG.gasWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'tts',
          args: [ttsParams],
          ssml: ssmlString,
          plainText: plainChunk,
          voice: CONFIG.voice,
          rate: CONFIG.speakingRate,
          pitch: CONFIG.pitch
        }),
        signal: controller.signal
      });
      clearTimeout(timerId);
      if (activeFetchController === controller) activeFetchController = null;

      if (!response.ok) throw new Error('Không thể kết nối tới GAS Web App (HTTP ' + response.status + ')');
      const rawText = await response.text();
      let result;
      try {
        result = JSON.parse(rawText);
      } catch (_) {
        throw new Error('GAS không trả về JSON hợp lệ (kiểm tra quyền triển khai Web App)');
      }

      const audioBase64 = result.audioBase64 || (result.data && result.data.audioBase64);
      if ((result.status !== 'success' && !result.success) || !audioBase64) {
        throw new Error(result.message || result.msg || 'GAS chưa bật nhánh action="tts" hoặc thiếu API Key TTS');
      }

      const mimeType = result.mimeType || (result.data && result.data.mimeType) || 'audio/mp3';
      return `data:${mimeType};base64,${audioBase64}`;
    } catch (err) {
      clearTimeout(timerId);
      if (activeFetchController === controller) activeFetchController = null;
      throw err;
    }
  }

  // Phát 1 file audio base64 bằng phần tử Audio đã mở khóa
  function playAudioPromise(audioSrc, btn) {
    return new Promise((resolve, reject) => {
      if (isStoppedByUser) return resolve();
      const audio = getSharedAudio();
      currentAudio = audio;
      audio.muted = false;
      audio.src = audioSrc;

      audio.onplay = () => updateBtnUI(btn, 'Dừng đọc', true);
      audio.onended = () => {
        currentAudio = null;
        resolve();
      };
      audio.onerror = (e) => {
        currentAudio = null;
        reject(e);
      };

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          currentAudio = null;
          reject(err);
        });
      }
    });
  }

  // 4. Dự phòng bằng giọng nữ trình duyệt khi offline hoặc GAS chưa bật TTS
  function speakFallbackBrowser(rawText, btn) {
    if (!('speechSynthesis' in window)) {
      resetState();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    } catch (_) {}

    const plainText = chuanHoaVanBanThuan(rawText)
      .replace(/\n+/g, '. ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!plainText) {
      resetState();
      return;
    }

    const chunks = chiaCauNganTrinhDuyet(plainText, 150);
    const voices = window.speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().includes('vi'));
    // Ưu tiên chọn giọng nữ tiếng Việt truyền cảm (Hoài My, Google Tiếng Việt, Linh, Mai...)
    const preferredVoice = voices.length > 0
      ? (voices.find((v) => /HoaiMy|Google|Linh|Mai|Female|Nu/i.test(v.name) && !/NamMinh|Male|Nam/i.test(v.name)) || voices[0])
      : null;

    let idx = 0;

    function speakNextChunk() {
      if (isStoppedByUser || idx >= chunks.length) {
        activeUtterance = null;
        resetState();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(chunks[idx]);
      utterance.lang = 'vi-VN';
      utterance.rate = CONFIG.speakingRate;
      utterance.pitch = 1.06; // Cao độ nữ nhẹ nhàng, tự nhiên
      if (preferredVoice) utterance.voice = preferredVoice;
      activeUtterance = utterance;

      utterance.onstart = () => updateBtnUI(btn, 'Dừng đọc', true);
      utterance.onend = () => {
        if (isStoppedByUser) return;
        idx++;
        speakNextChunk();
      };
      utterance.onerror = (ev) => {
        const errCode = ev && ev.error ? ev.error : '';
        if (isStoppedByUser || errCode === 'canceled' || errCode === 'interrupted') return;
        console.warn('[SpeechSynthesis Error]:', errCode);
        activeUtterance = null;
        if (btn) {
          updateBtnUI(btn, 'Chưa có giọng đọc', false);
          setTimeout(() => {
            if (!currentBtn && btn.textContent.includes('Chưa có giọng đọc')) {
              updateBtnUI(btn, 'Nghe', false);
            }
          }, 2200);
        }
        currentBtn = null;
      };

      try {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
        window.speechSynthesis.speak(utterance);
      } catch (_) {
        activeUtterance = null;
        resetState();
      }
    }

    if (fallbackTimerId) clearTimeout(fallbackTimerId);
    fallbackTimerId = setTimeout(() => {
      fallbackTimerId = null;
      if (!isStoppedByUser) speakNextChunk();
    }, 80);
  }

  // 5. Hàm điều khiển phát / dừng
  async function toggleSpeak(rawText, buttonElement = null) {
    if (currentBtn === buttonElement && (currentAudio || activeUtterance || (typeof window.speechSynthesis !== 'undefined' && window.speechSynthesis.speaking))) {
      stop();
      return;
    }

    stop();
    if (!rawText || !rawText.trim()) return;

    unlockAudio();
    isStoppedByUser = false;
    currentBtn = buttonElement;
    updateBtnUI(buttonElement, 'Đang tạo giọng...', true);

    try {
      const chunks = chiaNhoVanBan(rawText, CONFIG.maxChunkChars);

      for (let i = 0; i < chunks.length; i++) {
        if (isStoppedByUser) break;
        const plainChunk = chuanHoaVanBanThuan(chunks[i])
          .replace(/\n+/g, '. ')
          .replace(/\s+/g, ' ')
          .trim();
        const ssmlString = taoChuoiSSML(chunks[i]);
        const cacheKey = `${CONFIG.voice}_${CONFIG.speakingRate}_${CONFIG.pitch}_${plainChunk || ssmlString}`;
        let audioSrc = audioCache.get(cacheKey);

        if (!audioSrc) {
          audioSrc = await fetchAudioFromGAS(ssmlString, plainChunk);
          audioCache.set(cacheKey, audioSrc);
        }

        if (isStoppedByUser) break;
        await playAudioPromise(audioSrc, buttonElement);
      }

      if (!isStoppedByUser) resetState();

    } catch (err) {
      const reason = String(err?.cause || err?.message || err || '');
      const isUserCancel =
        isStoppedByUser ||
        reason === 'USER_STOPPED' ||
        reason === 'NEW_REQUEST_STARTED';

      if (isUserCancel) {
        return;
      }

      const isExpectedFallback =
        err?.name === 'AbortError' ||
        reason.startsWith('TTS_TIMEOUT') ||
        reason.toLowerCase().includes('abort');

      if (!isExpectedFallback) {
        console.warn('[KhoaHocTTS Fallback]:', err?.message || err);
      }

      if (!isStoppedByUser) {
        speakFallbackBrowser(rawText, buttonElement);
      }
    }
  }

  function stop() {
    isStoppedByUser = true;
    if (activeFetchController) {
      try { activeFetchController.abort('USER_STOPPED'); } catch (_) {}
      activeFetchController = null;
    }
    if (fallbackTimerId) {
      clearTimeout(fallbackTimerId);
      fallbackTimerId = null;
    }
    activeUtterance = null;
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch (_) {}
      currentAudio = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
    resetState();
  }

  function updateBtnUI(btn, label, active) {
    if (!btn) return;
    btn.innerHTML = label;
    active ? btn.classList.add('is-speaking') : btn.classList.remove('is-speaking');
  }

  function resetState() {
    updateBtnUI(currentBtn, 'Nghe', false);
    currentBtn = null;
  }

  function configure(options = {}) {
    if (options.gasWebAppUrl) CONFIG.gasWebAppUrl = options.gasWebAppUrl;
    if (options.voice) CONFIG.voice = options.voice;
    if (options.speakingRate) CONFIG.speakingRate = options.speakingRate;
    if (options.pitch) CONFIG.pitch = options.pitch;
  }

  return {
    speak: toggleSpeak,
    stop: stop,
    configure: configure,
    unlockAudio: unlockAudio,
    previewSSML: taoChuoiSSML
  };
})();
window.KhoaHocTTS = KhoaHocTTS;
