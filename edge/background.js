const panelURL = chrome.runtime.getURL("capture.html");

const key = id => "course:" + id;
async function register(tab) {
  if (!/^https?:\/\//i.test(tab.url || "")) {
    await chrome.action.setBadgeText({tabId:tab.id,text:"!"});
    await chrome.action.setTitle({tabId:tab.id,title:"仅支持普通 HTTP(S) 网页"});
    return false;
  }
  // Only inject into frames for which the user granted temporary access.
  try {
    await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:["player.js"]});
  } catch {
    try {
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:["player.js"]});
    } catch { /* The user can still try manual tab capture. */ }
  }
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current || current.url !== tab.url || current.status === "loading") return false;
  await chrome.storage.session.set({[key(tab.id)]:{id:tab.id,url:tab.url}});
  return true;
}
chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(key(id)).catch(console.error));
chrome.tabs.onUpdated.addListener((id,change) => {
  if (change.status === "loading" || change.url) chrome.storage.session.remove(key(id)).catch(console.error);
});

async function openPanel(tab) {
  if (!await register(tab)) return;
  const pages = await chrome.tabs.query({url: panelURL + "*"});
  const panel = pages.find(page => page.url?.split("?")[0] === panelURL);
  if (panel) {
    await chrome.tabs.update(panel.id, {active: true});
    await chrome.windows.update(panel.windowId, {focused: true});
    await chrome.runtime.sendMessage({type: "select-course", tabId: tab.id}).catch(() => {});
  } else {
    await chrome.tabs.create({url: panelURL + "?tab=" + tab.id, windowId: tab.windowId});
  }
}

let opening = Promise.resolve();
chrome.action.onClicked.addListener(tab => {
  opening = opening.then(() => openPanel(tab)).catch(console.error);
});
