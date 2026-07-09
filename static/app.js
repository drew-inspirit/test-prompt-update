const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch (_) {}
    throw new Error(detail);
  }
  return res.json();
}

function esc(s) {
  if (s == null) return "";
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const fmtNum = (n) => (n == null ? "—" : n.toLocaleString());
function fmtCap(n) {
  if (n == null) return "—";
  const units = [["T", 1e12], ["B", 1e9], ["M", 1e6], ["K", 1e3]];
  for (const [u, v] of units) if (Math.abs(n) >= v) return "$" + (n / v).toFixed(2) + u;
  return "$" + n;
}
const sClass = (s) => ({ Positive: "pos", Negative: "neg", Neutral: "neu" }[s] || "neu");

/* ---------------- Tabs ---------------- */
$$(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    $$(".tab").forEach((b) => b.classList.remove("active"));
    $$(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $("#" + btn.dataset.tab).classList.add("active");
  });
});

/* ---------------- Trading Floor ---------------- */
async function loadOverview() {
  const data = await api("/api/overview");
  const s = data.summary;
  $("#total-posts").textContent = fmtNum(s.total);

  const cards = [
    { key: "Positive", cls: "pos", emoji: "🚀" },
    { key: "Negative", cls: "neg", emoji: "💀" },
    { key: "Neutral", cls: "neu", emoji: "📰" },
  ];
  $("#sentiment-cards").innerHTML = cards
    .map((c) => {
      const d = s[c.key];
      return `<div class="stat-card ${c.cls}">
        <div class="studs"><i></i><i></i></div>
        <h3>${c.emoji} ${c.key}</h3>
        <div class="big">${fmtNum(d.count)}</div>
        <div class="pct">${d.pct}% of posts</div>
      </div>`;
    })
    .join("");

  const bar = $("#mood-bar");
  bar.innerHTML = cards
    .map((c) => {
      const pct = s[c.key].pct;
      return pct > 0
        ? `<div class="seg ${c.cls}" style="width:${pct}%">${pct >= 8 ? pct + "%" : ""}</div>`
        : "";
    })
    .join("");

  renderLeaderboard(data.top_tickers);
}

function renderLeaderboard(tickers) {
  const el = $("#leaderboard-list");
  if (!tickers || !tickers.length) {
    el.innerHTML = `<div class="brick-card">No tickers found in the labeled posts.</div>`;
    return;
  }
  el.innerHTML = tickers
    .map((t, i) => {
      const seg = (cls, pct) => (pct > 0 ? `<div class="seg ${cls}" style="width:${pct}%"></div>` : "");
      return `<div class="rank-row">
        <div class="rank-num">${i + 1}</div>
        <div class="rank-info">
          <div class="tk">$${esc(t.ticker)}</div>
          <div class="meta">${fmtNum(t.mention_count)} mentions · avg score ${fmtNum(t.avg_score)}</div>
          <div class="rank-bar">
            ${seg("pos", t.positive_pct)}${seg("neg", t.negative_pct)}${seg("neu", t.neutral_pct)}
          </div>
        </div>
        <div class="rank-right">
          <div class="mentions">${fmtNum(t.mention_count)}🔥</div>
          <span class="badge ${sClass(t.dominant_sentiment)}">${esc(t.dominant_sentiment)}</span>
        </div>
      </div>`;
    })
    .join("");
}

/* ---------------- Classifier ---------------- */
async function loadExamples() {
  const data = await api("/api/examples");
  $("#examples").innerHTML = data.examples
    .map(
      (ex) => `<div class="chip ${sClass(ex.expected)}" data-text="${encodeURIComponent(ex.title)}" data-flair="${esc(ex.flair || "")}">
        <div class="chip-flair">${esc(ex.flair || "no flair")}</div>
        <div class="chip-text">${esc(ex.title)}</div>
      </div>`
    )
    .join("");
  $$(".chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      $("#post-text").value = decodeURIComponent(chip.dataset.text);
      $("#post-flair").value = chip.dataset.flair || "";
      runClassify();
    })
  );
}

async function runClassify() {
  const text = $("#post-text").value.trim();
  const flair = $("#post-flair").value;
  const box = $("#classify-result");
  if (!text) {
    box.classList.remove("hidden");
    box.innerHTML = `<div class="error-note">Please enter some post text first.</div>`;
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = `<div class="loading-inline"><div class="spinner"></div> Consulting the model…</div>`;
  $("#classify-btn").disabled = true;
  try {
    const r = await api("/api/classify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, flair: flair || null }),
    });
    const cls = sClass(r.sentiment);
    const method = r.method === "rules_based" ? "Rules-based (flair)" : "AI judge (LLM)";
    box.innerHTML = `
      <div class="verdict ${cls}">${esc(r.sentiment)}<small>${esc(r.confidence)} confidence</small></div>
      <div class="result-meta">
        <div class="kv"><b>Method:</b> ${method}</div>
        <div class="kv"><b>Ticker:</b> ${r.ticker ? "$" + esc(r.ticker) : "none detected"}</div>
        <div class="kv"><span class="tag">${cls === "pos" ? "🚀 bullish" : cls === "neg" ? "💀 bearish" : "📰 neutral"}</span></div>
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="error-note">${esc(e.message)}</div>`;
  } finally {
    $("#classify-btn").disabled = false;
  }
}
$("#classify-btn").addEventListener("click", runClassify);

/* ---------------- Stock Explorer ---------------- */
let priceChart = null;

async function loadQuickTickers() {
  const data = await api("/api/ticker-prices");
  $("#quick-tickers").innerHTML = data.tickers
    .map((t) => `<button class="qt-btn" data-tk="${t.ticker}">$${t.ticker}</button>`)
    .join("");
  $$(".qt-btn").forEach((b) =>
    b.addEventListener("click", () => {
      $("#ticker-input").value = b.dataset.tk;
      lookupStock(b.dataset.tk);
    })
  );
}

async function lookupStock(ticker) {
  ticker = (ticker || $("#ticker-input").value).trim();
  const box = $("#stock-result");
  if (!ticker) {
    box.innerHTML = `<div class="error-note">Enter a ticker symbol.</div>`;
    return;
  }
  box.innerHTML = `<div class="brick-card"><div class="loading-inline"><div class="spinner"></div> Fetching ${ticker.toUpperCase()}…</div></div>`;
  try {
    const data = await api(`/api/stock/${encodeURIComponent(ticker)}`);
    const info = data.info;
    const up = (info.price_change_pct || 0) >= 0;
    box.innerHTML = `<div class="brick-card">
      <div class="stock-head">
        <div class="stock-name">
          <h3>$${esc(info.ticker)}</h3>
          <div class="sub">${esc(info.name || "")} ${info.sector && info.sector !== "Unknown" ? "· " + esc(info.sector) : ""}</div>
        </div>
        <div class="price-block">
          <div class="price">$${fmtNum(info.current_price)}</div>
          <div class="chg ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${Math.abs(info.price_change_pct || 0)}%</div>
        </div>
      </div>
      <div class="stock-stats">
        <div class="cell"><div class="lbl">Market Cap</div><div class="val">${fmtCap(info.market_cap)}</div></div>
        <div class="cell"><div class="lbl">52wk High</div><div class="val">$${fmtNum(info.week_52_high)}</div></div>
        <div class="cell"><div class="lbl">52wk Low</div><div class="val">$${fmtNum(info.week_52_low)}</div></div>
        <div class="cell"><div class="lbl">Prev Close</div><div class="val">$${fmtNum(info.previous_close)}</div></div>
      </div>
      ${data.history.length ? '<div class="chart-wrap"><canvas id="price-chart"></canvas></div>' : '<p class="src-note">No live price history available for this ticker.</p>'}
      ${info.description ? `<p class="src-note">${esc(info.description)}</p>` : ""}
      <p class="src-note">Data source: ${info.source === "snapshot" ? "bundled snapshot (live lookup unavailable)" : "live via yfinance"}.</p>
    </div>`;

    if (data.history.length) drawChart(data.history, up);
  } catch (e) {
    box.innerHTML = `<div class="error-note">${esc(e.message)}</div>`;
  }
}

function drawChart(history, up) {
  const ctx = $("#price-chart");
  if (priceChart) priceChart.destroy();
  const color = up ? "#237841" : "#e3000b";
  priceChart = new Chart(ctx, {
    type: "line",
    data: {
      labels: history.map((h) => h.date),
      datasets: [
        {
          label: "Close",
          data: history.map((h) => h.close),
          borderColor: color,
          backgroundColor: color + "22",
          fill: true,
          tension: 0.25,
          pointRadius: 0,
          borderWidth: 3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { maxTicksLimit: 8, color: "#6b7a86" }, grid: { display: false } },
        y: { ticks: { color: "#6b7a86", callback: (v) => "$" + v }, grid: { color: "#eef1f4" } },
      },
    },
  });
}
$("#lookup-btn").addEventListener("click", () => lookupStock());
$("#ticker-input").addEventListener("keydown", (e) => { if (e.key === "Enter") lookupStock(); });

/* ---------------- Boot ---------------- */
(async function boot() {
  try {
    await Promise.all([loadOverview(), loadExamples(), loadQuickTickers()]);
  } catch (e) {
    console.error("boot error", e);
  }
})();
