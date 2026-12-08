(() => {
  const messages = document.getElementById('messages');
  if (!messages) return;

  const normalizeText = value => String(value || '')
    .replace(/\s+/gu, ' ')
    .trim();

  function getMessageText(article) {
    const bubble = article?.querySelector('.message-bubble');
    if (!bubble) return '';

    const clone = bubble.cloneNode(true);
    clone.querySelectorAll('span').forEach(el => el.remove());
    return normalizeText(clone.textContent);
  }

  /**
   * 【チャット投稿と地図ピンの対応付け】
   * まず投稿IDをキーにしたMapからピンを検索し、通常はこの方法で対応付けます。
   * IDで見つからない場合は、地図上のマーカーのポップアップ本文とチャット本文を照合します。
   * 対応するマーカーが見つからなければnullを返し、誤った場所へ移動しないようにします。
   */
  // 【見どころ：チャット投稿と地図ピンの対応付け】
  // まず投稿IDを使った索引からピンを探し、見つからない場合は地図上のピンのポップアップ本文と
  // チャット本文を比較して候補を探します。IDを優先することで、同じ文章の投稿がある場合も誤対応を減らします。
  function findMarkerForMessageText(messageText, article) {
    const map = window.ruralMap;
    if (!map || !messageText) return null;

    const messageId = String(article?.dataset?.messageId || '').trim();
    if (messageId) {
      const indexedMarker = window.ruralMarkerByMessageId?.get(messageId);
      if (indexedMarker) return indexedMarker;
    }

    const candidates = [];
    map.eachLayer(layer => {
      if (!(layer instanceof L.Marker)) return;
      const popupText = normalizeText(layer.getPopup?.()?.getContent?.()
        ?.replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' '));
      if (popupText && popupText.includes(messageText)) candidates.push(layer);
    });

    return candidates[candidates.length - 1] || null;
  }

  /**
   * 【チャットから地図を開くリンクの設定】
   * 位置情報を持つ通常投稿だけに操作を追加し、返信投稿には地図リンクを付けません。
   * 投稿本文をクリックするかEnter／Spaceキーを押すと、対応するピンへ地図を移動して詳細を開きます。
   * 画面の再描画で同じイベントが重複登録されないよう、設定済みフラグも確認します。
   */
  // 地図上の位置情報を持つ通常投稿に「地図で見る」操作を付ける関数です。
  // 返信投稿は元投稿と混同しないよう対象外にし、クリックだけでなくEnter・Spaceキーでも操作できるようにします。
  function attachMapLink(article) {
    if (!article) return;

    // 返信メッセージには地図リンクを一切付けません。
    // データの受信順や再描画で一度リンク用クラスが付いてしまった場合も、
    // ここで確実に解除して「🗺️ 地図で見る」を表示しないようにします。
    const replyToId = String(article.dataset.replyToId || '').trim();
    const hasReplyElement = Boolean(article.querySelector(':scope > .message-reply'));
    const isReplyMessage = Boolean(replyToId) || article.classList.contains('reply-message') || hasReplyElement;
    if (isReplyMessage) {
      article.classList.remove('has-map-link');
      delete article.dataset.mapLinkReady;

      const bubble = article.querySelector('.message-bubble');
      if (bubble) {
        bubble.removeAttribute('title');
        bubble.removeAttribute('role');
        bubble.removeAttribute('tabindex');
      }
      return;
    }

    if (article.dataset.mapLinkReady === 'true') return;

    // 地図情報を持つ通常投稿だけを対象にします。
    if (article.dataset.location !== '1') return;

    const messageText = getMessageText(article);
    if (!messageText) return;

    const marker = findMarkerForMessageText(messageText, article);
    if (!marker) return;

    article.dataset.mapLinkReady = 'true';
    article.classList.add('has-map-link');

    const bubble = article.querySelector('.message-bubble');
    if (!bubble) return;

    bubble.title = 'クリックすると地図上の場所を表示します';
    bubble.setAttribute('role', 'button');
    bubble.tabIndex = 0;

    // 投稿を選択したら地図のフィルターを解除し、該当ピンへ地図を移動してポップアップを開きます。
    const openMap = () => {
      const map = window.ruralMap;
      if (!map || !marker.getLatLng) return;

      const latLng = marker.getLatLng();
      if (typeof window.setMapEventFilter === 'function') {
        window.setMapEventFilter('all');
      }

      map.setView(latLng, Math.max(map.getZoom(), 16), { animate: true });
      marker.openPopup();
    };

    bubble.addEventListener('click', openMap);
    bubble.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMap();
      }
    });
  }

  // チャット欄に表示されている投稿を走査し、各投稿に対応する地図リンクを設定します。
  function scanMessages() {
    messages.querySelectorAll('.message').forEach(attachMapLink);
  }

  const style = document.createElement('style');
  style.textContent = `
    .message.has-map-link .message-bubble {
      cursor: pointer;
      transition: box-shadow .15s ease, transform .15s ease;
    }
    .message.has-map-link .message-bubble:hover {
      box-shadow: 0 3px 12px rgba(0, 0, 0, .12);
      transform: translateY(-1px);
    }
    .message.has-map-link .message-bubble:focus-visible {
      outline: 2px solid #2f80ed;
      outline-offset: 2px;
    }
    .message.has-map-link .message-bubble::after {
      content: '  🗺️ 地図で見る';
      display: inline-block;
      margin-left: 6px;
      font-size: 11px;
      font-weight: 700;
      opacity: .65;
    }
  `;
  document.head.appendChild(style);

  let scanScheduled = false;
  const scheduleScan = () => {
    if (scanScheduled || window.__ruralHistoryLoading) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      if (!window.__ruralHistoryLoading) scanMessages();
    });
  };

  const observer = new MutationObserver(() => {
    scheduleScan();
  });
  observer.observe(messages, { childList: true, subtree: true });

  if (typeof socket !== 'undefined') {
    socket.on('chat-history-end', scheduleScan);
  }
  scheduleScan();
})();

/* 地図ピンは最新100個まで表示します。101個目が追加されたら最古のピンを1個だけ削除します。 */
(() => {
  const MAX_MAP_MARKERS = 100;
  const trackedMarkers = [];

  if (typeof map === 'undefined' || typeof L === 'undefined') return;

  function cleanupDeletedMarkers() {
    for (let i = trackedMarkers.length - 1; i >= 0; i -= 1) {
      if (trackedMarkers[i]?.__deletedByOwner) {
        trackedMarkers.splice(i, 1);
      }
    }
  }

  function pruneOldMarkers() {
    cleanupDeletedMarkers();

    while (trackedMarkers.length > MAX_MAP_MARKERS) {
      const oldestMarker = trackedMarkers.shift();
      if (!oldestMarker) continue;

      oldestMarker.__removedByMarkerLimit = true;
      if (map.hasLayer(oldestMarker)) {
        map.removeLayer(oldestMarker);
      }
    }
  }

  map.eachLayer(layer => {
    if (!(layer instanceof L.Marker)) return;
    if (layer.__removedByMarkerLimit) return;
    if (!trackedMarkers.includes(layer)) trackedMarkers.push(layer);
  });
  pruneOldMarkers();

  const previousMarkerFactory = L.marker.bind(L);
  L.marker = function(latlng, options = {}) {
    const marker = previousMarkerFactory(latlng, options);
    const previousAddTo = marker.addTo.bind(marker);

    marker.addTo = function(targetMap) {
      const result = previousAddTo(targetMap);

      if (targetMap === map && !marker.__ruralCluster && !marker.__mapMarkerLimitTracked) {
        marker.__mapMarkerLimitTracked = true;
        trackedMarkers.push(marker);
        pruneOldMarkers();
      }

      return result;
    };

    return marker;
  };

  socket.on('map-pin-deleted', ({ id } = {}) => {
    if (typeof id !== 'string' || !id) return;

    map.eachLayer(layer => {
      if (layer?.__deleteMessageId === id) {
        layer.__deletedByOwner = true;
      }
    });
    cleanupDeletedMarkers();
  });

  window.getMapMarkerCount = () => {
    cleanupDeletedMarkers();
    return trackedMarkers.filter(marker => !marker.__removedByMarkerLimit).length;
  };
})();

/*
 * ログイン後に表示されるまで #map が hidden の状態で初期化されるため、
 * 表示されたタイミングでLeafletのサイズを再計算します。
 */
(() => {
  const refreshMapSize = () => {
    const map = window.ruralMap;
    const chatMain = document.getElementById('chat-main');
    const mapPanel = document.querySelector('.map-panel');
    if (!map || !chatMain || chatMain.hidden || !mapPanel) return;
    if (mapPanel.offsetWidth <= 0 || mapPanel.offsetHeight <= 0) return;
    map.invalidateSize(true);
  };

  const observer = new MutationObserver(refreshMapSize);
  const chatMain = document.getElementById('chat-main');
  if (chatMain) observer.observe(chatMain, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });

  window.addEventListener('resize', refreshMapSize);
  setTimeout(refreshMapSize, 0);
  setTimeout(refreshMapSize, 200);
  setTimeout(refreshMapSize, 600);

  // 「名前だけで参加」の場合は、メールログイン時と違って
  // rural-account-authenticated イベントが発生しないため、
  // username-accepted を直接受け取って初期表示を解除します。
  if (typeof socket !== 'undefined') {
    socket.on('username-accepted', () => {
      document.body.classList.remove('pre-auth');
      setTimeout(refreshMapSize, 0);
      setTimeout(refreshMapSize, 150);
      setTimeout(refreshMapSize, 500);
    });
  }
})();
