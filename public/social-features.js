(() => {
  if (window.__ruralSocialFeaturesInitialized) return;
  window.__ruralSocialFeaturesInitialized = true;

  const $ = id => document.getElementById(id);
  const messagesEl = $('messages');
  const notifyBtn = $('notify-btn');
  const leaderboardBtn = $('leaderboard-btn');
  const blockedUsersBtn = $('blocked-users-btn');
  const unreadBtn = $('unread-btn');
  const unreadCountEl = $('unread-count');
  const loadMoreBtn = $('load-more-btn');
  const replyPreview = $('reply-preview');
  const replyPreviewUser = $('reply-preview-user');
  const replyPreviewText = $('reply-preview-text');
  const replyCancel = $('reply-cancel');
  const mobileTabs = document.querySelectorAll('.mobile-view-tab');

  if (!messagesEl || typeof socket === 'undefined') return;

  const REACTION_TYPES = [
    { key: 'like', label: '👍', title: 'いいね' },
    { key: 'thanks', label: '🙏', title: 'ありがとう' },
    { key: 'helpful', label: '👌', title: 'グッド' }
  ];
  const HELPABLE_EVENT_TYPE = '助け合い';
  const EVENT_EVENT_TYPE = 'イベント';
  const BLOCKED_KEY = 'rural-blocked-users-v1';
  let unreadCount = 0;
  let loadMoreBusy = false;
  let hasMoreHistory = false;
  let clusters = [];
  let clusterRefreshTimer = null;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>\"]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
  }

  function injectStyles() {
    if ($('rural-social-features-style')) return;
    const style = document.createElement('style');
    style.id = 'rural-social-features-style';
    style.textContent = `
      .chat-toolbar{padding:9px 10px;border-bottom:1px solid var(--chat-border,#e3e9e0);background:var(--chat-panel-soft,#f8faf7)}
      .chat-toolbar-actions{display:flex;gap:6px;align-items:center}
      .chat-tool-action{border:1px solid var(--chat-input,#bdcbbd);border-radius:8px;padding:8px 9px;background:var(--chat-input-bg,#fff);color:var(--chat-text,#294237);cursor:pointer;font:inherit;font-size:11px;font-weight:700;white-space:nowrap}
      .chat-tool-action:hover{background:var(--chat-surface,#eef4ec)}
      .unread-btn{background:var(--rural-chat,#2f7d4a);color:#fff;border-color:var(--rural-chat,#2f7d4a)}
      .load-more-btn{display:block;width:calc(100% - 20px);margin:8px 10px 0;border:1px solid var(--chat-input,#bdcbbd);border-radius:8px;background:var(--chat-input-bg,#fff);color:var(--chat-text,#294237);padding:7px 10px;font:inherit;font-size:11px;font-weight:700;cursor:pointer}
      .load-more-btn:disabled{opacity:.6;cursor:wait}
      .message{position:relative;transition:box-shadow .16s ease,opacity .16s ease}
      .message.rural-highlight{box-shadow:0 0 0 3px color-mix(in srgb,var(--rural-chat,#2f7d4a) 25%,transparent)}
      .message.rural-blocked{display:none!important}
      .message-type-badge,.message-resolved-badge{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:2px 7px;color:#fff;font-size:10px;font-weight:800;margin-right:5px}
      .message-resolved-badge{background:#4d8762}
      .message-badges{min-height:0;margin-bottom:4px}
      .message-reply{display:flex;flex-direction:column;gap:2px;margin-bottom:6px;padding:7px 9px;border-left:3px solid var(--rural-chat,#2f7d4a);border-radius:6px;background:var(--chat-panel-soft,#f3f7f1);color:var(--chat-text-soft,#65726b);font-size:11px;cursor:pointer;transition:background-color .15s ease,transform .15s ease}
      .message-reply:hover{background:var(--chat-surface,#e9f3ea);transform:translateY(-1px)}
      .message-reply:focus-visible{outline:2px solid var(--rural-chat,#2f7d4a);outline-offset:2px}
      .message-reply-label{font-size:10px;font-weight:800;color:var(--rural-chat-strong,#265b3b)}
      .message-reply-quote{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
      .message-replies{margin:8px 0 0 12px;padding:7px 0 0 10px;border-left:2px solid var(--rural-chat,#2f7d4a)}
      .message-replies-toggle{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--chat-input,#c3cec1);border-radius:999px;background:var(--chat-input-bg,#fff);color:var(--chat-text-soft,#64746b);padding:3px 8px;margin:0 0 6px;font:inherit;font-size:10px;font-weight:800;cursor:pointer}
      .message-replies-toggle:hover{background:var(--chat-surface,#edf3eb)}
      .message-replies-toggle.collapsed{opacity:.82}
      .message-replies-list{display:flex;flex-direction:column;gap:5px}
      .message-replies-list[hidden]{display:none}
      .message.reply-message{margin:0;padding:7px 9px;background:color-mix(in srgb,var(--rural-chat,#2f7d4a) 6%,var(--chat-surface,#f1f5ee));border:1px solid color-mix(in srgb,var(--rural-chat,#2f7d4a) 20%,var(--chat-input,#c3cec1));border-left:3px solid var(--rural-chat,#2f7d4a);border-radius:8px;font-size:11px}
      .message.reply-message .message-header{font-size:10px;margin-bottom:3px}
      .message.reply-message .message-bubble{font-size:11px;line-height:1.4}
      .message.reply-message .message-reply{margin:0 0 4px;padding:3px 6px;border-left-width:2px;border-radius:4px;font-size:9px}
      .message.reply-message .message-reply-label{font-size:9px}
      .message.reply-message .message-reply-quote{font-size:9px}
      .message.reply-message .message-actions{margin-top:4px;gap:3px}
      .message.reply-message .message-action-btn{font-size:9px;padding:3px 6px}
      .message-actions{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:7px}
      .map-post-reactions{margin-top:8px;padding-top:7px;border-top:1px solid var(--theme-border-soft,#dce6db)}
      .map-post-reactions-title{margin-bottom:5px;color:var(--theme-text-soft,#64746b);font-size:10px;font-weight:800}
      .map-post-reactions-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
      .message-action-btn{border:1px solid var(--chat-input,#c3cec1);border-radius:999px;padding:4px 7px;background:var(--chat-input-bg,#fff);color:var(--chat-text,#30483b);font:inherit;font-size:10px;cursor:pointer}
      .message-action-btn:hover{background:var(--chat-surface,#edf3eb)}
      .message-action-btn:disabled{opacity:.55;cursor:wait}
      .message-action-btn.active{border-color:var(--rural-chat,#2f7d4a);background:var(--chat-surface,#e9f3ea);color:var(--rural-chat-strong,#265b3b);font-weight:800}
      .message-actions-spacer{flex:1}
      .message-more-actions{font-size:10px}
      .reply-preview{display:flex;align-items:center;justify-content:space-between;gap:9px;padding:7px 10px;background:var(--chat-panel-soft,#f3f7f1);border-top:1px solid var(--chat-border,#e3e9e0);color:var(--chat-text-soft,#66746c)}
      .reply-preview>div{min-width:0;overflow:hidden}
      .reply-preview span{font-size:10px}
      .reply-preview strong{color:var(--chat-text,#294237);font-size:11px}
      .reply-preview p{margin:2px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px}
      .reply-preview>button{flex:0 0 auto;border:0;border-radius:7px;background:var(--chat-input-bg,#fff);color:var(--chat-text,#294237);font-size:17px;width:28px;height:28px;cursor:pointer}
      .rural-modal{position:fixed;inset:0;z-index:11000;display:grid;place-items:center;padding:18px}
      .rural-modal[hidden]{display:none}
      .rural-modal-backdrop{position:absolute;inset:0;background:rgba(15,28,20,.48);backdrop-filter:blur(2px)}
      .rural-modal-box{position:relative;z-index:1;width:min(560px,100%);max-height:min(78vh,720px);overflow:auto;background:var(--theme-panel,#fff);color:var(--theme-text,#294237);border:1px solid var(--theme-border-soft,#d7e2d4);border-radius:16px;box-shadow:0 20px 60px rgba(15,35,24,.28)}
      .rural-modal-head{display:flex;align-items:center;justify-content:space-between;padding:15px 17px;border-bottom:1px solid var(--theme-border-soft,#e3e9e0);position:sticky;top:0;background:var(--theme-panel,#fff);z-index:2}
      .rural-modal-head h2{margin:0;font-size:18px;color:var(--theme-text,#294237)}
      .rural-modal-close{border:0;background:var(--theme-main-soft,#edf3eb);color:var(--theme-text,#294237);width:34px;height:34px;border-radius:9px;cursor:pointer;font-size:18px}
      .rural-modal-body{padding:15px 17px}
      .leader-row{display:grid;grid-template-columns:38px 1fr auto;align-items:center;gap:10px;padding:11px 5px;border-bottom:1px solid var(--theme-border-soft,#edf1eb)}
      .leader-rank{font-weight:900;text-align:center;color:var(--theme-main,#2f7d4a)}
      .leader-name{font-size:13px;font-weight:700}
      .leader-points{font-size:13px;font-weight:900}
      .blocked-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 4px;border-bottom:1px solid var(--theme-border-soft,#edf1eb)}
      .blocked-row button{border:1px solid var(--theme-border,#c5d2c2);border-radius:8px;background:var(--theme-panel,#fff);color:var(--theme-text,#294237);padding:6px 9px;cursor:pointer;font:inherit;font-size:11px}
      .pin-cluster-label{background:transparent!important;border:0!important;color:#fff!important;box-shadow:none!important;font-size:12px!important;font-weight:900!important;text-shadow:0 1px 3px rgba(0,0,0,.5)}
      .pin-cluster-label:before{display:none!important}
      .rural-cluster-number{display:grid;place-items:center;width:42px;height:42px;border-radius:50%;background:var(--theme-main,#2f7d4a);border:3px solid var(--theme-panel,#fff);box-shadow:0 4px 12px rgba(20,50,30,.22);color:#fff;font-size:12px;font-weight:900}
      @media(max-width:650px){
        .chat-toolbar{padding:7px 7px}
        .chat-tool-action{padding:7px 8px;font-size:10px}
        .chat-tool-action:first-child{font-size:0}
        .chat-tool-action:first-child:after{content:'🔔';font-size:14px}
        .chat-toolbar-actions{gap:4px}
        .message-action-btn{font-size:10px;padding:5px 7px}
        .map-post-reactions-row{gap:4px}
      }
      @media(min-width:951px){.mobile-view-tabs{display:none!important}}
      @media(max-width:950px){
        .mobile-view-tabs{position:sticky;bottom:0;z-index:3000;display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:7px;background:var(--theme-panel,#fff);border-top:1px solid var(--theme-border-soft,#dfe7dc)}
        .mobile-view-tab{border:1px solid var(--theme-border,#c8d3c6);border-radius:9px;background:var(--theme-main-pale,#f3f7f1);color:var(--theme-text,#294237);padding:9px;font:inherit;font-weight:800;cursor:pointer}
        .mobile-view-tab.active{background:var(--theme-main,#2f7d4a);color:#fff;border-color:var(--theme-main,#2f7d4a)}
        body.mobile-map-view .chat-panel{display:none!important}
        body.mobile-map-view .map-panel{display:block!important}
        body:not(.mobile-map-view) .map-panel{display:none!important}
      }
      @media(max-width:650px){body.pre-auth .mobile-view-tabs{display:none!important}}

  .map-route-share{
    display:flex;
    flex-wrap:wrap;
    gap:5px;
    width:100%;
    margin-top:6px;
  }
  .map-route-share .message-action-btn{
    flex:0 0 auto;
  }
  body[data-rural-theme] .map-route-share .message-action-btn{
    background:var(--integrated-chat-bg)!important;
    color:var(--theme-text)!important;
    border-color:var(--theme-border)!important;
  }
    `;
    document.head.appendChild(style);
  }

  function isNearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 42;
  }

  function resetUnread() {
    unreadCount = 0;
    unreadBtn.hidden = true;
    if (unreadCountEl) unreadCountEl.textContent = '0';
    document.title = 'チャットマップ';
  }

  function markUnread(data) {
    if (data?.username === currentUsername) return;
    if (isNearBottom() && !document.hidden) return;
    unreadCount += 1;
    if (unreadCountEl) unreadCountEl.textContent = String(unreadCount);
    unreadBtn.hidden = false;
    document.title = `(${unreadCount}) チャットマップ`;
    if (localStorage.getItem('rural-notifications-enabled') === '1' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(`${data?.username || '新しい投稿'}さんの新着投稿`, { body: String(data?.message || '').slice(0, 100) });
      } catch {}
    }
  }

  function getBlockedUsers() {
    try {
      const list = JSON.parse(localStorage.getItem(BLOCKED_KEY) || '[]');
      return new Set(Array.isArray(list) ? list.map(v => String(v).trim()).filter(Boolean) : []);
    } catch { return new Set(); }
  }
  function saveBlockedUsers(set) {
    try { localStorage.setItem(BLOCKED_KEY, JSON.stringify([...set].slice(0, 100))); } catch {}
  }
  function isBlocked(username) {
    return getBlockedUsers().has(String(username || '').trim());
  }

  function filterBlockedMessages() {
    const blocked = getBlockedUsers();
    messagesEl.querySelectorAll('.message').forEach(item => {
      item.classList.toggle('rural-blocked', blocked.has(item.dataset.username || ''));
    });
  }

  function getReactions(item) {
    try {
      const raw = JSON.parse(item.dataset.reactions || '{}');
      return {
        like: Array.isArray(raw.like) ? raw.like : [],
        helpful: Array.isArray(raw.helpful) ? raw.helpful : [],
        thanks: Array.isArray(raw.thanks) ? raw.thanks : []
      };
    } catch { return { like: [], helpful: [], thanks: [] }; }
  }

  function getHelpUsers(item) {
    try {
      const raw = JSON.parse(item?.dataset?.helpUsers || '[]');
      return Array.isArray(raw) ? raw.map(value => String(value).trim()).filter(Boolean) : [];
    } catch { return []; }
  }

  function getEventInterestUsers(item) {
    try {
      const names = JSON.parse(item?.dataset?.eventInterestUsers || '[]');
      return Array.isArray(names)
        ? [...new Set(names.map(name => String(name || '').trim()).filter(Boolean))]
        : [];
    } catch {
      return [];
    }
  }

  function isEventInterested(item) {
    const username = String(currentUsername || '').normalize('NFC').trim();
    return Boolean(username) && getEventInterestUsers(item).some(name => name.normalize('NFC') === username);
  }

  function requestEventInterestStatus(item, force = false) {
    const id = String(item?.dataset?.messageId || '').trim();
    if (!id || item?.dataset?.eventType !== EVENT_EVENT_TYPE) return;
    if (item.dataset.eventInterestLoading === '1') return;
    if (item.dataset.eventInterestLoaded === '1' && !force) return;

    item.dataset.eventInterestLoading = '1';
    socket.timeout(10000).emit('get-event-interest', { id }, (err, result) => {
      item.dataset.eventInterestLoading = '0';
      item.dataset.eventInterestLoaded = '1';
      if (err || !result?.ok) {
        item.dataset.eventInterestError = '1';
        console.warn('チャットのイベント参加者取得に失敗しました:', result?.reason || err);
      } else {
        item.dataset.eventInterestError = '0';
        item.dataset.eventInterestUsers = JSON.stringify(Array.isArray(result.users) ? result.users : []);
        item.dataset.eventInterestCount = String(Number(result.count) || 0);
      }
      if (item.isConnected) renderReactionControls(item);
    });
  }

  function applyEventInterestUpdateToMessage(data) {
    const id = String(data?.id || '').trim();
    if (!id) return;
    const item = [...messagesEl.querySelectorAll('.message')].find(message =>
      String(message.dataset.messageId || '').trim() === id
    );
    if (!item || item.dataset.eventType !== EVENT_EVENT_TYPE) return;
    item.dataset.eventInterestUsers = JSON.stringify(Array.isArray(data.users) ? data.users : []);
    item.dataset.eventInterestCount = String(Number(data.count) || item.dataset.eventInterestUsers.length);
    item.dataset.eventInterestLoaded = '1';
    item.dataset.eventInterestLoading = '0';
    item.dataset.eventInterestError = '0';
    renderReactionControls(item);
  }

  function isMeetingPost(item) {
    const eventType = String(item?.dataset?.eventType || '').trim();
    if (eventType === 'イベント') return true;
    const bubble = item?.querySelector('.message-bubble');
    const text = String(bubble?.textContent || '');
    return /待ち合わせ|待合せ|集合場所|集合時間|集合|合流|待機場所/u.test(text);
  }

  function getMapMarkerForItem(item) {
    const id = String(item?.dataset?.messageId || '').trim();
    if (!id) return null;
    return window.ruralMarkerByMessageId?.get(id) || null;
  }

  function ensureMapRouteShareControls(item) {
    if (!item || item.dataset.location !== '1' || !isMeetingPost(item)) return null;
    let host = item.querySelector(':scope > .map-route-share');
    if (host) return host;

    host = document.createElement('div');
    host.className = 'map-route-share';

    const marker = getMapMarkerForItem(item);
    const latLng = marker?.getLatLng?.();
    if (!latLng) return null;

    const title = String(item.dataset.eventType || '').trim() === 'イベント'
      ? 'イベントの場所'
      : '待ち合わせ場所';
    const routeButton = document.createElement('button');
    routeButton.type = 'button';
    routeButton.className = 'message-action-btn map-route-btn';
    routeButton.textContent = '🗺️ ルート案内';
    routeButton.title = 'Google Mapsでこの場所までのルートを開きます';
    routeButton.addEventListener('click', () => {
      const current = getMapMarkerForItem(item)?.getLatLng?.() || latLng;
      const url = window.ruralCreateGoogleMapsLocationUrl?.(current.lat, current.lng, 'directions');
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    });
    host.appendChild(routeButton);

    return host;
  }

  function ensureMapPostReactionControls(item) {
    if (!item || item.dataset.location !== '1') return null;

    let host = item.querySelector(':scope > .map-post-reactions');
    if (!host) {
      host = document.createElement('div');
      host.className = 'map-post-reactions';
      const bubble = item.querySelector(':scope > .message-bubble');
      if (bubble) bubble.insertAdjacentElement('afterend', host);
      else item.appendChild(host);
    }
    return host;
  }

  function getReactionRenderHost(item) {
    if (!item) return null;
    if (item.dataset.location === '1') return ensureMapPostReactionControls(item);
    return item.querySelector(':scope > .message-actions');
  }

  /**
   * 【投稿内容に応じたリアクション表示】
   * 投稿データを見て、リアクション・ルート案内・イベントの「行ってみたい」・助け合いの「手伝える」を組み立てます。
   * イベントの種類や投稿者本人かどうかによって、表示するボタンを切り替えます。
   * 最新の登録ユーザー数と自分の登録状態を読み直して、ボタンの文言や選択状態を更新します。
   */
  // 【見どころ：投稿の種類に応じた操作ボタンの動的生成】
  // 通常チャットと地図投稿でボタンの配置を変え、地図投稿ではリアクションに加えて、
  // イベントなら「行ってみたい」、助け合いなら「手伝える」を表示します。
  // 投稿者本人かどうかも判定し、自分の投稿には参加用ボタンを表示しないようにしています。
  function renderReactionControls(item) {
    const host = getReactionRenderHost(item);
    if (!host) return;

    if (item.dataset.location === '1') {
      host.replaceChildren();

      const row = document.createElement('div');
      row.className = 'map-post-reactions-row';
      host.appendChild(row);

      for (const info of REACTION_TYPES) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'message-action-btn';
        button.dataset.reaction = info.key;
        row.appendChild(button);
      }

      const routeShareHost = ensureMapRouteShareControls(item);
      if (routeShareHost) host.appendChild(routeShareHost);

      const eventType = String(item.dataset.eventType || '').trim();
      const owner = String(item.dataset.username || '').trim() === String(currentUsername || '').trim();

      if (eventType === EVENT_EVENT_TYPE && !owner) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'message-action-btn map-engagement-btn';
        button.dataset.mapEngagement = 'interest';
        row.appendChild(button);
      } else if (eventType === HELPABLE_EVENT_TYPE && !owner) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'message-action-btn map-engagement-btn';
        button.dataset.mapEngagement = 'help';
        row.appendChild(button);
      }
    }

    host.querySelectorAll('[data-reaction]').forEach(button => {
      const type = button.dataset.reaction;
      const reactions = getReactions(item);
      const users = reactions[type] || [];
      const me = typeof currentUsername === 'string' ? currentUsername : '';
      const active = me && users.includes(me);
      const info = REACTION_TYPES.find(r => r.key === type);
      button.textContent = String(info?.label || '') + (users.length ? ' ' + users.length : '');
      button.title = String(info?.title || '') + '（' + users.length + '人）';
      button.classList.toggle('active', Boolean(active));
    });

    if (String(item.dataset.eventType || '').trim() === EVENT_EVENT_TYPE) {
      let summary = host.querySelector('.chat-event-interest-summary');
      if (!summary) {
        summary = document.createElement('div');
        summary.className = 'chat-event-interest-summary';
        host.appendChild(summary);
      }
      const users = getEventInterestUsers(item);
      const count = users.length;
      const names = users.length
        ? '参加者：' + users.slice(0, 20).join('、') + (users.length > 20 ? '、ほか' + (users.length - 20) + '人' : '')
        : (item.dataset.eventInterestLoaded === '1' ? 'まだ登録した人はいません。' : '参加者を読み込んでいます…');
      summary.textContent = '👥 行ってみたい：' + count + '人　' + names;
      requestEventInterestStatus(item);
    }

    host.querySelectorAll('[data-map-engagement]').forEach(button => {
      const action = button.dataset.mapEngagement;
      if (action === 'interest') {
        const interested = isEventInterested(item);
        button.textContent = interested ? '✅ 行ってみたい（登録済み）' : '📅 行ってみたい';
        button.title = interested ? '行ってみたいの登録を取り消す' : 'このイベントに行ってみたい';
        button.classList.toggle('active', interested);
      } else if (action === 'help') {
        const helpUsers = getHelpUsers(item);
        const helping = helpUsers.includes(String(currentUsername || '').trim());
        button.textContent = helping ? '✅ 手伝える（登録済み）' : '🙋 手伝える';
        button.title = helping ? '手伝えるを取り消す' : 'この投稿に手伝えることを伝える';
        button.classList.toggle('active', helping);
      }
    });
  }

  function ensureMessageActions(item) {
    if (!item || !item.dataset.messageId || item.dataset.messageId === '') return;
    const id = String(item.dataset.messageId || '').trim();
    const username = String(item.dataset.username || '').trim();
    if (!id || !username) return;

    let actions = item.querySelector(':scope > .message-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'message-actions';
      item.appendChild(actions);
    }

    if (!actions.querySelector('[data-action="reply"]')) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'message-action-btn';
      replyBtn.textContent = '↩︎ 返信';
      replyBtn.dataset.action = 'reply';
      actions.insertBefore(replyBtn, actions.querySelector('.message-actions-spacer') || null);
    }

    if (item.dataset.location === '1') {
      ensureMapPostReactionControls(item);
    } else {
      for (const info of REACTION_TYPES) {
        if (actions.querySelector('[data-reaction="' + info.key + '"]')) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'message-action-btn';
        button.dataset.reaction = info.key;
        const spacer = actions.querySelector('.message-actions-spacer');
        if (spacer) actions.insertBefore(button, spacer);
        else actions.appendChild(button);
      }
    }

    let spacer = actions.querySelector('.message-actions-spacer');
    if (!spacer) {
      spacer = document.createElement('span');
      spacer.className = 'message-actions-spacer';
      actions.appendChild(spacer);
    }

    if (item.dataset.location === '1' && username === currentUsername && !actions.querySelector('[data-action="resolve"]')) {
      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'message-action-btn';
      resolveBtn.dataset.action = 'resolve';
      actions.appendChild(resolveBtn);
    }

    const isOwnPost = username.normalize('NFC') === String(currentUsername || '').trim().normalize('NFC');
    actions.querySelector('[data-action="report"]')?.remove();

    if (!isOwnPost) {
      if (!actions.querySelector('[data-action="report"]')) {
        const reportBtn = document.createElement('button');
        reportBtn.type = 'button';
        reportBtn.className = 'message-action-btn';
        reportBtn.textContent = '⚠️ 通報';
        reportBtn.dataset.action = 'report';
        actions.appendChild(reportBtn);
      }

      if (!actions.querySelector('[data-action="block"]')) {
        const blockBtn = document.createElement('button');
        blockBtn.type = 'button';
        blockBtn.className = 'message-action-btn';
        blockBtn.textContent = isBlocked(username) ? '🚫 ブロック中' : '🚫 ブロック';
        blockBtn.dataset.action = 'block';
        blockBtn.disabled = isBlocked(username);
        actions.appendChild(blockBtn);
      }
    }

    if (item.dataset.location === '1') ensureMapPostReactionControls(item);
    renderReactionControls(item);
    updateResolveButton(item);
    if (isBlocked(username)) item.classList.add('rural-blocked');
  }

  window.ruralEnhanceMessage = ensureMessageActions;

  function updateResolveButton(item) {
    const button = item.querySelector('[data-action="resolve"]');
    if (!button) return;
    const resolved = item.dataset.status === 'resolved';
    button.textContent = resolved ? '↩︎ 未解決に戻す' : '✅ 解決済みにする';
  }

  function enhanceAllMessages() {
    messagesEl.querySelectorAll('.message').forEach(ensureMessageActions);
    filterBlockedMessages();
  }

  function focusMessage(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return false;
    const item = [...messagesEl.querySelectorAll('.message')].find(message =>
      String(message.dataset.messageId || '').trim() === targetId
    );
    if (!item) return false;

    item.classList.remove('rural-highlight');
    void item.offsetWidth;
    item.classList.add('rural-highlight');

    // scrollIntoViewだけに頼らず、チャット欄自身のスクロール位置も明示的に変更します。
    const containerRect = messagesEl.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    const nextTop = messagesEl.scrollTop + (itemRect.top - containerRect.top) -
      Math.max(0, (messagesEl.clientHeight - itemRect.height) / 2);
    messagesEl.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });

    window.setTimeout(() => item.classList.remove('rural-highlight'), 3200);
    return true;
  }

  function insertMessageForAdminFocus(data) {
    if (!data || !data.id || !window.ruralBuildMessageElement) return false;
    const targetId = String(data.id).trim();
    if (!targetId) return false;
    if (focusMessage(targetId)) return true;

    const item = window.ruralBuildMessageElement(data);
    if (!item) return false;
    item.dataset.messageKey = `id:${targetId}`;
    messagesEl.appendChild(item);
    window.ruralEnhanceMessage?.(item);
    window.ruralAddMarker?.(data);
    return focusMessage(targetId);
  }

  // 【見どころ：履歴の中から指定投稿を探し出す処理】
  // まず表示中のチャットを検索し、見つからなければ過去履歴を追加読み込みしながら再検索します。
  // それでも見つからない場合はサーバーへ投稿IDで問い合わせ、取得できた投稿を画面へ追加して表示します。
  async function focusMessageById(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return false;

    if (focusMessage(targetId)) return true;

    // まず現在の履歴を追加読み込みします。
    for (let attempt = 0; attempt < 20 && hasMoreHistory; attempt += 1) {
      loadMoreHistory();
      await new Promise(resolve => {
        const wait = () => {
          if (!loadMoreBusy) resolve();
          else window.setTimeout(wait, 80);
        };
        wait();
      });
      if (focusMessage(targetId)) return true;
    }

    // 履歴ページングの状態に依存せず、ハル本人ならサーバーから通報対象を直接取得します。
    const result = await new Promise(resolve => {
      socket.timeout(10000).emit('get-message-by-id', { id: targetId }, (err, response) =>
        resolve(err ? { ok: false, reason: 'timeout' } : response || { ok: false, reason: 'unknown' })
      );
    });

    if (result?.ok && result.message) {
      return insertMessageForAdminFocus(result.message);
    }
    return false;
  }

  window.ruralFocusMessageById = focusMessageById;

  // チャット投稿に対応する地図ピンをID索引から探し、モバイル表示を地図側へ切り替えて位置を表示します。
  // ピンが現在の地図レイヤーにない場合は追加し、地図を移動してポップアップを開きます。
  function focusMapForMessage(id) {
    if (!id || typeof map === 'undefined') return;
    const marker = window.ruralMarkerByMessageId?.get(id);
    if (!marker) {
      setStatusText('この投稿の地図ピンが見つかりません。');
      return;
    }
    const point = marker.getLatLng?.();
    if (!point) return;
    document.body.classList.add('mobile-map-view');
    document.querySelectorAll('.mobile-view-tab').forEach(btn => btn.classList.toggle('active', btn.dataset.mobileView === 'map'));
    if (!map.hasLayer(marker)) map.addLayer(marker);
    map.setView(point, Math.max(14, map.getZoom()), { animate: true });
    window.setTimeout(() => marker.openPopup?.(), 350);
  }

  function setStatusText(text) {
    const status = $('status');
    if (status) status.textContent = text;
  }

  function applySearch() {
    filterBlockedMessages();
    if (hasMoreHistory) setStatusText('過去の投稿も読み込めます。');
  }

  function closeInlineReplyEditors() {
    messagesEl.querySelectorAll('.inline-reply-composer').forEach(editor => editor.remove());
  }

  function createInlineReplyEditor(item, target) {
    closeInlineReplyEditors();
    const editor = document.createElement('div');
    editor.className = 'inline-reply-composer';
    editor.innerHTML = `
      <div class="inline-reply-label">↩︎ ${escapeHtml(target.username || '投稿者')}さんに返信</div>
      <div class="inline-reply-row">
        <input type="text" class="inline-reply-input" maxlength="2000" placeholder="返信を入力…" autocomplete="off">
        <button type="button" class="inline-reply-send">返信</button>
        <button type="button" class="inline-reply-cancel" aria-label="返信を閉じる">×</button>
      </div>`;
    item.appendChild(editor);

    const input = editor.querySelector('.inline-reply-input');
    const send = editor.querySelector('.inline-reply-send');
    const cancel = editor.querySelector('.inline-reply-cancel');

    cancel?.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      window.ruralSetReplyTarget?.(null);
    });

    send?.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const text = String(input?.value || '').trim();
      if (!text) {
        input?.focus();
        return;
      }
      if (!window.ruralSendTextMessage) {
        setStatusText('返信機能を読み込めませんでした。ページを更新してください。');
        return;
      }
      send.disabled = true;
      try {
        const ok = await window.ruralSendTextMessage(text, target);
        if (ok && input) input.value = '';
      } finally {
        send.disabled = false;
      }
    });

    input?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        send?.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel?.click();
      }
    });
    input?.focus();
    return editor;
  }

  function setReplyTarget(item) {
    const target = {
      id: item.dataset.messageId,
      username: item.dataset.username || '投稿者',
      message: item.dataset.messageText || ''
    };
    const currentTarget = window.ruralGetReplyTarget?.();
    if (currentTarget?.id === target.id && item.querySelector('.inline-reply-composer')) {
      window.ruralSetReplyTarget?.(null);
      return;
    }
    window.ruralSetReplyTarget?.(target);
    createInlineReplyEditor(item, target);
  }

  function updateReplyPreviewUi(target) {
    if (!target) {
      closeInlineReplyEditors();
      if (replyPreviewUser) replyPreviewUser.textContent = '';
      if (replyPreviewText) replyPreviewText.textContent = '';
      if (replyPreview) replyPreview.hidden = true;
      return;
    }
    if (replyPreview) replyPreview.hidden = true;
  }

  function notifyStatus() {
    if (!notifyBtn) return;
    const enabled = localStorage.getItem('rural-notifications-enabled') === '1';
    notifyBtn.textContent = enabled ? '🔕 通知OFF' : '🔔 通知';
  }

  async function toggleNotifications() {
    if (!('Notification' in window)) {
      setStatusText('このブラウザでは通知を利用できません。');
      return;
    }
    if (Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatusText('ブラウザの通知が許可されませんでした。');
        notifyStatus();
        return;
      }
    }
    if (Notification.permission !== 'granted') {
      setStatusText('ブラウザの通知設定から許可してください。');
      return;
    }
    const next = localStorage.getItem('rural-notifications-enabled') !== '1';
    if (next) localStorage.setItem('rural-notifications-enabled', '1');
    else localStorage.removeItem('rural-notifications-enabled');
    notifyStatus();
    setStatusText(next ? '🔔 新着投稿の通知をONにしました。' : '🔕 新着投稿の通知をOFFにしました。');
  }

  function createModal(id, title) {
    let modal = $(id);
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = id;
    modal.className = 'rural-modal';
    modal.hidden = true;
    modal.innerHTML = `<div class="rural-modal-backdrop"></div><section class="rural-modal-box" role="dialog" aria-modal="true"><div class="rural-modal-head"><h2>${escapeHtml(title)}</h2><button class="rural-modal-close" type="button" aria-label="閉じる">×</button></div><div class="rural-modal-body"></div></section>`;
    document.body.appendChild(modal);
    modal.querySelector('.rural-modal-backdrop').addEventListener('click', () => modal.hidden = true);
    modal.querySelector('.rural-modal-close').addEventListener('click', () => modal.hidden = true);
    return modal;
  }

  function openLeaderboard() {
    const modal = createModal('rural-leaderboard-modal', '🏆 地域ポイントランキング');
    const body = modal.querySelector('.rural-modal-body');
    body.innerHTML = '<div style="text-align:center;padding:22px;color:var(--theme-text-soft,#728078)">ランキングを読み込んでいます…</div>';
    modal.hidden = false;
    socket.timeout(8000).emit('request-points-leaderboard', {}, (err, result) => {
      if (modal.hidden) return;
      if (err || !result?.ok) {
        body.innerHTML = '<div style="text-align:center;padding:22px;color:var(--theme-text-soft,#728078)">ランキングを取得できませんでした。</div>';
        return;
      }
      const rows = Array.isArray(result.leaderboard) ? result.leaderboard : [];
      if (!rows.length) {
        body.innerHTML = '<div style="text-align:center;padding:22px;color:var(--theme-text-soft,#728078)">まだランキングに表示できるポイントがありません。</div>';
        return;
      }
      body.innerHTML = rows.map((row,index) => `<div class="leader-row"><div class="leader-rank">${index+1}</div><div class="leader-name">${escapeHtml(row.username)}</div><div class="leader-points">⭐ ${Number(row.points || 0)}pt</div></div>`).join('');
    });
  }

  function openBlockedManager() {
    const modal = createModal('rural-blocked-modal', '🚫 ブロックしたユーザー');
    const body = modal.querySelector('.rural-modal-body');
    const render = () => {
      const names = [...getBlockedUsers()];
      if (!names.length) {
        body.innerHTML = '<div style="text-align:center;padding:22px;color:var(--theme-text-soft,#728078)">ブロックしているユーザーはいません。</div>';
        return;
      }
      body.innerHTML = names.map(name => `<div class="blocked-row"><strong>${escapeHtml(name)}</strong><button type="button" data-unblock="${escapeHtml(name)}">ブロック解除</button></div>`).join('');
    };
    body.addEventListener('click', event => {
      const btn = event.target.closest('[data-unblock]');
      if (!btn) return;
      const set = getBlockedUsers();
      set.delete(btn.dataset.unblock || '');
      saveBlockedUsers(set);
      render();
      filterBlockedMessages();
      setStatusText(`${btn.dataset.unblock}さんのブロックを解除しました。`);
    });
    render();
    modal.hidden = false;
  }

  function reportMessage(item) {
    const reason = window.prompt('通報理由を入力してください。例：迷惑行為、危険な情報、不適切な内容など');
    const clean = String(reason || '').trim().slice(0, 100);
    if (!clean) return;

    const id = String(item.dataset.messageId || '').trim();
    const message = String(item.dataset.messageText || item.querySelector('.message-bubble')?.textContent || '').trim().slice(0, 2000);
    const targetUsername = String(item.dataset.username || '').trim().slice(0, 50);
    if (!id || !message) {
      setStatusText('通報対象のメッセージ情報を取得できませんでした。');
      return;
    }

    const button = item.querySelector('[data-action="report"]');
    if (button) { button.disabled = true; button.textContent = '送信中…'; }
    socket.timeout(10000).emit('submit-report', {
      id,
      reason: clean,
      message,
      targetUsername
    }, (err, result) => {
      if (err || !result?.ok) {
        if (button) { button.disabled = false; button.textContent = '⚠️ 通報'; }
        setStatusText(result?.message || '通報の送信に失敗しました。もう一度お試しください。');
        return;
      }
      if (button) { button.disabled = true; button.textContent = '✅ 通報済み'; }
      setStatusText('通報を受け付けました。管理者が確認します。');
    });
  }

  function blockMessageUser(item) {
    const username = item.dataset.username || '';
    if (!username || username === currentUsername) return;
    if (!window.confirm(`${username}さんの投稿を今後この端末で非表示にしますか？`)) return;
    const blocked = getBlockedUsers();
    blocked.add(username);
    saveBlockedUsers(blocked);
    filterBlockedMessages();
    setStatusText(`${username}さんをブロックしました。`);
  }

  /**
   * 【チャット操作のイベント振り分け】
   * 投稿ごとに個別のイベントを大量登録する代わりに、一覧側でクリックをまとめて受け取るイベント委譲を使います。
   * ボタンのdata属性を見て、返信・地図表示・通報・解決状態・リアクション・助け合い登録に処理を振り分けます。
   * サーバーへの更新が必要な操作はSocket.IOで送信し、応答を受けて画面表示を更新します。
   */
  function handleMessageAction(event) {
    const button = event.target.closest('[data-action],[data-reaction],[data-map-engagement]');
    if (!button) return;
    const item = event.target.closest('.message');
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();

    const id = item.dataset.messageId;
    if (!id) return;

    if (button.dataset.action === 'reply') return setReplyTarget(item);
    if (button.dataset.action === 'map') return focusMapForMessage(id);
    if (button.dataset.action === 'report') return reportMessage(item);
    if (button.dataset.action === 'block') return blockMessageUser(item);

    if (button.dataset.action === 'resolve') {
      button.disabled = true;
      socket.timeout(10000).emit('toggle-resolved', { id }, (err, result) => {
        button.disabled = false;
        if (err || !result?.ok) {
          setStatusText(result?.reason === 'not-owner' ? '投稿者本人だけが解決状態を変更できます。' : '解決状態の変更に失敗しました。');
          return;
        }
        item.dataset.status = result.status === 'resolved' ? 'resolved' : 'open';
        updateResolveButton(item);
        updateResolvedBadge(item);
      });
      return;
    }

    const engagement = button.dataset.mapEngagement;
    if (engagement === 'interest') {
      button.disabled = true;
      button.textContent = '更新中…';
      socket.timeout(10000).emit('toggle-event-interest', { id }, (err, result) => {
        if (err || !result?.ok) {
          button.disabled = false;
          renderReactionControls(item);
          setStatusText(result?.reason === 'unauthorized'
            ? 'チャットに参加してから登録してください。'
            : '「行ってみたい」の更新に失敗しました。');
          return;
        }
        item.dataset.eventInterestUsers = JSON.stringify(Array.isArray(result.users) ? result.users : []);
        item.dataset.eventInterestCount = String(Number(result.count) || 0);
        item.dataset.eventInterestLoaded = '1';
        item.dataset.eventInterestError = '0';
        renderReactionControls(item);
        setStatusText(result.interested ? '「行ってみたい」に登録しました。' : '「行ってみたい」を取り消しました。');
      });
      return;
    }

    if (engagement === 'help') {
      button.disabled = true;
      socket.timeout(10000).emit('toggle-help', { id }, (err, result) => {
        button.disabled = false;
        if (err || !result?.ok) {
          setStatusText(result?.reason === 'not-owner' ? '自分の投稿には「手伝える」はできません。' : '「手伝える」の更新に失敗しました。');
          return;
        }
        item.dataset.helpUsers = JSON.stringify(Array.isArray(result.helpUsers) ? result.helpUsers : []);
        item.dataset.helpConfirmedUsers = JSON.stringify(Array.isArray(result.helpConfirmedUsers) ? result.helpConfirmedUsers : []);
        renderReactionControls(item);
        setStatusText(result.helping ? '「手伝える」に登録しました。' : '「手伝える」を取り消しました。');
      });
      return;
    }

    const reaction = button.dataset.reaction;
    if (reaction) {
      button.disabled = true;
      socket.timeout(10000).emit('toggle-reaction', { id, reaction }, (err, result) => {
        button.disabled = false;
        if (err || !result?.ok) {
          setStatusText('リアクションの更新に失敗しました。');
          return;
        }
        item.dataset.reactions = JSON.stringify(result.reactions || {});
        renderReactionControls(item);
      });
    }
  }

  function updateResolvedBadge(item) {
    const badges = item.querySelector('.message-badges');
    if (!badges) return;
    let badge = badges.querySelector('.message-resolved-badge');
    if (item.dataset.status === 'resolved') {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'message-resolved-badge';
        badges.appendChild(badge);
      }
      badge.textContent = '✅ 解決済み';
    } else if (badge) {
      badge.remove();
    }
  }

  function handleMessageClick(event) {
    if (event.target.closest('.message-actions,.message-replies-toggle')) return;

    const replyReference = event.target.closest('[data-reply-target]');
    if (replyReference) {
      const targetId = String(replyReference.dataset.replyTarget || '').trim();
      if (targetId) {
        event.preventDefault();
        event.stopPropagation();
        focusMessage(targetId);
      }
      return;
    }

    const item = event.target.closest('.message');
    if (!item || item.hidden || item.classList.contains('rural-blocked')) return;
    if (item.dataset.location === '1') {
      focusMapForMessage(item.dataset.messageId);
    }
  }

  function prependOlderMessages(items) {
    const fragment = document.createDocumentFragment();
    const built = [];
    for (const data of items) {
      const item = window.ruralBuildMessageElement?.(data);
      if (!item) continue;
      fragment.appendChild(item);
      built.push({ item, data });
      window.ruralAddMarker?.(data);
    }
    const firstMessage = messagesEl.querySelector('.message');
    const beforeHeight = messagesEl.scrollHeight;
    if (firstMessage) messagesEl.insertBefore(fragment, firstMessage);
    else messagesEl.appendChild(fragment);
    const afterHeight = messagesEl.scrollHeight;
    messagesEl.scrollTop += afterHeight - beforeHeight;
    built.forEach(({item}) => ensureMessageActions(item));
    window.ruralOrganizeReplies?.();
    filterBlockedMessages();
    applySearch();
  }

  function loadMoreHistory() {
    if (loadMoreBusy || !hasMoreHistory) return;
    loadMoreBusy = true;
    if (loadMoreBtn) { loadMoreBtn.disabled = true; loadMoreBtn.textContent = '⏳ 読み込み中…'; }
    socket.timeout(10000).emit('load-more-chat-history', {}, (err, result) => {
      loadMoreBusy = false;
      if (err || !result?.ok) {
        setStatusText('過去の投稿を読み込めませんでした。');
        if (loadMoreBtn) { loadMoreBtn.disabled = false; loadMoreBtn.textContent = '↑ 過去の投稿を読み込む'; }
        return;
      }
      prependOlderMessages(Array.isArray(result.messages) ? result.messages : []);
      hasMoreHistory = Boolean(result.hasMore);
      if (loadMoreBtn) {
        loadMoreBtn.hidden = !hasMoreHistory;
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = '↑ 過去の投稿を読み込む';
      }
      setStatusText(hasMoreHistory ? '過去の投稿を追加しました。' : '過去の投稿をすべて読み込みました。');
    });
  }

  function removeClusters() {
    clusters.forEach(cluster => {
      try {
        if (map?.hasLayer?.(cluster)) map.removeLayer(cluster);
      } catch {}
    });
    clusters = [];
  }

  function getClusterRadiusPx(zoom) {
    if (zoom <= 9) return 96;
    if (zoom <= 11) return 82;
    if (zoom <= 13) return 68;
    return 54;
  }

  function makeClusterIcon(count) {
    if (typeof L === 'undefined' || typeof L.divIcon !== 'function') return null;
    const size = count >= 100 ? 54 : count >= 10 ? 48 : 42;
    return L.divIcon({
      className: 'rural-marker-cluster-icon',
      html: '<div class="rural-cluster-number" style="width:' + size + 'px;height:' + size + 'px">' + count + '</div>',
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2]
    });
  }

  /**
   * 【地図ピンの近接クラスタリング】
   * 地図上のピンを画面座標に変換し、一定距離内に集まるピンをまとめて件数付きのマーカーにします。
   * 緯度・経度を固定グリッドに区切るのではなく、画面上の距離で近さを判定するため、境界で不自然に分割されにくい設計です。
   * 拡大率が一定以上になった場合はまとめ表示を解除し、個々のピンを確認できるようにします。
   */
  function refreshClusters() {
    const currentMap = window.ruralMap;
    if (!currentMap || typeof currentMap.getZoom !== 'function' || typeof currentMap.latLngToLayerPoint !== 'function') return;

    removeClusters();

    const markers = [...(window.ruralMarkerByMessageId?.values?.() || [])];
    const unique = [...new Set(markers)].filter(marker =>
      marker &&
      !marker.__deletedByOwner &&
      !marker.__removedByMarkerLimit &&
      marker.__messageId &&
      typeof marker.getLatLng === 'function'
    );

    const activeFilter = document.querySelector('.map-filter.active')?.dataset.filter || 'all';
    const visibleMarkers = [];

    for (const marker of unique) {
      marker.__ruralClusterHidden = false;
      const allowed = activeFilter === 'all' || marker.__eventType === activeFilter;
      if (!allowed) {
        if (currentMap.hasLayer(marker)) currentMap.removeLayer(marker);
        continue;
      }
      if (!currentMap.hasLayer(marker)) currentMap.addLayer(marker);
      visibleMarkers.push(marker);
    }

    // 十分に拡大したら、クラスタリングせず個別ピンを表示します。
    const zoom = currentMap.getZoom();
    const CLUSTER_DISABLE_ZOOM = 15;
    if (zoom >= CLUSTER_DISABLE_ZOOM || visibleMarkers.length < 2) return;

    const radius = getClusterRadiusPx(zoom);
    const points = visibleMarkers
      .map(marker => ({
        marker,
        point: currentMap.latLngToLayerPoint(marker.getLatLng())
      }))
      .filter(entry => entry.point && Number.isFinite(entry.point.x) && Number.isFinite(entry.point.y));

    // 画面上の実際の距離で近いピン同士をまとめます。
    // 固定緯度経度グリッドを使わないため、グリッド境界でクラスタが不自然に分断されません。
    const unassigned = new Set(points.map((_, index) => index));

    while (unassigned.size > 0) {
      const seedIndex = unassigned.values().next().value;
      unassigned.delete(seedIndex);

      const members = [points[seedIndex]];
      let centerX = points[seedIndex].point.x;
      let centerY = points[seedIndex].point.y;
      let changed = true;

      while (changed) {
        changed = false;
        for (const index of [...unassigned]) {
          const candidate = points[index];
          const dx = candidate.point.x - centerX;
          const dy = candidate.point.y - centerY;
          if (Math.hypot(dx, dy) <= radius) {
            members.push(candidate);
            unassigned.delete(index);
            centerX = members.reduce((sum, item) => sum + item.point.x, 0) / members.length;
            centerY = members.reduce((sum, item) => sum + item.point.y, 0) / members.length;
            changed = true;
          }
        }
      }

      if (members.length < 2) continue;

      const memberMarkers = members.map(item => item.marker);
      memberMarkers.forEach(marker => {
        marker.__ruralClusterHidden = true;
        if (currentMap.hasLayer(marker)) currentMap.removeLayer(marker);
      });

      const latLngs = memberMarkers.map(marker => marker.getLatLng()).filter(Boolean);
      if (latLngs.length < 2) continue;

      const bounds = L.latLngBounds(latLngs);
      const center = bounds.getCenter();
      const icon = makeClusterIcon(memberMarkers.length);
      const cluster = icon
        ? L.marker(center, {
            icon,
            keyboard: true,
            title: memberMarkers.length + '件の投稿'
          })
        : L.circleMarker(center, { radius: 20, weight: 3, fillOpacity: 0.95 });

      // 他のマーカー管理処理から「実データのピン」として扱われないよう明示します。
      cluster.__ruralCluster = true;
      cluster.__ruralClusterMembers = memberMarkers;

      cluster.bindTooltip(memberMarkers.length + '件の投稿', {
        direction: 'top',
        offset: [0, -18],
        opacity: 0.95
      });

      cluster.on('click', () => {
        const currentZoom = currentMap.getZoom();
        const targetZoom = Math.min(
          16,
          Math.max(
            currentZoom + 2,
            currentMap.getBoundsZoom(bounds, false, L.point(40, 40))
          )
        );

        if (memberMarkers.length === 2) {
          currentMap.setView(center, Math.min(17, targetZoom), { animate: true });
        } else {
          currentMap.fitBounds(bounds, {
            padding: [45, 45],
            maxZoom: 16,
            animate: true
          });
        }
      });

      cluster.addTo(currentMap);
      clusters.push(cluster);
    }
  }

  function scheduleClusterRefresh() {
    if (clusterRefreshTimer) window.clearTimeout(clusterRefreshTimer);
    clusterRefreshTimer = window.setTimeout(refreshClusters, 120);
  }

  function handleMarkerClick(event) {
    const id=String(event?.detail?.messageId||'').trim();
    if (!id) return;
    window.setTimeout(()=>focusMessage(id),80);
  }

  function setupMobileTabs() {
    mobileTabs.forEach(tab=>{
      tab.addEventListener('click',()=>{
        const view=tab.dataset.mobileView||'chat';
        document.body.classList.toggle('mobile-map-view',view==='map');
        mobileTabs.forEach(btn=>btn.classList.toggle('active',btn===tab));
        if(view==='map') window.setTimeout(()=>map?.invalidateSize?.(true),100);
        else messagesEl?.focus?.();
      });
    });
  }

  injectStyles();
  setupMobileTabs();
  notifyStatus();

  unreadBtn?.addEventListener('click',()=>{resetUnread();messagesEl.scrollTo({top:messagesEl.scrollHeight,behavior:'smooth'});});
  messagesEl.addEventListener('scroll',()=>{if(isNearBottom()) resetUnread();});
  function refreshChatEventInterest(messageId) {
    const id = String(messageId || '').trim();
    if (!id) return;
    const item = [...messagesEl.querySelectorAll('.message')].find(message =>
      String(message.dataset.messageId || '').trim() === id
    );
    if (item && item.dataset.eventType === EVENT_EVENT_TYPE) renderReactionControls(item);
  }

  window.addEventListener('rural-event-interest-changed', event => {
    refreshChatEventInterest(event.detail?.id);
  });

  window.addEventListener('storage', event => {
    const key = String(event.key || '');
    const userPrefix = getEventInterestUserPrefix();
    if (!userPrefix || !key.startsWith(userPrefix)) return;
    refreshChatEventInterest(key.slice(userPrefix.length));
  });

  messagesEl.addEventListener('click',handleMessageAction);
  messagesEl.addEventListener('click',handleMessageClick);
  messagesEl.addEventListener('keydown',event=>{
    const ref=event.target.closest?.('[data-reply-target]');
    if(!ref) return;
    if(event.key==='Enter'||event.key===' '){
      event.preventDefault();
      event.stopPropagation();
      const targetId=String(ref.dataset.replyTarget||'').trim();
      if(targetId) focusMessage(targetId);
    }
  });
  loadMoreBtn?.addEventListener('click',loadMoreHistory);
  notifyBtn?.addEventListener('click',toggleNotifications);
  leaderboardBtn?.addEventListener('click',openLeaderboard);

  if (replyCancel) replyCancel.addEventListener('click',()=>window.ruralSetReplyTarget?.(null));
  window.addEventListener('rural-reply-target-changed',event=>updateReplyPreviewUi(event.detail||null));
  window.addEventListener('rural-map-marker-clicked',handleMarkerClick);

  socket.on('chat-history-meta',data=>{
    hasMoreHistory=Boolean(data?.hasMore);
    if(loadMoreBtn) loadMoreBtn.hidden=!hasMoreHistory;
  });
  socket.on('chat-history',()=>window.setTimeout(enhanceAllMessages,0));
  socket.on('chat-history-end',()=>{enhanceAllMessages();scheduleClusterRefresh();});
  socket.on('receive-message',data=>{
    window.setTimeout(enhanceAllMessages,0);
    markUnread(data);
    scheduleClusterRefresh();
  });
  socket.on('event-interest-updated', data => {
    applyEventInterestUpdateToMessage(data);
  });

  socket.on('message-reactions-updated',data=>{
    const id=String(data?.id||'').trim(); if(!id)return;
    const item=messagesEl.querySelector(`.message[data-message-id="${CSS.escape(id)}"]`);
    if(!item)return;
    item.dataset.reactions=JSON.stringify(data.reactions||{});
    renderReactionControls(item);
  });
  socket.on('message-resolved-updated',data=>{
    const id=String(data?.id||'').trim(); if(!id)return;
    const item=messagesEl.querySelector(`.message[data-message-id="${CSS.escape(id)}"]`);
    if(!item)return;
    item.dataset.status=data.status==='resolved'?'resolved':'open';
    updateResolveButton(item);
    updateResolvedBadge(item);
  });
  socket.on('chat-message-deleted',()=>{window.setTimeout(()=>{enhanceAllMessages();scheduleClusterRefresh();},0);});
  socket.on('map-pin-deleted',()=>scheduleClusterRefresh());
  socket.on('map-pin-help-updated',data=>{
    const id=String(data?.id||'').trim();
    if(id){
      const item=[...messagesEl.querySelectorAll('.message')].find(message=>message.dataset.messageId===id);
      if(item){
        item.dataset.helpUsers=JSON.stringify(Array.isArray(data.helpUsers)?data.helpUsers:[]);
        item.dataset.helpConfirmedUsers=JSON.stringify(Array.isArray(data.helpConfirmedUsers)?data.helpConfirmedUsers:[]);
        renderReactionControls(item);
      }
    }
    scheduleClusterRefresh();
  });
  socket.on('map-pin-help-confirmed',data=>{
    const id=String(data?.id||'').trim();
    if(id){
      const item=[...messagesEl.querySelectorAll('.message')].find(message=>message.dataset.messageId===id);
      if(item){
        item.dataset.helpConfirmedUsers=JSON.stringify(Array.isArray(data.helpConfirmedUsers)?data.helpConfirmedUsers:[]);
        renderReactionControls(item);
      }
    }
    scheduleClusterRefresh();
  });
  document.addEventListener('click',event=>{
    if(event.target.closest('.map-filter')) window.setTimeout(scheduleClusterRefresh,80);
  });
  map?.on?.('zoomend moveend',scheduleClusterRefresh);

  if (typeof MutationObserver !== 'undefined') {
    const observer=new MutationObserver(()=>enhanceAllMessages());
    observer.observe(messagesEl,{childList:true});
  }

  blockedUsersBtn?.addEventListener('click', openBlockedManager);

  window.__ruralToolbarHandlersReady = true;
})();

(() => {
  const style = document.createElement('style');
  style.id = 'rural-social-layout-fix';
  style.textContent = "/* 親投稿の操作ボタンを押しやすいサイズに調整（返信側は従来の小型サイズを維持） */\n.messages .message:not(.reply-message) .message-actions .message-action-btn{\n  min-height:32px!important;\n  padding:6px 10px!important;\n  font-size:12px!important;\n  line-height:1.15!important;\n}\n\n/* チャット内レイアウトを安定化：長文・返信・操作ボタンが横にはみ出さないよう調整 */\n.messages .message{\n  min-width:0!important;\n  max-width:100%!important;\n  overflow:hidden!important;\n}\n.messages .message-header{\n  min-width:0!important;\n}\n.messages .message-header span{\n  min-width:0!important;\n  max-width:50%!important;\n  overflow:hidden!important;\n  text-overflow:ellipsis!important;\n  white-space:nowrap!important;\n}\n.messages .message-bubble{\n  min-width:0!important;\n  max-width:100%!important;\n  overflow-wrap:anywhere!important;\n  word-break:break-word!important;\n}\n.messages .message-actions{\n  width:100%!important;\n  max-width:100%!important;\n  min-width:0!important;\n  box-sizing:border-box!important;\n  display:flex!important;\n  flex-wrap:wrap!important;\n  align-items:center!important;\n  gap:6px!important;\n  overflow:visible!important;\n}\n.messages .message-actions .message-action-btn,\n.messages .message-actions .chat-delete-btn{\n  box-sizing:border-box!important;\n  flex:0 0 auto!important;\n  white-space:nowrap!important;\n}\n.messages .message-actions-spacer{\n  flex:1 1 12px!important;\n  min-width:12px!important;\n}\n.messages .message-replies{\n  min-width:0!important;\n  max-width:100%!important;\n  box-sizing:border-box!important;\n}\n.messages .message-replies-list{\n  min-width:0!important;\n  max-width:100%!important;\n}\n.messages .message.reply-message{\n  min-width:0!important;\n  max-width:100%!important;\n  box-sizing:border-box!important;\n}\n@media(max-width:650px){\n  .messages .message-actions{\n    gap:5px!important;\n  }\n  .messages .message-actions-spacer{\n    display:none!important;\n  }\n  .messages .message:not(.reply-message) .message-actions .message-action-btn{\n    min-height:30px!important;\n    padding:5px 8px!important;\n    font-size:11px!important;\n  }\n}\n";
  document.head.appendChild(style);
})();
