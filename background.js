// LinkedIn Jobs Classic — background service worker
// Sends LinkedIn's new job-search pages to the classic page and opens it from the toolbar.

const DEFAULT_SETTINGS = {
  autoRedirect: true,     // /jobs/search-results/ and /jobs/search/ -> Classic
  redirectJobsHome: false, // /jobs/ (the Jobs tab landing page) -> Classic
  showButton: true        // floating "Classic Jobs" button on linkedin.com/jobs pages
};

let settings = { ...DEFAULT_SETTINGS };

chrome.storage.local.get('settings').then(r => {
  settings = { ...DEFAULT_SETTINGS, ...(r.settings || {}) };
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
  }
});

const CLASSIC_PAGE = chrome.runtime.getURL('classic.html');
const SKIP_PARAM = 'ljc_skip'; // add ?ljc_skip=1 to a LinkedIn URL to see the new design once

const PASS_THROUGH = ['f_TPR', 'f_E', 'f_JT', 'f_WT', 'f_AL', 'sortBy', 'distance', 'geoId'];

function classicUrlFrom(liUrl) {
  const src = liUrl.searchParams;
  const out = new URLSearchParams();
  let keywords = (src.get('keywords') || '').trim();
  let location = (src.get('location') || '').trim();

  // The new AI search folds the place into the query: "python developer in Zürich"
  if (!location) {
    const m = keywords.match(/^(.*\S)\s+in\s+([^,]+(?:,\s*[^,]+)*)$/i);
    if (m && m[2].length <= 60) {
      keywords = m[1];
      location = m[2];
    }
  }
  if (keywords) out.set('keywords', keywords);
  if (location) out.set('location', location);
  for (const p of PASS_THROUGH) if (src.get(p)) out.set(p, src.get(p));
  const jobId = src.get('currentJobId');
  if (jobId && /^\d+$/.test(jobId)) out.set('job', jobId);
  out.set('from', 'linkedin');
  return CLASSIC_PAGE + '?' + out.toString();
}

function targetFor(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.hostname !== 'www.linkedin.com') return null;
  if (u.searchParams.has(SKIP_PARAM)) return null;
  const path = u.pathname.replace(/\/+$/, '/');
  if (settings.autoRedirect && /^\/jobs\/(search-results|search)\/?$/.test(path)) {
    return classicUrlFrom(u);
  }
  if (settings.redirectJobsHome && /^\/jobs\/?$/.test(path)) {
    return CLASSIC_PAGE;
  }
  return null;
}

function maybeRedirect(details) {
  if (details.frameId !== 0) return;
  const target = targetFor(details.url);
  if (target) chrome.tabs.update(details.tabId, { url: target });
}

const filter = { url: [{ hostEquals: 'www.linkedin.com', pathPrefix: '/jobs' }] };
chrome.webNavigation.onBeforeNavigate.addListener(maybeRedirect, filter);
// LinkedIn is a single-page app: searches typed into its search box change the URL without a page load
chrome.webNavigation.onHistoryStateUpdated.addListener(maybeRedirect, filter);

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: CLASSIC_PAGE });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === 'open-classic') {
    let url = CLASSIC_PAGE;
    if (msg.from) {
      try { url = classicUrlFrom(new URL(msg.from)); } catch { /* keep default */ }
    }
    chrome.tabs.create({ url, index: sender.tab ? sender.tab.index + 1 : undefined });
  }
});
