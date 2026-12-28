// The website (s31-site): puts the install card for the visitor's own computer first and copies the install
// line. It keeps nothing, sets no cookie and talks to no server; without it the page works the same.
(() => {
  const platform = `${navigator.userAgentData?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent}`;
  let os = '';
  if (/iPhone|iPad|iPod|Android/i.test(platform)) os = 'phone';
  else if (/Mac/i.test(platform)) os = 'mac';
  else if (/Win/i.test(platform)) os = 'windows';
  else if (/Linux|X11|CrOS/i.test(platform)) os = 'linux';
  if (os !== '') document.documentElement.dataset.os = os;

  const say = (status, text) => {
    if (status) status.textContent = text;
  };

  for (const button of document.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const source = document.getElementById(button.dataset.copy ?? '');
      const status = button.closest('section')?.querySelector('[data-copy-status]');
      if (!source) return;
      const text = source.textContent ?? '';
      try {
        await navigator.clipboard.writeText(text);
        say(status, 'Copied. Paste it into the terminal and press Enter.');
      } catch {
        // No clipboard here (an old browser or a page not served over https): select the line instead.
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        say(status, 'The line is selected. Copy it with your keyboard, then paste it into the terminal.');
      }
    });
  }
})();
