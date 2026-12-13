// Dynamic injection can occur more than once on the same document.
(() => {
if (globalThis.__courseBatchPlayerV05) {
  globalThis.__courseBatchAnnounce?.();
  return;
}
globalThis.__courseBatchPlayerV05 = true;
// One ID per media element, including when several same-origin frames respond.
const playerIds = new WeakMap();

function mainVideo(id) {
  const videos = [...document.querySelectorAll("video")];
  if (id) return videos.find(video => playerIds.get(video) === id);
  return videos.filter(video => video.readyState >= 1 && video.duration > 0)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
}

function snapshot(video, event) {
  if (!playerIds.has(video)) playerIds.set(video, crypto.randomUUID());
  return {
    type: "course-state", playerId: playerIds.get(video), event,
    stamp: performance.timeOrigin + performance.now(),
    position: Number.isFinite(video.currentTime) ? video.currentTime : null,
    duration: Number.isFinite(video.duration) ? video.duration : null,
    speed: video.playbackRate, paused: video.paused, seeking: video.seeking,
    waiting: video.readyState < 3 || event === "waiting",
    muted: video.muted || video.volume === 0,
    ended: video.ended || event === "ended"
  };
}

function announce(video) {
  if (video) chrome.runtime.sendMessage({type:"course-discovered"}).catch(() => {});
}
function report({target, type}) {
  if (!(target instanceof HTMLVideoElement)) return;
  if (!playerIds.has(target) && target !== mainVideo()) return;
  if (["loadedmetadata","playing"].includes(type)) announce(target);
  chrome.runtime.sendMessage(snapshot(target, type)).catch(() => {});
}

for (const name of ["loadedmetadata", "playing", "ratechange", "pause", "ended", "seeking", "seeked",
                    "waiting", "stalled", "volumechange", "error", "emptied"]) {
  document.addEventListener(name, report, true);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!["check-player", "play-course"].includes(message.type)) return;
  const video = mainVideo(message.playerId);
  if (!video) return;
  if (message.type === "play-course") {
    if (!message.playerId || video.ended) return;
    video.play().then(() => reply({ok:true}), () => reply({ok:false}));
    return true;
  }
  reply(snapshot(video, "poll"));
});

globalThis.__courseBatchAnnounce = () => announce(mainVideo());
announce(mainVideo());
})();
