const els = {
  activePlayer: document.querySelector("#active-player"),
  adminBox: document.querySelector("#admin-box"),
  filter: document.querySelector("#filter"),
  leaderboard: document.querySelector("#leaderboard"),
  loginBox: document.querySelector("#login-box"),
  matchList: document.querySelector("#match-list"),
  notice: document.querySelector("#notice"),
  refresh: document.querySelector("#refresh"),
  search: document.querySelector("#search"),
  serverTime: document.querySelector("#server-time"),
  syncPill: document.querySelector("#sync-pill"),
};

const app = {
  state: null,
  player: JSON.parse(localStorage.getItem("wc26.player") || "null"),
  token: localStorage.getItem("wc26.token") || "",
  adminToken: localStorage.getItem("wc26.adminToken") || "",
};

const formatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatDate(iso) {
  if (!iso) return "";
  return formatter.format(new Date(iso));
}

function formatNumber(value) {
  if (value === null || value === undefined) return "-";
  return Number(value).toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function factorFor(match, bet) {
  if (!bet || match.net === null || match.net === undefined) return null;
  const net = bet.pickTeam === match.handicapTeam ? match.net : -match.net;
  if (net >= 0.5) return 1;
  if (net === 0.25) return 0.5;
  if (net === 0) return 0;
  if (net === -0.25) return -0.5;
  return -1;
}

function factorLabel(factor) {
  if (factor === 1) return "Thắng cả";
  if (factor === 0.5) return "Thắng 1/2";
  if (factor === 0) return "Hòa";
  if (factor === -0.5) return "Thua 1/2";
  if (factor === -1) return "Thua cả";
  return "Chưa chấm";
}

function factorClass(factor) {
  if (factor > 0) return "win";
  if (factor < 0) return "loss";
  if (factor === 0) return "draw";
  return "muted";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: options.body ? { "content-type": "application/json" } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function showNotice(message, tone = "warn") {
  els.notice.textContent = message;
  els.notice.hidden = false;
  els.notice.dataset.tone = tone;
  window.clearTimeout(showNotice.timer);
  showNotice.timer = window.setTimeout(() => {
    els.notice.hidden = true;
  }, 4200);
}

async function loadState() {
  app.state = await api("/api/state");
  render();
}

function renderSession() {
  const player = app.player && app.state.players.find((item) => item.id === app.player.id);
  if (app.player && !player) {
    app.token = "";
    app.player = null;
    localStorage.removeItem("wc26.token");
    localStorage.removeItem("wc26.player");
  }

  if (player) {
    els.activePlayer.textContent = player.name;
    els.activePlayer.className = "pill open";
  } else {
    els.activePlayer.textContent = "Chưa đăng nhập";
    els.activePlayer.className = "pill muted";
  }

  const sync = app.state.sync;
  if (sync.enabled && !sync.lastError) {
    els.syncPill.textContent = sync.lastSyncAt ? `Đồng bộ ${formatDate(sync.lastSyncAt)}` : "Đồng bộ sẵn sàng";
    els.syncPill.className = "pill open";
  } else if (sync.enabled && sync.lastError) {
    els.syncPill.textContent = "Đồng bộ lỗi";
    els.syncPill.className = "pill warn";
  } else {
    els.syncPill.textContent = "Đồng bộ tắt";
    els.syncPill.className = "pill muted";
  }

  els.serverTime.textContent = formatDate(app.state.serverTime);
}

function renderLogin() {
  if (app.player) {
    const player = app.state.players.find((item) => item.id === app.player.id);
    els.loginBox.innerHTML = `
      <div>
        <div class="leader-name">${esc(player?.name || app.player.name)}</div>
      </div>
      <label>
        <span>Tên của bạn</span>
        <input id="profile-name" value="${esc(player?.name || app.player.name)}" maxlength="32" />
      </label>
      <div class="inline-row">
        <button type="button" data-action="save-profile">Lưu tên</button>
        <button class="secondary" type="button" data-action="logout">Đăng xuất</button>
      </div>
    `;
    return;
  }

  els.loginBox.innerHTML = `
    <label>
      <span>Tên của bạn</span>
      <input id="login-name" maxlength="32" autocomplete="name" placeholder="Nhập tên để đăng nhập" />
    </label>
    <label>
      <span>PIN</span>
      <input id="login-pin" type="password" autocomplete="current-password" placeholder="Bỏ trống nếu chưa đặt" />
    </label>
    <button type="button" data-action="login">Đăng nhập</button>
  `;
}

function renderLeaderboard() {
  if (!app.state.leaderboard.length) {
    els.leaderboard.innerHTML = '<div class="empty">Chưa có người chơi nào đăng nhập</div>';
    return;
  }
  els.leaderboard.innerHTML = app.state.leaderboard
    .map((row) => {
      const netClass = row.netCans > 0 ? "positive" : row.netCans < 0 ? "negative" : "";
      return `
        <div class="leader-row">
          <div class="rank">${row.rank}</div>
          <div>
            <div class="leader-name">${esc(row.name)}</div>
            <div class="leader-sub">${row.matches} trận chấm / ${row.cansPlaced} lon đặt</div>
          </div>
          <div class="net ${netClass}">${formatNumber(row.netCans)}</div>
        </div>
      `;
    })
    .join("");
}

function renderAdmin() {
  if (!app.adminToken) {
    els.adminBox.innerHTML = `
      <label>
        <span>PIN quản trị</span>
        <input id="admin-pin" type="password" autocomplete="current-password" placeholder="Nhập PIN" />
      </label>
      <button type="button" data-action="admin-login">Mở quản trị</button>
    `;
    return;
  }

  const remoteUrl = app.state.sync.remoteUrl || "";
  const playerRows = app.state.players.length
    ? app.state.players
        .map(
          (player) => `
        <div class="inline-row">
          <label>
            <span>Tên đăng nhập</span>
            <input data-player-name="${esc(player.id)}" value="${esc(player.name)}" maxlength="32" />
          </label>
          <button class="secondary" type="button" data-action="rename-player" data-player="${esc(player.id)}">Lưu</button>
        </div>
      `,
        )
        .join("")
    : '<div class="empty">Chưa có người chơi nào đăng nhập</div>';

  els.adminBox.innerHTML = `
    <label>
      <span>Địa chỉ đồng bộ</span>
      <input id="sync-url" value="${esc(remoteUrl)}" placeholder="https://server-cua-nhom.example.com" />
    </label>
    <div class="inline-row">
      <button type="button" data-action="save-sync">Lưu đồng bộ</button>
      <button class="secondary" type="button" data-action="run-sync">Đồng bộ ngay</button>
    </div>
    <div class="leader-sub">${app.state.sync.opCount} thay đổi</div>
    <h3>Người chơi đã đăng nhập</h3>
    ${playerRows}
    <button class="secondary" type="button" data-action="admin-logout">Đóng quản trị</button>
  `;
}

function filteredMatches() {
  const filter = els.filter.value;
  const query = els.search.value.trim().toLowerCase();
  const playerId = app.player?.id;

  return app.state.matches.filter((match) => {
    if (filter === "open" && match.locked) return false;
    if (filter === "locked" && !match.locked) return false;
    if (filter === "scored" && !match.hasResult) return false;
    if (filter === "mine" && (!playerId || !match.bets[playerId])) return false;

    if (query) {
      const haystack = [
        match.matchNo,
        match.stage,
        match.venue,
        match.homeTeam,
        match.awayTeam,
        match.handicapTeam,
        match.oddsLabel,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function renderBetControls(match) {
  if (!app.player) {
    return '<div class="meta">Đăng nhập để đặt cược</div>';
  }
  const bet = match.bets[app.player.id];
  const factor = factorFor(match, bet);
  const disabled = match.locked || !match.hasOdds || !match.homeTeam || !match.awayTeam;
  const options = [match.homeTeam, match.awayTeam]
    .map((team) => `<option value="${esc(team)}" ${bet?.pickTeam === team ? "selected" : ""}>${esc(team)}</option>`)
    .join("");
  const cansOptions = [1, 2, 3, 4]
    .map((cans) => `<option value="${cans}" ${Number(bet?.cans || 1) === cans ? "selected" : ""}>${cans}</option>`)
    .join("");

  return `
    <div class="bet-row">
      <label>
        <span>Đội</span>
        <select data-pick="${esc(match.id)}" ${disabled ? "disabled" : ""}>${options}</select>
      </label>
      <label>
        <span>Lon</span>
        <select data-cans="${esc(match.id)}" ${disabled ? "disabled" : ""}>${cansOptions}</select>
      </label>
      <button type="button" data-action="save-bet" data-match="${esc(match.id)}" ${disabled ? "disabled" : ""}>Lưu</button>
      <button class="secondary" type="button" data-action="clear-bet" data-match="${esc(match.id)}" ${disabled || !bet ? "disabled" : ""}>Xóa</button>
    </div>
    ${
      bet
        ? `<span class="pill ${factorClass(factor)}">${esc(bet.pickTeam)} / ${bet.cans} lon / ${factorLabel(factor)}</span>`
        : ""
    }
  `;
}

function renderAdminControls(match) {
  if (!app.adminToken) return "";
  const teamOptions = [match.homeTeam, match.awayTeam]
    .filter(Boolean)
    .map((team) => `<option value="${esc(team)}" ${match.handicapTeam === team ? "selected" : ""}>${esc(team)}</option>`)
    .join("");
  const locked = match.locked;
  const oddsDisabled = locked || !match.homeTeam || !match.awayTeam;
  return `
    <div class="admin-controls">
      <div class="team-edit-row">
        <label>
          <span>Đội nhà</span>
          <input data-home-team="${esc(match.id)}" value="${esc(match.homeTeam)}" ${locked ? "disabled" : ""} />
        </label>
        <label>
          <span>Đội khách</span>
          <input data-away-team="${esc(match.id)}" value="${esc(match.awayTeam)}" ${locked ? "disabled" : ""} />
        </label>
        <button class="secondary" type="button" data-action="save-match" data-match="${esc(match.id)}" ${locked ? "disabled" : ""}>Lưu đội</button>
      </div>
      <div class="admin-row">
        <label>
          <span>Đội chấp</span>
          <select data-admin-handicap="${esc(match.id)}" ${oddsDisabled ? "disabled" : ""}>${teamOptions}</select>
        </label>
        <label>
          <span>Kèo</span>
          <input data-admin-line="${esc(match.id)}" type="number" min="0" step="0.25" value="${esc(match.line ?? "")}" ${oddsDisabled ? "disabled" : ""} />
        </label>
        <button class="secondary" type="button" data-action="save-odds" data-match="${esc(match.id)}" ${oddsDisabled ? "disabled" : ""}>Lưu kèo</button>
      </div>
      <div class="score-row">
        <label>
          <span>BT nhà</span>
          <input data-home-score="${esc(match.id)}" type="number" min="0" step="1" value="${esc(match.homeScore ?? "")}" />
        </label>
        <label>
          <span>BT khách</span>
          <input data-away-score="${esc(match.id)}" type="number" min="0" step="1" value="${esc(match.awayScore ?? "")}" />
        </label>
        <button class="secondary" type="button" data-action="save-result" data-match="${esc(match.id)}">Lưu tỉ số</button>
      </div>
    </div>
  `;
}

function renderBetSummary(match) {
  const entries = Object.entries(match.bets || {});
  if (!entries.length) return '<span class="meta">Chưa có ai đặt</span>';
  if (!match.locked && !match.hasResult) {
    const mine = app.player ? match.bets[app.player.id] : null;
    return `<span class="meta">${entries.length} người đã đặt${mine ? `, bạn chọn ${esc(mine.pickTeam)}` : ""}</span>`;
  }
  return entries
    .map(([playerId, bet]) => {
      const player = app.state.players.find((item) => item.id === playerId);
      const factor = factorFor(match, bet);
      return `<span class="bet-chip">${esc(player?.name || "Người chơi")}: ${esc(bet.pickTeam)} / ${bet.cans} / ${factorLabel(factor)}</span>`;
    })
    .join("");
}

function renderMatches() {
  const matches = filteredMatches();
  if (!matches.length) {
    els.matchList.innerHTML = '<div class="empty">Không có trận phù hợp</div>';
    return;
  }

  els.matchList.innerHTML = matches
    .map((match) => {
      const statusClass = match.hasResult ? "scored" : match.locked ? "locked" : "open";
      const statusLabel = match.hasResult ? "Có kết quả" : match.locked ? "Đã khóa" : "Đang mở";
      return `
        <article class="match-card">
          <div class="match-main">
            <div class="match-top">
              <div>
                <div class="match-id">#${match.matchNo} - ${esc(match.stage)}</div>
                <div class="meta">${formatDate(match.kickoffAt)} - ${esc(match.venue)}</div>
              </div>
              <span class="pill ${statusClass}">${statusLabel}</span>
            </div>
            <div class="teams">
              <div class="team-line">
                <span class="team-name">${esc(match.homeTeam)}</span>
                <span class="score">${match.homeScore ?? ""}</span>
              </div>
              <div class="team-line">
                <span class="team-name">${esc(match.awayTeam)}</span>
                <span class="score">${match.awayScore ?? ""}</span>
              </div>
            </div>
            <div class="match-tags">
              <span class="pill ${match.hasOdds ? "open" : "warn"}">${esc(match.oddsLabel)}</span>
              ${match.resultLabel ? `<span class="pill scored">${esc(match.resultLabel)}</span>` : ""}
            </div>
          </div>
          <div class="match-actions">
            ${renderBetControls(match)}
            <div class="bet-summary">${renderBetSummary(match)}</div>
            ${renderAdminControls(match)}
          </div>
        </article>
      `;
    })
    .join("");
}

function render() {
  if (!app.state) return;
  renderSession();
  renderLogin();
  renderLeaderboard();
  renderAdmin();
  renderMatches();
}

async function handleClick(event) {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;

  try {
    if (action === "refresh") {
      await loadState();
      showNotice("Đã cập nhật", "ok");
    } else if (action === "login") {
      const pin = document.querySelector("#login-pin").value;
      const name = document.querySelector("#login-name").value;
      const data = await api("/api/login", { method: "POST", body: { pin, name } });
      app.token = data.token;
      app.player = data.player;
      app.state = data.state;
      localStorage.setItem("wc26.token", app.token);
      localStorage.setItem("wc26.player", JSON.stringify(app.player));
      render();
    } else if (action === "save-profile") {
      const name = document.querySelector("#profile-name").value;
      const data = await api("/api/player/profile", { method: "POST", body: { token: app.token, name } });
      app.player = data.player;
      app.state = data.state;
      localStorage.setItem("wc26.player", JSON.stringify(app.player));
      render();
      showNotice("Đã lưu tên", "ok");
    } else if (action === "logout") {
      app.token = "";
      app.player = null;
      localStorage.removeItem("wc26.token");
      localStorage.removeItem("wc26.player");
      render();
    } else if (action === "admin-login") {
      const pin = document.querySelector("#admin-pin").value;
      const data = await api("/api/admin/login", { method: "POST", body: { pin } });
      app.adminToken = data.adminToken;
      app.state = data.state;
      localStorage.setItem("wc26.adminToken", app.adminToken);
      render();
    } else if (action === "admin-logout") {
      app.adminToken = "";
      localStorage.removeItem("wc26.adminToken");
      render();
    } else if (action === "save-bet") {
      const matchId = button.dataset.match;
      const pickTeam = document.querySelector(`[data-pick="${CSS.escape(matchId)}"]`).value;
      const cans = Number(document.querySelector(`[data-cans="${CSS.escape(matchId)}"]`).value);
      app.state = await api("/api/bet", { method: "POST", body: { token: app.token, matchId, pickTeam, cans } });
      render();
    } else if (action === "clear-bet") {
      const matchId = button.dataset.match;
      app.state = await api("/api/bet/clear", { method: "POST", body: { token: app.token, matchId } });
      render();
    } else if (action === "save-odds") {
      const matchId = button.dataset.match;
      const handicapTeam = document.querySelector(`[data-admin-handicap="${CSS.escape(matchId)}"]`).value;
      const line = Number(document.querySelector(`[data-admin-line="${CSS.escape(matchId)}"]`).value);
      app.state = await api("/api/admin/odds", {
        method: "POST",
        body: { adminToken: app.adminToken, matchId, handicapTeam, line },
      });
      render();
    } else if (action === "save-match") {
      const matchId = button.dataset.match;
      const homeTeam = document.querySelector(`[data-home-team="${CSS.escape(matchId)}"]`).value;
      const awayTeam = document.querySelector(`[data-away-team="${CSS.escape(matchId)}"]`).value;
      const match = app.state.matches.find((item) => item.id === matchId);
      app.state = await api("/api/admin/match", {
        method: "POST",
        body: { adminToken: app.adminToken, matchId, homeTeam, awayTeam, venue: match?.venue || "" },
      });
      render();
    } else if (action === "save-result") {
      const matchId = button.dataset.match;
      const homeScore = Number(document.querySelector(`[data-home-score="${CSS.escape(matchId)}"]`).value);
      const awayScore = Number(document.querySelector(`[data-away-score="${CSS.escape(matchId)}"]`).value);
      app.state = await api("/api/admin/result", {
        method: "POST",
        body: { adminToken: app.adminToken, matchId, homeScore, awayScore },
      });
      render();
    } else if (action === "rename-player") {
      const playerId = button.dataset.player;
      const name = document.querySelector(`[data-player-name="${CSS.escape(playerId)}"]`).value;
      app.state = await api("/api/admin/player", {
        method: "POST",
        body: { adminToken: app.adminToken, playerId, name },
      });
      if (app.player?.id === playerId) app.player.name = name;
      localStorage.setItem("wc26.player", JSON.stringify(app.player));
      render();
    } else if (action === "save-sync") {
      const remoteUrl = document.querySelector("#sync-url").value;
      app.state = await api("/api/sync/config", {
        method: "POST",
        body: { adminToken: app.adminToken, remoteUrl },
      });
      render();
    } else if (action === "run-sync") {
      const data = await api("/api/sync/run", { method: "POST", body: { adminToken: app.adminToken } });
      app.state = data.state;
      render();
      showNotice("Đồng bộ xong", "ok");
    }
  } catch (error) {
    if (error.status === 401) {
      if (action.startsWith("admin") || action.includes("odds") || action.includes("result")) {
        app.adminToken = "";
        localStorage.removeItem("wc26.adminToken");
      } else {
        app.token = "";
        app.player = null;
        localStorage.removeItem("wc26.token");
        localStorage.removeItem("wc26.player");
      }
      render();
    }
    showNotice(error.message);
  }
}

els.filter.addEventListener("change", renderMatches);
els.search.addEventListener("input", renderMatches);
els.refresh.addEventListener("click", () => loadState().then(() => showNotice("Đã cập nhật", "ok")).catch((error) => showNotice(error.message)));
document.addEventListener("click", handleClick);

loadState().catch((error) => showNotice(error.message));
window.setInterval(() => {
  loadState().catch(() => {});
}, 10000);
