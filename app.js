import {
  initDb,
  getMode,
  isHost,
  randomCode,
  createRoom,
  subscribeRoom,
  getRoomState,
  joinRoom,
  unlockHost,
  drawWinner,
} from "./db.js";

// 60 格水果代號 f0–f59
const FRUITS = [
  ["草莓", "🍓"], ["藍莓", "🫐"], ["櫻桃", "🍒"], ["葡萄", "🍇"], ["蘋果", "🍎"],
  ["香蕉", "🍌"], ["橘子", "🍊"], ["檸檬", "🍋"], ["芒果", "🥭"], ["鳳梨", "🍍"],
  ["西瓜", "🍉"], ["哈密瓜", "🍈"], ["水蜜桃", "🍑"], ["梨子", "🍐"], ["奇異果", "🥝"],
  ["火龍果", "🐉"], ["百香果", "🟣"], ["荔枝", "🔴"], ["龍眼", "🟤"], ["柿子", "🟠"],
  ["柚子", "🍈"], ["柳橙", "🍊"], ["葡萄柚", "🍊"], ["覆盆莓", "🍓"], ["黑莓", "🫐"],
  ["蔓越莓", "🔴"], ["桑葚", "🟣"], ["楊桃", "⭐"], ["芭樂", "🍐"], ["蓮霧", "🔔"],
  ["釋迦", "🟢"], ["木瓜", "🟠"], ["酪梨", "🥑"], ["椰子", "🥥"], ["榴槤", "🦔"],
  ["山竹", "🟣"], ["紅毛丹", "🔴"], ["枇杷", "🟡"], ["梅子", "🟢"], ["李子", "🟣"],
  ["杏桃", "🍑"], ["油桃", "🍑"], ["無花果", "🟣"], ["石榴", "🔴"], ["棗子", "🟢"],
  ["橄欖", "🫒"], ["金桔", "🟠"], ["蜜柑", "🍊"], ["血橙", "🍊"], ["佛手柑", "🍋"],
  ["嘉寶果", "⚫"], ["波羅蜜", "🟡"], ["蛇皮果", "🟤"], ["人心果", "🟤"], ["蛋黃果", "🟡"],
  ["黃皮", "🟡"], ["酸角", "🟤"], ["羅望子", "🟤"], ["麵包果", "🟢"], ["青蘋果", "🍏"],
];

const $ = (id) => document.getElementById(id);
const els = {
  modeLabel: $("modeLabel"), roomCode: $("roomCode"),
  copyJoinUrl: $("copyJoinUrl"), newRoom: $("newRoom"),
  hostCodeBox: $("hostCodeBox"), hostCodeText: $("hostCodeText"), copyHostCode: $("copyHostCode"),
  joinForm: $("joinForm"), wishInput: $("wishInput"), joinBtn: $("joinBtn"), mySlot: $("mySlot"),
  drawStatus: $("drawStatus"), drawResult: $("drawResult"),
  remainingCount: $("remainingCount"), drawBtn: $("drawBtn"),
  showUnlock: $("showUnlock"), unlockForm: $("unlockForm"), hostCodeInput: $("hostCodeInput"),
  memberCount: $("memberCount"), memberList: $("memberList"), memberEmpty: $("memberEmpty"),
  winnerCount: $("winnerCount"), winnerList: $("winnerList"), winnerEmpty: $("winnerEmpty"),
  copyWinners: $("copyWinners"), themeToggle: $("themeToggle"), toast: $("toast"),
};

let room = null;
let latest = { meta: null, entries: {}, winners: {}, mySlot: null };
let toastTimer = null;

function fruitName(slot) {
  const idx = Number(slot.slice(1));
  const [name, emoji] = FRUITS[idx] || ["水果", "🍓"];
  return `${emoji} ${name}`;
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2600);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    toast("複製失敗，請手動複製：" + text);
  }
}

function joinUrl() {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("room", room);
  url.searchParams.set("openExternalBrowser", "1"); // LINE 內建瀏覽器改用外部瀏覽器開啟
  return url.toString();
}

function slotIndex(slot) {
  return Number(slot.slice(1));
}

function render(state) {
  latest = state;
  const entrySlots = Object.keys(state.entries).sort((a, b) => slotIndex(a) - slotIndex(b));
  const winnerSlots = Object.keys(state.winners).sort(
    (a, b) => state.winners[a] - state.winners[b]
  );
  const remaining = entrySlots.filter((s) => !state.winners[s]);

  els.memberCount.textContent = `${entrySlots.length} 人`;
  els.memberEmpty.hidden = entrySlots.length > 0;
  els.memberList.replaceChildren(
    ...entrySlots.map((slot) => {
      const li = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = fruitName(slot) + (slot === state.mySlot ? "（你）" : "");
      const wish = document.createElement("span");
      wish.className = "wish";
      wish.textContent = state.entries[slot]?.wish || "";
      li.append(title, wish);
      return li;
    })
  );

  els.winnerCount.textContent = `${winnerSlots.length} 筆`;
  els.winnerEmpty.hidden = winnerSlots.length > 0;
  els.winnerList.replaceChildren(
    ...winnerSlots.map((slot, i) => {
      const li = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = `第 ${i + 1} 位：${fruitName(slot)}`;
      const wish = document.createElement("span");
      wish.className = "wish";
      wish.textContent = state.entries[slot]?.wish || "";
      li.append(title, wish);
      return li;
    })
  );

  els.remainingCount.textContent = remaining.length;
  if (winnerSlots.length > 0) {
    const last = winnerSlots[winnerSlots.length - 1];
    els.drawStatus.textContent = `已抽出 ${winnerSlots.length} 位`;
    els.drawResult.textContent = `🎉 ${fruitName(last)}`;
  } else {
    els.drawStatus.textContent = "目前尚未開獎";
    els.drawResult.textContent = "🎁 ???";
  }

  if (state.mySlot) {
    els.mySlot.hidden = false;
    els.mySlot.textContent = `你的水果代號是 ${fruitName(state.mySlot)}`;
    els.joinBtn.disabled = true;
    els.joinBtn.textContent = "已參加";
    els.wishInput.disabled = true;
  }

  const host = isHost(room);
  els.drawBtn.disabled = !(host && remaining.length > 0);
  els.drawBtn.textContent = host
    ? remaining.length > 0
      ? "🎲 開始抽獎"
      : "已無可抽參加者"
    : "🔒 等待主辦人開始抽獎...";
  els.showUnlock.hidden = host;
  if (host) els.unlockForm.hidden = true;
}

function setupTheme() {
  const saved = localStorage.getItem("fruit-lottery:theme");
  const prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = saved || (prefersDark ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  els.themeToggle.textContent = theme === "dark" ? "☀️" : "🌙";
  els.themeToggle.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("fruit-lottery:theme", next);
    els.themeToggle.textContent = next === "dark" ? "☀️" : "🌙";
  });
}

async function main() {
  setupTheme();
  const mode = await initDb();
  els.modeLabel.textContent =
    mode === "firebase"
      ? "多人即時同步"
      : mode === "mqtt"
        ? "多人即時同步"
        : "單機模式";

  const params = new URLSearchParams(location.search);
  const roomParam = (params.get("room") || "").toUpperCase();
  const isNewRoom = !/^[A-Z2-9]{8}$/.test(roomParam);
  room = isNewRoom ? randomCode(8) : roomParam;
  els.roomCode.textContent = room;
  if (isNewRoom) {
    const url = new URL(location.href);
    url.searchParams.set("room", room);
    history.replaceState(null, "", url);
  }

  await subscribeRoom(room, render);

  // 新房間，或用連結進來但房間還不存在（第一位進來的人成為主辦人）
  if (isNewRoom || !getRoomState(room).meta) {
    const hostCode = randomCode(12);
    try {
      await createRoom(room, hostCode);
      els.hostCodeText.textContent = hostCode;
      els.hostCodeBox.hidden = false;
      toast("房間已建立，你是主辦人");
    } catch (err) {
      console.warn("建立房間失敗：", err);
      toast("建立房間失敗，請重新整理再試");
    }
  }
  render(getRoomState(room));

  els.copyJoinUrl.addEventListener("click", () =>
    copyText(joinUrl(), "加入網址已複製，貼到 LINE 分享吧")
  );
  els.copyHostCode.addEventListener("click", () =>
    copyText(els.hostCodeText.textContent, "主辦人代號已複製")
  );
  els.newRoom.addEventListener("click", () => {
    const url = new URL(location.href);
    url.search = "";
    location.href = url.toString();
  });

  els.joinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.joinBtn.disabled = true;
    try {
      const slot = await joinRoom(room, els.wishInput.value);
      toast(`參加成功！你的代號是 ${fruitName(slot)}`);
      render(getRoomState(room));
    } catch (err) {
      toast(err.message || "參加失敗，請再試一次");
      els.joinBtn.disabled = false;
    }
  });

  els.showUnlock.addEventListener("click", () => {
    els.unlockForm.hidden = !els.unlockForm.hidden;
    els.hostCodeInput.focus();
  });
  els.unlockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ok = await unlockHost(room, els.hostCodeInput.value);
    toast(ok ? "主辦人解鎖成功，可以開始抽獎" : "主辦人代號不正確");
    render(getRoomState(room));
  });

  els.drawBtn.addEventListener("click", async () => {
    const remaining = Object.keys(latest.entries).filter((s) => !latest.winners[s]);
    if (!remaining.length) return;
    els.drawBtn.disabled = true;
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    const slot = remaining[bytes[0] % remaining.length];
    try {
      await drawWinner(room, slot);
      toast(`抽中 ${fruitName(slot)}！`);
    } catch (err) {
      toast(err.message || "抽獎失敗，請再試一次");
    }
    render(getRoomState(room));
  });

  els.copyWinners.addEventListener("click", () => {
    const winnerSlots = Object.keys(latest.winners).sort(
      (a, b) => latest.winners[a] - latest.winners[b]
    );
    if (!winnerSlots.length) {
      toast("目前還沒有中獎紀錄");
      return;
    }
    const text = winnerSlots
      .map(
        (slot, i) =>
          `第 ${i + 1} 位：${fruitName(slot)}｜${latest.entries[slot]?.wish || ""}`
      )
      .join("\n");
    copyText(`🏆 匿名抽籤中獎紀錄（房間 ${room}）\n${text}`, "中獎紀錄已複製");
  });
}

main().catch((err) => {
  console.error(err);
  toast("載入失敗，請重新整理");
});
