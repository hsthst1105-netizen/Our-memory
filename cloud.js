// Our Memory — shared space backed by Firebase (Auth + Firestore + Storage).
// Loaded on demand by app.js. Nothing here runs unless firebase-config.js is filled in.
import { firebaseConfig } from "./firebase-config.js";

const SDK = "https://www.gstatic.com/firebasejs/13.4.0/";
export const enabled = !!(firebaseConfig && firebaseConfig.apiKey);

let A, F, S, auth, db, st;
let user = null;
let spaceId = null;

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(10));
  return [...r].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}
export const prettyCode = (c) => (c ? c.slice(0, 5) + "-" + c.slice(5) : "");
const cleanCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export async function init(onChange) {
  [A, F, S] = await Promise.all([
    import(SDK + "firebase-auth.js"),
    import(SDK + "firebase-firestore.js"),
    import(SDK + "firebase-storage.js"),
  ]);
  const { initializeApp } = await import(SDK + "firebase-app.js");
  const app = initializeApp(firebaseConfig);
  auth = A.getAuth(app);
  try {
    db = F.initializeFirestore(app, {
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
      experimentalAutoDetectLongPolling: true,
    });
  } catch {
    db = F.getFirestore(app);
  }
  st = S.getStorage(app);
  const emu = window.OM_EMULATOR; // only set by local tests
  if (emu) {
    A.connectAuthEmulator(auth, `http://${emu.host}:${emu.auth}`, { disableWarnings: true });
    F.connectFirestoreEmulator(db, emu.host, emu.firestore);
    S.connectStorageEmulator(st, emu.host, emu.storage);
  }
  A.onAuthStateChanged(auth, async (u) => {
    user = u;
    spaceId = null;
    if (u) {
      const key = "om_space_" + u.uid;
      let known = null;
      try { known = localStorage.getItem(key); } catch {}
      const shown = known;
      if (shown) { spaceId = shown; onChange({ user: u, spaceId }); }
      for (let i = 0; i < 3; i++) {
        try {
          const snap = await F.getDoc(F.doc(db, "users", u.uid));
          if (user !== u) return; // signed out or switched meanwhile
          if (shown && spaceId !== shown) return; // joined or left a space meanwhile
          spaceId = snap.exists() ? snap.data().spaceId || null : null;
          known = undefined;
          break;
        } catch (e) {
          console.warn("could not read profile", e);
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (user !== u || (shown && known !== undefined)) return; // offline: keep the space we knew
      try { if (spaceId) localStorage.setItem(key, spaceId); else if (known === undefined) localStorage.removeItem(key); } catch {}
      if (shown && spaceId === shown) return; // already open
    }
    onChange({ user: u, spaceId });
  });
}

export const currentUser = () => user;
export const currentSpace = () => spaceId;

// ---------- account ----------
export const signIn = (email, pw) => A.signInWithEmailAndPassword(auth, email.trim(), pw);
export const signUp = (email, pw) => A.createUserWithEmailAndPassword(auth, email.trim(), pw);
export const resetPassword = (email) => A.sendPasswordResetEmail(auth, email.trim());
export const signOut = () => A.signOut(auth);

export function authMessage(e) {
  const c = (e && e.code) || "";
  if (/invalid-credential|wrong-password|user-not-found/.test(c)) return "Wrong email or password";
  if (/email-already-in-use/.test(c)) return "That email already has an account. Try Sign in";
  if (/weak-password/.test(c)) return "Password needs at least 6 characters";
  if (/invalid-email/.test(c)) return "Please check the email address";
  if (/too-many-requests/.test(c)) return "Too many tries. Wait a minute and try again";
  if (/network/.test(c)) return "No internet connection";
  if (/permission-denied/.test(c)) return "Not allowed. Is the code right, and is the space still open?";
  if (/not-found/.test(c)) return "No space with that code";
  return (e && e.message) || "Something went wrong";
}

// ---------- space ----------
export async function createSpace(settings) {
  const code = newCode();
  await F.setDoc(F.doc(db, "spaces", code), {
    members: [user.uid],
    settings: plainSettings(settings),
    createdAt: F.serverTimestamp(),
  });
  await F.setDoc(F.doc(db, "users", user.uid), { spaceId: code });
  spaceId = code;
  return code;
}

export async function joinSpace(input) {
  const code = cleanCode(input);
  if (code.length !== 10) throw Object.assign(new Error("A code has 10 letters"), { code: "bad-code" });
  await F.updateDoc(F.doc(db, "spaces", code), { members: F.arrayUnion(user.uid) });
  await F.setDoc(F.doc(db, "users", user.uid), { spaceId: code });
  spaceId = code;
  return code;
}

export async function leaveSpace() {
  // Only forgets the space on this account; nothing shared is deleted.
  try { localStorage.removeItem("om_space_" + user.uid); } catch {}
  await F.setDoc(F.doc(db, "users", user.uid), { spaceId: null });
  spaceId = null;
}

const plainSettings = (s) => ({
  studioName: { ...s.studioName },
  personName: { ...s.personName },
  avatar: { ...s.avatar },
  avatarRot: { ...(s.avatarRot || {}) },
  startDate: s.startDate || "",
  theme: s.theme || "pink",
});

export const saveSettings = (s) =>
  F.setDoc(F.doc(db, "spaces", spaceId), { settings: plainSettings(s) }, { merge: true });

// ---------- live data ----------
export function watch({ onItems, onSpace, onError }) {
  const u1 = F.onSnapshot(
    F.doc(db, "spaces", spaceId),
    (snap) => onSpace(snap.exists() ? snap.data() : null),
    onError
  );
  const u2 = F.onSnapshot(
    F.collection(db, "spaces", spaceId, "items"),
    { includeMetadataChanges: true },
    // _pending: shown on this phone but not saved on the server yet
    (snap) => onItems(snap.docs.map((d) => ({ ...d.data(), id: d.id, _pending: d.metadata.hasPendingWrites })), snap.metadata.fromCache),
    onError
  );
  return () => { u1(); u2(); };
}

const META = ["studio", "type", "mime", "size", "createdAt", "caption", "frame", "filter", "stickers", "fav", "path", "url", "by", "thumbUrl", "thumbPath", "thumbV", "rot", "kind", "person", "keepFile", "hash", "look"];
function metaOf(it) {
  const m = {};
  for (const k of META) if (it[k] !== undefined) m[k] = it[k];
  m.stickers = (it.stickers || []).map((s) => ({ e: s.e, x: s.x, y: s.y, s: s.s, r: s.r || 0 }));
  return m;
}

export function itemExists(id) {
  return F.getDoc(F.doc(db, "spaces", spaceId, "items", id)).then((d) => d.exists());
}

// Small preview picture shown in the grid (the original is only loaded when opened).
export async function uploadThumb(id, thumb) {
  // new name each time so phones never keep showing an old cached preview
  const thumbPath = `spaces/${spaceId}/media/${id}_t${Date.now().toString(36)}`;
  const r = S.ref(st, thumbPath);
  await S.uploadBytes(r, thumb, { contentType: "image/jpeg", cacheControl: "public,max-age=31536000" });
  return { thumbPath, thumbUrl: await S.getDownloadURL(r), thumbV: 2 };
}

// Add a preview to a memory that was uploaded before previews existed.
export const setThumb = (id, t) =>
  F.updateDoc(F.doc(db, "spaces", spaceId, "items", id), { thumbUrl: t.thumbUrl, thumbPath: t.thumbPath, thumbV: t.thumbV || 1 });

// Upload the media file, then publish the item so it appears for both of us.
// thumb may be a promise: the file starts uploading while the preview is still being made.
export async function upload(it, blob, onProgress, thumb) {
  const preview = Promise.resolve(thumb)
    .then((b) => (b ? uploadThumb(it.id, b) : null))
    .catch((e) => { console.warn("thumb upload failed", e); return null; });
  const file = await uploadFile(it, blob, onProgress);
  // don't hold the memory back for a slow preview: it can be added later
  const small = await Promise.race([preview, new Promise((r) => setTimeout(() => r(null), 8000))]);
  const done = { ...it, ...(small || {}), ...file, mime: blob.type || it.mime, size: blob.size, by: user.uid };
  await F.setDoc(F.doc(db, "spaces", spaceId, "items", it.id), { ...metaOf(done), updatedAt: F.serverTimestamp() });
  return done;
}

const ONE_SHOT = 6 * 1024 * 1024;
async function uploadFile(it, blob, onProgress) {
  const path = `spaces/${spaceId}/media/${it.id}`;
  const r = S.ref(st, path);
  const meta = { contentType: blob.type || it.mime, cacheControl: "public,max-age=31536000" };
  if (blob.size <= ONE_SHOT) {
    // photos: one request instead of many small pieces, each waiting for the far-away server
    if (onProgress) onProgress(0.4);
    await S.uploadBytes(r, blob, meta);
    if (onProgress) onProgress(1);
  } else {
    await new Promise((resolve, reject) => {
      S.uploadBytesResumable(r, blob, meta).on(
        "state_changed",
        (s) => onProgress && onProgress(s.bytesTransferred / (s.totalBytes || 1)),
        reject,
        resolve
      );
    });
  }
  return { path, url: await S.getDownloadURL(r) };
}

export const saveItem = (it) =>
  F.setDoc(F.doc(db, "spaces", spaceId, "items", it.id), { ...metaOf(it), updatedAt: F.serverTimestamp() }, { merge: true });

export async function deleteItem(it) {
  await F.deleteDoc(F.doc(db, "spaces", spaceId, "items", it.id));
  if (it.path) await S.deleteObject(S.ref(st, it.path)).catch(() => {});
  if (it.thumbPath) await S.deleteObject(S.ref(st, it.thumbPath)).catch(() => {});
}

// Fetch the original file through the SDK (used for "Save" on photos from the other phone).
export const fetchBlob = (it) => S.getBlob(S.ref(st, it.path));

// A message or reaction sent to a story.
export const addReply = (id, text) =>
  F.updateDoc(F.doc(db, "spaces", spaceId, "items", id), { replies: F.arrayUnion({ from: user.uid, text, at: Date.now() }) });

// Keep a story's file when the story expires (it was saved to a studio).
export const keepFile = (id) => F.updateDoc(F.doc(db, "spaces", spaceId, "items", id), { keepFile: true });

// ----- chat -----
export function watchMessages(cb, onError) {
  const q = F.query(F.collection(db, "spaces", spaceId, "messages"), F.orderBy("at"), F.limitToLast(300));
  return F.onSnapshot(q, { includeMetadataChanges: true },
    (s) => cb(s.docs.map((d) => ({ ...d.data(), id: d.id, _pending: d.metadata.hasPendingWrites }))), onError);
}
export const sendMessage = (m) =>
  F.addDoc(F.collection(db, "spaces", spaceId, "messages"), { ...m, by: user.uid, at: Date.now() });
export const deleteMessage = (id) => F.deleteDoc(F.doc(db, "spaces", spaceId, "messages", id));
// when I last read the chat (lets my partner see "Seen")
export const markRead = (ts) => F.setDoc(F.doc(db, "spaces", spaceId), { reads: { [user.uid]: ts } }, { merge: true });

// ----- notifications -----
export function watchActivity(cb, onError) {
  const q = F.query(F.collection(db, "spaces", spaceId, "activity"), F.orderBy("at", "desc"), F.limit(60));
  return F.onSnapshot(q, (s) => cb(s.docs.map((d) => ({ ...d.data(), id: d.id }))), onError);
}
export const logActivity = (a) =>
  F.addDoc(F.collection(db, "spaces", spaceId, "activity"), { ...a, by: user.uid, at: Date.now() });
export const deleteActivity = (id) => F.deleteDoc(F.doc(db, "spaces", spaceId, "activity", id));

// Remember that I watched a story (lets the poster see "Seen").
export const markSeen = (id) =>
  F.updateDoc(F.doc(db, "spaces", spaceId, "items", id), { seenBy: F.arrayUnion(user.uid) });

// Remove one stored file (e.g. an old preview that was replaced).
export const removeFile = (path) => S.deleteObject(S.ref(st, path));
