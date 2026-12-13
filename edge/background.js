const panelURL = chrome.runtime.getURL("capture.html");

const key = id => "course:" + id;
const discovered = id => "discovered:" + id;
async function hasSiteAccess(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) &&
      await chrome.permissions.contains({origins:[u.origin + "/*"]});
  } catch { return false; }
}
async function inject(tabId) {
  try {
    await chrome.scripting.executeScript({target:{tabId,allFrames:true},files:["player.js"]});
  } catch {
    try { await chrome.scripting.executeScript({target:{tabId},files:["player.js"]}); }
    catch { /* unsupported frame or page */ }
  }
}
async function discoverOpenTabs() {
  const {origins = []} = await chrome.permissions.getAll();
  if (!origins.length) return;
  const tabs = await chrome.tabs.query({url:origins});
  await Promise.all(tabs.filter(t => t.status === "complete").map(async t => {
    if (await hasSiteAccess(t.url)) await inject(t.id);
  }));
}
chrome.runtime.onMessage.addListener((message,sender) => {
  if (message.type === "discover-open-tabs" && sender.url?.startsWith(panelURL)) {
    discoverOpenTabs().catch(console.error);
  }
  if (message.type === "course-discovered" && sender.tab?.id != null) {
    (async () => {
      const tab = await chrome.tabs.get(sender.tab.id).catch(() => null);
      if (!tab || tab.status === "loading" || tab.url !== sender.tab.url || !await hasSiteAccess(tab.url)) return;
      const k = discovered(tab.id);
      const previous = (await chrome.storage.session.get(k))[k];
      if (previous?.url !== tab.url) await chrome.storage.session.set({[k]:{id:tab.id,url:tab.url}});
    })().catch(console.error);
  }
});
chrome.runtime.onStartup.addListener(() => discoverOpenTabs().catch(console.error));
chrome.permissions.onAdded.addListener(() => discoverOpenTabs().catch(console.error));
chrome.permissions.onRemoved.addListener(async () => {
  const entries = await chrome.storage.session.get(null);
  for (const [k,v] of Object.entries(entries)) {
    if (k.startsWith("discovered:") && !await hasSiteAccess(v.url)) await chrome.storage.session.remove(k);
  }
});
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
chrome.tabs.onRemoved.addListener(async id => {
  await chrome.storage.session.remove([key(id),discovered(id)]);
  const {panelId} = await chrome.storage.session.get("panelId");
  if (id === panelId) await chrome.storage.session.remove("panelId");
});
chrome.tabs.onUpdated.addListener((id,change) => {
  if (change.status === "loading" || change.url) {
    chrome.storage.session.remove([key(id),discovered(id)]).catch(console.error);
    if (change.url && !change.url.startsWith(panelURL)) chrome.storage.session.get("panelId").then(({panelId}) => {
      if (panelId === id) return chrome.storage.session.remove("panelId");
    }).catch(console.error);
  }
  if (change.status === "complete") {
    chrome.tabs.get(id).then(async tab => {
      if (await hasSiteAccess(tab.url)) await inject(id);
    }).catch(console.error);
  }
});

async function openPanel(tab) {
  const registered = /^https?:\/\//i.test(tab.url || "") && await register(tab);
  const {panelId} = await chrome.storage.session.get("panelId");
  const panel = panelId == null ? null : await chrome.tabs.get(panelId).catch(() => null);
  if (panel && (!panel.url || panel.url.split("?")[0] === panelURL)) {
    await chrome.tabs.update(panel.id, {active: true});
    await chrome.windows.update(panel.windowId, {focused: true});
    if (registered) await chrome.runtime.sendMessage({type: "select-course", tabId: tab.id}).catch(() => {});
  } else {
    const created = await chrome.tabs.create({url: panelURL + (registered ? "?tab=" + tab.id : ""), windowId: tab.windowId});
    await chrome.storage.session.set({panelId:created.id});
  }
}

let opening = Promise.resolve();
chrome.action.onClicked.addListener(tab => {
  opening = opening.then(() => openPanel(tab)).catch(console.error);
});
