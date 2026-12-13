// Customer screen: welcome, offers, menu, order (at the table, or online for
// delivery / pickup), live status, feedback.
(function () {
  const { sb, t, pick, rwf, esc, safeImg, toast, rpc, store, langToggle } = window.AM;
  const app = document.getElementById("app");
  const code = new URLSearchParams(location.search).get("t") || "";

  let saved = {};
  try { saved = JSON.parse(store.get("am-customer") || "{}") || {}; } catch { saved = {}; }

  const state = {
    table: null,          // table number, or 0 if the code is invalid, null if no code
    settings: {},
    categories: [],
    items: [],
    offers: [],
    zones: [],
    cat: "all",
    cart: {},             // itemId -> qty
    note: "",
    pay: code ? "counter" : "momo",
    otype: "delivery",    // online orders: "delivery" | "pickup"
    name: saved.name || "",
    phone: saved.phone || "",
    zone: saved.zone || "",
    address: saved.address || "",
    lat: null, lng: null,
    sheet: false,
    sending: false,
    view: "menu",         // "menu" | "track"
    orderId: null,
    order: null,
    rating: 0,
  };

  // Orders placed from this phone, so a refresh doesn't lose them.
  const myOrders = () => {
    try { return JSON.parse(store.get("am-orders") || "[]"); } catch { return []; }
  };
  const rememberOrder = (id) =>
    store.set("am-orders", JSON.stringify([{ id, at: Date.now() }, ...myOrders()].slice(0, 10)));

  langToggle(document.getElementById("langs"));
  window.addEventListener("am-lang", render);

  // No table QR code + online orders switched on = order for delivery or pickup.
  const online = () => !code && state.settings.online_enabled === true;

  async function load() {
    try {
      const [s, c, m, p, tbl] = await Promise.all([
        sb.from("settings").select("*").eq("id", 1).single(),
        sb.from("categories").select("*").order("sort"),
        sb.from("menu_items").select("*").order("sort"),
        sb.from("promotions").select("*").order("created_at", { ascending: false }),
        code ? rpc("table_for_code", { p_code: code }) : Promise.resolve(null),
      ]);
      for (const r of [s, c, m, p]) if (r.error) throw r.error;
      state.settings = s.data || {};
      state.categories = c.data || [];
      state.items = m.data || [];
      state.offers = p.data || [];
      state.table = code ? tbl || 0 : null;
      document.title = `${state.settings.name || "Afri Meals"} · Menu`;
    } catch (e) {
      app.innerHTML = `<div class="wrap card center" style="margin-top:24px"><p>${esc(t("common.error"))}</p><button class="btn" onclick="location.reload()">↻</button></div>`;
      return;
    }
    if (online()) {
      const z = await sb.from("delivery_zones").select("*").order("sort");
      state.zones = z.error ? [] : z.data || [];
      if (!state.zones.some((x) => x.id === state.zone)) state.zone = "";
      if (!state.settings.momo_code && state.settings.cash_on_delivery) state.pay = "counter";
    }
    const recent = myOrders().find((o) => Date.now() - o.at < 4 * 3600_000);
    if (recent) { state.orderId = recent.id; state.view = "track"; poll(); }
    render();
  }

  const count = () => Object.values(state.cart).reduce((a, b) => a + b, 0);
  const foodTotal = () =>
    Object.entries(state.cart).reduce((s, [id, q]) => {
      const it = state.items.find((i) => i.id === id);
      return s + (it ? it.price * q : 0);
    }, 0);
  const zoneRow = () => state.zones.find((z) => z.id === state.zone);
  const fee = () => (online() && state.otype === "delivery" && zoneRow() ? zoneRow().fee : 0);
  const total = () => foodTotal() + fee();
  const canOrder = () => !!state.table || online();
  const prep = () => Number(state.settings.prep_minutes ?? 60);
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const momoDial = (code) => `tel:${encodeURIComponent(`*182*8*1*${code}#`)}`;

  function qtyControl(id) {
    const q = state.cart[id] || 0;
    if (!q) return `<button class="btn sm" data-add="${id}">+ ${esc(t("c.add"))}</button>`;
    return `<span class="qty"><button data-minus="${id}" aria-label="−">−</button><b>${q}</b><button data-add="${id}" aria-label="+">+</button></span>`;
  }

  function heroHTML() {
    const s = state.settings;
    const img = safeImg(s.hero_image || "images/hero.svg");
    let tableLine = "";
    if (state.table) tableLine = `<span class="pill">${esc(t("c.youAreAt", { n: state.table }))}</span>`;
    else if (state.table === 0) tableLine = `<span class="pill" style="background:#f2817a">${esc(t("c.badTable"))}</span>`;
    else if (online()) tableLine = `<span class="pill">${esc(t("c.online"))}</span>`;
    return `<section class="hero">
      <img src="${esc(img)}" alt="" />
      <div class="over wrap">
        <div class="eyebrow">${esc(t("c.welcome"))}</div>
        <h1>${esc(s.name || "Afri Meals")}</h1>
        <p style="margin:4px 0 10px">${esc(pick(s, "tagline"))}</p>
        ${tableLine}
      </div>
    </section>`;
  }

  function offersHTML() {
    if (!state.offers.length) return "";
    return `<section class="wrap" style="margin-top:20px">
      <h2>🔥 ${esc(t("c.offers"))}</h2>
      <div class="offers">${state.offers.map((o) => `
        <article class="offer">
          ${o.image ? `<img src="${esc(safeImg(o.image))}" alt="" loading="lazy" />` : ""}
          <div class="body">
            <h3>${esc(pick(o, "title"))}</h3>
            ${pick(o, "body") ? `<p style="margin:6px 0 0">${esc(pick(o, "body"))}</p>` : ""}
            ${o.ends_on ? `<p class="small" style="margin:8px 0 0;opacity:.85">${esc(t("c.until", { date: o.ends_on }))}</p>` : ""}
          </div>
        </article>`).join("")}
      </div>
    </section>`;
  }

  function menuHTML() {
    const cats = state.categories.filter((c) => state.items.some((i) => i.category_id === c.id));
    const shown = state.items.filter((i) => state.cat === "all" || i.category_id === state.cat);
    const groups = state.cat === "all"
      ? [...cats.map((c) => ({ c, items: shown.filter((i) => i.category_id === c.id) })),
         { c: null, items: shown.filter((i) => !cats.some((c) => c.id === i.category_id)) }]
      : [{ c: cats.find((c) => c.id === state.cat), items: shown }];
    let lead = "";
    if (online()) lead = `<p class="note">${esc(t("c.etaPickup", { n: prep() }))}</p>`;
    else if (state.table && state.settings.table_prep_minutes != null) lead = `<p class="note">${esc(t("c.etaTable", { n: state.settings.table_prep_minutes }))}</p>`;
    else if (state.table === null) lead = `<p class="note">${esc(state.settings.online_enabled === false ? t("c.closedOnline") : t("c.noTable"))}</p>`;
    return `<section class="wrap" style="margin-top:24px">
      <h2>${esc(t("c.menu"))}</h2>
      ${lead}
      <nav class="tabs" aria-label="${esc(t("c.menu"))}">
        <button class="tab ${state.cat === "all" ? "on" : ""}" data-cat="all">${esc(t("c.all"))}</button>
        ${cats.map((c) => `<button class="tab ${state.cat === c.id ? "on" : ""}" data-cat="${c.id}">${esc(pick(c, "name"))}</button>`).join("")}
      </nav>
      ${groups.filter((g) => g.items.length).map((g) => `
        ${g.c && state.cat === "all" ? `<h3 style="margin:18px 0 8px">${esc(pick(g.c, "name"))}</h3>` : ""}
        <div class="stack">${g.items.map((i) => `
          <article class="card dish ${i.available ? "" : "out"}">
            <img src="${esc(safeImg(i.image))}" alt="" loading="lazy" />
            <div class="grow">
              <h3>${esc(pick(i, "name"))}</h3>
              ${pick(i, "desc") ? `<p class="small muted" style="margin:2px 0 6px">${esc(pick(i, "desc"))}</p>` : ""}
              <div class="row between">
                <span class="price">${rwf(i.price)}</span>
                ${!i.available ? `<span class="badge">${esc(t("c.soldOut"))}</span>` : canOrder() ? qtyControl(i.id) : ""}
              </div>
            </div>
          </article>`).join("")}
        </div>`).join("")}
    </section>
    <div class="spacer"></div>`;
  }

  function barHTML() {
    if (!count() || state.sheet) return "";
    return `<div class="bar"><button class="btn" id="open-sheet">
      <span>${esc(t("c.viewOrder", { n: count() }))}</span><span>${rwf(foodTotal())}</span></button></div>`;
  }

  // Extra fields for delivery / pickup orders.
  function onlineFieldsHTML() {
    const s = state.settings;
    const del = state.otype === "delivery";
    return `<div class="field"><span>${esc(t("c.howGet"))}</span>
        <div class="choice">
          <button type="button" class="${del ? "on" : ""}" data-otype="delivery">${esc(t("c.delivery"))}</button>
          ${s.pickup_enabled ? `<button type="button" class="${!del ? "on" : ""}" data-otype="pickup">${esc(t("c.pickup"))}</button>` : ""}
        </div></div>
      <div class="grid2">
        <label class="field">${esc(t("c.name"))}<input id="cname" maxlength="60" autocomplete="name" value="${esc(state.name)}"/></label>
        <label class="field">${esc(t("c.phoneNum"))}<input id="cphone" type="tel" inputmode="tel" autocomplete="tel" maxlength="16" placeholder="${esc(t("c.phonePh"))}" value="${esc(state.phone)}"/></label>
      </div>
      ${del ? `<label class="field">${esc(t("c.zone"))}
          <select id="czone"><option value="">—</option>${state.zones.map((z) =>
            `<option value="${z.id}" ${z.id === state.zone ? "selected" : ""}>${esc(pick(z, "name"))} · ${rwf(z.fee)}</option>`).join("")}</select></label>
        <label class="field">${esc(t("c.where"))}
          <textarea id="caddr" rows="2" maxlength="300" placeholder="${esc(t("c.wherePh"))}">${esc(state.address)}</textarea></label>
        <button type="button" class="btn ghost sm" id="geo">${esc(state.lat != null ? t("c.locOk") : t("c.shareLoc"))}</button>` : ""}
      <p class="note">${esc(t(del ? "c.etaDelivery" : "c.etaPickup", { n: prep() }))}</p>`;
  }

  function payHTML() {
    const s = state.settings;
    const momo = s.momo_code;
    if (!online()) {
      return `<div class="field"><span>${esc(t("c.pay"))}</span>
        <div class="choice">
          <button type="button" class="${state.pay === "counter" ? "on" : ""}" data-pay="counter">💵 ${esc(t("c.payCounter"))}</button>
          ${momo ? `<button type="button" class="${state.pay === "momo" ? "on" : ""}" data-pay="momo">📱 ${esc(t("c.payMomo"))}</button>` : ""}
        </div></div>
        ${state.pay === "momo" && momo ? `<p class="note">${esc(t("c.momoHint", { amount: rwf(total()), code: momo }))}</p>` : ""}`;
    }
    return `<div class="field"><span>${esc(t("c.pay"))}</span>
      <div class="choice">
        ${momo ? `<button type="button" class="${state.pay === "momo" ? "on" : ""}" data-pay="momo">${esc(t("c.payMomoFirst"))}</button>` : ""}
        ${s.cash_on_delivery ? `<button type="button" class="${state.pay === "counter" ? "on" : ""}" data-pay="counter">${esc(t(state.otype === "delivery" ? "c.payCod" : "c.payCodPickup"))}</button>` : ""}
      </div></div>
      ${state.pay === "momo" && momo ? `<p class="note">${esc(t("c.momoFirstHint"))}</p>` : ""}`;
  }

  function sheetHTML() {
    if (!state.sheet) return "";
    const lines = Object.entries(state.cart).map(([id, q]) => ({ it: state.items.find((i) => i.id === id), q })).filter((l) => l.it);
    const z = zoneRow();
    return `<div class="sheet-bg" id="sheet-bg"><div class="sheet stack" role="dialog" aria-modal="true" aria-label="${esc(t("c.yourOrder"))}">
      <div class="row between"><h2 style="margin:0">${esc(t("c.yourOrder"))}</h2><button class="btn ghost sm" id="close-sheet">✕</button></div>
      ${online() ? "" : `<p class="muted small">${esc(t("common.table", { n: state.table }))}</p>`}
      ${lines.length ? `<div class="list">${lines.map((l) => `
        <div class="row between"><span class="grow">${esc(pick(l.it, "name"))}<br><span class="small muted">${rwf(l.it.price)}</span></span>${qtyControl(l.it.id)}</div>`).join("")}</div>`
        : `<p class="muted">${esc(t("c.empty"))}</p>`}
      ${online() ? onlineFieldsHTML() : ""}
      <label class="field">${esc(t("c.note"))}
        <textarea id="note" rows="2" maxlength="300" placeholder="${esc(t("c.notePh"))}">${esc(state.note)}</textarea></label>
      ${payHTML()}
      ${fee() ? `<div class="row between small"><span>${esc(t("c.food"))}</span><span>${rwf(foodTotal())}</span></div>
        <div class="row between small"><span>${esc(t("c.deliveryFee", { zone: pick(z, "name") }))}</span><span>${rwf(fee())}</span></div>` : ""}
      <div class="row between"><strong>${esc(t("common.total"))}</strong><strong class="price" style="font-size:22px">${rwf(total())}</strong></div>
      <button class="btn full" id="place" ${!lines.length || state.sending ? "disabled" : ""}>${esc(state.sending ? t("c.sending") : online() ? t("c.placeOnline") : t("c.place"))}</button>
    </div></div>`;
  }

  function statusText(o) {
    if (o.order_type === "delivery" && o.status === "ready") return t("c.status.readyDelivery");
    if (o.order_type === "pickup" && o.status === "ready") return t("c.status.readyPickup");
    if (o.order_type === "delivery" && o.status === "served") return t("c.status.delivered");
    if (o.order_type === "pickup" && o.status === "served") return t("c.status.pickedUp");
    return t(`c.status.${o.status}`);
  }

  function trackHTML() {
    const o = state.order;
    if (!o) return `<div class="wrap" style="margin-top:24px"><p class="muted">${esc(t("common.loading"))}</p></div>`;
    const type = o.order_type || "table";
    const order = type === "delivery" ? ["awaiting_payment", "new", "preparing", "ready", "out", "served"]
      : type === "pickup" ? ["awaiting_payment", "new", "preparing", "ready", "served"]
      : ["new", "preparing", "ready", "served"];
    const step = order.indexOf(o.status);
    const fb = o.status === "served" && !o.has_feedback;
    const momo = state.settings.momo_code;
    const where = type === "delivery" ? t("c.deliveryTo", { place: o.address || o.zone_name })
      : type === "pickup" ? t("c.pickupAt") : t("common.table", { n: o.table_no });
    const showEta = o.ready_by && ["new", "preparing"].includes(o.status);
    const phone = state.settings.phone;
    return `<section class="wrap" style="margin-top:24px">
      <div class="card stack">
        <div class="row between"><h2 style="margin:0">${esc(t("c.trackTitle"))}</h2><span class="badge">${esc(type === "table" ? where : t(`common.${type}`))}</span></div>
        ${type !== "table" ? `<p class="small muted" style="margin:4px 0 0">${esc(where)}</p>` : ""}
        <p style="font-size:20px;margin:0"><strong>${esc(statusText(o))}</strong></p>
        ${showEta ? `<p class="eta" style="margin:0">⏱️ ${esc(t(type === "delivery" ? "c.expectedDelivery" : "c.expected", { time: clock(o.ready_by) }))}</p>` : ""}
        ${o.status !== "cancelled" ? `<div class="steps" style="grid-template-columns:repeat(${order.length},1fr)">${order.map((_, i) => `<div class="${i <= step ? "on" : ""}"></div>`).join("")}</div>` : ""}
        ${o.status === "awaiting_payment" && momo ? `<div class="note stack"><p style="margin:0">${esc(t("c.payNow", { amount: rwf(o.total), code: momo }))}</p>
          <a class="btn gold full" href="${esc(momoDial(momo))}">${esc(t("c.dialMomo"))}</a></div>` : ""}
        <div class="list">${o.items.map((i) => `<div class="row between"><span>${i.qty} × ${esc((window.AM.getLang() === "rw" && i.name_rw) || i.name)}</span><span class="muted">${rwf(i.qty * i.price)}</span></div>`).join("")}
          ${o.delivery_fee ? `<div class="row between"><span>${esc(t("c.deliveryFee", { zone: o.zone_name }))}</span><span class="muted">${rwf(o.delivery_fee)}</span></div>` : ""}</div>
        <div class="row between"><strong>${esc(t("common.total"))}</strong><strong class="price">${rwf(o.total)}</strong></div>
        ${type === "table" && o.payment_method === "momo" && momo && !o.paid ? `<p class="note">${esc(t("c.momoHint", { amount: rwf(o.total), code: momo }))}</p>` : ""}
      </div>
      ${fb ? `<div class="card stack center" style="margin-top:16px">
        <h3>${esc(t("c.rate"))}</h3>
        <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" class="${n <= state.rating ? "on" : ""}" aria-label="${n}">★</button>`).join("")}</div>
        <textarea id="comment" rows="3" maxlength="1000" placeholder="${esc(t("c.comment"))}"></textarea>
        <button class="btn full" id="send-fb" ${state.rating ? "" : "disabled"}>${esc(t("c.sendFeedback"))}</button>
      </div>` : ""}
      ${o.status === "served" && o.has_feedback ? `<p class="note center" style="margin-top:16px">${esc(t("c.thanks"))}</p>` : ""}
      <p class="center muted small" style="margin-top:16px">${type === "table" ? esc(t("c.callWaiter"))
        : phone ? `<a href="tel:${esc(phone.replace(/[^\d+]/g, ""))}">${esc(t("c.callUs", { phone }))}</a>` : ""}</p>
      ${canOrder() ? `<button class="btn ghost full" id="order-more">${esc(t("c.orderMore"))}</button>` : ""}
    </section>`;
  }

  function footHTML() {
    const s = state.settings;
    const bits = [
      s.address && `${t("c.address")}: ${s.address}`,
      s.hours && `${t("c.hours")}: ${s.hours}`,
      s.phone && `${t("c.phone")}: ${s.phone}`,
    ].filter(Boolean);
    return `${bits.map(esc).join(" · ")}<br>© ${esc(s.name || "Afri Meals")}`;
  }

  // Keep what the customer typed when the screen redraws.
  function keepTyped() {
    const v = (id) => document.getElementById(id)?.value;
    if (v("note") !== undefined) state.note = v("note");
    if (v("cname") !== undefined) state.name = v("cname");
    if (v("cphone") !== undefined) state.phone = v("cphone");
    if (v("czone") !== undefined) state.zone = v("czone");
    if (v("caddr") !== undefined) state.address = v("caddr");
  }

  function render() {
    if (!state.settings.name && !state.items.length) return;
    keepTyped();
    const keepComment = document.getElementById("comment")?.value;
    const sheetScroll = document.querySelector(".sheet")?.scrollTop;
    app.innerHTML = state.view === "track"
      ? trackHTML()
      : heroHTML() + offersHTML() + menuHTML() + barHTML() + sheetHTML();
    if (keepComment && document.getElementById("comment")) document.getElementById("comment").value = keepComment;
    if (sheetScroll && document.querySelector(".sheet")) document.querySelector(".sheet").scrollTop = sheetScroll;
    document.getElementById("foot").innerHTML = footHTML();
    document.body.style.overflow = state.sheet ? "hidden" : "";
  }

  let pollTimer = null;
  async function poll() {
    clearTimeout(pollTimer);
    if (state.view !== "track" || !state.orderId) return;
    try {
      const o = await rpc("get_order", { p_id: state.orderId });
      if (o) {
        const changed = !state.order || state.order.status !== o.status || state.order.has_feedback !== o.has_feedback
          || state.order.ready_by !== o.ready_by;
        state.order = o;
        if (changed) render();
      }
    } catch { /* network blip: try again */ }
    const done = state.order && (state.order.has_feedback || state.order.status === "cancelled");
    if (!done) pollTimer = setTimeout(poll, 5000);
  }

  async function placeOrder() {
    keepTyped();
    const items = Object.entries(state.cart).map(([id, qty]) => ({ id, qty }));
    if (!online()) {
      return rpc("place_order", { p_code: code, p_items: items, p_note: state.note, p_payment: state.pay });
    }
    const del = state.otype === "delivery";
    const id = await rpc("place_online_order", {
      p_type: state.otype, p_items: items, p_note: state.note, p_payment: state.pay,
      p_name: state.name, p_phone: state.phone, p_zone: del && state.zone ? state.zone : null,
      p_address: del ? state.address : "", p_lat: del ? state.lat : null, p_lng: del ? state.lng : null,
    });
    // Remember the details so next time is faster.
    store.set("am-customer", JSON.stringify({ name: state.name, phone: state.phone, zone: state.zone, address: state.address }));
    return id;
  }

  app.addEventListener("click", async (e) => {
    const el = e.target.closest("button, [data-cat]");
    if (!el) return;
    if (el.dataset.add) { state.cart[el.dataset.add] = Math.min(50, (state.cart[el.dataset.add] || 0) + 1); render(); }
    else if (el.dataset.minus) {
      const q = (state.cart[el.dataset.minus] || 0) - 1;
      if (q <= 0) delete state.cart[el.dataset.minus]; else state.cart[el.dataset.minus] = q;
      if (!count()) state.sheet = false;
      render();
    }
    else if (el.dataset.cat) { state.cat = el.dataset.cat; render(); }
    else if (el.dataset.pay) { state.pay = el.dataset.pay; render(); }
    else if (el.dataset.otype) { keepTyped(); state.otype = el.dataset.otype; render(); }
    else if (el.dataset.star) { state.rating = Number(el.dataset.star); render(); }
    else if (el.id === "open-sheet") { state.sheet = true; render(); }
    else if (el.id === "close-sheet") { state.sheet = false; render(); }
    else if (el.id === "order-more") { state.view = "menu"; render(); window.scrollTo(0, 0); }
    else if (el.id === "geo") {
      if (!navigator.geolocation) return toast(t("c.locFail"), true);
      el.disabled = true;
      navigator.geolocation.getCurrentPosition(
        (pos) => { state.lat = pos.coords.latitude; state.lng = pos.coords.longitude; render(); },
        () => { toast(t("c.locFail"), true); el.disabled = false; },
        { enableHighAccuracy: true, timeout: 15000 });
    }
    else if (el.id === "place") {
      if (state.sending) return;
      keepTyped();
      state.sending = true; render();
      try {
        const id = await placeOrder();
        rememberOrder(id);
        Object.assign(state, { cart: {}, note: "", sheet: false, view: "track", orderId: id, order: null, rating: 0, lat: null, lng: null });
        toast(online() ? t("c.received") : t("c.sent"));
        render(); window.scrollTo(0, 0); poll();
      } catch (err) {
        toast(err.message || t("common.error"), true);
      } finally {
        state.sending = false; render();
      }
    }
    else if (el.id === "send-fb") {
      el.disabled = true;
      try {
        await rpc("submit_feedback", { p_order: state.orderId, p_rating: state.rating, p_comment: document.getElementById("comment")?.value || "" });
        state.order.has_feedback = true;
        toast(t("c.thanks"));
        render();
      } catch (err) { toast(err.message || t("common.error"), true); el.disabled = false; }
    }
  });

  app.addEventListener("change", (e) => { if (e.target.id === "czone") { state.zone = e.target.value; render(); } });
  app.addEventListener("click", (e) => { if (e.target.id === "sheet-bg") { state.sheet = false; render(); } });
  document.getElementById("brand").addEventListener("click", (e) => {
    e.preventDefault();
    if (state.view === "track") { state.view = "menu"; render(); }
    window.scrollTo(0, 0);
  });

  load();
})();
