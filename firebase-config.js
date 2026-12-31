// Firebase 設定（專案 fruit-lottery，2026-12-31 建立）
//
// 注意：firebaseConfig 的 apiKey 本來就可以公開（前端設定），保護靠 database.rules.json 的規則；
// 但 service account 私鑰絕對不要放進這個檔案、也不要上傳到 GitHub。

export const firebaseConfig = {
  apiKey: "AIzaSyAVJUNPh8HtpeMRs0tyDZYWvtbzKAoB3TI",
  authDomain: "fruit-lottery.firebaseapp.com",
  databaseURL: "https://fruit-lottery-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "fruit-lottery",
  storageBucket: "fruit-lottery.firebasestorage.app",
  messagingSenderId: "491388331921",
  appId: "1:491388331921:web:dd191d2ec8962444895c30",
};

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey && firebaseConfig.databaseURL && firebaseConfig.projectId
  );
}
