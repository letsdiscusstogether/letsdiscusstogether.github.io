/* ============================================================
   feed-core.js — shared feed logic for index.html & following.html
   ============================================================
   v2 — image optimization + progressive loading
   ============================================================ */

(function (global) {
  "use strict";

  /* ---------- CONFIG ---------- */
  const SUPABASE_URL = "https://fnppstewlopdmxlqbfgy.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZucHBzdGV3bG9wZG14bHFiZmd5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMDg2NDMsImV4cCI6MjExMTU4NDY0M30.iqSuvD-z9unSt7BVxTzrSjXRmRYfB2lXlkY5m9F_v6k";

  const LS_CLASS = "ldt_class";
  const LS_SUBJECT = "ldt_subject";
  const PAGE_SIZE = 10;
  const IMG_QUALITY = 72;

  /* ---------- SUPABASE ---------- */
  const sb = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true }
  });

  /* ---------- STATE ---------- */
  const state = {
    mode: "foryou",              // "foryou" | "following"
    currentUser: null,
    tab: "foryou",
    filterClassId: null,
    filterSubjectId: null,
    classes: [],
    subjects: [],
    page: 0,
    loading: false,
    reachedEnd: false,
    seenIds: new Set(),
    allText: new Map(),
    myLikes: new Set(),
    mySaves: new Set(),
    cardObservers: new Map(),
    realtimeChannel: null,
    pendingNewCount: 0
  };

  /* ---------- HELPERS ---------- */
  function $(s) { return document.querySelector(s); }
  function escapeHtml(s) {
    if (!s) return "";
    return String(s).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
    }[c]));
  }
  function initials(n) {
    if (!n) return "?";
    const p = n.trim().split(/\s+/);
    return ((p[0]?.[0] || "") + (p[1]?.[0] || "")).toUpperCase() || "?";
  }
  function timeAgo(iso) {
    const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 7 * 86400) return Math.floor(s / 86400) + "d ago";
    return new Date(iso).toLocaleDateString();
  }
  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }
  function loginUrl() {
    return `login.html?next=${encodeURIComponent(location.href)}`;
  }
  function sessionId() {
    let s = sessionStorage.getItem("ldt_sid");
    if (!s) { s = crypto.randomUUID(); sessionStorage.setItem("ldt_sid", s); }
    return s;
  }

  /* ---------- IMAGE URL TRANSFORM ---------- */
  // Supabase Storage supports on-the-fly transforms if enabled.
  // We append ?width=&quality=&format=webp.
  // If URL is not from our storage, or already has a width param, return as-is.
  function transformImageUrl(url, width, quality) {
    if (!url) return url;
    try {
      const u = new URL(url);
      // Only transform Supabase storage public URLs
      if (!u.hostname.endsWith(".supabase.co")) return url;
      if (!u.pathname.startsWith("/storage/v1/object/public/")) return url;
      if (u.searchParams.has("width")) return url;
      u.searchParams.set("width", String(width));
      u.searchParams.set("quality", String(quality || IMG_QUALITY));
      u.searchParams.set("format", "webp");
      return u.toString();
    } catch {
      return url;
    }
  }

  /* ---------- AUTH ---------- */
  async function initAuth() {
    const { data: { session } } = await sb.auth.getSession();
    state.currentUser = session?.user || null;
    if (state.currentUser) {
      const [likes, saves] = await Promise.all([
        sb.from("question_likes").select("question_id").eq("user_id", state.currentUser.id),
        sb.from("saved_questions").select("question_id").eq("user_id", state.currentUser.id)
      ]);
      (likes.data || []).forEach(r => state.myLikes.add(r.question_id));
      (saves.data || []).forEach(r => state.mySaves.add(r.question_id));
    }
    return state.currentUser;
  }

  /* ---------- FILTERS ---------- */
  async function loadFilters() {
    const [c, s] = await Promise.all([
      sb.from("classes").select("id,name").order("name"),
      sb.from("subjects").select("id,name").order("name")
    ]);
    state.classes = c.data || [];
    state.subjects = s.data || [];

    const savedClass = localStorage.getItem(LS_CLASS);
    const savedSubject = localStorage.getItem(LS_SUBJECT);
    if (savedClass && savedClass !== "all") state.filterClassId = savedClass;
    if (savedSubject && savedSubject !== "all") state.filterSubjectId = savedSubject;
  }

  /* ---------- CARD HTML ---------- */
  function cardShell(q) {
    const name = q._profile?.full_name || "Anonymous";
    const avatar = q._profile?.avatar_url
      ? `<img src="${escapeHtml(transformImageUrl(q._profile.avatar_url, 80, 70))}" alt="" loading="lazy" decoding="async">`
      : initials(name);

    const metaBits = [];
    if (q._className) metaBits.push(q._className);
    if (q._subjectName) metaBits.push(q._subjectName);
    const meta = metaBits.join(" · ") || "General";

    const liked = state.myLikes.has(q.id);
    const saved = state.mySaves.has(q.id);

    return `
      <article class="post" data-id="${q.id}" data-user="${q.user_id || ""}">
        <div class="post-head">
          <a href="profile.html?id=${q.user_id || ""}" class="avatar" data-nav>${avatar}</a>
          <div class="meta">
            <div class="name">${escapeHtml(name)}</div>
            <div class="sub">${escapeHtml(meta)} <span class="dot">·</span> ${timeAgo(q.created_at)}</div>
          </div>
        </div>
        ${q.text_content ? `<div class="post-text">${escapeHtml(q.text_content)}</div>` : ""}
        <div class="post-img-slot" data-src="${q.image_url ? escapeHtml(q.image_url) : ""}"></div>
        <div class="post-actions">
          <button class="action-btn" data-action="share" data-id="${q.id}">
            <span class="ic">🔗</span><span>Share</span>
          </button>
          <button class="action-btn ${liked ? "liked" : ""}" data-action="like" data-id="${q.id}">
            <span class="ic">${liked ? "♥" : "♡"}</span><span class="cnt">${q.like_count || 0}</span>
          </button>
          <button class="action-btn ${saved ? "saved" : ""}" data-action="save" data-id="${q.id}">
            <span class="ic">${saved ? "🔖" : "📑"}</span><span>${saved ? "Saved" : "Save"}</span>
          </button>
          <a class="action-btn primary" href="discussion-room.html?q=${q.id}" data-action="discuss" data-id="${q.id}">
            <span class="ic">💬</span><span>${q.answer_count || 0}</span>
          </a>
        </div>
      </article>`;
  }

  /* ---------- PROGRESSIVE IMAGE LOAD (optimized) ---------- */
  function attachImageWhenVisible(cardEl) {
    const slot = cardEl.querySelector(".post-img-slot");
    if (!slot) return;
    const rawSrc = slot.dataset.src;
    if (!rawSrc) return;

    const io = new IntersectionObserver((entries) => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        io.disconnect();

        // Build responsive variants
        const src400 = transformImageUrl(rawSrc, 400, IMG_QUALITY);
        const src800 = transformImageUrl(rawSrc, 800, IMG_QUALITY);
        const src1200 = transformImageUrl(rawSrc, 1200, IMG_QUALITY);

        const img = document.createElement("img");
        img.className = "post-img";
        img.loading = "lazy";
        img.decoding = "async";
        img.alt = "question image";

        // If transform worked, use srcset so browser picks the best size
        if (src400 !== rawSrc) {
          img.srcset = `${src400} 400w, ${src800} 800w, ${src1200} 1200w`;
          img.sizes = "(max-width: 640px) 100vw, 640px";
          img.src = src400;
        } else {
          img.src = rawSrc;
        }

        img.addEventListener("load", () => {
          slot.innerHTML = "";
          slot.appendChild(img);
        });
        img.addEventListener("error", () => {
          // Fallback to raw URL if the transform failed
          if (img.src !== rawSrc) {
            const fb = new Image();
            fb.className = "post-img";
            fb.loading = "lazy";
            fb.decoding = "async";
            fb.alt = "question image";
            fb.src = rawSrc;
            fb.onload = () => {
              slot.innerHTML = "";
              slot.appendChild(fb);
            };
          }
        });
      });
    }, { rootMargin: "600px" });
    io.observe(slot);
  }

  /* ---------- DWELL TRACKING ---------- */
  function observeCardDwell(qid) {
    const el = document.querySelector(`.post[data-id="${qid}"]`);
    if (!el) return;

    const entry = { enteredAt: 0, io: null };
    entry.io = new IntersectionObserver((entries) => {
      const e = entries[0];
      if (e.isIntersecting) {
        entry.enteredAt = Date.now();
      } else if (entry.enteredAt > 0) {
        const dwell = Date.now() - entry.enteredAt;
        entry.enteredAt = 0;
        if (dwell > 400 && dwell < 10 * 60 * 1000) {
          const key = "ldt_viewed_" + qid;
          if (!sessionStorage.getItem(key)) {
            sessionStorage.setItem(key, "1");
            sb.rpc("record_view", {
              p_question_id: qid,
              p_dwell_ms: Math.round(dwell),
              p_session_id: sessionId()
            }).catch(() => {});
          }
        }
      }
    }, { threshold: 0.4 });
    entry.io.observe(el);
    state.cardObservers.set(qid, entry);
  }

  /* ---------- LOAD PAGE ---------- */
  async function loadPage() {
    if (state.loading || state.reachedEnd) return;
    if (state.mode === "following" && !state.currentUser) return;

    state.loading = true;
    const spinner = $("#spinner");
    if (spinner) spinner.style.display = "grid";

    const rpc = state.mode === "following" ? "feed_following" : "feed_for_you";
    const args = {
      p_user_id: state.currentUser?.id || null,
      p_class_id: state.filterClassId,
      p_subject_id: state.filterSubjectId,
      p_limit: PAGE_SIZE,
      p_offset: state.page * PAGE_SIZE
    };

    const { data, error } = await sb.rpc(rpc, args);

    if (error) {
      console.error("feed error", error);
      if (spinner) spinner.style.display = "none";
      state.loading = false;
      return;
    }

    const fresh = (data || []).filter(q => !state.seenIds.has(q.id));
    fresh.forEach(q => state.seenIds.add(q.id));

    const feed = $("#feed");
    if (fresh.length === 0) {
      state.reachedEnd = true;
      if (spinner) spinner.style.display = "none";
      if (state.page === 0) feed.innerHTML = emptyStateHtml();
      state.loading = false;
      return;
    }

    if (state.page === 0) feed.innerHTML = "";

    // Hydrate profiles
    const userIds = [...new Set(fresh.map(q => q.user_id).filter(Boolean))];
    let profileMap = {};
    if (userIds.length) {
      const { data: profs } = await sb
        .from("profiles")
        .select("id, full_name, avatar_url")
        .in("id", userIds);
      (profs || []).forEach(p => profileMap[p.id] = p);
    }

    const classMap = Object.fromEntries(state.classes.map(c => [c.id, c.name]));
    const subjectMap = Object.fromEntries(state.subjects.map(s => [s.id, s.name]));

    let html = "";
    fresh.forEach(q => {
      q._profile = profileMap[q.user_id] || { full_name: "Anonymous", avatar_url: null };
      q._className = classMap[q.class_id] || null;
      q._subjectName = subjectMap[q.subject_id] || null;
      state.allText.set(q.id, q.text_content || "");
      html += cardShell(q);
    });

    feed.insertAdjacentHTML("beforeend", html);

    // Attach observers to new cards
    fresh.forEach(q => {
      const el = feed.querySelector(`.post[data-id="${q.id}"]`);
      if (el) {
        attachImageWhenVisible(el);
        observeCardDwell(q.id);
      }
    });

    state.page++;
    if (fresh.length < PAGE_SIZE) state.reachedEnd = true;

    if (spinner) spinner.style.display = "none";
    state.loading = false;
    if (!state.reachedEnd) armSentinel();
  }

  function emptyStateHtml() {
    if (state.mode === "following") {
      return `
        <div class="empty-state">
          <div class="emoji">👥</div>
          <h3>No posts from people you follow yet</h3>
          <p>Find people to follow in the For You feed.</p>
          <p style="margin-top:14px"><a href="index.html" style="display:inline-block;padding:12px 22px;border-radius:10px;background:var(--primary);color:#fff;font-weight:700">← Go to For You</a></p>
        </div>`;
    }
    return `
      <div class="empty-state">
        <div class="emoji">🌱</div>
        <h3>No questions yet</h3>
        <p>Be the first to ask. Tap the ➕ button below.</p>
      </div>`;
  }

  let sentinelIo = null;
  function armSentinel() {
    if (sentinelIo) sentinelIo.disconnect();
    const sentinel = $("#sentinel");
    if (!sentinel) return;
    sentinelIo = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        sentinelIo.disconnect();
        loadPage();
      }
    }, { rootMargin: "400px" });
    sentinelIo.observe(sentinel);
  }

  /* ---------- DELEGATED CLICK ---------- */
  function bindFeedClicks() {
    const feed = $("#feed");
    if (!feed) return;

    feed.addEventListener("click", async (e) => {
      const actionBtn = e.target.closest("[data-action]");
      if (actionBtn) {
        e.preventDefault();
        e.stopPropagation();
        const action = actionBtn.dataset.action;
        const id = actionBtn.dataset.id;

        if (action === "share") { await handleShare(id); return; }
        if (action === "like")  { await handleLike(actionBtn, id); return; }
        if (action === "save")  { await handleSave(actionBtn, id); return; }
        return;
      }

      if (e.target.closest("[data-nav]")) return;

      const card = e.target.closest(".post");
      if (card && card.dataset.id) {
        location.href = `question-detail.html?id=${card.dataset.id}`;
      }
    });
  }

  /* ---------- ACTIONS ---------- */
  async function handleShare(id) {
    const url = `${location.origin}/question-detail.html?id=${id}`;
    const text = (state.allText.get(id) || "Check out this question").slice(0, 100);
    if (navigator.share) {
      try {
        await navigator.share({ title: "Lets Discuss Together", text, url });
        sb.rpc("record_share", { p_question_id: id, p_platform: "native" }).catch(() => {});
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
      sb.rpc("record_share", { p_question_id: id, p_platform: "copy" }).catch(() => {});
    } catch {
      prompt("Copy link:", url);
    }
  }

  async function handleLike(btn, id) {
    if (!state.currentUser) {
      toast("Sign in to like");
      setTimeout(() => { location.href = loginUrl(); }, 600);
      return;
    }
    if (btn.dataset.pending === "1") return;
    btn.dataset.pending = "1";

    const liked = state.myLikes.has(id);
    const cntEl = btn.querySelector(".cnt");
    const icEl = btn.querySelector(".ic");
    const current = parseInt(cntEl.textContent, 10) || 0;

    if (!liked) {
      state.myLikes.add(id);
      btn.classList.add("liked");
      icEl.textContent = "♥";
      cntEl.textContent = current + 1;
    } else {
      state.myLikes.delete(id);
      btn.classList.remove("liked");
      icEl.textContent = "♡";
      cntEl.textContent = Math.max(0, current - 1);
    }

    try {
      if (!liked) {
        const { error } = await sb.from("question_likes")
          .insert({ question_id: id, user_id: state.currentUser.id });
        if (error && error.code !== "23505") throw error;
      } else {
        const { error } = await sb.from("question_likes")
          .delete().eq("question_id", id).eq("user_id", state.currentUser.id);
        if (error) throw error;
      }
    } catch {
      if (!liked) {
        state.myLikes.delete(id);
        btn.classList.remove("liked");
        icEl.textContent = "♡";
        cntEl.textContent = current;
      } else {
        state.myLikes.add(id);
        btn.classList.add("liked");
        icEl.textContent = "♥";
        cntEl.textContent = current;
      }
      toast("Couldn't update like");
    } finally {
      btn.dataset.pending = "0";
    }
  }

  async function handleSave(btn, id) {
    if (!state.currentUser) {
      toast("Sign in to save");
      setTimeout(() => { location.href = loginUrl(); }, 600);
      return;
    }
    if (btn.dataset.pending === "1") return;
    btn.dataset.pending = "1";

    const saved = state.mySaves.has(id);
    const icEl = btn.querySelector(".ic");
    const labelEl = btn.querySelectorAll("span")[1];

    if (!saved) {
      state.mySaves.add(id);
      btn.classList.add("saved");
      icEl.textContent = "🔖";
      labelEl.textContent = "Saved";
    } else {
      state.mySaves.delete(id);
      btn.classList.remove("saved");
      icEl.textContent = "📑";
      labelEl.textContent = "Save";
    }

    try {
      if (!saved) {
        const { error } = await sb.from("saved_questions")
          .insert({ question_id: id, user_id: state.currentUser.id });
        if (error && error.code !== "23505") throw error;
        toast("Saved");
      } else {
        const { error } = await sb.from("saved_questions")
          .delete().eq("question_id", id).eq("user_id", state.currentUser.id);
        if (error) throw error;
        toast("Removed");
      }
    } catch {
      if (!saved) {
        state.mySaves.delete(id);
        btn.classList.remove("saved");
        icEl.textContent = "📑";
        labelEl.textContent = "Save";
      } else {
        state.mySaves.add(id);
        btn.classList.add("saved");
        icEl.textContent = "🔖";
        labelEl.textContent = "Saved";
      }
      toast("Couldn't update");
    } finally {
      btn.dataset.pending = "0";
    }
  }

  /* ---------- FILTER MODAL ---------- */
  function openFilterModal(type) {
    const isClass = type === "class";
    const list = isClass ? state.classes : state.subjects;
    const currentId = isClass ? state.filterClassId : state.filterSubjectId;

    const modalBox = document.querySelector("#modalBox");
    const backdrop = document.querySelector("#modalBackdrop");
    if (!modalBox || !backdrop) return;

    modalBox.innerHTML = `
      <h3>${isClass ? "Filter by Class" : "Filter by Subject"}
        <button id="mClose">×</button>
      </h3>
      <div class="modal-list">
        <button class="modal-item ${!currentId ? "active" : ""}" data-id="all">All</button>
        ${list.map(item => `
          <button class="modal-item ${currentId === item.id ? "active" : ""}" data-id="${item.id}">
            ${escapeHtml(item.name)}
          </button>
        `).join("")}
      </div>`;
    backdrop.classList.add("show");

    modalBox.querySelector("#mClose").onclick = () => backdrop.classList.remove("show");
    modalBox.querySelectorAll(".modal-item").forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.id === "all" ? null : btn.dataset.id;
        if (isClass) {
          state.filterClassId = id;
          localStorage.setItem(LS_CLASS, id || "all");
        } else {
          state.filterSubjectId = id;
          localStorage.setItem(LS_SUBJECT, id || "all");
        }
        syncFilterChip(type);
        backdrop.classList.remove("show");
        resetAndReload();
      };
    });
  }

  function syncFilterChip(type) {
    if (type === "class") {
      const name = state.filterClassId
        ? state.classes.find(c => c.id === state.filterClassId)?.name || "All"
        : "All";
      const chip = $("#chipClass");
      if (chip) {
        chip.textContent = `Class: ${name}`;
        chip.classList.toggle("active", !!state.filterClassId);
      }
    } else {
      const name = state.filterSubjectId
        ? state.subjects.find(s => s.id === state.filterSubjectId)?.name || "All"
        : "All";
      const chip = $("#chipSubject");
      if (chip) {
        chip.textContent = `Subject: ${name}`;
        chip.classList.toggle("active", !!state.filterSubjectId);
      }
    }
  }

  /* ---------- RESET ---------- */
  function resetAndReload() {
    state.cardObservers.forEach(o => o.io?.disconnect());
    state.cardObservers.clear();
    state.page = 0;
    state.reachedEnd = false;
    state.seenIds.clear();
    state.allText.clear();
    const feed = $("#feed");
    if (feed) feed.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
    hideNewPill();
    loadPage();
  }

  /* ---------- REALTIME ---------- */
  function subscribeRealtime() {
    if (state.realtimeChannel) return;
    state.realtimeChannel = sb
      .channel("feed-new-questions-" + state.mode)
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "questions" },
        () => {
          state.pendingNewCount++;
          showNewPill(state.pendingNewCount);
        })
      .subscribe();
  }

  function showNewPill(n) {
    const pill = $("#newPill");
    if (!pill) return;
    pill.textContent = `↑ ${n} new question${n > 1 ? "s" : ""}`;
    pill.classList.add("show");
  }
  function hideNewPill() {
    const pill = $("#newPill");
    if (pill) pill.classList.remove("show");
    state.pendingNewCount = 0;
  }

  /* ---------- PUBLIC API ---------- */
  global.FeedCore = {
    sb,
    state,
    initAuth,
    loadFilters,
    loadPage,
    resetAndReload,
    bindFeedClicks,
    subscribeRealtime,
    openFilterModal,
    syncFilterChip,
    hideNewPill,
    transformImageUrl,
    init(options) {
      state.mode = options.mode;
      state.tab = options.mode;
    }
  };
})(window);
