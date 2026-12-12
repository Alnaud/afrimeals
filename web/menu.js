// Customer screen: welcome, offers, menu, order, live status, feedback.
(function () {
  const { sb, t, pick, rwf, esc, safeImg, toast, rpc, store, langToggle } = window.AM;
  const app = document.getElementById("app");
  const code = new URLSearchParams(location.search).get("t") || "";

  const state = {
    table: null,          // table number, or 0 if the code is invalid, null if no code
    settings: {},
    categories: [],
    items: [],
    offers: [],
    cat: "all",
    cart: {},             // itemId -> qty
    note: "",
    pay: "counter",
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
    const recent = myOrders().find((o) => Date.now() - o.at < 3 * 3600_000);
    if (recent) { state.orderId = recent.id; state.view = "track"; poll(); }
    render();
  }

  const count = () => Object.values(state.cart).reduce((a, b) => a + b, 0);
  const total = () =>
    Object.entries(state.cart).reduce((s, [id, q]) => {
      const it = state.items.find((i) => i.id === id);
      return s + (it ? it.price * q : 0);
    }, 0);
  const canOrder = () => !!state.table;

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
    return `<section class="wrap" style="margin-top:24px">
      <h2>${esc(t("c.menu"))}</h2>
      ${state.table === null ? `<p class="note">${esc(t("c.noTable"))}</p>` : ""}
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
      <span>${esc(t("c.viewOrder", { n: count() }))}</span><span>${rwf(total())}</span></button></div>`;
  }

  function sheetHTML() {
    if (!state.sheet) return "";
    const lines = Object.entries(state.cart).map(([id, q]) => ({ it: state.items.find((i) => i.id === id), q })).filter((l) => l.it);
    const momo = state.settings.momo_code;
    return `<div class="sheet-bg" id="sheet-bg"><div class="sheet stack" role="dialog" aria-modal="true" aria-label="${esc(t("c.yourOrder"))}">
      <div class="row between"><h2 style="margin:0">${esc(t("c.yourOrder"))}</h2><button class="btn ghost sm" id="close-sheet">✕</button></div>
      <p class="muted small">${esc(t("common.table", { n: state.table }))}</p>
      ${lines.length ? `<div class="list">${lines.map((l) => `
        <div class="row between"><span class="grow">${esc(pick(l.it, "name"))}<br><span class="small muted">${rwf(l.it.price)}</span></span>${qtyControl(l.it.id)}</div>`).join("")}</div>`
        : `<p class="muted">${esc(t("c.empty"))}</p>`}
      <label class="field">${esc(t("c.note"))}
        <textarea id="note" rows="2" maxlength="300" placeholder="${esc(t("c.notePh"))}">${esc(state.note)}</textarea></label>
      <div class="field"><span>${esc(t("c.pay"))}</span>
        <div class="choice">
          <button type="button" class="${state.pay === "counter" ? "on" : ""}" data-pay="counter">💵 ${esc(t("c.payCounter"))}</button>
          ${momo ? `<button type="button" class="${state.pay === "momo" ? "on" : ""}" data-pay="momo">📱 ${esc(t("c.payMomo"))}</button>` : ""}
        </div></div>
      ${state.pay === "momo" && momo ? `<p class="note">${esc(t("c.momoHint", { amount: rwf(total()), code: momo }))}</p>` : ""}
      <div class="row between"><strong>${esc(t("common.total"))}</strong><strong class="price" style="font-size:22px">${rwf(total())}</strong></div>
      <button class="btn full" id="place" ${!lines.length || state.sending ? "disabled" : ""}>${esc(state.sending ? t("c.sending") : t("c.place"))}</button>
    </div></div>`;
  }

  function trackHTML() {
    const o = state.order;
    if (!o) return `<div class="wrap" style="margin-top:24px"><p class="muted">${esc(t("common.loading"))}</p></div>`;
    const order = ["new", "preparing", "ready", "served"];
    const step = order.indexOf(o.status);
    const fb = o.status === "served" && !o.has_feedback;
    return `<section class="wrap" style="margin-top:24px">
      <div class="card stack">
        <div class="row between"><h2 style="margin:0">${esc(t("c.trackTitle"))}</h2><span class="badge">${esc(t("common.table", { n: o.table_no }))}</span></div>
        <p style="font-size:20px;margin:0"><strong>${esc(t(`c.status.${o.status}`))}</strong></p>
        ${o.status !== "cancelled" ? `<div class="steps">${order.map((_, i) => `<div class="${i <= step ? "on" : ""}"></div>`).join("")}</div>` : ""}
        <div class="list">${o.items.map((i) => `<div class="row between"><span>${i.qty} × ${esc((window.AM.getLang() === "rw" && i.name_rw) || i.name)}</span><span class="muted">${rwf(i.qty * i.price)}</span></div>`).join("")}</div>
        <div class="row between"><strong>${esc(t("common.total"))}</strong><strong class="price">${rwf(o.total)}</strong></div>
        ${o.payment_method === "momo" && state.settings.momo_code && !o.paid ? `<p class="note">${esc(t("c.momoHint", { amount: rwf(o.total), code: state.settings.momo_code }))}</p>` : ""}
      </div>
      ${fb ? `<div class="card stack center" style="margin-top:16px">
        <h3>${esc(t("c.rate"))}</h3>
        <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" class="${n <= state.rating ? "on" : ""}" aria-label="${n}">★</button>`).join("")}</div>
        <textarea id="comment" rows="3" maxlength="1000" placeholder="${esc(t("c.comment"))}"></textarea>
        <button class="btn full" id="send-fb" ${state.rating ? "" : "disabled"}>${esc(t("c.sendFeedback"))}</button>
      </div>` : ""}
      ${o.status === "served" && o.has_feedback ? `<p class="note center" style="margin-top:16px">${esc(t("c.thanks"))}</p>` : ""}
      <p class="center muted small" style="margin-top:16px">${esc(t("c.callWaiter"))}</p>
      ${state.table ? `<button class="btn ghost full" id="order-more">${esc(t("c.orderMore"))}</button>` : ""}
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

  function render() {
    if (!state.settings.name && !state.items.length) return;
    const keepNote = document.getElementById("note");
    if (keepNote) state.note = keepNote.value;
    const keepComment = document.getElementById("comment")?.value;
    app.innerHTML = state.view === "track"
      ? trackHTML()
      : heroHTML() + offersHTML() + menuHTML() + barHTML() + sheetHTML();
    if (keepComment && document.getElementById("comment")) document.getElementById("comment").value = keepComment;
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
        const changed = !state.order || state.order.status !== o.status || state.order.has_feedback !== o.has_feedback;
        state.order = o;
        if (changed) render();
      }
    } catch { /* network blip: try again */ }
    const done = state.order && (state.order.has_feedback || state.order.status === "cancelled");
    if (!done) pollTimer = setTimeout(poll, 5000);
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
    else if (el.dataset.star) { state.rating = Number(el.dataset.star); render(); }
    else if (el.id === "open-sheet") { state.sheet = true; render(); }
    else if (el.id === "close-sheet") { state.sheet = false; render(); }
    else if (el.id === "order-more") { state.view = "menu"; render(); window.scrollTo(0, 0); }
    else if (el.id === "place") {
      if (state.sending) return;
      state.note = document.getElementById("note")?.value || "";
      state.sending = true; render();
      try {
        const items = Object.entries(state.cart).map(([id, qty]) => ({ id, qty }));
        const id = await rpc("place_order", { p_code: code, p_items: items, p_note: state.note, p_payment: state.pay });
        rememberOrder(id);
        Object.assign(state, { cart: {}, note: "", sheet: false, view: "track", orderId: id, order: null, rating: 0 });
        toast(t("c.sent"));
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

  app.addEventListener("click", (e) => { if (e.target.id === "sheet-bg") { state.sheet = false; render(); } });
  document.getElementById("brand").addEventListener("click", (e) => {
    e.preventDefault();
    if (state.view === "track") { state.view = "menu"; render(); }
    window.scrollTo(0, 0);
  });

  load();
})();
