// Staff screens: PIN login, kitchen board, waiter board, admin.
(function () {
  const { sb, t, pick, rwf, esc, safeImg, timeAgo, toast, rpc, store, resizeImage, langToggle } = window.AM;
  const app = document.getElementById("app");
  const who = document.getElementById("who");
  const logoutBtn = document.getElementById("logout");

  let session = null;
  try { session = JSON.parse(store.get("am-staff") || "null"); } catch { session = null; }
  let tab = null;
  let pin = "";
  let timer = null;
  let lastIds = new Set();
  let sound = store.get("am-sound") !== "off";

  langToggle(document.getElementById("langs"));
  window.addEventListener("am-lang", () => render());

  // ---------- helpers ----------
  async function call(name, args = {}) {
    try {
      return await rpc(name, { p_token: session.token, ...args });
    } catch (e) {
      if (/log in again/i.test(e.message)) { logout(true); }
      throw e;
    }
  }
  const dishName = (i) => (window.AM.getLang() === "rw" && i.name_rw) || i.name;
  function fail(e) { toast(e?.message || t("common.error"), true); }

  function beep() {
    if (!sound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach((d) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.25, ctx.currentTime + d);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + d + 0.2);
        o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.22);
      });
    } catch { /* no audio */ }
  }

  function tabsFor(role) {
    if (role === "kitchen") return ["kitchen"];
    if (role === "waiter") return ["waiter"];
    return ["today", "kitchen", "waiter", "delivery", "menu", "offers", "tables", "staff", "feedback", "settings"];
  }
  const TAB_LABEL = {
    today: "a.today", kitchen: "s.kitchen", waiter: "s.waiter", delivery: "a.delivery", menu: "a.menu", offers: "a.offers",
    tables: "a.tables", staff: "a.staff", feedback: "a.feedback", settings: "a.settings",
  };
  // A notification tap opens staff.html#kitchen or #waiter.
  const fromHash = () => { const h = location.hash.slice(1); if (h) tab = h; };
  fromHash();
  window.addEventListener("hashchange", () => { fromHash(); if (session) render(); });

  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const whereLabel = (o) => (o.order_type === "delivery" ? `🛵 ${t("common.delivery")}`
    : o.order_type === "pickup" ? `🛍️ ${t("common.pickup")}` : t("common.table", { n: o.table_no }));
  const statusLabel = (o) => (o.order_type === "pickup" && o.status === "served" ? t("w.pickedUp").replace("✓ ", "")
    : o.order_type === "delivery" && o.status === "served" ? t("w.delivered").replace("✓ ", "") : t(`a.status.${o.status}`));
  const waLink = (phone, text) => `https://wa.me/${encodeURIComponent(phone)}${text ? `?text=${encodeURIComponent(text)}` : ""}`;

  // ---------- phone notifications ----------
  const NOTIFY_URL = `${window.AFRIMEALS_CONFIG.SUPABASE_URL}/functions/v1/notify`;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  let swReg = null;
  let installPrompt = null;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then((r) => { swReg = r; renderNotif(); }).catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; renderNotif(); });

  function b64ToBytes(s) {
    const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
    return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
  }
  async function currentSub() {
    if (!swReg || !swReg.pushManager) return null;
    try { return await swReg.pushManager.getSubscription(); } catch { return null; }
  }
  async function notifState() {
    if (isIOS && !standalone) return "ios";
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
    if (Notification.permission === "denied") return "denied";
    return (await currentSub()) ? "on" : "off";
  }
  async function turnOnNotif() {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { renderNotif(); return toast(t("n.denied"), true); }
    const reg = swReg || await navigator.serviceWorker.ready;
    let key;
    try {
      const r = await fetch(NOTIFY_URL, { headers: { apikey: window.AFRIMEALS_CONFIG.SUPABASE_ANON_KEY } });
      key = (await r.json()).publicKey;
    } catch { key = null; }
    if (!key) return toast(t("n.notReady"), true);
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await call("save_push_subscription", { p_sub: sub.toJSON() });
    reg.showNotification("Afri Meals", { body: t("n.test"), icon: "images/icon-192.png", tag: "am-test" });
    toast(t("n.saved"));
    renderNotif();
  }
  async function turnOffNotif() {
    const sub = await currentSub();
    if (sub) {
      try { await call("remove_push_subscription", { p_endpoint: sub.endpoint }); } catch { /* ignore */ }
      await sub.unsubscribe().catch(() => {});
    }
    renderNotif();
  }
  // Keep this phone's notifications linked to whoever is logged in on it.
  async function resyncNotif() {
    const sub = await currentSub();
    if (sub && session) call("save_push_subscription", { p_sub: sub.toJSON() }).catch(() => {});
  }
  async function renderNotif() {
    const box = document.getElementById("notif");
    if (!box || !session) return;
    const st = await notifState();
    const install = installPrompt && !standalone ? `<button class="btn ghost sm" data-act="install">${esc(t("n.install"))}</button>` : "";
    if (st === "on") {
      box.innerHTML = `<div class="notif small"><span class="muted">${esc(t("n.isOn"))}</span><span class="row">${install}<button class="btn ghost sm" data-act="notif-off">${esc(t("n.off"))}</button></span></div>`;
      return;
    }
    const msg = st === "ios" ? t("n.ios") : st === "denied" ? t("n.denied") : st === "unsupported" ? t("n.unsupported") : t("n.help");
    box.innerHTML = `<div class="card notif"><div class="grow"><strong>${esc(t("n.title"))}</strong><p class="small muted">${esc(msg)}</p></div>
      <span class="row">${install}${st === "off" ? `<button class="btn green" data-act="notif-on">${esc(t("n.on"))}</button>` : ""}</span></div>`;
  }

  // ---------- login ----------
  function loginHTML() {
    return `<div class="card stack center" style="max-width:380px;margin:40px auto">
      <h2>${esc(t("s.title"))}</h2>
      <p class="muted">${esc(t("s.enterPin"))}</p>
      <div class="pin" aria-live="polite">${"●".repeat(pin.length)}${"○".repeat(6 - pin.length)}</div>
      <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, "⌫", 0, "✓"].map((k) =>
        `<button type="button" data-key="${k}" aria-label="${k}">${k}</button>`).join("")}</div>
      <input id="pin-input" inputmode="numeric" autocomplete="off" maxlength="6" class="pin" style="font-size:18px;letter-spacing:.3em" aria-label="PIN" value="${esc(pin)}" />
    </div>`;
  }

  async function login() {
    if (pin.length !== 6) return;
    try {
      session = await rpc("staff_login", { p_pin: pin });
      store.set("am-staff", JSON.stringify(session));
      pin = ""; if (!tabsFor(session.role).includes(tab)) tab = tabsFor(session.role)[0];
      render();
      resyncNotif();
    } catch (e) { pin = ""; render(); fail(e); }
  }

  async function logout(silent) {
    clearTimeout(timer);
    if (session && !silent) {
      // Logging out on purpose also stops this phone's notifications.
      const sub = await currentSub();
      if (sub) { try { await call("remove_push_subscription", { p_endpoint: sub.endpoint }); } catch { /* ignore */ } await sub.unsubscribe().catch(() => {}); }
      try { await rpc("staff_logout", { p_token: session.token }); } catch { /* ignore */ }
    }
    session = null; store.del("am-staff"); tab = null; render();
  }
  logoutBtn.addEventListener("click", () => logout(false));

  // ---------- boards ----------
  function customerHTML(o, waText) {
    if (!o.order_type || o.order_type === "table") return "";
    const map = o.lat != null && o.lng != null ? `https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}` : "";
    return `<div class="cust"><strong>${esc(o.customer_name)}</strong> · <a href="tel:+${esc(o.customer_phone)}">+${esc(o.customer_phone)}</a>
      ${o.order_type === "delivery" ? `<br><span class="small">${esc(o.zone_name)} · ${esc(o.address)}</span>` : ""}
      <div class="row" style="margin-top:6px">
        <a class="btn ghost sm" href="tel:+${esc(o.customer_phone)}">${esc(t("w.call"))}</a>
        <a class="btn ghost sm" target="_blank" rel="noopener" href="${esc(waLink(o.customer_phone, waText))}">${esc(t("w.whatsapp"))}</a>
        ${map ? `<a class="btn ghost sm" target="_blank" rel="noopener" href="${esc(map)}">${esc(t("w.map"))}</a>` : ""}
      </div></div>`;
  }

  function ticketHTML(o, actions, waText = "") {
    const cooking = ["new", "preparing"].includes(o.status);
    const late = cooking && o.ready_by && new Date(o.ready_by) < new Date();
    return `<article class="card ticket ${o.status} ${late ? "late" : ""}">
      <div class="row between">
        <span class="tno">${esc(whereLabel(o))}</span>
        <span class="badge ${o.status}">${esc(statusLabel(o))}</span>
      </div>
      <p class="small muted" style="margin:4px 0 0">${esc(timeAgo(o.created_at))} · ${o.payment_method === "momo" ? "MoMo" : "💵"} · ${rwf(o.total)} ${o.paid ? `· <span class="badge ok">${esc(t("a.isPaid"))}</span>` : ""}</p>
      ${cooking && o.ready_by ? `<span class="eta">⏱️ ${esc(t("k.readyBy", { time: clock(o.ready_by) }))}${late ? ` · ${esc(t("k.late"))}` : ""}</span>` : ""}
      ${customerHTML(o, waText)}
      <ul>${o.items.map((i) => `<li><b>${i.qty}×</b>${esc(dishName(i))}</li>`).join("")}</ul>
      ${o.note ? `<p class="note">📝 ${esc(o.note)}</p>` : ""}
      <div class="row">${actions}</div>
    </article>`;
  }

  function waiterHTML(list) {
    const pay = list.filter((o) => o.status === "awaiting_payment");
    const ready = list.filter((o) => o.status === "ready");
    const out = list.filter((o) => o.status === "out");
    const unpaid = list.filter((o) => o.status === "served");
    const h = (k, first) => `<h2 style="grid-column:1/-1${first ? "" : ";margin-top:12px"}">${esc(t(k))}</h2>`;
    const readyBtn = (o) => o.order_type === "delivery"
      ? `<button class="btn green" data-status="out" data-id="${o.id}">${esc(t("w.out"))}</button>`
      : `<button class="btn green" data-status="served" data-id="${o.id}">${esc(o.order_type === "pickup" ? t("w.pickedUp") : `✓ ${t("w.served")}`)}</button>`;
    const name = (o) => (o.customer_name || "").split(" ")[0];
    return `
      ${pay.length ? h("w.checkPay", true) + pay.map((o) => ticketHTML(o,
        `<button class="btn green" data-confirm="${o.id}">${esc(t("w.payArrived"))}</button><button class="btn danger sm" data-status="cancelled" data-id="${o.id}">${esc(t("w.noPay"))}</button>`)).join("") : ""}
      ${h("w.ready", !pay.length)}
      ${ready.length ? ready.map((o) => ticketHTML(o, readyBtn(o),
        o.order_type === "pickup" ? t("w.msgReady", { name: name(o) }) : "")).join("") : `<p class="muted" style="grid-column:1/-1">${esc(t("w.none"))}</p>`}
      ${out.length ? h("w.onTheWay") + out.map((o) => ticketHTML(o,
        `<button class="btn green" data-status="served" data-id="${o.id}">${esc(t("w.delivered"))}</button>${!o.paid ? `<span class="small muted">${esc(t("w.payCounter"))} · <strong>${rwf(o.total)}</strong></span>` : ""}`,
        t("w.msgOut", { name: name(o) }))).join("") : ""}
      ${unpaid.length ? h("w.unpaid") + unpaid.map((o) => ticketHTML(o,
        `<span class="small muted grow">${esc(o.payment_method === "momo" ? t("w.payMomo") : t("w.payCounter"))} · <strong>${rwf(o.total)}</strong></span><button class="btn gold sm" data-paid="${o.id}">${esc(t("w.paid"))}</button>`)).join("") : ""}`;
  }

  async function loadBoard(scope) {
    clearTimeout(timer);
    let list;
    try { list = await call("staff_orders", { p_scope: scope }); }
    catch (e) { if (session) timer = setTimeout(() => loadBoard(scope), 8000); return; }
    if (!session || tab !== scope) return;
    const ids = new Set(list.filter((o) => (scope === "kitchen" ? o.status === "new" : ["ready", "awaiting_payment"].includes(o.status))).map((o) => o.id));
    if ([...ids].some((id) => !lastIds.has(id)) && lastIds.size + ids.size > 0 && boardLoaded) beep();
    lastIds = ids; boardLoaded = true;
    const box = document.getElementById("board");
    if (!box) return;
    if (scope === "kitchen") {
      box.innerHTML = list.length ? list.map((o) => ticketHTML(o,
        o.status === "new"
          ? `<button class="btn" data-status="preparing" data-id="${o.id}">${esc(t("k.start"))}</button><button class="btn danger sm" data-status="cancelled" data-id="${o.id}">${esc(t("k.cancel"))}</button>`
          : `<button class="btn green" data-status="ready" data-id="${o.id}">✓ ${esc(t("k.ready"))}</button><button class="btn danger sm" data-status="cancelled" data-id="${o.id}">${esc(t("k.cancel"))}</button>`,
      )).join("") : `<p class="muted">${esc(t("k.none"))}</p>`;
    } else {
      box.innerHTML = waiterHTML(list);
    }
    timer = setTimeout(() => loadBoard(scope), 4000);
  }
  let boardLoaded = false;

  function boardHTML(scope) {
    return `<div class="row between" style="margin-bottom:12px">
        <h2 style="margin:0">${esc(scope === "kitchen" ? t("k.title") : t("w.title"))}</h2>
        <label class="check small"><input type="checkbox" id="sound" ${sound ? "checked" : ""}/> ${esc(t("k.sound"))}</label>
      </div>
      <div class="board" id="board"><p class="muted">${esc(t("common.loading"))}</p></div>`;
  }

  // ---------- admin: today ----------
  async function loadToday() {
    const box = document.getElementById("pane");
    const day = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10); // Kigali date
    try {
      const [r, orders] = await Promise.all([call("admin_report", { p_day: day }), call("staff_orders", { p_scope: "all" })]);
      box.innerHTML = `
        <div class="stats">
          <div class="card stat">${esc(t("a.orders"))}<b>${r.orders}</b></div>
          <div class="card stat">${esc(t("a.revenue"))}<b>${rwf(r.revenue)}</b></div>
          <div class="card stat">${esc(t("a.paid"))}<b>${rwf(r.paid)}</b></div>
          <div class="card stat">${esc(t("a.avgRating"))}<b>${r.avg_rating ?? "—"} ★</b></div>
        </div>
        ${r.top.length ? `<div class="card" style="margin-top:16px"><h3>${esc(t("a.top"))}</h3><div class="list">${r.top.map((x) => `<div class="row between"><span>${esc(x.name)}</span><span class="muted">${x.qty} · ${rwf(x.value)}</span></div>`).join("")}</div></div>` : ""}
        <h3 style="margin:20px 0 8px">${esc(t("a.orders"))}</h3>
        <div class="card list">${orders.length ? orders.slice().reverse().map((o) => `
          <div class="row between"><span class="grow"><strong>${esc(whereLabel(o))}</strong>${o.customer_name ? ` · ${esc(o.customer_name)}` : ""} · <span class="small muted">${esc(timeAgo(o.created_at))}</span><br><span class="small">${o.items.map((i) => `${i.qty}× ${esc(dishName(i))}`).join(", ")}</span></span>
          <span class="center"><span class="badge ${o.status}">${esc(statusLabel(o))}</span><br><span class="small">${rwf(o.total)} · ${esc(o.paid ? t("a.isPaid") : t("a.unpaid"))}</span></span></div>`).join("") : `<p class="muted">${esc(t("a.noOrders"))}</p>`}</div>`;
    } catch (e) { fail(e); }
    clearTimeout(timer);
    timer = setTimeout(() => { if (tab === "today") loadToday(); }, 15000);
  }

  // ---------- admin: forms ----------
  function modal(title, fieldsHTML, onSave) {
    const bg = document.createElement("div");
    bg.className = "sheet-bg";
    bg.innerHTML = `<form class="sheet stack" role="dialog" aria-modal="true">
      <div class="row between"><h2 style="margin:0">${esc(title)}</h2><button type="button" class="btn ghost sm" data-close>✕</button></div>
      ${fieldsHTML}
      <div class="row"><button class="btn grow" type="submit">${esc(t("common.save"))}</button><button type="button" class="btn ghost" data-close>${esc(t("common.cancel"))}</button></div>
    </form>`;
    document.body.appendChild(bg);
    document.body.style.overflow = "hidden";
    const close = () => { bg.remove(); document.body.style.overflow = ""; };
    bg.addEventListener("click", (e) => { if (e.target === bg || e.target.closest("[data-close]")) close(); });
    const form = bg.querySelector("form");
    // Photo fields: shrink the picture and keep it in a hidden input.
    form.querySelectorAll("input[type=file][data-target]").forEach((inp) =>
      inp.addEventListener("change", async () => {
        const f = inp.files?.[0]; if (!f) return;
        try {
          const data = await resizeImage(f);
          form.elements[inp.dataset.target].value = data;
          const prev = form.querySelector(`[data-preview="${inp.dataset.target}"]`);
          if (prev) prev.src = data;
        } catch { toast(t("common.error"), true); }
      }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("[type=submit]"); btn.disabled = true;
      try { await onSave(form); close(); toast(t("a.saved")); render(); }
      catch (err) { fail(err); btn.disabled = false; }
    });
  }
  const input = (name, label, value = "", attrs = "") =>
    `<label class="field">${esc(label)}<input name="${name}" value="${esc(value)}" ${attrs}/></label>`;
  const area = (name, label, value = "") =>
    `<label class="field">${esc(label)}<textarea name="${name}" rows="2" maxlength="500">${esc(value)}</textarea></label>`;
  const photo = (name, label, value = "") =>
    `<div class="field"><span>${esc(label)}</span><div class="row"><img class="thumb" data-preview="${name}" src="${esc(safeImg(value))}" alt=""/>
      <input type="file" accept="image/*" data-target="${name}" style="flex:1"/></div><input type="hidden" name="${name}" value="${esc(value)}"/></div>`;
  const checkbox = (name, label, on) =>
    `<label class="check"><input type="checkbox" name="${name}" ${on ? "checked" : ""}/> ${esc(label)}</label>`;

  // ---------- admin: menu ----------
  let menuCache = { categories: [], items: [] };
  async function loadMenu() {
    const box = document.getElementById("pane");
    const [c, m] = await Promise.all([
      sb.from("categories").select("*").order("sort"),
      sb.from("menu_items").select("*").order("sort"),
    ]);
    if (c.error || m.error) return fail(c.error || m.error);
    menuCache = { categories: c.data, items: m.data };
    const catName = (id) => { const x = c.data.find((k) => k.id === id); return x ? pick(x, "name") : "—"; };
    box.innerHTML = `
      <div class="row between"><h3>${esc(t("a.categories"))}</h3><button class="btn sm ghost" data-act="new-cat">+ ${esc(t("a.newCategory"))}</button></div>
      <div class="row" style="margin:8px 0 20px">${c.data.map((k) => `<span class="badge" style="padding:6px 12px">${esc(pick(k, "name"))} <a href="#" data-act="edit-cat" data-id="${k.id}">✎</a></span>`).join("")}</div>
      <div class="row between"><h3>${esc(t("a.menu"))}</h3><button class="btn sm" data-act="new-item">+ ${esc(t("a.newItem"))}</button></div>
      <div class="card list" style="margin-top:8px">${m.data.map((i) => `
        <div class="row"><img class="thumb" src="${esc(safeImg(i.image))}" alt=""/>
          <span class="grow"><strong>${esc(pick(i, "name"))}</strong><br><span class="small muted">${esc(catName(i.category_id))} · ${rwf(i.price)}</span></span>
          <label class="check small"><input type="checkbox" data-avail="${i.id}" ${i.available ? "checked" : ""}/> ${esc(t("a.available"))}</label>
          <button class="btn ghost sm" data-act="edit-item" data-id="${i.id}">${esc(t("common.edit"))}</button></div>`).join("")}</div>`;
  }

  function editCategory(k = {}) {
    modal(k.id ? t("common.edit") : t("a.newCategory"),
      input("name_en", t("a.nameEn"), k.name_en, "required maxlength=60") + input("name_rw", t("a.nameRw"), k.name_rw, "maxlength=60") +
      input("sort", t("a.order"), k.sort ?? 0, "type=number") +
      (k.id ? `<button type="button" class="btn danger sm" data-del-cat="${k.id}">${esc(t("common.delete"))}</button>` : ""),
      (f) => call("admin_save_category", { p: { id: k.id || "", name_en: f.name_en.value, name_rw: f.name_rw.value, sort: f.sort.value || 0 } }));
  }

  function editItem(i = { available: true }) {
    const cats = menuCache.categories.map((k) => `<option value="${k.id}" ${k.id === i.category_id ? "selected" : ""}>${esc(pick(k, "name"))}</option>`).join("");
    modal(i.id ? t("common.edit") : t("a.newItem"),
      `<div class="grid2">${input("name_en", t("a.nameEn"), i.name_en, "required maxlength=80")}${input("name_rw", t("a.nameRw"), i.name_rw, "maxlength=80")}</div>` +
      `<div class="grid2">${area("desc_en", t("a.descEn"), i.desc_en)}${area("desc_rw", t("a.descRw"), i.desc_rw)}</div>` +
      `<div class="grid2">${input("price", t("a.price"), i.price ?? "", "type=number min=0 required")}
        <label class="field">${esc(t("a.category"))}<select name="category_id"><option value="">—</option>${cats}</select></label></div>` +
      photo("image", t("a.photo"), i.image) + input("sort", t("a.order"), i.sort ?? 0, "type=number") +
      checkbox("available", t("a.available"), i.available) +
      (i.id ? `<button type="button" class="btn danger sm" data-del-item="${i.id}">${esc(t("common.delete"))}</button>` : ""),
      (f) => call("admin_save_item", { p: {
        id: i.id || "", name_en: f.name_en.value, name_rw: f.name_rw.value, desc_en: f.desc_en.value, desc_rw: f.desc_rw.value,
        price: Math.max(0, Math.round(Number(f.price.value))), category_id: f.category_id.value, image: f.image.value,
        sort: f.sort.value || 0, available: f.available.checked } }));
  }

  // ---------- admin: offers ----------
  async function loadOffers() {
    const box = document.getElementById("pane");
    const list = await call("admin_promotions");
    const today = new Date().toISOString().slice(0, 10);
    box.innerHTML = `<div class="row between"><h3>${esc(t("a.offers"))}</h3><button class="btn sm" data-act="new-offer">+ ${esc(t("a.newOffer"))}</button></div>
      <div class="card list" style="margin-top:8px">${list.map((o) => {
        const state = !o.active ? ["a.hidden", ""] : o.ends_on && o.ends_on < today ? ["a.expired", "bad"] : ["a.live", "ok"];
        return `<div class="row">${o.image ? `<img class="thumb" src="${esc(safeImg(o.image))}" alt=""/>` : ""}
          <span class="grow"><strong>${esc(pick(o, "title"))}</strong><br><span class="small muted">${esc(pick(o, "body"))}${o.ends_on ? ` · ${esc(t("c.until", { date: o.ends_on }))}` : ""}</span></span>
          <span class="badge ${state[1]}">${esc(t(state[0]))}</span>
          <button class="btn ghost sm" data-act="edit-offer" data-id="${o.id}">${esc(t("common.edit"))}</button></div>`;
      }).join("") || `<p class="muted">—</p>`}</div>`;
    box._offers = list;
  }

  function editOffer(o = { active: true }) {
    modal(o.id ? t("common.edit") : t("a.newOffer"),
      `<div class="grid2">${input("title_en", t("a.offerTitleEn"), o.title_en, "required maxlength=80")}${input("title_rw", t("a.offerTitleRw"), o.title_rw, "maxlength=80")}</div>` +
      `<div class="grid2">${area("body_en", t("a.offerBodyEn"), o.body_en)}${area("body_rw", t("a.offerBodyRw"), o.body_rw)}</div>` +
      photo("image", t("a.photo"), o.image) + input("ends_on", t("a.endsOn"), o.ends_on || "", "type=date") +
      checkbox("active", t("a.active"), o.active) +
      (o.id ? `<button type="button" class="btn danger sm" data-del-offer="${o.id}">${esc(t("common.delete"))}</button>` : ""),
      (f) => call("admin_save_promotion", { p: {
        id: o.id || "", title_en: f.title_en.value, title_rw: f.title_rw.value, body_en: f.body_en.value, body_rw: f.body_rw.value,
        image: f.image.value, ends_on: f.ends_on.value, active: f.active.checked } }));
  }

  // ---------- admin: tables & QR ----------
  async function loadTables() {
    const box = document.getElementById("pane");
    const list = await call("admin_tables");
    const base = new URL("./", location.href).href;
    box.innerHTML = `<div class="row no-print" style="margin-bottom:12px">
        <label class="field" style="max-width:180px">${esc(t("a.tableCount"))}<input id="tcount" type="number" min="1" max="200" value="${list.length}"/></label>
        <button class="btn ghost sm" data-act="set-tables" style="align-self:end">${esc(t("a.update"))}</button>
        <button class="btn sm" onclick="window.print()" style="align-self:end">🖨 ${esc(t("a.print"))}</button>
      </div>
      <p class="muted small no-print">${esc(t("a.qrHint"))}</p>
      <div class="qr-grid">${list.map((tb) => `
        <div class="qr-card"><div class="serif" style="font-size:22px">Afri Meals</div>
          <div class="serif" style="font-size:30px;color:#c2562d">${esc(t("common.table", { n: tb.no }))}</div>
          <div data-qr="${esc(base + "?t=" + tb.code)}"></div>
          <div style="font-size:13px">Scan · Tumiza · Order</div>
          <button class="btn ghost sm no-print" style="margin-top:8px" data-newcode="${tb.no}">${esc(t("a.newCode"))}</button>
        </div>`).join("")}</div>`;
    box.querySelectorAll("[data-qr]").forEach((el) => {
      if (window.QRCode) new window.QRCode(el, { text: el.dataset.qr, width: 180, height: 180, correctLevel: window.QRCode.CorrectLevel.M });
      else el.innerHTML = `<p class="small" style="word-break:break-all">${esc(el.dataset.qr)}</p>`;
    });
  }

  // ---------- admin: staff ----------
  async function loadStaff() {
    const box = document.getElementById("pane");
    const list = await call("admin_staff");
    box._staff = list;
    box.innerHTML = `<div class="row between"><h3>${esc(t("a.staff"))}</h3><button class="btn sm" data-act="new-staff">+ ${esc(t("a.addStaff"))}</button></div>
      <div class="card list" style="margin-top:8px">${list.map((s) => `<div class="row"><span class="grow"><strong>${esc(s.name)}</strong><br><span class="small muted">${esc(t(`s.${s.role}`))}</span></span>
        <span class="badge ${s.active ? "ok" : ""}">${esc(s.active ? t("a.activeStaff") : t("a.hidden"))}</span>
        <button class="btn ghost sm" data-act="edit-staff" data-id="${s.id}">${esc(t("common.edit"))}</button></div>`).join("")}</div>`;
  }

  function editStaff(s = { role: "waiter", active: true }) {
    const roles = ["kitchen", "waiter", "admin"].map((r) => `<option value="${r}" ${r === s.role ? "selected" : ""}>${esc(t(`s.${r}`))}</option>`).join("");
    modal(s.id ? t("common.edit") : t("a.addStaff"),
      input("name", t("a.staffName"), s.name, "required maxlength=60") +
      `<label class="field">${esc(t("a.role"))}<select name="role">${roles}</select></label>` +
      input("pin", s.id ? t("a.pinKeep") : t("a.pin"), "", `inputmode=numeric pattern="[0-9]{6}" maxlength=6 autocomplete=off ${s.id ? "" : "required"}`) +
      checkbox("active", t("a.activeStaff"), s.active),
      (f) => call("admin_save_staff", { p: { id: s.id || "", name: f.name.value, role: f.role.value, pin: f.pin.value, active: f.active.checked } }));
  }

  // ---------- admin: feedback ----------
  async function loadFeedback() {
    const box = document.getElementById("pane");
    const list = await call("admin_feedback");
    box.innerHTML = `<div class="card list">${list.map((f) => `<div><div class="row between"><strong style="color:var(--gold)">${"★".repeat(f.rating)}<span style="color:var(--line)">${"★".repeat(5 - f.rating)}</span></strong>
      <span class="small muted">${esc(whereLabel(f))}${f.customer_name ? ` · ${esc(f.customer_name)}` : ""} · ${esc(new Date(f.created_at).toLocaleString())}</span></div>
      ${f.comment ? `<p style="margin:6px 0 0">${esc(f.comment)}</p>` : ""}</div>`).join("") || `<p class="muted">${esc(t("a.noFeedback"))}</p>`}</div>`;
  }

  // ---------- admin: settings ----------
  // Preview of the customer homepage hero, so the owner sees exactly what customers will see.
  function heroPreviewHTML(s) {
    const img = safeImg(s.hero_image || "images/hero.svg");
    return `<section class="hero hero-preview">
      <img src="${esc(img)}" alt="" data-hero-img />
      <div class="over">
        <div class="eyebrow">${esc(t("c.welcome"))}</div>
        <h1>${esc(s.name || "Afri Meals")}</h1>
        <p style="margin:4px 0 0">${esc(pick(s, "tagline"))}</p>
      </div>
    </section>`;
  }

  async function loadSettings() {
    const box = document.getElementById("pane");
    const { data: s, error } = await sb.from("settings").select("*").eq("id", 1).single();
    if (error) return fail(error);
    box.innerHTML = `<div class="card stack" id="hero-card">
        <div><h3>${esc(t("a.heroTitle"))}</h3><p class="small muted" style="margin:4px 0 0">${esc(t("a.heroHelp"))}</p></div>
        ${heroPreviewHTML(s)}
        <input type="file" accept="image/*" id="hero-file" class="hidden"/>
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <button class="btn" type="button" id="hero-change">📷 ${esc(t("a.heroChange"))}</button>
          <button class="btn ghost" type="button" id="hero-reset" ${s.hero_image ? "" : "disabled"}>${esc(t("a.heroReset"))}</button>
        </div>
      </div>
      <form class="card stack" id="settings-form" style="margin-top:16px">
      ${input("name", t("a.rName"), s.name, "required maxlength=60")}
      <div class="grid2">${input("tagline_en", t("a.taglineEn"), s.tagline_en, "maxlength=120")}${input("tagline_rw", t("a.taglineRw"), s.tagline_rw, "maxlength=120")}</div>
      <div class="grid2">${input("address", t("c.address"), s.address, "maxlength=120")}${input("hours", t("c.hours"), s.hours, "maxlength=120")}</div>
      <div class="grid2">${input("phone", t("c.phone"), s.phone, "maxlength=30")}${input("momo_code", t("a.momo"), s.momo_code, "maxlength=20")}</div>
      <button class="btn" type="submit">${esc(t("common.save"))}</button></form>`;

    const card = document.getElementById("hero-card");
    const fileIn = document.getElementById("hero-file");
    const changeBtn = document.getElementById("hero-change");
    const resetBtn = document.getElementById("hero-reset");
    const heroImg = card.querySelector("[data-hero-img]");
    const busy = (on) => { changeBtn.disabled = on; resetBtn.disabled = on || !s.hero_image; };

    // The photo saves straight away; the other restaurant details keep their own Save button.
    async function saveHero(value) {
      busy(true);
      try {
        await call("admin_save_settings", { p: { hero_image: value } });
        s.hero_image = value;
        heroImg.src = safeImg(value || "images/hero.svg");
        toast(t(value ? "a.heroSaved" : "a.heroRemoved"));
      } catch (err) { fail(err); }
      busy(false);
    }
    changeBtn.addEventListener("click", () => fileIn.click());
    fileIn.addEventListener("change", async () => {
      const f = fileIn.files?.[0]; fileIn.value = "";
      if (!f) return;
      let data;
      try { data = await resizeImage(f, 1400); } catch { return toast(t("a.heroBad"), true); }
      heroImg.src = data;
      await saveHero(data);
    });
    resetBtn.addEventListener("click", () => saveHero(""));

    const form = document.getElementById("settings-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const p = Object.fromEntries(["name", "tagline_en", "tagline_rw", "address", "hours", "phone", "momo_code"].map((k) => [k, form.elements[k].value]));
      try { await call("admin_save_settings", { p }); toast(t("a.saved")); } catch (err) { fail(err); }
    });
  }

  // ---------- admin: delivery ----------
  async function loadDelivery() {
    const box = document.getElementById("pane");
    const [{ data: s, error }, zones] = await Promise.all([
      sb.from("settings").select("*").eq("id", 1).single(), call("admin_zones")]);
    if (error) return fail(error);
    box._zones = zones;
    const link = new URL("./", location.href).href;
    box.innerHTML = `<div class="card stack">
        <div><h3>${esc(t("a.onlineLink"))}</h3><p class="small muted" style="margin:4px 0 0">${esc(t("a.onlineLinkHelp"))}</p></div>
        <div class="linkbox"><input readonly id="olink" value="${esc(link)}"/><button class="btn sm" data-act="copy-link">${esc(t("a.copy"))}</button></div>
        <div data-qr="${esc(link)}" style="width:160px"></div>
      </div>
      <form class="card stack" id="delivery-form" style="margin-top:16px">
        ${checkbox("online_enabled", t("a.onlineOn"), s.online_enabled)}
        ${checkbox("pickup_enabled", t("a.pickupOn"), s.pickup_enabled)}
        ${checkbox("cash_on_delivery", t("a.codOn"), s.cash_on_delivery)}
        <div class="grid2" style="max-width:560px">
          <label class="field">${esc(t("a.prep"))}<input name="prep_minutes" type="number" min="0" max="600" value="${esc(s.prep_minutes ?? 60)}"/></label>
          <label class="field">${esc(t("a.tablePrep"))}<input name="table_prep_minutes" type="number" min="0" max="600" value="${esc(s.table_prep_minutes ?? 30)}"/></label>
        </div>
        <p class="small muted" style="margin-top:4px">${esc(t("a.prepHelp"))}</p>
        <button class="btn" type="submit">${esc(t("common.save"))}</button>
      </form>
      <div class="row between" style="margin-top:20px"><div><h3>${esc(t("a.zones"))}</h3><p class="small muted" style="margin:2px 0 0">${esc(t("a.zonesHelp"))}</p></div>
        <button class="btn sm" data-act="new-zone">+ ${esc(t("a.newZone"))}</button></div>
      <div class="card list" style="margin-top:8px">${zones.map((z) => `<div class="row"><span class="grow"><strong>${esc(pick(z, "name"))}</strong><br><span class="small muted">${rwf(z.fee)}</span></span>
        <span class="badge ${z.active ? "ok" : ""}">${esc(z.active ? t("a.live") : t("a.hidden"))}</span>
        <button class="btn ghost sm" data-act="edit-zone" data-id="${z.id}">${esc(t("common.edit"))}</button></div>`).join("") || `<p class="muted">—</p>`}</div>`;
    const qr = box.querySelector("[data-qr]");
    if (window.QRCode) new window.QRCode(qr, { text: link, width: 160, height: 160, correctLevel: window.QRCode.CorrectLevel.M });
    const form = document.getElementById("delivery-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const p = { online_enabled: form.online_enabled.checked, pickup_enabled: form.pickup_enabled.checked,
        cash_on_delivery: form.cash_on_delivery.checked, prep_minutes: Math.round(Number(form.prep_minutes.value) || 0),
        table_prep_minutes: Math.round(Number(form.table_prep_minutes.value) || 0) };
      try { await call("admin_save_settings", { p }); toast(t("a.saved")); } catch (err) { fail(err); }
    });
  }

  function editZone(z = { active: true }) {
    modal(z.id ? t("common.edit") : t("a.newZone"),
      `<div class="grid2">${input("name_en", t("a.nameEn"), z.name_en, "required maxlength=80")}${input("name_rw", t("a.nameRw"), z.name_rw, "maxlength=80")}</div>` +
      `<div class="grid2">${input("fee", t("a.fee"), z.fee ?? "", "type=number min=0 required")}${input("sort", t("a.order"), z.sort ?? 0, "type=number")}</div>` +
      checkbox("active", t("a.active"), z.active) +
      (z.id ? `<button type="button" class="btn danger sm" data-del-zone="${z.id}">${esc(t("common.delete"))}</button>` : ""),
      (f) => call("admin_save_zone", { p: { id: z.id || "", name_en: f.name_en.value, name_rw: f.name_rw.value,
        fee: Math.max(0, Math.round(Number(f.fee.value))), sort: f.sort.value || 0, active: f.active.checked } }));
  }

  // ---------- render ----------
  function render() {
    clearTimeout(timer);
    logoutBtn.textContent = t("s.logout");
    if (!session) {
      who.textContent = ""; logoutBtn.classList.add("hidden");
      app.innerHTML = loginHTML();
      return;
    }
    who.textContent = `· ${t("s.hello", { name: session.name })}`;
    logoutBtn.classList.remove("hidden");
    const tabs = tabsFor(session.role);
    if (!tabs.includes(tab)) tab = tabs[0];
    boardLoaded = false; lastIds = new Set();
    app.innerHTML = `${tabs.length > 1 ? `<nav class="atabs">${tabs.map((x) => `<button class="atab ${x === tab ? "on" : ""}" data-tab="${x}">${esc(t(TAB_LABEL[x]))}</button>`).join("")}</nav>` : ""}
      <div id="notif"></div>
      <section id="pane">${tab === "kitchen" || tab === "waiter" ? boardHTML(tab) : `<p class="muted">${esc(t("common.loading"))}</p>`}</section>`;
    const loaders = { kitchen: () => loadBoard("kitchen"), waiter: () => loadBoard("waiter"), today: loadToday, menu: loadMenu,
      offers: loadOffers, delivery: loadDelivery, tables: loadTables, staff: loadStaff, feedback: loadFeedback, settings: loadSettings };
    Promise.resolve(loaders[tab]()).catch(fail);
    renderNotif();
  }

  // ---------- events ----------
  app.addEventListener("input", (e) => {
    if (e.target.id === "pin-input") {
      pin = e.target.value.replace(/\D/g, "").slice(0, 6);
      e.target.value = pin;
      app.querySelector(".pin").textContent = "●".repeat(pin.length) + "○".repeat(6 - pin.length);
      if (pin.length === 6) login();
    }
  });
  app.addEventListener("change", async (e) => {
    if (e.target.id === "sound") { sound = e.target.checked; store.set("am-sound", sound ? "on" : "off"); if (sound) beep(); }
    if (e.target.dataset.avail) {
      const it = menuCache.items.find((i) => i.id === e.target.dataset.avail);
      try { await call("admin_save_item", { p: { ...it, available: e.target.checked } }); toast(t("a.saved")); }
      catch (err) { fail(err); e.target.checked = !e.target.checked; }
    }
  });
  app.addEventListener("click", async (e) => {
    const el = e.target.closest("button, a[data-act]");
    if (!el) return;
    if (el.dataset.key !== undefined) {
      const k = el.dataset.key;
      if (k === "⌫") pin = pin.slice(0, -1);
      else if (k === "✓") return login();
      else if (pin.length < 6) pin += k;
      render();
      if (pin.length === 6) login();
      return;
    }
    if (el.dataset.tab) { tab = el.dataset.tab; render(); return; }
    if (el.dataset.status) {
      if (el.dataset.status === "cancelled" && !confirm(t("k.confirmCancel"))) return;
      el.disabled = true;
      try { await call("set_order_status", { p_order: el.dataset.id, p_status: el.dataset.status }); loadBoard(tab); }
      catch (err) { fail(err); el.disabled = false; }
      return;
    }
    if (el.dataset.confirm) {
      el.disabled = true;
      try { await call("confirm_payment", { p_order: el.dataset.confirm }); toast(t("a.saved")); loadBoard(tab); }
      catch (err) { fail(err); el.disabled = false; }
      return;
    }
    if (el.dataset.paid) {
      el.disabled = true;
      try { await call("set_order_paid", { p_order: el.dataset.paid, p_paid: true }); loadBoard(tab); }
      catch (err) { fail(err); el.disabled = false; }
      return;
    }
    if (el.dataset.newcode) {
      if (!confirm(t("a.newCodeConfirm", { n: el.dataset.newcode }))) return;
      try { await call("admin_new_table_code", { p_no: Number(el.dataset.newcode) }); loadTables(); } catch (err) { fail(err); }
      return;
    }
    if (!el.dataset.act) return;
    e.preventDefault();
    const pane = document.getElementById("pane");
    switch (el.dataset.act) {
      case "new-cat": return editCategory();
      case "edit-cat": return editCategory(menuCache.categories.find((k) => k.id === el.dataset.id));
      case "new-item": return editItem();
      case "edit-item": return editItem(menuCache.items.find((k) => k.id === el.dataset.id));
      case "new-offer": return editOffer();
      case "edit-offer": return editOffer(pane._offers.find((k) => k.id === el.dataset.id));
      case "notif-on": el.disabled = true; try { await turnOnNotif(); } catch (err) { fail(err); renderNotif(); } return;
      case "notif-off": el.disabled = true; return turnOffNotif();
      case "install": if (installPrompt) { installPrompt.prompt(); installPrompt = null; } return renderNotif();
      case "new-zone": return editZone();
      case "edit-zone": return editZone(pane._zones.find((k) => k.id === el.dataset.id));
      case "copy-link": {
        const v = document.getElementById("olink").value;
        try { await navigator.clipboard.writeText(v); } catch { document.getElementById("olink").select(); document.execCommand("copy"); }
        return toast(t("a.copied"));
      }
      case "new-staff": return editStaff();
      case "edit-staff": return editStaff(pane._staff.find((k) => k.id === el.dataset.id));
      case "set-tables":
        try { await call("admin_set_table_count", { p_count: Number(document.getElementById("tcount").value) }); loadTables(); } catch (err) { fail(err); }
    }
  });
  // Delete buttons live inside the pop-up forms.
  document.body.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-del-cat],[data-del-item],[data-del-offer],[data-del-zone]");
    if (!el || !confirm(t("a.confirmDelete"))) return;
    try {
      if (el.dataset.delZone) await call("admin_delete_zone", { p_id: el.dataset.delZone });
      if (el.dataset.delCat) await call("admin_delete_category", { p_id: el.dataset.delCat });
      if (el.dataset.delItem) await call("admin_delete_item", { p_id: el.dataset.delItem });
      if (el.dataset.delOffer) await call("admin_delete_promotion", { p_id: el.dataset.delOffer });
      document.querySelector(".sheet-bg")?.remove(); document.body.style.overflow = "";
      toast(t("a.saved")); render();
    } catch (err) { fail(err); }
  });

  render();
})();
