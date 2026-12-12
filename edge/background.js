const panelURL = chrome.runtime.getURL("capture.html");

async function openPanel(tab) {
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
