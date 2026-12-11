(() => {
  const ownerMarkers = new Set();
  let markerCounter = 0;

  function sameLocation(a, b) {
    if (!a || !b) return false;
    return Math.abs(Number(a.lat) - Number(b.lat)) < 0.000001 &&
      Math.abs(Number(a.lng) - Number(b.lng)) < 0.000001;
  }

  function findMarkerForMessage(data) {
    const loc = data?.locationData;
    if (!loc || typeof map === 'undefined') return null;

    const messageId = String(data?.id || '').trim();
    if (messageId) {
      const indexedMarker = window.ruralMarkerByMessageId?.get(messageId);
      if (indexedMarker) return indexedMarker;
    }

    const candidates = [];
    map.eachLayer(layer => {
      if (!(layer instanceof L.Marker)) return;
      const point = layer.getLatLng?.();
      if (!point || !sameLocation({ lat: point.lat, lng: point.lng }, loc)) return;
      const content = String(layer.getPopup?.()?.getContent?.() || '');
      const text = String(data.message || data.text || '');
      if (text && content.includes(text)) candidates.push(layer);
      else candidates.push(layer);
    });

    return candidates[candidates.length - 1] || null;
  }

  function getEventInterestUsers(marker) {
    return Array.isArray(marker?.__eventInterestUsers)
      ? [...new Set(marker.__eventInterestUsers.map(name => String(name || '').trim()).filter(Boolean))]
      : [];
  }

  function isEventInterested(marker) {
    const username = String(currentUsername || '').normalize('NFC').trim();
    return Boolean(username) && getEventInterestUsers(marker).some(name => name.normalize('NFC') === username);
  }

  function applyEventInterestStatus(marker, data) {
    if (!marker || !data?.ok) return;
    marker.__eventInterestUsers = Array.isArray(data.users) ? data.users : [];
    marker.__eventInterestCount = Number.isFinite(Number(data.count)) ? Number(data.count) : marker.__eventInterestUsers.length;
    marker.__eventInterestLoaded = true;
    marker.__eventInterestError = false;
  }

  function loadEventInterestStatus(marker, force = false) {
    const id = String(marker?.__deleteMessageId || '').trim();
    if (!id || typeof socket === 'undefined') return;
    if (marker.__eventInterestLoading || (marker.__eventInterestLoaded && !force)) return;

    marker.__eventInterestLoading = true;
    socket.timeout(10000).emit('get-event-interest', { id }, (err, result) => {
      marker.__eventInterestLoading = false;
      marker.__eventInterestLoaded = true;
      if (err || !result?.ok) {
        marker.__eventInterestError = true;
        console.warn('イベント参加者の取得に失敗しました:', result?.reason || err);
      } else {
        applyEventInterestStatus(marker, result);
      }
      if (marker.isPopupOpen?.()) refreshPopupActions(marker);
      window.dispatchEvent(new CustomEvent('rural-event-interest-status-updated', {
        detail: { id, users: getEventInterestUsers(marker), count: getEventInterestUsers(marker).length }
      }));
    });
  }

  function refreshMapEventInterest(data) {
    const id = String(data?.id || '').trim();
    if (!id) return;
    const marker = window.ruralMarkerByMessageId?.get(id) ||
      [...ownerMarkers].find(item => String(item?.__deleteMessageId || '').trim() === id);
    if (!marker) return;
    applyEventInterestStatus(marker, { ...data, ok: true });
    if (marker.isPopupOpen?.()) refreshPopupActions(marker);
  }

  socket.on('event-interest-updated', data => {
    refreshMapEventInterest(data);
  });

  function isMeetingMarker(marker) {
    if (marker?.__eventType === 'イベント') return true;
    const text = String(marker?.__deleteMessageText || '');
    return /待ち合わせ|待合せ|集合場所|集合時間|集合|合流|待機場所/u.test(text);
  }

  function appendRouteShareButtons(actions, marker) {
    if (!actions || !marker?.getLatLng?.() || !isMeetingMarker(marker)) return;

    const latLng = marker.getLatLng();
    if (!Number.isFinite(Number(latLng.lat)) || !Number.isFinite(Number(latLng.lng))) return;

    const wrap = document.createElement('div');
    wrap.className = 'map-route-share-popup';

    const routeButton = document.createElement('button');
    routeButton.type = 'button';
    routeButton.className = 'map-route-btn';
    routeButton.textContent = '🗺️ ルート案内';
    routeButton.title = 'Google Mapsでこの場所までのルートを開きます';
    routeButton.addEventListener('click', () => {
      const current = marker.getLatLng?.() || latLng;
      const url = window.ruralCreateGoogleMapsLocationUrl?.(current.lat, current.lng, 'directions');
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    });
    wrap.appendChild(routeButton);

    actions.appendChild(wrap);
  }

  function renderEventVisitStatus(actions, marker) {
    const isOwner = String(marker.__deleteOwnerName || '').normalize('NFC') === String(currentUsername || '').trim().normalize('NFC');
    const users = getEventInterestUsers(marker);
    const interested = isEventInterested(marker);

    actions.innerHTML = '';

    const block = document.createElement('div');
    block.className = 'map-event-visit-block';

    const description = document.createElement('div');
    description.className = 'map-help-people';
    description.textContent = isOwner
      ? '📅 このイベントはあなたの投稿です。'
      : '📅 気になるイベントを見つけたら「行ってみたい」に登録できます。';
    block.appendChild(description);

    const count = document.createElement('div');
    count.className = 'map-help-count map-event-interest-count';
    count.textContent = '👥 行ってみたい：' + users.length + '人';
    block.appendChild(count);

    const names = document.createElement('div');
    names.className = 'map-help-people map-event-interest-names';
    if (!marker.__eventInterestLoaded) {
      names.textContent = '参加者を読み込んでいます…';
    } else if (marker.__eventInterestError) {
      names.textContent = '参加者情報を取得できませんでした。';
    } else if (!users.length) {
      names.textContent = 'まだ登録した人はいません。';
    } else {
      const visibleNames = users.slice(0, 20);
      const extra = users.length > visibleNames.length ? '、ほか' + (users.length - visibleNames.length) + '人' : '';
      names.textContent = '参加者：' + visibleNames.join('、') + extra;
    }
    block.appendChild(names);

    if (!isOwner) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = interested ? 'map-event-interest-btn interested' : 'map-event-interest-btn';
      button.textContent = interested ? '✅ 行ってみたい（登録済み）' : '📅 行ってみたい';
      button.disabled = !marker.__eventInterestLoaded || marker.__eventInterestLoading;

      button.addEventListener('click', () => {
        const id = String(marker.__deleteMessageId || '').trim();
        if (!id) return;
        button.disabled = true;
        button.textContent = '更新中…';

        socket.timeout(10000).emit('toggle-event-interest', { id }, (err, result) => {
          if (err || !result?.ok) {
            button.disabled = false;
            button.textContent = isEventInterested(marker) ? '✅ 行ってみたい（登録済み）' : '📅 行ってみたい';
            if (typeof setStatus === 'function') {
              setStatus(result?.reason === 'unauthorized'
                ? 'チャットに参加してから登録してください。'
                : result?.reason === 'not-event'
                  ? 'イベント投稿ではありません。'
                  : '「行ってみたい」の更新に失敗しました。');
            }
            return;
          }

          applyEventInterestStatus(marker, result);
          if (marker.isPopupOpen?.()) refreshPopupActions(marker);
          if (typeof setStatus === 'function') {
            setStatus(result.interested
              ? '「行ってみたい」に登録しました。'
              : '「行ってみたい」を取り消しました。');
          }
        });
      });

      block.appendChild(button);
    }

    actions.appendChild(block);
    loadEventInterestStatus(marker);
  }

  function renderTrafficThanksStatus(actions, marker) {
    const thanksUsers = Array.isArray(marker.__reactions?.thanks) ? marker.__reactions.thanks : [];
    const me = String(currentUsername || '').trim();
    const thanked = me && thanksUsers.includes(me);

    const block = document.createElement('div');
    block.className = 'map-traffic-thanks-block';

    const description = document.createElement('div');
    description.className = 'map-help-people';
    description.textContent = '🙏 交通障害を知らせてくれた投稿者に、感謝を伝えられます。';
    block.appendChild(description);

    const count = document.createElement('div');
    count.className = 'map-help-count';
    count.textContent = `🙏 ありがとう：${thanksUsers.length}人`;
    block.appendChild(count);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = thanked ? 'map-traffic-thanks-btn thanked' : 'map-traffic-thanks-btn';
    button.textContent = thanked ? '✅ ありがとう済み' : '🙏 ありがとう';
    button.title = thanked ? 'ありがとうを取り消す' : '交通情報を伝えてくれたことに感謝を伝える';
    button.disabled = !me;

    button.addEventListener('click', () => {
      if (!me || !marker.__deleteMessageId) {
        if (typeof setStatus === 'function') setStatus('ログインしてから「ありがとう」を送信してください。');
        return;
      }

      button.disabled = true;
      button.textContent = '送信中…';

      socket.timeout(10000).emit('toggle-reaction', {
        id: marker.__deleteMessageId,
        reaction: 'thanks'
      }, (err, result) => {
        if (err || !result?.ok) {
          button.disabled = false;
          button.textContent = thanked ? '✅ ありがとう済み' : '🙏 ありがとう';
          if (typeof setStatus === 'function') {
            const message = result?.reason === 'not-found'
              ? '投稿が見つかりません。'
              : result?.reason === 'unauthorized'
                ? 'ログインしてから「ありがとう」を送信してください。'
                : '「ありがとう」の更新に失敗しました。';
            setStatus(message);
          }
          return;
        }

        marker.__reactions = result.reactions && typeof result.reactions === 'object'
          ? result.reactions
          : { like: [], helpful: [], thanks: [] };
        renderTrafficThanksStatus(actions, marker);

        if (typeof setStatus === 'function') {
          const active = Array.isArray(marker.__reactions.thanks) && marker.__reactions.thanks.includes(me);
          setStatus(active ? '交通情報を知らせてくれた投稿者に「ありがとう」を伝えました。' : '「ありがとう」を取り消しました。');
        }
      });
    });

    if (!me) {
      button.title = 'ログインすると「ありがとう」を送れます';
    }

    block.appendChild(button);
    actions.appendChild(block);
  }

  function renderHelpStatus(actions, marker) {
    // イベント投稿は「手伝える」ではなく「行ってみたい」を表示します。
    if (marker.__eventType === 'イベント') {
      renderEventVisitStatus(actions, marker);
      return;
    }

    // 交通障害のマップピンでは「手伝える」や「ルート案内」ではなく、
    // 情報提供者への感謝を伝える「ありがとう」を表示します。
    if (marker.__eventType === '交通障害') {
      actions.innerHTML = '';
      renderTrafficThanksStatus(actions, marker);
      return;
    }

    const helpUsers = Array.isArray(marker.__helpUsers) ? marker.__helpUsers : [];
    const confirmedUsers = Array.isArray(marker.__helpConfirmedUsers) ? marker.__helpConfirmedUsers : [];
    const isOwner = marker.__deleteOwnerName === currentUsername;
    const helping = !isOwner && helpUsers.includes(currentUsername);
    const names = helpUsers.slice(0, 8).map(name => String(name)).join('、');
    const extra = helpUsers.length > 8 ? ` ほか${helpUsers.length - 8}人` : '';

    actions.innerHTML = '';
    appendRouteShareButtons(actions, marker);

    const block = document.createElement('div');
    block.className = 'map-help-block';

    const count = document.createElement('div');
    count.className = 'map-help-count';
    count.textContent = `🙋 手伝える人：${helpUsers.length}人`;
    block.appendChild(count);

    if (helpUsers.length) {
      const people = document.createElement('div');
      people.className = 'map-help-people';
      people.textContent = `参加者：${names}${extra}`;
      block.appendChild(people);
    } else {
      const empty = document.createElement('div');
      empty.className = 'map-help-people';
      empty.textContent = 'まだ手伝える人はいません。';
      block.appendChild(empty);
    }

    if (isOwner && helpUsers.length) {
      const confirmTitle = document.createElement('div');
      confirmTitle.className = 'map-help-people';
      confirmTitle.textContent = '実際に手伝いに来た人を確認してください。';
      block.appendChild(confirmTitle);

      helpUsers.forEach(helperUsername => {
        const row = document.createElement('div');
        row.className = 'map-help-confirm-row';

        const name = document.createElement('span');
        name.className = 'map-help-confirm-name';
        name.textContent = String(helperUsername);
        row.appendChild(name);

        const confirmed = confirmedUsers.includes(helperUsername);
        const confirmButton = document.createElement('button');
        confirmButton.type = 'button';
        confirmButton.className = 'map-help-confirm-btn';
        confirmButton.textContent = confirmed ? '✅ 来た（確認済み）' : '📍 来た！';
        confirmButton.disabled = confirmed;

        if (!confirmed) {
          confirmButton.addEventListener('click', () => {
            confirmButton.disabled = true;
            confirmButton.textContent = '確認中…';

            socket.emit('confirm-help', {
              id: marker.__deleteMessageId,
              helperUsername
            }, result => {
              if (!result?.ok) {
                confirmButton.disabled = false;
                confirmButton.textContent = '📍 来た！';
                if (typeof setStatus === 'function') {
                  const messages = {
                    'not-owner': '投稿者本人だけが「来た！」を押せます。',
                    'not-helper': 'この人は「手伝える」に参加していません。',
                    'not-found': '投稿が見つかりません。',
                    'unauthorized': 'ログインしてから確認してください。',
                    'server-error': '確認中にエラーが発生しました。'
                  };
                  setStatus(messages[result.reason] || '確認に失敗しました。');
                }
                return;
              }

              marker.__helpConfirmedUsers = Array.isArray(result.helpConfirmedUsers)
                ? result.helpConfirmedUsers
                : [...confirmedUsers, helperUsername];
              renderHelpStatus(actions, marker);
              if (typeof setStatus === 'function') {
                setStatus(`「${helperUsername}」さんが実際に手伝ったことを確認しました。${Number(result.points || 0)}pt付与しました。`);
              }
            });
          });
        }

        row.appendChild(confirmButton);
        block.appendChild(row);
      });
    }

    if (isOwner) {
      if (!helpUsers.length) {
        const ownerNotice = document.createElement('div');
        ownerNotice.className = 'map-help-people';
        ownerNotice.textContent = '🙅 自分の投稿には「手伝える」はできません。';
        block.appendChild(ownerNotice);
      }
      actions.appendChild(block);
      return;
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.className = helping ? 'map-help-btn helping' : 'map-help-btn';
    button.textContent = helping ? '✅ 手伝えるを取り消す' : '🙋 手伝える';
    button.addEventListener('click', () => {
      if (!currentUsername) return;
      button.disabled = true;
      button.textContent = '更新中…';

      socket.emit('toggle-help', { id: marker.__deleteMessageId }, result => {
        button.disabled = false;
        if (!result?.ok) {
          button.textContent = helping ? '✅ 手伝えるを取り消す' : '🙋 手伝える';
          if (typeof setStatus === 'function') {
            const messages = {
              'not-found': '投稿が見つかりません。',
              'unauthorized': 'ログインしてから参加してください。',
              'own-post': '自分の投稿には「手伝える」はできません。',
              'not-helpable': 'この投稿は「手伝える」に対応していません。',
              'server-error': '手伝える人の登録に失敗しました。'
            };
            setStatus(messages[result.reason] || '更新に失敗しました。');
          }
          return;
        }

        marker.__helpUsers = Array.isArray(result.helpUsers) ? result.helpUsers : [];
        marker.__helpConfirmedUsers = Array.isArray(result.helpConfirmedUsers) ? result.helpConfirmedUsers : [];
        renderHelpStatus(actions, marker);
        if (typeof setStatus === 'function') {
          setStatus(result.helping
            ? '「手伝える」に参加しました。実際に手伝ったあと、投稿者が「来た！」を押すと10ptもらえます。'
            : '「手伝える」を取り消しました。');
        }
      });
    });
    block.appendChild(button);

    if (helping && !confirmedUsers.includes(currentUsername)) {
      const note = document.createElement('div');
      note.className = 'map-help-people';
      note.textContent = '⭐ 投稿者が「来た！」を押すと地域ポイント10ptが付与されます。';
      block.appendChild(note);
    }

    if (confirmedUsers.includes(currentUsername)) {
      const done = document.createElement('div');
      done.className = 'map-help-people';
      done.textContent = '🎉 投稿者に「来た！」と確認され、地域ポイントが付与されました。';
      block.appendChild(done);
    }

    actions.appendChild(block);
  }

  function ensurePopupActions(marker) {
    const popup = marker?.getPopup?.();
    const popupElement = popup?.getElement?.();
    const content = popupElement?.querySelector?.('.leaflet-popup-content');
    if (!content) return null;

    let actions = content.querySelector('.map-pin-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'map-pin-actions';
      content.appendChild(actions);
    }
    return actions;
  }

  function refreshPopupActions(marker) {
    if (!marker?.getPopup?.()) return;
    const actions = ensurePopupActions(marker);
    if (!actions) return;
    actions.innerHTML = '';
    renderHelpStatus(actions, marker);

    // ゲストは再ログインするとSocket IDが変わるため、所有者判定はニックネームで行います。
    if (String(marker.__deleteOwnerName || '').normalize('NFC') !== String(currentUsername || '').trim().normalize('NFC')) return;
    if (!marker.__deleteMessageId) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'map-delete-btn';
    button.textContent = '🗑 このピンを削除';
    button.addEventListener('click', () => {
      if (!window.confirm('この投稿の地図ピンを削除しますか？')) return;

      button.disabled = true;
      button.textContent = '削除中…';

      socket.emit('delete-map-pin', { id: marker.__deleteMessageId }, result => {
        if (!result?.ok) {
          button.disabled = false;
          button.textContent = '🗑 このピンを削除';
          if (typeof setStatus === 'function') {
            const messages = {
              'not-owner': 'この投稿は削除できません。',
              'not-found': '投稿が見つかりません。',
              'server-error': '削除中にエラーが発生しました。'
            };
            setStatus(messages[result.reason] || 'ピンの削除に失敗しました。');
          }
          return;
        }

        marker.__deletedByOwner = true;
        if (typeof map !== 'undefined' && map.hasLayer(marker)) map.removeLayer(marker);
        if (typeof setStatus === 'function') setStatus('投稿したピンを削除しました。');
      });
    });
    actions.appendChild(button);
  }

  window.ruralRefreshMapPopupActions = refreshPopupActions;

  function addDeleteControl(marker) {
    if (!marker || marker.__deleteControlReady || !marker.getPopup?.()) return;
    marker.__deleteControlReady = true;

    const popup = marker.getPopup();
    marker.__originalPopupContent = String(popup.getContent() || '');

    marker.on('popupopen', () => {
      refreshPopupActions(marker);
    });

    // client.js が住所確認などで setPopupContent() を実行しても、
    // 「行ってみたい」「手伝える」などの操作欄が消えないように復元します。
    popup.on?.('contentupdate', () => {
      window.setTimeout(() => {
        if (marker.isPopupOpen?.()) refreshPopupActions(marker);
      }, 0);
    });
  }
  const style = document.createElement('style');
  style.id = 'map-event-interest-style';
  style.textContent = `
    .map-event-interest-btn{width:100%;border:1px solid #d8c38b;background:#fff8dd;color:#6f5615;border-radius:10px;padding:10px 12px;font-weight:700;cursor:pointer;margin-top:8px}
    .map-event-interest-btn:hover:not(:disabled){background:#fff0b8}
    .map-event-interest-btn.interested{border-color:#d6a83d;background:#fff2b8;color:#694d0b}
    .map-event-interest-btn:disabled{opacity:.65;cursor:wait}
    .map-event-interest-count,
    .map-event-interest-names{
      color:#263a31!important;
      font-weight:600;
      line-height:1.6;
    }
    .map-traffic-thanks-block{margin-top:8px;padding:9px 10px;border:1px solid #e1d7be;background:#fffaf0;border-radius:10px}
    .map-traffic-thanks-block .map-help-count{margin-top:5px}
    .map-traffic-thanks-btn{width:100%;border:1px solid #d6b36a;background:#fff3cd;color:#6b5117;border-radius:9px;padding:9px 10px;margin-top:7px;font:inherit;font-size:12px;font-weight:800;cursor:pointer}
    .map-traffic-thanks-btn:hover:not(:disabled){background:#ffe7a4}
    .map-traffic-thanks-btn.thanked{border-color:#c89b37;background:#ffe6a8;color:#60470d}
    .map-traffic-thanks-btn:disabled{opacity:.6;cursor:wait}
    .map-route-share-popup{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
    .map-route-share-popup button{border:1px solid #bfcfc1;background:#fff;color:#294237;border-radius:9px;padding:8px 10px;font:inherit;font-size:11px;font-weight:700;cursor:pointer}
    .map-route-share-popup button:hover:not(:disabled){background:#eef5ef}
    .map-route-share-popup button:disabled{opacity:.6;cursor:wait}
  `;
  document.head.appendChild(style);

  const originalMarker = L.marker.bind(L);
  L.marker = function(latlng, options = {}) {
    const marker = originalMarker(latlng, options);
    marker.__deleteMarkerId = `map-pin-${++markerCounter}`;
    marker.__deleteOwnerName = null;
    marker.__deleteOwnerUserId = null;
    marker.__deleteMessageId = null;
    marker.__eventType = null;
    marker.__helpUsers = [];
    marker.__helpConfirmedUsers = [];
    marker.__reactions = { like: [], helpful: [], thanks: [] };
    return marker;
  };

  function decorateMarkerFromMessage(data) {
    if (!data?.locationData) return;
    const marker = findMarkerForMessage(data);
    if (!marker) return;

    marker.__deleteOwnerName = typeof data.username === 'string' ? data.username : null;
    marker.__deleteOwnerUserId = typeof data.userId === 'string' ? data.userId : null;
    marker.__deleteMessageId = typeof data.id === 'string' ? data.id : null;
    marker.__eventType = typeof data.locationData?.eventType === 'string' ? data.locationData.eventType : null;
    marker.__deleteMessageText = typeof data.message === 'string' ? data.message : (typeof data.text === 'string' ? data.text : '');
    marker.__helpUsers = Array.isArray(data.helpUsers) ? data.helpUsers : [];
    marker.__helpConfirmedUsers = Array.isArray(data.helpConfirmedUsers) ? data.helpConfirmedUsers : [];
    marker.__reactions = data.reactions && typeof data.reactions === 'object'
      ? data.reactions
      : { like: [], helpful: [], thanks: [] };
    ownerMarkers.add(marker);
    addDeleteControl(marker);
  }

  socket.on('receive-message', decorateMarkerFromMessage);

  socket.on('chat-history', history => {
    for (const data of Array.isArray(history) ? history : []) {
      decorateMarkerFromMessage(data);
    }
  });

  socket.on('message-reactions-updated', data => {
    const id = typeof data?.id === 'string' ? data.id.trim() : '';
    if (!id || typeof map === 'undefined') return;

    const layer = window.ruralMarkerByMessageId?.get(id);
    if (!layer) return;

    layer.__reactions = data.reactions && typeof data.reactions === 'object'
      ? data.reactions
      : { like: [], helpful: [], thanks: [] };

    const popup = layer.getPopup?.();
    const popupElement = popup?.getElement?.();
    if (popupElement?.querySelector?.('.map-pin-actions')) refreshPopupActions(layer);
  });

  socket.on('map-pin-help-updated', data => {
    const id = typeof data?.id === 'string' ? data.id : '';
    if (!id || typeof map === 'undefined') return;

    const layer = window.ruralMarkerByMessageId?.get(id);
    if (!layer) return;
    layer.__helpUsers = Array.isArray(data.helpUsers) ? data.helpUsers : [];
    layer.__helpConfirmedUsers = Array.isArray(data.helpConfirmedUsers) ? data.helpConfirmedUsers : layer.__helpConfirmedUsers;

    const popup = layer.getPopup?.();
    const popupElement = popup?.getElement?.();
    if (popupElement?.querySelector?.('.map-pin-actions')) refreshPopupActions(layer);
  });

  socket.on('map-pin-help-confirmed', data => {
    const id = typeof data?.id === 'string' ? data.id : '';
    if (!id || typeof map === 'undefined') return;

    const layer = window.ruralMarkerByMessageId?.get(id);
    if (!layer) return;
    layer.__helpConfirmedUsers = Array.isArray(data.helpConfirmedUsers)
      ? data.helpConfirmedUsers
      : [...(layer.__helpConfirmedUsers || []), data.helperUsername];

    const popup = layer.getPopup?.();
    const popupElement = popup?.getElement?.();
    if (popupElement?.querySelector?.('.map-pin-actions')) refreshPopupActions(layer);
  });

  socket.on('map-pin-deleted', data => {
    const id = typeof data?.id === 'string' ? data.id : '';
    if (!id || typeof map === 'undefined') return;

    const layer = window.ruralMarkerByMessageId?.get(id);
    if (!layer) return;
    layer.__deletedByOwner = true;
    if (map.hasLayer(layer)) map.removeLayer(layer);
    window.ruralMarkerByMessageId?.delete(id);
  });

  document.addEventListener('click', event => {
    if (!event.target.closest('.map-filter') || typeof map === 'undefined') return;
    setTimeout(() => {
      ownerMarkers.forEach(marker => {
        if (marker.__deletedByOwner && map.hasLayer(marker)) map.removeLayer(marker);
      });
    }, 0);
  });
})();
