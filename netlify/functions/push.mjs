import { getStore } from "@netlify/blobs";
import webpush from "web-push";
import { createHash } from "node:crypto";

// same public values as in index.html
const API_KEY = "AIzaSyAFyh04Dtp6izAMSLyZAK2BovndPZ4fleY";
const PROJECT = "chat-b7068";

// only real browser push services, so nobody can make this server call other addresses
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

const reply = (data, status = 200) => Response.json(data, { status });
const hash = s => createHash("sha256").update(s).digest("hex");
const okEndpoint = url => {
  try { const u = new URL(url); return u.protocol === "https:" && PUSH_HOSTS.some(r => r.test(u.hostname)); }
  catch { return false; }
};

// the key pair is made once, on first use, and kept privately in Netlify Blobs
async function vapidKeys(store) {
  let keys = await store.get("vapid", { type: "json" });
  if (!keys) {
    await store.setJSON("vapid", webpush.generateVAPIDKeys(), { onlyIfNew: true });
    keys = await store.get("vapid", { type: "json" });
  }
  return keys;
}

async function userId(token) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token })
  });
  return res.ok ? (await res.json()).users?.[0]?.localId : null;
}

export default async req => {
  const store = getStore({ name: "push", consistency: "strong" });
  const keys = await vapidKeys(store);
  if (req.method === "GET") return reply({ publicKey: keys.publicKey });
  if (req.method !== "POST") return reply({ error: "method" }, 405);

  const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const uid = token && await userId(token);
  if (!uid) return reply({ error: "signed out" }, 401);
  const body = await req.json().catch(() => ({}));

  if (body.action === "subscribe") {
    const sub = body.sub;
    if (!sub || !okEndpoint(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return reply({ error: "bad subscription" }, 400);
    await store.setJSON("sub/" + hash(sub.endpoint), { uid, sub: { endpoint: sub.endpoint, keys: sub.keys } });
    return reply({ ok: true });
  }

  if (body.action === "unsubscribe") {
    const key = "sub/" + hash(String(body.endpoint));
    const saved = await store.get(key, { type: "json" });
    if (saved?.uid === uid) await store.delete(key);
    return reply({ ok: true });
  }

  if (body.action === "send") {
    const id = String(body.id || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return reply({ error: "bad id" }, 400);

    // read the real message from Firestore, so the text and name can't be made up
    const res = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/messages/${id}`,
      { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) return reply({ error: "no message" }, 404);
    const f = (await res.json()).fields || {};
    if (f.uid?.stringValue !== uid || Date.now() - Date.parse(f.createdAt?.timestampValue) > 120000) return reply({ error: "not allowed" }, 403);

    // each message is only pushed once
    const { modified } = await store.set("sent/" + id, "1", { onlyIfNew: true });
    if (!modified) return reply({ ok: true, sent: 0 });

    const text = f.text?.stringValue || "";
    const payload = JSON.stringify({
      title: f.name?.stringValue || "New message",
      body: text.length <= 60 ? text : text.slice(0, 57).trimEnd() + "…",
      tag: "chat-" + uid
    });
    webpush.setVapidDetails(process.env.URL || "https://example.com", keys.publicKey, keys.privateKey);

    const { blobs } = await store.list({ prefix: "sub/" });
    let sent = 0;
    await Promise.all(blobs.map(async ({ key }) => {
      const saved = await store.get(key, { type: "json" });
      if (!saved || saved.uid === uid) return;
      try { await webpush.sendNotification(saved.sub, payload, { TTL: 3600, urgency: "high", timeout: 5000 }); sent++; }
      catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) await store.delete(key);   // that browser is gone
        else console.error("push failed", err.statusCode, err.body || err.message);
      }
    }));
    return reply({ ok: true, sent });
  }

  return reply({ error: "unknown action" }, 400);
};

export const config = { path: "/api/push" };
