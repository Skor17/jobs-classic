/* LinkedIn Jobs Classic — the classic two-pane job search, rebuilt on LinkedIn's public job pages.
 * Data comes from the same public endpoints LinkedIn uses for logged-out job search:
 *   /jobs-guest/jobs/api/seeMoreJobPostings/search   (result cards, 10 per call)
 *   /jobs-guest/jobs/api/jobPosting/<id>             (full job posting)
 * No login token is read or used.
 */
(() => {
  'use strict';

  const BASE = 'https://www.linkedin.com';
  const PAGE_SIZE = 25;          // like classic LinkedIn
  const BATCH = 10;              // what the guest endpoint returns per call
  const MIN_GAP_MS = 700;        // spacing between requests to stay under LinkedIn's rate limit
  const MAX_PAGES_SHOWN = 40;    // LinkedIn stops serving results around 1000

  // ---------------------------------------------------------------- filters
  const FILTERS = [
    { key: 'sortBy', label: 'Sort', type: 'radio', def: 'R', options: [
      ['R', 'Most relevant'], ['DD', 'Most recent']] },
    { key: 'f_TPR', label: 'Date posted', type: 'radio', def: '', options: [
      ['', 'Any time'], ['r3600', 'Past hour'], ['r86400', 'Past 24 hours'],
      ['r604800', 'Past week'], ['r2592000', 'Past month']] },
    { key: 'f_E', label: 'Experience level', type: 'multi', options: [
      ['1', 'Internship'], ['2', 'Entry level'], ['3', 'Associate'],
      ['4', 'Mid-Senior level'], ['5', 'Director'], ['6', 'Executive']] },
    { key: 'f_JT', label: 'Job type', type: 'multi', options: [
      ['F', 'Full-time'], ['P', 'Part-time'], ['C', 'Contract'], ['T', 'Temporary'],
      ['I', 'Internship'], ['V', 'Volunteer'], ['O', 'Other']] },
    { key: 'f_WT', label: 'Remote', type: 'multi', options: [
      ['1', 'On-site'], ['2', 'Remote'], ['3', 'Hybrid']] },
    { key: 'distance', label: 'Distance', type: 'radio', def: '', options: [
      ['', 'City and surroundings (LinkedIn default)'], ['0', 'Exact location only'], ['5', 'Within 8 km (5 mi)'],
      ['10', 'Within 16 km (10 mi)'], ['25', 'Within 40 km (25 mi)'], ['50', 'Within 80 km (50 mi)'],
      ['100', 'Within 160 km (100 mi)']] },
    { key: 'f_AL', label: 'Easy Apply', type: 'toggle' }
  ];
  const FILTER_KEYS = FILTERS.map(f => f.key);

  // ---------------------------------------------------------------- storage (chrome.storage, or localStorage when tested outside the extension)
  const hasChromeStorage = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const store = {
    async get(key, fallback) {
      try {
        if (hasChromeStorage) {
          const r = await chrome.storage.local.get(key);
          return r[key] === undefined ? fallback : r[key];
        }
        const raw = localStorage.getItem('ljc_' + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    },
    async set(key, value) {
      try {
        if (hasChromeStorage) return await chrome.storage.local.set({ [key]: value });
        localStorage.setItem('ljc_' + key, JSON.stringify(value));
      } catch { /* ignore */ }
    }
  };

  // ---------------------------------------------------------------- state
  const state = {
    keywords: '', location: '', geoId: '', geoLabel: '', geoFor: '',
    sortBy: 'R', f_TPR: '', f_E: [], f_JT: [], f_WT: [], distance: '', f_AL: false,
    page: 0,
    jobs: [], selectedId: null, ended: false, maxPageSeen: 0,
    searchToken: 0, detailToken: 0
  };
  let settings = { autoRedirect: true, redirectJobsHome: false, showButton: true, hideViewed: false };
  let viewed = new Set();          // job ids opened before
  let hiddenJobs = new Set();
  let hiddenCompanies = [];        // company names (lowercased compare)
  let recentLocations = [];
  const detailCache = new Map();

  const $ = sel => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };

  // ---------------------------------------------------------------- network (serialized + retry on rate limit)
  let chain = Promise.resolve();
  let lastRequestAt = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function lfetch(path, token, isCurrent) {
    const run = async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (isCurrent && !isCurrent(token)) throw new Error('stale');
        const wait = lastRequestAt + MIN_GAP_MS - Date.now();
        if (wait > 0) await sleep(wait);
        lastRequestAt = Date.now();
        let res;
        try {
          res = await fetch(BASE + path, { credentials: 'omit', headers: { 'accept': 'text/html' } });
        } catch (e) {
          if (attempt === 5) throw new Error('network');
          await sleep(1500 * (attempt + 1));
          continue;
        }
        if (res.ok) {
          const text = await res.text();
          // A throttled reply sometimes comes back as 200 with a redirect stub instead of results
          if (/http-equiv="refresh"/i.test(text.slice(0, 300)) && !/base-card|top-card-layout/.test(text)) {
            await backoff(attempt);
            continue;
          }
          return text;
        }
        if (res.status === 404 || res.status === 410) return '';
        if (res.status === 429 || res.status === 999 || res.status >= 500) {
          await backoff(attempt);
          continue;
        }
        throw new Error('HTTP ' + res.status);
      }
      throw new Error('ratelimit');
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  async function backoff(attempt) {
    const secs = Math.min(2 * Math.pow(2, attempt), 30);
    setStatus(`LinkedIn is slowing down requests — retrying in ${secs}s…`);
    await sleep(secs * 1000 + Math.random() * 500);
    setStatus('');
  }

  // ---------------------------------------------------------------- parsing
  const parser = new DOMParser();
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();

  function jobIdFrom(node) {
    const urnHolder = node.querySelector('[data-entity-urn]') || node;
    const urn = urnHolder.getAttribute && urnHolder.getAttribute('data-entity-urn');
    let m = urn && urn.match(/(\d{6,})$/);
    if (m) return m[1];
    const a = node.querySelector('a[href*="/jobs/view/"]');
    m = a && a.getAttribute('href').match(/(\d{6,})(?:\?|\/|$)/);
    return m ? m[1] : null;
  }

  function parseCards(html) {
    const doc = parser.parseFromString(html, 'text/html');
    const out = [];
    doc.querySelectorAll('li').forEach(li => {
      const id = jobIdFrom(li);
      if (!id) return;
      const title = clean(li.querySelector('.base-search-card__title')?.textContent)
        || clean(li.querySelector('.sr-only')?.textContent);
      const companyEl = li.querySelector('.base-search-card__subtitle');
      const companyLink = companyEl?.querySelector('a');
      const timeEl = li.querySelector('time');
      const img = li.querySelector('img');
      out.push({
        id,
        title,
        company: clean(companyEl?.textContent),
        companyUrl: companyLink ? companyLink.getAttribute('href').split('?')[0] : '',
        location: clean(li.querySelector('.job-search-card__location')?.textContent),
        date: timeEl?.getAttribute('datetime') || '',
        dateText: clean(timeEl?.textContent),
        isNew: !!li.querySelector('.job-search-card__listdate--new'),
        salary: clean(li.querySelector('.job-search-card__salary-info')?.textContent),
        benefit: clean(li.querySelector('.job-posting-benefits__text')?.textContent),
        logo: img ? (img.getAttribute('data-delayed-url') || img.getAttribute('src') || '') : ''
      });
    });
    return out;
  }

  const ALLOWED_TAGS = new Set(['P', 'BR', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'U', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SPAN', 'DIV', 'A', 'BLOCKQUOTE', 'HR', 'TABLE', 'TBODY', 'TR', 'TD', 'TH', 'THEAD', 'SUP', 'SUB', 'CODE', 'PRE']);

  function sanitizeInto(srcNode, target) {
    srcNode.childNodes.forEach(n => {
      if (n.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(n.textContent));
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = n.tagName.toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BUTTON' || tag === 'ICON' || tag === 'SVG') return;
        if (ALLOWED_TAGS.has(tag)) {
          const copy = document.createElement(tag);
          if (tag === 'A') {
            const href = n.getAttribute('href') || '';
            if (/^https?:\/\//i.test(href)) {
              copy.href = href;
              copy.target = '_blank';
              copy.rel = 'noopener noreferrer';
            }
          }
          sanitizeInto(n, copy);
          target.appendChild(copy);
        } else {
          sanitizeInto(n, target);
        }
      }
    });
  }

  function parseDetail(html, id) {
    const doc = parser.parseFromString(html, 'text/html');
    if (!doc.querySelector('.top-card-layout__title, .topcard__title, .show-more-less-html__markup')) return null;
    const orgLink = doc.querySelector('.topcard__org-name-link');
    const flavors = [...doc.querySelectorAll('.topcard__flavor-row .topcard__flavor, .topcard__flavor--bullet')].map(e => clean(e.textContent));
    const criteria = [...doc.querySelectorAll('.description__job-criteria-item')].map(item => ({
      label: clean(item.querySelector('.description__job-criteria-subheader')?.textContent),
      value: clean(item.querySelector('.description__job-criteria-text')?.textContent)
    })).filter(c => c.label && c.value);
    // Offsite "Apply" link is kept inside a comment in <code id="applyUrl">
    let applyUrl = '';
    const code = doc.querySelector('code#applyUrl');
    if (code) {
      const m = code.innerHTML.match(/"(https?:[^"]+)"/);
      if (m) {
        try {
          const u = new URL(m[1].replace(/&amp;/g, '&'));
          applyUrl = u.searchParams.get('url') || u.href;
        } catch { /* ignore */ }
      }
    }
    const logoImg = doc.querySelector('.top-card-layout__entity-image, .artdeco-entity-image');
    const descNode = doc.querySelector('.show-more-less-html__markup') || doc.querySelector('.description__text');
    const frag = document.createDocumentFragment();
    if (descNode) sanitizeInto(descNode, frag);
    const location = clean(doc.querySelector('.topcard__flavor--bullet')?.textContent)
      || flavors.find(f => f && f !== clean(orgLink?.textContent)) || '';
    return {
      id,
      title: clean(doc.querySelector('.top-card-layout__title, .topcard__title')?.textContent),
      company: clean(orgLink?.textContent) || flavors[0] || '',
      companyUrl: orgLink ? (orgLink.getAttribute('href') || '').split('?')[0] : '',
      location,
      posted: clean(doc.querySelector('.posted-time-ago__text')?.textContent),
      applicants: clean(doc.querySelector('.num-applicants__caption, .num-applicants__figure')?.textContent),
      salary: clean(doc.querySelector('.salary, .compensation__salary')?.textContent),
      criteria,
      applyUrl,
      easyApply: !applyUrl,
      logo: logoImg ? (logoImg.getAttribute('data-delayed-url') || logoImg.getAttribute('src') || '') : '',
      desc: frag
    };
  }

  // ---------------------------------------------------------------- locations
  // Plain text is ambiguous for LinkedIn ("Zurich" finds Zurich, Ontario), so every location is
  // resolved through LinkedIn's own place lookup to a place ID + full name ("Zürich, Zurich, Switzerland").
  // LinkedIn ignores the radius when a place ID is sent, so with a radius the full name is sent instead.
  const geoCache = new Map();   // query (lowercase) -> [{ id, name }]
  let geoNames = {};            // full place name (lowercase) -> id, remembered between visits
  const GEO_PATH = '/jobs-guest/api/typeaheadHits?origin=jserp&typeaheadType=GEO&geoTypes=POPULATED_PLACE,ADMIN_DIVISION_2,MARKET_AREA,COUNTRY_REGION&query=';

  function rememberGeo(hits) {
    if (!hits.length) return;
    hits.forEach(h => { geoNames[h.name.toLowerCase()] = h.id; });
    const entries = Object.entries(geoNames);
    if (entries.length > 300) geoNames = Object.fromEntries(entries.slice(-300));
    store.set('geoNames', geoNames);
  }

  // Place lookups skip the request queue so suggestions appear while results are still loading
  let geoAbort = null;
  async function geoLookup(query, { fast = false } = {}) {
    const key = query.trim().toLowerCase();
    if (key.length < 2) return [];
    if (geoCache.has(key)) return geoCache.get(key);
    let txt = '';
    try {
      if (fast) {
        if (geoAbort) geoAbort.abort();
        geoAbort = new AbortController();
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await fetch(BASE + GEO_PATH + encodeURIComponent(query.trim()), { credentials: 'omit', signal: geoAbort.signal });
          if (res.ok) { txt = await res.text(); break; }
          if (res.status !== 429) break;
          await sleep(700 * (attempt + 1));
        }
      } else {
        txt = await lfetch(GEO_PATH + encodeURIComponent(query.trim()));
      }
    } catch { return []; }
    let hits = [];
    try {
      const arr = JSON.parse(txt || '[]');
      hits = (Array.isArray(arr) ? arr : []).filter(h => h && h.id && h.displayName)
        .map(h => ({ id: String(h.id), name: String(h.displayName) }));
    } catch { hits = []; }
    if (txt) geoCache.set(key, hits);
    rememberGeo(hits);
    return hits;
  }

  async function resolveGeo() {
    const loc = state.location.trim();
    if (!loc) { state.geoId = ''; state.geoLabel = ''; state.geoFor = ''; return; }
    if (state.geoId && state.geoFor === loc) return;
    const known = geoNames[loc.toLowerCase()];
    if (known) {
      state.geoId = known; state.geoLabel = loc; state.geoFor = loc;
    } else {
      const hits = await geoLookup(loc);
      state.geoId = hits.length ? hits[0].id : '';
      state.geoLabel = hits.length ? hits[0].name : '';
      state.geoFor = loc;
    }
    if (state.geoLabel) addRecentLocation(state.geoLabel);
  }

  function addRecentLocation(name) {
    recentLocations = [name, ...recentLocations.filter(l => l.toLowerCase() !== name.toLowerCase())].slice(0, 8);
    store.set('recentLocations', recentLocations);
  }

  // ----- suggestion list under the location box
  const locInput = () => $('#loc');
  let suggestItems = [];
  let suggestActive = -1;
  let suggestTimer = null;

  function renderSuggest(items, heading) {
    const ul = $('#locSuggest');
    ul.textContent = '';
    suggestItems = items.slice(0, 8);
    suggestActive = -1;
    if (!suggestItems.length || document.activeElement !== locInput()) { ul.hidden = true; return; }
    if (heading) ul.appendChild(el('li', 'suggest__heading', heading));
    suggestItems.forEach((it, i) => {
      const li = el('li', 'suggest__item');
      li.dataset.i = i;
      li.appendChild(el('span', 'suggest__pin', '📍'));
      li.appendChild(el('span', '', it.name));
      li.addEventListener('mousedown', e => { e.preventDefault(); chooseSuggestion(i); });
      ul.appendChild(li);
    });
    ul.hidden = false;
  }
  function highlightSuggest() {
    document.querySelectorAll('.suggest__item').forEach(li => li.classList.toggle('is-active', +li.dataset.i === suggestActive));
  }
  function hideSuggest() { $('#locSuggest').hidden = true; suggestItems = []; suggestActive = -1; }

  function chooseSuggestion(i) {
    const it = suggestItems[i];
    if (!it) return;
    locInput().value = it.name;
    state.location = it.name;
    state.geoFor = it.name;
    state.geoLabel = it.name;
    state.geoId = it.id || geoNames[it.name.toLowerCase()] || '';
    if (!state.geoId) state.geoFor = '';
    hideSuggest();
    $('#searchForm').requestSubmit();
  }

  function showRecentSuggestions() {
    if (locInput().value.trim().length >= 2) return;
    renderSuggest(recentLocations.map(n => ({ name: n, id: geoNames[n.toLowerCase()] || '' })), 'Recent');
  }

  function onLocationTyping() {
    clearTimeout(suggestTimer);
    const q = locInput().value;
    if (q.trim().length < 2) { showRecentSuggestions(); if (!q.trim()) hideSuggest(); return; }
    suggestTimer = setTimeout(async () => {
      const hits = await geoLookup(q, { fast: true });
      if (locInput().value === q) renderSuggest(hits);
    }, 180);
  }

  function onLocationKey(e) {
    const open = !$('#locSuggest').hidden && suggestItems.length;
    if (e.key === 'ArrowDown' && open) { e.preventDefault(); suggestActive = (suggestActive + 1) % suggestItems.length; highlightSuggest(); }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); suggestActive = (suggestActive - 1 + suggestItems.length) % suggestItems.length; highlightSuggest(); }
    else if (e.key === 'Enter' && open && suggestActive >= 0) { e.preventDefault(); chooseSuggestion(suggestActive); }
    else if (e.key === 'Escape') hideSuggest();
  }

  // ---------------------------------------------------------------- URL <-> state
  function readUrl() {
    const q = new URLSearchParams(location.search);
    const has = q.toString().length > 0 && (q.has('keywords') || q.has('location') || q.has('job'));
    if (!has) return false;
    state.keywords = q.get('keywords') || '';
    state.location = q.get('location') || '';
    state.geoId = /^\d+$/.test(q.get('geoId') || '') ? q.get('geoId') : '';
    state.geoLabel = state.geoId ? (q.get('geoLabel') || state.location) : '';
    state.geoFor = state.geoId ? state.location : '';
    state.sortBy = q.get('sortBy') || 'R';
    state.f_TPR = q.get('f_TPR') || '';
    state.f_E = (q.get('f_E') || '').split(',').filter(Boolean);
    state.f_JT = (q.get('f_JT') || '').split(',').filter(Boolean);
    state.f_WT = (q.get('f_WT') || '').split(',').filter(Boolean);
    state.distance = q.get('distance') || '';
    state.f_AL = q.get('f_AL') === 'true';
    state.page = Math.max(0, (parseInt(q.get('page') || '1', 10) || 1) - 1);
    state.selectedId = q.get('job') || null;
    return true;
  }

  function stateParams(forLinkedIn) {
    const q = new URLSearchParams();
    if (state.keywords) q.set('keywords', state.keywords);
    if (state.location) {
      if (!forLinkedIn) {
        q.set('location', state.location);
        if (state.geoId) q.set('geoId', state.geoId);
        if (state.geoLabel && state.geoLabel !== state.location) q.set('geoLabel', state.geoLabel);
        if (state.distance !== '') q.set('distance', state.distance);
      } else if (state.distance !== '') {
        // LinkedIn ignores the radius when a place ID is given, so use the unambiguous full name
        q.set('location', state.geoLabel || state.location);
        q.set('distance', state.distance);
      } else if (state.geoId) {
        q.set('location', state.geoLabel || state.location);
        q.set('geoId', state.geoId);
      } else {
        q.set('location', state.location);
      }
    }
    if (state.sortBy && state.sortBy !== 'R') q.set('sortBy', state.sortBy);
    if (state.f_TPR) q.set('f_TPR', state.f_TPR);
    if (state.f_E.length) q.set('f_E', state.f_E.join(','));
    if (state.f_JT.length) q.set('f_JT', state.f_JT.join(','));
    if (state.f_WT.length) q.set('f_WT', state.f_WT.join(','));
    if (state.f_AL) q.set('f_AL', 'true');
    if (!forLinkedIn) {
      if (state.page) q.set('page', String(state.page + 1));
      if (state.selectedId) q.set('job', state.selectedId);
    }
    return q;
  }

  function writeUrl(push) {
    const qs = stateParams(false).toString();
    const url = location.pathname + (qs ? '?' + qs : '');
    if (url === location.pathname + location.search) return;
    history[push ? 'pushState' : 'replaceState'](null, '', url);
  }

  // ---------------------------------------------------------------- status line
  function setStatus(msg, isError) {
    const s = $('#status');
    s.textContent = msg || '';
    s.hidden = !msg;
    s.classList.toggle('is-error', !!isError);
  }

  let toastTimer = null;
  function toast(msg, undoLabel, onUndo) {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    const t = el('div', 'toast');
    t.appendChild(el('span', '', msg));
    if (onUndo) {
      const b = el('button', '', undoLabel || 'Undo');
      b.addEventListener('click', () => { t.remove(); onUndo(); });
      t.appendChild(b);
    }
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 5000);
  }

  // ---------------------------------------------------------------- filter bar
  let openDropdown = null;

  function filterLabel(f) {
    if (f.type === 'multi') {
      const n = state[f.key].length;
      if (n === 1) return f.options.find(o => o[0] === state[f.key][0])?.[1] || f.label;
      return n ? `${f.label} · ${n}` : f.label;
    }
    if (f.type === 'radio') {
      if (state[f.key] === f.def || !state[f.key]) return f.label;
      const lbl = f.options.find(o => o[0] === state[f.key])?.[1];
      return lbl ? lbl.replace(/\s*\(.*\)$/, '') : f.label;
    }
    return f.label;
  }
  function filterActive(f) {
    if (f.type === 'multi') return state[f.key].length > 0;
    if (f.type === 'radio') return !!state[f.key] && state[f.key] !== f.def;
    return !!state[f.key];
  }

  function closeDropdown() {
    if (openDropdown) { openDropdown.remove(); openDropdown = null; }
  }

  function renderFilterBar() {
    const bar = $('#filterbar');
    bar.textContent = '';
    FILTERS.forEach(f => {
      const wrap = el('div', 'pill-wrap');
      const pill = el('button', 'pill' + (filterActive(f) ? ' is-active' : ''));
      pill.type = 'button';
      pill.appendChild(document.createTextNode(filterLabel(f)));
      if (f.type !== 'toggle') pill.appendChild(el('span', 'caret', '▼'));
      pill.addEventListener('click', e => {
        e.stopPropagation();
        if (f.type === 'toggle') {
          state[f.key] = !state[f.key];
          closeDropdown();
          runSearch({ resetPage: true, push: true });
          return;
        }
        const wasOpen = openDropdown && openDropdown.dataset.key === f.key;
        closeDropdown();
        if (!wasOpen) wrap.appendChild(buildDropdown(f));
      });
      wrap.appendChild(pill);
      bar.appendChild(wrap);
    });
    if (FILTERS.some(filterActive)) {
      const reset = el('button', 'pill pill--reset', 'Reset');
      reset.type = 'button';
      reset.addEventListener('click', () => {
        FILTERS.forEach(f => {
          state[f.key] = f.type === 'multi' ? [] : f.type === 'toggle' ? false : f.def;
        });
        runSearch({ resetPage: true, push: true });
      });
      bar.appendChild(reset);
    }
  }

  function buildDropdown(f) {
    const dd = el('div', 'dropdown');
    dd.dataset.key = f.key;
    dd.addEventListener('click', e => e.stopPropagation());
    const opts = el('div', 'dropdown__opts');
    const name = 'dd_' + f.key;
    f.options.forEach(([value, label]) => {
      const row = el('label', 'dropdown__opt');
      const input = document.createElement('input');
      input.type = f.type === 'multi' ? 'checkbox' : 'radio';
      input.name = name;
      input.value = value;
      input.checked = f.type === 'multi' ? state[f.key].includes(value) : (state[f.key] || f.def) === value;
      row.appendChild(input);
      row.appendChild(el('span', '', label));
      opts.appendChild(row);
    });
    dd.appendChild(opts);
    const foot = el('div', 'dropdown__foot');
    const cancel = el('button', 'btn btn--ghost', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeDropdown);
    const apply = el('button', 'btn btn--primary', 'Show results');
    apply.type = 'button';
    apply.addEventListener('click', () => {
      const checked = [...opts.querySelectorAll('input:checked')].map(i => i.value);
      state[f.key] = f.type === 'multi' ? checked : (checked[0] ?? f.def);
      closeDropdown();
      runSearch({ resetPage: true, push: true });
    });
    foot.append(cancel, apply);
    dd.appendChild(foot);
    openDropdown = dd;
    return dd;
  }
  document.addEventListener('click', closeDropdown);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDropdown(); });

  // ---------------------------------------------------------------- results list
  function isHidden(job) {
    if (hiddenJobs.has(job.id)) return true;
    const c = job.company.toLowerCase();
    if (c && hiddenCompanies.some(h => h.toLowerCase() === c)) return true;
    if (settings.hideViewed && viewed.has(job.id) && job.id !== state.selectedId) return true;
    return false;
  }
  function visibleJobs() { return state.jobs.filter(j => !isHidden(j)); }

  function relDate(job) {
    if (job.dateText) return job.dateText;
    if (!job.date) return '';
    const days = Math.round((Date.now() - new Date(job.date).getTime()) / 86400000);
    return days <= 0 ? 'Today' : days === 1 ? '1 day ago' : `${days} days ago`;
  }

  function logoNode(src, name, cls) {
    if (src) {
      const img = el('img', cls);
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.replaceWith(blankLogo(name, cls)));
      return img;
    }
    return blankLogo(name, cls);
  }
  function blankLogo(name, cls) {
    return el('div', cls + ' card__logo--blank', (name || '?').trim().charAt(0).toUpperCase());
  }

  function renderList() {
    const list = $('#list');
    list.textContent = '';
    const jobs = visibleJobs();
    if (!jobs.length) {
      const li = el('li', 'empty');
      if (state.jobs.length) {
        li.appendChild(el('b', '', 'Everything on this page is hidden'));
        li.appendChild(document.createTextNode('Try the next page, or un-hide companies in Settings.'));
      } else {
        li.appendChild(el('b', '', 'No matching jobs found'));
        li.appendChild(document.createTextNode('Try other keywords, a wider location, or fewer filters.'));
      }
      list.appendChild(li);
      return;
    }
    jobs.forEach(job => {
      const li = el('li', 'card');
      li.dataset.id = job.id;
      li.tabIndex = 0;
      if (job.id === state.selectedId) li.classList.add('is-selected');
      if (viewed.has(job.id)) li.classList.add('is-viewed');
      li.appendChild(logoNode(job.logo, job.company, 'card__logo'));
      const body = el('div', 'card__body');
      body.appendChild(el('div', 'card__title', job.title));
      body.appendChild(el('div', 'card__company', job.company));
      body.appendChild(el('div', 'card__location', job.location));
      const meta = el('div', 'card__meta');
      if (job.salary) meta.appendChild(el('span', 'salary', job.salary));
      const d = relDate(job);
      if (d) meta.appendChild(el('span', job.isNew ? 'new' : '', d));
      if (job.benefit) meta.appendChild(el('span', 'badge', job.benefit));
      if (viewed.has(job.id)) meta.appendChild(el('span', 'viewed', 'Viewed'));
      body.appendChild(meta);
      li.appendChild(body);
      const x = el('button', 'card__dismiss', '×');
      x.type = 'button';
      x.title = 'Hide this job';
      x.setAttribute('aria-label', 'Hide this job');
      x.addEventListener('click', e => { e.stopPropagation(); hideJob(job); });
      li.appendChild(x);
      li.addEventListener('click', () => selectJob(job.id, true));
      li.addEventListener('keydown', e => { if (e.key === 'Enter') selectJob(job.id, true); });
      list.appendChild(li);
    });
  }

  function renderSkeleton() {
    const list = $('#list');
    list.textContent = '';
    for (let i = 0; i < 6; i++) {
      const li = el('li', 'skeleton');
      const a = el('div', 'skeleton__box'); a.style.cssText = 'width:56px;height:56px';
      const b = el('div'); b.style.cssText = 'flex:1;display:grid;gap:8px';
      [['70%', 16], ['45%', 12], ['55%', 12]].forEach(([w, h]) => {
        const s = el('div', 'skeleton__box'); s.style.cssText = `width:${w};height:${h}px`; b.appendChild(s);
      });
      li.append(a, b);
      list.appendChild(li);
    }
  }

  function renderHeader(loading) {
    const what = state.keywords || 'All jobs';
    const place = state.geoLabel || state.location;
    $('#resultsTitle').textContent = what + (place ? ` in ${place}` : '');
    const n = visibleJobs().length;
    const bits = [];
    if (loading) bits.push(state.jobs.length ? `Loading… ${n} so far` : 'Loading…');
    else if (state.jobs.length) bits.push(`Page ${state.page + 1} · ${n} job${n === 1 ? '' : 's'} shown`);
    if (state.location && state.distance !== '') {
      const d = FILTERS.find(f => f.key === 'distance').options.find(o => o[0] === state.distance);
      if (d) bits.push(d[1].replace(/\s*\(.*\)$/, '').toLowerCase());
    }
    if (state.sortBy === 'DD') bits.push('newest first');
    if (state.location && !loading && !state.geoLabel && state.geoFor) bits.push('place not recognised by LinkedIn, searching the text as typed');
    $('#resultsSub').textContent = bits.join(' · ');
    document.title = (state.keywords ? state.keywords + ' – ' : '') + 'Jobs Classic';
  }

  function renderPager() {
    const nav = $('#pager');
    nav.textContent = '';
    if (!state.jobs.length && state.page === 0) return;
    const cur = state.page;
    const last = state.ended ? cur : Math.min(Math.max(state.maxPageSeen, cur) + 1, MAX_PAGES_SHOWN - 1);
    const mk = (label, page, opts = {}) => {
      const b = el('button', page === cur && !opts.arrow ? 'is-current' : '', label);
      b.type = 'button';
      if (opts.disabled) b.disabled = true;
      else b.addEventListener('click', () => { state.page = page; runSearch({ push: true }); $('.results').scrollTop = 0; });
      if (opts.title) b.title = opts.title;
      nav.appendChild(b);
    };
    mk('‹', cur - 1, { arrow: true, disabled: cur === 0, title: 'Previous page' });
    const pages = new Set([0, cur - 2, cur - 1, cur, cur + 1, cur + 2, last].filter(p => p >= 0 && p <= last));
    let prev = -1;
    [...pages].sort((a, b) => a - b).forEach(p => {
      if (p - prev > 1) nav.appendChild(el('span', 'hint', '…'));
      mk(String(p + 1), p);
      prev = p;
    });
    mk('›', cur + 1, { arrow: true, disabled: state.ended || cur >= MAX_PAGES_SHOWN - 1, title: 'Next page' });
  }

  // ---------------------------------------------------------------- "Most recent" sorting
  // LinkedIn's public job feed ignores sortBy=DD and always returns relevance order. To sort by date,
  // results are collected in growing time windows (past hour, past 4 hours, past day, ...): every job
  // found in a window is newer than any job first found in a wider one. Inside a window jobs are
  // ordered by their posted time ("2 hours ago", "3 days ago").
  const RECENT_WINDOWS = [3600, 14400, 86400, 259200, 604800, 1209600, 2592000, 7776000, 0]; // seconds, 0 = any time
  const UNIT_MINUTES = [
    [/min/i, 1],
    [/hour|hora|stund|heure|\bore?\b|uur|godz|\bh\b/i, 60],
    [/week|seman|woche|semaine|settiman|wek|tydz/i, 10080],
    [/month|\bmes|monat|mois|mese|maand|miesi/i, 43200],
    [/year|año|jahr|\bans?\b|anno|jaar|rok|lat/i, 525600],
    [/day|día|dia|tag|jour|giorn|dag|dni|dzie/i, 1440],
    [/sec|segund|sekund|second/i, 0]
  ];
  function ageMinutes(job) {
    const t = job.dateText || '';
    const num = t.match(/(\d+)/);
    for (const [re, mins] of UNIT_MINUTES) {
      if (re.test(t)) return (num ? parseInt(num[1], 10) : 1) * mins;
    }
    if (job.date) {
      const ms = Date.now() - Date.parse(job.date + 'T12:00:00');
      if (!isNaN(ms)) return Math.max(0, ms / 60000);
    }
    return 1e9;
  }
  const byAge = (a, b) => ageMinutes(a) - ageMinutes(b) || (b.date || '').localeCompare(a.date || '');

  let recent = null; // { key, windows, wi, start, pool, buffer, seen, exhausted }

  function recentKey() {
    const q = stateParams(true);
    q.delete('f_TPR');
    return q.toString() + '|' + state.f_TPR;
  }

  async function fetchRecent(needed, token, isCurrent, onProgress) {
    const key = recentKey();
    if (!recent || recent.key !== key) {
      const cap = state.f_TPR ? parseInt(state.f_TPR.slice(1), 10) : 0;
      let windows = RECENT_WINDOWS.filter(w => w > 0 && (!cap || w < cap));
      windows.push(cap || 0);
      recent = { key, windows, wi: 0, start: 0, pool: [], buffer: [], seen: new Set(), exhausted: false };
    }
    const r = recent;
    const base = stateParams(true);
    base.delete('f_TPR');
    while (r.pool.length < needed && !r.exhausted) {
      if (r.wi >= r.windows.length) { r.exhausted = true; break; }
      const w = r.windows[r.wi];
      const q = new URLSearchParams(base);
      if (w) q.set('f_TPR', 'r' + w);
      q.set('start', String(r.start));
      const html = await lfetch('/jobs-guest/jobs/api/seeMoreJobPostings/search?' + q.toString(), token, isCurrent);
      if (!isCurrent(token) || recent !== r) return;
      const cards = parseCards(html);
      r.start += BATCH;
      cards.forEach(c => { if (!r.seen.has(c.id)) { r.seen.add(c.id); r.buffer.push(c); } });
      const windowDone = cards.length < BATCH || r.start >= 1000;
      if (windowDone || r.buffer.length >= 60) {
        r.pool.push(...r.buffer.sort(byAge));
        r.buffer = [];
      }
      if (windowDone) { r.wi++; r.start = 0; }
      if (onProgress) onProgress([...r.pool, ...r.buffer.slice().sort(byAge)]);
    }
    if (r.exhausted && r.buffer.length) { r.pool.push(...r.buffer.sort(byAge)); r.buffer = []; }
  }

  // ---------------------------------------------------------------- search
  async function runSearch({ resetPage = false, push = false } = {}) {
    if (resetPage) { state.page = 0; state.maxPageSeen = 0; }
    const token = ++state.searchToken;
    const isCurrent = t => t === state.searchToken;
    state.jobs = [];
    state.ended = false;
    renderFilterBar();
    renderHeader(true);
    renderSkeleton();
    $('#pager').textContent = '';
    setStatus('');
    // a new search or page starts on its first job; the job in the URL is kept only on first load
    if (push) state.selectedId = null;
    writeUrl(push);
    saveLastSearch();

    const startAt = state.page * PAGE_SIZE;
    const seen = new Set();
    let firstShown = false;
    const showSlice = all => {
      state.jobs = all.slice(startAt, startAt + PAGE_SIZE);
      if (!state.jobs.length) return;
      renderList();
      renderHeader(true);
      if (!firstShown) { firstShown = true; autoSelect(); }
    };
    try {
      await resolveGeo();
      if (!isCurrent(token)) return;
      writeUrl(false);
      renderHeader(true);
      if (state.sortBy === 'DD') {
        await fetchRecent(startAt + PAGE_SIZE + 1, token, isCurrent, showSlice);
        if (!isCurrent(token)) return;
        state.jobs = recent.pool.slice(startAt, startAt + PAGE_SIZE);
        state.ended = recent.exhausted && recent.pool.length <= startAt + PAGE_SIZE;
      } else {
        const base = stateParams(true);
        for (let start = startAt; start < startAt + PAGE_SIZE; start += BATCH) {
          const q = new URLSearchParams(base);
          q.set('start', String(start));
          const html = await lfetch('/jobs-guest/jobs/api/seeMoreJobPostings/search?' + q.toString(), token, isCurrent);
          if (!isCurrent(token)) return;
          const cards = parseCards(html).filter(c => !seen.has(c.id));
          cards.forEach(c => seen.add(c.id));
          state.jobs.push(...cards);
          renderList();
          renderHeader(true);
          if (cards.length < BATCH) { state.ended = true; break; }
          // show the first job as soon as the first batch arrives
          if (start === startAt) autoSelect();
        }
      }
    } catch (e) {
      if (!isCurrent(token) || e.message === 'stale') return;
      setStatus(e.message === 'ratelimit'
        ? 'LinkedIn is limiting requests right now. Wait a minute, then press Search again.'
        : 'Could not reach LinkedIn (' + e.message + '). Check your connection and try again.', true);
    }
    if (!isCurrent(token)) return;
    if (!state.ended) state.maxPageSeen = Math.max(state.maxPageSeen, state.page);
    renderList();
    renderHeader(false);
    renderPager();
    autoSelect();
  }

  function autoSelect() {
    const jobs = visibleJobs();
    if (state.selectedId && (detailCache.has(state.selectedId) || $('#detail').dataset.id === state.selectedId)) return;
    if (state.selectedId) { selectJob(state.selectedId, false); return; }
    if (jobs.length) selectJob(jobs[0].id, false, true);
  }

  // ---------------------------------------------------------------- detail
  async function selectJob(id, userAction, auto) {
    state.selectedId = id;
    document.querySelectorAll('.card.is-selected').forEach(c => c.classList.remove('is-selected'));
    const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.classList.add('is-selected');
      if (userAction) card.scrollIntoView({ block: 'nearest' });
    }
    writeUrl(false);
    const pane = $('#detail');
    pane.dataset.id = id;
    pane.scrollTop = 0;

    const listJob = state.jobs.find(j => j.id === id);
    if (!detailCache.has(id)) {
      pane.textContent = '';
      if (listJob) pane.appendChild(renderDetailHead(listJob, null));
      pane.appendChild(el('div', 'jd__loading', 'Loading job details…'));
    }
    const token = ++state.detailToken;
    let detail = detailCache.get(id);
    if (!detail) {
      try {
        const html = await lfetch('/jobs-guest/jobs/api/jobPosting/' + encodeURIComponent(id), token, t => t === state.detailToken);
        detail = html ? parseDetail(html, id) : null;
        if (detail) detailCache.set(id, detail);
      } catch (e) {
        if (token !== state.detailToken) return;
        detail = null;
      }
    }
    if (token !== state.detailToken) return;
    if (!auto || userAction) markViewed(id);
    renderDetail(detail, listJob, id);
  }

  function renderDetailHead(job, detail) {
    const wrap = el('div');
    const head = el('div', 'jd__head');
    head.appendChild(logoNode((detail && detail.logo) || job.logo, job.company, 'jd__logo card__logo'));
    const comp = el('div', 'jd__company');
    const companyUrl = (detail && detail.companyUrl) || job.companyUrl;
    if (companyUrl) {
      const a = el('a', '', (detail && detail.company) || job.company);
      a.href = companyUrl; a.target = '_blank'; a.rel = 'noopener';
      comp.appendChild(a);
    } else comp.textContent = (detail && detail.company) || job.company;
    head.appendChild(comp);
    wrap.appendChild(head);
    const h = el('h2', 'jd__title');
    const ta = el('a', '', (detail && detail.title) || job.title);
    ta.href = `${BASE}/jobs/view/${job.id}/`; ta.target = '_blank'; ta.rel = 'noopener';
    ta.style.color = 'inherit'; ta.style.textDecoration = 'none';
    h.appendChild(ta);
    wrap.appendChild(h);
    const sub = el('div', 'jd__sub');
    sub.appendChild(el('span', '', (detail && detail.location) || job.location));
    const posted = (detail && detail.posted) || relDate(job);
    if (posted) sub.appendChild(el('span', 'dot' + (job.isNew ? ' hot' : ''), posted));
    if (detail && detail.applicants) sub.appendChild(el('span', 'dot', detail.applicants));
    wrap.appendChild(sub);
    return wrap;
  }

  function renderDetail(detail, listJob, id) {
    const pane = $('#detail');
    pane.textContent = '';
    const job = listJob || (detail ? { id, title: detail.title, company: detail.company, companyUrl: detail.companyUrl, location: detail.location, logo: detail.logo } : { id, title: 'Job ' + id, company: '', location: '' });
    pane.appendChild(renderDetailHead(job, detail));

    const chips = el('div', 'jd__chips');
    const salary = (detail && detail.salary) || (listJob && listJob.salary);
    if (salary) chips.appendChild(el('span', 'chip chip--green', salary));
    if (detail) {
      const pick = ['Employment type', 'Seniority level'];
      detail.criteria.forEach(c => {
        if (pick.some(p => c.label.toLowerCase().includes(p.toLowerCase())) || detail.criteria.indexOf(c) < 2) {
          chips.appendChild(el('span', 'chip', c.value));
        }
      });
      if (detail.easyApply) chips.appendChild(el('span', 'chip', 'Easy Apply / apply on LinkedIn'));
    }
    if (listJob && listJob.benefit) chips.appendChild(el('span', 'chip chip--green', listJob.benefit));
    if (chips.childNodes.length) pane.appendChild(chips);

    const actions = el('div', 'jd__actions');
    const viewUrl = `${BASE}/jobs/view/${id}/`;
    const apply = el('a', 'btn btn--primary btn--lg', detail && detail.applyUrl ? 'Apply ↗' : 'Apply on LinkedIn ↗');
    apply.href = detail && detail.applyUrl ? detail.applyUrl : viewUrl;
    apply.target = '_blank'; apply.rel = 'noopener';
    actions.appendChild(apply);
    const open = el('a', 'btn btn--lg', 'Save / open on LinkedIn');
    open.href = viewUrl; open.target = '_blank'; open.rel = 'noopener';
    actions.appendChild(open);
    const copy = el('button', 'btn btn--ghost', 'Copy link');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(viewUrl); toast('Link copied'); } catch { toast(viewUrl); }
    });
    actions.appendChild(copy);
    const hideC = el('button', 'btn btn--ghost', 'Hide company');
    hideC.type = 'button';
    hideC.disabled = !job.company;
    hideC.addEventListener('click', () => hideCompany(job.company));
    actions.appendChild(hideC);
    pane.appendChild(actions);
    pane.appendChild(el('p', 'jd__note', detail && detail.applyUrl
      ? 'Apply opens the company’s own application page. Use “Save / open on LinkedIn” to save the job to your account.'
      : 'Apply opens the job on LinkedIn, where you are signed in and can use Easy Apply or save it.'));

    if (!detail) {
      const box = el('div', 'jd__section');
      box.appendChild(el('p', 'hint', 'The full description couldn’t be loaded right now (LinkedIn may be limiting requests). Open the job on LinkedIn, or click it again in a moment.'));
      const retry = el('button', 'btn', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', () => selectJob(id, true));
      box.appendChild(retry);
      pane.appendChild(box);
      return;
    }

    const about = el('div', 'jd__section');
    about.appendChild(el('h2', '', 'About the job'));
    const desc = el('div', 'jd__desc');
    desc.appendChild(detail.desc.cloneNode(true));
    about.appendChild(desc);
    pane.appendChild(about);

    if (detail.criteria.length) {
      const sec = el('div', 'jd__section');
      const ul = el('ul', 'jd__criteria');
      detail.criteria.forEach(c => {
        const li = el('li');
        li.appendChild(el('h3', '', c.label));
        li.appendChild(el('span', '', c.value));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      pane.appendChild(sec);
    }
  }

  // ---------------------------------------------------------------- hide / viewed
  function markViewed(id) {
    if (viewed.has(id)) return;
    viewed.add(id);
    const arr = [...viewed];
    if (arr.length > 5000) viewed = new Set(arr.slice(-5000));
    store.set('viewed', [...viewed]);
    const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (card && !card.classList.contains('is-viewed')) {
      card.classList.add('is-viewed');
      card.querySelector('.card__meta')?.appendChild(el('span', 'viewed', 'Viewed'));
    }
  }

  function moveSelectionAfterHide() {
    const jobs = visibleJobs();
    if (!jobs.find(j => j.id === state.selectedId)) {
      if (jobs.length) selectJob(jobs[0].id, false, true);
      else { state.selectedId = null; writeUrl(false); }
    }
  }

  function hideJob(job) {
    const idx = visibleJobs().findIndex(j => j.id === job.id);
    hiddenJobs.add(job.id);
    store.set('hiddenJobs', [...hiddenJobs]);
    renderList(); renderHeader(false);
    if (state.selectedId === job.id) {
      const jobs = visibleJobs();
      const next = jobs[Math.min(idx, jobs.length - 1)];
      if (next) selectJob(next.id, false, true);
    }
    toast('Job hidden', 'Undo', () => {
      hiddenJobs.delete(job.id);
      store.set('hiddenJobs', [...hiddenJobs]);
      renderList(); renderHeader(false);
    });
  }

  function hideCompany(name) {
    if (!name) return;
    if (!hiddenCompanies.some(h => h.toLowerCase() === name.toLowerCase())) hiddenCompanies.push(name);
    store.set('hiddenCompanies', hiddenCompanies);
    renderList(); renderHeader(false);
    moveSelectionAfterHide();
    toast(`Hiding jobs from ${name}`, 'Undo', () => {
      hiddenCompanies = hiddenCompanies.filter(h => h.toLowerCase() !== name.toLowerCase());
      store.set('hiddenCompanies', hiddenCompanies);
      renderList(); renderHeader(false);
    });
  }

  // ---------------------------------------------------------------- keyboard
  document.addEventListener('keydown', e => {
    const t = e.target;
    if (t && typeof t.closest === 'function' && t.closest('input, textarea, select, dialog[open]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const jobs = visibleJobs();
    if (!jobs.length) return;
    let idx = jobs.findIndex(j => j.id === state.selectedId);
    if (e.key === 'j' || e.key === 'ArrowDown') idx = Math.min(idx + 1, jobs.length - 1);
    else if (e.key === 'k' || e.key === 'ArrowUp') idx = Math.max(idx - 1, 0);
    else if (e.key === 'o' && state.selectedId) { window.open(`${BASE}/jobs/view/${state.selectedId}/`, '_blank', 'noopener'); return; }
    else return;
    e.preventDefault();
    selectJob(jobs[idx].id, true);
  });

  // ---------------------------------------------------------------- search form
  $('#searchForm').addEventListener('submit', e => {
    e.preventDefault();
    state.keywords = $('#kw').value.trim();
    state.location = $('#loc').value.trim();
    hideSuggest();
    runSearch({ resetPage: true, push: true });
  });

  $('#loc').addEventListener('input', onLocationTyping);
  $('#loc').addEventListener('keydown', onLocationKey);
  $('#loc').addEventListener('focus', showRecentSuggestions);
  $('#loc').addEventListener('blur', () => setTimeout(hideSuggest, 150));

  function saveLastSearch() {
    const s = {};
    ['keywords', 'location', 'geoId', 'geoLabel', 'geoFor', ...FILTER_KEYS].forEach(k => { s[k] = state[k]; });
    store.set('lastSearch', s);
  }

  window.addEventListener('popstate', () => {
    if (readUrl()) {
      $('#kw').value = state.keywords;
      $('#loc').value = state.location;
      runSearch({});
    }
  });

  // ---------------------------------------------------------------- settings dialog
  function renderSettings() {
    $('#setAutoRedirect').checked = settings.autoRedirect;
    $('#setJobsHome').checked = settings.redirectJobsHome;
    $('#setButton').checked = settings.showButton;
    $('#setHideViewed').checked = settings.hideViewed;
    const ul = $('#hiddenCompanies');
    ul.textContent = '';
    hiddenCompanies.forEach(name => {
      const li = el('li', '', name);
      const b = el('button', '', '×');
      b.type = 'button';
      b.title = 'Show again';
      b.addEventListener('click', () => {
        hiddenCompanies = hiddenCompanies.filter(h => h !== name);
        store.set('hiddenCompanies', hiddenCompanies);
        renderSettings(); renderList(); renderHeader(false);
      });
      li.appendChild(b);
      ul.appendChild(li);
    });
    $('#hiddenCompaniesEmpty').hidden = hiddenCompanies.length > 0;
    $('#hiddenJobsCount').textContent = hiddenJobs.size;
    $('#viewedCount').textContent = viewed.size;
  }
  function saveSettings() {
    settings = {
      autoRedirect: $('#setAutoRedirect').checked,
      redirectJobsHome: $('#setJobsHome').checked,
      showButton: $('#setButton').checked,
      hideViewed: $('#setHideViewed').checked
    };
    store.set('settings', settings);
    renderList(); renderHeader(false);
  }
  ['#setAutoRedirect', '#setJobsHome', '#setButton', '#setHideViewed'].forEach(s => $(s).addEventListener('change', saveSettings));
  $('#settingsBtn').addEventListener('click', () => { renderSettings(); $('#settings').showModal(); });
  $('#clearViewed').addEventListener('click', () => { viewed.clear(); store.set('viewed', []); renderSettings(); renderList(); });
  $('#clearHiddenJobs').addEventListener('click', () => { hiddenJobs.clear(); store.set('hiddenJobs', []); renderSettings(); renderList(); renderHeader(false); });

  // ---------------------------------------------------------------- layout height
  function fitLayout() {
    const h = document.querySelector('.topbar').offsetHeight;
    document.documentElement.style.setProperty('--topbar-h', h + 'px');
  }
  window.addEventListener('resize', fitLayout);

  // ---------------------------------------------------------------- start
  async function init() {
    fitLayout();
    const [s, v, hj, hc, rl, last, gn] = await Promise.all([
      store.get('settings', {}), store.get('viewed', []), store.get('hiddenJobs', []),
      store.get('hiddenCompanies', []), store.get('recentLocations', []), store.get('lastSearch', null),
      store.get('geoNames', {})
    ]);
    geoNames = gn || {};
    settings = { ...settings, ...s };
    viewed = new Set(v);
    hiddenJobs = new Set(hj);
    hiddenCompanies = hc;
    recentLocations = rl;

    const fromUrl = readUrl();
    if (!fromUrl && last) {
      Object.keys(last).forEach(k => { if (k in state) state[k] = last[k]; });
    } else if (fromUrl && last && !state.location && new URLSearchParams(location.search).get('from') === 'linkedin') {
      // Came from LinkedIn's new search without a place: reuse the last location
      state.location = last.location || '';
      state.geoId = last.geoId || '';
      state.geoLabel = last.geoLabel || '';
      state.geoFor = last.geoFor || '';
    }
    $('#kw').value = state.keywords;
    $('#loc').value = state.location;
    renderFilterBar();
    if (state.keywords || state.location) {
      runSearch({});
    } else {
      renderHeader(false);
      $('#list').textContent = '';
      $('#kw').focus();
    }
  }
  init();
})();
