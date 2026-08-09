const app = document.querySelector("#app");
const toastElement = document.querySelector("#toast");
const palette = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"];

const state = {
  events: [],
  detail: null,
  board: null,
  selectedGameId: null,
  selectedRoundId: null,
  scoreMode: localStorage.getItem("scoreMode") || "buttons",
  undo: null,
  boardHash: "",
  boardTimer: null,
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[character]);
}

function toast(message, error = false) {
  toastElement.textContent = message;
  toastElement.className = `toast show${error ? " error" : ""}`;
  clearTimeout(toastElement.timer);
  toastElement.timer = setTimeout(() => { toastElement.className = "toast"; }, 2400);
}

async function api(path, options = {}) {
  const request = { ...options, headers: { ...(options.headers || {}) } };
  if (request.body && typeof request.body !== "string") {
    request.headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(request.body);
  }
  const response = await fetch(path, request);
  const contentType = response.headers.get("Content-Type") || "";
  const result = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) throw new Error(result.error || "요청을 처리하지 못했습니다.");
  return result;
}

function statusClass(status) {
  return status === "진행 중" ? "live" : status === "종료" ? "done" : "ready";
}

function formattedDate(value) {
  if (!value) return "날짜 미지정";
  const [year, month, day] = value.split("-");
  return `${year}.${month}.${day}`;
}

function shell(content, actions = "") {
  app.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <a class="brand" href="/" style="color:inherit;text-decoration:none">
          <span class="brand-mark">◆</span><span>모아스코어</span>
        </a>
        <div class="top-actions">${actions}</div>
      </header>
      <main class="container">${content}</main>
    </div>`;
}

function loading() {
  shell('<div class="loading">불러오는 중...</div>');
}

async function showHome() {
  loading();
  try {
    state.events = (await api("/api/events")).events;
    const statuses = ["진행 중", "준비 중", "종료"];
    const groups = statuses.map(status => {
      const events = state.events.filter(event => event.status === status);
      if (!events.length) return "";
      return `
        <section>
          <h2 class="group-title"><span class="badge ${statusClass(status)}">${status}</span><span class="count">${events.length}개 행사</span></h2>
          <div class="event-grid">${events.map(eventCard).join("")}</div>
        </section>`;
    }).join("");

    shell(`
      <div class="page-head">
        <div><h1>행사 목록</h1><p>행사를 선택해 채점을 시작하거나 지난 결과를 확인하세요.</p></div>
        <button class="btn primary" id="new-event">＋ 새 행사</button>
      </div>
      ${groups || '<div class="card empty"><strong>아직 등록된 행사가 없습니다.</strong>첫 행사를 만들어 채점을 시작해보세요.</div>'}`);

    document.querySelector("#new-event").addEventListener("click", showCreate);
    document.querySelectorAll("[data-event-action]").forEach(button => button.addEventListener("click", async () => {
      const event = state.events.find(item => item.id === Number(button.dataset.id));
      if (button.dataset.eventAction === "manage") await showManage(event.id);
      if (button.dataset.eventAction === "score") await beginScoring(event);
      if (button.dataset.eventAction === "board") openBoard(event.id);
    }));
  } catch (error) {
    shell(`<div class="card empty"><strong>행사 목록을 불러오지 못했습니다.</strong>${escapeHtml(error.message)}</div>`);
  }
}

function eventCard(event) {
  return `
    <article class="card event-card">
      <span class="badge ${statusClass(event.status)}">${escapeHtml(event.status)}</span>
      <h3 title="${escapeHtml(event.name)}">${escapeHtml(event.name)}</h3>
      <div class="event-meta">${formattedDate(event.event_date)}</div>
      <div class="event-stats">
        <div class="event-stat"><strong>${event.team_count}</strong><span>조</span></div>
        <div class="event-stat"><strong>${event.member_count ?? 0}</strong><span>조원</span></div>
        <div class="event-stat"><strong>${event.game_count}</strong><span>게임</span></div>
      </div>
      <div class="actions">
        <button class="btn small primary" data-event-action="score" data-id="${event.id}">${event.status === "종료" ? "점수 수정" : "채점하기"}</button>
        <button class="btn small" data-event-action="board" data-id="${event.id}">현황판</button>
        <button class="btn small" data-event-action="manage" data-id="${event.id}">관리</button>
      </div>
    </article>`;
}

function showCreate() {
  shell(`
    <div class="page-head">
      <div><h1>새 행사 만들기</h1><p>기본 정보와 조, 게임을 한 번에 등록합니다.</p></div>
      <button class="btn" id="back-home">목록으로</button>
    </div>
    <form id="create-form">
      <section class="card section">
        <div class="form-grid">
          <div class="field"><label for="event-name">행사명 *</label><input id="event-name" name="name" maxlength="80" required autofocus></div>
          <div class="field"><label for="event-date">날짜</label><input id="event-date" name="event_date" type="date"></div>
          <div class="field full"><label for="event-description">설명</label><textarea id="event-description" name="description" maxlength="500" placeholder="선택사항"></textarea></div>
        </div>
        <div class="builder">
          <div class="builder-box">
            <div class="section-head"><div><h2>조 <span class="count" id="team-count"></span></h2><p class="section-note">조원 이름은 쉼표로 구분해 적습니다.</p></div><button class="btn small" type="button" id="add-team-row">＋ 조 추가</button></div>
            <div class="builder-list" id="team-builder"></div>
          </div>
          <div class="builder-box">
            <div class="section-head"><div><h2>게임 <span class="count" id="game-count"></span></h2></div><button class="btn small" type="button" id="add-game-row">＋ 게임 추가</button></div>
            <div class="builder-list" id="game-builder"></div>
          </div>
        </div>
      </section>
      <div class="actions" style="justify-content:flex-end"><button class="btn" type="button" id="cancel-create">취소</button><button class="btn primary" type="submit">행사 만들기</button></div>
    </form>`);

  const teamBuilder = document.querySelector("#team-builder");
  const gameBuilder = document.querySelector("#game-builder");
  const addTeamRow = name => {
    const index = teamBuilder.children.length;
    teamBuilder.insertAdjacentHTML("beforeend", `
      <div class="builder-row">
        <input class="color-input" type="color" value="${palette[index % palette.length]}" aria-label="조 색상">
        <input class="input" name="team-name" maxlength="40" required value="${escapeHtml(name || `${index + 1}조`)}" aria-label="조 이름">
        <button class="btn icon small danger remove-row" type="button" aria-label="조 삭제">×</button>
        <input class="input member-input" name="team-members" data-member-input placeholder="조원 이름 (쉼표로 구분, 선택사항)" aria-label="조원 이름">
      </div>`);
    updateBuilderCounts();
  };
  const addGameRow = name => {
    const index = gameBuilder.children.length;
    gameBuilder.insertAdjacentHTML("beforeend", `
      <div class="builder-row game">
        <span class="builder-index">${index + 1}</span>
        <input class="input" name="game-name" maxlength="60" required value="${escapeHtml(name || `게임 ${index + 1}`)}" aria-label="게임 이름">
        <button class="btn icon small danger remove-row" type="button" aria-label="게임 삭제">×</button>
      </div>`);
    updateBuilderCounts();
  };
  const updateBuilderCounts = () => {
    document.querySelector("#team-count").textContent = `${teamBuilder.children.length}개`;
    document.querySelector("#game-count").textContent = `${gameBuilder.children.length}개`;
    [...gameBuilder.children].forEach((row, index) => { row.querySelector(".builder-index").textContent = index + 1; });
  };
  addTeamRow("1조"); addTeamRow("2조"); addGameRow("게임 1");
  document.querySelector("#add-team-row").addEventListener("click", () => addTeamRow());
  document.querySelector("#add-game-row").addEventListener("click", () => addGameRow());
  document.querySelectorAll("#back-home, #cancel-create").forEach(button => button.addEventListener("click", showHome));
  document.querySelector("#create-form").addEventListener("click", event => {
    const button = event.target.closest(".remove-row");
    if (!button) return;
    const parent = button.closest(".builder-list");
    if (parent === teamBuilder && parent.children.length <= 2) return toast("조는 두 개 이상 필요합니다.", true);
    if (parent === gameBuilder && parent.children.length <= 1) return toast("게임은 한 개 이상 필요합니다.", true);
    button.closest(".builder-row").remove(); updateBuilderCounts();
  });
  document.querySelector("#create-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const teams = [...teamBuilder.children].map(row => ({
      name: row.querySelector('[name="team-name"]').value,
      color: row.querySelector('[type="color"]').value,
      members: row.querySelector("[data-member-input]").value,
    }));
    const games = [...gameBuilder.querySelectorAll('[name="game-name"]')].map(input => input.value);
    try {
      const result = await api("/api/events", { method: "POST", body: { name: form.get("name"), event_date: form.get("event_date"), description: form.get("description"), teams, games } });
      toast("행사를 만들었습니다.");
      await showManage(result.event_id);
    } catch (error) { toast(error.message, true); }
  });
}

async function showManage(eventId) {
  loading();
  try {
    state.detail = await api(`/api/events/${eventId}`);
    renderManage();
  } catch (error) { toast(error.message, true); await showHome(); }
}

function renderManage() {
  const { event, teams, games } = state.detail;
  shell(`
    <div class="page-head">
      <div><h1>${escapeHtml(event.name)}</h1><p>행사 정보와 조·게임 구성을 관리합니다.</p></div>
      <div class="actions">
        <button class="btn" id="back-home">목록으로</button>
        <button class="btn" id="open-board">현황판</button>
        <button class="btn primary" id="open-score">${event.status === "종료" ? "점수 수정" : "채점하기"}</button>
      </div>
    </div>
    <section class="card section">
      <div class="section-head"><div><h2>행사 정보</h2><p class="section-note">종료 상태에서 수정해도 상태는 자동으로 바뀌지 않습니다.</p></div><span class="badge ${statusClass(event.status)}">${escapeHtml(event.status)}</span></div>
      <form id="event-form" class="form-grid">
        <div class="field"><label>행사명 *</label><input name="name" maxlength="80" required value="${escapeHtml(event.name)}"></div>
        <div class="field"><label>날짜</label><input name="event_date" type="date" value="${escapeHtml(event.event_date || "")}"></div>
        <div class="field full"><label>설명</label><textarea name="description" maxlength="500">${escapeHtml(event.description)}</textarea></div>
        <div class="field"><label>상태</label><select name="status">${["준비 중", "진행 중", "종료"].map(status => `<option ${status === event.status ? "selected" : ""}>${status}</option>`).join("")}</select></div>
        <div class="actions" style="align-self:end;justify-content:flex-end"><button class="btn primary" type="submit">정보 저장</button></div>
      </form>
    </section>
    <div class="manage-grid">
      <section class="card section">
        <div class="section-head"><div><h2>조 <span class="count">${teams.length}개 · 조원 ${teams.reduce((sum, team) => sum + (team.members?.length || 0), 0)}명</span></h2><p class="section-note">색상, 조원, 표시 순서를 변경할 수 있습니다.</p></div></div>
        <div class="edit-list">${teams.map((team, index) => teamEditRow(team, index, teams.length)).join("") || '<div class="empty">등록된 조가 없습니다.</div>'}</div>
        <form id="add-team" class="add-team-form" style="margin-top:14px">
          <input class="color-input" name="color" type="color" value="${palette[teams.length % palette.length]}" aria-label="새 조 색상">
          <input class="input" name="name" maxlength="40" required placeholder="새 조 이름">
          <button class="btn" type="submit">＋ 추가</button>
          <input class="input" name="members" maxlength="700" placeholder="조원 이름 (쉼표로 구분, 선택사항)" aria-label="새 조 조원">
        </form>
      </section>
      <section class="card section">
        <div class="section-head"><div><h2>게임 <span class="count">${games.length}개</span></h2><p class="section-note">새 게임에는 1라운드가 자동 생성됩니다.</p></div></div>
        <div class="edit-list">${games.map((game, index) => gameEditRow(game, index, games.length)).join("") || '<div class="empty">등록된 게임이 없습니다.</div>'}</div>
        <form id="add-game" class="inline-actions" style="margin-top:14px">
          <input class="input" name="name" maxlength="60" required placeholder="새 게임 이름" style="flex:1">
          <button class="btn" type="submit">＋ 추가</button>
        </form>
      </section>
    </div>
    <section class="card section">
      <div class="section-head"><div><h2>결과 내보내기</h2><p class="section-note">Excel에서 바로 열 수 있는 CSV 파일입니다.</p></div>
        <div class="actions"><a class="btn" href="/api/events/${event.id}/export/summary.csv">최종 결과 CSV</a><a class="btn" href="/api/events/${event.id}/export/detail.csv">라운드 상세 CSV</a></div>
      </div>
    </section>
    <section class="card section danger-zone">
      <div><h2>전체 점수 초기화</h2><p class="section-note">이 행사에 기록된 모든 점수를 지웁니다. 조·게임·라운드 구성은 그대로 남아 바로 다시 채점할 수 있습니다.</p></div>
      <button class="btn danger" id="reset-scores">전체 점수 초기화</button>
    </section>
    <section class="card section danger-zone">
      <div><h2>행사 삭제</h2><p class="section-note">모든 조, 게임, 라운드 점수가 함께 삭제되며 되돌릴 수 없습니다.</p></div>
      <button class="btn danger" id="delete-event">행사 삭제</button>
    </section>`);

  document.querySelector("#back-home").addEventListener("click", showHome);
  document.querySelector("#open-board").addEventListener("click", () => openBoard(event.id));
  document.querySelector("#open-score").addEventListener("click", () => beginScoring(event));
  document.querySelector("#event-form").addEventListener("submit", saveEventInfo);
  document.querySelector("#add-team").addEventListener("submit", addManagedItem);
  document.querySelector("#add-game").addEventListener("submit", addManagedItem);
  document.querySelector("#reset-scores").addEventListener("click", resetScores);
  document.querySelector("#delete-event").addEventListener("click", deleteEvent);
  document.querySelectorAll("[data-edit-item]").forEach(button => button.addEventListener("click", editManagedItem));
  document.querySelectorAll("[data-delete-item]").forEach(button => button.addEventListener("click", deleteManagedItem));
  document.querySelectorAll("[data-move-item]").forEach(button => button.addEventListener("click", reorderManagedItem));
}

function teamEditRow(team, index, count) {
  const members = team.members || [];
  return `<div class="edit-row" data-team-row="${team.id}">
    <input class="color-input" type="color" value="${team.color}" aria-label="${escapeHtml(team.name)} 색상">
    <input type="text" maxlength="40" value="${escapeHtml(team.name)}" aria-label="조 이름">
    <div class="inline-actions">
      <button class="btn icon small" data-move-item="teams" data-id="${team.id}" data-direction="-1" ${index === 0 ? "disabled" : ""}>↑</button>
      <button class="btn icon small" data-move-item="teams" data-id="${team.id}" data-direction="1" ${index === count - 1 ? "disabled" : ""}>↓</button>
      <button class="btn small" data-edit-item="teams" data-id="${team.id}">저장</button>
      <button class="btn icon small danger" data-delete-item="teams" data-id="${team.id}">×</button>
    </div>
    <label class="member-field">
      <span class="member-label">조원 <b>${members.length}명</b> · 쉼표로 구분</span>
      <input type="text" data-member-input maxlength="700" value="${escapeHtml(members.map(member => member.name).join(", "))}" placeholder="예: 홍길동, 김철수" aria-label="${escapeHtml(team.name)} 조원">
    </label>
  </div>`;
}

function gameEditRow(game, index, count) {
  return `<div class="edit-row game" data-game-row="${game.id}">
    <span class="builder-index">${index + 1}</span>
    <input type="text" maxlength="60" value="${escapeHtml(game.name)}" aria-label="게임 이름">
    <div class="inline-actions">
      <button class="btn icon small" data-move-item="games" data-id="${game.id}" data-direction="-1" ${index === 0 ? "disabled" : ""}>↑</button>
      <button class="btn icon small" data-move-item="games" data-id="${game.id}" data-direction="1" ${index === count - 1 ? "disabled" : ""}>↓</button>
      <button class="btn small" data-edit-item="games" data-id="${game.id}">저장</button>
      <button class="btn icon small danger" data-delete-item="games" data-id="${game.id}">×</button>
    </div>
  </div>`;
}

async function saveEventInfo(eventObject) {
  eventObject.preventDefault();
  const form = new FormData(eventObject.currentTarget);
  try {
    await api(`/api/events/${state.detail.event.id}`, { method: "PATCH", body: Object.fromEntries(form) });
    toast("행사 정보를 저장했습니다."); await showManage(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

async function addManagedItem(eventObject) {
  eventObject.preventDefault();
  const kind = eventObject.currentTarget.id === "add-team" ? "teams" : "games";
  const form = new FormData(eventObject.currentTarget);
  try {
    await api(`/api/events/${state.detail.event.id}/${kind}`, { method: "POST", body: Object.fromEntries(form) });
    toast(kind === "teams" ? "조를 추가했습니다." : "게임과 1라운드를 추가했습니다.");
    await showManage(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

async function editManagedItem(eventObject) {
  const button = eventObject.currentTarget;
  const kind = button.dataset.editItem;
  const row = button.closest(".edit-row");
  const body = { name: row.querySelector('input[type="text"]').value };
  if (kind === "teams") {
    body.color = row.querySelector('input[type="color"]').value;
    body.members = row.querySelector("[data-member-input]").value;
  }
  try {
    await api(`/api/${kind}/${button.dataset.id}`, { method: "PATCH", body });
    toast("변경사항을 저장했습니다."); await showManage(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

async function deleteManagedItem(eventObject) {
  const button = eventObject.currentTarget;
  const kind = button.dataset.deleteItem;
  const noun = kind === "teams" ? "조" : "게임";
  if (!confirm(`이 ${noun}와 연결된 모든 점수를 삭제합니다. 계속할까요?`)) return;
  try {
    await api(`/api/${kind}/${button.dataset.id}`, { method: "DELETE", body: { confirm: true } });
    toast(`${noun}을(를) 삭제했습니다.`); await showManage(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

async function reorderManagedItem(eventObject) {
  const button = eventObject.currentTarget;
  const kind = button.dataset.moveItem;
  const items = [...state.detail[kind]];
  const index = items.findIndex(item => item.id === Number(button.dataset.id));
  const target = index + Number(button.dataset.direction);
  if (target < 0 || target >= items.length) return;
  [items[index], items[target]] = [items[target], items[index]];
  try {
    await api(`/api/events/${state.detail.event.id}/${kind}/reorder`, { method: "POST", body: { ids: items.map(item => item.id) } });
    await showManage(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

async function resetScores() {
  const { id, name } = state.detail.event;
  if (!confirm(`"${name}"에 기록된 모든 점수를 지웁니다.\n조와 게임 구성은 그대로 남습니다. 계속할까요?`)) return;
  try {
    const result = await api(`/api/events/${id}/scores/reset`, { method: "POST", body: { confirm: true } });
    toast(result.deleted ? `점수 ${result.deleted}건을 초기화했습니다.` : "지울 점수가 없습니다.");
    await showManage(id);
  } catch (error) { toast(error.message, true); }
}

async function deleteEvent() {
  const name = state.detail.event.name;
  const typed = prompt(`삭제하려면 행사명 "${name}"을(를) 정확히 입력하세요.`);
  if (typed === null) return;
  try {
    await api(`/api/events/${state.detail.event.id}`, { method: "DELETE", body: { confirm_name: typed } });
    toast("행사를 삭제했습니다."); await showHome();
  } catch (error) { toast(error.message, true); }
}

async function beginScoring(event) {
  if (event.status === "종료" && !sessionStorage.getItem(`ended-edit-${event.id}`)) {
    if (!confirm("종료된 행사입니다. 점수를 수정해도 종료 상태는 유지됩니다. 계속할까요?")) return;
    sessionStorage.setItem(`ended-edit-${event.id}`, "confirmed");
  }
  await showScoring(event.id);
}

async function showScoring(eventId) {
  loading();
  try {
    [state.detail, state.board] = await Promise.all([api(`/api/events/${eventId}`), api(`/api/events/${eventId}/scoreboard`)]);
    if (!state.detail.games.some(game => game.id === state.selectedGameId)) state.selectedGameId = state.detail.games[0]?.id || null;
    const game = selectedGame();
    if (!game?.rounds.some(round => round.id === state.selectedRoundId)) state.selectedRoundId = game?.rounds[0]?.id || null;
    renderScoring();
  } catch (error) { toast(error.message, true); await showHome(); }
}

function selectedGame() {
  return state.detail?.games.find(game => game.id === state.selectedGameId);
}

function teamGameTotal(game, teamId) {
  return game.rounds.reduce((sum, round) => sum + (round.scores[String(teamId)] ?? 0), 0);
}

function renderScoring() {
  const { event, teams, games } = state.detail;
  const game = selectedGame();
  const round = game?.rounds.find(item => item.id === state.selectedRoundId);
  shell(`
    <div class="page-head">
      <div><div class="inline-actions"><span class="badge ${statusClass(event.status)}">${escapeHtml(event.status)}</span><span class="muted">실시간 자동 저장</span></div><h1 style="margin-top:9px">${escapeHtml(event.name)}</h1></div>
      <div class="actions"><button class="btn" id="home">목록</button><button class="btn" id="manage">행사 관리</button><button class="btn" id="board">전체 점수 현황 ↗</button></div>
    </div>
    ${games.length ? `
      <div class="game-tabs">${games.map(item => `<button class="tab ${item.id === game.id ? "active" : ""}" data-game="${item.id}">${escapeHtml(item.name)}</button>`).join("")}</div>
      <div class="score-layout">
        <div class="score-main">
          <section class="card section">
            <div class="score-toolbar">
              <div class="mode-switch"><button data-mode="buttons" class="${state.scoreMode === "buttons" ? "active" : ""}">버튼 형식</button><button data-mode="table" class="${state.scoreMode === "table" ? "active" : ""}">표 형식</button></div>
              <div class="actions"><button class="btn" id="undo" ${state.undo ? "" : "disabled"}>↶ 실행 취소</button><button class="btn" id="add-round">＋ 라운드 추가</button></div>
            </div>
            ${state.scoreMode === "buttons" ? buttonScoring(game, round, teams) : tableScoring(game, teams)}
          </section>
        </div>
        <aside class="card section sidebar">
          <div class="section-head"><div><h2>현재 순위</h2><p class="section-note">전체 게임 합계</p></div></div>
          ${rankList()}
        </aside>
      </div>` : `
      <div class="card empty"><strong>등록된 게임이 없습니다.</strong>행사 관리에서 게임을 추가해주세요.<div style="margin-top:16px"><button class="btn primary" id="empty-manage">게임 추가하기</button></div></div>`}`);

  document.querySelector("#home").addEventListener("click", showHome);
  document.querySelector("#manage").addEventListener("click", () => showManage(event.id));
  document.querySelector("#board").addEventListener("click", () => openBoard(event.id));
  document.querySelector("#empty-manage")?.addEventListener("click", () => showManage(event.id));
  document.querySelectorAll("[data-game]").forEach(button => button.addEventListener("click", () => {
    state.selectedGameId = Number(button.dataset.game);
    state.selectedRoundId = selectedGame().rounds[0]?.id || null;
    state.undo = null;
    renderScoring();
  }));
  document.querySelectorAll("[data-mode]").forEach(button => button.addEventListener("click", () => {
    state.scoreMode = button.dataset.mode; localStorage.setItem("scoreMode", state.scoreMode); renderScoring();
  }));
  document.querySelector("#add-round")?.addEventListener("click", addRound);
  document.querySelector("#undo")?.addEventListener("click", undoScore);
  document.querySelectorAll("[data-round]").forEach(button => button.addEventListener("click", () => { state.selectedRoundId = Number(button.dataset.round); renderScoring(); }));
  document.querySelector("#delete-round")?.addEventListener("click", deleteRound);
  document.querySelectorAll("[data-delta]").forEach(button => button.addEventListener("click", () => changeScore(Number(button.dataset.roundId), Number(button.dataset.teamId), "delta", Number(button.dataset.delta))));
  document.querySelectorAll("[data-edit-score]").forEach(button => button.addEventListener("click", () => promptScore(button)));
  document.querySelectorAll("[data-score-input]").forEach(input => input.addEventListener("blur", () => setTableScore(input)));
}

function memberNames(team) {
  return (team.members || []).map(member => member.name);
}

function memberLine(team) {
  const names = memberNames(team);
  if (!names.length) return "";
  return `<div class="member-line" title="${escapeHtml(names.join(", "))}">${escapeHtml(names.join(" · "))}</div>`;
}

function buttonScoring(game, round, teams) {
  return `
    <div class="score-toolbar">
      <div class="round-tabs">${game.rounds.map(item => `<button class="tab ${item.id === round?.id ? "active" : ""}" data-round="${item.id}">${item.round_number}라운드</button>`).join("")}</div>
      <button class="btn small danger" id="delete-round" ${game.rounds.length <= 1 ? "disabled" : ""}>현재 라운드 삭제</button>
    </div>
    <div class="team-score-grid">${teams.map(team => {
      const points = round?.scores[String(team.id)] ?? 0;
      return `<article class="card team-score-card" style="--team-color:${team.color}">
        <div class="team-score-head"><div><span class="team-name">${escapeHtml(team.name)}</span>${memberLine(team)}</div><button class="score-value" data-edit-score data-round-id="${round?.id}" data-team-id="${team.id}" data-value="${points}" title="클릭하여 직접 수정">${points.toLocaleString()}</button></div>
        <div class="delta-buttons">
          <button class="delta minus" data-delta="-50" data-round-id="${round?.id}" data-team-id="${team.id}">−50</button>
          <button class="delta plus" data-delta="50" data-round-id="${round?.id}" data-team-id="${team.id}">+50</button>
          <button class="delta plus" data-delta="100" data-round-id="${round?.id}" data-team-id="${team.id}">+100</button>
        </div>
        <div class="team-total">${escapeHtml(game.name)} 합계 <strong>${teamGameTotal(game, team.id).toLocaleString()}점</strong></div>
      </article>`;
    }).join("") || '<div class="empty"><strong>등록된 조가 없습니다.</strong>행사 관리에서 조를 추가해주세요.</div>'}</div>`;
}

function tableScoring(game, teams) {
  return `
    <div class="table-wrap"><table class="score-table">
      <thead><tr><th>라운드</th>${teams.map(team => `<th><span class="team-dot" style="display:inline-block;--team-color:${team.color};background:${team.color}"></span> ${escapeHtml(team.name)}</th>`).join("")}<th>관리</th></tr></thead>
      <tbody>
        ${game.rounds.map(round => `<tr><th>${round.round_number}라운드</th>${teams.map(team => `<td><input class="score-input" type="number" step="1" value="${round.scores[String(team.id)] ?? 0}" data-score-input data-round-id="${round.id}" data-team-id="${team.id}" aria-label="${escapeHtml(team.name)} ${round.round_number}라운드 점수"></td>`).join("")}<td><button class="btn icon small danger" data-delete-table-round="${round.id}" ${game.rounds.length <= 1 ? "disabled" : ""}>×</button></td></tr>`).join("")}
        <tr class="total-row"><td>게임 합계</td>${teams.map(team => `<td>${teamGameTotal(game, team.id).toLocaleString()}</td>`).join("")}<td></td></tr>
      </tbody>
    </table></div>`;
}

function rankList() {
  if (!state.board.teams.length) return '<div class="empty">등록된 조가 없습니다.</div>';
  return `<div class="rank-list">${state.board.teams.map(team => `<div class="rank-item"><span class="rank-number">${team.rank ? `${team.rank}위` : "-"}</span><span class="team-dot" style="--team-color:${team.color}"></span><span>${escapeHtml(team.name)}</span><span class="rank-score">${team.total.toLocaleString()}</span></div>`).join("")}</div>`;
}

async function addRound() {
  try {
    const result = await api(`/api/games/${state.selectedGameId}/rounds`, { method: "POST", body: {} });
    state.selectedRoundId = result.id; state.undo = null;
    await showScoring(state.detail.event.id); toast(`${result.round_number}라운드를 추가했습니다.`);
  } catch (error) { toast(error.message, true); }
}

async function deleteRound(eventObject) {
  const roundId = Number(eventObject.currentTarget.dataset.deleteTableRound || state.selectedRoundId);
  if (!confirm("이 라운드의 모든 점수가 함께 삭제됩니다. 계속할까요?")) return;
  try {
    await api(`/api/rounds/${roundId}`, { method: "DELETE", body: { confirm: true } });
    state.selectedRoundId = null; state.undo = null;
    await showScoring(state.detail.event.id); toast("라운드를 삭제했습니다.");
  } catch (error) { toast(error.message, true); }
}

async function changeScore(roundId, teamId, mode, value) {
  try {
    const result = await api("/api/scores/change", { method: "POST", body: { round_id: roundId, team_id: teamId, mode, value } });
    state.undo = { roundId, teamId, oldPoints: result.old_points, existedBefore: result.existed_before };
    await showScoring(state.detail.event.id);
  } catch (error) { toast(error.message, true); }
}

function promptScore(button) {
  const input = prompt("변경할 점수를 정수로 입력하세요.", button.dataset.value);
  if (input === null) return;
  const value = Number(input);
  if (!Number.isInteger(value)) return toast("점수는 정수로 입력해주세요.", true);
  changeScore(Number(button.dataset.roundId), Number(button.dataset.teamId), "set", value);
}

function setTableScore(input) {
  const value = Number(input.value);
  if (!Number.isInteger(value)) { toast("점수는 정수로 입력해주세요.", true); return showScoring(state.detail.event.id); }
  changeScore(Number(input.dataset.roundId), Number(input.dataset.teamId), "set", value);
}

async function undoScore() {
  const undo = state.undo;
  if (!undo) return;
  try {
    await api("/api/scores/change", { method: "POST", body: { round_id: undo.roundId, team_id: undo.teamId, mode: undo.existedBefore ? "set" : "clear", ...(undo.existedBefore ? { value: undo.oldPoints } : {}) } });
    state.undo = null;
    await showScoring(state.detail.event.id); toast("마지막 점수 변경을 취소했습니다.");
  } catch (error) { toast(error.message, true); }
}

function openBoard(eventId) {
  window.open(`/?view=scoreboard&event=${eventId}`, `scoreboard-${eventId}`);
}

async function loadBoard(eventId) {
  try {
    const board = await api(`/api/events/${eventId}/scoreboard`);
    const hash = JSON.stringify(board);
    if (hash !== state.boardHash) {
      state.board = board; state.boardHash = hash; renderBoard();
    }
    document.querySelector("#board-alert")?.setAttribute("hidden", "");
  } catch (error) {
    const alert = document.querySelector("#board-alert");
    if (alert) alert.removeAttribute("hidden");
    else if (!state.board) app.innerHTML = `<main class="board"><div class="board-empty">${escapeHtml(error.message)}</div></main>`;
  }
}

// 배경 장식은 MainFont(픽셀) 글자띠 + 흐리게 깔린 마스코트로 만든다.
function boardBackdrop() {
  const strip = "PANDORA_CUBE ★ ".repeat(14);
  return `<div class="board-backdrop" aria-hidden="true">
    ${[0, 1, 2].map(index => `<div class="backdrop-strip s${index}">${strip}</div>`).join("")}
    <img class="backdrop-art pad" src="/Image/마스코트_배경Ver1.png" alt="">
    <img class="backdrop-art symbol-top" src="/Image/symbol.png" alt="">
    <img class="backdrop-art symbol-mid" src="/Image/symbol.png" alt="">
  </div>`;
}

// 표 아래 여백을 마스코트가 지키는 자리로 쓴다.
function boardFooterArt() {
  return `<div class="board-foot" aria-hidden="true">
    <img class="foot-art pad2" src="/Image/마스코트2.png" alt="">
    <img class="foot-art buddy" src="/Image/PQ.png" alt="">
  </div>`;
}

// featured는 가운데 자리 한 장만이다. 1위가 동점이라 rank 1 카드가 둘이어도
// 왕관과 마스코트가 겹쳐 헤더를 가리지 않게 한 장에만 붙인다.
// 시상대는 멀리서도 읽혀야 해서 등수·조 이름·점수만 크게 싣는다.
// 게임별 점수와 조원은 아래 표에서 확인한다.
function podiumCard(team, featured) {
  return `<article class="podium-card rank-${team.rank}" style="--team-color:${team.color}">
    ${featured ? '<img class="podium-champ" src="/Image/마스코트_배경Ver2.png" alt="1위 마스코트">' : ""}
    <div class="podium-crown">${featured ? "👑" : ""}</div>
    <div class="podium-rank">${team.rank}등</div>
    <h2 class="podium-name">${escapeHtml(team.name)}</h2>
    <div class="podium-score"><b>${team.total.toLocaleString()}</b><span>점</span></div>
  </article>`;
}

function boardRow(team, games) {
  const names = memberNames(team);
  return `<tr>
    <td><span class="rank-medal ${team.rank === 1 ? "first" : team.rank === 2 ? "second" : team.rank === 3 ? "third" : ""}">${team.rank || "-"}</span></td>
    <td>
      <div class="board-team"><span class="team-dot" style="--team-color:${team.color}"></span>${escapeHtml(team.name)}</div>
      ${names.length ? `<div class="board-members">${escapeHtml(names.join(" · "))}</div>` : ""}
    </td>
    ${team.game_scores.map((score, index) => `<td class="hover-score" tabindex="0">${score.total.toLocaleString()}<div class="tooltip"><strong>${escapeHtml(games[index].name)} · ${escapeHtml(team.name)}</strong>${score.rounds.map(round => `<div class="tooltip-row"><span>${round.round_number}라운드</span><b>${round.points.toLocaleString()}점</b></div>`).join("")}</div></td>`).join("")}
    <td class="board-total">${team.total.toLocaleString()}</td>
  </tr>`;
}

// 조·게임 수는 행사마다 다른데 현황판은 스크롤 없이 한 화면에 다 보여야 한다.
// 본문 실제 높이를 재서 남는 높이에 맞게 zoom을 걸어 통째로 줄인다.
// (transform: scale과 달리 zoom은 다시 레이아웃하므로 글자가 흐려지지 않는다.)
function fitBoard() {
  const board = app.querySelector(".board");
  const inner = app.querySelector(".board-inner");
  if (!board || !inner) return;

  inner.style.zoom = "1";
  inner.style.height = "auto";
  const foot = app.querySelector(".board-foot");
  const available = board.clientHeight - inner.offsetTop - (foot ? foot.offsetHeight : 0);
  const needed = inner.offsetHeight;
  if (available <= 0 || needed <= 0) return;

  if (needed > available) {
    inner.style.zoom = String(Math.max(0.45, available / needed));
    return;
  }
  // 자리가 남으면 표를 늘려 아래 여백을 없앤다. 조가 두어 개뿐일 때 행이
  // 우스울 만큼 두꺼워지지 않도록 원래 높이의 1.5배까지만 늘린다.
  inner.style.height = `${Math.min(available, needed * 1.5)}px`;
}

function renderBoard() {
  const { event, games, teams } = state.board;
  document.title = `${event.name} · 점수 현황`;
  const memberTotal = teams.reduce((sum, team) => sum + (team.members?.length || 0), 0);
  const podium = state.board.has_scores ? teams.filter(team => team.rank && team.rank <= 3).slice(0, 3) : [];
  // 시상대처럼 1위를 가운데 두고 2·3위를 양옆에 세운다.
  const ordered = podium.length === 3 ? [podium[1], podium[0], podium[2]] : podium;
  const centerSlot = podium.length === 3 ? 1 : 0;

  app.innerHTML = `<main class="board">
    ${boardBackdrop()}
    <div class="board-inner">
      <header class="board-head">
        <img class="board-mascot" src="/Image/마스코트1.png" alt="모아스코어 마스코트">
        <div class="board-title">
          <p class="board-kicker">LIVE SCOREBOARD</p>
          <h1>${escapeHtml(event.name)}</h1>
          <p class="board-sub">
            <span class="chip ${statusClass(event.status)}">${escapeHtml(event.status)}</span>
            <span>${formattedDate(event.event_date)}</span>
            <span>${teams.length}개 조 · 조원 ${memberTotal}명 · ${games.length}개 게임</span>
          </p>
        </div>
        <div class="board-brand">
          <img src="/Image/symbol.png" alt="">
          <span>PANDORA_CUBE</span>
        </div>
        <div class="board-alert" id="board-alert" role="status" hidden>연결 확인 필요</div>
      </header>

      ${ordered.length ? `<section class="podium">${ordered.map((team, index) => podiumCard(team, index === centerSlot)).join("")}</section>` : ""}

      <section class="board-panel">
        ${teams.length ? `<table class="board-table">
          <thead><tr><th>순위</th><th class="team-col">조</th>${games.map(game => `<th>${escapeHtml(game.name)}</th>`).join("")}<th>최종 합계</th></tr></thead>
          <tbody>${teams.map(team => boardRow(team, games)).join("")}</tbody>
        </table>` : `<div class="board-empty"><img src="/Image/PQ.png" alt=""><strong>아직 등록된 조가 없습니다</strong><span>행사 관리에서 조와 조원을 추가해주세요.</span></div>`}
      </section>
    </div>
    ${boardFooterArt()}
  </main>`;

  fitBoard();
  // 웹폰트가 적용되면 글자 높이가 달라진다. 화면을 그린 뒤에 걸어야
  // document.fonts.ready가 이 화면이 쓰는 폰트를 실제로 기다린다.
  document.fonts?.ready.then(fitBoard);
}

function start() {
  const params = new URLSearchParams(location.search);
  if (params.get("view") === "scoreboard") {
    const eventId = Number(params.get("event"));
    if (!Number.isInteger(eventId) || eventId <= 0) {
      app.innerHTML = '<main class="board"><div class="board-empty">행사 정보가 올바르지 않습니다.</div></main>';
      return;
    }
    document.body.classList.add("board-view");
    loadBoard(eventId);
    state.boardTimer = setInterval(() => loadBoard(eventId), 1000);
    // 창 크기나 브라우저 확대/축소가 바뀌면 맞춤 배율을 다시 계산한다.
    window.addEventListener("resize", fitBoard);
  } else {
    showHome();
  }
}

document.addEventListener("click", event => {
  const deleteButton = event.target.closest("[data-delete-table-round]");
  if (deleteButton) deleteRound({ currentTarget: deleteButton });
});

start();
