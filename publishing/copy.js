function clipboardMarkup(node) {
  const clone = node.cloneNode(true);
  for (const figure of clone.querySelectorAll('figure[data-marker]')) {
    const marker = document.createElement('p');
    marker.textContent = `[Upload ${figure.dataset.marker}: ${figure.dataset.file}]`;
    const caption = figure.querySelector('[data-caption]');
    if (caption) {
      const paragraph = document.createElement('p');
      const emphasis = document.createElement('em');
      emphasis.textContent = caption.textContent;
      paragraph.append(emphasis);
      figure.replaceWith(marker, paragraph);
    } else {
      figure.replaceWith(marker);
    }
  }
  for (const row of clone.querySelectorAll('.table-wrap')) {
    row.replaceWith(...row.childNodes);
  }
  for (const element of clone.querySelectorAll('[id]')) {
    element.removeAttribute('id');
  }
  return clone.innerHTML;
}

function selectContents(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function writeClipboard(text, markup, buffer) {
  const handler = event => {
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
    if (markup) event.clipboardData.setData('text/html', markup);
  };
  selectContents(buffer);
  document.addEventListener('copy', handler);
  try {
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', handler);
    window.getSelection().removeAllRanges();
  }
}

for (const button of document.querySelectorAll('button[data-copy]')) {
  button.addEventListener('click', async () => {
    const status = document.getElementById('copy-status');
    const target = document.getElementById(button.dataset.copy);
    const rich = button.hasAttribute('data-rich');
    const existing = document.querySelector('.copy-buffer');
    if (existing) existing.remove();
    const buffer = document.createElement('div');
    buffer.className = 'copy-buffer';
    if (rich) buffer.innerHTML = clipboardMarkup(target);
    else buffer.textContent = target.textContent.trim();
    if (!rich) buffer.style.whiteSpace = 'pre-wrap';
    status.after(buffer);
    const markup = rich ? buffer.innerHTML : '';
    const text = rich ? buffer.innerText.trim() : buffer.textContent;
    let copied = false;
    try {
      copied = writeClipboard(text, markup, buffer);
    } catch {
      copied = false;
    }
    if (!copied && navigator.clipboard) {
      try {
        if (rich) {
          const payload = new ClipboardItem({
            'text/html': new Blob([markup], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
          });
          await navigator.clipboard.write([payload]);
        } else {
          await navigator.clipboard.writeText(text);
        }
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (copied) {
      buffer.remove();
      status.textContent = 'Copied to the clipboard.';
    } else {
      buffer.classList.add('visible');
      selectContents(buffer);
      status.textContent = 'The copyable text is selected below. Press Ctrl+C or Command+C.';
      status.scrollIntoView({ block: 'nearest' });
    }
  });
}
