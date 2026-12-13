import {Monitor, Segment} from "./timeline.mjs";

export function boundary(data, player) {
  if (player && player.speed !== data.speed) return data.speed == null ? "detected" : "ratechange";
  if (data.frames.length >= 240) return "frame-limit";
  return null;
}

export function shouldSample(state, position, last) {
  return state === "playing" && (last == null || position < last || position - last >= 6);
}

function createSampler(video) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const thumb = document.createElement("canvas");
  thumb.width = 64;
  thumb.height = 36;
  const small = thumb.getContext("2d", {willReadFrequently:true});
  let previous, last = null;
  return (part, player, state, now, force) => {
    if (!video.videoWidth || video.readyState < 2) return;
    const position = player?.position ?? now;
    if (!force && !shouldSample(state === "manual-capture" ? "playing" : state, position, last)) return;
    small.drawImage(video, 0, 0, 64, 36);
    const pixels = small.getImageData(0, 0, 64, 36).data;
    if (!force && previous && position >= last && position - last < 35) {
      let change = 0;
      for (let i = 0; i < pixels.length; i += 4) change += Math.abs(previous[i] - pixels[i]);
      if (change / 2304 < 4) return;
    }
    previous = pixels;
    last = position;
    canvas.width = Math.min(1440, video.videoWidth);
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    part.frame(canvas.toDataURL("image/jpeg", 0.82).split(",")[1], player, now);
  };
}

async function bounded(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(message)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readPlayer(tabId, playerId) {
  try {
    return await bounded(chrome.tabs.sendMessage(tabId, {type:"check-player", playerId}),
      2000, "无法读取播放器");
  } catch {
    return null;
  }
}

// A session owns one tab stream. Only the audio recorder is replaced at a
// boundary. The previous recorder keeps its own final chunk and download.
export class Session {
  constructor(tab, video, ui) {
    this.tab = tab;
    this.video = video;
    this.ui = ui;
    this.courseId = crypto.randomUUID();
    this.partNumber = 0;
    this.writes = [];
    this.exportReady = new Promise(resolve => { this.beginExport = resolve; });
    this.changes = "";
    this.listener = (message, sender) => {
      if (sender.tab?.id === tab.id && message.type === "course-state") this.observe(message);
    };
  }

  time() {
    return (performance.now() - this.origin) / 1000;
  }

  setQuiet(value) {
    this.quiet = value;
    if (this.output) this.output.gain.value = value || (this.shared && !this.localPlaybackSuppressed) ? 0 : 1;
  }

  async start(autoplay, manual = false, sharedRequest = null) {
    manual = manual || !!sharedRequest;
    this.manual = manual;
    this.shared = !!sharedRequest;
    const tabId = this.tab.id;
    try {
      let request;
      if (sharedRequest) {
        request = sharedRequest;
      } else {
      const target = await chrome.tabs.get(tabId);
      if (target.url && target.url !== this.tab.url) throw Error("页面已切换，请刷新列表。");
      const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId:tabId}).catch(() => {
        throw Error("请前往这门课，点一次扩展图标授权。若已经授权，请检查是否有其他扩展正在录制。");
      });
      const mandatory = {chromeMediaSource:"tab", chromeMediaSourceId:streamId};
      request = navigator.mediaDevices.getUserMedia({
        audio:{mandatory}, video:{mandatory:{...mandatory,maxFrameRate:8}}
      });
      }
      request.then(stream => {
        if (this.closed) stream.getTracks().forEach(track => track.stop());
      }, () => {});
      this.stream = sharedRequest ? await request : await bounded(request, 15000, "等待音画流超时。");
      if (this.closed) return;
      if (!this.stream.getAudioTracks().length || !this.stream.getVideoTracks().length) {
        throw Error("未同时取得课程音频和画面。");
      }
      if (this.shared && this.stream.getVideoTracks()[0].getSettings().displaySurface !== "browser") {
        throw Error("仅允许共享浏览器标签页，请重新选择。");
      }
      this.context = new AudioContext();
      const source = this.context.createMediaStreamSource(this.stream);
      this.analyser = this.context.createAnalyser();
      // Only the speaker path is muted. Neither the analyser nor the recorder
      // reads from the output gain node.
      this.output = this.context.createGain();
      this.localPlaybackSuppressed = this.shared && this.stream.getAudioTracks()[0].getSettings().suppressLocalAudioPlayback === true;
      this.setQuiet(this.quiet);
      source.connect(this.analyser).connect(this.output).connect(this.context.destination);
      this.samples = new Float32Array(this.analyser.fftSize);
      this.video.srcObject = this.stream;
      await bounded(Promise.all([this.context.resume(),this.video.play()]), 10000, "音画预览启动超时。");
      const player = manual ? null : await readPlayer(tabId);
      if (!manual && !player) throw Error("未检测到播放器，请选择手动采集模式后重试。");
      if (this.closed) return;
      if (player?.ended) throw Error("课程已经结束，请先调整播放位置。");
      if (this.stream.getTracks().some(track => track.readyState !== "live")) throw Error("音画流已断开。");
      this.monitor = new Monitor(player, manual);
      this.origin = performance.now();
      this.openPart(this.monitor.check(0).player, 0);
      chrome.runtime.onMessage.addListener(this.listener);
      for (const track of this.stream.getTracks()) {
        track.addEventListener("ended", () => this.stop("track-ended"), {once:true});
      }
      this.timer = setInterval(() => this.tick(), 400);
      this.tick();
      if (autoplay && player?.paused) {
        const result = await bounded(chrome.tabs.sendMessage(tabId, {
          type:"play-course", playerId:player.playerId
        }), 4000, "自动播放超时").catch(() => null);
        if (!this.closed && !result?.ok) this.ui.note("未能自动播放，请前往课程手动播放。");
      }
    } catch (error) {
      if (this.closed) return;
      if (this.current) this.stop("error");
      else {
        this.closed = true;
        this.release();
        throw error;
      }
    }
  }

  openPart(player, now) {
    const part = new Segment({
      courseId:this.courseId, part:this.partNumber + 1, title:this.tab.title,
      tabId:this.shared ? null : this.tab.id, captureOffset:now, captureMode:this.manual ? "manual" : "automatic", captureEngine:this.shared ? "browser-share" : "tabCapture"
    }, player, now);
    const chunks = [];
    const recorder = new MediaRecorder(new MediaStream(this.stream.getAudioTracks()), {
      mimeType:"audio/webm;codecs=opus", audioBitsPerSecond:64000
    });
    const sample = createSampler(this.video);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => {
      part.review = part.data.review = true;
      if (this.current?.part === part) this.stop("recorder-error");
    };
    recorder.start(5000);
    this.current = {recorder, part, sample};
    this.partNumber++;
    const stopped = new Promise(resolve => {
      recorder.onstop = () => {
        if (this.current?.part === part) this.stop("track-ended");
        resolve();
      };
    });
    this.queuePart(part.data, chunks, stopped);
    this.changes = "";
    this.forceFrame = true;
    this.ui.note("第 " + this.partNumber + " 段开始录制");
  }

  queuePart(data, chunks, stopped = Promise.resolve()) {
    // Package each complete segment immediately, but gate browser downloads
    // on the end of this session and completion of all preceding segments.
    const ready = this.writes.at(-1) ?? this.exportReady;
    this.writes.push(stopped.then(() => this.ui.save(data, chunks, ready)));
  }

  closePart(reason, player, now) {
    const {part, recorder} = this.current;
    this.current = null;
    part.close(reason, player, now);
    if (recorder.state !== "inactive") recorder.stop();
  }

  observe(player) {
    if (this.closed || this.manual || !this.current) return;
    const now = this.time();
    if (!this.monitor.update(player, now)) return;
    const {state, stop} = this.monitor.check(now);
    if (stop || player.event === "error" || player.event === "emptied") {
      this.stop(stop || player.event);
      return;
    }
    const reason = boundary(this.current.part.data, player);
    if (reason) {
      this.closePart(reason, player, now);
      try {
        this.openPart(player, now);
      } catch (error) {
        this.ui.note("后续录制失败，" + error.message);
        this.stop("recorder-error");
        return;
      }
    }
    const {part, sample} = this.current;
    part.log(player.event, player, now);
    if (player.event === "seeked") this.forceFrame = true;
    // Sample on a fresh player reading. A hidden tab may deliver timers late.
    if (player.event === "poll" && state === "playing") {
      try {
        sample(part, player, state, now, this.forceFrame);
        this.forceFrame = false;
      } catch {
        if (!part.data.frameError) this.ui.note("无法截图，录音继续。");
        part.data.frameError = true;
      }
    }
  }

  tick() {
    if (this.closed) return;
    const now = this.time();
    if (!this.manual && !this.polling && now >= (this.nextPoll ?? 0)) {
      this.polling = true;
      this.nextPoll = now + 0.9;
      readPlayer(this.tab.id, this.monitor.player?.playerId).then(p => this.observe(p))
        .finally(() => { this.polling = false; });
    }
    this.analyser.getFloatTimeDomainData(this.samples);
    const rms = Math.sqrt(this.samples.reduce((sum,x) => sum + x*x, 0) / this.samples.length);
    this.monitor.signal(now, rms, this.video.getVideoPlaybackQuality?.().totalVideoFrames);
    const result = this.monitor.check(now);
    if (result.stop) return this.stop(result.stop);
    if (this.manual) {
      if (boundary(this.current.part.data, null)) {
        this.closePart("frame-limit", null, now);
        try { this.openPart(null, now); }
        catch (error) { this.ui.note(error.message); return this.stop("recorder-error"); }
      }
      try {
        this.current.sample(this.current.part, null, "manual-capture", now, this.forceFrame);
        this.forceFrame = false;
      } catch {
        this.current.part.data.frameError = true;
      }
    }
    const {part} = this.current;
    part.signal(rms, result.warnings);
    const changes = [result.state,...result.warnings].join(" ");
    if (changes !== this.changes) {
      this.changes = changes;
      part.log(changes, result.player, now);
      this.ui.change(result);
    }
    this.ui.progress(result, now, rms, part.data);
  }

  release() {
    clearInterval(this.timer);
    chrome.runtime.onMessage.removeListener(this.listener);
    this.stream?.getTracks().forEach(track => track.stop());
    this.video.srcObject = null;
    this.context?.close().catch(() => {});
  }

  async stop(reason) {
    if (this.closed) return;
    this.closed = true;
    if (this.current) {
      const now = this.time();
      this.closePart(reason, this.monitor.check(now).player, now);
    }
    this.release();
    this.ui.saving(reason, this.monitor?.check(this.time()).player);
    this.beginExport();
    await Promise.all(this.writes);
    this.ui.done(reason);
  }
}
