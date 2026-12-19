import type { Conversation, Settings } from "./types";

const DB_NAME = "helper";
const STORE = "conversations";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" }).createIndex("updatedAt", "updatedAt");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
const db = () => (dbPromise ??= openDb());

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(d.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function listConversations(): Promise<Conversation[]> {
  const all = await tx<Conversation[]>("readonly", (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getConversation = (id: string) =>
  tx<Conversation | undefined>("readonly", (s) => s.get(id));

export const saveConversation = (c: Conversation) => tx("readwrite", (s) => s.put(c));

export const deleteConversation = (id: string) => tx("readwrite", (s) => s.delete(id));

// ---- 설정 (localStorage) ----

const SETTINGS_KEY = "helper.settings";

export const defaultSettings: Settings = {
  apiKey: "",
  model: "claude-opus-5-5",
  effort: "auto",
  webSearch: true,
  mode: "general",
  ollamaUrl: "http://localhost:11434",
  numCtx: 16384,
};

export function loadSettings(): Settings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return { ...defaultSettings };
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
