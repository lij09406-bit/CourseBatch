const byId = id => document.getElementById(id);
const courses = new Map();
const host = chrome.runtime.getManifest().host_permissions[0];

function updateControls() {
  const rows = [...courses.values()];
  const selected = rows.filter(row => row.selected.checked);
  byId("count").textContent = "已选 " + selected.length + " / " + rows.length;
  byId("all").checked = !!rows.length && selected.length === rows.length;
  byId("all").indeterminate = selected.length > 0 && selected.length < rows.length;
  byId("begin").disabled = !selected.some(row => !row.start.disabled);
  byId("end").disabled = !selected.some(row => !row.stop.disabled);
}

function createCourse(tab) {
  const tabId = tab.id;
  const card = byId("course").content.firstElementChild.cloneNode(true);
  const element = name => card.querySelector('[data-field="' + name + '"]');
  const video = card.querySelector("video");
  const start = element("start");
  const stop = element("stop");
  const selected = element("selected");
  const speed = element("speed");
  const statusLine = element("status");
  const warning = element("warning");
  const retry = element("retry");
  let title = tab.title || "课程 " + tabId;
  let busy = false;
  let manualSpeed = false;
  element("title").textContent = title;
  element("visit").onclick = async () => {
    const target = await chrome.tabs.update(tabId, {active:true});
    await chrome.windows.update(target.windowId, {focused:true});
  };
  selected.onchange = updateControls;
  speed.onchange = () => { manualSpeed = true; };
  function setBusy(value) {
    busy = value;
    video.hidden = !value;
    queueMicrotask(updateControls);
  }
  function readPlayer() {
    return chrome.tabs.sendMessage(tabId, {type:"check-player"}).catch(() => null);
  }
  function applySpeed(value) {
    if (Array.from(speed.options).some(option => Number(option.value) === value)) {
      speed.value = String(value);
    }
  }
  async function syncSpeed() {
    const player = await readPlayer();
    if (player && !manualSpeed && !busy) applySpeed(player.speed);
  }


  function createSampler(frames) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    const thumb = document.createElement("canvas");
    thumb.width = 64;
    thumb.height = 36;
    const small = thumb.getContext("2d", {willReadFrequently: true});
    let previous;
    let last = -60;
    let interval = 6;
    return seconds => {
      if (!video.videoWidth || seconds - last < interval) return;
      small.drawImage(video, 0, 0, 64, 36);
      const pixels = small.getImageData(0, 0, 64, 36).data;
      if (previous && seconds - last < Math.max(35, interval)) {
        let change = 0;
        for (let i = 0; i < pixels.length; i += 4) change += Math.abs(previous[i] - pixels[i]);
        if (change / 2304 < 4) return;
      }
      // Thin older samples evenly instead of losing the second half of a long class.
      if (frames.length >= 240) {
        const retained = frames.filter((_, index) => index % 2 === 0);
        frames.splice(0, frames.length, ...retained);
        interval *= 2;
      }
      previous = pixels;
      last = seconds;
      canvas.width = Math.min(1440, video.videoWidth);
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({seconds, jpeg: canvas.toDataURL("image/jpeg", 0.82).split(",")[1]});
    };
  }

  async function save(recording, chunks, mimeType) {
    const reader = new FileReader();
    const audio = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob(chunks, {type: mimeType}));
    });
    const blob = new Blob([JSON.stringify({...recording, audio})], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const filename = "course-batch-inbox/course-" + recording.id + ".json";
    retry.href = url;
    retry.download = filename.split("/")[1];
    retry.hidden = false;
    const id = await chrome.downloads.download({url, filename});
    const check = async () => {
      const [item] = await chrome.downloads.search({id});
      if (!item || item.state === "interrupted") {
        throw Error("下载中断，请重新下载并放进下载目录的 course-batch-inbox。");
      }
      if (item.state === "complete") {
        statusLine.textContent = "已保存到 " + item.filename;
        URL.revokeObjectURL(url);
        retry.hidden = true;
        setBusy(false);
        start.disabled = speed.disabled = false;
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
      return check();
    };
    await check();
  }

  async function record() {
    if (busy) return;
    setBusy(true);
    start.disabled = speed.disabled = true;
    warning.textContent = "";

    let stream;
    let context;
    let timer;
    let listener;
    function release() {
      clearInterval(timer);
      if (listener) chrome.runtime.onMessage.removeListener(listener);
      stream?.getTracks().forEach(track => track.stop());
      video.srcObject = null;
      context?.close();
      stop.disabled = true;
      updateControls();
    }
    try {
      const player = await readPlayer();
      if (player && !manualSpeed) applySpeed(player.speed);
      const factor = Number(speed.value);
      if (player && player.speed !== factor) throw Error("当前播放器是 " + player.speed + " 倍速，请先匹配倍速。");
      const target = await chrome.tabs.get(tabId);
      if (target.url !== tab.url) throw Error("页面已切换，请刷新列表。");
      title = target.title || title;
      const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tabId}).catch(() => {
        throw Error("请点「前往课程」，在该课标签页点击一次多路采集扩展，再回到这里开始。");
      });
      const mandatory = {chromeMediaSource: "tab", chromeMediaSourceId: streamId};
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {mandatory}, video: {mandatory: {...mandatory, maxFrameRate: 8}}
      });
      if (!stream.getAudioTracks().length) throw Error("未取得课程音轨。");
      context = new AudioContext();
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      source.connect(analyser);
      source.connect(context.destination);
      const samples = new Float32Array(analyser.fftSize);
      video.srcObject = stream;
      await video.play();
      const id = String(Date.now()) + String(crypto.getRandomValues(new Uint32Array(1))[0]).padStart(10, "0");
      const recording = {id, title, tabId, speed: factor, frames: [], events: []};
      const initial = await readPlayer();
      if (initial && initial.speed !== factor) throw Error("请检查播放器倍速。");
      if (initial) recording.events.push({elapsed: 0, position: initial.position, paused: initial.paused});
      const chunks = [];
      const recorder = new MediaRecorder(new MediaStream(stream.getAudioTracks()),
        {mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 64000});
      const sample = createSampler(recording.frames);
      const origin = performance.now();
      let lastSound = origin;
      const elapsed = () => (performance.now() - origin) / 1000;
      function finish() {
        if (recorder.state === "recording") recorder.stop();
      }
      listener = (message, sender) => {
        if (sender.tab?.id !== tabId || message.type !== "course-state") return;
        recording.events.push({elapsed: elapsed(), position: message.position, paused: message.paused});
        if (message.ended) finish();
        else if (!message.paused && message.speed !== factor) {
          warning.textContent = "倍速发生变化，已停止并保存前段。请按新倍速重新开始。";
          finish();
        }
      };
      chrome.runtime.onMessage.addListener(listener);
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { warning.textContent = "录制异常，请核对已保存的片段。"; };
      recorder.onstop = async () => {
        release();
        statusLine.textContent = "正在保存，请保留本页…";
        try {
          if (!chunks.length) throw Error("录音为空，请重新采集。");
          await save(recording, chunks, recorder.mimeType);
        } catch (error) {
          statusLine.textContent = "保存失败。" + error.message;
          setBusy(!retry.hidden);
          if (!busy) start.disabled = speed.disabled = false;
        }
      };
      stream.getTracks().forEach(track => track.addEventListener("ended", finish));
      stop.onclick = finish;
      recorder.start(5000);
      setBusy(true);
      stop.disabled = false;
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        if (rms > 0.001) lastSound = performance.now();
        card.querySelector("meter").value = Math.min(1, rms * 6);
        element("level").textContent = rms > 0.001 ? "有声" : "安静";
        warning.textContent = performance.now() - lastSound > 10000 ? "已连续 10 秒未检测到声音，请检查课程是否暂停或静音。" : "";
        statusLine.textContent = "采集中 · " + factor + "× · 已录 " + Math.floor(elapsed()) + " 秒 · 截图 " + recording.frames.length + " 张";
        sample(elapsed() * factor);
      }, 400);
    } catch (error) {
      release();
      start.disabled = speed.disabled = false;
      setBusy(false);
      statusLine.textContent = "启动失败。" + error.message;
    }
  }


  start.onclick = () => {
    selected.checked = true;
    record();
  };
  byId("courses").append(card);
  return {tab, card, start, stop, selected, syncSpeed, get busy() {return busy;}};
}

async function refresh(focusId) {
  const tabs = await chrome.tabs.query({url: host});
  const available = new Map(tabs.map(tab => [tab.id, tab]));
  for (const [id, row] of courses) {
    const tab = available.get(id);
    if (!row.busy && (!tab || tab.url !== row.tab.url || tab.title !== row.tab.title)) {
      row.card.remove();
      courses.delete(id);
    }
  }
  for (const tab of tabs) {
    if (!courses.has(tab.id)) courses.set(tab.id, createCourse(tab));
    const row = courses.get(tab.id);
    if (!row.busy) row.syncSpeed();
    if (tab.id === focusId) {
      row.selected.checked = true;
      row.card.scrollIntoView({block:"nearest"});
    }
  }
  byId("error").textContent = courses.size ? "" : "尚未发现课程，请先打开小鹅通课程标签页。";
  updateControls();
}

let refreshQueue = Promise.resolve();
function scheduleRefresh(id) {
  refreshQueue = refreshQueue.then(() => refresh(id)).catch(error => {
    byId("error").textContent = error.message;
  });
}
byId("refresh").onclick = () => scheduleRefresh();
byId("all").onchange = event => {
  for (const row of courses.values()) row.selected.checked = event.target.checked;
  updateControls();
};
for (const [button, action] of [["begin", "start"], ["end", "stop"]]) {
  byId(button).onclick = () => {
    for (const row of courses.values()) {
      if (row.selected.checked && !row[action].disabled) row[action].click();
    }
  };
}
chrome.runtime.onMessage.addListener(message => {
  if (message.type === "select-course") scheduleRefresh(message.tabId);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.title || change.url || change.status === "complete") scheduleRefresh();
});
chrome.tabs.onRemoved.addListener(() => scheduleRefresh());
window.addEventListener("focus", () => scheduleRefresh());
window.addEventListener("beforeunload", event => {
  if ([...courses.values()].some(row => row.busy)) {
    event.preventDefault();
    event.returnValue = true;
  }
});
scheduleRefresh(Number(new URLSearchParams(location.search).get("tab")));
