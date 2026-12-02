// LinkedIn Jobs Classic — adds a small "Classic Jobs" button on linkedin.com/jobs pages.
(() => {
  const BTN_ID = 'ljc-classic-button';

  function wanted() {
    return location.pathname.startsWith('/jobs');
  }

  function ensureButton(show) {
    let btn = document.getElementById(BTN_ID);
    if (!show || !wanted()) {
      if (btn) btn.remove();
      return;
    }
    if (btn) return;
    btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.textContent = '↺ Classic Jobs';
    btn.title = 'Open this search in LinkedIn Jobs Classic';
    Object.assign(btn.style, {
      position: 'fixed', left: '16px', bottom: '16px', zIndex: 2147483646,
      background: '#0a66c2', color: '#fff', border: 'none', borderRadius: '20px',
      padding: '10px 16px', font: '600 14px -apple-system, system-ui, Segoe UI, Roboto, sans-serif',
      boxShadow: '0 4px 12px rgba(0,0,0,.25)', cursor: 'pointer'
    });
    btn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'open-classic', from: location.href });
    });
    document.body.appendChild(btn);
  }

  let showButton = true;
  chrome.storage.local.get('settings').then(r => {
    if (r.settings && r.settings.showButton === false) showButton = false;
    ensureButton(showButton);
  });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.settings) {
      showButton = !(c.settings.newValue && c.settings.newValue.showButton === false);
      ensureButton(showButton);
    }
  });

  // LinkedIn changes pages without reloading, so re-check now and then
  let lastPath = location.pathname;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      ensureButton(showButton);
    }
  }, 1000);
})();
