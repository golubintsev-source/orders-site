let loaderPromise;

function loadMammoth() {
  if (window.mammoth?.extractRawText) return Promise.resolve(window.mammoth);
  if (!loaderPromise) {
    loaderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/js/vendor/mammoth.browser.min.js';
      script.async = true;
      script.onload = () => window.mammoth?.extractRawText
        ? resolve(window.mammoth)
        : reject(new Error('Библиотека просмотра Word не загрузилась'));
      script.onerror = () => reject(new Error('Не удалось загрузить просмотр Word'));
      document.head.append(script);
    }).catch((error) => { loaderPromise = null; throw error; });
  }
  return loaderPromise;
}

/** Extract text in the browser so iPhone PWA can show DOCX without opening a download sheet. */
export async function readContractDocx(blob) {
  const mammoth = await loadMammoth();
  const result = await mammoth.extractRawText({ arrayBuffer: await blob.arrayBuffer() });
  if (!result.value?.trim()) throw new Error('В документе нет текста для просмотра');
  return result.value.trim();
}
