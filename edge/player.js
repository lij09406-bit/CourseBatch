// Only report the main video, ignoring smaller preview players.
function mainVideo() {
  return Array.from(document.querySelectorAll("video"))
    .filter(video => video.duration > 60)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
}

function report(event) {
  const video = mainVideo();
  if (!video || video !== event.target) return;
  const ended = event.type === "ended" ||
    (event.type === "pause" && !video.seeking && video.duration - video.currentTime <= 1);
  chrome.runtime.sendMessage({
    type: "course-state", ended, speed: video.playbackRate,
    paused: video.paused, position: video.currentTime
  }).catch(() => {});
}

for (const name of ["playing", "ratechange", "pause", "ended", "seeked"]) {
  document.addEventListener(name, report, true);
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "check-player") return;
  const video = mainVideo();
  if (video) reply({speed: video.playbackRate, paused: video.paused, position: video.currentTime});
});
