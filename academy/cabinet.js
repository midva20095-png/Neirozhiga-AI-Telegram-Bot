'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Одна и та же кнопка и окно в сборке VK и в кабинете по ссылке из чата.
function withAcademy(html) {
  const host = fs.readFileSync(path.join(__dirname, 'host.js'), 'utf8');
  if (/<\/script/i.test(host)) throw new Error('Закрывающий тег в скрипте Кафедры');
  if (html.includes('data-ny-academy')) throw new Error('Кафедра уже подключена');
  if (!html.includes('function viewCab(') || html.split('</body>').length !== 2) {
    throw new Error('Не найдена точка подключения Кафедры');
  }
  return html.replace('</body>', () => '<script>\n' + host + '\n</script>\n</body>');
}

module.exports = { withAcademy };
