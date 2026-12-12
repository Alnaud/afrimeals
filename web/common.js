// Shared helpers for every Afri Meals screen.
(function () {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.AFRIMEALS_CONFIG;
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } },
  };

  let lang = store.get("am-lang") === "en" ? "en" : "rw";

  function t(key, vars) {
    const dict = window.AM_I18N[lang] || {};
    let s = dict[key] ?? window.AM_I18N.en[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
    return s;
  }

  function setLang(next) {
    lang = next;
    store.set("am-lang", next);
    document.documentElement.lang = next;
    window.dispatchEvent(new Event("am-lang"));
  }

  // Pick the right-language field from a row (name_en / name_rw, …).
  function pick(row, field) {
    const rw = row[`${field}_rw`];
    return lang === "rw" && rw ? rw : row[`${field}_en`] ?? "";
  }

  const rwf = (n) => `RWF ${Number(n || 0).toLocaleString("en-US")}`;

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Only allow images we expect: our own files, https links, or inline photos.
  function safeImg(src) {
    const s = String(src || "");
    if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
    if (/^https:\/\//.test(s) || /^images\/[\w.-]+$/.test(s)) return s;
    return "images/dish.svg";
  }

  function timeAgo(iso) {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 1 ? t("time.now") : t("time.min", { n: m });
  }

  function toast(msg, isErr = false) {
    let el = document.getElementById("toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = `toast show${isErr ? " err" : ""}`;
    clearTimeout(el._t);
    el._t = setTimeout(() => (el.className = "toast"), 3200);
  }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw new Error(error.message);
    return data;
  }

  // Shrink a photo in the browser so it can be stored with the menu item.
  function resizeImage(file, max = 720) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        let q = 0.8, out = c.toDataURL("image/jpeg", q);
        while (out.length > 280000 && q > 0.4) { q -= 0.1; out = c.toDataURL("image/jpeg", q); }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  function langToggle(el) {
    const render = () => {
      el.innerHTML = `<button type="button" class="lang ${lang === "rw" ? "on" : ""}" data-l="rw">RW</button><button type="button" class="lang ${lang === "en" ? "on" : ""}" data-l="en">EN</button>`;
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-l]");
      if (b) setLang(b.dataset.l);
    });
    window.addEventListener("am-lang", render);
    render();
  }

  document.documentElement.lang = lang;
  window.AM = { sb, t, setLang, getLang: () => lang, pick, rwf, esc, safeImg, timeAgo, toast, rpc, store, resizeImage, langToggle };
})();
