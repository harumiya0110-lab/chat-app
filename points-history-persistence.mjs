import crypto from 'node:crypto';
import { Server as SocketIOServer } from 'socket.io';

const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
let serviceAccount = null;
let projectId = '';
let enabled = false;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

const HISTORY_CACHE_TTL_MS = 60 * 1000;
const historyCache = new Map();
const historyPromises = new Map();

function base64Url(value) {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function firestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: 'NULL_VALUE' };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  return { stringValue: String(value) };
}
function fromFirestoreValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  return null;
}
function fromFields(fields = {}) {
  const result = {};
  for (const [key, value] of Object.entries(fields)) result[key] = fromFirestoreValue(value);
  return result;
}

try {
  if (rawServiceAccount) {
    serviceAccount = JSON.parse(rawServiceAccount);
    projectId = String(serviceAccount.project_id || '').trim();
    if (!serviceAccount.client_email || !serviceAccount.private_key || !projectId) throw new Error('service account JSON is incomplete');
    enabled = true;
    console.log(`Points history persistence enabled: project=${projectId}`);
  }
} catch (error) {
  console.error('Points history persistence initialization failed:', error.message);
}

async function getAccessToken() {
  if (!enabled) return null;
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedAccessTokenExpiresAt - now > 60) return cachedAccessToken;
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iss: serviceAccount.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 };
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
async function firestoreRequest(path, options = {}) {
  const token = await getAccessToken();
  if (!token) return null;
  const response = await fetch(documentsUrl(path), {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(8000)
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) throw new Error(`Firestore request failed: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function historyReasonLabel(reason) {
  return reason === 'help-confirmed' ? '🤝 実際の助け合い' :
    reason === 'daily-login' ? '📅 毎日のログイン' :
    reason === 'chat-use' ? '💬 チャット利用' :
    reason === 'map-post' ? '📍 地域情報の投稿' :
    '地域活動への協力';
}

async function addHistory(username, points, messageId, reason = 'help-confirmed', historyId = '') {
  if (!enabled || !username || !Number.isFinite(Number(points)) || Number(points) <= 0) return;
  const safeUsername = encodeURIComponent(String(username));
  const cleanReason = String(reason || 'community-use');
  const cleanHistoryId = String(historyId || '').trim().slice(0, 240);
  const fields = {
    points: firestoreValue(Math.floor(Number(points))),
    reason: firestoreValue(historyReasonLabel(cleanReason)),
    reasonKey: firestoreValue(cleanReason),
    messageId: firestoreValue(messageId || ''),
    historyId: firestoreValue(cleanHistoryId),
    createdAt: firestoreValue(new Date().toISOString())
  };

  try {
    if (cleanHistoryId) {
      // 同じポイント獲得イベントが複数回通知されても重複履歴にならないよう、
      // イベントごとの固定IDで保存します。
      const safeHistoryId = encodeURIComponent(cleanHistoryId);
      await firestoreRequest(`/regionalPoints/${safeUsername}/pointHistory/${safeHistoryId}`, {
        method: 'PATCH',
        body: JSON.stringify({ fields })
      });
    } else {
      await firestoreRequest(`/regionalPoints/${safeUsername}/pointHistory`, {
        method: 'POST',
        body: JSON.stringify({ fields })
      });
    }
    return true;
  } catch (error) {
    console.error(`[points-history] save failed user=${username}:`, error.message);
    return false;
  }
}

async function getPointAccount(username) {
  if (!enabled || !username) return { points: 0 };
  const safeUsername = encodeURIComponent(String(username).trim());
  try {
    const result = await firestoreRequest(`/regionalPoints/${safeUsername}`, { method: 'GET' });
    if (!result?.fields) return { points: 0 };
    return fromFields(result.fields);
  } catch (error) {
    if (String(error?.message || '').startsWith('Firestore request failed: 404')) return { points: 0 };
    throw error;
  }
}

/**
 * 【ポイント履歴のキャッシュと重複取得の抑制】
 * 直近60秒以内に取得した履歴があればFirestoreへ再問い合わせせず、キャッシュを返します。
 * 同じユーザーの履歴取得が同時に複数回要求された場合は、進行中のPromiseを共有して取得を一本化します。
 * force=true の場合はキャッシュを使わず、Firestoreから最新履歴を取り直します。
 */
// 【見どころ：履歴キャッシュと同時リクエストの集約】
// loadHistory() はFirestoreからポイント履歴を取得し、画面表示用の形式に整えて返します。
// 取得結果は60秒間キャッシュし、その間の再アクセスではFirestoreへ再問い合わせしません。
// 同じユーザーの取得処理がすでに進行中ならhistoryPromises内のPromiseを共有し、
// 複数の画面・処理から同時に呼ばれても同じ履歴を重複取得しないようにします。
// force=trueの場合はキャッシュや進行中処理を使わず、新しい履歴を取り直します。
async function loadHistory(username, { force = false } = {}) {
  if (!enabled || !username) return [];
  const cleanUsername = String(username).trim();
  const cached = historyCache.get(cleanUsername);
  if (!force && cached && Date.now() - cached.cachedAt < HISTORY_CACHE_TTL_MS) {
    return cached.history.map(item => ({ ...item }));
  }

  if (!force && historyPromises.has(cleanUsername)) {
    const pending = await historyPromises.get(cleanUsername);
    return pending.map(item => ({ ...item }));
  }

  const safeUsername = encodeURIComponent(cleanUsername);
  const fetchPromise = (async () => {
    try {
      const result = await firestoreRequest(`/regionalPoints/${safeUsername}/pointHistory?pageSize=50&orderBy=createdAt%20desc`, { method: 'GET' });
      const documents = Array.isArray(result?.documents) ? result.documents : [];
      const history = documents.map(document => {
        const fields = fromFields(document.fields || {});
        return {
          points: Number(fields.points || 0),
          reason: String(fields.reason || '地域活動への協力'),
          messageId: String(fields.messageId || ''),
          createdAt: String(fields.createdAt || '')
        };
      }).filter(item => item.points > 0).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      historyCache.set(cleanUsername, { history, cachedAt: Date.now() });
      return history;
    } catch (error) {
      if (String(error?.message || '').startsWith('Firestore request failed: 404')) {
        historyCache.set(cleanUsername, { history: [], cachedAt: Date.now() });
        return [];
      }
      throw error;
    } finally {
      historyPromises.delete(cleanUsername);
    }
  })();

  historyPromises.set(cleanUsername, fetchPromise);
  return (await fetchPromise).map(item => ({ ...item }));
}

// Socket.IOの接続・ポイント更新イベントと履歴保存を結び付ける登録処理です。
// ポイントが加算されたら古いキャッシュを破棄し、履歴を書き込んでから再度キャッシュを無効化します。
export function registerPointsHistory(io) {
  if (!io || io.__pointsHistoryRegistered) return;
  io.__pointsHistoryRegistered = true;

  io.on('connection', socket => {
    const previousEmit = socket.emit.bind(socket);
    socket.emit = (eventName, ...args) => {
      const data = args[0] || {};

      if (eventName === 'username-accepted' && data?.username) {
        const username = String(data.username).trim();
        // ログイン直後の先読みは維持します。ただし、ポイント付与直後に
        // 古い「空履歴」が残らないよう、region-points-updated もこのsocketで監視します。
        void loadHistory(username).catch(error => {
          console.warn('[points-history] preload failed:', error.message);
        });
      }

      if (eventName === 'region-points-updated') {
        const username = String(data?.username || '').trim();
        const earned = Number(data?.earned || 0);
        if (username && earned > 0) {
          historyCache.delete(username);
          void addHistory(username, earned, data?.messageId, data?.reason, data?.historyId)
            .then(() => {
              // 書き込み完了後に必ず古いキャッシュを破棄します。
              historyCache.delete(username);
            });
        }
      }

      return previousEmit(eventName, ...args);
    };

    socket.on('request-points-history', async (_payload, ack) => {
      const username = String(socket.__regionalPointsUsername || '').trim();
      if (!username) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'unauthorized' });
        return;
      }
      try {
        const account = await getPointAccount(username);
        const currentPoints = Math.max(0, Math.floor(Number(account.points || 0)));

        // 以前の不具合で空履歴がキャッシュされていても、
        // 現在ポイントが0より大きければFirestoreから再取得します。
        let history = await loadHistory(username);
        if (currentPoints > 0 && history.length === 0) {
          // ポイント付与直後は「ポイント保存」と「履歴保存」が別々に完了するため、
          // 数百msだけ待って再確認します。
          for (let attempt = 0; attempt < 3 && history.length === 0; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 250));
            history = await loadHistory(username, { force: true });
          }

          // このユーザーのポイントが履歴機能導入前に獲得されたもので、
          // 個別の履歴が存在しない場合でも「ポイントを持っているのに
          // 履歴なし」と誤解しないよう、既存ポイントを明示します。
          if (history.length === 0) {
            history = [{
              points: currentPoints,
              reason: '📦 履歴記録開始前からの保有ポイント',
              messageId: '',
              createdAt: ''
            }];
          }
        }

        const recent = history.slice(0, 50);
        if (typeof ack === 'function') ack({
          ok: true,
          history: recent,
          points: currentPoints
        });
      } catch (error) {
        console.error(`[points-history] load failed user=${username}:`, error.message);
        if (typeof ack === 'function') ack({ ok: false, reason: 'server-error' });
      }
    });
  });

  // 地域ポイント付与イベントを検知し、獲得理由を履歴として保存します。
  if (!SocketIOServer.prototype.__pointsHistoryEmitPatched) {
    const originalEmit = SocketIOServer.prototype.emit;
    SocketIOServer.prototype.emit = function(eventName, ...args) {
      if (eventName === 'region-points-updated') {
        const data = args[0] || {};
        const earned = Number(data.earned || 0);
        const username = String(data.username || '').trim();
        if (username) {
          // ポイント付与後の履歴キャッシュを古いままにしない。
          historyCache.delete(username);
          if (earned > 0) {
            void addHistory(username, earned, data.messageId, data.reason, data.historyId)
              .then(() => {
                historyCache.delete(username);
              });
          }
        }
      }
      return originalEmit.call(this, eventName, ...args);
    };
    SocketIOServer.prototype.__pointsHistoryEmitPatched = true;
  }
}
