// 資料層：介面一致，app.js 不需知道底層用哪種同步方式。
//
// 優先序：
// 1. firebase-config.js 有有效設定 → Firebase Realtime Database + 匿名驗證（有規則保護）。
// 2. 否則 → 公開 MQTT over WebSocket broker（HiveMQ）即時同步，免註冊、開箱即用，
//    適合聚會娛樂。公開 broker 無隱私保障，勿輸入敏感內容；主辦人代號僅前端解鎖。
// 3. MQTT 連不上 → 單機模式（localStorage）。
//
// 資料結構（各模式相同）：
//   rooms/{room}/meta        { createdAt, hostHash? }（MQTT 模式存主辦人代號雜湊）
//   rooms/{room}/entries/{slot f0-f59}  { wish }
//   rooms/{room}/members/{uid}          slot（僅 Firebase 模式；MQTT/單機存本機）
//   rooms/{room}/winners/{slot}         timestamp
//   secrets/{room} / hosts/{room}/{uid} 僅 Firebase 模式（規則比對）
//
// MQTT 模式以 retained 訊息保存 meta / 每筆 entry / 每筆 winner，
// 晚加入的人訂閱後會收到目前完整名單與中獎紀錄。

import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

export const SLOT_COUNT = 60;
export const MQTT_BROKER_URLS = [
  "wss://broker.hivemq.com:8884/mqtt",
  "wss://broker.emqx.io:8084/mqtt", // 備援公開 broker
];
const MQTT_TOPIC_PREFIX = "fruit-lottery/v1/rooms";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 排除 0/O/1/I

export function randomCode(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function shuffledSlots() {
  const slots = Array.from({ length: SLOT_COUNT }, (_, i) => `f${i}`);
  const bytes = new Uint32Array(SLOT_COUNT);
  crypto.getRandomValues(bytes);
  return slots
    .map((slot, i) => [bytes[i], slot])
    .sort((a, b) => a[0] - b[0])
    .map(([, slot]) => slot);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let mode = "local"; // "firebase" | "mqtt" | "local"
let uid = null;
let fb = null;
let mqttClient = null;
const hostRooms = new Set();
const roomCache = new Map(); // room -> { meta, entries, winners }
const roomListeners = new Map(); // room -> Set<callback>

export function getMode() {
  return mode;
}
export function getUid() {
  return uid;
}
export function isHost(room) {
  return hostRooms.has(room);
}

function ensureUid() {
  uid = localStorage.getItem("fruit-lottery:uid");
  if (!uid) {
    uid = `u-${randomCode(16)}`;
    localStorage.setItem("fruit-lottery:uid", uid);
  }
}

export async function initDb() {
  ensureUid();
  if (isFirebaseConfigured()) {
    try {
      const [{ initializeApp }, authMod, dbMod] = await Promise.all([
        import("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"),
        import("https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js"),
        import("https://www.gstatic.com/firebasejs/11.0.2/firebase-database.js"),
      ]);
      const app = initializeApp(firebaseConfig);
      const cred = await authMod.signInAnonymously(authMod.getAuth(app));
      uid = cred.user.uid;
      fb = {
        db: dbMod.getDatabase(app),
        ref: dbMod.ref,
        get: dbMod.get,
        set: dbMod.set,
        update: dbMod.update,
        onValue: dbMod.onValue,
        serverTimestamp: dbMod.serverTimestamp,
      };
      mode = "firebase";
      return mode;
    } catch (err) {
      console.warn("Firebase 初始化失敗，改用 MQTT 同步：", err);
    }
  }
  try {
    await connectMqtt();
    mode = "mqtt";
  } catch (err) {
    console.warn("MQTT 連線失敗，改用單機模式：", err);
    mode = "local";
  }
  return mode;
}

async function connectMqtt() {
  const mqttMod = await import(
    "https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.esm.js"
  );
  const connect = mqttMod.default?.connect || mqttMod.connect;
  let lastErr = null;
  for (const url of MQTT_BROKER_URLS) {
    try {
      mqttClient = connect(url, {
        clientId: `fruit-lottery-${randomCode(12)}`,
        clean: true,
        connectTimeout: 6000,
        reconnectPeriod: 3000,
      });
      mqttClient.on("message", onMqttMessage);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("MQTT 連線逾時")), 7000);
        mqttClient.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        mqttClient.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      return;
    } catch (err) {
      lastErr = err;
      console.warn(`MQTT broker 連線失敗（${url}），嘗試下一個：`, err);
      try {
        mqttClient?.end(true);
      } catch {}
      mqttClient = null;
    }
  }
  throw lastErr || new Error("所有 MQTT broker 都連不上");
}

function cacheFor(room) {
  if (!roomCache.has(room)) {
    roomCache.set(room, { meta: null, entries: {}, winners: {} });
  }
  return roomCache.get(room);
}

function mySlotLocal(room) {
  return localStorage.getItem(`fruit-lottery:myslot:${room}`) || null;
}

function emit(room) {
  const state = cacheFor(room);
  const payload = {
    meta: state.meta,
    entries: state.entries,
    winners: state.winners,
    mySlot: state.mySlot || mySlotLocal(room),
  };
  roomListeners.get(room)?.forEach((cb) => cb(payload));
}

function onMqttMessage(topic, payloadBuf) {
  const parts = topic.split("/");
  // fruit-lottery/v1/rooms/{room}/...
  const room = parts[3];
  if (!room || !roomCache.has(room)) return;
  const state = cacheFor(room);
  let data = null;
  try {
    data = JSON.parse(payloadBuf.toString());
  } catch {
    return;
  }
  if (parts[4] === "meta") state.meta = data;
  else if (parts[4] === "entries" && parts[5]) state.entries[parts[5]] = data;
  else if (parts[4] === "winners" && parts[5]) state.winners[parts[5]] = data;
  else return;
  emit(room);
}

function mqttPublish(topic, data) {
  return new Promise((resolve, reject) => {
    mqttClient.publish(
      topic,
      JSON.stringify(data),
      { qos: 1, retain: true },
      (err) => (err ? reject(err) : resolve())
    );
  });
}

// ---------- 單機模式儲存 ----------
const localKey = (room) => `fruit-lottery:room:${room}`;
const secretKey = (room) => `fruit-lottery:secret:${room}`;

function readLocal(room) {
  try {
    return JSON.parse(localStorage.getItem(localKey(room))) || null;
  } catch {
    return null;
  }
}
function writeLocal(room, state) {
  localStorage.setItem(localKey(room), JSON.stringify(state));
  const cache = cacheFor(room);
  cache.meta = state.meta;
  cache.entries = state.entries || {};
  cache.winners = state.winners || {};
  emit(room);
}

// ---------- 對外介面 ----------
export async function createRoom(room, hostCode) {
  if (mode === "firebase") {
    await fb.update(fb.ref(fb.db), {
      [`secrets/${room}`]: hostCode,
      [`rooms/${room}/meta`]: { createdAt: fb.serverTimestamp() },
    });
    await fb.set(fb.ref(fb.db, `hosts/${room}/${uid}`), hostCode);
  } else if (mode === "mqtt") {
    const meta = { createdAt: Date.now(), hostHash: await sha256Hex(hostCode) };
    cacheFor(room).meta = meta;
    await mqttPublish(`${MQTT_TOPIC_PREFIX}/${room}/meta`, meta);
    emit(room);
  } else {
    writeLocal(room, { meta: { createdAt: Date.now() }, entries: {}, winners: {} });
    localStorage.setItem(secretKey(room), hostCode);
  }
  hostRooms.add(room);
}

// 訂閱房間狀態。回傳取消訂閱函式；await 完成時已等過初始同步
// （MQTT retained 訊息 / Firebase 首次讀取），可用來判斷房間是否已存在。
export async function subscribeRoom(room, callback) {
  if (!roomListeners.has(room)) roomListeners.set(room, new Set());
  roomListeners.get(room).add(callback);
  cacheFor(room);
  const unsubscribe = () => roomListeners.get(room)?.delete(callback);

  if (mode === "firebase") {
    // 規則只給 meta/entries/winners 子節點 .read、members 僅本人可讀，
    // 監聽 rooms/{room} 父節點會被 permission denied，必須分開監聽。
    const cache = cacheFor(room);
    const unsubs = [
      fb.onValue(fb.ref(fb.db, `rooms/${room}/meta`), (snap) => {
        cache.meta = snap.val() || null;
        emit(room);
      }),
      fb.onValue(fb.ref(fb.db, `rooms/${room}/entries`), (snap) => {
        cache.entries = snap.val() || {};
        emit(room);
      }),
      fb.onValue(fb.ref(fb.db, `rooms/${room}/winners`), (snap) => {
        cache.winners = snap.val() || {};
        emit(room);
      }),
      fb.onValue(fb.ref(fb.db, `rooms/${room}/members/${uid}`), (snap) => {
        cache.mySlot = snap.val() || null;
        emit(room);
      }),
    ];
    await new Promise((r) => setTimeout(r, 800));
    return () => {
      unsubscribe();
      unsubs.forEach((u) => u());
    };
  }

  if (mode === "mqtt") {
    await new Promise((resolve, reject) => {
      mqttClient.subscribe(`${MQTT_TOPIC_PREFIX}/${room}/#`, { qos: 1 }, (err) =>
        err ? reject(err) : resolve()
      );
    });
    // 等 retained 訊息送達：meta 到了再多等 300ms 收齊 entries/winners；
    // 一直沒 meta 則等滿 1.8 秒，視為新房間。
    const start = Date.now();
    while (Date.now() - start < 1800) {
      if (cacheFor(room).meta && Date.now() - start > 500) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    emit(room);
    return unsubscribe;
  }

  // 單機模式
  const state = readLocal(room);
  if (state) {
    const cache = cacheFor(room);
    cache.meta = state.meta;
    cache.entries = state.entries || {};
    cache.winners = state.winners || {};
  }
  emit(room);
  return unsubscribe;
}

export function getRoomState(room) {
  const state = cacheFor(room);
  return {
    meta: state.meta,
    entries: state.entries,
    winners: state.winners,
    mySlot: state.mySlot || mySlotLocal(room),
  };
}

// 參加：隨機挑空格寫入，撞號換一格重試。回傳 slot。
export async function joinRoom(room, wish) {
  const trimmed = wish.trim().slice(0, 100);
  if (!trimmed) throw new Error("請先輸入內容");
  const existing = getRoomState(room).mySlot;
  if (existing) return existing;

  for (const slot of shuffledSlots()) {
    if (cacheFor(room).entries[slot]) continue;
    try {
      if (mode === "firebase") {
        await fb.update(fb.ref(fb.db, `rooms/${room}`), {
          [`entries/${slot}`]: { wish: trimmed },
          [`members/${uid}`]: slot,
        });
        cacheFor(room).entries[slot] = { wish: trimmed };
        cacheFor(room).mySlot = slot;
      } else if (mode === "mqtt") {
        await mqttPublish(`${MQTT_TOPIC_PREFIX}/${room}/entries/${slot}`, {
          wish: trimmed,
        });
        cacheFor(room).entries[slot] = { wish: trimmed };
      } else {
        const state = readLocal(room);
        if (!state?.meta) throw new Error("房間不存在");
        if (state.entries?.[slot]) continue;
        state.entries = state.entries || {};
        state.entries[slot] = { wish: trimmed };
        writeLocal(room, state);
      }
      localStorage.setItem(`fruit-lottery:myslot:${room}`, slot);
      emit(room);
      return slot;
    } catch (err) {
      if (mode === "local") throw err;
      continue; // Firebase 撞號被規則擋下等情況，換一格重試
    }
  }
  throw new Error("名額已滿，或你已經參加過這個房間了");
}

// 主辦人解鎖。Firebase：寫入 hosts 由規則比對；MQTT：前端比對 meta 內的雜湊；
// 單機：比對本機保存的代號。MQTT/單機僅為娛樂用途的前端解鎖。
export async function unlockHost(room, hostCode) {
  const code = hostCode.trim().toUpperCase();
  if (mode === "firebase") {
    try {
      await fb.set(fb.ref(fb.db, `hosts/${room}/${uid}`), code);
    } catch {
      return false;
    }
  } else if (mode === "mqtt") {
    const meta = cacheFor(room).meta;
    if (!meta?.hostHash || (await sha256Hex(code)) !== meta.hostHash) return false;
  } else {
    if (localStorage.getItem(secretKey(room)) !== code) return false;
  }
  hostRooms.add(room);
  return true;
}

export async function drawWinner(room, slot) {
  if (mode === "firebase") {
    await fb.set(fb.ref(fb.db, `rooms/${room}/winners/${slot}`), fb.serverTimestamp());
  } else if (mode === "mqtt") {
    const ts = Date.now();
    await mqttPublish(`${MQTT_TOPIC_PREFIX}/${room}/winners/${slot}`, ts);
    cacheFor(room).winners[slot] = ts;
    emit(room);
  } else {
    const state = readLocal(room);
    if (!state?.entries?.[slot] || state.winners?.[slot]) {
      throw new Error("無法抽出這位參加者");
    }
    state.winners = state.winners || {};
    state.winners[slot] = Date.now();
    writeLocal(room, state);
  }
}
