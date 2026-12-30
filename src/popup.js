document.addEventListener('DOMContentLoaded', async () => {
  const siteLabel = document.getElementById('site-label');
  const statsRow = document.getElementById('stats-row');
  const qCount = document.getElementById('q-count');
  const bCount = document.getElementById('b-count');
  const noteText = document.getElementById('note-text');
  const toggleBtn = document.getElementById('toggle-btn');

  let activeTab = null;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab;
    if (!tab || !tab.id) throw new Error('No tab');

    const res = await chrome.tabs.sendMessage(tab.id, { type: 'CHATATLAS_GET_STATUS' });
    if (!res) throw new Error('No response');

    siteLabel.textContent = `Active on ${res.site}`;
    qCount.textContent = String(res.questionCount);
    bCount.textContent = String(res.bookmarkCount);
    statsRow.hidden = false;
    toggleBtn.disabled = false;
    toggleBtn.textContent = res.open ? 'Hide Sidebar' : 'Show Sidebar';
  } catch (_) {
    siteLabel.textContent = 'Not active on this page';
    noteText.hidden = false;
    toggleBtn.disabled = true;
  }

  toggleBtn.addEventListener('click', async () => {
    if (!activeTab || !activeTab.id) return;
    try {
      const res = await chrome.tabs.sendMessage(activeTab.id, {
        type: 'CHATATLAS_TOGGLE_SIDEBAR'
      });
      if (res) {
        toggleBtn.textContent = res.open ? 'Hide Sidebar' : 'Show Sidebar';
      }
    } catch (_) {
      // Ignore if tab changed
    }
  });
});
