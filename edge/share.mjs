// User must initiate this directly from the focused control panel.
export function requestTabShare(mediaDevices = navigator.mediaDevices) {
  return mediaDevices.getDisplayMedia({
    video:{displaySurface:"browser",frameRate:{ideal:8,max:8}},
    audio:{suppressLocalAudioPlayback:true},
    selfBrowserSurface:"exclude", monitorTypeSurfaces:"exclude",
    surfaceSwitching:"exclude", systemAudio:"exclude"
  });
}
export function validateTabShare(stream) {
  const video = stream.getVideoTracks()[0];
  if (!video || video.getSettings().displaySurface !== "browser") {
    throw Error("仅允许共享浏览器标签页，请重新选择。");
  }
  if (!stream.getAudioTracks().length) {
    throw Error("未取得标签页音频，请重新共享并勾选共享声音。");
  }
}
