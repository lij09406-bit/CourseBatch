import {Session, readPlayer} from "./session.mjs";
import {packagePart, destination, download} from "./save.mjs";

const byId = id => document.getElementById(id);
const courses = new Map();

const labels = {
  playing:"播放中", "manual-capture":"手动录制", paused:"已暂停", waiting:"缓冲中", seeking:"跳转中",
  stalled:"进度停滞", unknown:"状态未知", ended:"课程结束",
  muted:"播放器已静音", silent:"连续 10 秒未检测到声音", frozen:"采集画面 12 秒未收到新帧",
  "pause-timeout":"暂停已满 3 分钟", "stall-timeout":"进度停滞 90 秒",
  "unknown-timeout":"播放器失联 60 秒", manual:"手动结束", closed:"课程页关闭",
  navigation:"课程页已切换", "track-ended":"采集流断开", error:"播放器异常",
  "recorder-error":"录制异常", emptied:"视频源已切换", ratechange:"倍速切换",
  detected:"重新识别倍速", "frame-limit":"截图已满 240 张", "no-sound":"整段未检测到声音",
  "no-audio":"未收到录音数据"
};

function clock(seconds) {
  return [Math.floor(seconds/3600), Math.floor(seconds/60)%60, Math.floor(seconds)%60]
    .map(n => String(n).padStart(2,"0")).join(":");
}

function updateControls() {
  const rows = [...courses.values()];
  const selected = rows.filter(row => row.selected.checked);
  byId("count").textContent = "已选 " + selected.length + " / " + rows.length;
  byId("all").checked = !!rows.length && selected.length === rows.length;
  byId("all").indeterminate = selected.length > 0 && selected.length < rows.length;
  byId("begin").disabled = !selected.some(row => !row.start.disabled);
  byId("end").disabled = !selected.some(row => !row.stop.disabled);
  const live = rows.filter(row => !row.stop.disabled).length;
  const alerts = rows.filter(row => row.alert).length;
  byId("summary").textContent = "录制中 " + live + " 路　·　需留意 " + alerts + " 路";
  document.title = (live ? "录制 " + live + " 路 · " : "") + "CourseBatch 多路采集";
}

function createCourse(tab) {
  const card = byId("course").content.firstElementChild.cloneNode(true);
  const field = name => card.querySelector('[data-field="' + name + '"]');
  const video = card.querySelector("video");
  const meter = card.querySelector("meter");
  const bar = card.querySelector("progress");
  const start = field("start"), stop = field("stop"), selected = field("selected");
  const manualMode = field("manual");
  const status = field("status"), warning = field("warning"), failures = field("failures");
  let session, saved, review, completed, removed = false;
  const row = {
    tab, card, start, stop, selected,
    get alert() { return !!(warning.textContent || failures.childElementCount); },
    get busy() { return !!session || !!failures.childElementCount; },
    get completed() { return completed; },
    setQuiet(value) { session?.setQuiet(value); },
    close(reason) {
      removed = true;
      start.disabled = true;
      field("visit").disabled = reason === "closed";
      session?.stop(reason);
    },
    async sync() {
      const p = await readPlayer(tab.id);
      if (session || removed) return;
      showTime(p);
      if (!completed) badge(p ? (p.ended ? "已结束" : p.paused ? "已暂停" : "播放中") : "未检测到播放器，可选择手动采集");
    }
  };

  function badge(text, tone="") {
    field("state").textContent = text;
    field("state").dataset.tone = tone;
  }

  function showTime(p) {
    const position = Number.isFinite(p?.position) ? clock(p.position) : "进度未知";
    field("position").textContent = position + (p?.duration ? " / " + clock(p.duration) : "");
    field("speed").textContent = p?.speed ? p.speed + " ×" : "倍速未知";
    bar.value = p?.duration ? p.position / p.duration : 0;
  }

  function note(text) {
    const list = card.querySelector("ol");
    const entry = document.createElement("li");
    entry.textContent = new Date().toLocaleTimeString("zh-CN",{hour12:false}) + "　" + text;
    list.prepend(entry);
    if (list.childElementCount > 60) list.lastChild.remove();
    card.querySelector("details").hidden = false;
  }

  function reportResult() {
    const failed = failures.childElementCount;
    start.disabled = removed || !!failed;
    badge(failed ? "保存失败" : "已结束", failed || review ? "warn" : "");
    status.textContent = "已保存 " + saved + " 段" + (review ? "，其中 " + review + " 段待核对" : "") +
      (failed ? "，仍有 " + failed + " 段未保存，请保留本页。" : "。可展开采集记录查看路径。");
    updateControls();
  }

  async function save(data, chunks, ready) {
    const retry = document.createElement("button");
    const container = document.createElement("p");
    let url;
    async function attempt() {
      retry.disabled = true;
      try {
        if (!url) {
          url = URL.createObjectURL(await packagePart(data, chunks));
          chunks.length = 0;
          data.frames.length = 0;
        }
        await ready;
        const path = await download(url, destination(data));
        saved++;
        if (data.review) review++;
        if (data.warnings.length) note("第 " + data.part + " 段曾出现 " + data.warnings.map(code => labels[code]).join("、"));
        if (data.warnings.includes("no-sound")) warning.textContent = "整段未检测到声音，请核对播放器音量。";
        if (data.warnings.includes("no-audio")) warning.textContent = "缺少音频，仅保留已有截图和事件。";
        note("第 " + data.part + " 段已保存（" + labels[data.reason] + "） " + path);
        URL.revokeObjectURL(url);
        container.remove();
      } catch (error) {
        await ready;
        retry.textContent = "重试第 " + data.part + " 段";
        retry.disabled = false;
        retry.onclick = attempt;
        container.replaceChildren(error.message + " ", retry);
        failures.append(container);
        note("第 " + data.part + " 段保存失败");
      }
      if (completed) reportResult();
      else updateControls();
    }
    await attempt();
  }

  function change({state,warnings}) {
    note([state,...warnings].map(code => labels[code]).join(" · "));
  }

  function progress({state,player,warnings}, now, rms, data) {
    const notices = warnings.map(code => labels[code]);
    if (state === "manual-capture") notices.push("媒体进度和倍速未知，请手动结束；素材将进入待核对目录。");
    if (state === "unknown") notices.push("无法读取进度，失联 60 秒后保存。请检查课程页。");
    if (state === "stalled") notices.push("进度已停止，满 90 秒将自动保存。");
    if (state === "paused") notices.push("暂停满 3 分钟将自动保存。");
    if (data.frameError) notices.push("截图异常，录音继续。");
    if (player && ![1,1.25,1.5,1.75,2].includes(player.speed)) notices.push("此倍速需手动核对。");
    const text = notices.join("　");
    const changed = warning.textContent !== text || stop.disabled;
    warning.textContent = text;
    badge(state === "playing" ? "录制中" : labels[state], text ? "warn" : "live");
    showTime(player);
    meter.value = Math.min(1,rms*6);
    field("level").textContent = rms > 0.001 ? "有声" : "安静";
    status.textContent = "已录 " + clock(now) + "　·　第 " + data.part + " 段　·　截图 " +
      data.frames.length + " 张　·　结束后导出 " + data.part + " 段";
    stop.disabled = false;
    if (changed) updateControls();
  }

  function saving(reason, player) {
    if (player) showTime(player);
    stop.disabled = true;
    video.hidden = true;
    meter.value = 0;
    field("level").textContent = "已结束";
    badge("保存中");
    status.textContent = "正在按顺序导出 " + session.partNumber + " 段，请保留本页…";
    warning.textContent = ["ended","manual"].includes(reason) ? "" : labels[reason] + "，请核对最后一段。";
    note(labels[reason]);
    updateControls();
  }

  function done() {
    session = null;
    manualMode.disabled = false;
    completed = true;
    reportResult();
  }

  start.onclick = async () => {
    if (row.busy || removed) return;
    start.disabled = selected.checked = true;
    manualMode.disabled = true;
    video.hidden = completed = false;
    saved = review = 0;
    warning.textContent = "";
    status.textContent = "正在连接播放器…";
    badge("准备中");
    session = new Session(tab, video, {progress,change,note,save,saving,done});
    session.setQuiet(byId("quiet").checked);
    updateControls();
    try {
      await session.start(byId("autoplay").checked, manualMode.checked);
    } catch (error) {
      session = null;
      manualMode.disabled = false;
      video.hidden = true;
      start.disabled = removed;
      badge("未能启动","warn");
      status.textContent = "启动失败";
      warning.textContent = error.message;
      updateControls();
    }
  };
  stop.onclick = () => session?.stop("manual");
  selected.onchange = updateControls;
  field("title").textContent = tab.title || "课程 " + tab.id;
  field("visit").onclick = async () => {
    try {
      const target = await chrome.tabs.update(tab.id, {active:true});
      await chrome.windows.update(target.windowId, {focused:true});
    } catch {
      warning.textContent = "课程页已关闭。";
      updateControls();
    }
  };
  byId("courses").append(card);
  return row;
}

async function refresh(focusId, manual) {
  const registrations = await chrome.storage.session.get(null);
  const tabs = (await Promise.all(Object.entries(registrations)
    .filter(([key]) => key.startsWith("course:"))
    .map(async ([,entry]) => {
      const tab = await chrome.tabs.get(entry.id).catch(() => null);
      return tab && (!tab.url || tab.url === entry.url) ? {...tab,url:entry.url} : null;
    }))).filter(Boolean);
  const available = new Map(tabs.map(tab => [tab.id,tab]));
  for (const [id,row] of courses) {
    const tab = available.get(id);
    const changed = !tab || tab.url !== row.tab.url || tab.title !== row.tab.title || row.start.disabled;
    if (!row.busy && changed && (!row.completed || manual || id === focusId)) {
      row.card.remove();
      courses.delete(id);
    }
  }
  for (const tab of tabs) {
    if (!courses.has(tab.id)) courses.set(tab.id,createCourse(tab));
    const row = courses.get(tab.id);
    if (!row.busy) row.sync();
    if (tab.id === focusId) {
      row.selected.checked = true;
      row.card.scrollIntoView({block:"nearest"});
    }
  }
  byId("error").textContent = courses.size ? "" : "尚未登记课程，请在课程网页点击扩展图标授权。";
  updateControls();
}

let refreshQueue = Promise.resolve();
function scheduleRefresh(id, manual=false) {
  refreshQueue = refreshQueue.then(() => refresh(id, manual)).catch(error => {
    byId("error").textContent = error.message;
  });
}

byId("refresh").onclick = () => scheduleRefresh(null,true);
byId("quiet").onchange = event => {
  for (const row of courses.values()) row.setQuiet(event.target.checked);
};
byId("all").onchange = event => {
  for (const row of courses.values()) row.selected.checked = event.target.checked;
  updateControls();
};
for (const [button, action] of [["begin","start"],["end","stop"]]) {
  byId(button).onclick = () => {
    for (const row of courses.values()) {
      if (row.selected.checked && !row[action].disabled) row[action].click();
    }
  };
}
chrome.runtime.onMessage.addListener((message,sender) => {
  if (message.type === "select-course") scheduleRefresh(message.tabId);
  if (message.type === "course-state") {
    const row = courses.get(sender.tab?.id);
    if (row && !row.busy) row.sync();
  }
});
chrome.tabs.onUpdated.addListener((id, change) => {
  const row = courses.get(id);
  if (row && (change.status === "loading" || (change.url && change.url !== row.tab.url))) row.close("navigation");
  if (change.title || change.url || change.status === "complete") scheduleRefresh();
});
chrome.tabs.onRemoved.addListener(id => {
  courses.get(id)?.close("closed");
  scheduleRefresh();
});
window.addEventListener("focus", () => scheduleRefresh());
window.addEventListener("beforeunload", event => {
  if ([...courses.values()].some(row => row.busy)) {
    event.preventDefault();
    event.returnValue = true;
  }
});
scheduleRefresh(Number(new URLSearchParams(location.search).get("tab")));
