import crypto from 'node:crypto';
import { Server as SocketIOServer } from 'socket.io';

const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
let serviceAccount = null;
let projectId = '';
let enabled = false;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

const POINTS_PER_HELP = 20;

// 普段の利用でも少しずつ貯まり、地域に役立つ行動では大きく貯まる設定です。
const DAILY_LOGIN_POINTS = 3;
const CHAT_POST_POINTS = 1;
const MAP_POST_POINTS = 5;
const MAX_DAILY_CHAT_POSTS = 5;
const MAX_DAILY_MAP_POSTS = 3;
const HELPABLE_EVENT_TYPES = new Set(['助け合い']);

function base64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function firestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: 'NULL_VALUE' };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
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
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue.fields || {});
  return null;
}

function fromFirestoreFields(fields) {
  const result = {};
  for (const [key, value] of Object.entries(fields || {})) result[key] = fromFirestoreValue(value);
  return result;
}

try {
  if (rawServiceAccount) {
    serviceAccount = JSON.parse(rawServiceAccount);
    projectId = String(serviceAccount.project_id || '').trim();
    if (!serviceAccount.client_email || !serviceAccount.private_key || !projectId) {
      throw new Error('service account JSONにclient_email、private_key、project_idが必要です');
    }
    enabled = true;
    console.log(`Regional points persistence enabled: project=${projectId}`);
  } else {
    console.warn('FIREBASE_SERVICE_ACCOUNT_JSON is not set. Regional points are disabled.');
  }
} catch (error) {
  console.error('Regional points initialization failed:', error.message);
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
  const signature = signer.sign(serviceAccount.private_key);
  const assertion = `${unsigned}.${base64Url(signature)}`;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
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
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    let firestoreCode = '';
    try {
      firestoreCode = String(JSON.parse(body)?.error?.status || '');
    } catch {}
    const error = new Error(`Firestore request failed: ${response.status} ${body.slice(0, 300)}`);
    error.status = response.status;
    error.firestoreCode = firestoreCode;
    error.responseBody = body.slice(0, 1000);
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

async function getMessage(id) {
  if (!enabled || !id) return null;
  const safeId = encodeURIComponent(String(id));
  const result = await firestoreRequest(`/messages/${safeId}`, { method: 'GET' });
  if (!result?.fields) return null;
  const fields = fromFirestoreFields(result.fields);
  return {
    username: String(fields.username || ''),
    eventType: String(fields.locationData?.eventType || ''),
    helpUsers: Array.isArray(fields.helpUsers) ? fields.helpUsers : [],
    helpConfirmedUsers: Array.isArray(fields.helpConfirmedUsers) ? fields.helpConfirmedUsers : []
  };
}

async function loadPointsLeaderboard(limit = 10) {
  if (!enabled) return [];
  const pageSize = Math.min(50, Math.max(1, limit));
  const result = await firestoreRequest(`/regionalPoints?pageSize=${pageSize}`, { method: 'GET' });
  const entries = (Array.isArray(result?.documents) ? result.documents : []).map(doc => {
    const name = String(doc.name || '').split('/').pop() || '';
    const fields = fromFirestoreFields(doc.fields || {});
    return { username: decodeURIComponent(name), points: Math.max(0, Math.floor(Number(fields.points || 0))) };
  }).filter(item => item.username && item.username !== 'undefined');
  return entries.sort((a,b) => b.points - a.points || a.username.localeCompare(b.username, 'ja')).slice(0, 10);
}

async function getPointAccount(username) {
  if (!enabled || !username) return { points: 0 };
  const safeUsername = encodeURIComponent(String(username));
  try {
    const result = await firestoreRequest(`/regionalPoints/${safeUsername}`, { method: 'GET' });
    if (!result?.fields) return { points: 0 };
    return fromFirestoreFields(result.fields);
  } catch (error) {
    if (String(error?.message || '').startsWith('Firestore request failed: 404')) return { points: 0 };
    throw error;
  }
}

async function getPoints(username) {
  const account = await getPointAccount(username);
  return Number(account.points || 0);
}

async function setPoints(username, points, extraFields = {}) {
  const safeUsername = encodeURIComponent(String(username));
  const fields = {
    username: firestoreValue(username),
    points: firestoreValue(Math.max(0, Math.floor(points)))
  };
  for (const [key, value] of Object.entries(extraFields)) {
    fields[key] = firestoreValue(value);
  }

  // Firestore RESTのPATCHはupdateMaskがないと、送信したfields以外を
  // 既存ドキュメントから消してしまいます。
  // 地域ポイント更新のたびに、交換済みテーマまで消えないように
  // 今回変更するフィールドだけを更新します。
  const updateMask = Object.keys(fields)
    .map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`)
    .join('&');

  await firestoreRequest(`/regionalPoints/${safeUsername}?${updateMask}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields })
  });
}

// Firestore REST APIのトランザクションを開始します。
// 読み取った残高・回数をもとに複数の文書をまとめて更新し、途中だけ反映される状態を防ぎます。
async function beginFirestoreTransaction() {
  if (!enabled) throw new Error('Firestore regional points persistence is disabled.');
  const result = await firestoreRequest(':beginTransaction', {
    method: 'POST',
    body: JSON.stringify({ options: { readWrite: {} } })
  });
  const transaction = String(result?.transaction || '');
  if (!transaction) throw new Error('Firestore transaction IDを取得できませんでした。');
  return transaction;
}

// トランザクションIDを付けて文書を読みます。対象文書がまだない場合はnullを返します。
async function readFirestoreDocumentInTransaction(path, transaction) {
  try {
    return await firestoreRequest(`${path}?transaction=${encodeURIComponent(transaction)}`, { method: 'GET' });
  } catch (error) {
    if (Number(error?.status) === 404 || String(error?.message || '').startsWith('Firestore request failed: 404')) {
      return null;
    }
    throw error;
  }
}

// 指定したフィールドだけを更新するFirestoreトランザクション用Writeを作ります。
// updateMaskを指定することで、テーマ情報など同じ文書内の他のフィールドを残します。
function createTransactionUpdate(path, values, currentDocument = null) {
  const fields = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, firestoreValue(value)])
  );
  // REST URLでは文書IDをURLエンコードしますが、Write.nameは実際の文書パス（デコード済みID）を指定します。
  const resourcePath = String(path).split('/').map(segment => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }).join('/');
  const write = {
    update: {
      name: `projects/${projectId}/databases/(default)/documents${resourcePath}`,
      fields
    },
    updateMask: { fieldPaths: Object.keys(values) }
  };
  if (currentDocument) write.currentDocument = currentDocument;
  return write;
}

function isRetryableTransactionError(error) {
  const status = Number(error?.status || 0);
  const code = String(error?.firestoreCode || '').toUpperCase();
  return status === 408 || status === 409 || status === 429 || status >= 500 ||
    code === 'ABORTED' || error instanceof TypeError;
}

// 競合が発生した場合は読み取りからやり直します。
// 同じユーザーへの同時更新でも、古い残高を使って上書きしないようにします。
async function runFirestoreTransaction(task, maxAttempts = 5) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let transaction = '';
    try {
      transaction = await beginFirestoreTransaction();
      const outcome = await task(transaction);

      if (outcome?.commit === false) {
        await firestoreRequest(':rollback', {
          method: 'POST',
          body: JSON.stringify({ transaction })
        }).catch(() => {});
        return outcome.value;
      }

      if (!Array.isArray(outcome?.writes) || outcome.writes.length === 0) {
        throw new Error('Firestore transactionに更新内容がありません。');
      }

      await firestoreRequest(':commit', {
        method: 'POST',
        body: JSON.stringify({ transaction, writes: outcome.writes })
      });
      return outcome.value;
    } catch (error) {
      lastError = error;
      if (transaction) {
        await firestoreRequest(':rollback', {
          method: 'POST',
          body: JSON.stringify({ transaction })
        }).catch(() => {});
      }
      if (!isRetryableTransactionError(error) || attempt >= maxAttempts) throw error;
      const waitMs = Math.min(1000, 120 * (2 ** (attempt - 1)));
      console.warn(`[regional points] transaction retry ${attempt}/${maxAttempts - 1}: wait=${waitMs}ms`);
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }

  throw lastError || new Error('Firestore transaction failed');
}

// デプロイ時にハルへの初回ボーナスを一度だけ反映します。
await grantOneTimeHaruBonus();

function getJapanDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

async function grantOneTimeHaruBonus() {
  const username = 'ハル';
  const BONUS_POINTS = 1000;
  if (!enabled) return;

  try {
    const path = `/regionalPoints/${encodeURIComponent(username)}`;
    const result = await runFirestoreTransaction(async transaction => {
      const document = await readFirestoreDocumentInTransaction(path, transaction);
      const account = document?.fields ? fromFirestoreFields(document.fields) : { points: 0 };
      if (account.haru1000BonusGranted === true) {
        return {
          commit: false,
          value: { granted: false, points: Math.max(0, Number(account.points) || 0) }
        };
      }

      const newPoints = Math.max(0, Math.floor(Number(account.points || 0))) + BONUS_POINTS;
      return {
        writes: [createTransactionUpdate(path, {
          username,
          points: newPoints,
          haru1000BonusGranted: true
        })],
        value: { granted: true, points: newPoints }
      };
    });

    if (result.granted) {
      console.log(`[regional points] ハルへ1000ptを一度だけ付与しました。残高=${result.points}pt`);
    } else {
      console.log('[regional points] ハルへの1000pt付与は既に完了しています。');
    }
  } catch (error) {
    console.error('[regional points] ハルへの1000pt付与に失敗しました:', error);
  }
}

async function awardDailyLoginPoints(username) {
  const cleanUsername = String(username || '').trim();
  if (!enabled || !cleanUsername) return { earned: 0, points: 0 };

  const today = getJapanDateKey();
  const path = `/regionalPoints/${encodeURIComponent(cleanUsername)}`;
  return runFirestoreTransaction(async transaction => {
    const document = await readFirestoreDocumentInTransaction(path, transaction);
    const account = document?.fields ? fromFirestoreFields(document.fields) : { points: 0 };
    const currentPoints = Math.max(0, Math.floor(Number(account.points || 0)));

    if (String(account.lastDailyLogin || '') === today) {
      return { commit: false, value: { earned: 0, points: currentPoints } };
    }

    const newPoints = currentPoints + DAILY_LOGIN_POINTS;
    return {
      writes: [createTransactionUpdate(path, {
        username: cleanUsername,
        points: newPoints,
        lastDailyLogin: today
      })],
      value: {
        earned: DAILY_LOGIN_POINTS,
        points: newPoints,
        reason: 'daily-login',
        historyId: `daily-login:${today}`
      }
    };
  });
}

/**
 * 【チャット・地図投稿のポイント計算】
 * 投稿種別に応じて、1回の付与ポイント・日ごとの上限・利用回数の保存先を切り替えます。
 * 日本時間の日付を基準に当日の利用回数を確認し、上限を超えていない場合だけポイントを更新します。
 * 戻り値には付与ポイントと履歴登録・画面通知に使う識別情報を含めます。
 */
// 【見どころ：利用状況に応じた地域ポイントの自動計算】
// awardUsagePoints() は、投稿者・投稿種別・日付ごとの利用回数を確認して付与ポイントを決めます。
// 地図投稿は1回5pt（1日最大3回）、通常チャット投稿は1回1pt（1日最大5回）です。
// 日付判定には日本時間の年月日キーを使い、日付が変わると当日の回数を0から数え直します。
// 上限に達している場合はポイントを加算せず、付与結果を呼び出し元へ返します。
async function awardUsagePoints(username, type, messageId = '') {
  const cleanUsername = String(username || '').trim();
  if (!enabled || !cleanUsername) return { earned: 0, points: 0 };

  const today = getJapanDateKey();
  const isMapPost = type === 'map-post';
  const dateField = isMapPost ? 'dailyMapPostDate' : 'dailyChatPostDate';
  const countField = isMapPost ? 'dailyMapPostCount' : 'dailyChatPostCount';
  const maxPosts = isMapPost ? MAX_DAILY_MAP_POSTS : MAX_DAILY_CHAT_POSTS;
  const perPostPoints = isMapPost ? MAP_POST_POINTS : CHAT_POST_POINTS;
  const reason = isMapPost ? 'map-post' : 'chat-use';
  const accountPath = `/regionalPoints/${encodeURIComponent(cleanUsername)}`;
  const cleanMessageId = String(messageId || '').trim().slice(0, 120);
  const eventId = cleanMessageId
    ? crypto.createHash('sha256').update(`${cleanUsername}\\u0000${cleanMessageId}`).digest('hex')
    : '';
  const eventPath = eventId ? `/regionalPointUsageEvents/${eventId}` : '';

  return runFirestoreTransaction(async transaction => {
    const accountDocument = await readFirestoreDocumentInTransaction(accountPath, transaction);
    const account = accountDocument?.fields ? fromFirestoreFields(accountDocument.fields) : { points: 0 };
    const currentPoints = Math.max(0, Math.floor(Number(account.points || 0)));

    // 同じ投稿イベントが再送されても、イベント記録があればポイントを再加算しません。
    if (eventPath) {
      const eventDocument = await readFirestoreDocumentInTransaction(eventPath, transaction);
      if (eventDocument?.fields) {
        return { commit: false, value: { earned: 0, points: currentPoints, duplicate: true } };
      }
    }

    const used = String(account[dateField] || '') === today
      ? Math.max(0, Math.floor(Number(account[countField] || 0)))
      : 0;

    if (used >= maxPosts) {
      return { commit: false, value: { earned: 0, points: currentPoints } };
    }

    const newCount = used + 1;
    const newPoints = currentPoints + perPostPoints;
    const writes = [
      createTransactionUpdate(accountPath, {
        username: cleanUsername,
        points: newPoints,
        [dateField]: today,
        [countField]: newCount
      })
    ];

    // 投稿IDから作った一意な文書を同じトランザクション内で作成し、イベントの二重処理を防ぎます。
    if (eventPath) {
      writes.push(createTransactionUpdate(eventPath, {
        username: cleanUsername,
        messageId: cleanMessageId,
        type: reason,
        earned: perPostPoints,
        createdAt: new Date().toISOString()
      }, { exists: false }));
    }

    return {
      writes,
      value: {
        earned: perPostPoints,
        points: newPoints,
        messageId: cleanMessageId,
        reason,
        historyId: cleanMessageId ? `${reason}:${cleanMessageId}` : `${reason}:${today}:${used + 1}`
      }
    };
  });
}

function emitPointAward(server, username, result) {
  if (!server || !username || !result || Number(result.earned || 0) <= 0) return;
  server.emit('region-points-updated', {
    username,
    points: result.points,
    earned: result.earned,
    messageId: result.messageId || '',
    reason: result.reason || 'community-use',
    historyId: result.historyId || ''
  });
}


/**
 * 【助け合いの成立確認とポイント付与】
 * 投稿者本人からの確認操作を受け、対象投稿・投稿者・助け合い対象の種類・協力者の登録状況を検証します。
 * 既に確認済みの協力者には再加点せず、未確認の場合にポイントを加算して確認済みユーザーを保存します。
 * 最後にSocket.IOでポイント更新と地図投稿の確認状態をリアルタイム配信します。
 *
 * ポイント残高と確認済みユーザー一覧は、Firestoreトランザクションでまとめて更新します。
 * 同時に同じ確認処理が走った場合は競合を検出して最新状態を読み直し、二重付与を防ぎます。
 */
// 【見どころ：助け合いの確認とポイント付与】
// confirmHelp() は、助け合い投稿の作成者が「実際に手伝ってくれた人」を確認するサーバー側処理です。
// 投稿の存在、投稿種別、確認者が投稿者本人か、相手が「手伝える」と登録済みかを順番に検証します。
// すでに確認済みの相手には、同じ確認操作で再加算しないよう既存の確認者一覧を調べます。
// 条件を満たした場合は20ptと確認済み一覧を同一トランザクションで更新し、画面へ通知します。
async function confirmHelp(socket, payload = {}, ack) {
  const ownerUsername = String(socket.__regionalPointsUsername || '').trim();
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  const helperUsername = typeof payload.helperUsername === 'string'
    ? payload.helperUsername.trim().slice(0, 50)
    : '';

  if (!enabled) {
    if (typeof ack === 'function') ack({ ok: false, reason: 'unavailable' });
    return;
  }
  if (!ownerUsername || !id || !helperUsername) {
    if (typeof ack === 'function') ack({ ok: false, reason: 'unauthorized' });
    return;
  }
  if (helperUsername === ownerUsername) {
    if (typeof ack === 'function') ack({ ok: false, reason: 'own-post' });
    return;
  }

  try {
    const messagePath = `/messages/${encodeURIComponent(id)}`;
    const pointsPath = `/regionalPoints/${encodeURIComponent(helperUsername)}`;

    // 投稿文書と協力者のポイント文書を同じトランザクションで読み込みます。
    // 読み込み後に他の確認処理が更新した場合はFirestoreが競合を検出し、最新状態で再試行します。
    const result = await runFirestoreTransaction(async transaction => {
      const messageDocument = await readFirestoreDocumentInTransaction(messagePath, transaction);
      if (!messageDocument?.fields) {
        return { commit: false, value: { ok: false, reason: 'not-found' } };
      }

      const saved = fromFirestoreFields(messageDocument.fields);
      if (!HELPABLE_EVENT_TYPES.has(String(saved.locationData?.eventType || ''))) {
        return { commit: false, value: { ok: false, reason: 'not-helpable' } };
      }
      if (String(saved.username || '') !== ownerUsername) {
        return { commit: false, value: { ok: false, reason: 'not-owner' } };
      }

      const helpUsers = Array.isArray(saved.helpUsers) ? saved.helpUsers : [];
      if (!helpUsers.includes(helperUsername)) {
        return { commit: false, value: { ok: false, reason: 'not-helper' } };
      }

      const confirmedUsers = Array.isArray(saved.helpConfirmedUsers)
        ? [...saved.helpConfirmedUsers]
        : [];
      const pointDocument = await readFirestoreDocumentInTransaction(pointsPath, transaction);
      const account = pointDocument?.fields ? fromFirestoreFields(pointDocument.fields) : { points: 0 };
      const currentPoints = Math.max(0, Math.floor(Number(account.points || 0)));

      if (confirmedUsers.includes(helperUsername)) {
        return {
          commit: false,
          value: {
            ok: true,
            alreadyConfirmed: true,
            helperUsername,
            points: currentPoints,
            helpConfirmedUsers: confirmedUsers
          }
        };
      }

      const updatedConfirmedUsers = [...new Set([...confirmedUsers, helperUsername])]
        .filter(item => typeof item === 'string' && item.trim())
        .map(item => item.trim().slice(0, 50))
        .slice(0, 100);
      const newPoints = currentPoints + POINTS_PER_HELP;

      // ポイント残高と投稿側の確認済み一覧を1回のcommitで更新します。
      // 片方だけが保存される状態を防ぎ、同時確認時の二重付与も抑止します。
      return {
        writes: [
          createTransactionUpdate(pointsPath, {
            username: helperUsername,
            points: newPoints
          }),
          createTransactionUpdate(messagePath, {
            helpConfirmedUsers: updatedConfirmedUsers
          })
        ],
        value: {
          ok: true,
          helperUsername,
          points: newPoints,
          earned: POINTS_PER_HELP,
          helpConfirmedUsers: updatedConfirmedUsers
        }
      };
    });

    if (!result?.ok) {
      if (typeof ack === 'function') ack(result || { ok: false, reason: 'server-error' });
      return;
    }

    if (result.alreadyConfirmed) {
      if (typeof ack === 'function') ack(result);
      return;
    }

    socket.server.emit('region-points-updated', {
      username: helperUsername,
      points: result.points,
      earned: POINTS_PER_HELP,
      messageId: id,
      reason: 'help-confirmed',
      historyId: `help-confirmed:${id}:${helperUsername}`
    });
    socket.server.emit('map-pin-help-confirmed', {
      id,
      helperUsername,
      confirmedBy: ownerUsername,
      points: POINTS_PER_HELP,
      helpConfirmedUsers: result.helpConfirmedUsers
    });

    if (typeof ack === 'function') ack({
      ok: true,
      helperUsername,
      points: POINTS_PER_HELP,
      helpConfirmedUsers: result.helpConfirmedUsers
    });
  } catch (error) {
    console.error('Regional points confirmation failed:', error);
    if (typeof ack === 'function') ack({ ok: false, reason: 'server-error' });
  }
}


// 【新着投稿を検知してポイント処理へつなぐ仕組み】
// Socket.IOサーバーのemitを監視し、新しい receive-message が送られたときに投稿内容を判定します。
// 有効な緯度・経度を持つ投稿は地図投稿、それ以外は通常チャットとしてポイント計算へ渡します。
// 最後に元のemitを呼び出すため、既存のメッセージ配信処理もそのまま実行されます。
// この方法はSocket.IOサーバーのprototype全体に作用するため、イベントの入口を一か所で監視する設計です。
// 【見どころ：Socket.IOイベントを利用したポイント自動付与】
// サーバーが receive-message を送信するタイミングを検知し、投稿データに位置情報があれば地図投稿、
// なければ通常チャットとして判定してawardUsagePoints()を呼び出します。
// ポイント更新後は emitPointAward() から利用者へ通知し、最後に元のemit()も通常どおり実行します。
// Firebase履歴読み込みなどで再表示されるメッセージは receive-message を通らないため、
// 過去投稿の読み込みでポイントが二重加算されることを避けています。
// ※ Socket.IOのprototypeを拡張する方法なので、イベント処理全体に影響しないか注意して管理します。
if (!SocketIOServer.prototype.__regionalPointsEmitPatched) {
  const originalServerEmit = SocketIOServer.prototype.emit;
  SocketIOServer.prototype.emit = function(eventName, ...args) {
    if (eventName === 'receive-message' && enabled) {
      const data = args[0] || {};
      const username = String(data.username || '').trim();
      const messageId = String(data.id || '').trim();
      const isMapPost = Boolean(data.locationData && Number.isFinite(Number(data.locationData.lat)) && Number.isFinite(Number(data.locationData.lng)));
      if (username) {
        void awardUsagePoints(username, isMapPost ? 'map-post' : 'chat-use', messageId)
          .then(result => emitPointAward(this, username, result))
          .catch(error => console.error('[regional points] usage award failed:', error));
      }
    }
    return originalServerEmit.call(this, eventName, ...args);
  };
  SocketIOServer.prototype.__regionalPointsEmitPatched = true;
}

// 接続時のイベント登録を包み込み、「手伝える」操作の事前チェックと
// 「助け合い確認」「ポイントランキング」のサーバーイベントを追加登録します。
// toggle-helpでは、ログイン中のユーザー情報と投稿内容をサーバー側で確認してから元の処理へ渡します。
const originalServerOn = SocketIOServer.prototype.on;
SocketIOServer.prototype.on = function(eventName, listener) {
  if (eventName !== 'connection') return originalServerOn.call(this, eventName, listener);

  const wrappedListener = (socket, ...rest) => {
    const originalSocketOn = socket.on.bind(socket);
    socket.on = (socketEventName, handler) => {
      if (socketEventName === 'toggle-help') {
        const wrappedHandler = async (payload = {}, ack) => {
          const username = socket.__regionalPointsUsername || '';
          const id = typeof payload.id === 'string' ? payload.id.trim() : '';
          if (!username || !id) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'unauthorized' });
            return;
          }

          try {
            const saved = await getMessage(id);
            if (!saved) {
              if (typeof ack === 'function') ack({ ok: false, reason: 'not-found' });
              return;
            }

            if (!HELPABLE_EVENT_TYPES.has(saved.eventType)) {
              if (typeof ack === 'function') ack({ ok: false, reason: 'not-helpable' });
              return;
            }

            if (saved.username === username) {
              if (typeof ack === 'function') ack({ ok: false, reason: 'own-post' });
              return;
            }

            return handler(payload, ack);
          } catch (error) {
            console.error('Regional points toggle-help guard failed:', error);
            if (typeof ack === 'function') ack({ ok: false, reason: 'server-error' });
          }
        };

        return originalSocketOn(socketEventName, wrappedHandler);
      }

      return originalSocketOn(socketEventName, handler);
    };

    originalSocketOn('confirm-help', (payload = {}, ack) => {
      void confirmHelp(socket, payload, ack);
    });
    originalSocketOn('request-points-leaderboard', async (_payload, ack) => {
      if (!socket.__regionalPointsUsername) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'unauthorized' });
        return;
      }
      try {
        const leaderboard = await loadPointsLeaderboard(10);
        if (typeof ack === 'function') ack({ ok: true, leaderboard });
      } catch (error) {
        console.error('Regional points leaderboard load failed:', error);
        if (typeof ack === 'function') ack({ ok: false, reason: 'server-error' });
      }
    });

    const previousEmit = socket.emit.bind(socket);
    socket.emit = (socketEventName, ...args) => {
      if (socketEventName === 'username-accepted' && args[0]?.username) {
        socket.__regionalPointsUsername = String(args[0].username);
        const accepted = previousEmit(socketEventName, ...args);
        void (async () => {
          try {
            const username = socket.__regionalPointsUsername;
            const initialPoints = await getPoints(username);
            // 履歴側のsocket.emitフックも通すことで、ログインポイントを
            // 「地域ポイント履歴」に確実に記録します。
            socket.emit('region-points-updated', {
              username,
              points: initialPoints,
              earned: 0
            });

            const loginAward = await awardDailyLoginPoints(username);
            emitPointAward(socket, username, {
              ...loginAward,
              reason: loginAward.earned > 0 ? 'daily-login' : ''
            });
          } catch (error) {
            console.error('Regional points load/login award failed:', error);
          }
        })();
        return accepted;
      }
      return previousEmit(socketEventName, ...args);
    };

    return listener(socket, ...rest);
  };

  return originalServerOn.call(this, eventName, wrappedListener);
};

// テーマ・チャット色の購入で使うポイント減算です。
// 残高チェックとテーマ所有情報の更新を同じトランザクションで行い、同時のポイント加算・消費による上書きを防ぎます。
export async function purchaseWithPoints(username, cost, accountFields = {}, purchaseId = crypto.randomUUID()) {
  const cleanUsername = String(username || '').trim();
  const numericCost = Math.max(0, Math.floor(Number(cost) || 0));
  const cleanPurchaseId = String(purchaseId || '').trim().slice(0, 120);
  if (!enabled || !cleanUsername || !cleanPurchaseId) {
    return { ok: false, reason: 'unavailable', points: 0 };
  }

  const allowedFields = new Set(['themes', 'currentTheme', 'chatColors', 'currentChatColor']);
  const safeFields = {};
  for (const [key, value] of Object.entries(accountFields || {})) {
    if (!allowedFields.has(key)) continue;
    if (Array.isArray(value)) {
      safeFields[key] = value
        .filter(item => typeof item === 'string' && item.trim())
        .map(item => item.trim().slice(0, 80))
        .slice(0, 50);
    } else if (typeof value === 'string') {
      safeFields[key] = value.trim().slice(0, 80);
    }
  }

  const path = `/regionalPoints/${encodeURIComponent(cleanUsername)}`;
  const purchaseEventId = crypto.createHash('sha256')
    .update(`${cleanUsername}\\u0000${cleanPurchaseId}`)
    .digest('hex');
  const purchaseEventPath = `/regionalPointPurchaseEvents/${purchaseEventId}`;

  return runFirestoreTransaction(async transaction => {
    const document = await readFirestoreDocumentInTransaction(path, transaction);
    const account = document?.fields ? fromFirestoreFields(document.fields) : { points: 0 };
    const currentPoints = Math.max(0, Math.floor(Number(account.points || 0)));
    const ownedThemes = Array.isArray(account.themes) ? account.themes : ['forest'];
    const ownedColors = Array.isArray(account.chatColors) ? account.chatColors : ['forest'];
    const accountThemeFields = {
      themes: ownedThemes,
      currentTheme: String(account.currentTheme || 'forest'),
      chatColors: ownedColors,
      currentChatColor: String(account.currentChatColor || account.currentTheme || 'forest')
    };

    // 同じ購入処理が通信再試行などで再実行されても、既存イベントを確認して二重減算しません。
    const purchaseEvent = await readFirestoreDocumentInTransaction(purchaseEventPath, transaction);
    if (purchaseEvent?.fields) {
      return {
        commit: false,
        value: { ok: true, duplicate: true, points: currentPoints, cost: numericCost, accountFields: accountThemeFields }
      };
    }

    // 別サーバーから同時購入された場合に備えて、最新の所有一覧へ新しい項目をマージします。
    const requestedThemes = Array.isArray(safeFields.themes) ? safeFields.themes : ownedThemes;
    const requestedColors = Array.isArray(safeFields.chatColors) ? safeFields.chatColors : ownedColors;
    const mergedThemes = [...new Set([...ownedThemes, ...requestedThemes])].slice(0, 50);
    const mergedColors = [...new Set([...ownedColors, ...requestedColors])].slice(0, 50);
    const addsNewItem = mergedThemes.some(item => !ownedThemes.includes(item)) ||
      mergedColors.some(item => !ownedColors.includes(item));

    if (!addsNewItem) {
      return {
        commit: false,
        value: { ok: true, alreadyOwned: true, points: currentPoints, cost: 0, accountFields: accountThemeFields }
      };
    }

    if (currentPoints < numericCost) {
      return {
        commit: false,
        value: { ok: false, reason: 'insufficient-points', points: currentPoints, cost: numericCost }
      };
    }

    const newPoints = currentPoints - numericCost;
    const mergedAccountFields = {
      ...safeFields,
      themes: mergedThemes,
      chatColors: mergedColors
    };
    return {
      writes: [
        createTransactionUpdate(path, {
          username: cleanUsername,
          points: newPoints,
          ...mergedAccountFields
        }),
        createTransactionUpdate(purchaseEventPath, {
          username: cleanUsername,
          purchaseId: cleanPurchaseId,
          cost: numericCost,
          createdAt: new Date().toISOString()
        }, { exists: false })
      ],
      value: {
        ok: true,
        points: newPoints,
        cost: numericCost,
        accountFields: mergedAccountFields
      }
    };
  });
}

export { getPoints };
export const regionalPointsPersistenceEnabled = enabled;
