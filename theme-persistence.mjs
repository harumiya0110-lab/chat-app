import crypto from 'node:crypto';
import { getPoints, purchaseWithPoints } from './points-persistence.mjs';

const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
let serviceAccount = null;
let projectId = '';
let enabled = false;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

export const THEME_CATALOG = {
  forest: { name: '🌿 里山グリーン', description: '自然になじむ、見やすく落ち着いた緑', color: '#2f7d4a', cost: 0 },
  ocean: { name: '🌊 オーシャンブルー', description: '爽やかで信頼感のある青', color: '#2f78b7', cost: 40 },
  sakura: { name: '🌸 さくらピンク', description: 'やわらかく親しみやすいピンク', color: '#d85c86', cost: 50 },
  violet: { name: '🔮 ラベンダーバイオレット', description: '上品で落ち着いた紫', color: '#7357b8', cost: 60 },
  matsuri: { name: '🍊 あたたかオレンジ', description: '明るく元気な暖色系オレンジ', color: '#d97832', cost: 70 },
  night: { name: '🌙 ナイトネイビー', description: '暗い場所でも見やすい深いネイビー', color: '#315b86', cost: 80 }
};

export const CHAT_COLOR_CATALOG = THEME_CATALOG;

const DEFAULT_STATE = {
  points: 0,
  themes: ['forest'],
  currentTheme: 'forest',
  chatColors: ['forest'],
  currentChatColor: 'forest'
};

const stateCache = new Map();
const stateLoads = new Map();
const writeQueues = new Map();
const operationLocks = new Map();

function cloneState(state = DEFAULT_STATE) {
  const legacyThemes = Array.isArray(state.themes) ? state.themes : [];
  const legacyChatColors = Array.isArray(state.chatColors) ? state.chatColors : [];
  const owned = [...new Set(['forest', ...legacyThemes, ...legacyChatColors])].filter(id => THEME_CATALOG[id]);
  const requestedTheme = THEME_CATALOG[state.currentTheme] ? state.currentTheme : '';
  const requestedChat = THEME_CATALOG[state.currentChatColor] ? state.currentChatColor : '';
  // 統合テーマでは現在選択中の色を1つだけ持つ。旧データでは旧チャット色を優先して引き継ぐ。
  const current = requestedChat && requestedTheme === 'forest' && requestedChat !== 'forest'
    ? requestedChat
    : (requestedTheme || requestedChat || 'forest');
  if (!owned.includes(current)) owned.push(current);
  return {
    points: Math.max(0, Math.floor(Number(state.points || 0))),
    themes: owned,
    currentTheme: current,
    chatColors: [...owned],
    currentChatColor: current
  };
}

// 【見どころ：同じユーザーの処理を順番に実行するロック】
// withUserLock() は、同じユーザーに対するテーマ交換などの処理が同時に重ならないようにします。
// 先に登録されたPromiseの完了後に次のtaskを実行するため、処理順を保ちやすくなります。
// このロックはサーバープロセス内のMapで管理するため、複数インスタンス間の排他制御ではありません。
function withUserLock(username, task) {
  const key = String(username);
  const previous = operationLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task).finally(() => {
    if (operationLocks.get(key) === next) operationLocks.delete(key);
  });
  operationLocks.set(key, next);
  return next;
}

function base64Url(value) {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function firestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: 'NULL_VALUE' };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(firestoreValue) } };
  if (typeof value === 'object') {
    const fields = {};
    for (const [key, item] of Object.entries(value)) fields[key] = firestoreValue(item);
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function fromFirestoreValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue.fields || {});
  if ('nullValue' in value) return null;
  return null;
}

function fromFirestoreFields(fields) {
  const result = {};
  for (const [key, value] of Object.entries(fields || {})) result[key] = fromFirestoreValue(value);
  return result;
}

function normalizeState(raw = {}) {
  return cloneState(raw);
}

try {
  if (rawServiceAccount) {
    serviceAccount = JSON.parse(rawServiceAccount);
    projectId = String(serviceAccount.project_id || '').trim();
    if (!serviceAccount.client_email || !serviceAccount.private_key || !projectId) throw new Error('service account JSON is incomplete');
    enabled = true;
    console.log(`Theme persistence enabled: project=${projectId}`);
  } else {
    console.warn('FIREBASE_SERVICE_ACCOUNT_JSON is not set. Theme and chat-color purchases are disabled.');
  }
} catch (error) {
  console.error('Theme persistence initialization failed:', error.message);
}

async function getAccessToken() {
  if (!enabled) return null;
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedAccessTokenExpiresAt - now > 60) return cachedAccessToken;

  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const assertion = `${unsigned}.${base64Url(signer.sign(serviceAccount.private_key))}`;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error(`Google OAuth token request failed: ${response.status}`);

  const result = await response.json();
  cachedAccessToken = result.access_token;
  cachedAccessTokenExpiresAt = now + Number(result.expires_in || 3600);
  return cachedAccessToken;
}

function documentsUrl(path = '') {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents${path}`;
}

async function firestoreRequest(label, path, options = {}) {
  const token = await getAccessToken();
  if (!token) throw new Error('theme persistence is disabled');

  const response = await fetch(documentsUrl(path), {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    signal: options.signal || AbortSignal.timeout(8000)
  });

  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const error = new Error(`Firestore request failed: ${response.status} ${text.slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }
  console.log(`[theme-exchange] firestore ${label} ok: ${response.status}`);
  return text ? JSON.parse(text) : null;
}

async function loadStateFromFirestore(username) {
  if (!enabled) return cloneState();
  const safeUsername = encodeURIComponent(String(username));
  try {
    const result = await firestoreRequest('load', `/regionalPoints/${safeUsername}`, { method: 'GET' });
    return normalizeState(fromFirestoreFields(result?.fields || {}));
  } catch (error) {
    if (error.status === 404) return cloneState();
    throw error;
  }
}

async function loadState(username) {
  const key = String(username);
  if (stateCache.has(key)) return cloneState(stateCache.get(key));
  if (stateLoads.has(key)) return cloneState(await stateLoads.get(key));

  const loadPromise = loadStateFromFirestore(key)
    .then(state => {
      const clean = cloneState(state);
      stateCache.set(key, clean);
      return clean;
    })
    .finally(() => {
      if (stateLoads.get(key) === loadPromise) stateLoads.delete(key);
    });

  stateLoads.set(key, loadPromise);
  return cloneState(await loadPromise);
}

async function saveStateToFirestore(username, state, fieldNames = ['currentTheme', 'currentChatColor']) {
  if (!enabled) return;
  const safeUsername = encodeURIComponent(String(username));
  const clean = cloneState(state);
  const allFields = {
    themes: clean.themes,
    currentTheme: clean.currentTheme,
    chatColors: clean.chatColors,
    currentChatColor: clean.currentChatColor
  };
  const selectedFields = Object.fromEntries(
    fieldNames.filter(key => Object.hasOwn(allFields, key)).map(key => [key, firestoreValue(allFields[key])])
  );
  const selectedNames = Object.keys(selectedFields);
  if (!selectedNames.length) return;

  // ポイント残高はpoints-persistence側が管理するため、テーマ保存からは更新しません。
  // 選択切り替えでは現在選択中のIDだけを書き、他端末で追加された所有テーマを上書きしないようにします。
  const updateMask = selectedNames.map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  await firestoreRequest('save', `/regionalPoints/${safeUsername}?${updateMask}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields: selectedFields })
  });
}

// 【見どころ：ユーザー別のFirestore保存キュー】
// queueSave() は状態のスナップショットを作り、ユーザーごとの保存キューへ追加します。
// 同じユーザーの前回保存が終わってから次の保存を実行し、古い状態で新しい状態を上書きする競合を抑えます。
// 保存処理はキューに登録して呼び出し元へ戻る構成で、失敗した場合はログへ記録します。
// withUserLock()と同様、このキューも現在のサーバープロセス内でのみ有効です。
async function waitForQueuedStateWrites(username) {
  const pending = writeQueues.get(String(username));
  if (pending) await pending.catch(() => {});
}

function queueSave(username, state, fieldNames = ['currentTheme', 'currentChatColor']) {
  const key = String(username);
  const snapshot = cloneState(state);
  const selectedFields = [...fieldNames];
  stateCache.set(key, snapshot);

  const previous = writeQueues.get(key) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      try {
        await saveStateToFirestore(key, snapshot, selectedFields);
        console.log(`[theme-exchange] firestore save complete user=${key}`);
      } catch (error) {
        console.error(`[theme-exchange] firestore save failed user=${key}:`, error.message);
      }
    });
  writeQueues.set(key, next);
}

function emitState(socket, username, state, { syncPoints = true } = {}) {
  const clean = cloneState(state);
  socket.emit('theme-state', {
    username,
    ...clean,
    catalog: THEME_CATALOG,
    chatColorCatalog: CHAT_COLOR_CATALOG
  });
  // 通常の交換・選択ではヘッダーの地域ポイント表示も同期します。
  // 初回ログイン時は points-persistence が正しい残高を送るため、
  // 別処理の古い0ptが最後に表示されないよう同期を行いません。
  if (syncPoints) {
    socket.emit('region-points-updated', {
      username,
      points: clean.points,
      earned: 0,
      reason: 'theme-state-sync'
    });
  }
}

function ackFail(ack, reason, extra = {}) {
  if (typeof ack === 'function') ack({ ok: false, reason, ...extra });
}

async function exchangeTheme(socket, themeId, ack) {
  const username = String(socket.__themeUsername || '').trim();
  if (!username || !THEME_CATALOG[themeId]) return ackFail(ack, 'invalid');

  return withUserLock(username, async () => {
    console.log(`[theme-exchange] exchange-theme start user=${username} theme=${themeId}`);
    try {
      await waitForQueuedStateWrites(username);
      const state = await loadState(username);
      state.points = Math.max(0, Math.floor(Number(await getPoints(username) || 0)));

      if (state.themes.includes(themeId)) {
        state.currentTheme = themeId;
        state.currentChatColor = themeId;
        queueSave(username, state);
        emitState(socket, username, state);
        if (typeof ack === 'function') ack({ ok: true, alreadyOwned: true, ...state });
        return;
      }

      const cost = Number(THEME_CATALOG[themeId].cost || 0);
      const nextState = {
        ...state,
        themes: [...state.themes, themeId],
        currentTheme: themeId,
        chatColors: [...new Set([...state.chatColors, themeId])],
        currentChatColor: themeId
      };

      // 残高確認・ポイント減算・テーマ所有情報の保存をFirestoreトランザクションで一括実行します。
      const purchase = await purchaseWithPoints(username, cost, {
        themes: nextState.themes,
        currentTheme: nextState.currentTheme,
        chatColors: nextState.chatColors,
        currentChatColor: nextState.currentChatColor
      }, crypto.randomUUID());
      if (!purchase.ok) {
        return ackFail(ack, purchase.reason || 'insufficient-points', {
          points: purchase.points,
          cost
        });
      }

      Object.assign(nextState, purchase.accountFields || {});
      nextState.points = purchase.points;
      stateCache.set(username, cloneState(nextState));
      emitState(socket, username, nextState);
      if (typeof ack === 'function') {
        ack(purchase.alreadyOwned
          ? { ok: true, alreadyOwned: true, ...nextState }
          : { ok: true, purchased: true, cost, ...nextState });
      }
      console.log(`[theme-exchange] exchange-theme accepted user=${username} theme=${themeId}`);
    } catch (error) {
      console.error(`[theme-exchange] exchange-theme failed user=${username}:`, error);
      ackFail(ack, 'server-error', { message: '交換処理に失敗しました。' });
    }
  });
}

async function selectTheme(socket, themeId, ack) {
  const username = String(socket.__themeUsername || '').trim();
  if (!username || !THEME_CATALOG[themeId]) return ackFail(ack, 'invalid');

  return withUserLock(username, async () => {
    try {
      const state = await loadState(username);
      state.points = Math.max(0, Math.floor(Number(await getPoints(username) || 0)));
      if (!state.themes.includes(themeId)) return ackFail(ack, 'not-owned');
      state.currentTheme = themeId;
      state.currentChatColor = themeId;
      queueSave(username, state);
      emitState(socket, username, state);
      if (typeof ack === 'function') ack({ ok: true, ...state });
    } catch (error) {
      console.error(`[theme-exchange] select-theme failed user=${username}:`, error);
      ackFail(ack, 'server-error', { message: '見た目の切り替えに失敗しました。' });
    }
  });
}

async function exchangeChatColor(socket, colorId, ack) {
  const username = String(socket.__themeUsername || '').trim();
  if (!username || !CHAT_COLOR_CATALOG[colorId]) return ackFail(ack, 'invalid');

  return withUserLock(username, async () => {
    console.log(`[theme-exchange] exchange-chat-color start user=${username} color=${colorId}`);
    try {
      await waitForQueuedStateWrites(username);
      const state = await loadState(username);
      state.points = Math.max(0, Math.floor(Number(await getPoints(username) || 0)));

      if (state.chatColors.includes(colorId)) {
        state.currentChatColor = colorId;
        state.currentTheme = colorId;
        queueSave(username, state);
        emitState(socket, username, state);
        if (typeof ack === 'function') ack({ ok: true, alreadyOwned: true, ...state });
        return;
      }

      const cost = Number(CHAT_COLOR_CATALOG[colorId].cost || 0);
      const nextState = {
        ...state,
        themes: [...new Set([...state.themes, colorId])],
        currentTheme: colorId,
        chatColors: [...state.chatColors, colorId],
        currentChatColor: colorId
      };

      // ポイント減算とチャット色の所有情報を同じFirestoreトランザクションで保存します。
      const purchase = await purchaseWithPoints(username, cost, {
        themes: nextState.themes,
        currentTheme: nextState.currentTheme,
        chatColors: nextState.chatColors,
        currentChatColor: nextState.currentChatColor
      });
      if (!purchase.ok) {
        return ackFail(ack, purchase.reason || 'insufficient-points', {
          points: purchase.points,
          cost
        });
      }

      nextState.points = purchase.points;
      stateCache.set(username, cloneState(nextState));
      emitState(socket, username, nextState);
      if (typeof ack === 'function') ack({ ok: true, purchased: true, cost, ...nextState });
      console.log(`[theme-exchange] exchange-chat-color accepted user=${username} color=${colorId}`);
    } catch (error) {
      console.error(`[theme-exchange] exchange-chat-color failed user=${username}:`, error);
      ackFail(ack, 'server-error', { message: '色の交換処理に失敗しました。' });
    }
  });
}

async function selectChatColor(socket, colorId, ack) {
  const username = String(socket.__themeUsername || '').trim();
  if (!username || !CHAT_COLOR_CATALOG[colorId]) return ackFail(ack, 'invalid');

  return withUserLock(username, async () => {
    try {
      const state = await loadState(username);
      state.points = Math.max(0, Math.floor(Number(await getPoints(username) || 0)));
      if (!state.chatColors.includes(colorId)) return ackFail(ack, 'not-owned');
      state.currentChatColor = colorId;
      state.currentTheme = colorId;
      queueSave(username, state);
      emitState(socket, username, state);
      if (typeof ack === 'function') ack({ ok: true, ...state });
    } catch (error) {
      console.error(`[theme-exchange] select-chat-color failed user=${username}:`, error);
      ackFail(ack, 'server-error', { message: 'チャットの色の切り替えに失敗しました。' });
    }
  });
}

export async function initializeThemeForSocket(socket, username) {
  const cleanUsername = String(username || '').trim();
  socket.__themeUsername = cleanUsername;
  if (!cleanUsername) return;

  try {
    const state = await loadState(cleanUsername);
    state.points = Math.max(0, Math.floor(Number(await getPoints(cleanUsername) || 0)));
    // 初回ログインの地域ポイント表示は points-persistence 側を正とします。
    emitState(socket, cleanUsername, state, { syncPoints: false });
    console.log(`[theme-exchange] state initialized user=${cleanUsername} points=${state.points}`);
  } catch (error) {
    console.error(`[theme-exchange] initial state load failed user=${cleanUsername}:`, error.message);
    emitState(socket, cleanUsername, cloneState());
  }
}

export function registerThemePersistence(io) {
  io.on('connection', socket => {
    socket.on('exchange-theme', (payload = {}, ack) => {
      const themeId = typeof payload.themeId === 'string' ? payload.themeId.trim() : '';
      void exchangeTheme(socket, themeId, ack);
    });

    socket.on('select-theme', (payload = {}, ack) => {
      const themeId = typeof payload.themeId === 'string' ? payload.themeId.trim() : '';
      void selectTheme(socket, themeId, ack);
    });

    socket.on('exchange-chat-color', (payload = {}, ack) => {
      const colorId = typeof payload.colorId === 'string' ? payload.colorId.trim() : '';
      void exchangeChatColor(socket, colorId, ack);
    });

    socket.on('select-chat-color', (payload = {}, ack) => {
      const colorId = typeof payload.colorId === 'string' ? payload.colorId.trim() : '';
      void selectChatColor(socket, colorId, ack);
    });
  });

  console.log('Theme exchange handlers registered directly on Socket.IO.');
}

export const themePersistenceEnabled = enabled;
