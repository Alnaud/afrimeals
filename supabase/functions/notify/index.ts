// Afri Meals "notify" function: sends phone notifications to staff.
//
// - GET  -> returns the public key phones need to turn notifications on
//           (the keys are created and saved the first time).
// - POST -> called by the database when an order arrives or changes
//           (protected by a secret only the database knows).
//
// Deploy: Supabase -> Edge Functions -> Deploy a new function -> Via editor,
// name it "notify", paste this whole file, Deploy. Then open the function's
// settings and turn OFF "Verify JWT" (the database proves itself with its own secret).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// --- web push (standard Web Crypto, RFC 8291 + RFC 8292) ---
const enc = new TextEncoder();
function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(s: string): Uint8Array {
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

export async function makeVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const priv = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return { publicKey: b64u(pub), privateJwk: JSON.stringify(priv) };
}

async function vapidHeader(endpoint: string, publicKey: string, privateJwk: string, subject: string) {
  const aud = new URL(endpoint).origin;
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", JSON.parse(privateJwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

// Encrypts the message so only that phone can read it (aes128gcm).
export async function encryptPayload(p256dh: string, auth: string, text: string): Promise<Uint8Array> {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes,
    concat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

export async function sendPush(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, text: string,
  vapid: { publicKey: string; privateJwk: string; subject: string }, fetcher = fetch) {
  const body = await encryptPayload(sub.keys.p256dh, sub.keys.auth, text);
  return fetcher(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "3600",
      Urgency: "high",
      Authorization: await vapidHeader(sub.endpoint, vapid.publicKey, vapid.privateJwk, vapid.subject),
    },
    body,
  });
}
// --- end web push ---

async function getKeys() {
  const { data, error } = await db.from("app_private").select("*").eq("id", 1).single();
  if (error) throw error;
  if (data.vapid_public && data.vapid_private) return data;
  const k = await makeVapidKeys();
  // Only fill them in if still empty, so two first calls can't make different keys.
  await db.from("app_private").update({ vapid_public: k.publicKey, vapid_private: k.privateJwk })
    .eq("id", 1).is("vapid_public", null);
  const again = await db.from("app_private").select("*").eq("id", 1).single();
  if (again.error) throw again.error;
  return again.data;
}

function messageFor(o: Record<string, any>) {
  const where = o.order_type === "delivery" ? `Delivery for ${o.customer_name}`
    : o.order_type === "pickup" ? `Pickup for ${o.customer_name}` : `Table ${o.table_no}`;
  const items = (o.order_items || []).map((i: any) => `${i.qty}× ${i.name}`).join(", ");
  const money = `RWF ${Number(o.total || 0).toLocaleString("en-US")}`;
  if (o.status === "awaiting_payment") {
    return { roles: ["waiter"], title: "💳 Check MoMo payment", body: `${where} · ${money}. Confirm the payment so the kitchen can start.`, tag: `pay-${o.id}`, tab: "waiter" };
  }
  if (o.status === "new") {
    return { roles: ["kitchen"], title: `🍽️ New order · ${where}`, body: items || money, tag: `new-${o.id}`, tab: "kitchen" };
  }
  if (o.status === "ready") {
    const what = o.order_type === "delivery" ? "Ready to deliver" : o.order_type === "pickup" ? "Ready for pickup" : "Ready to serve";
    return { roles: ["waiter"], title: `✅ ${what} · ${where}`, body: items, tag: `ready-${o.id}`, tab: "waiter" };
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const keys = await getKeys();
    if (req.method === "GET") return json({ publicKey: keys.vapid_public });
    if (req.method !== "POST") return json({ error: "Not allowed" }, 405);
    if (req.headers.get("x-notify-secret") !== keys.notify_secret) return json({ error: "Not allowed" }, 401);

    const { order } = await req.json();
    const { data: o, error } = await db.from("orders").select("*, order_items(name, qty)").eq("id", order).single();
    if (error || !o) return json({ error: "Order not found" }, 404);
    const msg = messageFor(o);
    if (!msg) return json({ sent: 0 });

    // Everyone with that role gets it, and admins get everything.
    const { data: subs } = await db.from("push_subscriptions").select("endpoint, sub, staff!inner(role, active)")
      .eq("staff.active", true).in("staff.role", [...msg.roles, "admin"]);
    const vapid = { publicKey: keys.vapid_public, privateJwk: keys.vapid_private, subject: "https://afrimeals.netlify.app" };
    const text = JSON.stringify({ title: msg.title, body: msg.body, tag: msg.tag, url: `staff.html#${msg.tab}` });
    let sent = 0;
    await Promise.all((subs || []).map(async (s: any) => {
      try {
        const r = await sendPush(s.sub, text, vapid);
        if (r.status === 404 || r.status === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        else if (r.ok) sent++;
        else console.log("push refused", r.status, await r.text());
      } catch (e) { console.log("push failed", String(e)); }
    }));
    return json({ sent });
  } catch (e) {
    console.log("notify error", String(e));
    return json({ error: String(e) }, 500);
  }
});
