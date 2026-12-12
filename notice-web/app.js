// app.js
// 메인 화면(index.html)을 그리고, 버튼을 눌렀을 때 할 일을 정하는 코드입니다.
// 데이터는 Supabase DB에서 읽어 오고, 읽음 처리, 읽지 않음, 선택 삭제, 폴더 추가는 DB에 저장합니다.

// DB에서 읽어 온 데이터를 담아 둘 상자 (처음에는 비어 있음)
let folders = [];
let sites = [];
let notices = [];
let collector = { last_collect: null };
let scraps = []; // 스크랩한 공지 (공지와 따로 저장되어, 공지를 지워도 남음)
let scrapReady = true; // scraps 표가 아직 없으면(supabase-scrap.sql 실행 전) false

// 지금 보는 화면: "folder"(폴더의 공지) 또는 "scrap"(스크랩 모음)
let viewMode = "folder"; // "folder"(폴더의 공지), "dup"(폴더의 중복 정리), "scrap"(스크랩)
const openDupGroups = new Set(); // 중복 정리 화면에서 펼쳐 둔 묶음(제목)
const searchText = { new: "", read: "" }; // 새로운 공지, 확인한 공지 칸의 제목 검색어
// 스크랩 화면에서 고른 폴더: "all"(전체) 또는 폴더 id
let scrapFolderFilter = "all";
// 스크랩 화면 "D-day 순" 체크 (이 브라우저에 기억)
let scrapDdaySort = false;
try { scrapDdaySort = localStorage.getItem("scrapDdaySort") === "1"; } catch (e) {}

// 저장 용량: used_mb 는 DB에서 조회한 실제 사용량, limit_mb 는 Supabase 무료 요금제 DB 한도(500MB)
// 요금제를 바꾸거나 한도가 바뀌면 limit_mb 숫자만 고치면 됩니다.
// failed 는 사용량 조회에 실패했는지 표시합니다 (실패하면 막대를 회색 빗금으로).
const storageUsage = { used_mb: 0, limit_mb: 500, failed: false };

// 지금 선택한 폴더의 id
// 설정 화면에서 돌아올 때는 주소의 ?folder=2 값을 씁니다. 맞는 폴더가 없으면 DB를 읽은 뒤 첫 번째 폴더로 바꿉니다.
const params = new URLSearchParams(location.search);
let currentFolderId = Number(params.get("folder"));

// 저장 공간 알림을 x로 닫았는지 기억 (새로고침하면 다시 보임)
let alertClosed = false;

// 수집 상태 코드를 화면 글자로 바꾸는 표
const STATUS_TEXT = { ok: "정상", check: "확인 필요", norule: "규칙 미설정" };


// ---------- 도우미 함수 ----------

// "2026-11-10T09:02:00" 같은 날짜 글자를 "11.10 09:02" 모양으로 바꿉니다.
function formatDate(text) {
  const d = new Date(text);
  const mm = String(d.getMonth() + 1).padStart(2, "0"); // padStart: 한 자리 숫자 앞에 0을 붙임
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}.${dd} ${hh}:${mi}`;
}

// 사이트 id로 사이트 정보를 찾습니다.
function findSite(siteId) {
  return sites.find((site) => site.id === siteId);
}

// 어떤 폴더에 속한 사이트만 골라냅니다.
function sitesInFolder(folderId) {
  return sites.filter((site) => site.folder_id === folderId);
}

// 공지가 속한 폴더: 게시판이 있으면 게시판의 폴더(게시판을 다른 폴더로 옮긴 경우 반영),
// 게시판을 지운 공지는 공지에 저장해 둔 폴더(folder_id)
function folderOfNotice(notice) {
  const site = findSite(notice.site_id);
  return site ? site.folder_id : notice.folder_id;
}

// 어떤 폴더에 속한 공지만 골라냅니다 (최근 수집 순서).
function noticesInFolder(folderId) {
  return notices
    .filter((notice) => folderOfNotice(notice) === folderId)
    .sort((a, b) => b.collected_at.localeCompare(a.collected_at));
}


// ---------- 읽음 / 읽지 않음 저장 ----------

// read_at 칸(확인한 시각)이 DB에 있는지. supabase-readat.sql 을 실행하기 전이면 false 로 바뀌고 read 만 저장합니다.
let hasReadAt = true;

// 공지 여러 개를 읽음(true) 또는 읽지 않음(false)으로 저장합니다.
// 읽음으로 바꿀 때는 확인한 시각(read_at)도 함께 저장해, 확인한 공지 칸에서 가장 나중에 확인한 공지가 맨 위로 오게 합니다.
async function setRead(ids, read) {
  const readAt = read ? new Date().toISOString() : null;
  let { error } = await db
    .from("notices")
    .update(hasReadAt ? { read, read_at: readAt } : { read })
    .in("id", ids);
  // read_at 칸이 아직 없으면(SQL 실행 전) read 만 다시 저장
  if (error && hasReadAt && String(error.message).includes("read_at")) {
    hasReadAt = false;
    ({ error } = await db.from("notices").update({ read }).in("id", ids));
  }
  if (error) {
    showSaveError(error);
    return false;
  }
  notices.forEach((notice) => {
    if (ids.includes(notice.id)) {
      notice.read = read;
      notice.read_at = readAt;
    }
  });
  return true;
}

// ---------- 화면 그리기 ----------

// 왼쪽 폴더 목록
function renderFolders() {
  const list = document.querySelector("#folder-list");
  list.innerHTML = "";

  // sort_order 순서대로 보여줍니다 (폴더 설정 화면에서 바꾼 순서). slice()로 복사본을 정렬해 원본은 그대로 둡니다.
  const sorted = folders.slice().sort((a, b) => a.sort_order - b.sort_order);

  sorted.forEach((folder) => {
    const unread = noticesInFolder(folder.id).filter((n) => !n.read).length;

    const btn = document.createElement("button");
    btn.className = "folder-btn";
    if (viewMode === "folder" && folder.id === currentFolderId) btn.classList.add("active");

    btn.innerHTML = `<span class="folder-name"></span>`;
    // 사용자가 입력한 글자는 textContent 로 넣습니다 (글자 속 HTML이 실행되지 않도록)
    btn.querySelector(".folder-name").textContent = folder.name;
    if (unread > 0) {
      btn.innerHTML += `<span class="badge">${unread}</span>`;
    }

    btn.addEventListener("click", () => {
      if (currentFolderId !== folder.id) clearSearch(); // 다른 폴더로 가면 검색어를 비움
      currentFolderId = folder.id;
      viewMode = "folder"; // 스크랩 화면에 있었으면 공지 화면으로
      render();
    });
    list.appendChild(btn);
  });
}

// 사이드바 아래: 저장 공간 사용량 막대
// 평소 초록 / 70% 이상 주황 / 90% 이상 빨강
function renderStorageMeter() {
  const meter = document.querySelector("#storage-meter");
  const fill = document.querySelector("#storage-fill");
  const percentText = document.querySelector("#storage-percent");
  meter.classList.remove("hidden");

  // 색깔 클래스: 한 번 모두 떼고 해당하는 것만 붙입니다.
  fill.classList.remove("level-ok", "level-warn", "level-danger", "level-unknown");

  // 조회에 실패하면 막대 전체를 회색 빗금으로 채우고 "조회 실패"를 표시합니다.
  if (storageUsage.failed) {
    fill.classList.add("level-unknown");
    fill.style.width = "100%";
    percentText.textContent = "조회 실패";
    meter.dataset.tip = "사용량을 조회하지 못했습니다 (F12 Console에서 원인 확인)";
    return;
  }

  const percent = (storageUsage.used_mb / storageUsage.limit_mb) * 100;
  fill.style.width = Math.min(percent, 100) + "%"; // 막대 길이 (100%를 넘지 않게)

  if (percent >= 90) fill.classList.add("level-danger");
  else if (percent >= 70) fill.classList.add("level-warn");
  else fill.classList.add("level-ok");

  // 10% 미만은 소수점 한 자리까지 (예: 1.6%), 그 이상은 정수로 (예: 27%)
  const text = percent < 10 ? percent.toFixed(1) : Math.round(percent);
  percentText.textContent = text + "%";
  // 마우스를 올리면(휴대폰은 누르면) MB 단위 사용량을 말풍선으로 보여 줍니다.
  // dataset.tip 은 HTML의 data-tip 속성이 되고, style.css 가 이 글자를 말풍선에 그립니다.
  meter.dataset.tip = `${storageUsage.used_mb.toFixed(1)}MB / ${storageUsage.limit_mb}MB 사용`;
}

// 가운데 위: 폴더 이름, 마지막 수집 시각, 용량 알림
function renderHead() {
  const folder = folders.find((f) => f.id === currentFolderId);
  const siteCount = sitesInFolder(currentFolderId).length;

  document.querySelector("#folder-title").textContent = folder.name;
  document.querySelector("#folder-sub").textContent =
    `사이트 ${siteCount}곳, 마지막 수집 ${collector.last_collect ? formatDate(collector.last_collect) : "기록 없음"}`;

  const percent = Math.round((storageUsage.used_mb / storageUsage.limit_mb) * 100);
  const alertBox = document.querySelector("#storage-alert");
  // 80% 이상이고, 사용자가 x로 닫지 않았을 때만 보여 줍니다.
  if (percent >= 80 && !alertClosed) {
    document.querySelector("#storage-alert-text").textContent =
      `저장 공간이 부족합니다 (${percent}% 사용). 확인한 공지를 정리해 주세요.`;
    alertBox.classList.remove("hidden");
  } else {
    alertBox.classList.add("hidden");
  }
}

// 공지 목록 하나를 그립니다 (새로운 공지 칸, 확인한 공지 칸에 같이 사용)
function renderNoticeList(listId, items, emptyText) {
  const list = document.querySelector(listId);
  list.innerHTML = "";

  if (items.length === 0) {
    list.innerHTML = `<li class="empty">${emptyText}</li>`;
    return;
  }

  items.forEach((notice) => {
    const site = findSite(notice.site_id);

    const li = document.createElement("li");
    li.className = "notice";
    if (!notice.read) li.classList.add("unread");

    li.innerHTML = `
      <input type="checkbox" class="notice-check" data-id="${notice.id}">
      <div class="notice-body">
        <a class="notice-title" href="${notice.link}"></a>
        <div class="notice-meta">
          <span class="site-tag"></span>
          <span>${formatDate(notice.collected_at)}</span>
        </div>
      </div>
      <button class="scrap-btn" title="스크랩"></button>`;
    li.querySelector(".notice-title").textContent = notice.title;
    setupScrapButton(li.querySelector(".scrap-btn"), notice);
    li.querySelector(".site-tag").textContent = site ? site.name : notice.site_name || ""; // 지운 게시판은 저장해 둔 이름

    // 제목 클릭: 원문을 새 탭으로 열고, 읽음으로 바꿔 확인한 공지로 옮깁니다.
    li.querySelector(".notice-title").addEventListener("click", async (event) => {
      event.preventDefault(); // 링크의 기본 동작(현재 탭 이동)을 막음
      // 새 탭은 클릭하자마자 열어야 합니다 (기다린 뒤에 열면 브라우저가 팝업으로 막을 수 있음)
      window.open(notice.link, "_blank", "noopener");
      if (notice.read) return; // 이미 읽은 공지면 저장할 것이 없음

      // DB의 read 값을 true로 바꿉니다: notices 테이블에서 id가 이 공지인 줄을 수정
      // DB의 read 값을 true로(확인한 시각도 함께) 바꾸고, 성공하면 다시 그림
      if (await setRead([notice.id], true)) render();
    });

    list.appendChild(li);
  });
}

// ---------- 중복 정리 ----------

// 제목 비교용 글자: 앞뒤 공백을 빼고, 띄어쓰기 여러 개는 하나로 봅니다.
function titleKey(title) {
  return title.trim().replace(/\s+/g, " ");
}

// 지금 폴더에서 제목이 같은 공지가 2건 이상인 묶음 목록 (새로운 공지, 확인한 공지 모두)
function dupGroups(folderId) {
  const byTitle = new Map(); // 제목 -> 그 제목의 공지들
  noticesInFolder(folderId).forEach((notice) => {
    const key = titleKey(notice.title);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(notice);
  });
  return Array.from(byTitle.entries())
    .filter(([, list]) => list.length >= 2)
    .map(([title, list]) => ({ title, list }));
}

// 중복 정리 화면: 묶음 제목 줄(▶ 접힘 / ▼ 펼침)과 펼친 묶음 안의 공지들
function renderDup() {
  const groups = dupGroups(currentFolderId);
  document.querySelector("#dup-count").textContent = groups.length;

  const list = document.querySelector("#dup-list");
  list.innerHTML = "";
  if (groups.length === 0) {
    list.innerHTML = `<li class="empty">이 폴더에는 제목이 같은 공지가 없습니다.</li>`;
    return;
  }

  groups.forEach((group) => {
    const open = openDupGroups.has(group.title);
    const li = document.createElement("li");
    li.className = "dup-group";
    li.innerHTML = `
      <button type="button" class="dup-head">
        <span class="dup-icon">${open ? "▼" : "▶"}</span>
        <span class="dup-title"></span>
        <span class="dup-num">${group.list.length}건</span>
      </button>
      <ul class="dup-items${open ? "" : " hidden"}"></ul>`;
    li.querySelector(".dup-title").textContent = group.title;

    // 제목 줄을 누르면 펼치고 접습니다.
    li.querySelector(".dup-head").addEventListener("click", () => {
      if (openDupGroups.has(group.title)) openDupGroups.delete(group.title);
      else openDupGroups.add(group.title);
      render();
    });

    const items = li.querySelector(".dup-items");
    group.list.forEach((notice) => {
      const site = findSite(notice.site_id);
      const row = document.createElement("li");
      row.className = "notice";
      if (!notice.read) row.classList.add("unread");
      row.innerHTML = `
        <input type="checkbox" class="notice-check" data-id="${notice.id}">
        <div class="notice-body">
          <a class="notice-title" href="${notice.link}"></a>
          <div class="notice-meta">
            <span>${formatDate(notice.collected_at)}</span>
            <span>${notice.read ? "확인한 공지" : "새로운 공지"}</span>
          </div>
        </div>`;
      // 묶음 안에서는 제목이 모두 같으므로, 제목 대신 게시판 이름을 보여 줍니다. (누르면 그 게시판의 원문)
      row.querySelector(".notice-title").textContent = site ? site.name : notice.site_name || "(지운 게시판)";
      row.querySelector(".notice-title").addEventListener("click", async (event) => {
        event.preventDefault();
        window.open(notice.link, "_blank", "noopener");
        if (notice.read) return;
        if (await setRead([notice.id], true)) render();
      });
      items.appendChild(row);
    });
    list.appendChild(li);
  });
}

// ---------- 스크랩 ----------

// 이 링크를 스크랩했는지 찾습니다 (스크랩은 링크로 구분, 같은 링크는 한 번만)
function findScrap(link) {
  return scraps.find((scrap) => scrap.link === link);
}

// 공지 줄의 별 버튼: 빈 별(☆)을 누르면 스크랩, 채운 별(★)을 누르면 스크랩 해제
function setupScrapButton(button, notice) {
  const scrapped = !!findScrap(notice.link); // !! : 찾았으면 true, 없으면 false
  button.textContent = scrapped ? "★" : "☆";
  button.classList.toggle("on", scrapped);
  button.title = scrapped ? "스크랩 해제" : "스크랩";

  button.addEventListener("click", async () => {
    const scrap = findScrap(notice.link);
    if (scrap) {
      await removeScraps([scrap.id]);
      return;
    }
    await addScraps([notice]);
  });
}

// 공지 여러 개를 스크랩합니다 (별 버튼은 1개, "스크랩" 버튼은 체크한 공지 전부).
// 이미 스크랩한 공지는 건너뜁니다.
async function addScraps(noticeList) {
  if (!scrapReady) {
    alert("스크랩 표가 아직 없습니다. Supabase SQL Editor 에서 supabase-scrap.sql 을 먼저 실행해 주세요.");
    return;
  }
  // 공지 정보를 스크랩 표에 복사해 둡니다 (나중에 공지를 지워도 스크랩은 남도록)
  const rows = noticeList
    .filter((notice) => !findScrap(notice.link))
    .map((notice) => {
      const site = findSite(notice.site_id);
      return {
        folder_id: folderOfNotice(notice),
        site_name: site ? site.name : notice.site_name || "",
        title: notice.title,
        link: notice.link,
      };
    });
  if (rows.length === 0) return render(); // 모두 이미 스크랩됨 (체크만 풀어 줌)

  // 여러 줄을 한 번에 넣고(insert 에 배열), 만들어진 줄들을 돌려받습니다(select).
  const { data, error } = await db.from("scraps").insert(rows).select();
  if (error) return showSaveError(error);
  scraps.unshift(...data); // unshift: 목록 맨 앞에 넣기 (최근 스크랩이 위로), ... 은 배열을 하나씩 풀어 넣기
  render();
}

// 스크랩 여러 개를 해제(삭제)합니다. 공지 자체는 지워지지 않습니다.
async function removeScraps(ids) {
  const { error } = await db.from("scraps").delete().in("id", ids);
  if (error) return showSaveError(error);
  scraps = scraps.filter((scrap) => !ids.includes(scrap.id));
  render();
}

// 왼쪽 "스크랩" 항목: 스크랩 화면일 때 강조, 오른쪽에 스크랩 개수
function renderScrapNav() {
  document.querySelector("#scrap-nav").classList.toggle("active", viewMode === "scrap");
  const countBadge = document.querySelector("#scrap-nav-count");
  const activeCount = scraps.filter((scrap) => !scrap.done_at).length; // 완료로 옮긴 것은 빼고 셈
  countBadge.textContent = activeCount;
  countBadge.classList.toggle("hidden", activeCount === 0);
}

// 스크랩 화면: 폴더 고르기(전체 / 폴더별)와 스크랩 목록
function renderScrap() {
  // 폴더 고르기 칸: 맨 위 "전체", 그 아래 폴더 순서대로
  const select = document.querySelector("#scrap-folder");
  const sorted = folders.slice().sort((a, b) => a.sort_order - b.sort_order);
  select.innerHTML = `<option value="all">전체</option>`;
  sorted.forEach((folder) => {
    const option = document.createElement("option");
    option.value = folder.id;
    option.textContent = folder.name;
    select.appendChild(option);
  });
  // 고른 폴더가 지워졌으면 전체로
  if (scrapFolderFilter !== "all" && !folders.some((f) => f.id === scrapFolderFilter)) {
    scrapFolderFilter = "all";
  }
  select.value = String(scrapFolderFilter);

  const inFolder = scraps.filter((scrap) => scrapFolderFilter === "all" || scrap.folder_id === scrapFolderFilter);
  // 위 칸: 완료하지 않은 스크랩 (최근 스크랩 순서)
  const activeItems = inFolder
    .filter((scrap) => !scrap.done_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (scrapDdaySort) sortByDday(activeItems);
  // 아래 칸: 완료한 스크랩 (가장 나중에 완료한 것이 위로)
  const doneItems = inFolder
    .filter((scrap) => scrap.done_at)
    .sort((a, b) => b.done_at.localeCompare(a.done_at));
  if (scrapDdaySort) sortByDday(doneItems);
  document.querySelector("#scrap-dday-sort").checked = scrapDdaySort;

  document.querySelector("#folder-title").textContent = "스크랩";
  document.querySelector("#folder-sub").textContent = scrapReady
    ? "별(☆)을 눌러 모아 둔 공지입니다. 공지 목록에서 지워도 스크랩은 남습니다."
    : "스크랩 표가 아직 없습니다. Supabase SQL Editor 에서 supabase-scrap.sql 을 실행해 주세요.";
  document.querySelector("#scrap-count").textContent = activeItems.length;
  document.querySelector("#scrap-done-count").textContent = doneItems.length;
  document.querySelector("#scrap-all").checked = false;
  document.querySelector("#scrap-done-all").checked = false;

  renderScrapList(document.querySelector("#scrap-list"), activeItems, "스크랩한 공지가 없습니다.");
  renderScrapList(document.querySelector("#scrap-done-list"), doneItems, "완료한 스크랩이 없습니다.");
}

// 스크랩 목록 한 칸 그리기 (위 스크랩 칸, 아래 완료 칸 공용)
function renderScrapList(list, items, emptyText) {
  list.innerHTML = "";
  if (items.length === 0) {
    list.innerHTML = `<li class="empty">${emptyText}</li>`;
    return;
  }

  items.forEach((scrap) => {
    const li = document.createElement("li");
    li.className = "notice";
    li.innerHTML = `
      <input type="checkbox" class="notice-check" data-id="${scrap.id}">
      <label class="dday" title="마감일 정하기"><span class="dday-text"></span><input type="date"></label>
      <div class="notice-body">
        <a class="notice-title scrap-title" href="${scrap.link}"></a>
        <div class="notice-meta">
          <span class="folder-tag"></span>
          <span class="site-tag"></span>
          <span>${formatDate(scrap.created_at)}</span>
        </div>
      </div>
      <button class="scrap-btn on" title="스크랩 해제">★</button>`;
    li.querySelector(".notice-title").textContent = scrap.title;
    li.querySelector(".site-tag").textContent = scrap.site_name || "";

    // 전체를 볼 때만 어느 폴더의 스크랩인지 표시
    const folder = folders.find((f) => f.id === scrap.folder_id);
    const folderTag = li.querySelector(".folder-tag");
    if (scrapFolderFilter === "all" && folder) folderTag.textContent = folder.name;
    else folderTag.remove();

    // 제목 클릭: 원문을 새 탭으로 열고, 아직 안 읽은 공지면 읽음 처리 (스크랩/완료 칸은 그대로)
    li.querySelector(".notice-title").addEventListener("click", async (event) => {
      event.preventDefault();
      window.open(scrap.link, "_blank", "noopener");
      const notice = notices.find((n) => n.link === scrap.link && !n.read);
      if (!notice) return;
      if (await setRead([notice.id], true)) render();
    });

    setupDday(li.querySelector(".dday"), scrap);
    li.querySelector(".scrap-btn").addEventListener("click", () => removeScraps([scrap.id]));
    list.appendChild(li);
  });
}

// ---------- D-day ----------
// 오늘부터 마감일(YYYY-MM-DD)까지 남은 날 수. 오늘이면 0, 지났으면 음수
function daysLeft(dueDate) {
  const [y, m, d] = dueDate.split("-").map(Number);
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((new Date(y, m - 1, d) - start) / 86400000);
}

// D-day 가까운 순서로 정렬 (지난 것이 맨 위, 날짜 없는 것은 맨 아래에 원래 순서대로)
function sortByDday(items) {
  const order = new Map(items.map((item, i) => [item.id, i]));
  items.sort((a, b) => {
    if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date) || order.get(a.id) - order.get(b.id);
    if (a.due_date) return -1;
    if (b.due_date) return 1;
    return order.get(a.id) - order.get(b.id);
  });
}

// 공지 왼쪽 D-day 타원: 글자와 색을 정하고, 누르면 달력으로 마감일을 고름 (달력에서 지우면 D-?)
function setupDday(label, scrap) {
  const text = label.querySelector(".dday-text");
  const input = label.querySelector("input");
  label.className = "dday";
  if (!scrap.due_date) {
    text.textContent = "D-?";
    label.classList.add("none");
  } else {
    const left = daysLeft(scrap.due_date);
    text.textContent = left > 0 ? `D-${left}` : left === 0 ? "D-Day" : `D+${-left}`;
    label.classList.add(left <= 1 ? "red" : left <= 3 ? "orange" : "green");
    label.title = `마감일 ${scrap.due_date.replaceAll("-", ".")} (눌러서 바꾸기)`;
  }
  input.value = scrap.due_date || "";
  // PC 크롬은 입력칸을 눌러도 달력이 바로 안 열리는 경우가 있어 직접 엽니다.
  input.addEventListener("click", (event) => {
    if (input.showPicker) {
      event.preventDefault();
      try { input.showPicker(); } catch (e) {}
    }
  });
  input.addEventListener("change", async () => {
    const value = input.value || null;
    if (value === (scrap.due_date || null)) return;
    if (await setScrapDue(scrap.id, value)) render();
  });
}

// 스크랩 한 개의 마감일 저장 (null 이면 지움)
async function setScrapDue(id, dueDate) {
  const { error } = await db.from("scraps").update({ due_date: dueDate }).eq("id", id);
  if (error) {
    if (String(error.message).includes("due_date")) {
      alert("D-day 를 쓰려면 Supabase SQL Editor 에서 supabase-scrap-dday.sql 을 먼저 실행해 주세요.");
    } else {
      showSaveError(error);
    }
    return false;
  }
  const scrap = scraps.find((s) => s.id === id);
  if (scrap) scrap.due_date = dueDate;
  return true;
}

// 스크랩 여러 개를 완료(done=true) 또는 완료 취소(false)로 저장합니다.
// 완료한 시각(done_at)을 저장하고, 값이 있으면 아래 완료 칸에 나옵니다.
async function setScrapDone(ids, done) {
  const doneAt = done ? new Date().toISOString() : null;
  const { error } = await db.from("scraps").update({ done_at: doneAt }).in("id", ids);
  if (error) {
    if (String(error.message).includes("done_at")) {
      alert("완료 칸을 쓰려면 Supabase SQL Editor 에서 supabase-scrap-done.sql 을 먼저 실행해 주세요.");
    } else {
      showSaveError(error);
    }
    return false;
  }
  scraps.forEach((scrap) => {
    if (ids.includes(scrap.id)) scrap.done_at = doneAt;
  });
  return true;
}

// 가운데: 새로운 공지와 확인한 공지
function renderNotices() {
  const items = noticesInFolder(currentFolderId);
  // 검색어가 있으면 제목에 그 글자가 들어간 공지만 (영문 대소문자 무시)
  const match = (notice, section) =>
    !searchText[section] || notice.title.toLowerCase().includes(searchText[section].trim().toLowerCase());
  const newItems = items.filter((n) => !n.read && match(n, "new"));
  // 확인한 공지: 가장 나중에 확인한 공지가 맨 위 (확인한 시각 read_at 순서, 시각이 없는 예전 공지는 그 아래 수집 순서)
  const readItems = items
    .filter((n) => n.read && match(n, "read"))
    .sort((a, b) => (b.read_at || "").localeCompare(a.read_at || "") || b.collected_at.localeCompare(a.collected_at));

  document.querySelector("#new-count").textContent = newItems.length;
  document.querySelector("#read-count").textContent = readItems.length;

  renderNoticeList("#new-list", newItems, searchText.new ? "검색 결과가 없습니다." : "새로운 공지가 없습니다.");
  renderNoticeList("#read-list", readItems, searchText.read ? "검색 결과가 없습니다." : "확인한 공지가 없습니다.");

  // 다시 그렸으니 전체 선택 체크도 풀어 둡니다.
  document.querySelector("#new-all").checked = false;
  document.querySelector("#read-all").checked = false;
}

// 오른쪽: 이 폴더의 사이트 목록과 수집 상태
function renderSites() {
  const list = document.querySelector("#site-list");
  list.innerHTML = "";
  const folderSites = sitesInFolder(currentFolderId);

  if (folderSites.length === 0) {
    list.innerHTML = `<li class="empty">등록된 사이트가 없습니다. 설정에서 추가하세요.</li>`;
  }

  folderSites.forEach((site) => {
    const li = document.createElement("li");
    li.className = "site";
    li.innerHTML = `
      <div class="site-info">
        <div class="site-name"></div>
        <div class="site-keywords"></div>
      </div>
      <span class="status status-${site.last_status}">${STATUS_TEXT[site.last_status]}</span>`;
    li.querySelector(".site-name").textContent = site.name;
    li.querySelector(".site-keywords").textContent =
      site.keywords.length > 0 ? "키워드: " + site.keywords.join(", ") : "키워드 없음 (전체)";
    list.appendChild(li);
  });

  // 설정 버튼은 지금 폴더를 주소에 붙여서 엽니다 (예: settings.html?folder=2)
  document.querySelector("#settings-link").href = `settings.html?folder=${currentFolderId}`;
}

// 화면 전체를 다시 그립니다.
function render() {
  renderFolders();
  renderScrapNav();
  renderStorageMeter();

  // 스크랩 화면과 공지 화면에서 보이는 칸을 바꿉니다 (style.css 의 scrap-mode)
  document.body.classList.toggle("scrap-mode", viewMode === "scrap");
  document.querySelector("#scrap-filter").classList.toggle("hidden", viewMode !== "scrap");
  document.querySelector("#panel-scrap").classList.toggle("hidden", viewMode !== "scrap");
  document.querySelector("#panel-scrap-done").classList.toggle("hidden", viewMode !== "scrap");
  if (viewMode === "scrap") {
    document.querySelector("#storage-alert").classList.add("hidden");
    renderScrap();
    return;
  }

  // 폴더가 하나도 없으면 안내만 보여 줍니다.
  if (currentFolderId === null) {
    document.querySelector("#folder-title").textContent = "폴더가 없습니다";
    document.querySelector("#folder-sub").textContent = "왼쪽 + 버튼으로 폴더를 추가해 주세요.";
    return;
  }

  renderHead();
  renderSites();

  // 중복 정리 버튼: 묶음 수 표시, 중복 정리 화면에서는 "공지 목록"으로 돌아가는 버튼
  const dupCount = dupGroups(currentFolderId).length;
  document.querySelector("#dup-btn").innerHTML =
    viewMode === "dup" ? "공지 목록으로" : `중복 정리 <span class="count">${dupCount}</span>`;
  document.body.classList.toggle("dup-mode", viewMode === "dup");
  document.querySelector("#panel-dup").classList.toggle("hidden", viewMode !== "dup");
  if (viewMode === "dup") renderDup();
  else renderNotices();
}

// DB 사용량을 조회합니다. (SQL Editor에서 만든 get_db_size 함수를 rpc 로 부름)
// 실패해도 공지 화면은 그대로 보여야 하므로, 오류는 Console에만 남기고 넘어갑니다.
async function loadStorageUsage() {
  await authReady; // 로그인한 사람만 조회 가능
  const { data, error } = await db.rpc("get_db_size"); // 결과: 바이트 단위 숫자
  if (error) {
    console.warn("저장 용량 조회 실패:", error);
    storageUsage.failed = true;
    return;
  }
  storageUsage.failed = false;
  storageUsage.used_mb = data / 1024 / 1024; // 바이트를 MB로 (1MB = 1024 x 1024 바이트)
}

// DB에서 폴더, 사이트, 공지, 수집 기록을 읽어 온 뒤 화면을 그립니다.
async function loadData() {
  try {
    folders = await loadTable("folders", "sort_order");
    if (folders.length === 0) {
      // 처음 가입한 사람: 폴더가 하나도 없으면 기본 폴더를 하나 만들어 줍니다.
      const { data, error } = await db.from("folders").insert({ name: "내 공지", sort_order: 1 }).select().single();
      if (error) throw error;
      folders = [data];
    }
    sites = await loadTable("sites", "id");
    notices = await loadTable("notices", "collected_at", false); // false: 최근 것부터
    // 스크랩: 표가 아직 없어도(SQL 실행 전) 공지 화면은 보이도록 따로 처리
    try {
      scraps = await loadTable("scraps", "created_at", false);
      scrapReady = true;
    } catch (error) {
      console.warn("스크랩 읽기 실패 (supabase-scrap.sql 실행 여부 확인):", error);
      scraps = [];
      scrapReady = false;
    }
    const collectorRows = await loadTable("collector", "id");
    collector = collectorRows[0] || { last_collect: null }; // 기록이 없으면 빈 값
    await loadStorageUsage();

    // 주소의 폴더가 없으면 첫 번째 폴더로 (폴더가 아예 없으면 null)
    if (!folders.some((f) => f.id === currentFolderId)) {
      currentFolderId = folders.length > 0 ? folders[0].id : null;
    }
    render();
  } catch (error) {
    // try 안에서 오류가 나면 여기로 옵니다. 화면에 알리고, 자세한 내용은 Console에 남깁니다.
    console.error("DB 읽기 실패:", error);
    document.querySelector("#folder-title").textContent = "데이터를 불러오지 못했습니다";
    document.querySelector("#folder-sub").textContent = error.message;
  }
}


// ---------- 버튼 연결 ----------

// 폴더 추가: + 버튼으로 입력칸을 열고 닫습니다.
document.querySelector("#add-folder-btn").addEventListener("click", () => {
  const form = document.querySelector("#add-folder-form");
  form.classList.toggle("hidden");
  document.querySelector("#new-folder-name").focus();
});

// 폴더 추가: 입력칸에서 추가를 누르면 폴더를 만듭니다.
document.querySelector("#add-folder-form").addEventListener("submit", async (event) => {
  event.preventDefault(); // 폼의 기본 동작(페이지 새로고침)을 막음
  const input = document.querySelector("#new-folder-name");
  const name = input.value.trim();
  if (name === "") return;

  // 맨 아래 순서 번호 = 지금 가장 큰 번호 + 1
  const maxOrder = folders.reduce((max, f) => Math.max(max, f.sort_order), 0);

  // DB에 새 폴더를 넣고(insert), 만들어진 줄을 그대로 돌려받습니다(select, single).
  // id는 DB가 자동으로 붙여 주므로, 돌려받은 줄에서 꺼내 씁니다.
  const { data: newFolder, error } = await db
    .from("folders")
    .insert({ name: name, sort_order: maxOrder + 1 })
    .select()
    .single();
  if (error) return showSaveError(error);

  folders.push(newFolder);
  currentFolderId = newFolder.id;
  viewMode = "folder";

  input.value = "";
  document.querySelector("#add-folder-form").classList.add("hidden");
  render();
});

// 전체 선택과 선택 삭제 (section 은 "new" 또는 "read")
function setupListTools(section) {
  const checkAll = document.querySelector(`#${section}-all`);

  // 전체 선택 칸이 있는 칸만 (중복 정리 칸은 전체 선택 대신 "1개만 남기기")
  if (checkAll) checkAll.addEventListener("change", () => {
    document.querySelectorAll(`#${section}-list .notice-check`).forEach((box) => {
      box.checked = checkAll.checked;
    });
  });

  document.querySelector(`#${section}-delete`).addEventListener("click", async () => {
    const checked = document.querySelectorAll(`#${section}-list .notice-check:checked`);
    if (checked.length === 0) return;

    const ids = Array.from(checked).map((box) => Number(box.dataset.id));

    // DB에서 고른 공지를 삭제합니다: id가 ids 목록 안에 있는(in) 줄 전부
    const { error } = await db.from("notices").delete().in("id", ids);
    if (error) return showSaveError(error);

    // 화면 데이터에서도 뺍니다. 뒤에서부터 지워야 순서가 꼬이지 않습니다.
    for (let i = notices.length - 1; i >= 0; i--) {
      if (ids.includes(notices[i].id)) notices.splice(i, 1);
    }
    render();
  });
}

setupListTools("new");
setupListTools("read");
setupListTools("dup"); // 중복 정리 화면의 전체 선택, 선택 삭제 (같은 방식)

// 제목 검색: 글자를 입력할 때마다 그 칸의 목록만 다시 그립니다.
function clearSearch() {
  ["new", "read"].forEach((section) => {
    searchText[section] = "";
    document.querySelector(`#${section}-search`).value = "";
  });
}
["new", "read"].forEach((section) => {
  document.querySelector(`#${section}-search`).addEventListener("input", (event) => {
    searchText[section] = event.target.value;
    renderNotices();
  });
});

// 1개만 남기기: 이 폴더의 중복 묶음마다 가장 최근에 수집한 공지 1건만 남기고 나머지를 삭제합니다.
document.querySelector("#dup-keep-one").addEventListener("click", async () => {
  const groups = dupGroups(currentFolderId);
  if (groups.length === 0) return;
  // 묶음 안 공지는 최근 수집 순서라 맨 앞(0번)이 가장 최근 것: 나머지(1번부터)를 지움
  const ids = groups.flatMap((group) => group.list.slice(1).map((notice) => notice.id));
  if (!confirm(`중복 묶음 ${groups.length}개에서 가장 최근에 수집한 공지 1건씩만 남기고 ${ids.length}건을 삭제합니다.`)) return;

  const { error } = await db.from("notices").delete().in("id", ids);
  if (error) return showSaveError(error);
  for (let i = notices.length - 1; i >= 0; i--) {
    if (ids.includes(notices[i].id)) notices.splice(i, 1);
  }
  render();
});

// ---------- 공지 직접 추가 ----------
// "+ 공지 추가" 버튼: 지금 폴더에 제목과 주소를 적어 새로운 공지로 넣습니다. (수집하지 않는 사이트의 공지를 따로 모아 둘 때)
const addModal = document.querySelector("#add-notice-modal");
function showAddError(text) {
  const box = document.querySelector("#add-notice-error");
  box.textContent = text;
  box.classList.toggle("hidden", !text);
}
document.querySelector("#add-notice-btn").addEventListener("click", () => {
  const folder = folders.find((f) => f.id === currentFolderId);
  if (!folder) return;
  document.querySelector("#add-notice-folder").textContent = `"${folder.name}" 폴더의 새로운 공지로 추가합니다.`;
  document.querySelector("#add-notice-form").reset();
  showAddError("");
  addModal.classList.remove("hidden");
  document.querySelector("#add-notice-title").focus();
});
document.querySelector("#add-notice-cancel").addEventListener("click", () => addModal.classList.add("hidden"));
// 창 바깥(어두운 부분)을 누르면 닫기
addModal.addEventListener("click", (event) => {
  if (event.target === addModal) addModal.classList.add("hidden");
});
document.querySelector("#add-notice-form").addEventListener("submit", async (event) => {
  event.preventDefault(); // 폼 기본 동작(페이지 새로고침) 막기
  const title = document.querySelector("#add-notice-title").value.trim();
  let link = document.querySelector("#add-notice-link").value.trim();
  const siteName = document.querySelector("#add-notice-site").value.trim() || "직접 추가";
  if (!title) return showAddError("제목을 입력하세요.");
  if (!/^https?:\/\//i.test(link)) link = "https://" + link; // 주소 앞 https:// 를 빠뜨렸으면 붙여 줌
  try {
    link = new URL(link).href; // 주소 모양이 맞는지 확인
  } catch (e) {
    return showAddError("주소 모양이 올바르지 않습니다.");
  }
  if (notices.some((n) => n.link === link)) return showAddError("같은 주소의 공지가 이미 있습니다.");

  const { data, error } = await db
    .from("notices")
    .insert({
      title,
      link,
      folder_id: currentFolderId,
      site_name: siteName,
      read: false,
      collected_at: new Date().toISOString(),
    })
    .select()
    .single();
  if (error) {
    // 23505: 같은 주소가 이미 있음 (다른 폴더에 있거나 화면에 아직 안 불러온 경우)
    return showAddError(error.code === "23505" ? "같은 주소의 공지가 이미 있습니다." : "저장하지 못했습니다: " + error.message);
  }
  notices.push(data);
  addModal.classList.add("hidden");
  viewMode = "folder"; // 중복 정리 화면에 있었으면 공지 목록으로
  render();
});

// 중복 정리 버튼: 폴더 공지 화면 <-> 중복 정리 화면
document.querySelector("#dup-btn").addEventListener("click", () => {
  viewMode = viewMode === "dup" ? "folder" : "dup";
  render();
});

// 왼쪽 "스크랩" 항목: 스크랩 화면 열기
document.querySelector("#scrap-nav").addEventListener("click", () => {
  viewMode = "scrap";
  render();
});

// 스크랩 화면의 폴더 고르기: 전체 또는 폴더 하나
document.querySelector("#scrap-folder").addEventListener("change", (event) => {
  const value = event.target.value;
  scrapFolderFilter = value === "all" ? "all" : Number(value);
  render();
});

// D-day 순 체크: 켜면 마감일 가까운 순서, 끄면 원래 순서
document.querySelector("#scrap-dday-sort").addEventListener("change", (event) => {
  scrapDdaySort = event.target.checked;
  try { localStorage.setItem("scrapDdaySort", scrapDdaySort ? "1" : "0"); } catch (e) {}
  render();
});

// 스크랩 칸(위)과 완료 칸(아래)의 전체 선택, 스크랩 해제
[["#scrap-all", "#scrap-delete", "#scrap-list"], ["#scrap-done-all", "#scrap-done-delete", "#scrap-done-list"]].forEach(
  ([allId, deleteId, listId]) => {
    document.querySelector(allId).addEventListener("change", (event) => {
      document.querySelectorAll(`${listId} .notice-check`).forEach((box) => {
        box.checked = event.target.checked;
      });
    });
    document.querySelector(deleteId).addEventListener("click", () => {
      const ids = checkedScrapIds(listId);
      if (ids.length === 0) return;
      removeScraps(ids);
    });
  }
);

// 체크한 스크랩의 id 목록
function checkedScrapIds(listId) {
  const checked = document.querySelectorAll(`${listId} .notice-check:checked`);
  return Array.from(checked).map((box) => Number(box.dataset.id));
}

// 완료: 체크한 스크랩을 아래 완료 칸으로 옮깁니다. (이 버튼을 눌렀을 때만 옮겨짐)
document.querySelector("#scrap-done").addEventListener("click", async () => {
  const ids = checkedScrapIds("#scrap-list");
  if (ids.length === 0) return;
  if (await setScrapDone(ids, true)) render();
});

// 완료 취소: 완료 칸에서 체크한 스크랩을 위 스크랩 칸으로 되돌립니다.
document.querySelector("#scrap-undone").addEventListener("click", async () => {
  const ids = checkedScrapIds("#scrap-done-list");
  if (ids.length === 0) return;
  if (await setScrapDone(ids, false)) render();
});

// 체크한 공지의 id 목록 (section 은 "new" 또는 "read")
function checkedIds(section) {
  const checked = document.querySelectorAll(`#${section}-list .notice-check:checked`);
  return Array.from(checked).map((box) => Number(box.dataset.id));
}

// 읽음: 새로운 공지에서 고른 공지를 확인한 공지로 옮깁니다 (읽지 않음의 반대).
document.querySelector("#new-read").addEventListener("click", async () => {
  const ids = checkedIds("new");
  if (ids.length === 0) return;
  if (await setRead(ids, true)) render();
});

// 스크랩: 체크한 공지를 한꺼번에 스크랩합니다 (새로운 공지, 확인한 공지 칸 모두)
["new", "read"].forEach((section) => {
  document.querySelector(`#${section}-scrap`).addEventListener("click", () => {
    const ids = checkedIds(section);
    if (ids.length === 0) return;
    addScraps(notices.filter((notice) => ids.includes(notice.id)));
  });
});

// 읽지 않음: 확인한 공지에서 고른 공지를 새로운 공지로 되돌립니다.
document.querySelector("#read-unread").addEventListener("click", async () => {
  const checked = document.querySelectorAll("#read-list .notice-check:checked");
  if (checked.length === 0) return;

  const ids = Array.from(checked).map((box) => Number(box.dataset.id));

  // DB에서 고른 공지의 read 값을 false로 바꿉니다. (확인한 시각도 지움)
  if (await setRead(ids, false)) render();
});

// 사이드바 숨기기: body에 sidebar-hidden 클래스를 붙였다 뗐다 하면, style.css가 폴더 칸을 숨깁니다.
document.querySelector("#toggle-sidebar").addEventListener("click", () => {
  document.body.classList.toggle("sidebar-hidden");
});

// 저장 공간 알림의 x 버튼
document.querySelector("#storage-alert-close").addEventListener("click", () => {
  alertClosed = true;
  document.querySelector("#storage-alert").classList.add("hidden");
});

// 처음 화면 그리기: DB를 읽은 뒤에 그립니다.
loadData();
